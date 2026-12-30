"""Per-user libraries of versioned documents: permissions, quotas, uploads,
versions, the current switch, members and the audit trail.

Shared by the API, the worker and the CLI. Functions take an open
:class:`~sqlalchemy.orm.Session` and leave committing to the caller, except the
upload/delete helpers, which also touch object storage and must order that
against the database commit.

**Access.** A user's role on a library is ``owner`` (``libraries.owner_id``),
``editor`` or ``viewer`` (``library_members``), or none. With no role the
library and everything in it behave as if they did not exist (404). Platform
admins get no implicit access: admin is about users, stats and audit only.

**Promotion rule.** When a version becomes ``ready`` it is made current if its
``version_no`` is higher than the current version's (or nothing is current). A
failed version never changes what is served.

**Quotas** apply per library *owner*, summed over all their libraries:
``USER_MAX_DOCUMENTS`` documents and ``USER_MAX_STORAGE_MB`` of stored versions.
"""

import difflib
import hashlib
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from sqlalchemy import func, or_, select, text
from sqlalchemy.orm import Session, sessionmaker

from rag.db.models import (
    AuditLog,
    Document,
    DocumentVersion,
    IngestionJob,
    Library,
    LibraryMember,
    Profile,
)
from rag.parsers import SUPPORTED_SUFFIXES, canonical_type
from rag.storage import StorageClient

logger = logging.getLogger(__name__)

# Leading bytes every file of these types starts with: a cheap sniff so a
# renamed executable is not handed to the PDF/Office parsers.
_MAGIC = {"pdf": (b"%PDF-",), "docx": (b"PK\x03\x04",), "pptx": (b"PK\x03\x04",)}
_CONTENT_TYPES = {
    "md": "text/markdown",
    "html": "text/html",
    "htm": "text/html",
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}
DIFF_MAX_BYTES = 200 * 1024
DEFAULT_LIBRARY_NAME = "My library"
_RANK = {"viewer": 1, "editor": 2, "owner": 3}


@dataclass(frozen=True)
class Actor:
    user_id: uuid.UUID | None
    email: str | None


SYSTEM = Actor(None, "system")


@dataclass(frozen=True)
class Quota:
    max_documents: int = 100
    max_storage_mb: float = 200.0

    @property
    def max_bytes(self) -> int:
        return int(self.max_storage_mb * 1024 * 1024)


class UploadRejected(Exception):
    """A per-file validation failure whose message is safe to show the user."""


class Conflict(Exception):
    """A request that conflicts with the current state (HTTP 409)."""


class NotFound(Exception):
    """Unknown, or not visible to the caller (HTTP 404)."""


class Forbidden(Exception):
    """Visible to the caller but their role does not allow this (HTTP 403)."""


# ----------------------------------------------------------------- validation
def display_name(raw: str | None) -> str:
    """The user-facing file name: last path component, no control characters."""
    name = (raw or "").replace("\\", "/").split("/")[-1]
    name = "".join(ch for ch in name if ch.isprintable()).strip()
    if name in ("", ".", ".."):
        return ""
    return name[:255]


@dataclass(frozen=True)
class ValidatedFile:
    name: str
    suffix: str
    data: bytes
    content_hash: str

    @property
    def file_type(self) -> str:
        return canonical_type(self.suffix)

    @property
    def content_type(self) -> str:
        return _CONTENT_TYPES.get(self.suffix, "application/octet-stream")


def read_limited(fileobj, max_bytes: int, chunk: int = 1024 * 1024) -> bytes:
    buf = bytearray()
    while block := fileobj.read(chunk):
        buf.extend(block)
        if len(buf) > max_bytes:
            raise UploadRejected(f"File is too large (limit {max_bytes / (1024 * 1024):g} MB).")
    return bytes(buf)


def validate_upload(filename: str | None, fileobj, max_bytes: int) -> ValidatedFile:
    name = display_name(filename)
    if not name:
        raise UploadRejected("Missing or invalid file name.")
    suffix = Path(name).suffix.lower().lstrip(".")
    if suffix not in SUPPORTED_SUFFIXES:
        raise UploadRejected(
            f"Unsupported file type. Supported: {', '.join(sorted(SUPPORTED_SUFFIXES))}."
        )
    data = read_limited(fileobj, max_bytes)
    if not data:
        raise UploadRejected("File is empty.")
    magic = _MAGIC.get(suffix)
    if magic and not data.startswith(magic):
        raise UploadRejected(f"File content does not look like a .{suffix} file.")
    return ValidatedFile(name, suffix, data, hashlib.sha256(data).hexdigest())


