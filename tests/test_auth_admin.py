"""JWT verification, roles, health, and the admin API."""

import re
import uuid

import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from conftest import ADMIN_EMAIL, ALICE, BOB, SUPABASE_URL, Keys, make_settings, patched_jwk_client
from rag.auth import AuthError, TokenVerifier, bearer_token


# ---------------------------------------------------------------- unit: JWT
@pytest.fixture
def verifier(tmp_path, keys):
    return TokenVerifier(make_settings(tmp_path), jwk_client=patched_jwk_client(keys))


def test_valid_token(verifier, keys):
    uid = uuid.uuid4()
    claims = verifier.verify(keys.token(uid, ALICE))
    assert claims["sub"] == str(uid) and claims["email"] == ALICE


@pytest.mark.parametrize(
    "kwargs",
    [
        {"exp_in": -60},  # expired
        {"aud": "anon"},
        {"iss": "https://evil.invalid/auth/v1"},
        {"key": ec.generate_private_key(ec.SECP256R1())},  # signed by another key
        {"alg": "HS256"},  # symmetric tokens are never accepted
    ],
)
def test_invalid_tokens_are_rejected(verifier, keys, kwargs):
    with pytest.raises(AuthError):
        verifier.verify(keys.token(uuid.uuid4(), ALICE, **kwargs))


def test_garbage_and_header_parsing(verifier):
    with pytest.raises(AuthError):
        verifier.verify("not.a.jwt")
    with pytest.raises(AuthError):
        bearer_token(None)
    with pytest.raises(AuthError):
        bearer_token("Basic abc")
    assert bearer_token("Bearer  tok ") == "tok"


def test_non_uuid_subject_is_rejected(verifier, keys):
    with pytest.raises(AuthError):
        verifier.verify(keys.token("service-role", ALICE))


# ---------------------------------------------------------- API: auth/roles
def test_health_needs_no_auth_and_ready_checks_db(client):
    assert client.get("/health", as_=None).json() == {"status": "ok"}
    assert client.get("/health/live", as_=None).json() == {"status": "ok"}
    r = client.get("/health/ready", as_=None)
    assert r.status_code == 200 and r.json() == {"status": "ready", "checks": {"db": True, "redis": None}}


def test_request_id_is_echoed_or_generated(client):
    assert client.get("/health", headers={"X-Request-ID": "abc-123"}).headers["X-Request-ID"] == "abc-123"
    rid = client.get("/health", headers={"X-Request-ID": "bad id\nx"}).headers["X-Request-ID"]
    assert re.fullmatch(r"[0-9a-f]{32}", rid)


def test_missing_and_bad_tokens_are_401(client, keys):
    r = client.get("/me", as_=None)
    assert r.status_code == 401 and r.json() == {"detail": "Not authenticated."}
    bad = Keys().token(uuid.uuid4(), ALICE)
    assert client.get("/me", as_=None, headers={"Authorization": f"Bearer {bad}"}).status_code == 401
    expired = keys.token(uuid.uuid4(), ALICE, exp_in=-5)
    assert client.get("/documents", as_=None, headers={"Authorization": f"Bearer {expired}"}).status_code == 401


def test_me_and_admin_bootstrap(client):
    me = client.get("/me", as_=ADMIN_EMAIL).json()
    assert me["role"] == "admin" and me["auth_mode"] == "supabase" and me["email"] == ADMIN_EMAIL
    assert client.get("/me", as_=ALICE).json()["role"] == "member"


def test_member_gets_403_on_admin_routes(client):
    for path in ("/admin/users", "/admin/stats", "/admin/audit", "/admin/metrics"):
        r = client.get(path, as_=ALICE)
        assert r.status_code == 403 and r.json() == {"detail": "Admin only."}
    assert client.post("/admin/users", as_=ALICE, json={"email": "x@example.com"}).status_code == 403


