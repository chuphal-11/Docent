"""FastAPI application: Docent's multi-user API (Phase 3).

The full, generated API reference is served at ``/docs`` (OpenAPI). In short:

* ``GET /health``, ``/health/live``, ``/health/ready`` — no auth.
* ``GET /me``.
* ``/libraries`` (per-user, shareable: members, tree, map, activity) and
  ``/documents`` (+ versions, current switch, archive, delete, download,
  diff). Access comes from the caller's role on the library.
* ``/conversations`` (per user, scoped to libraries, shareable read-only via
  ``/shared/{id}``) and ``POST /chat`` (NDJSON stream).
* ``GET /metrics`` (own) and ``/admin/*`` (users, metrics, stats, audit).

Run with ``uvicorn rag.api.main:app``; ingestion runs in ``docent worker``,
in-process with ``INGEST_INLINE=true``, or both via ``docent serve-all``.
"""

import logging
import re
import uuid
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.datastructures import MutableHeaders

from rag.api import routes_admin, routes_chat, routes_library
from rag.api.deps import current_user, request_id, services_dependency
from rag.auth import CurrentUser
from rag.config import get_settings
from rag.library import Conflict, Forbidden, NotFound
from rag.logging_conf import request_id_var, setup_logging
from rag.ratelimit import RateLimited, UserRateLimited

setup_logging()
logger = logging.getLogger(__name__)

# Accept a client-supplied request id only if it is short and boring.
_CLIENT_REQUEST_ID = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_UPLOAD_PATH = re.compile(r"^/documents(/[0-9a-fA-F-]{36}/versions)?/?$")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Build the services (loads the embedding model) once at startup so the
    # first request isn't penalised. Honour a dependency override so tests can
    # run the lifespan against fakes.
    app.state.ready = False
    factory = app.dependency_overrides.get(services_dependency, services_dependency)
    services = factory()
    settings = services.settings
    if settings.is_prod and settings.auth_mode == "dev":  # also enforced by Settings
        raise RuntimeError("Refusing to start: ENV=prod with AUTH_MODE=dev.")
    if settings.auto_migrate and services.engine is not None:
        from rag import migrate

        migrate.upgrade(services.engine)
        try:
            services.storage.ensure_bucket()
        except Exception:  # noqa: BLE001
            logger.exception("Could not ensure the storage bucket exists")
    if settings.ingest_inline:
        services.start_inline_worker()
    app.state.ready = True
    logger.info("Docent API ready (auth=%s, storage=%s, redis=%s, inline worker=%s)",
                settings.auth_mode, settings.resolved_storage_backend,
                "on" if services.redis is not None else "off", settings.ingest_inline)
    try:
        yield
    finally:
        app.state.ready = False
        services.stop_inline_worker()


app = FastAPI(title="Docent API", version="0.5.0", lifespan=lifespan)
app.state.ready = False