def storage_key(document_id: uuid.UUID, version_id: uuid.UUID, suffix: str) -> str:
    return f"{document_id}/{version_id}.{suffix}"


# ---------------------------------------------------------------------- audit
def audit(
    session: Session,
    actor: Actor,
    action: str,
    *,
    document: Document | None = None,
    library_id: uuid.UUID | None = None,
    version_no: int | None = None,
    details: dict | None = None,
) -> None:
    session.add(
        AuditLog(
            actor_id=actor.user_id,
            actor_email=actor.email,
            action=action,
            library_id=library_id or (document.library_id if document else None),
            document_id=document.id if document else None,
            document_title=document.title if document else None,
            version_no=version_no,
            details=details or {},
        )
    )


def audit_item(a: AuditLog) -> dict[str, Any]:
    return {
        "created_at": _iso(a.created_at),
        "actor_email": a.actor_email,
        "action": a.action,
        "library_id": str(a.library_id) if a.library_id else None,
        "document_id": str(a.document_id) if a.document_id else None,
        "document_title": a.document_title,
        "version_no": a.version_no,
        "details": a.details or {},
    }


# ---------------------------------------------------------------- permissions
def library_role(session: Session, user_id: uuid.UUID | None, library_id: uuid.UUID) -> str | None:
    if user_id is None:
        return None
    owner = session.execute(select(Library.owner_id).where(Library.id == library_id)).scalar_one_or_none()
    if owner is None:
        return None
    if owner == user_id:
        return "owner"
    return session.execute(
        select(LibraryMember.role).where(LibraryMember.library_id == library_id, LibraryMember.user_id == user_id)
    ).scalar_one_or_none()


def roles_for(session: Session, user_id: uuid.UUID) -> dict[uuid.UUID, str]:
    """Every library the user can access, with their role on it."""
    out: dict[uuid.UUID, str] = {}
    for (lid,) in session.execute(select(Library.id).where(Library.owner_id == user_id)):
        out[lid] = "owner"
    for lid, role in session.execute(
        select(LibraryMember.library_id, LibraryMember.role).where(LibraryMember.user_id == user_id)
    ):
        out.setdefault(lid, role)
    return out


def accessible_library_ids(session: Session, user_id: uuid.UUID) -> list[uuid.UUID]:
    return list(roles_for(session, user_id))


def _check(role: str | None, need: str, what: str = "library") -> str:
    if role is None:
        raise NotFound(f"Unknown {what}.")
    if _RANK[role] < _RANK[need]:
        raise Forbidden("Only the library owner can do this." if need == "owner"
                        else "You have read-only access to this library.")
    return role


def require_library(session: Session, actor: Actor, library_id: uuid.UUID, need: str = "viewer",
                    *, lock: bool = False) -> tuple[Library, str]:
    role = _check(library_role(session, actor.user_id, library_id), need)
    stmt = select(Library).where(Library.id == library_id)
    if lock:
        stmt = stmt.with_for_update()
    return session.execute(stmt).scalar_one(), role


def require_document(session: Session, actor: Actor, document_id: uuid.UUID, need: str = "viewer",
                     *, lock: bool = False) -> tuple[Document, str]:
    stmt = select(Document).where(Document.id == document_id)
    if lock:
        stmt = stmt.with_for_update()
    doc = session.execute(stmt).scalar_one_or_none()
    if doc is None:
        raise NotFound("Unknown document.")
    role = _check(library_role(session, actor.user_id, doc.library_id), need, "document")
    return doc, role


# ------------------------------------------------------------- active chunks
def refresh_active(session: Session, document_id: uuid.UUID) -> None:
    """Recompute ``active`` on a document's chunks from its current version/archive."""
    for table in ("parent_chunks", "child_chunks"):
        session.execute(
            text(
                f"""
                UPDATE docent.{table} AS c
                SET active = (c.version_id = d.current_version_id AND NOT d.archived)
                FROM docent.documents d
                WHERE d.id = :doc AND c.document_id = d.id
                  AND c.active IS DISTINCT FROM
                      (c.version_id = d.current_version_id AND NOT d.archived)
                """
            ),
            {"doc": document_id},
        )


def lock_document(session: Session, document_id: uuid.UUID) -> Document:
    doc = session.execute(
        select(Document).where(Document.id == document_id).with_for_update()
    ).scalar_one_or_none()
    if doc is None:
        raise NotFound("Unknown document.")
    return doc


