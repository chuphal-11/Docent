"""Conversations and the persisted, multi-turn chat stream.

A turn is split in two so limits fail *before* the stream starts:

1. :meth:`ChatService.prepare` — per-user rate limit, conversation lookup or
   creation (owner-checked: someone else's conversation is a 404), and saving
   the user message. Raises, so the endpoint can answer 404 / 429.
2. :meth:`ChatService.stream` — the NDJSON events. ``meta`` first, then the
   answer. The assistant message is written when the stream ends, with status
   ``complete``, ``error``, or ``stopped`` (the client went away; the partial
   text is kept).
"""

import logging
import secrets
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session, sessionmaker

from rag.auth import CurrentUser
from rag.db.models import Conversation, ConversationShare, Document, Message, Profile, QueryMetric
from rag.llm import normalize_citations
from rag.library import Actor, NotFound, accessible_library_ids, audit, resolve_scope
from rag.ratelimit import RateLimited

logger = logging.getLogger(__name__)

_TITLE_CHARS = 60
_METRIC_FIELDS = ("total_ms", "retrieval_ms", "generation_ms", "ttft_ms", "condense_ms",
                  "n_context_docs", "answer_chars", "retrieval_mode", "rerank", "model")


def title_from(question: str) -> str:
    text = " ".join(question.split())
    if len(text) <= _TITLE_CHARS:
        return text or "New conversation"
    cut = text[:_TITLE_CHARS]
    if " " in cut[20:]:
        cut = cut[: cut.rfind(" ")]
    return cut.rstrip(" ,.;:-") + "…"


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


# --------------------------------------------------------------- conversations
def _owned(session: Session, user: CurrentUser, conversation_id: uuid.UUID) -> Conversation:
    conv = session.get(Conversation, conversation_id)
    if conv is None or conv.user_id != user.user_id:
        raise NotFound("Unknown conversation.")
    return conv


def conversation_dict(conv: Conversation, message_count: int | None = None,
                      share_id: str | None = None) -> dict[str, Any]:
    out = {"id": str(conv.id), "title": conv.title, "created_at": _iso(conv.created_at),
           "updated_at": _iso(conv.updated_at),
           "library_ids": [str(x) for x in conv.library_ids or []],
           "document_ids": [str(x) for x in conv.document_ids or []],
           "share_id": share_id}
    if message_count is not None:
        out["message_count"] = message_count
    return out


def list_conversations(session: Session, user: CurrentUser, limit: int, before: datetime | None) -> list[dict]:
    counts = (
        select(Message.conversation_id, func.count().label("n"))
        .group_by(Message.conversation_id)
        .subquery()
    )
    stmt = (
        select(Conversation, func.coalesce(counts.c.n, 0), ConversationShare.share_id)
        .outerjoin(counts, counts.c.conversation_id == Conversation.id)
        .outerjoin(ConversationShare, ConversationShare.conversation_id == Conversation.id)
        .where(Conversation.user_id == user.user_id)
        .order_by(Conversation.updated_at.desc(), Conversation.id)
        .limit(limit)
    )
    if before is not None:
        stmt = stmt.where(Conversation.updated_at < before)
    return [conversation_dict(c, n, sid) for c, n, sid in session.execute(stmt)]


def _share_id(session: Session, conversation_id: uuid.UUID) -> str | None:
    return session.execute(
        select(ConversationShare.share_id).where(ConversationShare.conversation_id == conversation_id)
    ).scalar_one_or_none()


def create_conversation(session: Session, user: CurrentUser, title: str | None,
                        library_ids: list[uuid.UUID] | None = None,
                        document_ids: list[uuid.UUID] | None = None) -> dict:
    if library_ids is None:
        library_ids = accessible_library_ids(session, user.user_id)
    conv = Conversation(user_id=user.user_id, title=(title or "").strip()[:200] or "New conversation",
                        library_ids=list(library_ids), document_ids=list(document_ids or []))
    session.add(conv)
    session.flush()
    session.refresh(conv)
    return conversation_dict(conv, 0)


def current_versions(session: Session, doc_ids: set[str]) -> dict[str, str | None]:
    ids = []
    for d in doc_ids:
        try:
            ids.append(uuid.UUID(str(d)))
        except ValueError:
            continue
    if not ids:
        return {}
    rows = session.execute(select(Document.id, Document.current_version_id).where(Document.id.in_(ids)))
    return {str(i): (str(v) if v else None) for i, v in rows}


