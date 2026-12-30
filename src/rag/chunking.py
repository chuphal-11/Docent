"""Parent/child text splitters for the ParentDocumentRetriever.

Small child chunks are embedded for precise matching; the larger parent chunk
they belong to is returned to the LLM for fuller context. The child size is the
lever that matters most: it must stay well below the parent size, or the two
collapse to the same granularity and the vector for a list-style document
averages away the single entry a query is actually asking about.

Shrinking children exposes a second problem, though. Splitting on character
counts strands a chunk from the heading that gives it meaning: on this corpus
53% of child chunks contained no markdown heading at all, and 36% of the entire
index was address text with no city token anywhere in it. A chunk reading
``Address: Whitefield Main Road, 560048`` is unreachable by a query for "ATM in
Bangalore" because nothing links it to the ``## Bangalore`` heading above.

So each child is prefixed with its breadcrumb — ``document title › heading
path`` — *before* being embedded. Only the child's embedding text changes; the
parent handed to the LLM stays exactly as written.
"""

import re
from pathlib import Path

from langchain_core.documents import Document
from langchain_text_splitters import RecursiveCharacterTextSplitter, TextSplitter

from rag.config import Settings

# ATX markdown headings only. Setext (===/---) underlines are rare in docling's
# markdown export and ambiguous against table/rule syntax.
_HEADING = re.compile(r"^(#{1,6})[ \t]+(\S.*?)[ \t]*$", re.M)
_BREADCRUMB = " > "


def find_headings(text: str) -> list[tuple[int, int, str]]:
    """Return ``(offset, level, title)`` for every heading, in document order."""
    return [(m.start(), len(m.group(1)), m.group(2).strip()) for m in _HEADING.finditer(text)]


def heading_path_at(
    headings: list[tuple[int, int, str]],
    offset: int,
    base: list[tuple[int, str]] | None = None,
) -> list[tuple[int, str]]:
    """The ``(level, title)`` stack governing ``offset``.

    ``base`` seeds the stack with the context inherited from an enclosing chunk,
    so a child that begins mid-section still knows which section it is in. A
    heading pops every entry at its own level or deeper, which is what makes a
    later ``## Chennai`` replace an inherited ``## Bangalore`` rather than
    nesting beneath it.
    """
    stack = list(base or [])
    for pos, level, title in headings:
        if pos > offset:
            break
        while stack and stack[-1][0] >= level:
            stack.pop()
        stack.append((level, title))
    return stack


def _locate(text: str, chunk: str, cursor: int) -> int:
    """Offset of ``chunk`` in ``text`` at or after ``cursor``.

    The splitter strips whitespace, so a chunk is not always a verbatim
    substring; match on a short probe and fall back to the cursor.
    """
    probe = chunk[:40]
    if not probe:
        return cursor
    idx = text.find(probe, cursor)
    if idx < 0:
        idx = text.find(probe)
    return idx if idx >= 0 else cursor


_CRUMB_TOKEN = re.compile(r"[a-z0-9]+")


def _tokens(text: str) -> set[str]:
    return set(_CRUMB_TOKEN.findall(text.lower()))


def informative_crumbs(crumbs: list[str], body: str) -> list[str]:
    """Keep only the breadcrumbs that add tokens the chunk does not already have.

    A naive breadcrumb is mostly redundant and actively harmful: measured on
    this corpus it was 39% of the embedded text, and a typical one read
    ``(UPI) – ZX Bank Asia > Unified Payments Interface (UPI) – ZX Bank Asia``.
    Worse, list documents repeat the city in every address line, so prefixing
    ``Ahmedabad – Gujarat`` to a chunk that already says "Ahmedabad" three times
    buys nothing and dilutes the rest of the vector.

    Crumbs are considered deepest-first so the specific section survives and the
    redundant document title is the one dropped.
    """
    seen = _tokens(body)
    kept: list[str] = []
    for crumb in reversed(crumbs):
        tokens = _tokens(crumb)
        if not tokens or tokens <= seen:
            continue
        seen |= tokens
        kept.append(crumb)
    return list(reversed(kept))


def _encode(stack: list[tuple[int, str]]) -> tuple[str, str]:
    """Serialize a heading stack for document metadata (Chroma needs scalars)."""
    return (
        _BREADCRUMB.join(t for _, t in stack),
        ",".join(str(lvl) for lvl, _ in stack),
    )


def _decode(meta: dict) -> list[tuple[int, str]]:
    titles = [t for t in (meta.get("heading_path") or "").split(_BREADCRUMB) if t]
    levels = [int(x) for x in (meta.get("heading_levels") or "").split(",") if x]
    return list(zip(levels, titles)) if len(levels) == len(titles) else []


def split_sections(text: str) -> list[str]:
    """Cut ``text`` at heading boundaries, each piece starting with its heading.

    Any preamble before the first heading becomes its own leading section.
    """
    headings = find_headings(text)
    if not headings:
        return [text] if text.strip() else []
    bounds = [pos for pos, _, _ in headings]
    pieces: list[str] = []
    if bounds[0] > 0 and text[: bounds[0]].strip():
        pieces.append(text[: bounds[0]])
    for i, start in enumerate(bounds):
        end = bounds[i + 1] if i + 1 < len(bounds) else len(text)
        piece = text[start:end]
        if piece.strip():
            pieces.append(piece)
    return pieces


