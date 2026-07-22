"""End-to-end RAG orchestration.

The :class:`RagPipeline` holds the long-lived components (embeddings, vector
store, retriever, LLM, manifest) and exposes the service operations:

* :meth:`ingest_file` / :meth:`ingest_path` — parse → normalize → chunk →
  embed → store (with content-hash dedup).
* :meth:`list_documents` / :meth:`delete_document` — manage what's indexed.
* :meth:`answer` / :meth:`stream_answer` — retrieve → generate (with citations).

A single shared instance is created by :func:`get_pipeline` so the (expensive)
embedding model is loaded only once.
"""

import logging
from collections.abc import Iterator
from functools import lru_cache
from pathlib import Path
from typing import Any

from langchain_classic.retrievers import ContextualCompressionRetriever
from langchain_core.documents import Document

from rag import chunking, embeddings, llm, normalize, retriever, vectorstore
from rag.config import Settings, get_settings
from rag.manifest import DocumentEntry, Manifest
from rag.parsers import SUPPORTED_SUFFIXES, DocumentParser

logger = logging.getLogger(__name__)

# Length of the snippet returned as a citation for each retrieved passage.
_SNIPPET_CHARS = 240


class RagPipeline:
    def __init__(self, settings: Settings):
        self.settings = settings
        settings.ensure_dirs()

        self._embeddings = embeddings.build_embeddings(settings)
        self._vectorstore = vectorstore.build_vectorstore(settings, self._embeddings)
        self._docstore = vectorstore.build_docstore(settings)
        parent_splitter, self._child_splitter = chunking.build_splitters(settings)
        self._retriever = retriever.build_retriever(
            self._vectorstore,
            self._docstore,
            parent_splitter,
            self._child_splitter,
            k=settings.retrieval_k,
        )
        self._llm = llm.build_llm(settings)
        self._manifest = Manifest(settings.manifest_path)

        # v4 Track B: query-time retriever (dense | hybrid, optional rerank).
        # Rebuilt whenever the corpus changes because BM25 indexes the parents.
        self._query_retriever = self._retriever
        self._reranker = None
        self._rebuild_query_retriever()

    def _rebuild_query_retriever(self) -> None:
        """(Re)assemble the query retriever from the current parent corpus."""
        parent_docs = retriever.load_parent_documents(self._docstore)
        self._query_retriever = retriever.build_query_retriever(
            self.settings, self._retriever, parent_docs
        )
        # Keep a handle on the reranker so per-request k can adjust its top_n.
        self._reranker = (
            self._query_retriever.base_compressor
            if isinstance(self._query_retriever, ContextualCompressionRetriever)
            else None
        )

    # ---------------------------------------------------------------- ingest
    def ingest_file(self, file_path: str | Path, rebuild: bool = True) -> dict[str, Any]:
        """Parse, normalize, chunk, embed and store a single document.

        If a document with identical normalized content was already ingested,
        it is skipped (dedup by content hash). ``rebuild`` refreshes the hybrid
        index afterwards; batch callers pass ``False`` and rebuild once at the end.
        """
        parsed = DocumentParser(file_path).parse()
        document = normalize.to_document(parsed)
        content_hash = document.metadata["content_hash"]

        existing = self._manifest.find_by_hash(content_hash)
        if existing is not None:
            logger.info("Skipping duplicate %s (matches %s)", document.metadata["source"], existing.document_id)
            return {
                "status": "duplicate",
                "document_id": existing.document_id,
                "source": existing.source,
            }

        # ParentDocumentRetriever splits into parent/child chunks, embeds the
        # children into Chroma and saves the parents in the docstore.
        self._retriever.add_documents([document])

        # Exact child-chunk count, straight from Chroma (parent-then-child
        # splitting can differ slightly from splitting the whole doc at once).
        document_id = document.metadata["document_id"]
        stored = self._vectorstore.get(where={"document_id": document_id}, include=[])
        n_children = len(stored.get("ids", []))
        entry = DocumentEntry(
            document_id=document.metadata["document_id"],
            source=document.metadata["source"],
            file_type=document.metadata["file_type"],
            content_hash=content_hash,
            ingested_at=document.metadata["ingested_at"],
            n_children=n_children,
        )
        self._manifest.add(entry)
        if rebuild:
            self._rebuild_query_retriever()
        logger.info("Ingested %s (document_id=%s, child_chunks=%d)", entry.source, entry.document_id, n_children)
        return {
            "status": "ingested",
            "document_id": entry.document_id,
            "source": entry.source,
            "file_type": entry.file_type,
            "child_chunks": n_children,
        }

    def ingest_path(self, path: str | Path) -> dict[str, Any]:
        """Ingest a single file or every supported file under a directory."""
        path = Path(path)
        if path.is_file():
            return {"results": [self.ingest_file(path)]}
        if not path.is_dir():
            raise FileNotFoundError(path)

        files = sorted(
            p for p in path.rglob("*") if p.suffix.lower().lstrip(".") in SUPPORTED_SUFFIXES
        )
        results = []
        for f in files:
            try:
                results.append(self.ingest_file(f, rebuild=False))
            except Exception as exc:  # noqa: BLE001 - keep going through the corpus
                logger.exception("Failed to ingest %s", f)
                results.append({"status": "error", "source": f.name, "error": str(exc)})
        # Rebuild the hybrid index once for the whole batch.
        self._rebuild_query_retriever()
        ingested = sum(1 for r in results if r.get("status") == "ingested")
        duplicates = sum(1 for r in results if r.get("status") == "duplicate")
        errors = sum(1 for r in results if r.get("status") == "error")
        return {
            "total": len(results),
            "ingested": ingested,
            "duplicates": duplicates,
            "errors": errors,
            "results": results,
        }

    # -------------------------------------------------------------- manage
    def list_documents(self) -> list[dict[str, Any]]:
        return [vars(e) for e in self._manifest.list()]

    def delete_document(self, document_id: str) -> dict[str, Any]:
        """Remove a document's child chunks (Chroma) and parent chunks (docstore)."""
        entry = self._manifest.get(document_id)
        if entry is None:
            raise KeyError(document_id)

        found = self._vectorstore.get(where={"document_id": document_id}, include=["metadatas"])
        child_ids = found.get("ids", [])
        parent_keys = {
            m.get("doc_id") for m in found.get("metadatas", []) if m.get("doc_id")
        }
        if child_ids:
            self._vectorstore.delete(ids=child_ids)
        if parent_keys:
            self._docstore.mdelete(list(parent_keys))
        self._manifest.remove(document_id)
        self._rebuild_query_retriever()

        logger.info(
            "Deleted document %s (%d child chunks, %d parent chunks)",
            document_id,
            len(child_ids),
            len(parent_keys),
        )
        return {
            "status": "deleted",
            "document_id": document_id,
            "source": entry.source,
            "child_chunks_removed": len(child_ids),
            "parent_chunks_removed": len(parent_keys),
        }

    # -------------------------------------------------------------- query
    def _retrieve(self, question: str, k: int | None) -> list[Document]:
        k = k or self.settings.retrieval_k
        if self._reranker is not None:
            # Reranker decides the final count; components fetch fetch_k candidates.
            self._reranker.top_n = k
        elif self._query_retriever is self._retriever:
            # Dense-only, no rerank: control k directly on the parent retriever.
            self._retriever.search_kwargs = {"k": k}
        docs = self._query_retriever.invoke(question)
        return docs[:k]

    @staticmethod
    def _citations(docs: list[Document]) -> list[dict[str, Any]]:
        citations = []
        for d in docs:
            snippet = d.page_content[:_SNIPPET_CHARS].strip()
            if len(d.page_content) > _SNIPPET_CHARS:
                snippet += "…"
            citations.append(
                {
                    "source": d.metadata.get("source"),
                    "document_id": d.metadata.get("document_id"),
                    "file_type": d.metadata.get("file_type"),
                    "snippet": snippet,
                }
            )
        return citations

    def answer(self, question: str, k: int | None = None) -> dict[str, Any]:
        """Retrieve relevant context and generate an answer with citations."""
        docs = self._retrieve(question, k)
        answer_text = llm.generate_answer(self._llm, question, docs)
        return {
            "answer": answer_text,
            "citations": self._citations(docs),
            "n_context_docs": len(docs),
        }

    def stream_answer(self, question: str, k: int | None = None) -> Iterator[str]:
        """Yield answer text incrementally for a streaming response."""
        docs = self._retrieve(question, k)
        yield from llm.stream_answer(self._llm, question, docs)

    def answer_with_contexts(self, question: str, k: int | None = None) -> dict[str, Any]:
        """Return the answer together with the raw retrieved passage texts.

        Used by the evaluation harness, which needs the exact contexts that
        produced the answer (a single retrieval, not two).
        """
        docs = self._retrieve(question, k)
        answer_text = llm.generate_answer(self._llm, question, docs)
        return {"answer": answer_text, "contexts": [d.page_content for d in docs]}


@lru_cache
def get_pipeline() -> RagPipeline:
    """Return the process-wide singleton pipeline."""
    return RagPipeline(get_settings())
