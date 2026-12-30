# Docent frontend (Next.js)

The web app for **Docent**: a landing page at `/` and a chat-with-your-documents
workspace at `/app` with streaming answers and citations.

Stack: Next.js 14.2 (App Router), React 18.3, TypeScript, Tailwind CSS 3.4,
Supabase Auth (`@supabase/ssr` 0.12.0, `@supabase/supabase-js` 2.109.0),
shadcn/ui (v2.3.0, Tailwind v3 line), next-themes, sonner, motion, Streamdown
(+ `@streamdown/code` for highlighting), cmdk, react-dropzone,
react-resizable-panels. Tests run on Vitest 4.

## Prerequisites

- Node.js 20+
- The FastAPI backend (see the repo root README), by default on `http://localhost:8000`.

## Setup and scripts

```bash
cd frontend
npm install
cp .env.local.example .env.local   # optional
```

| Script                 | What it does                                   |
| ---------------------- | ---------------------------------------------- |
| `npm run dev`          | Dev server on :3000                            |
| `npm run build`        | Production build (`output: "standalone"`)      |
| `npm run start`        | Serve the build (or run the standalone server) |
| `npm run lint`         | ESLint (`next/core-web-vitals`)                |
| `npm run typecheck`    | `tsc --noEmit`                                 |
| `npm run format`       | Prettier (with the Tailwind class sorter)      |
| `npm run format:check` | Prettier in check mode                         |
| `npm test`             | Vitest unit tests (`tests/`)                   |
| `npm run test:watch`   | Vitest in watch mode                           |

Run the backend (`uv run uvicorn rag.api.main:app --reload` from the repo root)
and `npm run dev`, then open http://localhost:3000.

## Environment variables

| Variable                               | Where   | Default                 | Purpose                                                                                     |
| -------------------------------------- | ------- | ----------------------- | ------------------------------------------------------------------------------------------- |
| `API_BASE_URL`                         | server  | `http://localhost:8000` | Backend that `/api/*` is proxied to (see `next.config.mjs`). **Must be set at build time.** |
| `NEXT_PUBLIC_SUPABASE_URL`             | browser | unset                   | Supabase project URL. Unset = **dev mode** (no sign-in).                                    |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | browser | unset                   | Supabase publishable key (`sb_publishable_…`). Public by design.                            |
| `NEXT_PUBLIC_API_BASE`                 | browser | `/api`                  | Optional. Call a backend directly instead of the proxy (the backend then needs CORS).       |
| `NEXT_PUBLIC_SITE_URL`                 | build   | `http://localhost:3000` | Canonical URL for `metadataBase`, OG image URLs, sitemap and robots.                        |

`NEXT_PUBLIC_*` values are inlined at build time: rebuild after changing them. Never put
the Supabase **secret** key, the database URL or the Redis URL in the frontend; only the
backend uses those.

## Auth and roles

- **Sign-in** is Supabase Auth (email + password) through `@supabase/ssr`. **Sign-up is
  open**: anyone can create an account at `/signup` (name optional, stored as
  `user_metadata.full_name`). On the first API request the backend creates a `member`
  profile and a personal "My library" and applies per-user quotas and rate limits;
  `ADMIN_EMAILS` become admins. Admins can also add people in **Admin → Users**, with a
  password or with an invite link shown once to copy (no email needed).
- `/signup` handles both Supabase settings: with **Confirm email** off, `signUp` returns
  a session and the page goes to `next` (or `/app`); with it on, the page shows "Check
  your email to confirm your account" with a resend button (`auth.resend`, type
  `signup`, 60 s cooldown). Error text (already registered, weak password, rate limited,
  sign-up disabled) is mapped in [lib/signup.ts](lib/signup.ts). If someone signs in
  before confirming, `/login` says so and offers a resend.
- `middleware.ts` refreshes the session cookie on every request, sends signed-out
  visitors from `/app/*`, `/share/*` and `/auth/set-password` to `/login?next=…`, and
  sends signed-in visitors away from `/login` and `/signup`.
- Auth pages: `/login` (sign in, "Forgot password?", link to sign-up), `/signup`,
  `/auth/callback` (PKCE `code` or `token_hash` links, including sign-up confirmations
  with `type=signup`/`email`; anything else goes to `/auth/confirm`), `/auth/confirm`
  (implicit-flow links such as invite links from `generate_link`, which put the tokens
  in the URL `#fragment`) and `/auth/set-password` (after an invite or a recovery
  link). `next` is honoured and restricted to same-site paths.
- **Tokens:** every API call goes through `withAuthRetry` in [lib/api.ts](lib/api.ts),
  which adds `Authorization: Bearer <access token>` from the Supabase session: JSON
  requests, the NDJSON `/chat` stream and the XHR uploads alike. On a 401 it refreshes
  the session once (shared between concurrent requests) and retries; a second 401 signs
  out locally and redirects to `/login?next=<current page>`.