class SectionAwareSplitter(TextSplitter):
    """Packs whole markdown sections into chunks instead of cutting on length.

    A fixed-character parent splitter has no idea what a heading is, so it will
    happily end a chunk *on* one. Measured on this corpus that is not a corner
    case: the parent chunk for a railway-station directory ran 1390 characters
    and finished on ``## 6. **Kolkata, West Bengal**`` at character 1368 — the
    heading survived, the station list under it went to the next chunk, and a
    question about ATMs in Kolkata retrieved that document at rank 1 and still
    could not be answered from it. Retrieval was never the problem.

    So sections are the unit. Whole sections are accumulated until the next one
    would overflow ``chunk_size``, which keeps every heading attached to the
    body it introduces. A section too large to fit alone is split by the base
    splitter, and each continuation piece is re-prefixed with the section's
    heading so the fragments stay attributable — losing the heading is the very
    failure this class exists to prevent, and it would otherwise reappear inside
    long sections.
    """

    def __init__(self, base: RecursiveCharacterTextSplitter):
        super().__init__()
        self._base = base
        self._size = base._chunk_size

    def split_text(self, text: str) -> list[str]:
        chunks: list[str] = []
        buf = ""
        for section in split_sections(text):
            if len(section) > self._size:
                if buf.strip():
                    chunks.append(buf.strip())
                    buf = ""
                chunks.extend(self._split_oversized(section))
                continue
            candidate = f"{buf}{section}" if buf else section
            if len(candidate) > self._size and buf.strip():
                chunks.append(buf.strip())
                buf = section
            else:
                buf = candidate
        if buf.strip():
            chunks.append(buf.strip())
        return chunks

    def _split_oversized(self, section: str) -> list[str]:
        """Split one over-long section, repeating its heading on continuations."""
        lines = section.split("\n", 1)
        heading = lines[0] if _HEADING.match(lines[0]) else ""
        parts = self._base.split_text(section)
        if not heading:
            return [p.strip() for p in parts if p.strip()]
        out = []
        for i, part in enumerate(parts):
            part = part.strip()
            if not part:
                continue
            out.append(part if i == 0 or part.startswith(heading) else f"{heading}\n\n{part}")
        return out


class HeadingAwareSplitter(TextSplitter):
    """Splits like its base splitter, but records each chunk's heading path.

    The path is stored in metadata rather than the text, so parent chunks are
    handed to the LLM byte-for-byte as the author wrote them.
    """

    def __init__(self, base: RecursiveCharacterTextSplitter):
        super().__init__()
        self._base = base

    def split_text(self, text: str) -> list[str]:
        return self._base.split_text(text)

    def split_documents(self, documents: list[Document]) -> list[Document]:
        out: list[Document] = []
        for doc in documents:
            text = doc.page_content
            headings = find_headings(text)
            inherited = _decode(doc.metadata)
            cursor = 0
            for chunk in self._base.split_text(text):
                idx = _locate(text, chunk, cursor)
                cursor = idx + 1
                path, levels = _encode(heading_path_at(headings, idx, inherited))
                meta = dict(doc.metadata)
                meta["heading_path"] = path
                meta["heading_levels"] = levels
                out.append(Document(page_content=chunk, metadata=meta))
        return out


class ContextualChildSplitter(HeadingAwareSplitter):
    """A heading-aware splitter that also prefixes the breadcrumb to the text.

    These chunks are only ever embedded and stored in the vector index — the
    retriever returns their parent — so the prefix improves matching without
    ever reaching the LLM's context window.

    Only crumbs carrying tokens the chunk lacks are prepended, so a chunk that
    already names its city pays nothing for the context it did not need.
    """

    def split_documents(self, documents: list[Document]) -> list[Document]:
        out: list[Document] = []
        for child in super().split_documents(documents):
            crumbs = [Path(child.metadata.get("source", "")).stem]
            crumbs += [c for c in child.metadata.get("heading_path", "").split(_BREADCRUMB) if c]
            useful = informative_crumbs([c for c in crumbs if c], child.page_content)
            if useful:
                child.page_content = f"{_BREADCRUMB.join(useful)}\n\n{child.page_content}"
            out.append(child)
        return out


def build_splitters(settings: Settings) -> tuple[TextSplitter, TextSplitter]:
    """Return ``(parent_splitter, child_splitter)`` from config sizes.

    The parent splitter is section-aware by default so a heading is never
    separated from the body it introduces; children stay length-based, since
    they exist to be embedded precisely rather than read.
    """
    parent_base = RecursiveCharacterTextSplitter(
        chunk_size=settings.parent_chunk_size,
        chunk_overlap=settings.parent_chunk_overlap,
    )
    child_base = RecursiveCharacterTextSplitter(
        chunk_size=settings.child_chunk_size,
        chunk_overlap=settings.child_chunk_overlap,
    )
    parent: TextSplitter = (
        SectionAwareSplitter(parent_base) if settings.heading_aware_parents else parent_base
    )
    if not settings.contextual_headers:
        return parent, child_base
    return HeadingAwareSplitter(parent), ContextualChildSplitter(child_base)
