# Docent

Docent answers questions about your own documents. Upload PDF, DOCX, PPTX, HTML
or Markdown files, ask questions in plain language, and get streamed answers
with numbered citations back to the source passages.

It is a multi-user web app. Each user has their own libraries, every document
is versioned, and libraries and conversations can be shared.

## System overview

![Docent system overview: browser, Next.js on Vercel, FastAPI on Render, Supabase, Upstash and Groq, with the upload path (1–6) and the question path (A–F)](docs/architecture-overview.svg)

Follow the orange numbers for what happens to an uploaded file and the blue
letters for what happens to a question. Six detailed diagrams (ingestion,
question sequence, hybrid retrieval, data model, deployment and trust) are in
[docs/architecture.md](docs/architecture.md).

## Features

- **Libraries.** Every user gets a private library and can create more. A
  library can be shared by email with viewer or editor access.
- **Document versioning.** Upload a new version of a document, compare it with
  the previous one, roll back, or archive the document. The current version
  keeps answering while the new one is being indexed.
- **Scoped chat.** Each conversation searches only the libraries or documents
  you choose. Answers cite their sources with `[n]` markers. Conversations are
  saved on the server and can be shared through read-only links.
- **Explorer.** Browse a library as a tree, or as a map of its embeddings (PCA).
- **Admin area.** Manage users, view usage stats and the audit log. Per-user
  quotas and rate limits apply to everyone.

## How it works

The details behind each stage of the overview above:

- **Ingestion.** Files are converted to Markdown and split into parent and child
  chunks. Small child chunks (300 chars) are embedded so matches stay precise;
  the parent chunk (1500 chars) is what the LLM reads. Embeddings use
  `BAAI/bge-small-en-v1.5`, run locally through ONNX Runtime (fastembed).
- **Two build sizes.** The default build uses lightweight parsers (pypdf,
  python-docx, python-pptx) and runs in 512 MB of RAM. The `full` extra adds
  docling for layout-aware PDF parsing (tables, reading order) and PyTorch, and
  needs a few GB.
- **Job queue.** Ingestion jobs live in a Postgres table and workers claim them
  with `FOR UPDATE SKIP LOCKED`. You can run any number of workers, and a job
  whose worker crashed is picked up again. On the free plan the worker runs as
  a thread inside the API (`INGEST_INLINE=true`) and shares one embedding
  model with chat; chat queries are embedded ahead of document batches, so
  questions keep being answered while a large file is indexing.
- **Retrieval.** BM25 is computed in SQL over Postgres full-text vectors and
  combined with pgvector (HNSW) search using reciprocal rank fusion (`c=10`,
  dense weight 0.6). The top 12 parent chunks go to the model. Cross-encoder
  reranking is available but off by default.
- **Generation.** Groq, default model `openai/gpt-oss-120b`. A Redis rate
  limiter keeps the app within Groq's per-minute and per-day token budget and
  enforces per-user request limits.

## Tech stack

| Layer    | Technology                                                       |
| -------- | ---------------------------------------------------------------- |
| Frontend | Next.js 14, React 18, Tailwind CSS, shadcn/ui                    |
| API      | FastAPI, SQLAlchemy 2, Alembic                                   |
| Data     | Postgres + pgvector, Supabase Storage, Redis                     |
| Auth     | Supabase Auth (ES256 JWT verified via JWKS)                      |
| Models   | `BAAI/bge-small-en-v1.5` (local, ONNX), Groq for generation      |

## Quick start