def set_current(session: Session, doc: Document, version: DocumentVersion) -> None:
    doc.current_version_id = version.id
    doc.updated_at = func.now()
    session.flush()
    refresh_active(session, doc.id)


def promote_if_newer(session: Session, doc: Document, version: DocumentVersion) -> bool:
    """Apply the promotion rule to a version that just became ready."""
    current_no = None
    if doc.current_version_id is not None:
        current_no = session.execute(
            select(DocumentVersion.version_no).where(DocumentVersion.id == doc.current_version_id)
        ).scalar_one_or_none()
    if current_no is None or version.version_no > current_no:
        set_current(session, doc, version)
        return True
    return False


# ------------------------------------------------------------------ libraries
def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


def library_stats(session: Session, library_ids: list[uuid.UUID]) -> dict[uuid.UUID, dict]:
    out = {lid: {"document_count": 0, "member_count": 0, "size_bytes": 0} for lid in library_ids}
    if not library_ids:
        return out
    for lid, n in session.execute(
        select(Document.library_id, func.count()).where(Document.library_id.in_(library_ids))
        .group_by(Document.library_id)
    ):
        out[lid]["document_count"] = n
    for lid, n in session.execute(
        select(LibraryMember.library_id, func.count()).where(LibraryMember.library_id.in_(library_ids))
        .group_by(LibraryMember.library_id)
    ):
        out[lid]["member_count"] = n
    for lid, n in session.execute(
        select(Document.library_id, func.coalesce(func.sum(DocumentVersion.size_bytes), 0))
        .join(DocumentVersion, DocumentVersion.document_id == Document.id)
        .where(Document.library_id.in_(library_ids))
        .group_by(Document.library_id)
    ):
        out[lid]["size_bytes"] = int(n)
    return out


def library_dict(lib: Library, role: str, owner_email: str | None, stats: dict) -> dict[str, Any]:
    return {
        "library_id": str(lib.id),
        "name": lib.name,
        "description": lib.description,
        "owner_email": owner_email,
        "my_role": role,
        "is_owner": role == "owner",
        "document_count": stats.get("document_count", 0),
        "member_count": stats.get("member_count", 0),
        "size_bytes": stats.get("size_bytes", 0),
        "created_at": _iso(lib.created_at),
        "updated_at": _iso(lib.updated_at),
    }


def list_libraries(session: Session, actor: Actor) -> list[dict]:
    roles = roles_for(session, actor.user_id)
    if not roles:
        return []
    rows = list(
        session.execute(
            select(Library, Profile.email)
            .join(Profile, Profile.user_id == Library.owner_id)
            .where(Library.id.in_(list(roles)))
        )
    )
    stats = library_stats(session, list(roles))
    rows.sort(key=lambda r: (roles[r[0].id] != "owner", r[0].created_at, r[0].name.lower()))
    return [library_dict(lib, roles[lib.id], email, stats[lib.id]) for lib, email in rows]


def get_library(session: Session, actor: Actor, library_id: uuid.UUID) -> dict:
    lib, role = require_library(session, actor, library_id)
    email = session.execute(select(Profile.email).where(Profile.user_id == lib.owner_id)).scalar_one_or_none()
    return library_dict(lib, role, email, library_stats(session, [lib.id])[lib.id])


def create_library(session: Session, actor: Actor, name: str, description: str | None = None,
                   *, audit_it: bool = True) -> Library:
    name = (name or "").strip()[:200]
    if not name:
        raise Conflict("Library name cannot be empty.")
    lib = Library(owner_id=actor.user_id, name=name, description=(description or "").strip()[:2000] or None)
    session.add(lib)
    session.flush()
    session.refresh(lib)
    if audit_it:
        audit(session, actor, "library.create", library_id=lib.id, details={"name": lib.name})
    return lib


def bootstrap_library(session: Session, user_id: uuid.UUID, email: str) -> None:
    """Give a user their first library ("My library") once."""
    owned = session.execute(
        select(func.count()).select_from(Library).where(Library.owner_id == user_id)
    ).scalar_one()
    if not owned:
        create_library(session, Actor(user_id, email), DEFAULT_LIBRARY_NAME)


def update_library(session: Session, actor: Actor, library_id: uuid.UUID, *,
                   name: str | None, description: str | None) -> None:
    lib, _ = require_library(session, actor, library_id, "owner", lock=True)
    if name is not None:
        name = name.strip()[:200]
        if not name:
            raise Conflict("Library name cannot be empty.")
        if name != lib.name:
            audit(session, actor, "library.rename", library_id=lib.id, details={"from": lib.name, "to": name})
            lib.name = name
    if description is not None:
        lib.description = description.strip()[:2000] or None
    lib.updated_at = func.now()


