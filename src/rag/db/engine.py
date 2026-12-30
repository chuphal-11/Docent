"""SQLAlchemy engine and session helpers.

Endpoints are plain ``def`` functions run in FastAPI's threadpool, so a sync
engine (psycopg 3) is enough. The pool is sized for Supabase's session pooler,
which caps the number of client connections per project.
"""

import logging
from collections.abc import Iterator
from contextlib import contextmanager

from sqlalchemy import Engine, create_engine, event, text
from sqlalchemy.orm import Session, sessionmaker

from rag.config import Settings

logger = logging.getLogger(__name__)

# pgvector lives in ``extensions`` on Supabase and in ``public`` on a stock
# image; unknown schemas in a search_path are ignored.
_SEARCH_PATH = "docent, public, extensions"


def build_engine(settings: Settings, url: str | None = None, **overrides) -> Engine:
    kwargs = dict(
        pool_size=settings.db_pool_size,
        max_overflow=settings.db_max_overflow,
        pool_pre_ping=True,
        pool_recycle=1800,
        future=True,
    )
    kwargs.update(overrides)
    engine = create_engine(url or settings.sqlalchemy_url, **kwargs)

    @event.listens_for(engine, "connect")
    def _set_search_path(dbapi_conn, _record):  # pragma: no cover - trivial
        # Set per connection rather than via startup ``options``, which
        # connection poolers do not always forward.
        autocommit = dbapi_conn.autocommit
        dbapi_conn.autocommit = True
        with dbapi_conn.cursor() as cur:
            cur.execute(f"SET search_path TO {_SEARCH_PATH}")
        dbapi_conn.autocommit = autocommit

    return engine


def build_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, expire_on_commit=False, future=True)


@contextmanager
def session_scope(factory: sessionmaker[Session]) -> Iterator[Session]:
    """A session that commits on success and rolls back on error."""
    session = factory()
    try:
        yield session
        session.commit()
    except BaseException:
        session.rollback()
        raise
    finally:
        session.close()


def check_database(engine: Engine) -> bool:
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:  # noqa: BLE001
        logger.warning("Database readiness check failed", exc_info=True)
        return False
