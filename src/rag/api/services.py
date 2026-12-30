"""The long-lived objects the API needs, built once per process.

Tests build an :class:`AppServices` from fakes (embeddings, LLM, storage, user
admin) and install it with ``app.dependency_overrides[services_dependency]``.
"""

import logging
import time
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any

from sqlalchemy import Engine
from sqlalchemy.orm import Session, sessionmaker

from rag.auth import Authenticator
from rag.chat import ChatService
from rag.config import Settings, get_settings
from rag.db import build_engine, build_session_factory, check_database
from rag.ingest import Ingestor
from rag.pipeline import RagPipeline
from rag.ratelimit import build_limiters, build_redis
from rag.storage import StorageClient, build_storage
from rag.supabase_admin import SupabaseUserAdmin, UserAdmin
from rag.worker import InlineWorker, Worker

logger = logging.getLogger(__name__)


@dataclass
class AppServices:
    settings: Settings
    engine: Engine | None
    sessions: sessionmaker[Session]
    storage: StorageClient
    pipeline: RagPipeline
    authenticator: Authenticator
    chat: ChatService
    user_admin: UserAdmin | None = None
    redis: Any = None
    parse_fn: Any = None
    inline_worker: InlineWorker | None = None
    _redis_ok: tuple[float, bool] | None = field(default=None, repr=False)

    # ----------------------------------------------------------------- worker
    def make_worker(self, **kw) -> Worker:
        ingestor = Ingestor(self.settings, self.sessions, self.storage, self.pipeline.embeddings,
                            parse_fn=self.parse_fn)
        return Worker(ingestor, self.sessions, stale_seconds=self.settings.ingest_stale_seconds,
                      poll_seconds=self.settings.ingest_poll_seconds, **kw)

    def start_inline_worker(self) -> None:
        if self.inline_worker is None:
            self.inline_worker = InlineWorker(self.make_worker())
            self.inline_worker.start()
            logger.info("Inline ingestion worker started")

    def stop_inline_worker(self) -> None:
        if self.inline_worker is not None:
            self.inline_worker.stop()
            self.inline_worker = None

    def notify_worker(self) -> None:
        if self.inline_worker is not None:
            self.inline_worker.notify()

    # -------------------------------------------------------------- readiness
    def db_ready(self) -> bool:
        if self.engine is None:
            return True
        return check_database(self.engine)

    def redis_ready(self) -> bool | None:
        """``None`` when Redis is not configured. Cached: Upstash bills per command."""
        if self.redis is None:
            return None
        now = time.monotonic()
        if self._redis_ok and now - self._redis_ok[0] < self.settings.ready_redis_cache_seconds:
            return self._redis_ok[1]
        try:
            ok = bool(self.redis.ping())
        except Exception:  # noqa: BLE001
            logger.warning("Redis readiness check failed", exc_info=True)
            ok = False
        self._redis_ok = (now, ok)
        return ok


def build_services(settings: Settings) -> AppServices:
    engine = build_engine(settings)
    sessions = build_session_factory(engine)
    storage = build_storage(settings)
    redis = build_redis(settings.redis_url) if settings.redis_url else None
    limiter, user_limiter = build_limiters(settings, redis)
    pipeline = RagPipeline(settings, sessions=sessions, limiter=limiter, storage=storage)
    user_admin = (
        SupabaseUserAdmin(settings.supabase_url, settings.supabase_secret_key)
        if settings.supabase_configured
        else None
    )
    return AppServices(
        settings=settings,
        engine=engine,
        sessions=sessions,
        storage=storage,
        pipeline=pipeline,
        authenticator=Authenticator(settings, sessions),
        chat=ChatService(settings, sessions, pipeline, user_limiter),
        user_admin=user_admin,
        redis=redis,
    )


@lru_cache
def get_services() -> AppServices:
    return build_services(get_settings())