You need [uv](https://docs.astral.sh/uv/), Python 3.13+, Node.js 20+ and Docker.

**Backend: everything in Docker (local mode, no Supabase)**

```bash
cp .env.example .env            # set GROQ_API_KEY
docker compose up --build       # Postgres, Redis, migrations, API, worker
```

**Backend: from source**

```bash
uv sync                         # add --extra full for docling + PyTorch
cp .env.example .env            # set GROQ_API_KEY and DATABASE_URL
uv run docent migrate           # create the schema (safe to re-run)
uv run docent serve-all         # API and ingestion worker, on port 7860
```

Uploads are processed by the worker. If you run the API on its own
(`docent serve` or `uvicorn`), also run `uv run docent worker`, or set
`INGEST_INLINE=true`; otherwise uploaded files stay in "processing".

If `SUPABASE_URL` is not set, the API runs in dev mode: there is no login, and
files are stored on local disk. Once Supabase is configured, create the storage
bucket and an admin account:

```bash
uv run docent setup-storage
uv run docent create-user --email you@example.com --role admin
```

**Frontend**

```bash
cd frontend
npm install
npm run dev                     # http://localhost:3000
```

The frontend calls the API through a same-origin `/api` proxy, which forwards
to `API_BASE_URL`. See [frontend/README.md](frontend/README.md).

Interactive API docs (OpenAPI) are served at `http://localhost:7860/docs`.

## Configuration

All settings are environment variables. [.env.example](.env.example) lists each
one with its default. These are the ones most deployments need:

| Variable                                             | Purpose                                 |
| ---------------------------------------------------- | --------------------------------------- |
| `GROQ_API_KEY`                                       | Answer generation                       |
| `DATABASE_URL`                                       | Postgres with pgvector                  |
| `REDIS_URL`                                          | Rate limiting shared across processes   |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | Auth and storage           |
| `ADMIN_EMAILS`                                       | Accounts that get the admin role        |
| `APP_URL`, `CORS_ORIGINS`                            | Public frontend URL                     |

## Deployment

Docent runs entirely on free tiers:

| Piece | Service | Notes |
|---|---|---|
| Frontend | Vercel (Hobby) | root directory `frontend` |
| API + ingestion worker | Render (Free, Docker) | [render.yaml](render.yaml) Blueprint · 512 MB, 0.1 CPU, sleeps when idle |
| Auth, Postgres + pgvector, file storage | Supabase (Free) | session pooler URL (port 5432) |
| Rate-limit counters | Upstash Redis (Free) | TLS `rediss://` URL |
| LLM | Groq (Free) | `openai/gpt-oss-120b` |

Deploy in short:

1. **Supabase:** create a project; copy the session pooler URL (port 5432),
   the publishable key and a secret key. Run `uv run docent migrate` and
   `uv run docent setup-storage` once.
2. **Upstash:** create a Redis database and copy its `rediss://` URL.
3. **Render:** New → Blueprint → this repository. Enter the values
   [render.yaml](render.yaml) asks for, then check `/health/ready`.
4. **Vercel:** import the repository with root directory `frontend`; set
   `API_BASE_URL` (the Render URL), `NEXT_PUBLIC_SUPABASE_URL` and
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
5. **Finish:** set `APP_URL` and `CORS_ORIGINS` on Render, and the Site URL and
   redirect URLs (`/auth/callback`, `/auth/confirm`) in Supabase, to the
   Vercel URL.

## Evaluation

These retrieval results come from a 40-question set built from a sample
banking corpus (default build: ONNX embeddings, light parsers, hybrid
retrieval, depth 24):

| Recall@1 | Recall@3 | Recall@5 | Recall@12 | MRR@24 |
| -------- | -------- | -------- | --------- | ------ |
| 0.887    | 0.950    | 0.975    | 0.988     | 0.968  |

Recall is counted per file: a question counts as retrieved if any chunk from
the supporting document is in the top k. The question set was derived from the
same corpus it is scored on, so treat these as regression numbers, not a
general benchmark. The evaluation harness is in
[src/rag/eval/](src/rag/eval/). The datasets are not part of this repository.

## Tests

```bash
uv run pytest -q                                   # backend
cd frontend && npm test && npm run typecheck       # frontend
```

Without a database, backend tests that need Postgres or Redis are skipped. To
run the full integration suite, point `TEST_DATABASE_URL` and `TEST_REDIS_URL`
at disposable Postgres (pgvector) and Redis instances.

## Project layout

```
src/rag/          backend package (API, retrieval, ingestion, worker, CLI)
src/rag/api/      FastAPI app and routers
src/rag/db/       SQLAlchemy models
src/rag/migrations/  Alembic migrations
tests/            backend tests
frontend/         Next.js web app
docs/             architecture diagrams
```