- **Platform roles** (`GET /me`): `admin` sees the Admin area (users with usage, stats,
  audit) and everyone's latency in Insights. `member` doesn't see the Admin nav item
  and gets a 403 page at `/app/admin`. Admins have no extra access to other people's
  libraries.
- **Library roles** (`my_role` on each library, `can_edit` on each document):
  - viewer: read, download, compare versions, chat with it;
  - editor: also upload, new versions, make current, archive, rename and delete;
  - owner: also rename or delete the library and manage members.

  The server enforces every rule; the UI only hides what would fail.

- **Dev mode:** with `NEXT_PUBLIC_SUPABASE_URL` unset, nothing asks for a sign-in, no
  token is sent, and the sidebar shows a "Dev mode" badge. Run the backend with
  `AUTH_MODE=dev` to match.

### Supabase settings

In the Supabase dashboard, **Authentication → Sign In / Providers**:

- **Allow new users to sign up:** **on** (otherwise `/signup` reports that sign-up is
  turned off).
- **Email** provider enabled. **Confirm email:** on is recommended for a public site
  (it proves people own the address). The built-in mailer is slow and limited to a few
  emails an hour, so configure custom SMTP (Authentication → Emails) before real
  traffic. Turning it off signs people in right after sign-up.

**Authentication → URL Configuration**:

- **Site URL:** your app URL, e.g. `https://docent.example.com`.
- **Redirect URLs:** add `https://docent.example.com/auth/callback`,
  `https://docent.example.com/auth/confirm` and, for local work,
  `http://localhost:3000/auth/callback` and `http://localhost:3000/auth/confirm`. Add the
  same for Vercel preview URLs if you use them (`https://*-<team>.vercel.app/auth/callback`).
- The free tier sends at most a few auth emails per hour with the built-in mailer, so
  confirmation and "Forgot password?" emails can be slow or rate limited. Invite links
  from the Admin page don't use email at all.

## How it connects

- The browser calls same-origin `/api/...`; Next rewrites that to
  `${API_BASE_URL}/...`. No CORS setup is needed.
- The API is documented by the backend's OpenAPI page (`/docs`). Everything is parsed defensively in [lib/api.ts](lib/api.ts); types are
  in [lib/types.ts](lib/types.ts).
- `POST /chat` streams **newline-delimited JSON**: `meta` first (the server conversation
  and message ids), then `token`*, `sources`, `metrics`, `done`, or an `error` event that
  ends the stream. A new chat streams under a client draft id until `meta` arrives; the
  URL then moves to `/app/c/<id>` without remounting.
