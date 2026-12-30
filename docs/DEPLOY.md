# Deploying Docent (free tiers)

| Piece | Where | Free tier notes |
|---|---|---|
| API + ingestion worker | Render (Free web service, Docker) | 512 MB RAM, 0.1 CPU; sleeps after 15 min idle (~1 min cold start); disk is wiped on restart (fine: nothing durable is kept on disk) |
| Frontend | Vercel (Hobby) | Next.js; proxies `/api/*` to the API |
| Postgres + pgvector, Auth, Storage | Supabase (Free) | 500 MB DB, 1 GB storage; the project pauses after a week of inactivity |
| Redis (rate limits only) | Upstash (Free) | ~500k commands/month; Docent uses ~2–3 per question |
| LLM | Groq (Free) | Token budgets enforced by `RATE_LIMIT_TPM` / `RATE_LIMIT_TPD` |

Secrets go into each platform's secret store. Never commit them, and never put
`SUPABASE_SECRET_KEY` or `DATABASE_URL` in the frontend.

---

## 1. Supabase

1. **Database URL.** Project → **Connect** → *Connection string* → **Session pooler**
   (port 5432, user `postgres.<project-ref>`). The direct `db.<ref>.supabase.co`
   host is IPv6-only and does not work from most hosts. Percent-encode special
   characters in the password (`python -c "import urllib.parse,getpass;print(urllib.parse.quote(getpass.getpass(), safe=''))"`).
   Do not use the transaction pooler (6543): migrations take advisory locks and
   the app relies on session settings.
2. **Keys.** Project Settings → **API Keys**: copy the *publishable* key
   (frontend) and create or copy a *secret* key (backend only).
3. **Auth settings.** Docent has open sign-up: anyone can create an account at
   `/signup`. On their first request the API creates a `member` profile and a
   personal "My library", and applies the per-user quotas and rate limits
   (`USER_RPM`, `USER_DAILY_QUESTIONS`, `USER_MAX_DOCUMENTS`, `USER_MAX_STORAGE_MB`).
   Emails listed in `ADMIN_EMAILS` become admins.

   Authentication → **Sign In / Providers**:
   - turn **on** *Allow new users to sign up* (if it is off, `/signup` shows
     "Sign-up is currently turned off — contact the site owner");
   - keep the **Email** provider enabled;
   - *Confirm email*: **on is recommended** for a public site (people must click the
     link we email before they can sign in; it stops sign-ups with other people's
     addresses). The free tier's built-in mailer sends only a few emails an hour, so
     for real traffic set up custom SMTP (Authentication → **Emails** → SMTP
     Settings). With it **off**, people are signed in straight after sign-up. The
     frontend handles both.

   Authentication → **URL Configuration**:
   - *Site URL*: your Vercel URL, e.g. `https://docent.vercel.app`;
   - *Redirect URLs*: `https://docent.vercel.app/auth/callback` and
     `https://docent.vercel.app/auth/confirm` (plus
     `http://localhost:3000/auth/callback` and `http://localhost:3000/auth/confirm`
     for local dev). Confirmation, password-reset and invite links land on these.

   Admins can still add people themselves in **Admin → Users** (with a password, or
   an invite link shown once to copy).
4. **JWT signing keys.** Project Settings → **JWT Keys**: the project should use
   an asymmetric **ECC (P-256)** signing key (the default for new projects). The
   API verifies tokens with ES256 against
   `{SUPABASE_URL}/auth/v1/.well-known/jwks.json`; no JWT secret is configured.
5. **Schema and bucket**, from your machine with the backend `.env` filled in:

   ```bash
   uv run docent migrate          # creates schema "docent" (not exposed by the Data API)
   uv run docent setup-storage    # creates the private bucket "documents"
   DOCENT_NEW_USER_PASSWORD='…' uv run docent create-user --email you@example.com --role admin   # optional: or sign up at /signup with an ADMIN_EMAILS address
   ```

   Both are idempotent. All tables live in the private schema `docent`, which
   PostgREST does not serve, so the publishable key cannot read them. Leave
   *Exposed schemas* (Data API settings) at its default (`public`).

## 2. Upstash Redis

Create a Redis database (any region near the API) and copy the **TLS** URL:
`rediss://default:<token>@<host>.upstash.io:6379`. Only rate limiting uses it.
The healthcheck in the image hits `/health`, which does not touch Redis, and
`/health/ready` caches its Redis ping for `READY_REDIS_CACHE_SECONDS` (300).

