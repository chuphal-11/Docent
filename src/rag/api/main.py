"""FastAPI application exposing the RAG pipeline.

Endpoints
---------
* ``GET    /health``               — liveness probe.
* ``POST   /ingest``               — upload one or more documents to index them.
* ``POST   /ingest-path``          — index a server-side file or directory.
* ``GET    /documents``            — list indexed documents.
* ``DELETE /documents/{doc_id}``   — remove an indexed document.
* ``POST   /ask``                  — ask a question (answer + citations).
* ``POST   /ask/stream``           — ask a question, stream the answer text.
"""

import logging
import shutil
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import HTMLResponse, StreamingResponse
from pydantic import BaseModel, Field

from rag.config import get_settings
from rag.logging_conf import setup_logging
from rag.parsers import SUPPORTED_SUFFIXES
from rag.pipeline import get_pipeline

setup_logging()
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Build the pipeline (loads the embedding model) once at startup so the
    # first request isn't penalised.
    get_pipeline()
    logger.info("RAG pipeline ready.")
    yield


app = FastAPI(title="RAG Service", version="0.2.0", lifespan=lifespan)

_STATIC_DIR = Path(__file__).parent / "static"


@app.get("/", response_class=HTMLResponse, include_in_schema=False)
def index() -> str:
    """Serve the single-page web UI."""
    return (_STATIC_DIR / "index.html").read_text(encoding="utf-8")


class AskRequest(BaseModel):
    question: str = Field(..., min_length=1)
    k: int | None = Field(default=None, ge=1, le=20)


class IngestPathRequest(BaseModel):
    path: str = Field(..., min_length=1)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/ingest")
async def ingest(files: list[UploadFile] = File(...)) -> dict:
    settings = get_settings()
    settings.ensure_dirs()
    pipeline = get_pipeline()

    results = []
    for file in files:
        suffix = Path(file.filename or "").suffix.lower().lstrip(".")
        if suffix not in SUPPORTED_SUFFIXES:
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported file type '{suffix}' for '{file.filename}'. "
                f"Supported: {sorted(SUPPORTED_SUFFIXES)}",
            )
        dest = settings.uploads_dir / file.filename
        with dest.open("wb") as out:
            shutil.copyfileobj(file.file, out)
        try:
            results.append(pipeline.ingest_file(dest))
        except Exception as exc:  # noqa: BLE001
            logger.exception("Ingestion failed for %s", file.filename)
            raise HTTPException(status_code=500, detail=f"Ingestion failed: {exc}") from exc

    return {"results": results}


@app.post("/ingest-path")
def ingest_path(req: IngestPathRequest) -> dict:
    path = Path(req.path)
    if not path.exists():
        raise HTTPException(status_code=404, detail=f"Path not found: {req.path}")
    try:
        return get_pipeline().ingest_path(path)
    except Exception as exc:  # noqa: BLE001
        logger.exception("Path ingestion failed for %s", req.path)
        raise HTTPException(status_code=500, detail=f"Ingestion failed: {exc}") from exc


@app.get("/documents")
def list_documents() -> dict:
    return {"documents": get_pipeline().list_documents()}


@app.delete("/documents/{document_id}")
def delete_document(document_id: str) -> dict:
    try:
        return get_pipeline().delete_document(document_id)
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Unknown document_id: {document_id}")


@app.post("/ask")
def ask(req: AskRequest) -> dict:
    try:
        return get_pipeline().answer(req.question, k=req.k)
    except Exception as exc:  # noqa: BLE001
        logger.exception("Answering failed")
        raise HTTPException(status_code=500, detail=f"Answering failed: {exc}") from exc


@app.post("/ask/stream")
def ask_stream(req: AskRequest) -> StreamingResponse:
    def token_stream():
        try:
            yield from get_pipeline().stream_answer(req.question, k=req.k)
        except Exception as exc:  # noqa: BLE001
            logger.exception("Streaming answer failed")
            yield f"\n[error: {exc}]"

    return StreamingResponse(token_stream(), media_type="text/plain")