- Downloads use `fetch` with the token, follow the backend's 302 to a signed Storage URL
  and save the blob (a plain link couldn't carry the Bearer header).
- **Streaming through the rewrite is not buffered** (checked with `next dev` and the
  standalone server). If you put another proxy in front, turn off response buffering
  for `/api/chat` (`proxy_buffering off;` for nginx).
- Rewrites are resolved when `next build` runs, so changing `API_BASE_URL` later means
  rebuilding.

## Features

**Chat (`/app`, `/app/c/[id]`)**

- Streaming answers with citation chips (hover card or tap popover) showing the
  document title, **version** (`v4`) and, when the cited version has since been
  replaced, "older version · now v5". Sources panel cards link to the document page.
- **Scope picker** above the composer: which libraries (and optionally which documents)
  this chat searches, shown as chips. A new chat sends it with its first question;
  an existing chat saves it with `PATCH /conversations/{id}`. Empty = all my libraries.
- **Share** in the chat header: create a read-only link, copy it, or revoke it.
  `/share/[shareId]` shows the conversation to any signed-in user; citations there have
  titles and passages only.
- Conversations are stored on the server: the sidebar loads 50 at a time ("Load more"),
  with rename, delete and "Delete all my conversations" in Settings. Stop keeps the
  partial answer (saved server-side as "stopped"); Regenerate replaces an answer in
  place (`regenerate_message_id`). Navigating never aborts a stream.

**Libraries (`/app/library`)**: your libraries, then the ones shared with you, with
New library, rename, delete (typed confirmation; your last library can't be deleted)
and leave.

**A library (`/app/library/[libraryId]`)**: documents (search, sort, archived filter for
editors, upload for editors), **Share/People** (owner: add by email as viewer or editor,
change access, remove; others: see who has access, leave) and **Activity**.

**A document (`/app/library/[libraryId]/doc/[documentId]`)**: version timeline with
status, change notes and failed-version errors; live status while a version is queued
or processing (polls every 2 s with backoff, pauses while the tab is hidden); download;
compare any two ready versions as a unified diff. Editors also get upload new version
(with a change note), make current (rollback confirmation), delete non-current versions,
inline rename, archive/restore and delete with typed confirmation.

**Explore (`/app/explore`)**: pick a library, then **Tree** (library → documents →
versions and sections, with counts and links; full keyboard tree navigation) or
**Map** (2D PCA scatter of the current versions' passages coloured by document, hover
snippets, click to open the document, legend highlighting, zoom/pan, and a table view).

**Admin (`/app/admin`, admins only)**: Overview (people, libraries and storage,
documents, conversations, questions), Users (role, usage, last sign-in and last seen,
add by password or invite link, change role with the last-admin guard, delete) and the
audit log.

**Insights (`/app/insights`)**: your answer latencies (`GET /metrics`); admins can
switch to **Everyone** (`GET /admin/metrics`) and filter by person.

**Settings (`/app/settings`)**: account (email, role, change password, sign out),
theme and retrieval depth (this device only), conversation history, server status and
keyboard shortcuts.

## Where data lives

| Data                                  | Stored                               | Visible to                         |
| ------------------------------------- | ------------------------------------ | ---------------------------------- |
| Libraries, documents, versions, files | Docent's server (Postgres + Storage) | The library's owner and members    |
| Conversations and answers             | Docent's server                      | You (and anyone with a share link) |
| Session                               | Supabase auth cookies                | This browser                       |
| Retrieval depth `k`                   | `localStorage` `docent:prefs:v1`     | This device                        |
| Theme                                 | `localStorage` (next-themes)         | This device                        |
| Sidebar collapsed                     | cookie `docent_sidebar`              | This device                        |

## How streaming survives navigation

The providers (`UIProvider` > `WorkspaceProvider` > `ChatProvider`) live in
`app/app/layout.tsx`, above every route segment, so moving between chats, Library,
Insights and Settings never unmounts them. Each conversation has its own
`AbortController`; only Stop, Regenerate, deleting the conversation or leaving `/app`
entirely aborts it. After the first question at `/app`, the URL moves to `/app/c/<id>`
with `history.replaceState` (Next keeps the current tree mounted), and the chat view
reads the id from `usePathname()`, so nothing remounts. Tokens are batched into
renders every ~40 ms and finished messages are memoised.

## Structure

```
frontend/
  middleware.ts           # session refresh and route protection
  app/
    layout.tsx page.tsx globals.css
    login/ auth/callback/ auth/confirm/ auth/set-password/
    share/[shareId]/      # read-only shared chat
    app/                  # /app workspace (layout keeps providers mounted)
      page.tsx c/[id]/    # chat
      library/            # libraries list
      library/[libraryId]/ library/[libraryId]/doc/[documentId]/
      explore/ insights/ admin/ settings/
  components/
    auth/                 # login, confirm, set-password forms
    share/                # shared conversation page
    workspace/
      session-provider.tsx ui-provider.tsx workspace-provider.tsx chat-provider.tsx
      libraries-view.tsx library-view.tsx library-dialogs.tsx document-view.tsx diff-view.tsx
      explore-view.tsx explore-tree.tsx explore-map.tsx
      scope-picker.tsx share-dialog.tsx admin-view.tsx activity-list.tsx insights-view.tsx settings-view.tsx
      chat-thread.tsx message-item.tsx citation-chip.tsx sources-panel.tsx composer.tsx …
  lib/
    api.ts types.ts       # backend client (auth bridge, 401 refresh) and contract types
    supabase/             # browser and server clients, config
    auth.ts roles.ts      # redirects, path protection, role gating
    conversations.ts      # chat reducer (draft -> server id via `meta`)
    scope.ts polling.ts diff.ts library.ts explore.ts citations.ts upload.ts ndjson.ts …
  tests/                  # Vitest unit tests
```

## Testing

```bash
npm test            # unit tests (Node, no browser needed)
npm run typecheck && npm run lint && npm run format:check && npm run build
```

The unit tests cover the API client (Bearer header, one shared refresh on 401, retry,
sign-out on a second 401, the chat stream body and `meta` event, XHR upload auth), the
chat reducer, status polling (fake timers), diff parsing, role and path gating, auth
redirects, chat scope, explorer helpers, citations, NDJSON, uploads and stats.

## Deploying

### Vercel

1. Import the repo and set the **Root Directory** to `frontend`.
2. Set, for Production (and Preview):
   - `API_BASE_URL`: the public backend URL, e.g. `https://api.example.com`;
   - `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`;
   - `NEXT_PUBLIC_SITE_URL`: the site URL.
3. Add the Vercel URL to Supabase's Site URL and Redirect URLs (see
   [Supabase settings](#supabase-settings)), and set the backend's `APP_URL` to it so
   invite links come back to `/auth/callback`.
4. Deploy. Changing any of these takes effect on the next deployment.

Streaming through the rewrite has only been tested locally, not on Vercel's edge
proxy. After the first deploy, check that an answer arrives token by token; if it
arrives all at once, set `NEXT_PUBLIC_API_BASE` to the backend URL and allow the site's
origin in the backend's CORS settings.

### Self-hosted / Docker

`npm run build` produces `.next/standalone`. Copy `.next/static` into
`.next/standalone/.next/static` (and `public/` into `.next/standalone/public` if you
add one), then run `node .next/standalone/server.js` with `PORT` and `HOSTNAME` set.
