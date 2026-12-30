"""Document parsing: source file (md/html/pdf/docx/pptx) -> Markdown.

Two backends, chosen by ``PARSER_BACKEND``:

* ``light`` (default): pypdf, python-docx, python-pptx and markdownify. Small
  and fast; keeps headings, lists and tables from Office/HTML files, but PDFs
  come out as plain text in page order (no layout analysis or table structure).
* ``docling``: layout-aware conversion (reading order, tables, headings in
  PDFs). Needs the ``full`` extra and a few GB of RAM.

Either way :meth:`DocumentParser.parse` returns an envelope whose ``document``
has an ``export_to_markdown()`` method, which is all :mod:`rag.normalize` needs.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

if TYPE_CHECKING:
    from docling.document_converter import DocumentConverter

logger = logging.getLogger(__name__)

# File suffixes we can convert. ``htm`` is the same format as ``html``.
SUPPORTED_SUFFIXES = {"md", "html", "htm", "pdf", "docx", "pptx"}

# Suffixes that are reported under a canonical type name.
_CANONICAL_TYPE = {"htm": "html"}

ParserBackend = Literal["light", "docling"]


def canonical_type(suffix: str) -> str:
    """Normalise a file suffix (no dot, any case) to its reported file type."""
    suffix = suffix.lower().lstrip(".")
    return _CANONICAL_TYPE.get(suffix, suffix)


# ------------------------------------------------------------------ docling

_converter: "DocumentConverter | None" = None
_converter_lock = threading.Lock()


def get_converter() -> "DocumentConverter":
    """The process-wide docling converter, built on first use (loads its models)."""
    global _converter
    if _converter is None:
        with _converter_lock:
            if _converter is None:
                try:
                    from docling.document_converter import DocumentConverter
                except ImportError as exc:  # pragma: no cover - depends on install
                    raise RuntimeError(
                        "PARSER_BACKEND=docling needs the 'full' extra: uv sync --extra full"
                    ) from exc
                _converter = DocumentConverter()
    return _converter


# -------------------------------------------------------------------- light


@dataclass
class MarkdownDocument:
    """A parsed document that is already Markdown (the light backend's output)."""

    markdown: str

    def export_to_markdown(self) -> str:
        return self.markdown


def _cell(text: str) -> str:
    return " ".join(text.split()).replace("|", "\\|")


def _md_table(rows: list[list[str]]) -> str:
    rows = [r for r in rows if any(c.strip() for c in r)]
    if not rows:
        return ""
    width = max(len(r) for r in rows)
    rows = [[_cell(c) for c in r] + [""] * (width - len(r)) for r in rows]
    lines = ["| " + " | ".join(rows[0]) + " |", "|" + " --- |" * width]
    lines += ["| " + " | ".join(r) + " |" for r in rows[1:]]
    return "\n".join(lines)


def _pdf_to_markdown(path: Path) -> str:
    from pypdf import PdfReader

    reader = PdfReader(str(path))
    if reader.is_encrypted and not reader.decrypt(""):
        raise ValueError("The PDF is password protected.")
    pages = []
    for page in reader.pages:
        text = (page.extract_text() or "").strip()
        if text:
            pages.append(text)
    return "\n\n".join(pages)


def _docx_heading_level(style_name: str) -> int:
    name = style_name.lower()
    if name == "title":
        return 1
    if name.startswith("heading"):
        digits = "".join(ch for ch in name if ch.isdigit())
        return min(int(digits), 6) if digits else 1
    return 0


def _docx_to_markdown(path: Path) -> str:
    import docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    doc = docx.Document(str(path))
    out: list[str] = []
    # Walk the body in document order so tables stay next to their text.
    for el in doc.element.body.iterchildren():
        tag = el.tag.rsplit("}", 1)[-1]
        if tag == "p":
            para = Paragraph(el, doc)
            text = para.text.strip()
            if not text:
                continue
            style = para.style.name if para.style is not None else ""
            level = _docx_heading_level(style)
            if level:
                out.append("#" * level + " " + text)
            elif "list" in style.lower():
                out.append("- " + text)
            else:
                out.append(text)
        elif tag == "tbl":
            table = Table(el, doc)
            md = _md_table([[c.text for c in row.cells] for row in table.rows])
            if md:
                out.append(md)
    return "\n\n".join(out)


def _pptx_shapes(shapes: Iterable[Any], skip: Any = None) -> list[str]:
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    out: list[str] = []
    for shape in shapes:
        if skip is not None and shape.shape_id == skip:
            continue
        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            out += _pptx_shapes(shape.shapes)
        elif getattr(shape, "has_table", False) and shape.has_table:
            md = _md_table([[c.text for c in row.cells] for row in shape.table.rows])
            if md:
                out.append(md)
        elif getattr(shape, "has_text_frame", False) and shape.has_text_frame:
            lines = []
            for p in shape.text_frame.paragraphs:
                text = "".join(r.text for r in p.runs).strip()
                if text:
                    lines.append("  " * p.level + "- " + text)
            if lines:
                out.append("\n".join(lines))
    return out


def _pptx_to_markdown(path: Path) -> str:
    from pptx import Presentation

    prs = Presentation(str(path))
    out: list[str] = []
    for i, slide in enumerate(prs.slides, start=1):
        title_shape = slide.shapes.title
        title = title_shape.text_frame.text.strip() if title_shape is not None else ""
        out.append(f"## Slide {i}: {title}" if title else f"## Slide {i}")
        out += _pptx_shapes(slide.shapes, skip=title_shape.shape_id if title_shape is not None else None)
        if slide.has_notes_slide:
            notes = slide.notes_slide.notes_text_frame.text.strip() if slide.notes_slide.notes_text_frame else ""
            if notes:
                out.append("Notes: " + notes)
    return "\n\n".join(out)


def _html_to_markdown(path: Path) -> str:
    from bs4 import BeautifulSoup
    from markdownify import markdownify

    soup = BeautifulSoup(path.read_bytes(), "html.parser")
    for tag in soup(["script", "style", "noscript", "template", "svg", "iframe"]):
        tag.decompose()
    root = soup.body or soup
    return markdownify(str(root), heading_style="ATX", bullets="-")


def light_markdown(path: Path, suffix: str) -> str:
    suffix = canonical_type(suffix)
    if suffix == "md":
        return path.read_text(encoding="utf-8", errors="replace")
    if suffix == "html":
        return _html_to_markdown(path)
    if suffix == "pdf":
        return _pdf_to_markdown(path)
    if suffix == "docx":
        return _docx_to_markdown(path)
    if suffix == "pptx":
        return _pptx_to_markdown(path)
    raise ValueError(f"Unsupported file type: {suffix}")


# ------------------------------------------------------------------- parser


class DocumentParser:
    """Parse a single file into a document + metadata envelope."""

    def __init__(self, file_path: str | Path, backend: ParserBackend = "light",
                 converter: "DocumentConverter | None" = None):
        self.file_path = Path(file_path)
        self.backend = backend
        self.converter = converter

    def parse(self) -> dict[str, Any]:
        if not self.file_path.exists():
            logger.error("File not found: %s", self.file_path)
            raise FileNotFoundError(self.file_path)

        suffix = self.file_path.suffix.lower().lstrip(".")
        if suffix not in SUPPORTED_SUFFIXES:
            logger.error("Unsupported file type: %s", suffix)
            raise ValueError(f"Unsupported file type: {suffix}")

        try:
            if self.backend == "docling":
                result = (self.converter or get_converter()).convert(self.file_path)
                doc = getattr(result, "document", result)
            else:
                doc = MarkdownDocument(light_markdown(self.file_path, suffix))
            logger.info("Parsed document: %s (type=%s, parser=%s)", self.file_path.name, suffix, self.backend)
            return {
                "document": doc,
                "source_path": str(self.file_path),
                "type": canonical_type(suffix),
            }
        except Exception:
            logger.exception("Failed to parse %s", self.file_path)
            raise
