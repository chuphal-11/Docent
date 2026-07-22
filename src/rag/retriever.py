"""Retriever assembly.

v1/v2 used a single dense ``ParentDocumentRetriever``. v4 Track B adds two
optional, config-driven layers on top:

* **hybrid search** — fuse the dense retriever with a BM25 (keyword) retriever
  over the same parent documents, so exact terms (IDs, codes, dates) aren't
  missed by the embedding model.
* **reranking** — re-score the fused candidates with a FlashRank cross-encoder
  and keep the best ``k``.

Both are toggled from :class:`~rag.config.Settings` (``retrieval_mode`` /
``rerank``), so retrieval can be A/B'd against the v3 eval harness.
"""

import logging

from langchain_chroma import Chroma
from langchain_classic.retrievers import (
    ContextualCompressionRetriever,
    EnsembleRetriever,
    ParentDocumentRetriever,
)
from langchain_classic.retrievers.document_compressors import FlashrankRerank
from langchain_community.retrievers import BM25Retriever
from langchain_core.documents import Document
from langchain_core.retrievers import BaseRetriever
from langchain_core.stores import BaseStore
from langchain_text_splitters import RecursiveCharacterTextSplitter

from rag.config import Settings

logger = logging.getLogger(__name__)


def build_retriever(
    vectorstore: Chroma,
    docstore: BaseStore,
    parent_splitter: RecursiveCharacterTextSplitter,
    child_splitter: RecursiveCharacterTextSplitter,
    k: int,
) -> ParentDocumentRetriever:
    """The dense parent/child retriever (also used for ingestion)."""
    return ParentDocumentRetriever(
        vectorstore=vectorstore,
        docstore=docstore,
        child_splitter=child_splitter,
        parent_splitter=parent_splitter,
        search_kwargs={"k": k},
    )


def load_parent_documents(docstore: BaseStore) -> list[Document]:
    """Read every stored parent document (used to build the BM25 index)."""
    keys = list(docstore.yield_keys())
    if not keys:
        return []
    return [doc for doc in docstore.mget(keys) if doc is not None]


def build_query_retriever(
    settings: Settings,
    dense_retriever: ParentDocumentRetriever,
    parent_docs: list[Document],
) -> BaseRetriever:
    """Compose the retriever used at query time from config.

    dense | hybrid, optionally wrapped in a FlashRank reranker. Falls back to
    dense-only when the corpus is empty (BM25 needs documents).
    """
    base: BaseRetriever = dense_retriever

    if settings.retrieval_mode == "hybrid" and parent_docs:
        bm25 = BM25Retriever.from_documents(parent_docs)
        bm25.k = settings.fetch_k
        dense_retriever.search_kwargs = {"k": settings.fetch_k}
        base = EnsembleRetriever(
            retrievers=[bm25, dense_retriever],
            weights=[1 - settings.dense_weight, settings.dense_weight],
        )
        logger.info("Query retriever: hybrid (BM25 + dense) over %d parents", len(parent_docs))
    else:
        dense_retriever.search_kwargs = {"k": settings.fetch_k if settings.rerank else settings.retrieval_k}
        logger.info("Query retriever: dense-only")

    if settings.rerank:
        reranker = FlashrankRerank(top_n=settings.retrieval_k)
        base = ContextualCompressionRetriever(base_compressor=reranker, base_retriever=base)
        logger.info("Reranking enabled (FlashRank, top_n=%d)", settings.retrieval_k)

    return base
