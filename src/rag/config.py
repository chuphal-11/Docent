"""Application configuration.

All settings are read from environment variables / a local ``.env`` file.
Access the singleton via :func:`get_settings`.
"""

from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# Repository root (three levels up from this file: src/rag/config.py -> repo).
_REPO_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    """Runtime configuration for the RAG service."""

    model_config = SettingsConfigDict(
        env_file=_REPO_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # --- Secrets / external services ---
    groq_api_key: str = Field(default="", alias="GROQ_API_KEY")
    groq_model: str = Field(default="llama-3.3-70b-versatile", alias="GROQ_MODEL")
    # A smaller/faster model for the RAGAS judge — the eval makes many calls, so a
    # high-throughput model avoids Groq rate-limit backoffs (and cuts eval time).
    eval_judge_model: str = Field(default="llama-3.1-8b-instant", alias="EVAL_JUDGE_MODEL")

    # --- Embeddings (local, HuggingFace) ---
    embedding_model: str = Field(default="BAAI/bge-small-en-v1.5", alias="EMBEDDING_MODEL")

    # --- Chunking ---
    parent_chunk_size: int = Field(default=1000, alias="PARENT_CHUNK_SIZE")
    child_chunk_size: int = Field(default=400, alias="CHILD_CHUNK_SIZE")

    # --- Retrieval ---
    retrieval_k: int = Field(default=4, alias="RETRIEVAL_K")
    # v4 Track B: retrieval quality.
    retrieval_mode: str = Field(default="hybrid", alias="RETRIEVAL_MODE")  # "dense" | "hybrid"
    rerank: bool = Field(default=True, alias="RERANK")
    # How many candidates each retriever fetches before fusion/reranking.
    fetch_k: int = Field(default=20, alias="FETCH_K")
    # Ensemble weight for the dense retriever (BM25 gets 1 - dense_weight).
    dense_weight: float = Field(default=0.6, alias="DENSE_WEIGHT")

    # --- Storage paths (under ./data, gitignored) ---
    data_dir: Path = Field(default=_REPO_ROOT / "data", alias="DATA_DIR")
    collection_name: str = Field(default="rag", alias="COLLECTION_NAME")

    @property
    def chroma_dir(self) -> Path:
        return self.data_dir / "chroma_db"

    @property
    def docstore_dir(self) -> Path:
        return self.data_dir / "docstore"

    @property
    def uploads_dir(self) -> Path:
        return self.data_dir / "uploads"

    @property
    def manifest_path(self) -> Path:
        return self.data_dir / "manifest.json"

    def ensure_dirs(self) -> None:
        """Create all storage directories if they do not yet exist."""
        for path in (self.chroma_dir, self.docstore_dir, self.uploads_dir):
            path.mkdir(parents=True, exist_ok=True)


@lru_cache
def get_settings() -> Settings:
    """Return a cached :class:`Settings` instance."""
    return Settings()
