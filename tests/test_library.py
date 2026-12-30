"""Libraries, versioning, isolation, sharing, quotas (Postgres integration)."""

import re
import uuid

from sqlalchemy import text

from conftest import ALICE, BOB, make_settings, md

CAROL = "carol@example.com"


def _ready(client, worker, email, name, body, **kw):
    r = client.upload(email, md(name, body), **kw)
    assert r.status_code == 202, r.text
    (res,) = r.json()["results"]
    worker.drain()
    return res


def _doc(client, email, doc_id):
    return client.get(f"/documents/{doc_id}", as_=email).json()


def _version(client, worker, email, doc_id, body, name="policy.md"):
    r = client.post(f"/documents/{doc_id}/versions", as_=email,
                    files={"file": (name, body.encode(), "text/markdown")})
    assert r.status_code == 202, r.text
    out = r.json()
    worker.drain()
    return out


# -------------------------------------------------------------- libraries
def test_first_sight_creates_my_library(client):
    libs = client.get("/libraries", as_=ALICE).json()["libraries"]
    assert [lib["name"] for lib in libs] == ["My library"]
    lib = libs[0]
    assert lib["my_role"] == "owner" and lib["is_owner"] and lib["owner_email"] == ALICE
    assert lib["document_count"] == 0 and lib["member_count"] == 0 and lib["size_bytes"] == 0
    # Idempotent: no second library on later requests.
    assert len(client.get("/libraries", as_=ALICE).json()["libraries"]) == 1


def test_library_crud_and_last_library_guard(client):
    mine = client.my_library(ALICE)
    r = client.post("/libraries", as_=ALICE, json={"name": "Research", "description": "papers"})
    assert r.status_code == 200 and r.json()["name"] == "Research"
    lid = r.json()["library_id"]
    assert client.patch(f"/libraries/{lid}", as_=ALICE, json={"name": "Papers"}).json()["name"] == "Papers"
    names = [lib["name"] for lib in client.get("/libraries", as_=ALICE).json()["libraries"]]
    assert names == ["My library", "Papers"]
    assert client.delete(f"/libraries/{lid}", as_=ALICE).json()["status"] == "deleted"
    assert client.delete(f"/libraries/{mine}", as_=ALICE).status_code == 409


# ------------------------------------------------------------- versioning
def test_version_lifecycle_promotion_failure_rollback(client, worker, services):
    v1 = _ready(client, worker, ALICE, "policy.md", "# Fees\n\nThe alpha fee is waived for students.")
    doc_id = v1["document_id"]
    assert v1["status"] == "queued" and v1["version_no"] == 1
    d = _doc(client, ALICE, doc_id)
    assert d["current_version"]["version_no"] == 1 and d["current_version"]["status"] == "ready"
    assert d["can_edit"] is True and d["library_name"] == "My library"

    v2 = _version(client, worker, ALICE, doc_id, "# Fees\n\nThe bravo fee is charged monthly.")
    assert v2["version_no"] == 2
    d = _doc(client, ALICE, doc_id)
    assert d["current_version"]["version_no"] == 2  # auto-promoted
    assert [v["version_no"] for v in d["versions"]] == [2, 1]  # newest first
    assert d["version_count"] == 2 and d["latest_version"]["version_no"] == 2

    v3 = _version(client, worker, ALICE, doc_id, "FAIL_PARSE garbage")
    d = _doc(client, ALICE, doc_id)
    assert d["latest_version"]["version_no"] == 3 and d["latest_version"]["status"] == "failed"
    assert d["latest_version"]["error"] and "cannot parse" not in d["latest_version"]["error"]
    assert d["current_version"]["version_no"] == 2  # failure leaves v2 serving

    # Retrieval sees only the current version.
    lib = uuid.UUID(client.my_library(ALICE))
    texts = lambda q: " ".join(x.page_content for x in services.pipeline.retrieve(q, 5, library_ids=[lib]))
    assert "bravo" in texts("fee") and "alpha" not in texts("alpha fee students")

    # Roll back to v1.
    r = client.post(f"/documents/{doc_id}/current", as_=ALICE, json={"version_id": v1["version_id"]})
    assert r.status_code == 200 and r.json()["current_version"]["version_no"] == 1
    assert "alpha" in texts("alpha fee") and "bravo" not in texts("bravo fee monthly")

    # A failed version cannot be made current; the current one cannot be deleted.
    assert client.post(f"/documents/{doc_id}/current", as_=ALICE,
                       json={"version_id": v3["version_id"]}).status_code == 409
    assert client.delete(f"/documents/{doc_id}/versions/{v1['version_id']}", as_=ALICE).status_code == 409
    assert client.delete(f"/documents/{doc_id}/versions/{v3['version_id']}", as_=ALICE).json() == {"status": "deleted"}

    # Audit trail, newest first, visible as library activity.
    actions = [a["action"] for a in client.get(f"/libraries/{lib}/activity", as_=ALICE).json()["items"]]
    for a in ("document.create", "version.upload", "version.ready", "version.failed",
              "version.set_current", "version.delete"):
        assert a in actions


