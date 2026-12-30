"""Query-time RAG orchestration over the Postgres store.

:class:`RagPipeline` holds the long-lived, read-only components — the embedding
model, the answer LLM, the token limiter, the optional reranker and the
:class:`~rag.store.PgRetriever` — and exposes:

* :meth:`retrieve` — hybrid retrieval of the current versions of active documents.
* :meth:`condense` — rewrite a follow-up into a standalone query (multi-turn).
* :meth:`stream_events` — token / sources / metrics events for one answer.
* :meth:`answer`, :meth:`answer_with_contexts` — non-streamed (eval harness).
* :meth:`ingest_path`, :meth:`list_documents`, :meth:`delete_document` — the
  operator/eval path (CLI), which goes through the same library + worker code
  as uploads.

Nothing here is mutated per request, so one instance serves every request.
"""

import logging
import time
import uuid
from collections.abc import Iterator
from functools import cached_property, lru_cache
from pathlib import Path
from typing import Any

from langchain_core.documents import Document

from rag import embeddings as embeddings_mod
from rag import llm, query
from rag.config import Settings, get_settings
from rag.parsers import SUPPORTED_SUFFIXES
from rag.ratelimit import build_rate_limiter
from rag.store import PgRetriever, build_cross_encoder

logger = logging.getLogger(__name__)

OPERATOR_USER_ID = uuid.UUID("00000000-0000-0000-0000-0000000000cc")

# Length of the snippet returned as a citation for each retrieved passage.
_SNIPPET_CHARS = 240

# Optional chunk metadata copied onto a citation when present, as
# ``citation_field: metadata_key``. Additive: absent keys are simply omitted.
_CITATION_EXTRAS = {
    "page": "page",
    "section": "heading_path",
    "score": "relevance_score",
}


