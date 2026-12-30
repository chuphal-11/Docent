"""Shared fixtures and fakes.

Unit tests need nothing running. Integration tests (anything using the
``engine``/``db``/``services``/``client`` fixtures) need a disposable Postgres
with pgvector, given as ``TEST_DATABASE_URL``; they are skipped when it is unset:

    docker run -d --name docent-pg -e POSTGRES_PASSWORD=docent -p 54329:5432 pgvector/pgvector:pg17
    docker exec docent-pg createdb -U postgres docent_test
    TEST_DATABASE_URL=postgresql://postgres:docent@localhost:54329/docent_test uv run pytest

Redis tests use ``TEST_REDIS_URL`` (e.g. ``redis://localhost:63799/0``) the same way.
The schema is dropped and re-created once per session, so the URL must point
at a throwaway database on localhost.
"""

import hashlib
import json
import math
import os
import re
import threading
import time
import uuid
from collections import defaultdict
from urllib.parse import urlparse

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from langchain_core.documents import Document
from langchain_core.messages import AIMessage, AIMessageChunk
from sqlalchemy import text

from rag.config import Settings

TEST_DB = os.environ.get("TEST_DATABASE_URL", "")
TEST_REDIS = os.environ.get("TEST_REDIS_URL", "")
SUPABASE_URL = "https://unit-test.supabase.invalid"
ADMIN_EMAIL = "admin@example.com"
ALICE = "alice@example.com"
BOB = "bob@example.com"

_TABLES = ("audit_log", "query_metrics", "conversation_shares", "messages", "conversations",
           "ingestion_jobs", "child_chunks", "parent_chunks", "document_versions", "documents",
           "library_members", "libraries", "profiles")


# ======================================================================= fakes
class FakeEmbeddings:
    """Deterministic 384-d bag-of-words vectors (hashing trick, L2-normalised)."""

    dim = 384
    _word = re.compile(r"[a-z0-9]+")

    def _vec(self, text: str) -> list[float]:
        v = [0.0] * self.dim
        for w in self._word.findall(text.lower()):
            v[int(hashlib.md5(w.encode()).hexdigest(), 16) % self.dim] += 1.0
        if not any(v):
            v[0] = 1.0
        norm = math.sqrt(sum(x * x for x in v))
        return [x / norm for x in v]

    def embed_documents(self, texts):
        return [self._vec(t) for t in texts]

    def embed_query(self, text):
        return self._vec(text)


class FakeChatModel:
    """Streams a fixed answer word by word; records every prompt it sees."""

    def __init__(self, answer: str = "Fees are waived [1]."):
        self.answer = answer
        self.condensed = "condensed standalone question"
        self.prompts: list[str] = []
        self.error: Exception | None = None
        self.delay = 0.0

    @staticmethod
    def _text(messages) -> str:
        return "\n".join(str(m.content) for m in messages)

    def invoke(self, messages, **kw):
        self.prompts.append(self._text(messages))
        if self.error:
            raise self.error
        if "standalone search query" in self._text(messages):
            return AIMessage(content=self.condensed)
        return AIMessage(content=self.answer)

    def stream(self, messages, **kw):
        self.prompts.append(self._text(messages))
        if self.error:
            raise self.error
        words = self.answer.split(" ")
        for i, w in enumerate(words):
            if self.delay:
                time.sleep(self.delay)
            yield AIMessageChunk(content=w + (" " if i < len(words) - 1 else ""))


class MemoryStorage:
    """In-memory StorageClient."""

    def __init__(self):
        self.objects: dict[str, bytes] = {}
        self.fail_downloads = 0
        self.lock = threading.Lock()

    def upload(self, key, data, content_type="application/octet-stream"):
        with self.lock:
            self.objects[key] = bytes(data)

    def download(self, key):
        from rag.storage import StorageError

        with self.lock:
            if self.fail_downloads > 0:
                self.fail_downloads -= 1
                raise StorageError("simulated outage")
            if key not in self.objects:
                raise StorageError("missing")
            return self.objects[key]

    def delete(self, keys):
        with self.lock:
            for k in keys:
                self.objects.pop(k, None)

    def signed_url(self, key, expires_in, download_name=None):
        return f"https://storage.invalid/signed/{key}?exp={expires_in}&download={download_name}"

    def ensure_bucket(self):
        return False


