"""Turn one stored document version into searchable chunks.

download → parse (see rag.parsers) → normalise → parent/child split → embed children →
write chunks → mark ready → apply the promotion rule → audit.

The heavy work happens outside any transaction; the write is a single
transaction that also re-checks the version still exists (an admin may have
deleted it mid-flight) and replaces any chunks a previous, interrupted attempt
left behind, so a retried job is idempotent.
"""

import functools
import logging
import tempfile
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
from langchain_core.documents import Document as LCDocument
from sqlalchemy import delete, insert, text
from sqlalchemy.orm import Session, sessionmaker

from rag import chunking, normalize
from rag.config import Settings
from rag.db.models import ChildChunk, DocumentVersion, ParentChunk
from rag.library import SYSTEM, Actor, NotFound, audit, lock_document, promote_if_newer
from rag.parsers import DocumentParser, ParserBackend
from rag.storage import StorageClient

logger = logging.getLogger(__name__)

# Parent metadata that is either stored in its own column or meaningless once
# the chunk is in the database.
_DROP_META = {"source", "source_path", "file_type", "document_id", "version_id",
              "content_hash", "ingested_at", "doc_id"}

_INSERT_BATCH = 500

ParseFn = Callable[[Path, str], LCDocument]


class PermanentIngestError(Exception):
    """Retrying will not help (unparseable file). The message is user-safe."""


@dataclass
class IngestResult:
    status: str  # "ready" | "gone"
    version_id: uuid.UUID
    n_parents: int = 0
    n_children: int = 0
    promoted: bool = False


def parse_file(path: Path, source_name: str, backend: ParserBackend = "light") -> LCDocument:
    parsed = DocumentParser(path, backend=backend).parse()
    parsed["source_name"] = source_name
    return normalize.to_document(parsed)


def section_paths(full_text: str, parents: list[LCDocument]) -> list[str]:
    """The heading path (``A > B``) governing the start of each parent chunk."""
    headings = chunking.find_headings(full_text)
    out, cursor = [], 0
    for parent in parents:
        idx = chunking._locate(full_text, parent.page_content, cursor)
        cursor = idx + 1
        # Headings that open the chunk itself count as its section.
        first = parent.page_content.lstrip().split("\n", 1)[0]
        probe = idx + (len(first) if chunking._HEADING.match(first) else 0)
        stack = chunking.heading_path_at(headings, probe)
        out.append(chunking._BREADCRUMB.join(t for _, t in stack))
    return out