def library_storage_keys(session: Session, library_ids: list[uuid.UUID]) -> list[str]:
    if not library_ids:
        return []
    return list(
        session.execute(
            select(DocumentVersion.storage_key)
            .join(Document, Document.id == DocumentVersion.document_id)
            .where(Document.library_id.in_(library_ids))
        ).scalars()
    )


def delete_library(sessions: sessionmaker[Session], storage: StorageClient, actor: Actor,
                   library_id: uuid.UUID) -> dict:
    with sessions() as session, session.begin():
        lib, _ = require_library(session, actor, library_id, "owner", lock=True)
        owned = session.execute(
            select(func.count()).select_from(Library).where(Library.owner_id == lib.owner_id)
        ).scalar_one()
        if owned <= 1:
            raise Conflict("Your last library cannot be deleted.")
        keys = library_storage_keys(session, [lib.id])
        audit(session, actor, "library.delete", library_id=lib.id,
              details={"name": lib.name, "files": len(keys)})
        session.execute(text("UPDATE docent.documents SET current_version_id = NULL WHERE library_id = :l"),
                        {"l": lib.id})
        session.delete(lib)
    _safe_delete(storage, keys)
    return {"status": "deleted", "library_id": str(library_id)}


# -------------------------------------------------------------------- members
def list_members(session: Session, actor: Actor, library_id: uuid.UUID) -> list[dict]:
    lib, _ = require_library(session, actor, library_id)
    owner = session.get(Profile, lib.owner_id)
    out = [{"user_id": str(lib.owner_id), "email": owner.email if owner else None, "role": "owner",
            "is_owner": True}]
    rows = session.execute(
        select(LibraryMember, Profile.email)
        .join(Profile, Profile.user_id == LibraryMember.user_id)
        .where(LibraryMember.library_id == library_id)
        .order_by(Profile.email)
    )
    out += [{"user_id": str(m.user_id), "email": email, "role": m.role, "is_owner": False} for m, email in rows]
    return out


def add_member(session: Session, actor: Actor, library_id: uuid.UUID, email: str, role: str) -> dict:
    lib, _ = require_library(session, actor, library_id, "owner", lock=True)
    email = email.strip().lower()
    profile = session.execute(
        select(Profile).where(func.lower(Profile.email) == email).limit(1)
    ).scalar_one_or_none()
    if profile is None:
        raise NotFound("No user with that email.")
    if profile.user_id == lib.owner_id:
        raise Conflict("The owner already has full access.")
    member = session.get(LibraryMember, (library_id, profile.user_id))
    if member is None:
        session.add(LibraryMember(library_id=library_id, user_id=profile.user_id, role=role))
        audit(session, actor, "library.member_add", library_id=library_id,
              details={"user_id": str(profile.user_id), "email": profile.email, "role": role})
    elif member.role != role:
        audit(session, actor, "library.member_role", library_id=library_id,
              details={"user_id": str(profile.user_id), "email": profile.email, "from": member.role, "to": role})
        member.role = role
    return {"user_id": str(profile.user_id), "email": profile.email, "role": role, "is_owner": False}


def change_member_role(session: Session, actor: Actor, library_id: uuid.UUID, user_id: uuid.UUID,
                       role: str) -> dict:
    require_library(session, actor, library_id, "owner", lock=True)
    member = session.get(LibraryMember, (library_id, user_id))
    if member is None:
        raise NotFound("Not a member of this library.")
    email = session.execute(select(Profile.email).where(Profile.user_id == user_id)).scalar_one_or_none()
    if member.role != role:
        audit(session, actor, "library.member_role", library_id=library_id,
              details={"user_id": str(user_id), "email": email, "from": member.role, "to": role})
        member.role = role
    return {"user_id": str(user_id), "email": email, "role": role, "is_owner": False}


def remove_member(session: Session, actor: Actor, library_id: uuid.UUID, user_id: uuid.UUID) -> None:
    # The owner removes anyone; a member may remove themselves ("leave").
    need = "viewer" if user_id == actor.user_id else "owner"
    require_library(session, actor, library_id, need, lock=True)
    member = session.get(LibraryMember, (library_id, user_id))
    if member is None:
        raise NotFound("Not a member of this library.")
    email = session.execute(select(Profile.email).where(Profile.user_id == user_id)).scalar_one_or_none()
    session.delete(member)
    audit(session, actor, "library.member_remove", library_id=library_id,
          details={"user_id": str(user_id), "email": email, "left": user_id == actor.user_id})


