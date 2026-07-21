"""Parent/child text splitters for the ParentDocumentRetriever.

Small child chunks are embedded for precise matching; the larger parent chunk
they belong to is returned to the LLM for fuller context.
"""

from langchain_text_splitters import RecursiveCharacterTextSplitter

from rag.config import Settings


def build_splitters(
    settings: Settings,
) -> tuple[RecursiveCharacterTextSplitter, RecursiveCharacterTextSplitter]:
    """Return ``(parent_splitter, child_splitter)`` from config sizes."""
    parent_splitter = RecursiveCharacterTextSplitter(chunk_size=settings.parent_chunk_size)
    child_splitter = RecursiveCharacterTextSplitter(chunk_size=settings.child_chunk_size)
    return parent_splitter, child_splitter
