"""Groq LLM + RAG answer chain."""

import logging
from collections.abc import Iterator

from langchain_core.documents import Document
from langchain_core.prompts import ChatPromptTemplate
from langchain_groq import ChatGroq

from rag.config import Settings

logger = logging.getLogger(__name__)

_SYSTEM_PROMPT = ("""You are answering from retrieved documents.

        Do NOT summarize each retrieved chunk independently.

        Instead:

        1. Combine information from multiple retrieved chunks.
        2. Explain relationships between concepts.
        3. Describe workflows step-by-step when relevant.
        4. Mention why each component exists.
        5. If the question asks "how", produce a connected explanation rather than isolated facts."""
)

_PROMPT = ChatPromptTemplate.from_messages(
    [
        ("system", _SYSTEM_PROMPT),
        ("human", "Context:\n{context}\n\nQuestion: {question}"),
    ]
)


def build_llm(settings: Settings) -> ChatGroq:
    if not settings.groq_api_key:
        raise RuntimeError("GROQ_API_KEY is not set; add it to your .env file.")
    return ChatGroq(model=settings.groq_model, api_key=settings.groq_api_key)


def format_context(docs: list[Document]) -> str:
    """Join retrieved documents into a single context string with source tags."""
    blocks = []
    for i, doc in enumerate(docs, start=1):
        source = doc.metadata.get("source", "unknown")
        blocks.append(f"[Document {i} — source: {source}]\n{doc.page_content}")
    return "\n\n".join(blocks)


def generate_answer(llm: ChatGroq, question: str, docs: list[Document]) -> str:
    """Run the RAG prompt against the retrieved documents."""
    context = format_context(docs)
    messages = _PROMPT.format_messages(context=context, question=question)
    response = llm.invoke(messages)
    return response.content


def stream_answer(llm: ChatGroq, question: str, docs: list[Document]) -> Iterator[str]:
    """Yield answer text incrementally as the model generates it."""
    context = format_context(docs)
    messages = _PROMPT.format_messages(context=context, question=question)
    for chunk in llm.stream(messages):
        if chunk.content:
            yield chunk.content