# --------------------------------------------------------------- serializers
def version_dict(v: DocumentVersion, current_id: uuid.UUID | None) -> dict[str, Any]:
    return {
        "version_id": str(v.id),
        "version_no": v.version_no,
        "status": v.status,
        "error": v.error,
        "original_filename": v.original_filename,
        "file_type": v.file_type,
        "size_bytes": v.size_bytes,
        "content_hash": v.content_hash,
        "change_note": v.change_note,
        "uploaded_by_email": v.uploaded_by_email,
        "created_at": _iso(v.created_at),
        "processed_at": _iso(v.processed_at),
        "n_parents": v.n_parents,
        "n_children": v.n_children,
        "is_current": v.id == current_id,
    }


def document_dict(doc: Document, versions: list[DocumentVersion], *, library_name: str | None = None,
                  role: str | None = None, with_versions: bool = False) -> dict:
    """``versions`` newest first."""
    current = next((v for v in versions if v.id == doc.current_version_id), None)
    out = {
        "document_id": str(doc.id),
        "library_id": str(doc.library_id),
        "library_name": library_name,
        "can_edit": bool(role and _RANK[role] >= _RANK["editor"]),
        "title": doc.title,
        "file_type": doc.file_type,
        "archived": doc.archived,
        "created_at": _iso(doc.created_at),
        "updated_at": _iso(doc.updated_at),
        "created_by_email": doc.created_by_email,
        "current_version": version_dict(current, doc.current_version_id) if current else None,
        "latest_version": version_dict(versions[0], doc.current_version_id) if versions else None,
        "version_count": len(versions),
    }
    if with_versions:
        out["versions"] = [version_dict(v, doc.current_version_id) for v in versions]
    return out


def versions_by_doc(session: Session, doc_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[DocumentVersion]]:
    out: dict[uuid.UUID, list[DocumentVersion]] = {d: [] for d in doc_ids}
    if not doc_ids:
        return out
    rows = session.execute(
        select(DocumentVersion)
        .where(DocumentVersion.document_id.in_(doc_ids))
        .order_by(DocumentVersion.document_id, DocumentVersion.version_no.desc())
    ).scalars()
    for v in rows:
        out[v.document_id].append(v)
    return out


def list_documents(session: Session, actor: Actor | None, library_id: uuid.UUID | None = None,
                   include_archived: bool = False) -> list[dict]:
    """Documents the actor can see (``actor=None``: everything, operator use)."""
    if actor is None:
        roles = {lid: "owner" for lid in session.execute(select(Library.id)).scalars()}
    else:
        roles = roles_for(session, actor.user_id)
    if library_id is not None:
        if library_id not in roles:
            raise NotFound("Unknown library.")
        lib_ids = [library_id]
    else:
        lib_ids = list(roles)
    if not lib_ids:
        return []
    stmt = (
        select(Document, Library.name)
        .join(Library, Library.id == Document.library_id)
        .where(Document.library_id.in_(lib_ids))
        .order_by(Document.updated_at.desc(), Document.id)
    )
    if not include_archived:
        stmt = stmt.where(Document.archived.is_(False))
    rows = list(session.execute(stmt))
    versions = versions_by_doc(session, [d.id for d, _ in rows])
    return [document_dict(d, versions[d.id], library_name=name, role=roles[d.library_id]) for d, name in rows]


def get_document(session: Session, actor: Actor, document_id: uuid.UUID, *, with_versions: bool = True) -> dict:
    doc, role = require_document(session, actor, document_id)
    name = session.execute(select(Library.name).where(Library.id == doc.library_id)).scalar_one()
    return document_dict(doc, versions_by_doc(session, [doc.id])[doc.id], library_name=name, role=role,
                         with_versions=with_versions)


# -------------------------------------------------------------------- uploads
def find_duplicate(
    session: Session, content_hash: str, library_id: uuid.UUID, document_id: uuid.UUID | None = None
) -> DocumentVersion | None:
    """A non-archived document in this library already serving (or about to
    serve) this content.

    Matches the current version, plus versions still queued/processing so a
    double-submitted upload does not queue the same file twice. Scoped to one
    library: matching across libraries would reveal what other users hold.
    """
    stmt = (
        select(DocumentVersion)
        .join(Document, Document.id == DocumentVersion.document_id)
        .where(
            DocumentVersion.content_hash == content_hash,
            Document.library_id == library_id,
            Document.archived.is_(False),
            or_(Document.current_version_id == DocumentVersion.id,
                DocumentVersion.status.in_(("queued", "processing"))),
        )
        .order_by(DocumentVersion.created_at)
        .limit(1)
    )
    if document_id is not None:
        stmt = stmt.where(Document.id == document_id)
    return session.execute(stmt).scalar_one_or_none()