def test_duplicate_detection_is_per_library(client, worker):
    first = _ready(client, worker, ALICE, "a.md", "# Same\n\nidentical body")
    again = client.upload(ALICE, md("copy.md", "# Same\n\nidentical body")).json()["results"][0]
    assert again["status"] == "duplicate" and again["document_id"] == first["document_id"]
    # Identical to the current version, via the versions endpoint.
    r = client.post(f"/documents/{first['document_id']}/versions", as_=ALICE,
                    files={"file": ("a.md", b"# Same\n\nidentical body", "text/markdown")})
    assert r.json()["status"] == "duplicate"
    # Another user's library is not consulted (that would leak what Alice has).
    other = client.upload(BOB, md("a.md", "# Same\n\nidentical body")).json()["results"][0]
    assert other["status"] == "queued"


def test_upload_validation_per_file(client, services):
    files = [
        md("../../ok.md", "# one"),
        md("big.md", "x" * 60_000),  # > 0.05 MB
        ("files", ("prog.exe", b"MZ...", "application/octet-stream")),
    ]
    results = client.upload(ALICE, *files).json()["results"]
    assert [x["status"] for x in results] == ["queued", "error", "error"]
    assert results[0]["source"] == "ok.md"
    assert "too large" in results[1]["error"] and "Unsupported" in results[2]["error"]
    (key,) = services.storage.objects
    assert re.fullmatch(r"[0-9a-f-]{36}/[0-9a-f-]{36}\.md", key)
    pdf = client.upload(ALICE, ("files", ("f.pdf", b"not a pdf", "application/pdf"))).json()["results"][0]
    assert pdf["status"] == "error" and ".pdf" in pdf["error"]
    too_many = [md(f"f{i}.md", "# x") for i in range(4)]
    assert client.upload(ALICE, *too_many).status_code == 400
    r = client.post("/documents", as_=ALICE, content=b"x" * 2_000_000,
                    headers={"Content-Type": "multipart/form-data; boundary=zz"})
    assert r.status_code == 413
    assert client.post("/documents", as_=ALICE, files=[md("a.md", "# a")]).status_code == 422  # no library_id


def test_archive_hides_and_excludes_from_retrieval(client, worker, services):
    res = _ready(client, worker, ALICE, "z.md", "# Zebra\n\nzebra crossing rules")
    lib = uuid.UUID(client.my_library(ALICE))
    assert services.pipeline.retrieve("zebra", 3, library_ids=[lib])
    assert client.patch(f"/documents/{res['document_id']}", as_=ALICE, json={"archived": True}).json()["archived"]
    assert services.pipeline.retrieve("zebra", 3, library_ids=[lib]) == []
    assert client.get("/documents", as_=ALICE).json()["documents"] == []
    assert len(client.get("/documents?include_archived=true", as_=ALICE).json()["documents"]) == 1
    client.patch(f"/documents/{res['document_id']}", as_=ALICE, json={"archived": False, "title": "Zebras"})
    assert services.pipeline.retrieve("zebra", 3, library_ids=[lib])
    assert client.get(f"/documents/{res['document_id']}", as_=ALICE).json()["title"] == "Zebras"


def test_delete_document_removes_files_chunks_and_rows(client, worker, services):
    res = _ready(client, worker, ALICE, "d.md", "# D\n\ndelete me")
    assert services.storage.objects
    assert client.delete(f"/documents/{res['document_id']}", as_=ALICE).json()["status"] == "deleted"
    assert services.storage.objects == {}
    with services.sessions() as s:
        assert s.execute(text("SELECT count(*) FROM docent.child_chunks")).scalar() == 0
    assert client.get(f"/documents/{res['document_id']}", as_=ALICE).status_code == 404