## 3. Render (API + worker)

The default image is the slim build: fastembed (ONNX) embeddings and the light
parsers, measured at ~310 MB idle and ~370 MB peak while ingesting a PDF,
inside the free plan's 512 MB. The worker runs as a thread of the API
(`INGEST_INLINE=true`), so the embedding model is loaded once.

1. Push the repository to GitHub, then Render dashboard → **New** → **Blueprint**
   → pick the repository. [`render.yaml`](../render.yaml) defines the service.
2. Fill in the values the Blueprint asks for:

   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | `https://<ref>.supabase.co` |
   | `SUPABASE_SECRET_KEY` | `sb_secret_…` |
   | `DATABASE_URL` | session pooler URI (encoded password) |
   | `REDIS_URL` | `rediss://…` |
   | `GROQ_API_KEY` | |
   | `ADMIN_EMAILS` | comma-separated admin emails |
   | `APP_URL`, `CORS_ORIGINS` | your Vercel URL, e.g. `https://docent.vercel.app` |

   The Blueprint already sets `ENV=prod`, `AUTH_MODE=supabase`,
   `INGEST_INLINE=true`, `AUTO_MIGRATE=true` (migrate + ensure the bucket at
   start), a small DB pool and `MAX_UPLOAD_MB=10`.
3. Check `https://<service>.onrender.com/health/ready` →
   `{"status":"ready","checks":{"db":true,"redis":true}}`.

What the free plan means in practice:

- **Cold starts.** After 15 minutes without requests the service sleeps; the next
  request waits about a minute. Queued uploads survive in Postgres and resume on wake.
- **Slow ingestion.** At 0.1 CPU, embedding costs ~0.85 s per chunk: a few-page
  document takes a minute or two, a 300-page book 15–25 minutes. Chat keeps
  working meanwhile: ~3 s per answer when idle, ~7 s (median) while a large
  file is being embedded, because questions are embedded ahead of document
  batches. If the service falls asleep
  mid-job, the job's lock goes stale and it is retried on wake.
- **Light parsing.** PDFs are read as plain text (no tables or layout). For
  layout-aware parsing, build with `EXTRAS=full` and set `PARSER_BACKEND=docling`
  on a host with a few GB of RAM (see section 5).

## 4. Vercel (frontend)

Import the repository, set **Root Directory** to `frontend`, framework Next.js.
Environment variables (Production and Preview):

| Name | Value |
|---|---|
| `API_BASE_URL` | `https://<service>.onrender.com` (server-side proxy target) |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` |

Then set Supabase's Site URL / Redirect URLs (step 1.3) to the final Vercel domain
and `APP_URL` / `CORS_ORIGINS` on Render to the same origin.

## 5. Running it elsewhere

- **Bigger host, full parsing** (Hugging Face Spaces PRO, a VM, …):
  `docker build --build-arg EXTRAS=full -t docent-api .` and run it with
  `PARSER_BACKEND=docling`. On a Hugging Face Docker Space the README front-matter
  needs `sdk: docker` and `app_port: 7860`; the image listens on `$PORT` (7860).

- **Separate processes:** `docent serve` (API) and `docent worker` (1..n), both
  with the same environment. Workers coordinate through `SKIP LOCKED`.
- **Local stack:** `docker compose up --build` (Postgres + pgvector, Redis,
  migrate, API, worker; dev auth and local file storage).

## Rotating keys

| Secret | How | Then |
|---|---|---|
| Supabase secret key | API Keys → create a new secret key | update `SUPABASE_SECRET_KEY` on Render, restart, delete the old key |
| Publishable key | API Keys → create new publishable key | update Vercel, redeploy, delete the old key |
| JWT signing key | JWT Keys → create a standby key → **Rotate** | nothing: the API refetches JWKS (cached `JWKS_CACHE_SECONDS`); revoke the old key after the longest token lifetime (1 h) |
| Database password | Database → Settings → **Reset database password** | update `DATABASE_URL` (re-encode), restart |
| Upstash token | Upstash console → **Reset credentials** | update `REDIS_URL`, restart (limits fall back in-process meanwhile) |
| Groq key | Groq console → create new, delete old | update `GROQ_API_KEY`, restart |

Any credential that was pasted into a chat, an issue or a commit should be
treated as leaked and rotated.
