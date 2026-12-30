"""Local embeddings factory.

The model runs in-process (no API key, no rate limits) on one of two backends:

* ``fastembed`` (default): ONNX Runtime, no PyTorch. Small enough for a 512 MB host.
* ``sentence-transformers``: PyTorch; needs the ``full`` extra.

Both produce L2-normalised vectors, and the query side gets the model's
retrieval instruction prefixed (documents are embedded bare).
"""

from __future__ import annotations

import threading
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
        # peak activation memory of a 512 MB host to one batch at a time.
        self._lock = threading.Lock()

    def embed_documents_array(self, texts: list[str]) -> np.ndarray:
        """L2-normalised float32 matrix, one row per text (memory-light path)."""
        if not texts:
            return np.zeros((0, 0), dtype=np.float32)
        with self._lock:
            vecs = np.stack([np.asarray(v, dtype=np.float32)
                             for v in self._model.embed(texts, batch_size=self.batch_size)])
        norms = np.linalg.norm(vecs, axis=1, keepdims=True)
        vecs /= np.where(norms == 0, 1.0, norms)
        return vecs

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return self.embed_documents_array(list(texts)).tolist()

    def embed_query(self, text: str) -> list[float]:
        return self.embed_documents_array([self.query_instruction + text])[0].tolist()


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