def test_diff_and_download(client, worker, services):
    v1 = _ready(client, worker, ALICE, "p.md", "line one\nline two\nline three")
    v2 = _version(client, worker, ALICE, v1["document_id"], "line one\nline 2\nline three\nline four", "p.md")
    r = client.get(f"/documents/{v1['document_id']}/diff?from={v1['version_id']}&to={v2['version_id']}", as_=ALICE)
    body = r.json()
    assert r.status_code == 200 and body["from_version_no"] == 1 and body["to_version_no"] == 2
    assert body["added"] == 2 and body["removed"] == 1 and body["truncated"] is False
    assert "-line two" in body["diff"] and "+line four" in body["diff"]

    from rag import library

    with services.sessions() as s:
        small = library.diff_versions(s, library.Actor(client.uid(ALICE), ALICE), uuid.UUID(v1["document_id"]),
                                      uuid.UUID(v1["version_id"]), uuid.UUID(v2["version_id"]), max_bytes=40)
    assert small["truncated"] and small["added"] == 2 and len(small["diff"].encode()) <= 40

    r = client.get(f"/documents/{v1['document_id']}/versions/{v1['version_id']}/download", as_=ALICE,
                   follow_redirects=False)
    assert r.status_code == 302 and r.headers["location"].startswith("https://storage.invalid/signed/")


# -------------------------------------------------------------- isolation
def test_library_isolation(client, worker, services):
    res = _ready(client, worker, ALICE, "secret.md", "# Secret\n\nthe quokka password is hidden here")
    a_lib = client.my_library(ALICE)
    doc, ver = res["document_id"], res["version_id"]
    b_lib = uuid.UUID(client.my_library(BOB))
    for path in (f"/libraries/{a_lib}", f"/libraries/{a_lib}/tree", f"/libraries/{a_lib}/map",
                 f"/libraries/{a_lib}/members", f"/libraries/{a_lib}/activity", f"/documents/{doc}",
                 f"/documents/{doc}/diff?from={ver}&to={ver}",
                 f"/documents/{doc}/versions/{ver}/download", f"/documents?library_id={a_lib}"):
        assert client.get(path, as_=BOB, follow_redirects=False).status_code == 404, path
    assert client.delete(f"/documents/{doc}", as_=BOB).status_code == 404
    assert client.patch(f"/documents/{doc}", as_=BOB, json={"archived": True}).status_code == 404
    assert client.post(f"/documents/{doc}/current", as_=BOB, json={"version_id": ver}).status_code == 404
    assert client.delete(f"/libraries/{a_lib}", as_=BOB).status_code == 404
    assert client.upload(BOB, md("x.md", "# x"), library_id=a_lib).status_code == 404
    assert client.get("/documents", as_=BOB).json()["documents"] == []
    # Bob's retrieval never sees Alice's chunks.
    hits = services.pipeline.retrieve("quokka password", 10, library_ids=[b_lib])
    assert hits == []


def test_platform_admin_has_no_library_access(client, worker):
    from conftest import ADMIN_EMAIL

    res = _ready(client, worker, ALICE, "a.md", "# a\n\nalpha")
    assert client.get(f"/documents/{res['document_id']}", as_=ADMIN_EMAIL).status_code == 404
    assert client.get("/documents", as_=ADMIN_EMAIL).json()["documents"] == []


