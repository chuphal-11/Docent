"""Hybrid retrieval over Postgres: pgvector (children) + full-text (parents).

Replaces Chroma, the file docstore and the in-memory BM25 index. The shape of
the search is unchanged from the LangChain version it replaces:

* **Dense:** the nearest ``max(CHILD_FETCH_K, 3k)`` *child* chunks by cosine
  distance, mapped to their parents in first-seen order (what
  ``ParentDocumentRetriever`` did).
* **Lexical:** the top ``FETCH_K`` parents by full-text score; see
  ``FTS_MODE`` in :mod:`rag.config`.
* **Fusion:** weighted reciprocal-rank fusion with ``RRF_C`` and
  ``DENSE_WEIGHT``, ties broken by first appearance (lexical list first),
  exactly like ``EnsembleRetriever(retrievers=[bm25, dense])``.

Only *active* chunks are searched: the current version of each non-archived
document (see :mod:`rag.db.models`). Nothing here holds mutable state, so one
instance serves concurrent requests.
"""

import logging
import uuid
from dataclasses import dataclass

from langchain_core.documents import Document
from sqlalchemy import bindparam, text
from sqlalchemy.orm import Session, sessionmaker

from rag.config import Settings

logger = logging.getLogger(__name__)

# Scope filter shared by every query: ``:all_libs`` (no library filter, for
# the operator/eval path) or the given libraries, and optionally documents.
_SCOPE = (
    "(CAST(:all_libs AS boolean) OR {a}.library_id = ANY(CAST(:libs AS uuid[]))) "
    "AND (cardinality(CAST(:docs AS uuid[])) = 0 OR {a}.document_id = ANY(CAST(:docs AS uuid[])))"
)

# MATERIALIZED + an outer ORDER BY: with pgvector's iterative index scans
# (relaxed order) the inner list may come back slightly out of order.
_DENSE_SQL = text(
    f"""
    WITH nn AS MATERIALIZED (
      SELECT c.parent_id, c.embedding <=> CAST(:q AS vector) AS dist
      FROM docent.child_chunks c
      WHERE c.active AND {_SCOPE.format(a="c")}
      ORDER BY c.embedding <=> CAST(:q AS vector)
      LIMIT :n
    )
    SELECT parent_id FROM nn ORDER BY dist
    """
)

# Okapi BM25 over the stored tsvector. Query lexemes come from the same
# ``english`` configuration as the index; tf is the lexeme's position count and
# the document length is the stored token count. IDF uses the non-negative
# Lucene form, ln(1 + (N - df + .5) / (df + .5)), because the classic form goes
# negative for terms in more than half the corpus ("bank" here).
_BM25_SQL = text(
    f"""
    WITH q AS (
      SELECT DISTINCT lexeme FROM unnest(to_tsvector('english'::regconfig, :text))
    ),
    tq AS (
      SELECT string_agg(quote_literal(lexeme), ' | ')::tsquery AS query FROM q
    ),
    stats AS (
      SELECT count(*)::float8 AS n, greatest(avg(doc_len), 1)::float8 AS avgdl
      FROM docent.parent_chunks p0 WHERE p0.active AND {_SCOPE.format(a="p0")}
    ),
    idf AS (
      SELECT q.lexeme,
             ln(1 + (s.n - d.df + 0.5) / (d.df + 0.5)) AS idf
      FROM q
      CROSS JOIN stats s
      CROSS JOIN LATERAL (
        SELECT count(*)::float8 AS df FROM docent.parent_chunks p
        WHERE p.active AND {_SCOPE.format(a="p")} AND p.tsv @@ quote_literal(q.lexeme)::tsquery
      ) d
    )
    SELECT p.id,
           sum(i.idf * (u.tf * (:k1 + 1)) /
               (u.tf + :k1 * (1 - :b + :b * p.doc_len / s.avgdl))) AS score
    FROM docent.parent_chunks p
    CROSS JOIN tq
    CROSS JOIN stats s
    CROSS JOIN LATERAL (
      SELECT lexeme, coalesce(array_length(positions, 1), 1)::float8 AS tf FROM unnest(p.tsv)
    ) u
    JOIN idf i ON i.lexeme = u.lexeme
    WHERE p.active AND {_SCOPE.format(a="p")} AND tq.query IS NOT NULL AND p.tsv @@ tq.query
    GROUP BY p.id
    ORDER BY score DESC, p.id
    LIMIT :n
    """
)


def _rank_sql(rank_fn: str, query_expr: str) -> str:
    return f"""
    WITH tq AS (SELECT {query_expr} AS query)
    SELECT p.id, {rank_fn}(p.tsv, tq.query) AS score
    FROM docent.parent_chunks p CROSS JOIN tq
    WHERE p.active AND {_SCOPE.format(a="p")} AND p.tsv @@ tq.query
    ORDER BY score DESC, p.id
    LIMIT :n
    """


_OR_QUERY = (
    "(SELECT string_agg(quote_literal(lexeme), ' | ')::tsquery "
    "FROM (SELECT DISTINCT lexeme FROM unnest(to_tsvector('english'::regconfig, :text))) q)"
)
_WEBSEARCH_QUERY = "websearch_to_tsquery('english'::regconfig, :text)"

_PARENTS_SQL = text(
    """
    SELECT p.id, p.content, p.metadata, p.chunk_index, p.document_id, p.version_id,
           v.version_no, v.original_filename, v.file_type, d.title
    FROM docent.parent_chunks p
    JOIN docent.document_versions v ON v.id = p.version_id
    JOIN docent.documents d ON d.id = p.document_id
    WHERE p.id IN :ids
      AND p.active AND NOT d.archived AND d.current_version_id = p.version_id
    """
).bindparams(bindparam("ids", expanding=True))


