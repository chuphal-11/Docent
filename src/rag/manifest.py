"""A small JSON-backed registry of ingested documents.

Tracks one entry per ingested document so the service can:

* **dedup** — skip re-ingesting identical content (by content hash), and
* **manage** — list what's indexed and delete a document by id.


The manifest is intentionally simple (single JSON file guarded by a lock);
it is the source of truth for *metadata about* documents, while Chroma and the
docstore hold the actual chunks.
"""

import json
import threading
from dataclasses import asdict, dataclass
from pathlib import Path


@dataclass
class DocumentEntry:
    document_id: str
    source: str
    file_type: str
    content_hash: str
    ingested_at: str
    n_children: int


class Manifest:
    def __init__(self, path: Path):
        self._path = path
        self._lock = threading.Lock()
        self._entries: dict[str, DocumentEntry] = {}
        self._load()

    def _load(self) -> None:
        if self._path.exists():
            raw = json.loads(self._path.read_text(encoding="utf-8"))
            self._entries = {k: DocumentEntry(**v) for k, v in raw.items()}

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        data = {k: asdict(v) for k, v in self._entries.items()}
        self._path.write_text(json.dumps(data, indent=2), encoding="utf-8")

    def add(self, entry: DocumentEntry) -> None:
        with self._lock:
            self._entries[entry.document_id] = entry
            self._save()

    def remove(self, document_id: str) -> DocumentEntry | None:
        with self._lock:
            entry = self._entries.pop(document_id, None)
            if entry is not None:
                self._save()
            return entry

    def get(self, document_id: str) -> DocumentEntry | None:
        return self._entries.get(document_id)

    def find_by_hash(self, content_hash: str) -> DocumentEntry | None:
        for entry in self._entries.values():
            if entry.content_hash == content_hash:
                return entry
        return None

    def list(self) -> list[DocumentEntry]:
        return list(self._entries.values())