class RagPipeline:
    def __init__(
        self,
        settings: Settings,
        *,
        sessions=None,
        embeddings=None,
        chat_model=None,
        limiter=None,
        storage=None,
        cross_encoder=None,
        parse_fn=None,
    ):
        self.settings = settings
        if sessions is None:
            from rag.db import build_engine, build_session_factory

            sessions = build_session_factory(build_engine(settings))
        self.sessions = sessions
        self._embeddings = embeddings or embeddings_mod.build_embeddings(settings)
        self._chat_model = chat_model
        self._limiter = limiter if limiter is not None else build_rate_limiter(settings)
        self._storage = storage
        self._parse_fn = parse_fn
        self.model_name = llm.answer_model_name(settings)
        self.retriever = PgRetriever(
            settings,
            sessions,
            self._embeddings,
            cross_encoder if cross_encoder is not None else build_cross_encoder(settings),
        )

    @property
    def embeddings(self):
        return self._embeddings

    @property
    def limiter(self):
        return self._limiter

    @cached_property
    def chat_model(self):
        """The answer model, built on first use (the worker never needs it)."""
        return self._chat_model if self._chat_model is not None else llm.build_llm(self.settings)

    @cached_property
    def storage(self):
        if self._storage is not None:
            return self._storage
        from rag.storage import build_storage

        return build_storage(self.settings)

    # ------------------------------------------------------------------ query
    def retrieve(
        self,
        question: str,
        k: int | None = None,
        *,
        library_ids: list | None = None,
        document_ids: list | None = None,
    ) -> list[Document]:
        """``library_ids=None`` searches everything (operator/eval only)."""
        k = k or self.settings.retrieval_k
        # Retrieve with the (optionally) rewritten wording; the LLM still gets
        # the user's question.
        return self.retriever.retrieve(
            query.rewrite_for_retrieval(question, self.settings), k, library_ids, document_ids
        )

    # Kept for the eval harness, which calls the private name.
    _retrieve = retrieve

    def condense(self, history: list[tuple[str, str]], question: str) -> str:
        if not history or not self.settings.condense_questions:
            return question
        return llm.condense_question(self.chat_model, history, question, self._limiter)

    @staticmethod
    def _citations(docs: list[Document]) -> list[dict[str, Any]]:
        citations = []
        for i, d in enumerate(docs, start=1):
            snippet = d.page_content[:_SNIPPET_CHARS].strip()
            if len(d.page_content) > _SNIPPET_CHARS:
                snippet += "…"
            m = d.metadata
            citation = {
                # 1-based; equals the [n] marker the model cites, because the
                # prompt numbers the context blocks from this same list.
                "index": i,
                "source": m.get("source"),
                "document_id": m.get("document_id"),
                "version_id": m.get("version_id"),
                "version_no": m.get("version_no"),
                "title": m.get("title"),
                "file_type": m.get("file_type"),
                "snippet": snippet,
                # Retrieval only ever returns current versions.
                "is_current_version": True,
            }
            for field, key in _CITATION_EXTRAS.items():
                value = m.get(key)
                if value not in (None, ""):
                    citation[field] = value
            citations.append(citation)
        return citations

    citations = _citations

    def stream_events(
        self,
        question: str,
        k: int | None = None,
        *,
        history: list[tuple[str, str]] | None = None,
        search_text: str | None = None,
        condense_ms: float | None = None,
        t0: float | None = None,
        library_ids: list | None = None,
        document_ids: list | None = None,
    ) -> Iterator[dict[str, Any]]:
        """``token``* → ``sources`` → ``metrics`` for one answer (no ``done``).

        ``search_text`` is what retrieval sees (a condensed follow-up); the LLM
        always answers ``question``.
        """
        t0 = t0 or time.perf_counter()
        r0 = time.perf_counter()
        docs = self.retrieve(search_text or question, k, library_ids=library_ids, document_ids=document_ids)
        retrieval_ms = (time.perf_counter() - r0) * 1000

        gen_start = time.perf_counter()
        ttft_ms: float | None = None
        answer_chars = 0
        tokens = llm.stream_answer(self.chat_model, question, docs, self._limiter, history=history)
        try:
            for token in tokens:
                if ttft_ms is None:
                    ttft_ms = (time.perf_counter() - gen_start) * 1000
                answer_chars += len(token)
                yield {"type": "token", "content": token}
        finally:
            # Deterministically settle the rate-limit reservation even when the
            # consumer stops early (client disconnect closes this generator).
            tokens.close()
        generation_ms = (time.perf_counter() - gen_start) * 1000

        yield {"type": "sources", "sources": self._citations(docs)}
        yield {
            "type": "metrics",
            "metrics": {
                "total_ms": round((time.perf_counter() - t0) * 1000),
                "retrieval_ms": round(retrieval_ms),
                "generation_ms": round(generation_ms),
                "ttft_ms": round(ttft_ms) if ttft_ms is not None else None,
                "condense_ms": round(condense_ms) if condense_ms is not None else None,
                "n_context_docs": len(docs),
                "answer_chars": answer_chars,
                "retrieval_mode": self.settings.retrieval_mode,
                "rerank": self.settings.rerank,
                "model": self.model_name,
            },
        }

    def stream_chat(self, question: str, k: int | None = None) -> Iterator[dict[str, Any]]:
        """Single-turn event stream ending in ``done`` (no persistence)."""
        events = self.stream_events(question, k)
        try:
            yield from events
        finally:
            events.close()
        yield {"type": "done"}

    def answer(self, question: str, k: int | None = None) -> dict[str, Any]:
        docs = self.retrieve(question, k)
        answer_text = llm.generate_answer(self.chat_model, question, docs, self._limiter)
        return {"answer": answer_text, "citations": self._citations(docs), "n_context_docs": len(docs)}

    def answer_with_contexts(self, question: str, k: int | None = None) -> dict[str, Any]:
        """The answer plus the exact retrieved passages (eval harness)."""
        docs = self.retrieve(question, k)
        answer_text = llm.generate_answer(self.chat_model, question, docs, self._limiter)
        return {"answer": answer_text, "contexts": [d.page_content for d in docs]}

    # ---------------------------------------------------- operator ingestion
    def _ingestor(self):
        from rag.ingest import Ingestor

        return Ingestor(self.settings, self.sessions, self.storage, self._embeddings, parse_fn=self._parse_fn)

    def operator_library(self) -> "uuid.UUID":
        """The library operator imports go to: "Imported", owned by the
        built-in ``cli@localhost`` profile (no one signs in as it)."""
        from sqlalchemy import select
        from sqlalchemy.dialects.postgresql import insert as pg_insert

        from rag import library
        from rag.db.models import Library, Profile

        with self.sessions() as session, session.begin():
            session.execute(
                pg_insert(Profile)
                .values(user_id=OPERATOR_USER_ID, email="cli@localhost", role="member", bootstrapped=True)
                .on_conflict_do_nothing(index_elements=["user_id"])
            )
            lib = session.execute(
                select(Library).where(Library.owner_id == OPERATOR_USER_ID, Library.name == "Imported")
            ).scalar_one_or_none()
            if lib is None:
                lib = library.create_library(session, library.Actor(OPERATOR_USER_ID, "cli@localhost"), "Imported")
            return lib.id

    def ingest_path(self, path: str | Path, library_id=None) -> dict[str, Any]:
        """Upload every supported file under ``path`` as a new document in
        ``library_id`` (default: the operator library), then process the queue
        in-process. Identical content already current in that library is
        reported as a duplicate (so re-running the eval is cheap)."""
        from rag import library
        from rag.worker import Worker

        library_id = library_id or self.operator_library()

        path = Path(path)
        if path.is_file():
            files = [path]
        elif path.is_dir():
            files = sorted(p for p in path.rglob("*") if p.suffix.lower().lstrip(".") in SUPPORTED_SUFFIXES)
        else:
            raise FileNotFoundError(path)

        results = []
        for f in files:
            try:
                with f.open("rb") as fh:
                    vf = library.validate_upload(f.name, fh, max_bytes=1 << 34)
                results.append(
                    library.create_document(
                        self.sessions, self.storage, library.Actor(None, "cli"), library_id, vf,
                        quota=library.Quota(0, 0), max_attempts=self.settings.ingest_max_attempts,
                        skip_permission=True,
                    )
                )
            except Exception as exc:  # noqa: BLE001 - keep going through the corpus
                logger.exception("Failed to queue %s", f)
                results.append({"status": "error", "source": f.name, "error": type(exc).__name__})

        worker = Worker(self._ingestor(), self.sessions, stale_seconds=self.settings.ingest_stale_seconds)
        processed = worker.drain()
        statuses = self._version_statuses([r.get("version_id") for r in results if r.get("version_id")])
        for r in results:
            st = statuses.get(r.get("version_id") or "")
            if st:
                r["status"] = "ingested" if st == "ready" else st
        return {
            "total": len(results),
            "ingested": sum(1 for r in results if r["status"] == "ingested"),
            "duplicates": sum(1 for r in results if r["status"] == "duplicate"),
            "errors": sum(1 for r in results if r["status"] in ("error", "failed")),
            "jobs_processed": processed,
            "results": results,
        }

    def ingest_file(self, path: str | Path, rebuild: bool = True) -> dict[str, Any]:
        out = self.ingest_path(path)
        return out["results"][0] if out["results"] else {"status": "error"}

    def _version_statuses(self, version_ids: list[str]) -> dict[str, str]:
        from sqlalchemy import select

        from rag.db.models import DocumentVersion

        if not version_ids:
            return {}
        with self.sessions() as session:
            rows = session.execute(
                select(DocumentVersion.id, DocumentVersion.status).where(DocumentVersion.id.in_(version_ids))
            )
            return {str(i): st for i, st in rows}

    def rebuild_index(self) -> None:
        """No-op: Postgres indexes update transactionally."""

    def list_documents(self) -> list[dict[str, Any]]:
        from rag import library

        with self.sessions() as session:
            return library.list_documents(session, None, include_archived=True)

    def delete_document(self, document_id: str) -> dict[str, Any]:
        from rag import library

        try:
            return library.delete_document(self.sessions, self.storage, None, uuid.UUID(document_id))
        except (library.NotFound, ValueError) as exc:
            raise KeyError(document_id) from exc


@lru_cache
def get_pipeline() -> RagPipeline:
    """The process-wide pipeline (loads the embedding model once)."""
    return RagPipeline(get_settings())
