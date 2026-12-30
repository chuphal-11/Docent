"""Chat stream, persistence, multi-turn, scope, shares, limits (Postgres integration)."""

import uuid

from conftest import ALICE, BOB, build_test_services, md, ndjson
from rag.ratelimit import InProcessUserLimiter, RateLimited


def _ingest(client, worker, email, name, body, library_id=None):
    res = client.upload(email, md(name, body), library_id=library_id).json()["results"][0]
    worker.drain()
    return res


def _chat(client, email=ALICE, **body):
    return client.post("/chat", as_=email, json={"question": "What fees are waived?", **body})


def test_event_order_meta_first_and_persistence(client, worker):
    _ingest(client, worker, ALICE, "fees.md", "# Fees\n\nStudent fees are waived.")
    r = _chat(client)
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/x-ndjson")
    assert r.headers["cache-control"] == "no-cache" and r.headers["x-accel-buffering"] == "no"
    events = ndjson(r)
    types = [e["type"] for e in events]
    assert types[0] == "meta" and types[-3:] == ["sources", "metrics", "done"]
    assert set(types[1:-3]) == {"token"}
    meta = events[0]
    assert meta["created_conversation"] is True
    src = events[-3]["sources"][0]
    assert src["index"] == 1 and src["source"] == "fees.md" and src["version_no"] == 1
    assert src["is_current_version"] is True and src["title"] == "fees"
    metrics = events[-2]["metrics"]
    assert "condense_ms" in metrics and "user_id" not in metrics

    conv = client.get(f"/conversations/{meta['conversation_id']}").json()
    assert conv["title"] == "What fees are waived?"
    assert conv["library_ids"] == [client.my_library(ALICE)] and conv["document_ids"] == []
    user_msg, bot = conv["messages"]
    assert user_msg["id"] == meta["user_message_id"] and user_msg["role"] == "user"
    assert bot["id"] == meta["assistant_message_id"] and bot["status"] == "complete"
    assert bot["content"] == "Fees are waived [1]." and bot["citations"][0]["source"] == "fees.md"
    listed = client.get("/conversations").json()["conversations"]
    assert listed[0]["id"] == meta["conversation_id"] and listed[0]["message_count"] == 2
    assert [m["created_at"] for m in client.get("/metrics").json()["items"]]


def test_follow_up_condenses_and_passes_history(client, worker, fakes):
    _ingest(client, worker, ALICE, "fees.md", "# Fees\n\nStudent fees are waived.")
    conv = ndjson(_chat(client))[0]["conversation_id"]
    fakes.llm.prompts.clear()
    events = ndjson(_chat(client, question="And for seniors?", conversation_id=conv))
    assert events[0]["created_conversation"] is False and events[-1]["type"] == "done"
    condense, answer = fakes.llm.prompts
    assert "standalone search query" in condense and "And for seniors?" in condense
    assert "<history>" in answer and "What fees are waived?" in answer
    assert events[-2]["metrics"]["condense_ms"] is not None
    assert len(client.get(f"/conversations/{conv}").json()["messages"]) == 4


def test_conversations_are_private(client, worker):
    conv = ndjson(_chat(client))[0]["conversation_id"]
    assert client.get(f"/conversations/{conv}", as_=BOB).status_code == 404
    assert client.patch(f"/conversations/{conv}", as_=BOB, json={"title": "x"}).status_code == 404
    assert client.delete(f"/conversations/{conv}", as_=BOB).status_code == 404
    assert _chat(client, BOB, conversation_id=conv).status_code == 404
    assert client.post(f"/conversations/{conv}/share", as_=BOB).status_code == 404
    assert client.get("/conversations", as_=BOB).json()["conversations"] == []
    assert client.get("/metrics", as_=BOB).json()["items"] == []


def test_conversation_crud(client):
    c = client.post("/conversations", json={"title": "Plans"}).json()
    assert c["title"] == "Plans" and c["message_count"] == 0 and c["share_id"] is None
    assert client.patch(f"/conversations/{c['id']}", json={"title": "Renamed"}).json()["title"] == "Renamed"
    ndjson(_chat(client))
    assert len(client.get("/conversations").json()["conversations"]) == 2
    assert client.delete(f"/conversations/{c['id']}").json()["status"] == "deleted"
    assert client.delete("/conversations").json()["count"] == 1
    assert client.get("/conversations").json()["conversations"] == []


