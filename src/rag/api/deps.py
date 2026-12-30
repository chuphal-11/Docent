"""FastAPI dependencies: services, the current user, admin guard, streaming."""

import json
from collections.abc import AsyncIterator, Iterator
from typing import Any

import anyio
from fastapi import Depends, HTTPException, Request

from rag.api.services import AppServices, get_services
from rag.auth import AuthError, CurrentUser
from rag.logging_conf import request_id_var

STREAM_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
_END = object()


def services_dependency() -> AppServices:
    """The process's services. Tests override this with fakes."""
    return get_services()


def current_user(request: Request, services: AppServices = Depends(services_dependency)) -> CurrentUser:
    try:
        user = services.authenticator.authenticate(request.headers.get("authorization"))
    except AuthError:
        raise HTTPException(
            status_code=401, detail="Not authenticated.", headers={"WWW-Authenticate": "Bearer"}
        )
    request.state.user_id = str(user.user_id)
    return user


def require_admin(user: CurrentUser = Depends(current_user)) -> CurrentUser:
    if not user.is_admin:
        raise HTTPException(status_code=403, detail="Admin only.")
    return user


def request_id(request: Request | None = None) -> str:
    if request is not None:
        rid = getattr(request.state, "request_id", None)
        if rid:
            return rid
    return request_id_var.get()


async def ndjson(events: Iterator[dict[str, Any]]) -> AsyncIterator[str]:
    """Drive a sync event generator from worker threads, as NDJSON lines.

    Starlette's own sync-iterator support never closes the generator when the
    client disconnects (it is left to the garbage collector, on the event-loop
    thread). Here ``close()`` always runs — in a worker thread, shielded from
    the cancellation that a disconnect delivers — so the generator's cleanup
    (rate-limit release, saving a ``stopped`` message) is deterministic.
    """
    try:
        while True:
            item = await anyio.to_thread.run_sync(next, events, _END)
            if item is _END:
                break
            yield json.dumps(item, default=str) + "\n"
    finally:
        with anyio.CancelScope(shield=True):
            await anyio.to_thread.run_sync(events.close)
