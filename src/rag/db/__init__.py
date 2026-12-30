"""Postgres access: engine, sessions and the ORM models (schema ``docent``)."""

from rag.db.engine import build_engine, build_session_factory, check_database, session_scope
from rag.db.models import (
    SCHEMA,
    AuditLog,
    Base,
    ChildChunk,
    Conversation,
    ConversationShare,
    Document,
    DocumentVersion,
    IngestionJob,
    Library,
    LibraryMember,
    Message,
    ParentChunk,
    Profile,
    QueryMetric,
)

__all__ = [
    "SCHEMA",
    "AuditLog",
    "Base",
    "ChildChunk",
    "Conversation",
    "ConversationShare",
    "Library",
    "LibraryMember",
    "Document",
    "DocumentVersion",
    "IngestionJob",
    "Message",
    "ParentChunk",
    "Profile",
    "QueryMetric",
    "build_engine",
    "build_session_factory",
    "check_database",
    "session_scope",
]
