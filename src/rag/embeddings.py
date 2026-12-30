"""Local embeddings factory.

The model runs in-process (no API key, no rate limits) on one of two backends:

* ``fastembed`` (default): ONNX Runtime, no PyTorch. Small enough for a 512 MB host.
* ``sentence-transformers``: PyTorch; needs the ``full`` extra.

Both produce L2-normalised vectors, and the query side gets the model's
retrieval instruction prefixed (documents are embedded bare).
"""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import numpy as np
from langchain_core.embeddings import Embeddings

from rag.config import Settings


class FastEmbedEmbeddings(Embeddings):
    """bge-style embeddings via fastembed (ONNX Runtime)."""

    def __init__(self, model_name: str, query_instruction: str = "",
                 cache_dir: str | None = None, batch_size: int = 4):
        from fastembed import TextEmbedding

        self.query_instruction = query_instruction
        self.batch_size = batch_size
        self._model = TextEmbedding(model_name, cache_dir=cache_dir)
        # ONNX sessions are thread-safe for inference, but serialising keeps the
        # peak activation memory of a 512 MB host to one batch at a time. The
        # model is held one step per turn, not one call: with INGEST_INLINE the
        # worker thread shares this instance with chat, and holding it for a whole
        # document made a chat's embed_query wait for all of it (measured on
        # 0.1 CPU: 662 chunks, 405-611 s wait for a 0.2-0.5 s query). A waiting
        # query also goes ahead of the document's next step (see _turn).
        self._cond = threading.Condition()
        self._busy = False
        self._queries_waiting = 0

    @contextmanager
    def _turn(self, query: bool) -> Iterator[None]:
        """Exclusive use of the model for one step; queries go before document steps.

        A plain lock is no help here: the worker re-takes it right after releasing
        it, before the woken chat thread runs, so a query could still wait several
        steps. Document steps therefore also wait while any query is queued.
        """
        with self._cond:
            if query:
                self._queries_waiting += 1
            try:
                while self._busy or (not query and self._queries_waiting):
                    self._cond.wait()
            finally:
                if query:
                    self._queries_waiting -= 1
            self._busy = True
        try:
            yield
        finally:
            with self._cond:
                self._busy = False
                self._cond.notify_all()

    def _embed(self, texts: list[str], query: bool) -> np.ndarray:
        if not texts:
            return np.zeros((0, 0), dtype=np.float32)
        # One embed() call over the whole list, so fastembed forms exactly the
        # batches it always did (it length-sorts within windows of 8 batches;
        # per-batch calls would lose that and cost ~35% more CPU). Only the model
        # turn is per step: each next() runs at most one window of ONNX batches.
        vectors = iter(self._model.embed(texts, batch_size=self.batch_size))
        rows: list[np.ndarray] = []
        while True:
            with self._turn(query):
                v = next(vectors, None)
            if v is None:
                break
            rows.append(np.asarray(v, dtype=np.float32))
        vecs = np.stack(rows)
        del rows
        norms = np.linalg.norm(vecs, axis=1, keepdims=True)
        vecs /= np.where(norms == 0, 1.0, norms)
        return vecs

    def embed_documents_array(self, texts: list[str]) -> np.ndarray:
        """L2-normalised float32 matrix, one row per text (memory-light path)."""
        return self._embed(texts, query=False)

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return self.embed_documents_array(list(texts)).tolist()

    def embed_query(self, text: str) -> list[float]:
        return self._embed([self.query_instruction + text], query=True)[0].tolist()


def _sentence_transformers(settings: Settings) -> Any:
    from langchain_huggingface import HuggingFaceEmbeddings

    class InstructedEmbeddings(HuggingFaceEmbeddings):
        """``HuggingFaceEmbeddings`` with a query-only instruction prefix.

        Asymmetric-retrieval models (BGE, E5, GTE) are trained with a short
        instruction on the query side only; without it ``embed_query`` and
        ``embed_documents`` would produce identical vectors.
        """

        query_instruction: str = ""

        def embed_query(self, text: str) -> list[float]:
            return super().embed_query(self.query_instruction + text)

    return InstructedEmbeddings(
        model_name=settings.embedding_model,
        query_instruction=settings.query_instruction,
        encode_kwargs={"normalize_embeddings": True},
    )


def build_embeddings(settings: Settings) -> Embeddings:
    if settings.embedding_backend == "sentence-transformers":
        return _sentence_transformers(settings)
    return FastEmbedEmbeddings(
        settings.embedding_model,
        query_instruction=settings.query_instruction,
        cache_dir=settings.embedding_cache_dir,
        batch_size=settings.embedding_batch_size,
    )