def with_current_flags(citations: list[dict], current: dict[str, str | None]) -> list[dict]:
    out = []
    for c in citations or []:
        c = dict(c)
        c["is_current_version"] = bool(
            c.get("version_id") and current.get(str(c.get("document_id"))) == c.get("version_id")
        )
        out.append(c)
    return out


def message_dict(m: Message, current: dict[str, str | None]) -> dict[str, Any]:
    return {
        "id": str(m.id),
        "role": m.role,
        "content": m.content,
        "citations": with_current_flags(m.citations, current),
        "metrics": m.metrics,
        "status": m.status,
        "error": m.error,
        "created_at": _iso(m.created_at),
    }


def get_conversation(session: Session, user: CurrentUser, conversation_id: uuid.UUID) -> dict:
    conv = _owned(session, user, conversation_id)
    msgs = list(
        session.execute(
            select(Message).where(Message.conversation_id == conv.id).order_by(Message.created_at, Message.id)
        ).scalars()
    )
    doc_ids = {str(c.get("document_id")) for m in msgs for c in (m.citations or []) if c.get("document_id")}
    current = current_versions(session, doc_ids)
    out = conversation_dict(conv, len(msgs), _share_id(session, conv.id))
    out["messages"] = [message_dict(m, current) for m in msgs]
    return out


def update_conversation(session: Session, user: CurrentUser, conversation_id: uuid.UUID, *,
                        title: str | None = None, library_ids: list[uuid.UUID] | None = None,
                        document_ids: list[uuid.UUID] | None = None) -> dict:
    conv = _owned(session, user, conversation_id)
    if title is not None:
        conv.title = title.strip()[:200] or conv.title
    if library_ids is not None:
        conv.library_ids = list(library_ids)
    if document_ids is not None:
        conv.document_ids = list(document_ids)
    conv.updated_at = func.now()
    session.flush()
    session.refresh(conv)
    return conversation_dict(conv, None, _share_id(session, conv.id))


# ---------------------------------------------------------------------- shares
_SHARED_CITATION_FIELDS = ("index", "title", "version_no", "snippet", "section", "page")


def create_share(session: Session, user: CurrentUser, conversation_id: uuid.UUID) -> dict:
    conv = _owned(session, user, conversation_id)
    sid = _share_id(session, conv.id)
    if sid is None:
        sid = secrets.token_urlsafe(16)
        session.add(ConversationShare(share_id=sid, conversation_id=conv.id, created_by=user.user_id))
        audit(session, Actor(user.user_id, user.email), "share.create",
              details={"conversation_id": str(conv.id), "share_id": sid})
    return {"share_id": sid, "url_path": f"/share/{sid}"}


def revoke_share(session: Session, user: CurrentUser, conversation_id: uuid.UUID) -> None:
    conv = _owned(session, user, conversation_id)
    share = session.execute(
        select(ConversationShare).where(ConversationShare.conversation_id == conv.id)
    ).scalar_one_or_none()
    if share is not None:
        session.delete(share)
        audit(session, Actor(user.user_id, user.email), "share.revoke",
              details={"conversation_id": str(conv.id), "share_id": share.share_id})


def get_shared(session: Session, share_id: str) -> dict:
    """A read-only snapshot. Citations keep only display fields: no document or
    version ids, so a share grants no access to the underlying library."""
    row = session.execute(
        select(Conversation, Profile.email)
        .join(ConversationShare, ConversationShare.conversation_id == Conversation.id)
        .outerjoin(Profile, Profile.user_id == Conversation.user_id)
        .where(ConversationShare.share_id == share_id)
    ).one_or_none()
    if row is None:
        raise NotFound("Unknown share link.")
    conv, owner_email = row
    msgs = session.execute(
        select(Message).where(Message.conversation_id == conv.id).order_by(Message.created_at, Message.id)
    ).scalars()
    messages = []
    for m in msgs:
        messages.append({
            "id": str(m.id), "role": m.role, "content": m.content,
            "citations": [{k: c.get(k) for k in _SHARED_CITATION_FIELDS if c.get(k) is not None}
                          for c in (m.citations or [])],
            "metrics": None, "status": m.status, "error": m.error, "created_at": _iso(m.created_at),
        })
    return {"title": conv.title, "owner_email": owner_email, "created_at": _iso(conv.created_at),
            "messages": messages}