class FakeParser:
    """Text "parser": the file bytes are the markdown. ``FAIL_PARSE`` fails it."""

    def __init__(self, delay: float = 0.0):
        self.calls: dict[str, int] = defaultdict(int)
        self.delay = delay
        self.lock = threading.Lock()

    def __call__(self, path, source_name):
        with self.lock:
            self.calls[source_name] += 1
        if self.delay:
            time.sleep(self.delay)
        body = path.read_bytes().decode("utf-8", errors="replace")
        if "FAIL_PARSE" in body:
            raise ValueError("cannot parse")
        return Document(page_content=body.strip(), metadata={"source": source_name, "file_type": "md"})


class FakeUserAdmin:
    def __init__(self):
        self.users: dict[str, dict] = {}
        self.deleted: list[str] = []
        self.last_redirect = None

    def add(self, email, user_id=None):
        uid = str(user_id or uuid.uuid4())
        self.users[uid] = {"id": uid, "email": email, "created_at": "2026-01-01T00:00:00Z",
                           "last_sign_in_at": None}
        return self.users[uid]

    def list_users(self):
        return list(self.users.values())

    def create_user(self, email, password):
        from rag.supabase_admin import AdminApiError

        if any(u["email"] == email for u in self.users.values()):
            raise AdminApiError(422, "A user with this email address has already been registered")
        return self.add(email)

    def invite_link(self, email, redirect_to):
        self.last_redirect = redirect_to
        u = self.add(email)
        return u, f"{SUPABASE_URL}/auth/v1/verify?token=abc&type=invite&redirect_to={redirect_to}"

    def delete_user(self, user_id):
        self.deleted.append(user_id)
        self.users.pop(user_id, None)


# ========================================================================= JWT
class Keys:
    def __init__(self):
        self.private = ec.generate_private_key(ec.SECP256R1())
        self.kid = "test-key"
        jwk = json.loads(jwt.algorithms.ECAlgorithm.to_jwk(self.private.public_key()))
        jwk.update({"kid": self.kid, "alg": "ES256", "use": "sig"})
        self.jwks = {"keys": [jwk]}

    def token(self, sub, email, *, exp_in=3600, aud="authenticated", iss=f"{SUPABASE_URL}/auth/v1",
              key=None, alg="ES256"):
        now = int(time.time())
        claims = {"sub": str(sub), "email": email, "aud": aud, "iss": iss, "iat": now,
                  "exp": now + exp_in, "role": "authenticated"}
        if alg == "HS256":
            return jwt.encode(claims, "x" * 32, algorithm="HS256", headers={"kid": self.kid})
        return jwt.encode(claims, key or self.private, algorithm=alg, headers={"kid": self.kid})


def patched_jwk_client(keys: Keys) -> jwt.PyJWKClient:
    client = jwt.PyJWKClient(f"{SUPABASE_URL}/auth/v1/.well-known/jwks.json")
    client.fetch_data = lambda: keys.jwks  # no network: serve the local JWKS
    return client


@pytest.fixture(scope="session")
def keys():
    return Keys()


# ================================================================== settings
def make_settings(tmp_path, **overrides) -> Settings:
    base = dict(
        _env_file=None,
        DATA_DIR=tmp_path,
        DATABASE_URL=TEST_DB or "postgresql://invalid/none",
        AUTH_MODE="supabase",
        SUPABASE_URL=SUPABASE_URL,
        ADMIN_EMAILS=ADMIN_EMAIL,
        RATE_LIMIT_ENABLED=False,
        STORAGE_BACKEND="local",
        MAX_UPLOAD_MB=0.05,
        MAX_FILES_PER_REQUEST=3,
        CHILD_CHUNK_SIZE=120,
        CHILD_CHUNK_OVERLAP=20,
        PARENT_CHUNK_SIZE=400,
        PARENT_CHUNK_OVERLAP=40,
        INGEST_MAX_ATTEMPTS=3,
        DB_POOL_SIZE=5,
        DB_MAX_OVERFLOW=10,
        USER_RPM=100,
        USER_DAILY_QUESTIONS=1000,
        CONDENSE_QUESTIONS=True,
    )
    base.update(overrides)
    return Settings(**base)


# ========================================================================== DB
def _require_db():
    if not TEST_DB:
        pytest.skip("TEST_DATABASE_URL is not set (integration test)")
    host = urlparse(TEST_DB).hostname
    if host not in ("localhost", "127.0.0.1", "::1") and not os.environ.get("TEST_DATABASE_ALLOW_REMOTE"):
        pytest.exit("Refusing to drop schema docent on a non-local TEST_DATABASE_URL.", 2)


