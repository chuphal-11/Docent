"""FastEmbedEmbeddings: per-batch model turns, query priority, identical vectors."""

import os
import threading
import time

import numpy as np
import pytest

from rag.embeddings import FastEmbedEmbeddings


# ---------------------------------------------------------------- real model
@pytest.fixture(scope="module")
def real_embeddings():
    cache = os.environ.get("EMBEDDING_CACHE_DIR")
    pytest.importorskip("fastembed")
    if not cache or not os.path.isdir(cache):
        pytest.skip("set EMBEDDING_CACHE_DIR to a fastembed cache holding the model")
    return FastEmbedEmbeddings("BAAI/bge-small-en-v1.5", query_instruction="q: ",
                               cache_dir=cache, batch_size=4)


def _old_whole_list(e: FastEmbedEmbeddings, texts: list[str]) -> np.ndarray:
    """The pre-change path: one embed() call over the whole list, then per-row L2."""
    vecs = np.stack([np.asarray(v, dtype=np.float32)
                     for v in e._model.embed(texts, batch_size=e.batch_size)])
    norms = np.linalg.norm(vecs, axis=1, keepdims=True)
    vecs /= np.where(norms == 0, 1.0, norms)
    return vecs


def test_vectors_byte_identical_to_whole_list_call(real_embeddings):
    # 75 texts: more than two of fastembed's length-sorting windows (8 batches of
    # 4), not a multiple of the batch size, of very different lengths.
    texts = [("word%d " % i) * (1 + (i * 37) % 120) + "end." for i in range(75)]
    new = real_embeddings.embed_documents_array(texts)
    old = _old_whole_list(real_embeddings, texts)
    assert new.dtype == np.float32 and new.shape == old.shape == (75, 384)
    assert new.tobytes() == old.tobytes()
    q = real_embeddings.embed_query("what is an agent?")
    assert np.asarray(q, dtype=np.float32).tobytes() == \
        _old_whole_list(real_embeddings, ["q: what is an agent?"])[0].tobytes()


# ---------------------------------------------------------------- fake slow model
class _SlowModel:
    """Stands in for fastembed.TextEmbedding: BATCH_S seconds per batch, records call order."""

    BATCH_S = 0.05

    def __init__(self, *a, **k):
        self.calls: list[tuple[str, int]] = []
        self._mu = threading.Lock()

    def embed(self, texts, batch_size):
        for i in range(0, len(texts), batch_size):
            batch = texts[i:i + batch_size]
            with self._mu:
                self.calls.append(("query" if batch[0].startswith("q:") else "doc", len(batch)))
            time.sleep(self.BATCH_S)
            for t in batch:
                yield np.full(8, float(len(t)), dtype=np.float32)


@pytest.fixture
def slow_embeddings(monkeypatch):
    import fastembed
    monkeypatch.setattr(fastembed, "TextEmbedding", _SlowModel)
    return FastEmbedEmbeddings("fake", query_instruction="q: ", batch_size=4)


def test_query_during_long_document_waits_about_one_batch(slow_embeddings):
    e = slow_embeddings
    n_docs = 200  # 50 batches x 50 ms = 2.5 s for the whole document
    doc_done = threading.Event()
    result = {}

    def ingest():
        result["vecs"] = e.embed_documents_array([f"chunk {i}" for i in range(n_docs)])
        doc_done.set()

    t = threading.Thread(target=ingest)
    t.start()
    time.sleep(0.3)  # the document is a few batches in
    s = time.perf_counter()
    q = e.embed_query("hello")
    waited = time.perf_counter() - s
    assert not doc_done.is_set(), "the document finished first; the test proves nothing"
    t.join()

    # Bounded by the batch in progress plus the query's own batch, not the 2.5 s document.
    assert waited < 4 * _SlowModel.BATCH_S, waited
    assert len(q) == 8
    assert result["vecs"].shape == (n_docs, 8)
    # Priority: the query went in right after the document batch that was running.
    kinds = [k for k, _ in e._model.calls]
    qi = kinds.index("query")
    assert 0 < qi < n_docs // 4
    assert kinds.count("doc") == n_docs // 4
    assert all(size == 4 for k, size in e._model.calls if k == "doc")


def test_many_queries_do_not_starve_and_model_is_released(slow_embeddings):
    e = slow_embeddings
    doc = threading.Thread(target=e.embed_documents_array, args=([f"c{i}" for i in range(80)],))
    doc.start()
    time.sleep(0.1)
    qs = [threading.Thread(target=e.embed_query, args=(f"x{i}",)) for i in range(5)]
    for q in qs:
        q.start()
    for q in qs:
        q.join(timeout=5)
    doc.join(timeout=10)
    assert not doc.is_alive() and not any(q.is_alive() for q in qs)
    assert e._busy is False and e._queries_waiting == 0


def test_model_released_when_embed_raises(slow_embeddings, monkeypatch):
    e = slow_embeddings

    def boom(texts, batch_size):
        raise RuntimeError("onnx failed")
        yield  # pragma: no cover

    monkeypatch.setattr(e._model, "embed", boom)
    with pytest.raises(RuntimeError):
        e.embed_documents_array(["a", "b"])
    assert e._busy is False
    monkeypatch.undo()
    assert e.embed_documents_array([]).shape == (0, 0)

