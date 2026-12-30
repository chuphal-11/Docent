"""Evaluation harness (v3) — RAGAS metrics over the RAG pipeline.

Importing this package switches two settings to their *evaluation* values
before anything reads :func:`rag.config.get_settings` (environment variables
still win when set explicitly):

* ``EVAL_QUERY_REWRITES=true`` — the benchmark-specific query rewrites in
  :mod:`rag.query` that earlier eval numbers were measured with.
* ``RATE_LIMIT_MAX_WAIT=900`` — a batch job would rather wait for token budget
  than fail fast with a 429 the way an interactive request should.
"""

import os

os.environ.setdefault("EVAL_QUERY_REWRITES", "true")
os.environ.setdefault("RATE_LIMIT_MAX_WAIT", "900")
