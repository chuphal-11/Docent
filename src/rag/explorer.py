"""Library explorer: a document/version/section tree and a 3-D embedding map.

The map projects each current-version *parent* chunk to three principal
components. A parent has no embedding of its own (only its children are
embedded), so it is represented by the mean of its children's vectors,
computed in SQL with pgvector's ``avg(vector)``. The projection is cached per
(library, corpus state): any upload, promotion, archive or delete changes the
state hash and so invalidates it.
"""

import hashlib
import threading
import uuid
from collections import OrderedDict, defaultdict
from typing import Any

import numpy as np
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from rag.db.models import Document, DocumentVersion
from rag.library import Actor, get_library, require_library

_SNIPPET = 160
_CACHE_SIZE = 64
_cache: "OrderedDict[tuple, dict]" = OrderedDict()
_cache_lock = threading.Lock()


def _split_path(path: str | None) -> list[str]:
    return [p for p in (path or "").split(" > ") if p]


# ----------------------------------------------------------------------- tree
def tree(session: Session, actor: Actor, library_id: uuid.UUID) -> dict[str, Any]:
    lib_info = get_library(session, actor, library_id)
    docs = list(
        session.execute(
            select(Document).where(Document.library_id == library_id).order_by(Document.title, Document.id)
        ).scalars()
    )
    versions: dict[uuid.UUID, list[DocumentVersion]] = defaultdict(list)
    for v in session.execute(
        select(DocumentVersion)
        .where(DocumentVersion.document_id.in_([d.id for d in docs] or [uuid.uuid4()]))
        .order_by(DocumentVersion.version_no.desc())
    ).scalars():
        versions[v.document_id].append(v)

    # Section counts from the current version's parent chunks.
    sections: dict[uuid.UUID, dict[tuple, list[int]]] = defaultdict(dict)
    rows = session.execute(
        text(
            """
            SELECT p.document_id, p.metadata->>'heading_path' AS path,
                   count(*) AS parents, coalesce(sum(cc.n), 0) AS children, min(p.chunk_index) AS first
            FROM docent.parent_chunks p
            JOIN docent.documents d ON d.id = p.document_id AND d.current_version_id = p.version_id
            LEFT JOIN LATERAL (SELECT count(*) AS n FROM docent.child_chunks c WHERE c.parent_id = p.id) cc ON true
            WHERE d.library_id = :lib
            GROUP BY p.document_id, path
            ORDER BY p.document_id, first
            """
        ),
        {"lib": library_id},
    )
    for r in rows:
        sections[r.document_id][tuple(_split_path(r.path))] = [int(r.parents), int(r.children)]

    out_docs = []
    for d in docs:
        vs = versions.get(d.id, [])
        current = next((v for v in vs if v.id == d.current_version_id), None)
        out_docs.append({
            "document_id": str(d.id),
            "title": d.title,
            "file_type": d.file_type,
            "archived": d.archived,
            "current_version_no": current.version_no if current else None,
            "versions": [
                {"version_id": str(v.id), "version_no": v.version_no, "status": v.status,
                 "is_current": v.id == d.current_version_id, "n_parents": v.n_parents,
                 "n_children": v.n_children, "created_at": v.created_at.isoformat() if v.created_at else None}
                for v in vs
            ],
            "sections": [{"path": list(p), "parents": c[0], "children": c[1]}
                         for p, c in sections.get(d.id, {}).items()],
        })
    return {"library": lib_info, "documents": out_docs}


# ------------------------------------------------------------------------ map
def _corpus_state(session: Session, library_id: uuid.UUID) -> str:
    raw = session.execute(
        text(
            "SELECT string_agg(id::text || ':' || coalesce(current_version_id::text, '-') || ':' || archived::text || ':' || md5(title),"
            " ',' ORDER BY id) FROM docent.documents WHERE library_id = :lib"
        ),
        {"lib": library_id},
    ).scalar()
    return hashlib.sha1((raw or "").encode()).hexdigest()


def _parse_vec(v) -> list[float]:
    if isinstance(v, str):
        return [float(x) for x in v.strip("[]").split(",") if x]
    return [float(x) for x in v]


def pca3(matrix: np.ndarray) -> np.ndarray:
    """Project rows onto the first three principal components, each scaled to [-1, 1]."""
    n = matrix.shape[0]
    out = np.zeros((n, 3))
    if n == 0:
        return out
    centred = matrix - matrix.mean(axis=0, keepdims=True)
    if n > 1:
        # SVD of the centred data; rows of vt are the principal axes.
        _, _, vt = np.linalg.svd(centred, full_matrices=False)
        comps = centred @ vt[:3].T
        # Deterministic orientation: the largest-magnitude loading is positive.
        for j in range(comps.shape[1]):
            if vt[j][np.argmax(np.abs(vt[j]))] < 0:
                comps[:, j] = -comps[:, j]
        out[:, : comps.shape[1]] = comps
    scale = np.abs(out).max(axis=0)
    scale[scale == 0] = 1.0
    return out / scale


def _sample(rows: list, max_points: int) -> list:
    """Evenly sample per document so every document stays visible."""
    if len(rows) <= max_points:
        return rows
    by_doc: dict = defaultdict(list)
    for r in rows:
        by_doc[r.document_id].append(r)
    per_doc = max(1, max_points // len(by_doc))
    out = []
    for items in by_doc.values():
        if len(items) <= per_doc:
            out.extend(items)
        else:
            step = len(items) / per_doc
            out.extend(items[int(i * step)] for i in range(per_doc))
    return out[:max_points]


def embedding_map(session: Session, actor: Actor, library_id: uuid.UUID, max_points: int) -> dict[str, Any]:
    require_library(session, actor, library_id)
    key = (library_id, _corpus_state(session, library_id), max_points)
    with _cache_lock:
        if key in _cache:
            _cache.move_to_end(key)
            return _cache[key]

    rows = list(
        session.execute(
            text(
                """
                SELECT p.id, p.document_id, d.title, v.version_no, p.chunk_index,
                       p.metadata->>'heading_path' AS section, left(p.content, :snip) AS snippet,
                       avg(c.embedding)::text AS emb
                FROM docent.parent_chunks p
                JOIN docent.documents d ON d.id = p.document_id
                JOIN docent.document_versions v ON v.id = p.version_id
                JOIN docent.child_chunks c ON c.parent_id = p.id
                WHERE d.library_id = :lib AND p.active
                GROUP BY p.id, p.document_id, d.title, v.version_no, p.chunk_index, section, snippet
                ORDER BY d.title, p.document_id, p.chunk_index
                """
            ),
            {"lib": library_id, "snip": _SNIPPET},
        )
    )
    rows = _sample(rows, max_points)
    coords = pca3(np.array([_parse_vec(r.emb) for r in rows])) if rows else np.zeros((0, 3))
    docs: dict[str, str] = {}
    points = []
    for r, (x, y, z) in zip(rows, coords):
        docs.setdefault(str(r.document_id), r.title)
        snippet = " ".join((r.snippet or "").split())
        points.append({
            "id": str(r.id), "document_id": str(r.document_id), "title": r.title, "version_no": r.version_no,
            "section": r.section or None, "snippet": snippet[:_SNIPPET],
            "x": round(float(x), 4), "y": round(float(y), 4), "z": round(float(z), 4),
        })
    result = {"method": "pca", "points": points,
              "documents": [{"document_id": k, "title": v} for k, v in docs.items()]}
    with _cache_lock:
        _cache[key] = result
        while len(_cache) > _CACHE_SIZE:
            _cache.popitem(last=False)
    return result