def test_stopped_on_disconnect_keeps_partial_text(services, client, worker):
    _ingest(client, worker, ALICE, "fees.md", "# Fees\n\nStudent fees are waived.")
    from rag.auth import CurrentUser

    user = CurrentUser(client.uid(ALICE), ALICE, "member")
    turn = services.chat.prepare(user, "What fees?")
    stream = services.chat.stream(turn)
    assert next(stream)["type"] == "meta"
    first = next(stream)
    assert first["type"] == "token"
    stream.close()  # what a client disconnect does
    conv = client.get(f"/conversations/{turn.conversation_id}").json()
    bot = conv["messages"][-1]
    assert bot["status"] == "stopped" and bot["content"] == first["content"]


def test_regenerate_replaces_the_answer(client, worker, fakes):
    _ingest(client, worker, ALICE, "fees.md", "# Fees\n\nStudent fees are waived.")
    meta = ndjson(_chat(client))[0]
    fakes.llm.answer = "A better answer [1]."
    events = ndjson(_chat(client, conversation_id=meta["conversation_id"],
                          regenerate_message_id=meta["assistant_message_id"]))
    assert events[0]["assistant_message_id"] == meta["assistant_message_id"]
    assert events[0]["user_message_id"] == meta["user_message_id"]
    msgs = client.get(f"/conversations/{meta['conversation_id']}").json()["messages"]
    assert len(msgs) == 2 and msgs[1]["content"] == "A better answer [1]."
    assert _chat(client, regenerate_message_id=meta["user_message_id"]).status_code == 404


def test_citation_is_current_flag_is_computed_on_read(client, worker):
    res = _ingest(client, worker, ALICE, "fees.md", "# Fees\n\nStudent fees are waived.")
    conv = ndjson(_chat(client))[0]["conversation_id"]
    client.post(f"/documents/{res['document_id']}/versions",
                files={"file": ("fees.md", b"# Fees\n\nStudent fees are now charged.", "text/markdown")})
    worker.drain()
    cite = client.get(f"/conversations/{conv}").json()["messages"][1]["citations"][0]
    assert cite["version_no"] == 1 and cite["is_current_version"] is False


def test_scope_filters_retrieval(client, worker):
    mine = client.my_library(ALICE)
    other = client.post("/libraries", json={"name": "Other"}).json()["library_id"]
    a = _ingest(client, worker, ALICE, "apples.md", "# Apples\n\napple orchard fees", mine)
    _ingest(client, worker, ALICE, "pears.md", "# Pears\n\npear orchard fees", other)
    _ingest(client, worker, ALICE, "plums.md", "# Plums\n\nplum orchard fees", mine)

    def sources(**scope):
        ev = ndjson(_chat(client, question="orchard fees", **scope))
        return {s["source"] for s in ev[-3]["sources"]}, ev[0]["conversation_id"]

    assert sources()[0] == {"apples.md", "pears.md", "plums.md"}  # default: all accessible
    assert sources(library_ids=[other])[0] == {"pears.md"}
    got, conv = sources(library_ids=[mine], document_ids=[a["document_id"]])
    assert got == {"apples.md"}
    c = client.get(f"/conversations/{conv}").json()
    assert c["library_ids"] == [mine] and c["document_ids"] == [a["document_id"]]
    # The stored scope persists for follow-ups and can be changed.
    assert {s["source"] for s in ndjson(_chat(client, conversation_id=conv))[-3]["sources"]} == {"apples.md"}
    client.patch(f"/conversations/{conv}", json={"library_ids": [other], "document_ids": []})
    assert {s["source"] for s in ndjson(_chat(client, conversation_id=conv))[-3]["sources"]} == {"pears.md"}


def test_inaccessible_or_empty_scope_is_an_error_event(client, worker):
    a_lib = client.my_library(ALICE)
    _ingest(client, worker, ALICE, "secret.md", "# s\n\nsecret fees", a_lib)
    events = ndjson(_chat(client, BOB, library_ids=[a_lib]))
    assert [e["type"] for e in events] == ["meta", "error"]
    assert events[1]["message"] == "This chat has no documents in scope."
    events = ndjson(_chat(client, library_ids=[a_lib], document_ids=[str(uuid.uuid4())]))
    assert events[1]["message"] == "This chat has no documents in scope."
    conv = client.get(f"/conversations/{events[0]['conversation_id']}").json()
    assert conv["messages"][-1]["status"] == "error"


