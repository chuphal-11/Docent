"""Ingestion worker: claims jobs from ``docent.ingestion_jobs`` and processes them.

The queue is a Postgres table, not Redis: Upstash's free tier allows ~500k
commands a month and a polling consumer would spend that on its own. Claiming
uses ``FOR UPDATE SKIP LOCKED``, so any number of workers can poll the same
table without ever taking the same job.

* A job is attempted up to ``max_attempts`` times. Unparseable files fail at
  once (:class:`~rag.ingest.PermanentIngestError`); other errors (storage or
  database hiccups) are retried with a backoff.
* A job whose lock is older than ``INGEST_STALE_SECONDS`` belonged to a worker
  that died mid-job; it is claimed again (or failed when out of attempts).

Run modes: ``docent worker`` (own process), ``INGEST_INLINE=true`` (a thread in
the API process, see :class:`InlineWorker`) and ``docent serve-all`` (API plus a
supervised worker subprocess, for single-container hosts).
"""

import logging
import os
import socket
import threading
import time
import uuid
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.orm import Session, sessionmaker

from rag.ingest import Ingestor, PermanentIngestError

logger = logging.getLogger(__name__)

_CLAIM_SQL = text(
    """
    UPDATE docent.ingestion_jobs j
    SET status = 'running', attempts = j.attempts + 1, locked_at = now(),
        locked_by = :worker, updated_at = now()
    WHERE j.id = (
      SELECT id FROM docent.ingestion_jobs
      WHERE attempts < max_attempts
        AND ((status = 'queued' AND run_after <= now())
             OR (status = 'running' AND locked_at < now() - make_interval(secs => :stale)))
      ORDER BY id
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING j.id, j.version_id, j.attempts, j.max_attempts
    """
)

# Running jobs abandoned with no attempts left: fail them (and their version).
_EXHAUSTED_SQL = text(
    """
    UPDATE docent.ingestion_jobs
    SET status = 'failed', updated_at = now(),
        last_error = coalesce(last_error, 'worker stopped responding')
    WHERE status = 'running' AND attempts >= max_attempts
      AND locked_at < now() - make_interval(secs => :stale)
    RETURNING version_id
    """
)


@dataclass(frozen=True)
class ClaimedJob:
    id: int
    version_id: uuid.UUID
    attempts: int
    max_attempts: int


def default_worker_id() -> str:
    return f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:6]}"


class Worker:
    def __init__(
        self,
        ingestor: Ingestor,
        sessions: sessionmaker[Session],
        *,
        worker_id: str | None = None,
        stale_seconds: int = 900,
        poll_seconds: float = 2.0,
        backoff_seconds: float = 15.0,
    ):
        self.ingestor = ingestor
        self.sessions = sessions
        self.worker_id = worker_id or default_worker_id()
        self.stale_seconds = stale_seconds
        self.poll_seconds = poll_seconds
        self.backoff_seconds = backoff_seconds
        self.wakeup = threading.Event()
        self._last_sweep = 0.0

    # ------------------------------------------------------------------ queue
    def claim(self) -> ClaimedJob | None:
        with self.sessions() as session, session.begin():
            row = session.execute(
                _CLAIM_SQL, {"worker": self.worker_id, "stale": self.stale_seconds}
            ).one_or_none()
        if row is None:
            return None
        return ClaimedJob(row.id, row.version_id, row.attempts, row.max_attempts)

    def _finish(self, job: ClaimedJob, status: str, error: str | None = None, retry: bool = False) -> None:
        with self.sessions() as session, session.begin():
            if retry:
                session.execute(
                    text(
                        "UPDATE docent.ingestion_jobs SET status = 'queued', locked_at = NULL, "
                        "locked_by = NULL, last_error = :err, updated_at = now(), "
                        "run_after = now() + make_interval(secs => :delay) "
                        "WHERE id = :id AND locked_by = :w"
                    ),
                    {"id": job.id, "err": error, "delay": self.backoff_seconds * job.attempts,
                     "w": self.worker_id},
                )
            else:
                session.execute(
                    text(
                        "UPDATE docent.ingestion_jobs SET status = :st, last_error = :err, "
                        "updated_at = now() WHERE id = :id"
                    ),
                    {"id": job.id, "st": status, "err": error},
                )

    def sweep(self) -> int:
        """Fail abandoned jobs that have no attempts left. Returns how many."""
        with self.sessions() as session, session.begin():
            versions = list(session.execute(_EXHAUSTED_SQL, {"stale": self.stale_seconds}).scalars())
        for vid in versions:
            self.ingestor.mark_failed(vid, "Processing did not finish; please upload the file again.")
        return len(versions)

    # ---------------------------------------------------------------- process
    def run_once(self) -> bool:
        """Claim and process at most one job. True if a job was handled."""
        now = time.monotonic()
        if now - self._last_sweep > 60:
            self._last_sweep = now
            try:
                self.sweep()
            except Exception:  # noqa: BLE001
                logger.exception("Job sweep failed")
        job = self.claim()
        if job is None:
            return False
        logger.info("Job %s: processing version %s (attempt %d/%d)",
                    job.id, job.version_id, job.attempts, job.max_attempts)
        try:
            result = self.ingestor.process_version(job.version_id)
        except PermanentIngestError as exc:
            self.ingestor.mark_failed(job.version_id, str(exc))
            self._finish(job, "failed", str(exc))
        except Exception as exc:  # noqa: BLE001
            logger.exception("Job %s failed (attempt %d/%d)", job.id, job.attempts, job.max_attempts)
            reason = f"{type(exc).__name__}"
            if job.attempts >= job.max_attempts:
                self.ingestor.mark_failed(
                    job.version_id, f"Processing failed after {job.attempts} attempts (job {job.id})."
                )
                self._finish(job, "failed", reason)
            else:
                self.ingestor.mark_queued(job.version_id)
                self._finish(job, "queued", reason, retry=True)
        else:
            self._finish(job, "done")
            logger.info("Job %s: %s", job.id, result.status)
        return True

    def drain(self, limit: int = 1000) -> int:
        """Process jobs until none are ready (tests, CLI). Returns how many ran."""
        n = 0
        while n < limit and self.run_once():
            n += 1
        return n

    def run_forever(self, stop: threading.Event) -> None:
        logger.info("Worker %s polling every %.1fs", self.worker_id, self.poll_seconds)
        while not stop.is_set():
            try:
                busy = self.run_once()
            except Exception:  # noqa: BLE001 - e.g. the database is briefly unreachable
                logger.exception("Worker loop error; backing off")
                busy = False
                stop.wait(min(30.0, self.poll_seconds * 5))
            if not busy:
                self.wakeup.wait(self.poll_seconds)
                self.wakeup.clear()


class InlineWorker:
    """Runs a :class:`Worker` in a daemon thread of the API process."""

    def __init__(self, worker: Worker):
        self.worker = worker
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="docent-ingest", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                self.worker.run_forever(self._stop)
            except BaseException:  # noqa: BLE001 - never let the thread die silently
                logger.exception("Inline worker crashed; restarting in 5s")
                self._stop.wait(5)

    def notify(self) -> None:
        self.worker.wakeup.set()

    def stop(self, timeout: float = 10.0) -> None:
        self._stop.set()
        self.worker.wakeup.set()
        if self._thread is not None:
            self._thread.join(timeout)