# ------------------------------------------------------------ sharing
def test_viewer_and_editor_permissions_and_unsharing(client, worker, services):
    res = _ready(client, worker, ALICE, "shared.md", "# Shared\n\nthe walrus handbook")
    lib = client.my_library(ALICE)
    client.get("/me", as_=BOB)  # profiles exist only after first sight
    client.get("/me", as_=CAROL)
    assert client.post(f"/libraries/{lib}/members", as_=ALICE,
                       json={"email": "nobody@example.com", "role": "viewer"}).json() == {"detail": "No user with that email."}
    r = client.post(f"/libraries/{lib}/members", as_=ALICE, json={"email": BOB.upper(), "role": "viewer"})
    assert r.status_code == 200 and r.json()["role"] == "viewer"
    client.post(f"/libraries/{lib}/members", as_=ALICE, json={"email": CAROL, "role": "editor"})

    members = client.get(f"/libraries/{lib}/members", as_=BOB).json()["members"]
    assert [(m["email"], m["role"]) for m in members][0] == (ALICE, "owner")
    assert {m["email"]: m["role"] for m in members} == {ALICE: "owner", BOB: "viewer", CAROL: "editor"}

    shared = [x for x in client.get("/libraries", as_=BOB).json()["libraries"] if x["library_id"] == lib][0]
    assert shared["my_role"] == "viewer" and not shared["is_owner"] and shared["owner_email"] == ALICE
    # Bob's own library is listed first.
    assert client.get("/libraries", as_=BOB).json()["libraries"][0]["is_owner"]

    # Viewer: read yes, write no (403), member management no.
    doc = res["document_id"]
    assert client.get(f"/documents/{doc}", as_=BOB).json()["can_edit"] is False
    assert client.patch(f"/documents/{doc}", as_=BOB, json={"title": "x"}).status_code == 403
    assert client.upload(BOB, md("v.md", "# v"), library_id=lib).status_code == 403
    assert client.post(f"/documents/{doc}/versions", as_=BOB,
                       files={"file": ("s.md", b"# new", "text/markdown")}).status_code == 403
    assert client.delete(f"/documents/{doc}", as_=BOB).status_code == 403
    assert client.post(f"/libraries/{lib}/members", as_=BOB, json={"email": CAROL, "role": "viewer"}).status_code == 403
    assert client.get(f"/libraries/{lib}/tree", as_=BOB).status_code == 200

    # Editor: documents yes, library settings and members no.
    assert client.get(f"/documents/{doc}", as_=CAROL).json()["can_edit"] is True
    assert client.patch(f"/documents/{doc}", as_=CAROL, json={"title": "Walrus"}).status_code == 200
    assert client.upload(CAROL, md("c.md", "# c\n\ncarol notes"), library_id=lib).json()["results"][0]["status"] == "queued"
    assert client.patch(f"/libraries/{lib}", as_=CAROL, json={"name": "mine"}).status_code == 403
    assert client.delete(f"/libraries/{lib}", as_=CAROL).status_code == 403

    # Promote Bob, then unshare him; leaving works for a member.
    bob_id = client.uid(BOB)
    assert client.patch(f"/libraries/{lib}/members/{bob_id}", as_=ALICE, json={"role": "editor"}).json()["role"] == "editor"
    assert client.delete(f"/libraries/{lib}/members/{bob_id}", as_=ALICE).status_code == 200
    assert client.get(f"/documents/{doc}", as_=BOB).status_code == 404
    assert services.pipeline.retrieve("walrus", 5, library_ids=[uuid.UUID(client.my_library(BOB))]) == []
    carol_id = client.uid(CAROL)
    assert client.delete(f"/libraries/{lib}/members/{carol_id}", as_=CAROL).status_code == 200  # leave
    assert client.get(f"/libraries/{lib}", as_=CAROL).status_code == 404

    actions = [a["action"] for a in client.get(f"/libraries/{lib}/activity", as_=ALICE).json()["items"]]
    assert {"library.member_add", "library.member_role", "library.member_remove"} <= set(actions)


# ------------------------------------------------------------------ quotas
def test_quotas_are_per_owner(client, worker, settings, services):
    services.settings = make_settings(settings.data_dir, USER_MAX_DOCUMENTS=2, USER_MAX_STORAGE_MB=0.001)
    # 0.001 MB = 1048 bytes across all of Alice's libraries.
    r = client.upload(ALICE, md("a.md", "a" * 600), md("b.md", "b" * 600)).json()["results"]
    assert r[0]["status"] == "queued"
    assert r[1]["status"] == "error" and r[1]["error"].startswith("Storage quota reached (0.0 of 0.001 MB)")
    second = client.post("/libraries", as_=ALICE, json={"name": "Two"}).json()["library_id"]
    assert client.upload(ALICE, md("c.md", "c" * 10), library_id=second).json()["results"][0]["status"] == "queued"
    r = client.upload(ALICE, md("d.md", "d"), library_id=second).json()["results"][0]
    assert r == {"status": "error", "source": "d.md", "error": "Document limit reached (2)."}
    with services.sessions() as s:
        assert s.execute(text("SELECT count(*) FROM docent.documents")).scalar() == 2
    # Bob's quota is his own.
    assert client.upload(BOB, md("e.md", "e")).json()["results"][0]["status"] == "queued"
