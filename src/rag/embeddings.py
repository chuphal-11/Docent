"""Local HuggingFace embeddings factory.

Runs a sentence-transformers model locally (no API key, no rate limits). The
model is downloaded on first use and cached by huggingface_hub thereafter.
"""

from langchain_huggingface import HuggingFaceEmbeddings

from rag.config import Settings


def build_embeddings(settings: Settings) -> HuggingFaceEmbeddings:
    return HuggingFaceEmbeddings(model_name=settings.embedding_model)