def owner_usage(session: Session, owner_id: uuid.UUID) -> tuple[int, int]:
    """``(documents, stored bytes)`` across every library the user owns."""
    row = session.execute(
        text(
            """
            SELECT (SELECT count(*) FROM docent.documents d JOIN docent.libraries l ON l.id = d.library_id
                    WHERE l.owner_id = :o),
                   (SELECT coalesce(sum(v.size_bytes), 0) FROM docent.document_versions v
                    JOIN docent.documents d ON d.id = v.document_id
                    JOIN docent.libraries l ON l.id = d.library_id WHERE l.owner_id = :o)
            """
        ),
        {"o": owner_id},
    ).one()
    return int(row[0]), int(row[1])


def check_quota(session: Session, owner_id: uuid.UUID, quota: Quota, *, new_document: bool,
                new_bytes: int) -> None:
    docs, used = owner_usage(session, owner_id)
    if new_document and quota.max_documents and docs + 1 > quota.max_documents:
        raise UploadRejected(f"Document limit reached ({quota.max_documents}).")
    if quota.max_bytes and used + new_bytes > quota.max_bytes:
        raise UploadRejected(
            f"Storage quota reached ({used / (1024 * 1024):.1f} of {quota.max_storage_mb:g} MB)."
        )


def _lock_owner(session: Session, owner_id: uuid.UUID) -> None:
    """Serialise quota checks per owner (two uploads cannot both squeeze in)."""
    session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:o, 7206))"), {"o": str(owner_id)})


def _new_version(
    doc_id: uuid.UUID, file: ValidatedFile, version_no: int, actor: Actor, change_note: str | None
) -> DocumentVersion:
    vid = uuid.uuid4()
    return DocumentVersion(
        id=vid,
        document_id=doc_id,
        version_no=version_no,
        status="queued",
        original_filename=file.name,
        file_type=file.file_type,
        size_bytes=len(file.data),
        content_hash=file.content_hash,
        storage_key=storage_key(doc_id, vid, file.suffix),
        change_note=(change_note or None),
        uploaded_by=actor.user_id,
        uploaded_by_email=actor.email,
    )


def create_document(
    sessions: sessionmaker[Session],
    storage: StorageClient,
    actor: Actor,
    library_id: uuid.UUID,
    file: ValidatedFile,
    change_note: str | None = None,
    *,
    quota: Quota | None = None,
    max_attempts: int = 3,
    skip_permission: bool = False,
) -> dict[str, Any]:
    """Store ``file`` as version 1 of a new document in a library and queue it.

    Permission problems raise (NotFound / Forbidden); per-file problems
    (duplicate, quota) come back as a result.
    """
    quota = quota or Quota()
    with sessions() as session:
        if skip_permission:
            lib = session.get(Library, library_id)
            if lib is None:
                raise NotFound("Unknown library.")
        else:
            lib, _ = require_library(session, actor, library_id, "editor")
        owner_id = lib.owner_id
        dup = find_duplicate(session, file.content_hash, library_id)
        if dup is not None:
            return {"status": "duplicate", "source": file.name, "document_id": str(dup.document_id)}
        check_quota(session, owner_id, quota, new_document=True, new_bytes=len(file.data))

    doc_id = uuid.uuid4()
    version = _new_version(doc_id, file, 1, actor, change_note)
    storage.upload(version.storage_key, file.data, file.content_type)
    try:
        with sessions() as session, session.begin():
            _lock_owner(session, owner_id)
            check_quota(session, owner_id, quota, new_document=True, new_bytes=len(file.data))
            doc = Document(
                id=doc_id,
                library_id=library_id,
                title=Path(file.name).stem or file.name,
                file_type=file.file_type,
                created_by=actor.user_id,
                created_by_email=actor.email,
            )
            session.add(doc)
            session.flush()
            session.add(version)
            session.flush()
            session.add(IngestionJob(version_id=version.id, max_attempts=max_attempts))
            audit(session, actor, "document.create", document=doc, version_no=1,
                  details={"filename": file.name})
            audit(session, actor, "version.upload", document=doc, version_no=1,
                  details={"filename": file.name, "size_bytes": len(file.data)})
    except Exception:
        _safe_delete(storage, [version.storage_key])
        raise
    return {
        "status": "queued",
        "source": file.name,
        "document_id": str(doc_id),
        "version_id": str(version.id),
        "version_no": 1,
    }


