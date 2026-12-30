"""Docent command line (``uv run docent <command>``).

    docent migrate                      apply database migrations (schema ``docent``)
    docent setup-storage                create the private storage bucket if missing
    docent worker                       run the ingestion worker (polls Postgres)
    docent serve-all                    API on $PORT plus a supervised worker process
    docent create-user --email E --role admin|member
                                        create a confirmed Supabase user; the password is
                                        read from DOCENT_NEW_USER_PASSWORD or prompted for
    docent ingest PATH                  index a server-side file or directory (operator task)
    docent list                         list documents
    docent delete DOCUMENT_ID           delete a document, its versions and stored files

Indexing server-side paths is deliberately not exposed over HTTP (it would let
any client index, and read back through chat, any file on the server).
"""

import argparse
import getpass
import json
import logging
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

from rag.logging_conf import setup_logging

logger = logging.getLogger("rag.cli")


def _settings():
    from rag.config import get_settings

    return get_settings()


def _engine(**overrides):
    from rag.db import build_engine

    return build_engine(_settings(), **overrides)


# ------------------------------------------------------------------ commands
def _cmd_migrate(_: argparse.Namespace) -> int:
    from rag import migrate

    migrate.upgrade(_engine(pool_size=2, max_overflow=0))
    print("Migrations applied.")
    return 0


def _cmd_setup_storage(_: argparse.Namespace) -> int:
    from rag.storage import build_storage

    s = _settings()
    created = build_storage(s).ensure_bucket()
    print(f"Bucket {s.storage_bucket!r} ({s.resolved_storage_backend}): {'created' if created else 'already exists'}.")
    return 0


def _cmd_worker(_: argparse.Namespace) -> int:
    from rag import embeddings
    from rag.db import build_session_factory
    from rag.ingest import Ingestor
    from rag.storage import build_storage
    from rag.worker import Worker

    s = _settings()
    sessions = build_session_factory(_engine())
    ingestor = Ingestor(s, sessions, build_storage(s), embeddings.build_embeddings(s))
    worker = Worker(ingestor, sessions, stale_seconds=s.ingest_stale_seconds, poll_seconds=s.ingest_poll_seconds)
    stop = threading.Event()

    def _stop(signum, _frame):
        logger.info("Signal %s: finishing the current job, then exiting", signum)
        stop.set()
        worker.wakeup.set()

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    worker.run_forever(stop)
    return 0