# ----------------------------------------------------------------- middleware
class RequestIDMiddleware:
    """Tag every request with an id: honoured from ``X-Request-ID`` when sane,
    otherwise generated; echoed in the response header and attached to logs."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        incoming = ""
        for name, value in scope.get("headers", []):
            if name == b"x-request-id":
                incoming = value.decode("latin-1")
                break
        rid = incoming if _CLIENT_REQUEST_ID.match(incoming) else uuid.uuid4().hex
        scope.setdefault("state", {})["request_id"] = rid

        async def send_with_id(message):
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)["X-Request-ID"] = rid
            await send(message)

        started = False

        async def send_tracked(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send_with_id(message)

        token = request_id_var.set(rid)
        try:
            await self.app(scope, receive, send_tracked)
        except Exception:
            # Last-resort handler, inside this middleware so the response still
            # carries the request id. Never leak the exception text.
            logger.exception("Unhandled error on %s %s", scope.get("method"), scope.get("path"))
            if started:
                raise
            response = JSONResponse(
                status_code=500,
                content={"detail": f"Internal server error (request id {rid}).", "request_id": rid},
            )
            await response(scope, receive, send_with_id)
        finally:
            request_id_var.reset(token)


class UploadSizeGuard:
    """Reject an oversized upload body before it is parsed and spooled.

    Starlette writes the whole multipart body to temp files before the endpoint
    runs, so the per-file cap enforced while reading cannot protect the disk on
    its own. This checks the declared ``Content-Length`` against the largest
    legitimate request (max files x max size, plus multipart overhead).
    Requests without a length (chunked) still hit the per-file cap.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if (
            scope["type"] == "http"
            and scope.get("method") == "POST"
            and _UPLOAD_PATH.match(scope.get("path", ""))
        ):
            overrides = getattr(scope.get("app"), "dependency_overrides", {})
            try:
                settings = overrides.get(services_dependency, services_dependency)().settings
            except Exception:  # noqa: BLE001 - services not built yet
                settings = get_settings()
            limit = settings.max_files_per_request * settings.max_upload_bytes + 1024 * 1024
            for name, value in scope.get("headers", []):
                if name == b"content-length":
                    try:
                        too_big = int(value) > limit
                    except ValueError:
                        too_big = False
                    if too_big:
                        response = JSONResponse(status_code=413, content={"detail": "Upload too large."})
                        await response(scope, receive, send)
                        return
                    break
        await self.app(scope, receive, send)


app.add_middleware(UploadSizeGuard)
app.add_middleware(RequestIDMiddleware)

# Allow the Next.js frontend (separate origin) to call the API. In dev the
# regex covers any localhost port; in ENV=prod only CORS_ORIGINS applies.
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origin_list,
    allow_origin_regex=get_settings().cors_origin_regex or None,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["X-Request-ID", "Retry-After"],
)


# ------------------------------------------------------------ error handling
@app.exception_handler(RateLimited)
async def _rate_limited(request: Request, exc: RateLimited) -> JSONResponse:
    if isinstance(exc, UserRateLimited):
        detail = f"{exc} Try again in {exc.retry_after}s."
    else:
        detail = ("Too many requests: the answer model's token budget is used up. "
                  f"Try again in {exc.retry_after}s.")
    return JSONResponse(
        status_code=429,
        headers={"Retry-After": str(exc.retry_after)},
        content={"detail": detail, "retry_after": exc.retry_after, "request_id": request_id(request)},
    )


@app.exception_handler(NotFound)
async def _not_found(request: Request, exc: NotFound) -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": str(exc) or "Not found."})


@app.exception_handler(Forbidden)
async def _forbidden(request: Request, exc: Forbidden) -> JSONResponse:
    return JSONResponse(status_code=403, content={"detail": str(exc) or "Forbidden."})


@app.exception_handler(Conflict)
async def _conflict(request: Request, exc: Conflict) -> JSONResponse:
    return JSONResponse(status_code=409, content={"detail": str(exc)})


# --------------------------------------------------------------------- health
@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/live")
def health_live() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/ready")
def health_ready(request: Request) -> JSONResponse:
    if not getattr(request.app.state, "ready", False):
        return JSONResponse({"status": "loading", "checks": {"db": None, "redis": None}}, status_code=503)
    factory = request.app.dependency_overrides.get(services_dependency, services_dependency)
    services = factory()
    checks = {"db": services.db_ready(), "redis": services.redis_ready()}
    ok = checks["db"] and checks["redis"] is not False
    return JSONResponse(
        {"status": "ready" if ok else "degraded", "checks": checks}, status_code=200 if ok else 503
    )


# ------------------------------------------------------------------------- me
@app.get("/me")
def me(user: CurrentUser = Depends(current_user), services=Depends(services_dependency)) -> dict:
    return {
        "user_id": str(user.user_id),
        "email": user.email,
        "role": user.role,
        "auth_mode": services.settings.auth_mode,
    }


app.include_router(routes_library.router)
app.include_router(routes_chat.router)
app.include_router(routes_admin.router)