def delete_conversation(session: Session, user: CurrentUser, conversation_id: uuid.UUID) -> None:
    session.delete(_owned(session, user, conversation_id))


def delete_all_conversations(session: Session, user: CurrentUser) -> int:
    res = session.execute(delete(Conversation).where(Conversation.user_id == user.user_id))
    return res.rowcount or 0


# ------------------------------------------------------------------------ chat
NO_SCOPE_MESSAGE = "This chat has no documents in scope."


class _NoScope(Exception):
    pass


@dataclass
class ChatTurn:
    user: CurrentUser
    conversation_id: uuid.UUID
    created_conversation: bool
    user_message_id: uuid.UUID
    assistant_message_id: uuid.UUID
    question: str
    history: list[tuple[str, str]] = field(default_factory=list)
    regenerate: bool = False
    k: int | None = None
    request_id: str = "-"
    library_ids: list[uuid.UUID] = field(default_factory=list)
    document_ids: list[uuid.UUID] = field(default_factory=list)
    scope_empty: bool = False


class ChatService:
    def __init__(self, settings, sessions: sessionmaker[Session], pipeline, user_limiter):
        self.settings = settings
        self.sessions = sessions
        self.pipeline = pipeline
        self.user_limiter = user_limiter

    def prepare(
        self,
        user: CurrentUser,
        question: str,
        *,
        k: int | None = None,
        conversation_id: uuid.UUID | None = None,
        regenerate_message_id: uuid.UUID | None = None,
        request_id: str = "-",
        library_ids: list[uuid.UUID] | None = None,
        document_ids: list[uuid.UUID] | None = None,
    ) -> ChatTurn:
        # Ownership first (cheap, and a 404 should not burn the user's quota).
        with self.sessions() as session:
            if conversation_id is not None:
                _owned(session, user, conversation_id)
            if regenerate_message_id is not None:
                target = session.get(Message, regenerate_message_id)
                if target is None or target.role != "assistant":
                    raise NotFound("Unknown message.")
                conv = _owned(session, user, target.conversation_id)
                if conversation_id is not None and conv.id != conversation_id:
                    raise NotFound("Unknown message.")
        self.user_limiter.check(str(user.user_id))

        n_hist = self.settings.history_messages
        with self.sessions() as session, session.begin():
            created = False
            if regenerate_message_id is not None:
                target = session.get(Message, regenerate_message_id)
                conv = _owned(session, user, target.conversation_id)
                prior = list(
                    session.execute(
                        select(Message)
                        .where(Message.conversation_id == conv.id, Message.created_at < target.created_at)
                        .order_by(Message.created_at, Message.id)
                    ).scalars()
                )
                user_msgs = [m for m in prior if m.role == "user"]
                if not user_msgs:
                    raise NotFound("Nothing to regenerate.")
                user_msg = user_msgs[-1]
                earlier = [m for m in prior if m.created_at < user_msg.created_at]
                question = user_msg.content
                assistant_id, user_id = target.id, user_msg.id
            else:
                if conversation_id is not None:
                    conv = _owned(session, user, conversation_id)
                    earlier = list(
                        session.execute(
                            select(Message)
                            .where(Message.conversation_id == conv.id)
                            .order_by(Message.created_at, Message.id)
                        ).scalars()
                    )
                else:
                    conv = Conversation(
                        user_id=user.user_id, title=title_from(question),
                        library_ids=list(library_ids) if library_ids is not None
                        else accessible_library_ids(session, user.user_id),
                        document_ids=list(document_ids or []),
                    )
                    session.add(conv)
                    session.flush()
                    created = True
                    earlier = []
                user_msg = Message(conversation_id=conv.id, role="user", content=question, citations=[],
                                   status="complete")
                session.add(user_msg)
                session.flush()
                assistant_id, user_id = uuid.uuid4(), user_msg.id
            if not created:
                if library_ids is not None:
                    conv.library_ids = list(library_ids)
                if document_ids is not None:
                    conv.document_ids = list(document_ids)
            libs, docs, empty = resolve_scope(session, user.user_id, list(conv.library_ids or []),
                                              list(conv.document_ids or []))
            conv.updated_at = func.now()
            history = [(m.role, m.content) for m in earlier if m.content and m.status != "error"]
            history = history[-n_hist:] if n_hist else []
            return ChatTurn(user, conv.id, created, user_id, assistant_id, question, history,
                            regenerate=regenerate_message_id is not None, k=k, request_id=request_id,
                            library_ids=libs, document_ids=docs, scope_empty=empty)

    # ------------------------------------------------------------------ stream
    def stream(self, turn: ChatTurn) -> Iterator[dict[str, Any]]:
        yield {
            "type": "meta",
            "conversation_id": str(turn.conversation_id),
            "user_message_id": str(turn.user_message_id),
            "assistant_message_id": str(turn.assistant_message_id),
            "created_conversation": turn.created_conversation,
        }
        t0 = time.perf_counter()
        parts: list[str] = []
        citations: list[dict] = []
        metrics: dict | None = None
        status, error = "error", None
        events = None
        try:
            if turn.scope_empty:
                raise _NoScope
            search, condense_ms = turn.question, None
            if turn.history and self.settings.condense_questions:
                c0 = time.perf_counter()
                try:
                    search = self.pipeline.condense(turn.history, turn.question)
                except RateLimited:
                    raise
                except Exception:  # noqa: BLE001 - fall back to the raw question
                    logger.exception("Condensing the follow-up failed; retrieving with it as asked")
                condense_ms = (time.perf_counter() - c0) * 1000
            events = self.pipeline.stream_events(
                turn.question, turn.k, history=turn.history, search_text=search,
                condense_ms=condense_ms, t0=t0,
                library_ids=turn.library_ids, document_ids=turn.document_ids,
            )
            for ev in events:
                if ev["type"] == "token":
                    parts.append(ev["content"])
                elif ev["type"] == "sources":
                    citations = ev["sources"]
                elif ev["type"] == "metrics":
                    metrics = ev["metrics"]
                yield ev
            status = "complete"
            yield {"type": "done"}
        except GeneratorExit:
            status = "stopped" if status != "complete" else status
            raise
        except _NoScope:
            error = NO_SCOPE_MESSAGE
            yield {"type": "error", "message": error, "request_id": turn.request_id}
        except RateLimited as exc:
            logger.info("Chat rate limited (retry in %ss)", exc.retry_after)
            error = f"The answer model is busy (token budget used up). Try again in {exc.retry_after}s."
            yield {"type": "error", "message": error, "retry_after": exc.retry_after,
                   "request_id": turn.request_id}
        except Exception:  # noqa: BLE001
            logger.exception("Chat stream failed")
            error = f"Something went wrong while answering (request id {turn.request_id})."
            yield {"type": "error", "message": error, "request_id": turn.request_id}
        finally:
            if events is not None:
                events.close()
            self._persist(turn, "".join(parts), citations, metrics, status, error,
                          total_ms=(time.perf_counter() - t0) * 1000)

    def _persist(self, turn: ChatTurn, content: str, citations, metrics, status, error, total_ms) -> None:
        content = normalize_citations(content)
        try:
            with self.sessions() as session, session.begin():
                if turn.regenerate:
                    msg = session.get(Message, turn.assistant_message_id)
                    if msg is not None:
                        msg.content, msg.citations, msg.metrics = content, citations, metrics
                        msg.status, msg.error = status, error
                else:
                    session.add(Message(id=turn.assistant_message_id, conversation_id=turn.conversation_id,
                                        role="assistant", content=content, citations=citations,
                                        metrics=metrics, status=status, error=error))
                conv = session.get(Conversation, turn.conversation_id)
                if conv is not None:
                    conv.updated_at = func.now()
                m = metrics or {"total_ms": round(total_ms)}
                session.add(QueryMetric(
                    user_id=turn.user.user_id, message_id=turn.assistant_message_id, status=status,
                    **{f: m.get(f) for f in _METRIC_FIELDS},
                ))
        except Exception:  # noqa: BLE001 - never mask the stream's own outcome
            logger.exception("Could not save the assistant message %s", turn.assistant_message_id)
