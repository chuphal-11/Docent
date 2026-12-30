# Docent architecture

Six diagrams, from the big picture down to the details. Each one covers a
single idea and names the source files behind it, so you can go from a box on
the page to the code.

The colours mean the same thing everywhere: **orange** is the upload and
ingestion path, **blue** is the question path, **green** is authentication and
Supabase, **purple** is the API container on Render, and **red** marks limits
and failures.

1. [System overview](#1-system-overview)
2. [How an uploaded file becomes searchable](#2-how-an-uploaded-file-becomes-searchable)
3. [How a question is answered](#3-how-a-question-is-answered)
4. [Hybrid retrieval, step by step](#4-hybrid-retrieval-step-by-step)
5. [Data model](#5-data-model)
6. [Deployment, trust boundaries and failures](#6-deployment-trust-boundaries-and-failures)

## 1. System overview

![Docent system overview](architecture-overview.svg)

The browser talks only to the Next.js app on Vercel. Every `/api/*` call is
proxied to the FastAPI container on Render, which holds the API, the
ingestion worker and the shared embedding model. Durable state lives in
Supabase (Auth, Storage, Postgres with pgvector), rate-limit counters in
Upstash Redis, and answers come from Groq. Orange numbers 1–6 follow an
upload; blue letters A–F follow a question.

## 2. How an uploaded file becomes searchable

![Ingestion pipeline](architecture-ingestion.svg)

An upload is stored and queued in one transaction, then a worker claims it
from a Postgres table with `FOR UPDATE SKIP LOCKED`. The file is converted to
Markdown, cleaned, and split into large parent chunks that each contain small
child chunks. Only the children are embedded; at question time the best child
points to its parent, which is what the model reads. The new version goes live
only once everything is indexed, so a failed upload never takes the previous
version offline.

## 3. How a question is answered

![Question sequence](architecture-question.svg)

Authentication, ownership checks and the per-user rate limit all run before
the response starts, so they fail as plain HTTP errors (401, 404, 429). After
that the answer streams back as NDJSON events: `meta`, then `token` events,
then `sources`, `metrics` and `done`, or an `error` event if the model or the
token budget fails mid-stream. The assistant message is saved whatever
happens.

## 4. Hybrid retrieval, step by step

![Hybrid retrieval](architecture-retrieval.svg)

Keyword search (BM25 over Postgres full-text vectors) finds exact words;
meaning search (pgvector over child-chunk embeddings) finds paraphrases.
Reciprocal rank fusion merges the two rankings by position rather than raw
score, so a passage that both searches rank well rises to the top. The worked
example uses the real constants from `src/rag/config.py`.

## 5. Data model

![Data model](architecture-data-model.svg)

All tables live in the private Postgres schema `docent`, which Supabase's Data
API does not expose. Libraries own documents, documents own versions, and each
version owns its parent and child chunks. The ingestion queue and the chat
history are ordinary tables in the same database.

## 6. Deployment, trust boundaries and failures

![Deployment and security](architecture-deployment.svg)

Which part runs on which platform, which secrets each one holds (names only),
and where the trust boundaries are. Only the publishable Supabase key ever
reaches the browser. The red callouts show what happens when the free Render
instance is asleep, when a worker dies mid-job, when a rate limit is hit and
when a file cannot be parsed, and how the system recovers in each case.
