"""Normalize a parsed document (docling or light-parser Markdown) into a LangChain ``Document``.

Normalization = export to markdown, collapse excess blank lines/whitespace,
and attach retrieval metadata (source, file type, doc id, timestamp).
"""

import hashlib
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from langchain_core.documents import Document

# Collapse 3+ consecutive newlines down to a paragraph break.
_MULTI_NEWLINE = re.compile(r"\n{3,}")
# Trailing spaces at end of a line.
_TRAILING_WS = re.compile(r"[ \t]+\n")


def _clean(text: str) -> str:
    # Some PDFs extract with NUL bytes, which Postgres text columns reject.
    text = text.replace("\x00", "")
    text = _TRAILING_WS.sub("\n", text)
    text = _MULTI_NEWLINE.sub("\n\n", text)
    return text.strip()


def to_document(parsed: dict[str, Any]) -> Document:
    """Turn a :meth:`DocumentParser.parse` result into a normalized ``Document``."""
    docling_doc = parsed["document"]
    source_path = Path(parsed["source_path"])

    content = _clean(docling_doc.export_to_markdown())
    content_hash = hashlib.sha256(content.encode("utf-8")).hexdigest()

    # NOTE: the field is ``document_id`` (not ``doc_id``). ParentDocumentRetriever
    # uses the ``doc_id`` metadata key internally to point children at their
    # parent chunk, so a ``doc_id`` here would be overwritten in child chunks.
    # ``source_name`` lets an upload keep its user-facing filename while the
    # bytes live on disk under an opaque storage key.
    metadata = {
        "source": parsed.get("source_name") or source_path.name,
        "source_path": str(source_path),
        "file_type": parsed["type"],
        "document_id": str(uuid.uuid4()),
        "content_hash": content_hash,
        "ingested_at": datetime.now(timezone.utc).isoformat(),
    }
    return Document(page_content=content, metadata=metadata)