def test_shared_chat_is_read_only_and_redacted(client, worker):
    _ingest(client, worker, ALICE, "fees.md", "# Fees\n\nStudent fees are waived.")
    conv = ndjson(_chat(client))[0]["conversation_id"]
    share = client.post(f"/conversations/{conv}/share").json()
    assert share["url_path"] == f"/share/{share['share_id']}"
    assert client.post(f"/conversations/{conv}/share").json() == share  # idempotent
    assert client.get(f"/conversations/{conv}").json()["share_id"] == share["share_id"]

    view = client.get(f"/shared/{share['share_id']}", as_=BOB).json()
    assert view["owner_email"] == ALICE and view["title"] == "What fees are waived?"
    cite = view["messages"][1]["citations"][0]
    assert set(cite) <= {"index", "title", "version_no", "snippet", "section", "page"}
    assert "document_id" not in str(view) and "version_id" not in str(view)
    assert client.get(f"/shared/{share['share_id']}", as_=None).status_code == 401
    # Bob still cannot open the conversation itself or the documents.
    assert client.get(f"/conversations/{conv}", as_=BOB).status_code == 404

    assert client.delete(f"/conversations/{conv}/share").json() == {"status": "revoked"}
    assert client.get(f"/shared/{share['share_id']}", as_=BOB).status_code == 404


def test_per_user_rate_limit_is_429_before_the_stream(settings, engine, db, fakes, keys):
    from fastapi.testclient import TestClient

    from conftest import Api
    from rag.api import main
    from rag.api.deps import services_dependency

    services = build_test_services(settings, engine, db, fakes, keys,
                                   user_limiter=InProcessUserLimiter(rpm=2, daily=100))
    main.app.dependency_overrides[services_dependency] = lambda: services
    try:
        with TestClient(main.app) as c:
            api = Api(c, keys)
            assert _chat(api).status_code == 200
            assert _chat(api).status_code == 200
            r = _chat(api)
            assert r.status_code == 429 and int(r.headers["Retry-After"]) >= 1
            assert r.json()["retry_after"] >= 1 and "minute" in r.json()["detail"]
            assert _chat(api, BOB).status_code == 200  # per user
    finally:
        main.app.dependency_overrides.clear()


def test_global_budget_error_event_and_generic_errors(client, worker, fakes):
    _ingest(client, worker, ALICE, "fees.md", "# Fees\n\nStudent fees are waived.")
    fakes.llm.error = RateLimited(12.3)
    events = ndjson(_chat(client))
    assert [e["type"] for e in events] == ["meta", "error"]
    assert events[1]["retry_after"] == 13 and events[1]["request_id"]
    fakes.llm.error = RuntimeError("db password is hunter2")
    events = ndjson(_chat(client))
    assert events[-1]["type"] == "error" and "hunter2" not in events[-1]["message"]
    msgs = client.get(f"/conversations/{events[0]['conversation_id']}").json()["messages"]
    assert msgs[-1]["status"] == "error" and "hunter2" not in (msgs[-1]["error"] or "")


def test_chat_validation(client):
    assert client.post("/chat", json={"question": "x" * 2001}).status_code == 422
    assert client.post("/chat", json={"question": ""}).status_code == 422
    assert client.post("/chat", json={"question": "q", "k": 21}).status_code == 422


def test_null_k_uses_server_default_and_member_count_excludes_owner(client, worker):
    _ingest(client, worker, ALICE, "fees.md", "# Fees\n\nStudent fees are waived.")
    events = ndjson(_chat(client, k=None))
    assert [e["type"] for e in events][-1] == "done"
    client.my_library(BOB)  # bootstrap Bob's profile
    lib = client.my_library(ALICE)
    lib_obj = lambda: next(x for x in client.get("/libraries", as_=ALICE).json()["libraries"]
                           if x["library_id"] == lib)
    assert lib_obj()["member_count"] == 0
    client.post(f"/libraries/{lib}/members", as_=ALICE, json={"email": BOB, "role": "viewer"})
    assert lib_obj()["member_count"] == 1