def test_dev_mode_is_a_fixed_admin(tmp_path, engine, db, fakes, keys):
    from fastapi.testclient import TestClient

    from conftest import build_test_services
    from rag.api import main
    from rag.api.deps import services_dependency

    services = build_test_services(make_settings(tmp_path, AUTH_MODE="dev"), engine, db, fakes, keys)
    main.app.dependency_overrides[services_dependency] = lambda: services
    try:
        with TestClient(main.app) as c:
            me = c.get("/me").json()
            assert me == {"user_id": "00000000-0000-0000-0000-000000000001", "email": "dev@localhost",
                          "role": "admin", "auth_mode": "dev"}
            assert c.get("/libraries").json()["libraries"][0]["name"] == "My library"
    finally:
        main.app.dependency_overrides.clear()


# --------------------------------------------------------------------- admin
def test_admin_user_lifecycle(client, fakes, worker):
    client.get("/me", as_=ADMIN_EMAIL)
    r = client.post("/admin/users", as_=ADMIN_EMAIL, json={"email": "New@Example.com", "password": "s3cret-pw"})
    assert r.status_code == 200
    created = r.json()
    assert created["email"] == "new@example.com" and created["role"] == "member" and "invite_link" not in created
    assert client.post("/admin/users", as_=ADMIN_EMAIL,
                       json={"email": "new@example.com", "password": "s3cret-pw"}).status_code == 409

    inv = client.post("/admin/users", as_=ADMIN_EMAIL, json={"email": "inv@example.com", "role": "admin"}).json()
    assert inv["role"] == "admin" and inv["invite_link"].startswith(SUPABASE_URL)
    assert fakes.user_admin.last_redirect == "http://localhost:3000/auth/callback?next=/auth/set-password"

    # The new user signs in for the first time with the id Supabase gave them.
    client.ids["new@example.com"] = uuid.UUID(created["user_id"])
    client.upload("new@example.com", ("files", ("n.md", b"# n\n\nnew notes", "text/markdown")))
    worker.drain()
    ndjson_resp = client.post("/chat", as_="new@example.com", json={"question": "notes?"})
    assert ndjson_resp.status_code == 200

    users = {u["email"]: u for u in client.get("/admin/users", as_=ADMIN_EMAIL).json()["users"]}
    assert users["new@example.com"]["library_count"] == 1 and users["new@example.com"]["document_count"] == 1
    assert users["new@example.com"]["storage_bytes"] > 0 and users["inv@example.com"]["role"] == "admin"

    uid = created["user_id"]
    assert client.patch(f"/admin/users/{uid}", as_=ADMIN_EMAIL, json={"role": "admin"}).json()["role"] == "admin"
    stats = client.get("/admin/stats", as_=ADMIN_EMAIL).json()
    assert set(stats) == {"users", "admins", "libraries", "documents", "storage_bytes", "versions",
                          "conversations", "questions_today", "questions_7d"}
    assert stats["questions_today"] == 1 and stats["libraries"] >= 2

    admin_metrics = client.get("/admin/metrics", as_=ADMIN_EMAIL).json()["items"]
    assert admin_metrics[0]["user_email"] == "new@example.com"

    assert client.delete(f"/admin/users/{uid}", as_=ADMIN_EMAIL).json()["status"] == "deleted"
    assert uid in fakes.user_admin.deleted
    assert fakes.storage.objects == {}  # their library's files are gone too
    actions = [a["action"] for a in client.get("/admin/audit", as_=ADMIN_EMAIL).json()["items"]]
    assert {"user.create", "user.invite", "user.role", "user.delete"} <= set(actions)


def test_last_admin_and_self_delete_guards(client):
    me = client.get("/me", as_=ADMIN_EMAIL).json()
    r = client.patch(f"/admin/users/{me['user_id']}", as_=ADMIN_EMAIL, json={"role": "member"})
    assert r.status_code == 409
    assert client.delete(f"/admin/users/{me['user_id']}", as_=ADMIN_EMAIL).status_code == 409
    client.get("/me", as_=BOB)
    assert client.patch(f"/admin/users/{client.uid(BOB)}", as_=ADMIN_EMAIL,
                        json={"role": "admin"}).json()["role"] == "admin"
    # Now there are two admins, so demoting one is allowed.
    assert client.patch(f"/admin/users/{me['user_id']}", as_=ADMIN_EMAIL,
                        json={"role": "member"}).json()["role"] == "member"