@pytest.fixture(scope="session")
def engine(tmp_path_factory):
    _require_db()
    from rag import migrate
    from rag.db import build_engine

    s = make_settings(tmp_path_factory.mktemp("eng"))
    eng = build_engine(s)
    with eng.begin() as conn:
        conn.execute(text("DROP SCHEMA IF EXISTS docent CASCADE"))
    migrate.upgrade(eng)
    migrate.upgrade(eng)  # idempotent
    yield eng
    eng.dispose()


@pytest.fixture
def db(engine):
    with engine.begin() as conn:
        conn.execute(text("TRUNCATE " + ", ".join(f"docent.{t}" for t in _TABLES) + " RESTART IDENTITY CASCADE"))
    from rag.db import build_session_factory

    return build_session_factory(engine)


# ==================================================================== services
class Fakes:
    def __init__(self):
        self.embeddings = FakeEmbeddings()
        self.llm = FakeChatModel()
        self.storage = MemoryStorage()
        self.parser = FakeParser()
        self.user_admin = FakeUserAdmin()


@pytest.fixture
def fakes():
    return Fakes()


@pytest.fixture
def settings(tmp_path):
    return make_settings(tmp_path)


def build_test_services(settings, engine, sessions, fakes, keys, *, limiter=None, user_limiter=None):
    from rag.api.services import AppServices
    from rag.auth import Authenticator, TokenVerifier
    from rag.chat import ChatService
    from rag.pipeline import RagPipeline
    from rag.ratelimit import InProcessUserLimiter

    pipeline = RagPipeline(settings, sessions=sessions, embeddings=fakes.embeddings, chat_model=fakes.llm,
                           limiter=limiter, storage=fakes.storage, cross_encoder=None,
                           parse_fn=fakes.parser)
    verifier = None
    if settings.auth_mode == "supabase":
        verifier = TokenVerifier(settings, jwk_client=patched_jwk_client(keys))
    ul = user_limiter or InProcessUserLimiter(settings.user_rpm, settings.user_daily_questions)
    return AppServices(
        settings=settings, engine=engine, sessions=sessions, storage=fakes.storage, pipeline=pipeline,
        authenticator=Authenticator(settings, sessions, verifier=verifier),
        chat=ChatService(settings, sessions, pipeline, ul), user_admin=fakes.user_admin,
        parse_fn=fakes.parser,
    )


@pytest.fixture
def services(settings, engine, db, fakes, keys):
    return build_test_services(settings, engine, db, fakes, keys)


class Api:
    """A TestClient wrapper that signs each request as a given user (by email)."""

    def __init__(self, client: TestClient, keys: Keys):
        self.c = client
        self.keys = keys
        self.ids: dict[str, uuid.UUID] = {}

    def uid(self, email: str) -> uuid.UUID:
        return self.ids.setdefault(email, uuid.uuid4())

    def headers(self, email: str | None) -> dict:
        if email is None:
            return {}
        return {"Authorization": f"Bearer {self.keys.token(self.uid(email), email)}"}

    def my_library(self, email: str) -> str:
        libs = self.get("/libraries", as_=email).json()["libraries"]
        return next(lib["library_id"] for lib in libs if lib["is_owner"])

    def upload(self, email: str, *files, library_id: str | None = None, **data):
        lib = library_id or self.my_library(email)
        return self.post("/documents", as_=email, data={"library_id": lib, **data}, files=list(files))

    def __getattr__(self, method):
        def call(path, *, as_=ALICE, **kw):
            headers = {**self.headers(as_), **kw.pop("headers", {})}
            return getattr(self.c, method)(path, headers=headers, **kw)

        return call


@pytest.fixture
def client(services, keys):
    from rag.api import main
    from rag.api.deps import services_dependency

    main.app.dependency_overrides[services_dependency] = lambda: services
    with TestClient(main.app) as c:
        yield Api(c, keys)
    main.app.dependency_overrides.clear()


@pytest.fixture
def worker(services):
    return services.make_worker(backoff_seconds=0)


def md(name: str, body: str) -> tuple:
    return ("files", (name, body.encode(), "text/markdown"))


def ndjson(resp) -> list[dict]:
    return [json.loads(line) for line in resp.text.splitlines() if line.strip()]
