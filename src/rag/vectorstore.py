"""Persistent storage for the retriever.

Two stores are involved in parent/child retrieval:

* **Chroma** holds the embedded *child* chunks (persisted to disk).
* A **file-backed docstore** holds the larger *parent* chunks.

The prototype used an in-memory parent store, which is lost on restart and
leaves Chroma pointing at missing parents. Here both are persistent, so the
service can be restarted without re-ingesting.
"""

from langchain_chroma import Chroma
from langchain_classic.storage import LocalFileStore, create_kv_docstore
from langchain_core.stores import BaseStore
from langchain_core.embeddings import Embeddings

from rag.config import Settings


def build_vectorstore(settings: Settings, embeddings: Embeddings) -> Chroma:
    return Chroma(
        collection_name=settings.collection_name,
        embedding_function=embeddings,
        persist_directory=str(settings.chroma_dir),
    )


def build_docstore(settings: Settings) -> BaseStore:
    """File-backed store for parent documents (survives restarts)."""
    return create_kv_docstore(LocalFileStore(str(settings.docstore_dir)))