class WorkerSupervisor:
    """Runs ``docent worker`` as a child process and restarts it when it dies.

    Too many crashes in a short window terminate the whole container (exit 1)
    so the platform restarts it and the failure is visible, rather than the
    API carrying on with ingestion silently broken.
    """

    def __init__(self, max_crashes: int = 5, window: float = 600.0):
        self.max_crashes = max_crashes
        self.window = window
        self._stop = threading.Event()
        self._proc: subprocess.Popen | None = None
        self._thread = threading.Thread(target=self._run, name="worker-supervisor", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def _spawn(self) -> subprocess.Popen:
        env = dict(os.environ)
        # The worker needs few connections; keep the pooler budget for the API.
        env.setdefault("DB_POOL_SIZE", "2")
        env.setdefault("DB_MAX_OVERFLOW", "1")
        env["INGEST_INLINE"] = "false"
        return subprocess.Popen([sys.executable, "-m", "rag.cli", "worker"], env=env)

    def _run(self) -> None:
        crashes: list[float] = []
        delay = 2.0
        while not self._stop.is_set():
            self._proc = self._spawn()
            logger.info("Worker process started (pid %s)", self._proc.pid)
            code = self._proc.wait()
            if self._stop.is_set():
                return
            now = time.monotonic()
            crashes = [t for t in crashes if now - t < self.window] + [now]
            logger.error("Worker process exited with code %s (%d crash(es) in %.0f min)",
                         code, len(crashes), self.window / 60)
            if len(crashes) >= self.max_crashes:
                logger.critical("Worker keeps crashing; exiting so the container is restarted.")
                os._exit(1)
            self._stop.wait(delay)
            delay = min(delay * 2, 60.0)

    def stop(self) -> None:
        self._stop.set()
        if self._proc is not None and self._proc.poll() is None:
            self._proc.terminate()
            try:
                self._proc.wait(30)
            except subprocess.TimeoutExpired:
                self._proc.kill()


def _cmd_serve_all(args: argparse.Namespace) -> int:
    import uvicorn

    s = _settings()
    if s.auto_migrate:
        from rag import migrate

        migrate.upgrade(_engine(pool_size=2, max_overflow=0))
    port = int(args.port or os.environ.get("PORT") or s.port)
    # INGEST_INLINE=true: the API's lifespan runs the worker as a thread, sharing
    # the one loaded embedding model (small hosts). Otherwise a supervised process.
    supervisor = None if s.ingest_inline else WorkerSupervisor()
    if supervisor is not None:
        supervisor.start()
    try:
        uvicorn.run(
            "rag.api.main:app", host=args.host, port=port, workers=1,
            proxy_headers=True, forwarded_allow_ips="*",
        )
    finally:
        if supervisor is not None:
            supervisor.stop()
    return 0


def _cmd_serve(args: argparse.Namespace) -> int:
    """API only (no worker); pair with `docent worker` or INGEST_INLINE=true."""
    import uvicorn

    port = int(args.port or os.environ.get("PORT") or _settings().port)
    uvicorn.run(
        "rag.api.main:app", host=args.host, port=port, workers=1,
        proxy_headers=True, forwarded_allow_ips="*",
    )
    return 0


def _read_password() -> str:
    pw = os.environ.get("DOCENT_NEW_USER_PASSWORD", "")
    if pw:
        return pw
    if not sys.stdin.isatty():
        raise SystemExit("Set DOCENT_NEW_USER_PASSWORD or run interactively.")
    pw = getpass.getpass("Password for the new user: ")
    if pw != getpass.getpass("Repeat the password: "):
        raise SystemExit("Passwords do not match.")
    return pw


def _cmd_create_user(args: argparse.Namespace) -> int:
    import uuid

    from sqlalchemy.dialects.postgresql import insert as pg_insert

    from rag.db import Profile, build_session_factory
    from rag.library import Actor, audit
    from rag.supabase_admin import AdminApiError, SupabaseUserAdmin

    s = _settings()
    if not s.supabase_configured:
        print("SUPABASE_URL and SUPABASE_SECRET_KEY must be set.", file=sys.stderr)
        return 2
    email = args.email.strip().lower()
    password = _read_password()
    if len(password) < 6:
        print("Password must be at least 6 characters.", file=sys.stderr)
        return 2
    try:
        user = SupabaseUserAdmin(s.supabase_url, s.supabase_secret_key).create_user(email, password)
    except AdminApiError as exc:
        print(f"Supabase rejected the request (HTTP {exc.status}): {exc}", file=sys.stderr)
        return 1
    user_id = uuid.UUID(str(user["id"]))
    sessions = build_session_factory(_engine(pool_size=1, max_overflow=0))
    with sessions() as session, session.begin():
        session.execute(
            pg_insert(Profile)
            .values(user_id=user_id, email=email, role=args.role)
            .on_conflict_do_update(index_elements=["user_id"], set_={"role": args.role, "email": email})
        )
        audit(session, Actor(None, "cli"), "user.create",
              details={"user_id": str(user_id), "email": email, "role": args.role})
    print(json.dumps({"user_id": str(user_id), "email": email, "role": args.role}))
    return 0


def _pipeline():
    from rag.pipeline import get_pipeline

    return get_pipeline()


def _cmd_ingest(args: argparse.Namespace) -> int:
    path = Path(args.path).expanduser()
    if not path.exists():
        print(f"Path not found: {path}", file=sys.stderr)
        return 2
    import uuid

    result = _pipeline().ingest_path(path, uuid.UUID(args.library_id) if args.library_id else None)
    print(json.dumps(result, indent=2, default=str))
    return 1 if result.get("errors") else 0


def _cmd_list(_: argparse.Namespace) -> int:
    print(json.dumps(_pipeline().list_documents(), indent=2, default=str))
    return 0


def _cmd_delete(args: argparse.Namespace) -> int:
    try:
        print(json.dumps(_pipeline().delete_document(args.document_id), indent=2))
    except KeyError:
        print(f"Unknown document_id: {args.document_id}", file=sys.stderr)
        return 2
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="docent", description="Docent administration.")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("migrate", help="Apply database migrations.").set_defaults(func=_cmd_migrate)
    sub.add_parser("setup-storage", help="Create the storage bucket if missing.").set_defaults(
        func=_cmd_setup_storage
    )
    sub.add_parser("worker", help="Run the ingestion worker.").set_defaults(func=_cmd_worker)

    p_serve = sub.add_parser("serve", help="API only (run `docent worker` separately).")
    p_serve.add_argument("--host", default="0.0.0.0")
    p_serve.add_argument("--port", type=int, default=None, help="Default: $PORT or 7860.")
    p_serve.set_defaults(func=_cmd_serve)

    p_all = sub.add_parser("serve-all", help="API plus a supervised worker (single container).")
    p_all.add_argument("--host", default="0.0.0.0")
    p_all.add_argument("--port", type=int, default=None, help="Default: $PORT or 7860.")
    p_all.set_defaults(func=_cmd_serve_all)

    p_user = sub.add_parser("create-user", help="Create a confirmed Supabase user.")
    p_user.add_argument("--email", required=True)
    p_user.add_argument("--role", choices=["admin", "member"], default="member")
    p_user.set_defaults(func=_cmd_create_user)

    p_ingest = sub.add_parser("ingest", help="Index a server-side file or directory (recursive).")
    p_ingest.add_argument("path")
    p_ingest.add_argument("--library-id", default=None,
                          help='Target library (default: "Imported", owned by the operator profile).')
    p_ingest.set_defaults(func=_cmd_ingest)

    sub.add_parser("list", help="List documents.").set_defaults(func=_cmd_list)

    p_delete = sub.add_parser("delete", help="Delete a document by id.")
    p_delete.add_argument("document_id")
    p_delete.set_defaults(func=_cmd_delete)

    args = parser.parse_args(argv)
    setup_logging()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
