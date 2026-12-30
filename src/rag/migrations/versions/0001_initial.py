"""Initial Phase 3 schema: per-user libraries with versioned documents, chunks,
jobs, scoped conversations, shares, audit.

Revision ID: 0001_initial
Revises:
Create Date: 2026-12-27
"""

from alembic import op

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None

_UPGRADE = r"""
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
      CREATE EXTENSION vector WITH SCHEMA extensions;   -- Supabase convention
    ELSE
      CREATE EXTENSION vector WITH SCHEMA public;
    END IF;
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS docent;

CREATE TABLE docent.profiles (
  user_id      uuid PRIMARY KEY,
  email        text NOT NULL DEFAULT '',
  role         varchar(16) NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  bootstrapped boolean NOT NULL DEFAULT false   -- "My library" created
);
CREATE INDEX profiles_email_idx ON docent.profiles (lower(email));

CREATE TABLE docent.libraries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid NOT NULL REFERENCES docent.profiles (user_id) ON DELETE CASCADE,
  name        text NOT NULL,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX libraries_owner_idx ON docent.libraries (owner_id);

-- The owner is implicit (libraries.owner_id) and never stored here.
CREATE TABLE docent.library_members (
  library_id uuid NOT NULL REFERENCES docent.libraries (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES docent.profiles (user_id) ON DELETE CASCADE,
  role       varchar(16) NOT NULL CHECK (role IN ('viewer', 'editor')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (library_id, user_id)
);
CREATE INDEX library_members_user_idx ON docent.library_members (user_id);

CREATE TABLE docent.documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  library_id         uuid NOT NULL REFERENCES docent.libraries (id) ON DELETE CASCADE,
  title              text NOT NULL,
  file_type          varchar(16) NOT NULL,
  archived           boolean NOT NULL DEFAULT false,
  current_version_id uuid,
  created_by         uuid REFERENCES docent.profiles (user_id) ON DELETE SET NULL,
  created_by_email   text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_library_idx ON docent.documents (library_id, updated_at DESC);

CREATE TABLE docent.document_versions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id       uuid NOT NULL REFERENCES docent.documents (id) ON DELETE CASCADE,
  version_no        integer NOT NULL,
  status            varchar(16) NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
  error             text,
  original_filename text NOT NULL,
  file_type         varchar(16) NOT NULL,
  size_bytes        bigint NOT NULL,
  content_hash      varchar(64) NOT NULL,
  storage_key       text NOT NULL,
  change_note       text,
  uploaded_by       uuid REFERENCES docent.profiles (user_id) ON DELETE SET NULL,
  uploaded_by_email text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  processed_at      timestamptz,
  n_parents         integer,
  n_children        integer,
  extracted_text    text,
  UNIQUE (document_id, version_no)
);
CREATE INDEX document_versions_hash_idx ON docent.document_versions (content_hash);

ALTER TABLE docent.documents
  ADD CONSTRAINT documents_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES docent.document_versions (id) ON DELETE SET NULL;
CREATE INDEX documents_current_version_idx ON docent.documents (current_version_id);

CREATE TABLE docent.parent_chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id  uuid NOT NULL REFERENCES docent.document_versions (id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES docent.documents (id) ON DELETE CASCADE,
  library_id  uuid NOT NULL,   -- denormalised from documents, for scoped retrieval
  chunk_index integer NOT NULL,
  content     text NOT NULL,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  active      boolean NOT NULL DEFAULT false,
  doc_len     integer NOT NULL DEFAULT 0,
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig, content)) STORED
);
CREATE INDEX parent_chunks_version_idx ON docent.parent_chunks (version_id);
CREATE INDEX parent_chunks_document_idx ON docent.parent_chunks (document_id);
-- Partial: only chunks retrieval may return (current version, not archived).
CREATE INDEX parent_chunks_library_active_idx ON docent.parent_chunks (library_id) WHERE active;
CREATE INDEX parent_chunks_tsv_active_idx ON docent.parent_chunks USING gin (tsv) WHERE active;

CREATE TABLE docent.child_chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id   uuid NOT NULL REFERENCES docent.parent_chunks (id) ON DELETE CASCADE,
  version_id  uuid NOT NULL REFERENCES docent.document_versions (id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES docent.documents (id) ON DELETE CASCADE,
  library_id  uuid NOT NULL,
  chunk_index integer NOT NULL,
  content     text NOT NULL,
  embedding   vector(384) NOT NULL,
  active      boolean NOT NULL DEFAULT false
);
CREATE INDEX child_chunks_parent_idx ON docent.child_chunks (parent_id);
CREATE INDEX child_chunks_version_idx ON docent.child_chunks (version_id);
CREATE INDEX child_chunks_document_idx ON docent.child_chunks (document_id);
CREATE INDEX child_chunks_library_active_idx ON docent.child_chunks (library_id) WHERE active;
CREATE INDEX child_chunks_embedding_active_idx ON docent.child_chunks
  USING hnsw (embedding vector_cosine_ops) WHERE active;

CREATE TABLE docent.ingestion_jobs (
  id           bigserial PRIMARY KEY,
  version_id   uuid NOT NULL REFERENCES docent.document_versions (id) ON DELETE CASCADE,
  status       varchar(16) NOT NULL DEFAULT 'queued'
               CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts     integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  run_after    timestamptz NOT NULL DEFAULT now(),
  locked_at    timestamptz,
  locked_by    text,
  last_error   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ingestion_jobs_claim_idx ON docent.ingestion_jobs (status, run_after);
CREATE INDEX ingestion_jobs_version_idx ON docent.ingestion_jobs (version_id);

CREATE TABLE docent.conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES docent.profiles (user_id) ON DELETE CASCADE,
  title      text NOT NULL DEFAULT 'New conversation',
  -- Chat scope. Empty document_ids = every document in those libraries.
  library_ids  uuid[] NOT NULL DEFAULT '{}',
  document_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_user_updated_idx ON docent.conversations (user_id, updated_at DESC);

CREATE TABLE docent.messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES docent.conversations (id) ON DELETE CASCADE,
  role            varchar(16) NOT NULL CHECK (role IN ('user', 'assistant')),
  content         text NOT NULL DEFAULT '',
  citations       jsonb NOT NULL DEFAULT '[]'::jsonb,
  metrics         jsonb,
  status          varchar(16) NOT NULL DEFAULT 'complete'
                  CHECK (status IN ('complete', 'stopped', 'error')),
  error           text,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE docent.conversation_shares (
  share_id        text PRIMARY KEY,
  conversation_id uuid NOT NULL UNIQUE REFERENCES docent.conversations (id) ON DELETE CASCADE,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX messages_conversation_idx ON docent.messages (conversation_id, created_at);

CREATE TABLE docent.query_metrics (
  id             bigserial PRIMARY KEY,
  user_id        uuid REFERENCES docent.profiles (user_id) ON DELETE SET NULL,
  message_id     uuid,
  status         varchar(16) NOT NULL DEFAULT 'complete',
  created_at     timestamptz NOT NULL DEFAULT now(),
  total_ms       integer,
  retrieval_ms   integer,
  generation_ms  integer,
  ttft_ms        integer,
  condense_ms    integer,
  n_context_docs integer,
  answer_chars   integer,
  retrieval_mode varchar(16),
  rerank         boolean,
  model          text
);
CREATE INDEX query_metrics_user_idx ON docent.query_metrics (user_id, created_at DESC);
CREATE INDEX query_metrics_created_idx ON docent.query_metrics (created_at DESC);

CREATE TABLE docent.audit_log (
  id             bigserial PRIMARY KEY,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id       uuid,
  actor_email    text,
  action         varchar(32) NOT NULL,
  library_id     uuid,
  document_id    uuid,
  document_title text,
  version_no     integer,
  details        jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_log_created_idx ON docent.audit_log (created_at DESC);
CREATE INDEX audit_log_library_idx ON docent.audit_log (library_id, created_at DESC);
"""

_DOWNGRADE = r"""
DROP TABLE IF EXISTS docent.audit_log, docent.query_metrics, docent.conversation_shares,
  docent.messages, docent.conversations, docent.ingestion_jobs, docent.child_chunks,
  docent.parent_chunks CASCADE;
ALTER TABLE IF EXISTS docent.documents DROP CONSTRAINT IF EXISTS documents_current_version_fk;
DROP TABLE IF EXISTS docent.document_versions, docent.documents, docent.library_members,
  docent.libraries, docent.profiles CASCADE;
"""


def upgrade() -> None:
    op.execute(_UPGRADE)


def downgrade() -> None:
    op.execute(_DOWNGRADE)
