"""Job queue, retrieval store, explorer, storage clients."""

import json
import threading
import uuid
from collections import Counter

import httpx
import numpy as np
import pytest
from sqlalchemy import text

from conftest import ALICE, BOB, FakeParser, md
from rag.store import PgRetriever
from rag.worker import Worker


def _upload_many(client, n, email=ALICE):
    out = []
    for i in range(0, n, 3):
        files = [md(f"doc{j}.md", f"# Doc {j}\n\nunique token tok{j} here") for j in range(i, min(i + 3, n))]
        out += client.upload(email, *files).json()["results"]
    return out


# -------------------------------------------------------------------- worker
def test_two_workers_never_process_the_same_job(client, services):
    results = _upload_many(client, 9)
    parser = FakeParser(delay=0.05)
    services.parse_fn = parser
    workers = [services.make_worker(worker_id=f"w{i}") for i in range(2)]
    processed: Counter = Counter()

    def run(w):
        while True:
            job = w.claim()
            if job is None:
                return
            processed[job.version_id] += 1
            w.ingestor.process_version(job.version_id)
            w._finish(job, "done")

    threads = [threading.Thread(target=run, args=(w,)) for w in workers]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert len(processed) == 9 and set(processed.values()) == {1}
    assert set(parser.calls.values()) == {1}
    with services.sessions() as s:
        rows = s.execute(text("SELECT locked_by, status FROM docent.ingestion_jobs")).all()
    assert {r.status for r in rows} == {"done"}
    assert {r.locked_by for r in rows} == {"w0", "w1"}  # both took part
    docs = client.get("/documents").json()["documents"]
    assert len(results) == 9 and all(d["current_version"]["status"] == "ready" for d in docs)


def test_transient_failure_is_retried_then_succeeds(client, services):
    client.upload(ALICE, md("r.md", "# R\n\nretry me"))
    services.storage.fail_downloads = 1
    w = services.make_worker(backoff_seconds=0)
    assert w.run_once()
    with services.sessions() as s:
        job = s.execute(text("SELECT status, attempts, last_error FROM docent.ingestion_jobs")).one()
    assert job.status == "queued" and job.attempts == 1 and job.last_error == "StorageError"
    w.drain()
    assert client.get("/documents").json()["documents"][0]["current_version"]["status"] == "ready"


def test_attempts_exhausted_marks_version_failed(client, services):
    client.upload(ALICE, md("x.md", "# X\n\nnever works"))
    services.storage.fail_downloads = 99
    w = services.make_worker(backoff_seconds=0)
    w.drain()
    doc = client.get("/documents").json()["documents"][0]
    assert doc["current_version"] is None and doc["latest_version"]["status"] == "failed"
    assert "after 3 attempts" in doc["latest_version"]["error"]


def test_stale_lock_is_recovered(client, services):
    client.upload(ALICE, md("s.md", "# S\n\nstale"))
    w = services.make_worker(worker_id="dead")
    job = w.claim()  # the "dead" worker claims, then never finishes
    assert job is not None and w.claim() is None
    with services.sessions() as s, s.begin():
        s.execute(text("UPDATE docent.ingestion_jobs SET locked_at = now() - interval '1 hour'"))
    w2 = Worker(w.ingestor, services.sessions, worker_id="alive", stale_seconds=60)
    again = w2.claim()
    assert again is not None and again.id == job.id and again.attempts == 2
    # Out of attempts while stale: the sweep fails it.
    with services.sessions() as s, s.begin():
        s.execute(text("UPDATE docent.ingestion_jobs SET attempts = max_attempts, "
                       "locked_at = now() - interval '1 hour'"))
    assert w2.claim() is None and w2.sweep() == 1
    assert client.get("/documents").json()["documents"][0]["latest_version"]["status"] == "failed"


def test_deleted_version_mid_flight_is_ignored(client, services, worker):
    client.upload(ALICE, md("g.md", "# G\n\ngone"))
    job = worker.claim()
    doc = client.get("/documents").json()["documents"][0]
    client.delete(f"/documents/{doc['document_id']}")
    assert worker.ingestor.process_version(job.version_id).status == "gone"


# ------------------------------------------------------------------ retrieval
def test_fusion_matches_ensemble_semantics():
    a, b, c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    # dense rank 1 vs. lexical rank 1 + dense rank 2, with c=10.
    fused = PgRetriever.fuse([[b, a], [a, b, c]], [0.4, 0.6], 10)
    assert fused[0] == a
    # Ties keep first-appearance order (lexical list first).
    assert PgRetriever.fuse([[b], [a]], [0.5, 0.5], 10) == [b, a]


@pytest.mark.parametrize("mode", ["bm25", "or", "websearch"])
def test_lexical_modes_rank_the_exact_term(client, worker, services, mode):
    client.upload(ALICE, md("a.md", "# Alpha\n\nThe zircon vault opens at nine."),
                  md("b.md", "# Beta\n\nThe library opens at ten."))
    worker.drain()
    services.settings.fts_mode = mode
    lib = uuid.UUID(client.my_library(ALICE))
    with services.sessions() as s:
        ids = services.pipeline.retriever.lexical_parent_ids(
            s, "zircon vault", 5, {"all_libs": False, "libs": [lib], "docs": []})
        top = s.execute(text("SELECT content FROM docent.parent_chunks WHERE id = :i"), {"i": ids[0]}).scalar()
    assert "zircon" in top


