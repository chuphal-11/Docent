"""Conversations, the chat stream and the caller's own metrics."""

import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, Query, Request
from fastapi import Path as PathParam
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from rag import chat
from rag.api.deps import STREAM_HEADERS, current_user, ndjson, request_id, services_dependency
from rag.api.services import AppServices
from rag.auth import CurrentUser
from rag.db.models import QueryMetric

router = APIRouter()

MAX_QUESTION_CHARS = 2000
METRIC_ITEM_FIELDS = ("total_ms", "retrieval_ms", "generation_ms", "ttft_ms", "condense_ms",
                      "n_context_docs", "retrieval_mode", "rerank", "model")


class NewConversation(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    library_ids: list[uuid.UUID] | None = Field(default=None, max_length=100)
    document_ids: list[uuid.UUID] | None = Field(default=None, max_length=500)


class PatchConversation(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    library_ids: list[uuid.UUID] | None = Field(default=None, max_length=100)
    document_ids: list[uuid.UUID] | None = Field(default=None, max_length=500)


@router.get("/conversations")
def list_conversations(
    limit: int = Query(default=50, ge=1, le=200),
    before: datetime | None = None,
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session:
        return {"conversations": chat.list_conversations(session, user, limit, before)}


@router.post("/conversations")
def create_conversation(
    body: NewConversation | None = None,
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session, session.begin():
        body = body or NewConversation()
        return chat.create_conversation(session, user, body.title, body.library_ids, body.document_ids)


@router.get("/conversations/{conversation_id}")
def get_conversation(
    conversation_id: uuid.UUID,
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session:
        return chat.get_conversation(session, user, conversation_id)


@router.patch("/conversations/{conversation_id}")
def update_conversation(
    conversation_id: uuid.UUID,
    body: PatchConversation,
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session, session.begin():
        return chat.update_conversation(session, user, conversation_id, title=body.title,
                                        library_ids=body.library_ids, document_ids=body.document_ids)


@router.post("/conversations/{conversation_id}/share")
def share_conversation(
    conversation_id: uuid.UUID,
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session, session.begin():
        return chat.create_share(session, user, conversation_id)


@router.delete("/conversations/{conversation_id}/share")
def unshare_conversation(
    conversation_id: uuid.UUID,
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session, session.begin():
        chat.revoke_share(session, user, conversation_id)
    return {"status": "revoked"}


@router.get("/shared/{share_id}")
def shared_conversation(
    share_id: str = PathParam(..., min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$"),
    _: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session:
        return chat.get_shared(session, share_id)


@router.delete("/conversations/{conversation_id}")
def delete_conversation(
    conversation_id: uuid.UUID,
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session, session.begin():
        chat.delete_conversation(session, user, conversation_id)
    return {"status": "deleted", "id": str(conversation_id)}


@router.delete("/conversations")
def delete_all_conversations(
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session, session.begin():
        n = chat.delete_all_conversations(session, user)
    return {"status": "deleted", "count": n}


class ChatRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=MAX_QUESTION_CHARS)
    k: int | None = Field(default=None, ge=1, le=20)
    conversation_id: uuid.UUID | None = None
    regenerate_message_id: uuid.UUID | None = None
    library_ids: list[uuid.UUID] | None = Field(default=None, max_length=100)
    document_ids: list[uuid.UUID] | None = Field(default=None, max_length=500)


@router.post("/chat")
def chat_stream(
    req: ChatRequest,
    request: Request,
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> StreamingResponse:
    """NDJSON: ``meta`` → ``token``* → ``sources`` → ``metrics`` → ``done``,
    or an ``error`` event that ends the stream.

    Per-user limits and an unknown conversation fail here, before the stream
    starts (429 / 404); the global token budget is checked inside it.
    """
    rid = request_id(request)
    turn = services.chat.prepare(
        user, req.question, k=req.k, conversation_id=req.conversation_id,
        regenerate_message_id=req.regenerate_message_id, request_id=rid,
        library_ids=req.library_ids, document_ids=req.document_ids,
    )
    return StreamingResponse(
        ndjson(services.chat.stream(turn)), media_type="application/x-ndjson", headers=STREAM_HEADERS
    )


@router.get("/metrics")
def my_metrics(
    limit: int = Query(default=200, ge=1, le=1000),
    user: CurrentUser = Depends(current_user),
    services: AppServices = Depends(services_dependency),
) -> dict:
    with services.sessions() as session:
        rows = session.execute(
            select(QueryMetric)
            .where(QueryMetric.user_id == user.user_id)
            .order_by(QueryMetric.created_at.desc(), QueryMetric.id.desc())
            .limit(limit)
        ).scalars()
        return {"items": [metric_item(m) for m in rows]}


def metric_item(m: QueryMetric) -> dict:
    out = {"created_at": m.created_at.isoformat() if m.created_at else None}
    out.update({f: getattr(m, f) for f in METRIC_ITEM_FIELDS})
    return out
