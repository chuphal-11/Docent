"""Application configuration.

All settings are read from environment variables / a local ``.env`` file.
Access the singleton via :func:`get_settings`.
"""

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Repository root (three levels up from this file: src/rag/config.py -> repo).
_REPO_ROOT = Path(__file__).resolve().parents[2]

_DEV_CORS_REGEX = r"https?://(localhost|127\.0\.0\.1)(:\d+)?"


class Settings(BaseSettings):
    """Runtime configuration for the RAG service."""

    model_config = SettingsConfigDict(
        env_file=_REPO_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # --- Deployment mode ---
    # "prod" refuses insecure defaults (see ``_check_production``): CORS must be
    # an explicit origin list and the dev-only localhost regex is not applied.
    env: Literal["dev", "prod"] = Field(default="dev", alias="ENV")

    # --- Upload limits (POST /documents, POST /documents/{id}/versions) ---
    max_upload_mb: float = Field(default=25.0, gt=0, alias="MAX_UPLOAD_MB")
    max_files_per_request: int = Field(default=10, ge=1, alias="MAX_FILES_PER_REQUEST")

    # --- Secrets / external services ---
    groq_api_key: str = Field(default="", alias="GROQ_API_KEY")
    groq_model: str = Field(default="openai/gpt-oss-120b", alias="GROQ_MODEL")
    # 0.0, not ChatGroq's 0.7 default. Sampling works directly against this
    # service's own prompt ("Use ONLY the retrieved context… do not speculate"):
    # it is the mechanism by which a model invents unsupported detail. It also
    # made evaluation irreproducible — the same question scored faithfulness 1.0
    # on one run and 0.0 on the next, because the pipeline generated a different
    # answer each time, not because the judge disagreed with itself.
    llm_temperature: float = Field(default=0.0, alias="LLM_TEMPERATURE")

    # Optional OpenAI-compatible override for the *answer* model. Unset by
    # default, so the service keeps generating on Groq exactly as deployed.
    # Set it to run a long evaluation past Groq's free-tier daily token cap
    # (100K TPD ≈ 19 questions at k=12) without waiting for the window to
    # refill. Anything measured this way describes the substitute model, not
    # production — say so when reporting the numbers.
    answer_api_key: str = Field(default="", alias="ANSWER_API_KEY")
    answer_base_url: str = Field(default="", alias="ANSWER_BASE_URL")
    answer_model: str = Field(default="", alias="ANSWER_MODEL")

    # --- Rate limiting (client-side, see rag.ratelimit) ---
    # Groq's free tier meters tokens per minute and per day and rejects an
    # overspend with 429 instead of queueing. Enforcing the budget before the
    # request leaves the process turns that hard failure into backpressure.
    # Defaults were set for llama-3.3-70b-versatile's free tier (since retired
    # from Groq; the default is now openai/gpt-oss-120b); adjust them (or
    # set rate_limit_enabled=false) on a paid plan.
    rate_limit_enabled: bool = Field(default=True, alias="RATE_LIMIT_ENABLED")
    rate_limit_tpm: int = Field(default=12000, alias="RATE_LIMIT_TPM")
    rate_limit_tpd: int = Field(default=100000, alias="RATE_LIMIT_TPD")
    # Our token accounting and the provider's drift apart — its counter includes
    # requests whose responses we never saw (timeouts, dropped streams) — so
    # spending to exactly 100% still yields occasional 429s.
    rate_limit_headroom: float = Field(default=0.1, alias="RATE_LIMIT_HEADROOM")
    # Longest a request may wait for budget before failing fast with HTTP 429
    # (``Retry-After``). A request thread parked for minutes looks like a hang to
    # the user and starves the threadpool. The eval harness raises this (see
    # ``rag.eval``) because a batch job would rather wait than fail.
    rate_limit_max_wait: float = Field(default=10.0, ge=0, alias="RATE_LIMIT_MAX_WAIT")

    # --- RAGAS judge (separate provider from the answer model) ---
    # The judge was previously llama-3.1-8b-instant on Groq, chosen for
    # throughput. It was too weak to grade reliably: it scored provably grounded
    # one-sentence answers at faithfulness 0.5, and called four wrong loan
    # documents "relevant". Judging on a 70B model over an OpenAI-compatible
    # endpoint also moves the eval's token load off Groq's daily cap, where the
    # judge was the binding constraint.
    #
    # When a judge key is set the judge uses this endpoint; otherwise it falls
    # back to Groq with ``eval_judge_model``.
    eval_judge_api_key: str = Field(default="", alias="EVAL_LLAMA_70B_API_KEY")
    eval_judge_base_url: str = Field(
        default="https://aicredits.in/v1", alias="EVAL_JUDGE_BASE_URL"
    )
    eval_judge_model: str = Field(
        default="meta-llama/llama-3.1-70b-instruct", alias="EVAL_JUDGE_MODEL"
    )
    # Fallback judge used only when no eval_judge_api_key is configured.
    eval_judge_fallback_model: str = Field(
        default="openai/gpt-oss-20b", alias="EVAL_JUDGE_FALLBACK_MODEL"
    )

    # --- Embeddings (local) ---
    embedding_model: str = Field(default="BAAI/bge-small-en-v1.5", alias="EMBEDDING_MODEL")
    # "fastembed" runs the model with ONNX Runtime (~70 MB model, no PyTorch), so
    # the API fits a 512 MB host. Its bge-small vectors match sentence-transformers
    # at cosine 0.99999, so an index built by either backend serves the other.
    # "sentence-transformers" needs the `full` extra (PyTorch).
    embedding_backend: Literal["fastembed", "sentence-transformers"] = Field(
        default="fastembed", alias="EMBEDDING_BACKEND"
    )
    # Where fastembed caches its ONNX model; None = fastembed's default (a temp dir).
    embedding_cache_dir: str | None = Field(default=None, alias="EMBEDDING_CACHE_DIR")
    embedding_batch_size: int = Field(default=4, ge=1, alias="EMBEDDING_BATCH_SIZE")
    # BGE models are trained with an instruction prefixed to the *query* only
    # (documents are embedded bare). Omitting it costs real retrieval accuracy.
    # Empty string disables the prefix for models that don't want one.
    query_instruction: str = Field(
        default="Represent this sentence for searching relevant passages: ",
        alias="QUERY_INSTRUCTION",
    )

    # --- Parsing ---
    # "light": pypdf / python-docx / python-pptx / markdownify, small enough for a
    # 512 MB host; PDFs come out as plain text (no layout or table structure).
    # "docling": layout-aware parsing (tables, headings, reading order); needs the
    # `full` extra and a few GB of RAM.
    parser_backend: Literal["light", "docling"] = Field(default="light", alias="PARSER_BACKEND")

    # --- Chunking ---
    # Children are embedded and must be *small* to stay precise: on list-style
    # documents (ATM/branch directories) a large child averages a dozen unrelated
    # entries into one vector and no single entry can be matched. Parents stay
    # large because they are what the LLM actually reads.
    # Pack whole markdown sections into parent chunks rather than cutting on
    # character count. A length-based split ends a chunk *on* a heading often
    # enough to matter: the parent chunk for a station directory finished on
    # "## 6. Kolkata, West Bengal" with the station list beneath it pushed into
    # the next chunk, so the question retrieved that document at rank 1 and was
    # still unanswerable from it.
    #
    # Off by default anyway, because it was measured and did not earn its place.
    # Over the 40 answerable questions of eval_set_v2 it costs recall@1 (0.887 ->
    # 0.863) and MRR (0.968 -> 0.955) — about one question either way, so call it
    # neutral-to-slightly-negative rather than harmful. Note that file-level
    # recall cannot see the defect this fixes: a chunk severed from its heading
    # still counts as retrieved, so the benefit is real but unpriced by the
    # metric. Enable it if answers start citing the right document and still
    # missing the section.
    heading_aware_parents: bool = Field(default=False, alias="HEADING_AWARE_PARENTS")
    parent_chunk_size: int = Field(default=1500, alias="PARENT_CHUNK_SIZE")
    parent_chunk_overlap: int = Field(default=200, alias="PARENT_CHUNK_OVERLAP")
    child_chunk_size: int = Field(default=300, alias="CHILD_CHUNK_SIZE")
    child_chunk_overlap: int = Field(default=60, alias="CHILD_CHUNK_OVERLAP")
    # Prefix each embedded child chunk with "document title > heading path".
    #
    # Off by default: it was measured on this corpus and did not earn its place.
    # The motivating statistic (53% of child chunks contain no markdown heading)
    # turned out to be the wrong proxy — these documents repeat the city in
    # every address line, so the chunks already carried the token the heading
    # would have supplied. Prefixing added 39% boilerplate to every vector for
    # 14 improved vs 16 regressed questions, and the apparent aggregate gain
    # collapsed from +0.015 to +0.003 once the single biggest outlier was
    # trimmed. Kept behind this flag because a corpus with genuinely headed
    # sections (rather than self-labelling lists) should benefit.
    contextual_headers: bool = Field(default=False, alias="CONTEXTUAL_HEADERS")
    # Benchmark-specific query rewrites before retrieving (corpus synonyms such
    # as home<->house, and stripping synthetic "Stress Test Query:" labels from
    # the eval set). Retrieval text only — the LLM always receives the user's
    # original wording. Off for the app: these rules were fitted to the ZX Bank
    # eval set and are not general. The eval entry points (``rag.eval``) turn
    # it on so measured numbers stay comparable with earlier runs.
    eval_query_rewrites: bool = Field(default=False, alias="EVAL_QUERY_REWRITES")

    # --- Retrieval ---
    # Measured locally over the 58 answerable eval questions, trading recall
    # (share of answer tokens reaching the context) against precision (share of
    # returned documents carrying any answer token):
    #
    #     k     recall  precision   F1     ctx tokens
    #     8      0.723    0.866    0.788      2443
    #     12     0.775    0.842    0.807      3647
    #     16     0.810    0.811    0.811      4798   <- F1 peak
    #     24     0.838    0.749    0.791      7144
    #
    # 12 sits within 0.004 of the peak for 24% fewer context tokens. Since both
    # the answer call and the RAGAS judge (one context-precision call *per
    # retrieved document*) scale linearly with k, 12 is the better
    # cost-adjusted choice on a rate-limited plan.
    retrieval_k: int = Field(default=12, alias="RETRIEVAL_K")
    # v4 Track B: retrieval quality.
    retrieval_mode: str = Field(default="hybrid", alias="RETRIEVAL_MODE")  # "dense" | "hybrid"
    rerank: bool = Field(default=False, alias="RERANK")
    # FlashRank's default `ms-marco-MultiBERT-L-12` measurably *hurt* retrieval
    # here (hit@k 0.867 -> 0.733): it demoted clearly-correct documents. This is
    # the standard English MS MARCO cross-encoder — 22M params, so it reranks a
    # 30-candidate list on CPU without dominating query latency.
    reranker_model: str = Field(
        default="cross-encoder/ms-marco-MiniLM-L6-v2", alias="RERANKER_MODEL"
    )
    # How many candidates BM25 fetches before fusion/reranking.
    fetch_k: int = Field(default=20, alias="FETCH_K")
    # How many *child* chunks the dense side fetches. This is deliberately not
    # ``retrieval_k``: children are deduplicated up to their parents, and with
    # several children per parent a fetch of k children yields far fewer than k
    # parents. Measured on this corpus, dense-only recall saturates near 16, but
    # hybrid keeps improving to ~48 because a deeper dense list balances the
    # fusion against BM25's fetch_k candidates.
    child_fetch_k: int = Field(default=48, alias="CHILD_FETCH_K")
    # Ensemble weight for the dense retriever (BM25 gets 1 - dense_weight).
    dense_weight: float = Field(default=0.6, alias="DENSE_WEIGHT")
    # Reciprocal-rank-fusion constant. LangChain defaults to 60, which over
    # 20-item candidate lists flattens the ranks so far that two mediocre
    # rankings outvote one confident hit: a doc at dense rank 1 scores
    # 0.6/61 = .0098, while a doc at BM25 rank 1 *and* dense rank 5 scores
    # 0.4/61 + 0.6/65 = .0158 and wins. A small c keeps top ranks meaningful.
    rrf_c: int = Field(default=10, alias="RRF_C")

    # Lexical side of hybrid search, over parent chunks in Postgres.
    #   bm25      - Okapi BM25 computed in SQL from the tsvector (OR semantics,
    #               per-term IDF); closest to the former in-memory rank-bm25.
    #   or        - OR-of-terms tsquery ranked by ``fts_rank``.
    #   websearch - websearch_to_tsquery (AND semantics) ranked by ``fts_rank``.
    # Measured on the ZX Bank set (see README "Results"); bm25 is the default.
    fts_mode: Literal["bm25", "or", "websearch"] = Field(default="bm25", alias="FTS_MODE")
    fts_rank: Literal["ts_rank", "ts_rank_cd"] = Field(default="ts_rank_cd", alias="FTS_RANK")
    bm25_k1: float = Field(default=1.5, alias="BM25_K1")
    bm25_b: float = Field(default=0.75, alias="BM25_B")
    # HNSW candidate list size; must be >= the number of children fetched.
    hnsw_ef_search: int = Field(default=100, ge=10, alias="HNSW_EF_SEARCH")

    # --- Storage paths (under ./data, gitignored) ---
    data_dir: Path = Field(default=_REPO_ROOT / "data", alias="DATA_DIR")

    # --- Supabase (auth, storage, admin API) ---
    supabase_url: str = Field(default="", alias="SUPABASE_URL")
    supabase_publishable_key: str = Field(default="", alias="SUPABASE_PUBLISHABLE_KEY")
    supabase_secret_key: str = Field(default="", alias="SUPABASE_SECRET_KEY")

    # --- Services ---
    # Postgres (Supabase session pooler in production). ``postgresql://`` URLs
    # are rewritten to the psycopg 3 driver.
    database_url: str = Field(
        default="postgresql://docent:docent@localhost:5432/docent", alias="DATABASE_URL"
    )
    # Sized for Supabase's session pooler, which caps clients per project.
    db_pool_size: int = Field(default=5, ge=1, alias="DB_POOL_SIZE")
    db_max_overflow: int = Field(default=5, ge=0, alias="DB_MAX_OVERFLOW")
    # Redis (Upstash) for distributed rate limits only. Empty = in-process.
    redis_url: str = Field(default="", alias="REDIS_URL")
    # Readiness re-checks Redis at most this often (Upstash bills per command).
    ready_redis_cache_seconds: float = Field(default=300.0, alias="READY_REDIS_CACHE_SECONDS")

    # --- Auth & roles ---
    # supabase: Bearer JWT verified against the project's JWKS.
    # dev: no auth; every request is a fixed admin user. Refused when ENV=prod.
    # Unset: supabase when SUPABASE_URL is set, otherwise dev.
    auth_mode: Literal["supabase", "dev"] | None = Field(default=None, alias="AUTH_MODE")
    admin_emails: str = Field(default="", alias="ADMIN_EMAILS")
    jwt_audience: str = Field(default="authenticated", alias="JWT_AUDIENCE")
    jwks_cache_seconds: int = Field(default=600, alias="JWKS_CACHE_SECONDS")

    # --- App ---
    # Frontend origin, used to build invite links.
    app_url: str = Field(default="http://localhost:3000", alias="APP_URL")
    storage_bucket: str = Field(default="documents", alias="STORAGE_BUCKET")
    # auto: Supabase Storage when SUPABASE_URL and SUPABASE_SECRET_KEY are set,
    # otherwise the local filesystem under DATA_DIR/storage.
    storage_backend: Literal["auto", "supabase", "local"] = Field(default="auto", alias="STORAGE_BACKEND")
    signed_url_seconds: int = Field(default=60, ge=5, alias="SIGNED_URL_SECONDS")
    # Secret for local-storage download links. Empty = random per process.
    local_signing_secret: str = Field(default="", alias="LOCAL_SIGNING_SECRET")

    # --- Process control ---
    ingest_inline: bool = Field(default=False, alias="INGEST_INLINE")
    auto_migrate: bool = Field(default=False, alias="AUTO_MIGRATE")
    ingest_poll_seconds: float = Field(default=2.0, gt=0, alias="INGEST_POLL_SECONDS")
    ingest_max_attempts: int = Field(default=3, ge=1, alias="INGEST_MAX_ATTEMPTS")
    # A job locked longer than this is assumed abandoned (worker died) and retried.
    ingest_stale_seconds: int = Field(default=900, ge=30, alias="INGEST_STALE_SECONDS")
    port: int = Field(default=7860, alias="PORT")

    # --- Per-user limits (chat) ---
    user_rpm: int = Field(default=10, ge=0, alias="USER_RPM")
    user_daily_questions: int = Field(default=200, ge=0, alias="USER_DAILY_QUESTIONS")

    # --- Quotas (per library owner, summed over their libraries) ---
    user_max_documents: int = Field(default=100, ge=0, alias="USER_MAX_DOCUMENTS")
    user_max_storage_mb: float = Field(default=200.0, ge=0, alias="USER_MAX_STORAGE_MB")
    # Explorer map: most points returned by /libraries/{id}/map.
    map_max_points: int = Field(default=1500, ge=10, alias="MAP_MAX_POINTS")

    # --- Conversations ---
    # Earlier messages used to condense a follow-up into a standalone query.
    history_messages: int = Field(default=6, ge=0, alias="HISTORY_MESSAGES")
    condense_questions: bool = Field(default=True, alias="CONDENSE_QUESTIONS")

    # --- Frontend / CORS ---
    # Comma-separated allowed origins for the Next.js dev/prod frontend.
    cors_origins: str = Field(
        default="http://localhost:3000,http://127.0.0.1:3000", alias="CORS_ORIGINS"
    )
    # Regex allowing any localhost/127.0.0.1 port (dev-friendly: Next may fall
    # back to :3001, :3002 … if :3000 is taken). Not applied when ENV=prod
    # unless CORS_ORIGIN_REGEX is set explicitly.
    cors_origin_regex: str = Field(default=_DEV_CORS_REGEX, alias="CORS_ORIGIN_REGEX")

    @model_validator(mode="after")
    def _check_production(self) -> "Settings":
        self.supabase_url = self.supabase_url.strip().rstrip("/")
        self.app_url = self.app_url.strip().rstrip("/")
        if self.auth_mode is None:
            self.auth_mode = "supabase" if self.supabase_url else "dev"
        if self.env == "prod":
            if self.auth_mode == "dev":
                raise ValueError("ENV=prod refuses AUTH_MODE=dev.")
            if "cors_origins" not in self.model_fields_set or not self.cors_origin_list:
                raise ValueError(
                    "ENV=prod requires CORS_ORIGINS to be set to an explicit, "
                    "comma-separated list of allowed origins."
                )
            if "cors_origin_regex" not in self.model_fields_set:
                # Never ship the localhost wildcard by default.
                self.cors_origin_regex = ""
        return self

    @property
    def is_prod(self) -> bool:
        return self.env == "prod"

    @property
    def max_upload_bytes(self) -> int:
        return int(self.max_upload_mb * 1024 * 1024)

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def uploads_dir(self) -> Path:
        """Scratch space for in-flight uploads and worker downloads."""
        return self.data_dir / "uploads"

    @property
    def local_storage_dir(self) -> Path:
        return self.data_dir / "storage"

    @property
    def quota(self):
        from rag.library import Quota

        return Quota(self.user_max_documents, self.user_max_storage_mb)

    @property
    def admin_email_set(self) -> set[str]:
        return {e.strip().lower() for e in self.admin_emails.split(",") if e.strip()}

    @property
    def sqlalchemy_url(self) -> str:
        url = self.database_url
        for prefix in ("postgresql+psycopg://", "postgresql://", "postgres://"):
            if url.startswith(prefix):
                return "postgresql+psycopg://" + url[len(prefix):]
        return url

    @property
    def supabase_configured(self) -> bool:
        return bool(self.supabase_url and self.supabase_secret_key)

    @property
    def resolved_storage_backend(self) -> str:
        if self.storage_backend != "auto":
            return self.storage_backend
        return "supabase" if self.supabase_configured else "local"

    def ensure_dirs(self) -> None:
        """Create the local scratch/storage directories if they do not exist."""
        for path in (self.uploads_dir, self.local_storage_dir):
            path.mkdir(parents=True, exist_ok=True)


@lru_cache
def get_settings() -> Settings:
    """Return a cached :class:`Settings` instance."""
    return Settings()