class Ingestor:
    def __init__(
        self,
        settings: Settings,
        sessions: sessionmaker[Session],
        storage: StorageClient,
        embeddings,
        *,
        parse_fn: ParseFn | None = None,
    ):
        self.settings = settings
        self.sessions = sessions
        self.storage = storage
        self.embeddings = embeddings
        self.parse_fn = parse_fn or functools.partial(parse_file, backend=settings.parser_backend)
        self.parent_splitter, self.child_splitter = chunking.build_splitters(settings)

    # ------------------------------------------------------------- pure steps
    def parse(self, data: bytes, filename: str, suffix: str) -> LCDocument:
        self.settings.uploads_dir.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            dir=self.settings.uploads_dir, suffix=f".{suffix}", delete=True
        ) as tmp:
            tmp.write(data)
            tmp.flush()
            try:
                doc = self.parse_fn(Path(tmp.name), filename)
            except Exception as exc:
                logger.warning("Parsing %r failed: %s", filename, type(exc).__name__, exc_info=True)
                raise PermanentIngestError("The file could not be parsed.") from exc
        if not doc.page_content.strip():
            raise PermanentIngestError("No text could be extracted from this file.")
        doc.metadata["source"] = filename
        return doc

    def chunk(self, document: LCDocument) -> list[tuple[LCDocument, list[LCDocument]]]:
        """Parent chunks, each with its child chunks (as ParentDocumentRetriever split them)."""
        out = []
        for parent in self.parent_splitter.split_documents([document]):
            children = [c for c in self.child_splitter.split_documents([parent]) if c.page_content.strip()]
            if children:
                out.append((parent, children))
        return out

    # ---------------------------------------------------------------- process
    def process_version(self, version_id: uuid.UUID) -> IngestResult:
        with self.sessions() as session, session.begin():
            v = session.get(DocumentVersion, version_id)
            if v is None:
                return IngestResult("gone", version_id)
            v.status = "processing"
            v.error = None
            key, filename, suffix = v.storage_key, v.original_filename, v.storage_key.rsplit(".", 1)[-1]

        data = self.storage.download(key)
        document = self.parse(data, filename, suffix)
        pairs = self.chunk(document)
        if not pairs:
            raise PermanentIngestError("No text could be extracted from this file.")
        texts = [c.page_content for _, cs in pairs for c in cs]
        # float32 rows, not lists of Python floats: ~8x less memory for a long
        # document (a 460-page book is ~4k children), which matters on 512 MB hosts.
        embed_array = getattr(self.embeddings, "embed_documents_array", None)
        if embed_array is not None:
            vectors = embed_array(texts)
        else:
            vectors = np.asarray(self.embeddings.embed_documents(texts), dtype=np.float32)
        del texts
        return self._write(version_id, document.page_content, pairs, vectors)

    def _write(self, version_id, full_text, pairs, vectors) -> IngestResult:
        with self.sessions() as session, session.begin():
            v = session.get(DocumentVersion, version_id)
            if v is None:
                return IngestResult("gone", version_id)
            try:
                doc = lock_document(session, v.document_id)
            except NotFound:
                return IngestResult("gone", version_id)
            session.refresh(v, with_for_update=True)

            session.execute(delete(ParentChunk).where(ParentChunk.version_id == v.id))
            parent_rows, child_rows = [], []
            it = iter(vectors)
            paths = section_paths(full_text, [p for p, _ in pairs])
            for p_idx, (parent, children) in enumerate(pairs):
                pid = uuid.uuid4()
                meta = {k: val for k, val in parent.metadata.items() if k not in _DROP_META}
                # Section path for the explorer tree and citations. Recorded as
                # metadata only; the embedded text is untouched.
                meta.setdefault("heading_path", paths[p_idx])
                parent_rows.append(
                    {"id": pid, "version_id": v.id, "document_id": doc.id, "library_id": doc.library_id,
                     "chunk_index": p_idx, "content": parent.page_content, "meta": meta, "active": False}
                )
                for c_idx, child in enumerate(children):
                    child_rows.append(
                        {"id": uuid.uuid4(), "parent_id": pid, "version_id": v.id, "document_id": doc.id,
                         "library_id": doc.library_id, "chunk_index": c_idx, "content": child.page_content,
                         "embedding": next(it), "active": False}
                    )
            session.execute(insert(ParentChunk), parent_rows)
            # Batched so the driver never holds one giant parameter set in memory.
            for i in range(0, len(child_rows), _INSERT_BATCH):
                session.execute(insert(ChildChunk), child_rows[i:i + _INSERT_BATCH])
            # BM25 document length: total token count of the stored tsvector.
            session.execute(
                text(
                    "UPDATE docent.parent_chunks SET doc_len = (SELECT coalesce(sum("
                    "coalesce(array_length(positions, 1), 1)), 0) FROM unnest(tsv)) "
                    "WHERE version_id = :v"
                ),
                {"v": v.id},
            )
            v.status = "ready"
            v.error = None
            v.processed_at = datetime.now(UTC)
            v.n_parents = len(parent_rows)
            v.n_children = len(child_rows)
            v.extracted_text = full_text
            session.flush()
            actor = Actor(v.uploaded_by, v.uploaded_by_email) if v.uploaded_by_email else SYSTEM
            audit(session, actor, "version.ready", document=doc, version_no=v.version_no,
                  details={"n_parents": v.n_parents, "n_children": v.n_children})
            promoted = promote_if_newer(session, doc, v)
            if promoted:
                audit(session, actor, "version.set_current", document=doc, version_no=v.version_no,
                      details={"auto": True})
        logger.info("Version %s ready: %d parents, %d children%s", version_id,
                    len(parent_rows), len(child_rows), " (now current)" if promoted else "")
        return IngestResult("ready", version_id, len(parent_rows), len(child_rows), promoted)

    def mark_failed(self, version_id: uuid.UUID, message: str) -> None:
        with self.sessions() as session, session.begin():
            v = session.get(DocumentVersion, version_id)
            if v is None:
                return
            v.status = "failed"
            v.error = message
            v.processed_at = datetime.now(UTC)
            try:
                doc = lock_document(session, v.document_id)
            except NotFound:
                return
            actor = Actor(v.uploaded_by, v.uploaded_by_email) if v.uploaded_by_email else SYSTEM
            audit(session, actor, "version.failed", document=doc, version_no=v.version_no,
                  details={"error": message})

    def mark_queued(self, version_id: uuid.UUID) -> None:
        with self.sessions() as session, session.begin():
            v = session.get(DocumentVersion, version_id)
            if v is not None and v.status == "processing":
                v.status = "queued"