def add_version(
    sessions: sessionmaker[Session],
    storage: StorageClient,
    actor: Actor,
    document_id: uuid.UUID,
    file: ValidatedFile,
    change_note: str | None = None,
    *,
    quota: Quota | None = None,
    max_attempts: int = 3,
) -> dict[str, Any]:
    quota = quota or Quota()
    with sessions() as session:
        doc, _ = require_document(session, actor, document_id, "editor")
        owner_id = session.execute(select(Library.owner_id).where(Library.id == doc.library_id)).scalar_one()
        dup = find_duplicate(session, file.content_hash, doc.library_id, document_id)
        if dup is not None:
            return {
                "status": "duplicate",
                "document_id": str(document_id),
                "version_id": str(dup.id),
                "version_no": dup.version_no,
            }
        check_quota(session, owner_id, quota, new_document=False, new_bytes=len(file.data))

    version = _new_version(document_id, file, 0, actor, change_note)
    storage.upload(version.storage_key, file.data, file.content_type)
    try:
        with sessions() as session, session.begin():
            _lock_owner(session, owner_id)
            check_quota(session, owner_id, quota, new_document=False, new_bytes=len(file.data))
            doc = lock_document(session, document_id)
            last = session.execute(
                select(func.coalesce(func.max(DocumentVersion.version_no), 0)).where(
                    DocumentVersion.document_id == document_id
                )
            ).scalar_one()
            version.version_no = last + 1
            session.add(version)
            session.flush()
            session.add(IngestionJob(version_id=version.id, max_attempts=max_attempts))
            doc.updated_at = func.now()
            audit(session, actor, "version.upload", document=doc, version_no=version.version_no,
                  details={"filename": file.name, "size_bytes": len(file.data)})
    except Exception:
        _safe_delete(storage, [version.storage_key])
        raise
    return {
        "status": "queued",
        "document_id": str(document_id),
        "version_id": str(version.id),
        "version_no": version.version_no,
    }


def _safe_delete(storage: StorageClient, keys: list[str]) -> None:
    if not keys:
        return
    try:
        storage.delete(keys)
    except Exception:  # noqa: BLE001 - an orphaned object is not worth failing over
        logger.warning("Could not delete %d stored object(s)", len(keys), exc_info=True)


# ------------------------------------------------------------------ mutations
def _version_of(session: Session, document_id: uuid.UUID, version_id: uuid.UUID) -> DocumentVersion:
    v = session.get(DocumentVersion, version_id)
    if v is None or v.document_id != document_id:
        raise NotFound("Unknown version.")
    return v


def switch_current(session: Session, actor: Actor, document_id: uuid.UUID, version_id: uuid.UUID) -> None:
    doc, _ = require_document(session, actor, document_id, "editor", lock=True)
    v = _version_of(session, document_id, version_id)
    if v.status != "ready":
        raise Conflict("Only a ready version can be made current.")
    if doc.current_version_id == v.id:
        return
    previous = doc.current_version_id
    set_current(session, doc, v)
    audit(session, actor, "version.set_current", document=doc, version_no=v.version_no,
          details={"previous_version_id": str(previous) if previous else None})


def patch_document(
    session: Session, actor: Actor, document_id: uuid.UUID, *, title: str | None, archived: bool | None
) -> None:
    doc, _ = require_document(session, actor, document_id, "editor", lock=True)
    if title is not None:
        title = title.strip()
        if not title:
            raise Conflict("Title cannot be empty.")
        if title != doc.title:
            old = doc.title
            doc.title = title[:300]
            audit(session, actor, "document.rename", document=doc, details={"from": old, "to": doc.title})
    if archived is not None and archived != doc.archived:
        doc.archived = archived
        session.flush()
        refresh_active(session, doc.id)
        audit(session, actor, "document.archive" if archived else "document.restore", document=doc)
    doc.updated_at = func.now()


