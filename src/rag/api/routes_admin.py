"""Admin routes: users (Supabase admin API + profiles), stats, metrics, audit."""

import logging
import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert

from rag.api.deps import require_admin, services_dependency
from rag.api.routes_chat import metric_item
from rag.api.services import AppServices
from rag.auth import CurrentUser
from rag.db.models import AuditLog, Conversation, Document, DocumentVersion, Library, Profile, QueryMetric
from rag.library import _safe_delete, audit, audit_item, library_storage_keys
from rag.supabase_admin import AdminApiError

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/admin")

_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _iso(dt) -> str | None:
    if dt is None:
        return None
    return dt.isoformat() if isinstance(dt, datetime) else str(dt)


def _admin_api(services: AppServices):
    if services.user_admin is None:
        raise HTTPException(status_code=503, detail="User management needs SUPABASE_URL and SUPABASE_SECRET_KEY.")
    return services.user_admin


def _api_error(exc: AdminApiError) -> HTTPException:
    if 400 <= exc.status < 500:
        # GoTrue answers 422 for "already registered"; FastAPI's 422 means a
        # malformed body, so report a conflict instead.
        if "already" in str(exc).lower():
            return HTTPException(status_code=409, detail="A user with this email already exists.")
        return HTTPException(status_code=400, detail=str(exc) or "Request rejected.")
    return HTTPException(status_code=502, detail="The authentication service is unavailable.")


# ----------------------------------------------------------------------- users
@router.get("/users")
def list_users(
    _: CurrentUser = Depends(require_admin),
    services: AppServices = Depends(services_dependency),
) -> dict:
    admins = services.settings.admin_email_set
    with services.sessions() as session:
        profiles = {p.user_id: p for p in session.execute(select(Profile)).scalars()}
        usage = _usage_by_owner(session)
    users = []
    if services.user_admin is not None:
        try:
            remote = services.user_admin.list_users()
        except AdminApiError as exc:
            raise _api_error(exc)
        for u in remote:
            try:
                uid = uuid.UUID(str(u.get("id")))
            except ValueError:
                continue
            p = profiles.pop(uid, None)
            email = u.get("email") or (p.email if p else "")
            users.append({
                "user_id": str(uid),
                "email": email,
                "role": p.role if p else ("admin" if email.lower() in admins else "member"),
                "created_at": u.get("created_at") or (_iso(p.created_at) if p else None),
                "last_sign_in_at": u.get("last_sign_in_at"),
                "last_seen_at": _iso(p.last_seen_at) if p else None,
            })
    else:
        for p in profiles.values():
            users.append({
                "user_id": str(p.user_id), "email": p.email, "role": p.role,
                "created_at": _iso(p.created_at), "last_sign_in_at": None,
                "last_seen_at": _iso(p.last_seen_at),
            })
    for u in users:
        u.update(usage.get(uuid.UUID(u["user_id"]), {"library_count": 0, "document_count": 0, "storage_bytes": 0}))
    users.sort(key=lambda u: (u["email"] or "").lower())
    return {"users": users}


def _usage_by_owner(session) -> dict[uuid.UUID, dict]:
    out: dict[uuid.UUID, dict] = {}
    for owner, n in session.execute(select(Library.owner_id, func.count()).group_by(Library.owner_id)):
        out[owner] = {"library_count": n, "document_count": 0, "storage_bytes": 0}
    for owner, n in session.execute(
        select(Library.owner_id, func.count()).join(Document, Document.library_id == Library.id)
        .group_by(Library.owner_id)
    ):
        out[owner]["document_count"] = n
    for owner, n in session.execute(
        select(Library.owner_id, func.coalesce(func.sum(DocumentVersion.size_bytes), 0))
        .join(Document, Document.library_id == Library.id)
        .join(DocumentVersion, DocumentVersion.document_id == Document.id)
        .group_by(Library.owner_id)
    ):
        out[owner]["storage_bytes"] = int(n)
    return out


class NewUser(BaseModel):
    email: str = Field(..., min_length=3, max_length=320)
    role: Literal["member", "admin"] = "member"
    password: str | None = Field(default=None, min_length=6, max_length=128)

    @field_validator("email")
    @classmethod
    def _email(cls, v: str) -> str:
        v = v.strip().lower()
        if not _EMAIL.match(v):
            raise ValueError("Invalid email address.")
        return v


def _upsert_profile(session, user_id: uuid.UUID, email: str, role: str) -> None:
    session.execute(
        pg_insert(Profile)
        .values(user_id=user_id, email=email, role=role)
        .on_conflict_do_update(index_elements=["user_id"], set_={"role": role, "email": email})
    )