def test_retrieve_scope_all_vs_library(client, worker, services):
    client.upload(ALICE, md("a.md", "# A\n\nshared kiwi fact"))
    client.upload(BOB, md("b.md", "# B\n\nanother kiwi fact"))
    worker.drain()
    everything = {d.metadata["source"] for d in services.pipeline.retrieve("kiwi", 5)}
    assert everything == {"a.md", "b.md"}  # operator/eval path: no filter
    alice = {d.metadata["source"] for d in services.pipeline.retrieve(
        "kiwi", 5, library_ids=[uuid.UUID(client.my_library(ALICE))])}
    assert alice == {"a.md"}
    assert services.pipeline.retrieve("kiwi", 5, library_ids=[]) == []


# ------------------------------------------------------------------- explorer
def test_tree_and_map_shapes(client, worker):
    body = "# Guide\n\nintro text here\n\n## Fees\n\n" + "fee details " * 40 + "\n\n## Hours\n\n" + "open hours " * 40
    client.upload(ALICE, md("guide.md", body), md("other.md", "# Other\n\nsomething unrelated entirely"))
    worker.drain()
    lib = client.my_library(ALICE)
    tree = client.get(f"/libraries/{lib}/tree").json()
    assert tree["library"]["library_id"] == lib
    guide = next(d for d in tree["documents"] if d["title"] == "guide")
    assert guide["current_version_no"] == 1 and guide["versions"][0]["is_current"]
    paths = [s["path"] for s in guide["sections"]]
    assert ["Guide", "Fees"] in paths and ["Guide", "Hours"] in paths
    assert all(s["parents"] >= 1 and s["children"] >= 1 for s in guide["sections"])

    m = client.get(f"/libraries/{lib}/map?max_points=50").json()
    assert m["method"] == "pca" and len(m["points"]) >= 3
    p = m["points"][0]
    assert set(p) == {"id", "document_id", "title", "version_no", "section", "snippet", "x", "y", "z"}
    assert len(p["snippet"]) <= 160
    coords = np.array([[q["x"], q["y"], q["z"]] for q in m["points"]])
    assert np.abs(coords).max() <= 1.0 + 1e-9 and np.isclose(np.abs(coords).max(axis=0), 1).all()
    assert {d["title"] for d in m["documents"]} == {"guide", "other"}
    assert client.get(f"/libraries/{lib}/map?max_points=50").json() == m  # cached and stable
    small = client.get(f"/libraries/{lib}/map?max_points=10").json()
    assert len(small["points"]) <= 10 and {q["document_id"] for q in small["points"]} == {
        d["document_id"] for d in m["documents"]}


def test_pca_edge_cases():
    from rag.explorer import pca3

    assert pca3(np.zeros((0, 4))).shape == (0, 3)
    assert (pca3(np.ones((1, 4))) == 0).all()
    out = pca3(np.random.default_rng(0).normal(size=(20, 8)))
    assert out.shape == (20, 3) and np.isclose(np.abs(out).max(axis=0), 1).all()


# -------------------------------------------------------------------- storage
def test_supabase_storage_requests():
    from rag.storage import SupabaseStorage, StorageError

    seen = []

    def handler(req: httpx.Request):
        seen.append(req)
        path = req.url.path
        if req.method == "POST" and path.startswith("/storage/v1/object/sign/"):
            return httpx.Response(200, json={"signedURL": "/object/sign/documents/a/b.md?token=t"})
        if req.method == "GET" and path == "/storage/v1/bucket/documents":
            return httpx.Response(404, json={"error": "not found"})
        if req.method == "POST" and path == "/storage/v1/bucket":
            return httpx.Response(200, json={"name": "documents"})
        if path.endswith("/missing.md"):
            return httpx.Response(400, json={"error": "Object not found, secret detail"})
        return httpx.Response(200, content=b"data")

    st = SupabaseStorage("https://p.supabase.co/", "sk", "documents", transport=httpx.MockTransport(handler))
    st.upload("d/v.md", b"x", "text/markdown")
    up = seen[-1]
    assert up.url.path == "/storage/v1/object/documents/d/v.md" and up.headers["x-upsert"] == "true"
    assert up.headers["apikey"] == "sk" and up.headers["authorization"] == "Bearer sk"
    assert st.download("d/v.md") == b"data"
    st.delete(["d/v.md"])
    assert json.loads(seen[-1].content) == {"prefixes": ["d/v.md"]}
    url = st.signed_url("a/b.md", 60, download_name="My file.md")
    assert url == "https://p.supabase.co/storage/v1/object/sign/documents/a/b.md?token=t&download=My%20file.md"
    assert st.ensure_bucket() is True
    assert json.loads(seen[-1].content) == {"id": "documents", "name": "documents", "public": False}
    with pytest.raises(StorageError) as exc:
        st.download("missing.md")
    assert "secret" not in str(exc.value)


def test_local_storage_traversal_and_signing(tmp_path):
    from rag.storage import LocalStorage, StorageError

    st = LocalStorage(tmp_path, "documents", signing_secret="s")
    st.upload("d/v.md", b"hello")
    assert st.download("d/v.md") == b"hello"
    with pytest.raises(StorageError):
        st.upload("../escape.md", b"x")
    url = st.signed_url("d/v.md", 60)
    exp = int(url.split("exp=")[1].split("&")[0])
    sig = url.split("sig=")[1].split("&")[0]
    assert st.verify("d/v.md", exp, sig) and not st.verify("d/other.md", exp, sig)
    assert not st.verify("d/v.md", exp - 10_000, sig)
    st.delete(["d/v.md"])
    assert not st.exists("d/v.md")