def delete_document(
    sessions: sessionmaker[Session], storage: StorageClient, actor: Actor | None, document_id: uuid.UUID
) -> dict:
    """``actor=None`` skips the permission check (operator CLI)."""
    with sessions() as session, session.begin():
        if actor is None:
            doc = lock_document(session, document_id)
            actor = Actor(None, "cli")
        else:
            doc, _ = require_document(session, actor, document_id, "editor", lock=True)
        keys = list(
            session.execute(
                select(DocumentVersion.storage_key).where(DocumentVersion.document_id == document_id)
            ).scalars()
        )
        audit(session, actor, "document.delete", document=doc, details={"versions": len(keys)})
        # Break the circular reference before the cascade.
        doc.current_version_id = None
        session.flush()
        session.delete(doc)
    _safe_delete(storage, keys)
    return {"status": "deleted", "document_id": str(document_id)}


def delete_version(
    sessions: sessionmaker[Session],
    storage: StorageClient,
    actor: Actor,
    document_id: uuid.UUID,
    version_id: uuid.UUID,
) -> dict:
    with sessions() as session, session.begin():
        doc, _ = require_document(session, actor, document_id, "editor", lock=True)
        v = _version_of(session, document_id, version_id)
        if doc.current_version_id == v.id:
            raise Conflict("The current version cannot be deleted; make another version current first.")
        remaining = session.execute(
            select(func.count()).select_from(DocumentVersion).where(DocumentVersion.document_id == document_id)
        ).scalar_one()
        if remaining <= 1:
            raise Conflict("A document's only version cannot be deleted; delete the document instead.")
        key = v.storage_key
        audit(session, actor, "version.delete", document=doc, version_no=v.version_no)
        session.delete(v)
        doc.updated_at = func.now()
    _safe_delete(storage, [key])
    return {"status": "deleted"}


def download_url(
    session: Session, storage: StorageClient, actor: Actor, document_id: uuid.UUID, version_id: uuid.UUID,
    expires_in: int,
) -> str:
    require_document(session, actor, document_id)
    v = _version_of(session, document_id, version_id)
    return storage.signed_url(v.storage_key, expires_in, download_name=v.original_filename)


def diff_versions(
    session: Session, actor: Actor, document_id: uuid.UUID, from_id: uuid.UUID, to_id: uuid.UUID,
    max_bytes: int = DIFF_MAX_BYTES,
) -> dict[str, Any]:
    require_document(session, actor, document_id)
    a = _version_of(session, document_id, from_id)
    b = _version_of(session, document_id, to_id)
    if a.extracted_text is None or b.extracted_text is None:
        raise Conflict("Both versions must be processed (ready) before they can be compared.")
    lines = difflib.unified_diff(
        a.extracted_text.splitlines(),
        b.extracted_text.splitlines(),
        fromfile=f"v{a.version_no} {a.original_filename}",
        tofile=f"v{b.version_no} {b.original_filename}",
        n=3,
        lineterm="",
    )
    out: list[str] = []
    size = added = removed = 0
    truncated = False
    for line in lines:
        if line.startswith("+") and not line.startswith("+++"):
            added += 1
        elif line.startswith("-") and not line.startswith("---"):
            removed += 1
        if truncated:
            continue
        line += "\n"
        encoded = len(line.encode("utf-8"))
        if size + encoded > max_bytes:
            truncated = True
            continue
        out.append(line)
        size += encoded
    return {
        "from_version_no": a.version_no,
        "to_version_no": b.version_no,
        "diff": "".join(out),
        "added": added,
        "removed": removed,
        "truncated": truncated,
    }


def library_activity(session: Session, actor: Actor, library_id: uuid.UUID, limit: int) -> list[dict]:
    require_library(session, actor, library_id)
    rows = session.execute(
        select(AuditLog).where(AuditLog.library_id == library_id)
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).limit(limit)
    ).scalars()
    return [audit_item(a) for a in rows]


# ---------------------------------------------------------------- chat scope
def resolve_scope(
    session: Session, user_id: uuid.UUID, library_ids: list[uuid.UUID], document_ids: list[uuid.UUID]
) -> tuple[list[uuid.UUID], list[uuid.UUID], bool]:
    """``(libraries, documents, empty)`` the user may search right now.

    The stored scope is intersected with current access, so a revoked share
    silently drops out. ``documents`` empty means all documents in the
    libraries. ``empty`` is True when nothing is left to search.
    """
    access = set(accessible_library_ids(session, user_id))
    libs = [lid for lid in library_ids if lid in access]
    if not libs:
        return [], [], True
    docs: list[uuid.UUID] = []
    if document_ids:
        docs = list(
            session.execute(
                select(Document.id).where(Document.id.in_(document_ids), Document.library_id.in_(libs))
            ).scalars()
        )
        if not docs:
            return libs, [], True
    return libs, docs, False
