"""Alembic environment for Docent.

Run through :func:`rag.migrate.upgrade` (``uv run docent migrate``), which
hands over a live engine in ``config.attributes["engine"]``. The URL is never
put into the Alembic config, because ConfigParser would try to interpolate the
``%`` signs of a percent-encoded password.
"""

from alembic import context
from sqlalchemy import text

from rag.db.models import SCHEMA, Base

config = context.config
target_metadata = Base.metadata


def run_migrations_online() -> None:
    engine = config.attributes["engine"]
    with engine.connect() as connection:
        # The version table lives in the app schema, so the schema must exist
        # before Alembic looks for it.
        connection.execute(text(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}"))
        connection.commit()
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            version_table_schema=SCHEMA,
            include_schemas=True,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():  # pragma: no cover
    raise SystemExit("Offline migrations are not supported; run `docent migrate`.")
run_migrations_online()