def _vector_literal(vec: list[float]) -> str:
    return "[" + ",".join(f"{x:.7g}" for x in vec) + "]"


@dataclass(frozen=True)
class PgRetriever:
    settings: Settings
    sessions: sessionmaker[Session]
    embeddings: object  # langchain Embeddings
    cross_encoder: object | None = None

    # ------------------------------------------------------------ components
    def dense_parent_ids(self, session: Session, question: str, n_children: int, scope: dict) -> list[uuid.UUID]:
        vec = self.embeddings.embed_query(question)
        ef = max(self.settings.hnsw_ef_search, n_children)
        session.execute(text("SELECT set_config('hnsw.ef_search', :ef, true)"), {"ef": str(ef)})
        if not scope["all_libs"] and _supports_iterative_scan(session):
            # A scoped search filters after the index scan; let pgvector keep
            # scanning until enough rows pass the filter.
            session.execute(text("SELECT set_config('hnsw.iterative_scan', 'relaxed_order', true)"))
        rows = session.execute(_DENSE_SQL, {"q": _vector_literal(vec), "n": n_children, **scope}).scalars()
        seen: dict[uuid.UUID, None] = {}
        for pid in rows:
            seen.setdefault(pid, None)
        return list(seen)

    def lexical_parent_ids(self, session: Session, question: str, n: int, scope: dict) -> list[uuid.UUID]:
        mode = self.settings.fts_mode
        if mode == "bm25":
            stmt = _BM25_SQL
            params = {"text": question, "n": n, "k1": self.settings.bm25_k1, "b": self.settings.bm25_b}
        else:
            expr = _OR_QUERY if mode == "or" else _WEBSEARCH_QUERY
            stmt = text(_rank_sql(self.settings.fts_rank, expr))
            params = {"text": question, "n": n}
        return list(session.execute(stmt, {**params, **scope}).scalars())

    @staticmethod
    def fuse(lists: list[list[uuid.UUID]], weights: list[float], c: int) -> list[uuid.UUID]:
        """Weighted RRF; ties keep first-appearance order across ``lists``."""
        scores: dict[uuid.UUID, float] = {}
        for ids, w in zip(lists, weights):
            for rank, pid in enumerate(ids, start=1):
                scores[pid] = scores.get(pid, 0.0) + w / (rank + c)
        order = {pid: i for i, pid in enumerate(scores)}
        return sorted(scores, key=lambda pid: (-scores[pid], order[pid]))

    def _load(self, session: Session, ids: list[uuid.UUID]) -> list[Document]:
        if not ids:
            return []
        rows = {r.id: r for r in session.execute(_PARENTS_SQL, {"ids": ids})}
        docs = []
        for pid in ids:
            r = rows.get(pid)
            if r is None:  # deactivated between the two queries
                continue
            meta = dict(r.metadata or {})
            meta.update(
                {
                    "source": r.original_filename,
                    "title": r.title,
                    "file_type": r.file_type,
                    "document_id": str(r.document_id),
                    "version_id": str(r.version_id),
                    "version_no": r.version_no,
                    "parent_id": str(r.id),
                    "chunk_index": r.chunk_index,
                }
            )
            docs.append(Document(page_content=r.content, metadata=meta))
        return docs

    # ----------------------------------------------------------------- query
    def retrieve(
        self,
        question: str,
        k: int,
        library_ids: list[uuid.UUID] | None = None,
        document_ids: list[uuid.UUID] | None = None,
    ) -> list[Document]:
        """Top ``k`` parents. ``library_ids=None`` searches every library
        (operator/eval use only); the API always passes the caller's scope."""
        s = self.settings
        if library_ids is not None and not library_ids:
            return []
        scope = {
            "all_libs": library_ids is None,
            "libs": list(library_ids or []),
            "docs": list(document_ids or []),
        }
        with self.sessions() as session, session.begin():
            dense = self.dense_parent_ids(session, question, max(s.child_fetch_k, 3 * k), scope)
            if s.retrieval_mode == "hybrid":
                lexical = self.lexical_parent_ids(session, question, s.fetch_k, scope)
                ids = self.fuse([lexical, dense], [1 - s.dense_weight, s.dense_weight], s.rrf_c)
            else:
                ids = dense
            docs = self._load(session, ids)
        if self.cross_encoder is not None:
            from langchain_classic.retrievers.document_compressors import CrossEncoderReranker

            reranker = CrossEncoderReranker(model=self.cross_encoder, top_n=k)
            docs = list(reranker.compress_documents(docs, question))
        return docs[:k]


_ITERATIVE: dict[str, bool] = {}


def _supports_iterative_scan(session: Session) -> bool:
    """pgvector >= 0.8 has ``hnsw.iterative_scan``. Checked once per database."""
    key = str(session.get_bind().url)
    if key not in _ITERATIVE:
        ver = session.execute(text("SELECT extversion FROM pg_extension WHERE extname = 'vector'")).scalar()
        parts = [int(x) for x in (ver or "0").split(".")[:2] if x.isdigit()]
        _ITERATIVE[key] = tuple(parts + [0, 0])[:2] >= (0, 8)
    return _ITERATIVE[key]


def build_cross_encoder(settings: Settings):
    """Load the reranker model once, or ``None`` when reranking is off."""
    if not settings.rerank:
        return None
    from langchain_community.cross_encoders import HuggingFaceCrossEncoder

    logger.info("Loading reranker %s", settings.reranker_model)
    return HuggingFaceCrossEncoder(model_name=settings.reranker_model)
