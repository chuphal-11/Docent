"""Document parsing via docling.

Reused from the original ``main/parsers/main.py`` prototype. Converts a
supported source file (md/html/pdf/docx/pptx) into a docling document.
"""

import logging
from pathlib import Path
from typing import Any

from docling.document_converter import DocumentConverter

logger = logging.getLogger(__name__)

# File suffixes docling can convert for us.
SUPPORTED_SUFFIXES = {"md", "html", "pdf", "docx", "pptx"}


class DocumentParser:
    """Parse a single file into a docling document + metadata envelope."""

    def __init__(self, file_path: str | Path, converter: DocumentConverter | None = None):
        self.file_path = Path(file_path)
        self.converter = converter or DocumentConverter()

    def parse(self) -> dict[str, Any]:
        if not self.file_path.exists():
            logger.error("File not found: %s", self.file_path)
            raise FileNotFoundError(self.file_path)

        suffix = self.file_path.suffix.lower().lstrip(".")
        if suffix not in SUPPORTED_SUFFIXES:
            logger.error("Unsupported file type: %s", suffix)
            raise ValueError(f"Unsupported file type: {suffix}")

        try:
            result = self.converter.convert(self.file_path)
            doc = getattr(result, "document", result)
            logger.info("Parsed document: %s (type=%s)", self.file_path.name, suffix)
            return {"document": doc, "source_path": str(self.file_path), "type": suffix}
        except Exception:
            logger.exception("Failed to parse %s", self.file_path)
            raise
