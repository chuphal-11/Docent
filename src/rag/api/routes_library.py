"""Libraries (with members, explorer, activity) and their versioned documents.

Every check is against the caller's role on the library (owner / editor /
viewer). A library the caller has no role on is a 404, as is anything in it.
"""

import logging
import time
import uuid
from typing import Literal
from urllib.parse import quote, unquote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import RedirectResponse, Response
from pydantic import BaseModel, Field, field_validator

from rag import explorer, library
from rag.api.deps import current_user, services_dependency
from rag.api.services import AppServices
from rag.auth import CurrentUser
from rag.logging_conf import request_id_var
from rag.storage import LocalStorage

logger = logging.getLogger(__name__)
router = APIRouter()


def _generic_error(what: str) -> str:
    return f"Could not {what} this file (request id {request_id_var.get()})."


# ----------------------------------------------------------------- libraries
class NewLibrary(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)


class PatchLibrary(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)


class NewMember(BaseModel):
    email: str = Field(..., min_length=3, max_length=320)
    role: Literal["viewer", "editor"] = "viewer"

    @field_validator("email")
    @classmethod
    def _norm(cls, v: str) -> str:
        return v.strip().lower()


class MemberRole(BaseModel):
    role: Literal["viewer", "editor"]


@router.get("/libraries")
def list_libraries(user: CurrentUser = Depends(current_user),
                   services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session:
        return {"libraries": library.list_libraries(session, user.actor)}


@router.post("/libraries")
def create_library(body: NewLibrary, user: CurrentUser = Depends(current_user),
                   services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session, session.begin():
        lib = library.create_library(session, user.actor, body.name, body.description)
        lib_id = lib.id
    with services.sessions() as session:
        return library.get_library(session, user.actor, lib_id)


@router.get("/libraries/{library_id}")
def get_library(library_id: uuid.UUID, user: CurrentUser = Depends(current_user),
                services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session:
        return library.get_library(session, user.actor, library_id)


@router.patch("/libraries/{library_id}")
def patch_library(library_id: uuid.UUID, body: PatchLibrary, user: CurrentUser = Depends(current_user),
                  services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session, session.begin():
        library.update_library(session, user.actor, library_id, name=body.name, description=body.description)
    with services.sessions() as session:
        return library.get_library(session, user.actor, library_id)


@router.delete("/libraries/{library_id}")
def delete_library(library_id: uuid.UUID, user: CurrentUser = Depends(current_user),
                   services: AppServices = Depends(services_dependency)) -> dict:
    return library.delete_library(services.sessions, services.storage, user.actor, library_id)


@router.get("/libraries/{library_id}/members")
def list_members(library_id: uuid.UUID, user: CurrentUser = Depends(current_user),
                 services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session:
        return {"members": library.list_members(session, user.actor, library_id)}


@router.post("/libraries/{library_id}/members")
def add_member(library_id: uuid.UUID, body: NewMember, user: CurrentUser = Depends(current_user),
               services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session, session.begin():
        return library.add_member(session, user.actor, library_id, body.email, body.role)


@router.patch("/libraries/{library_id}/members/{user_id}")
def change_member(library_id: uuid.UUID, user_id: uuid.UUID, body: MemberRole,
                  user: CurrentUser = Depends(current_user),
                  services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session, session.begin():
        return library.change_member_role(session, user.actor, library_id, user_id, body.role)


@router.delete("/libraries/{library_id}/members/{user_id}")
def remove_member(library_id: uuid.UUID, user_id: uuid.UUID, user: CurrentUser = Depends(current_user),
                  services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session, session.begin():
        library.remove_member(session, user.actor, library_id, user_id)
    return {"status": "removed", "user_id": str(user_id)}


@router.get("/libraries/{library_id}/tree")
def library_tree(library_id: uuid.UUID, user: CurrentUser = Depends(current_user),
                 services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session:
        return explorer.tree(session, user.actor, library_id)


@router.get("/libraries/{library_id}/map")
def library_map(library_id: uuid.UUID, max_points: int = Query(default=1500, ge=10, le=5000),
                user: CurrentUser = Depends(current_user),
                services: AppServices = Depends(services_dependency)) -> dict:
    max_points = min(max_points, services.settings.map_max_points)
    with services.sessions() as session:
        return explorer.embedding_map(session, user.actor, library_id, max_points)


@router.get("/libraries/{library_id}/activity")
def library_activity(library_id: uuid.UUID, limit: int = Query(default=100, ge=1, le=1000),
                     user: CurrentUser = Depends(current_user),
                     services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session:
        return {"items": library.library_activity(session, user.actor, library_id, limit)}


# ----------------------------------------------------------------- documents
@router.get("/documents")
def list_documents(
    library_id: uuid.UUID | None = None,
    include_archived: bool = False,
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session:
        return {"documents": library.list_documents(session, user.actor, library_id, include_archived)}


@router.get("/documents/{document_id}")
def get_document(document_id: uuid.UUID, user: CurrentUser = Depends(current_user),
                 services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session:
        return library.get_document(session, user.actor, document_id)


@router.post("/documents", status_code=202)
def upload_documents(
    library_id: uuid.UUID = Form(...),
    files: list[UploadFile] = File(...),
    change_note: str | None = Form(default=None, max_length=1000),
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    """Each file becomes a NEW document (version 1) in ``library_id`` (editor+).
    Per-file results, in order."""
    s = services.settings
    with services.sessions() as session:
        library.require_library(session, user.actor, library_id, "editor")
    if len(files) > s.max_files_per_request:
        raise HTTPException(status_code=400, detail=f"Too many files: at most {s.max_files_per_request} per request.")
    results = []
    for f in files:
        source = library.display_name(f.filename) or (f.filename or "")
        try:
            vf = library.validate_upload(f.filename, f.file, s.max_upload_bytes)
            results.append(
                library.create_document(services.sessions, services.storage, user.actor, library_id, vf,
                                        change_note, quota=s.quota, max_attempts=s.ingest_max_attempts)
            )
        except library.UploadRejected as exc:
            logger.info("Rejected upload %r: %s", source, exc)
            results.append({"status": "error", "source": source, "error": str(exc)})
        except (library.NotFound, library.Forbidden):
            raise
        except Exception:  # noqa: BLE001 - one bad file must not abort the batch
            logger.exception("Upload failed for %r", source)
            results.append({"status": "error", "source": source, "error": _generic_error("store")})
    if any(r["status"] == "queued" for r in results):
        services.notify_worker()
    return {"results": results}


@router.post("/documents/{document_id}/versions", status_code=202)
def upload_version(
    document_id: uuid.UUID,
    file: UploadFile = File(...),
    change_note: str | None = Form(default=None, max_length=1000),
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    s = services.settings
    with services.sessions() as session:
        library.require_document(session, user.actor, document_id, "editor")  # before reading the body
    try:
        vf = library.validate_upload(file.filename, file.file, s.max_upload_bytes)
        out = library.add_version(services.sessions, services.storage, user.actor, document_id, vf,
                                  change_note, quota=s.quota, max_attempts=s.ingest_max_attempts)
    except library.UploadRejected as exc:
        return {"status": "error", "document_id": str(document_id), "error": str(exc)}
    except (library.NotFound, library.Forbidden):
        raise
    except Exception:  # noqa: BLE001
        logger.exception("Version upload failed for document %s", document_id)
        return {"status": "error", "document_id": str(document_id), "error": _generic_error("store")}
    if out["status"] == "queued":
        services.notify_worker()
    return out


class CurrentRequest(BaseModel):
    version_id: uuid.UUID


@router.post("/documents/{document_id}/current")
def set_current(document_id: uuid.UUID, body: CurrentRequest, user: CurrentUser = Depends(current_user),
                services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session, session.begin():
        library.switch_current(session, user.actor, document_id, body.version_id)
    with services.sessions() as session:
        return library.get_document(session, user.actor, document_id, with_versions=False)


class PatchDocument(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    archived: bool | None = None


@router.patch("/documents/{document_id}")
def patch_document(document_id: uuid.UUID, body: PatchDocument, user: CurrentUser = Depends(current_user),
                   services: AppServices = Depends(services_dependency)) -> dict:
    with services.sessions() as session, session.begin():
        library.patch_document(session, user.actor, document_id, title=body.title, archived=body.archived)
    with services.sessions() as session:
        return library.get_document(session, user.actor, document_id, with_versions=False)


@router.delete("/documents/{document_id}")
def delete_document(document_id: uuid.UUID, user: CurrentUser = Depends(current_user),
                    services: AppServices = Depends(services_dependency)) -> dict:
    return library.delete_document(services.sessions, services.storage, user.actor, document_id)


@router.delete("/documents/{document_id}/versions/{version_id}")
def delete_version(document_id: uuid.UUID, version_id: uuid.UUID, user: CurrentUser = Depends(current_user),
                   services: AppServices = Depends(services_dependency)) -> dict:
    return library.delete_version(services.sessions, services.storage, user.actor, document_id, version_id)


@router.get("/documents/{document_id}/versions/{version_id}/download")
def download_version(
    document_id: uuid.UUID,
    version_id: uuid.UUID,
    request: Request,
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> RedirectResponse:
    with services.sessions() as session:
        url = library.download_url(session, services.storage, user.actor, document_id, version_id,
                                   services.settings.signed_url_seconds)
    if url.startswith("/"):
        url = str(request.base_url).rstrip("/") + url
    return RedirectResponse(url, status_code=302, headers={"Cache-Control": "no-store"})


@router.get("/documents/{document_id}/diff")
def diff_versions(
    document_id: uuid.UUID,
    from_: uuid.UUID = Query(alias="from"),
    to: uuid.UUID = Query(),
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session:
        return library.diff_versions(session, user.actor, document_id, from_, to)


# Download target for LocalStorage's signed links (dev/tests only). The HMAC
# signature is the authorisation, as with a Supabase signed URL.
@router.get("/storage/local/{key:path}", include_in_schema=False)
def local_storage_object(
    key: str,
    exp: int,
    sig: str,
    download: str | None = None,
    services: AppServices = Depends(services_dependency),
) -> Response:
    storage = services.storage
    key = unquote(key)
    if not isinstance(storage, LocalStorage) or not storage.verify(key, exp, sig) or exp < time.time():
        raise HTTPException(status_code=404, detail="Not found.")
    data = storage.download(key)
    name = download or key.rsplit("/", 1)[-1]
    return Response(
        data,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}",
                 "Cache-Control": "no-store"},
    )