@router.post("/users")
def create_user(
    body: NewUser,
    admin: CurrentUser = Depends(require_admin),
    services: AppServices = Depends(services_dependency),
) -> dict:
    api = _admin_api(services)
    try:
        if body.password:
            created = api.create_user(body.email, body.password)
            link = None
        else:
            redirect = f"{services.settings.app_url}/auth/callback?next=/auth/set-password"
            created, link = api.invite_link(body.email, redirect)
    except AdminApiError as exc:
        raise _api_error(exc)
    try:
        user_id = uuid.UUID(str(created.get("id")))
    except (TypeError, ValueError):
        raise HTTPException(status_code=502, detail="The authentication service returned no user id.")
    with services.sessions() as session, session.begin():
        _upsert_profile(session, user_id, body.email, body.role)
        audit(session, admin.actor, "user.create" if body.password else "user.invite",
              details={"user_id": str(user_id), "email": body.email, "role": body.role})
    out = {"user_id": str(user_id), "email": body.email, "role": body.role}
    if link is not None:
        out["invite_link"] = link
    return out


class RoleChange(BaseModel):
    role: Literal["member", "admin"]


@router.patch("/users/{user_id}")
def change_role(
    user_id: uuid.UUID,
    body: RoleChange,
    admin: CurrentUser = Depends(require_admin),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session, session.begin():
        # Serialise role changes so two admins cannot demote each other at once.
        session.execute(select(func.pg_advisory_xact_lock(7_206_310_002)))
        p = session.get(Profile, user_id, with_for_update=True)
        if p is None:
            email = ""
            if services.user_admin is not None:
                match = [u for u in services.user_admin.list_users() if str(u.get("id")) == str(user_id)]
                if match:
                    email = match[0].get("email") or ""
            if not email:
                raise HTTPException(status_code=404, detail="Unknown user.")
            p = Profile(user_id=user_id, email=email, role="member")
            session.add(p)
            session.flush()
        if p.role == "admin" and body.role == "member":
            admins = session.execute(
                select(func.count()).select_from(Profile).where(Profile.role == "admin")
            ).scalar_one()
            if admins <= 1:
                raise HTTPException(status_code=409, detail="Cannot demote the last admin.")
        old = p.role
        p.role = body.role
        if old != body.role:
            audit(session, admin.actor, "user.role",
                  details={"user_id": str(user_id), "email": p.email, "from": old, "to": body.role})
        return {"user_id": str(user_id), "email": p.email, "role": p.role}


@router.delete("/users/{user_id}")
def delete_user(
    user_id: uuid.UUID,
    admin: CurrentUser = Depends(require_admin),
    services: AppServices = Depends(services_dependency),
) -> dict:
    if user_id == admin.user_id:
        raise HTTPException(status_code=409, detail="You cannot delete your own account.")
    if services.user_admin is not None:
        try:
            services.user_admin.delete_user(str(user_id))
        except AdminApiError as exc:
            raise _api_error(exc)
    with services.sessions() as session, session.begin():
        p = session.get(Profile, user_id)
        email = p.email if p else None
        owned = list(session.execute(select(Library.id).where(Library.owner_id == user_id)).scalars())
        keys = library_storage_keys(session, owned)
        # Their conversations, owned libraries (documents, chunks) and
        # memberships all cascade from the profile.
        session.execute(delete(Conversation).where(Conversation.user_id == user_id))
        if owned:
            session.execute(
                Document.__table__.update().where(Document.library_id.in_(owned)).values(current_version_id=None)
            )
        if p is not None:
            session.delete(p)
        audit(session, admin.actor, "user.delete",
              details={"user_id": str(user_id), "email": email, "libraries": len(owned), "files": len(keys)})
    _safe_delete(services.storage, keys)
    return {"status": "deleted", "user_id": str(user_id)}


# ----------------------------------------------------------------- insights
@router.get("/metrics")
def all_metrics(
    limit: int = Query(default=500, ge=1, le=5000),
    _: CurrentUser = Depends(require_admin),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session:
        rows = session.execute(
            select(QueryMetric, Profile.email)
            .outerjoin(Profile, Profile.user_id == QueryMetric.user_id)
            .order_by(QueryMetric.created_at.desc(), QueryMetric.id.desc())
            .limit(limit)
        )
        return {"items": [{**metric_item(m), "user_email": email} for m, email in rows]}


@router.get("/stats")
def stats(
    _: CurrentUser = Depends(require_admin),
    services: AppServices = Depends(services_dependency),
) -> dict:
    now = datetime.now(UTC)
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)

    def count(session, model, *where):
        return session.execute(select(func.count()).select_from(model).where(*where)).scalar_one()

    with services.sessions() as session:
        return {
            "users": count(session, Profile),
            "admins": count(session, Profile, Profile.role == "admin"),
            "libraries": count(session, Library),
            "documents": count(session, Document, Document.archived.is_(False)),
            "storage_bytes": int(session.execute(
                select(func.coalesce(func.sum(DocumentVersion.size_bytes), 0))).scalar_one()),
            "versions": count(session, DocumentVersion),
            "conversations": count(session, Conversation),
            "questions_today": count(session, QueryMetric, QueryMetric.created_at >= today),
            "questions_7d": count(session, QueryMetric, QueryMetric.created_at >= now - timedelta(days=7)),
        }


@router.get("/audit")
def audit_log(
    limit: int = Query(default=100, ge=1, le=1000),
    _: CurrentUser = Depends(require_admin),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session:
        rows = session.execute(
            select(AuditLog).order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).limit(limit)
        ).scalars()
        return {"items": [audit_item(a) for a in rows]}
