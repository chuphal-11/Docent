/**
 * Types for the Docent backend API (see the backend's /docs OpenAPI page) and for the
 * client-side conversation model.
 *
 * Everything the server sends is validated defensively at the edges (lib/api.ts),
 * so optional fields stay optional here.
 */

// --------------------------------------------------------------------- auth

export type Role = "admin" | "member";

/** `GET /me`. `auth_mode` is "supabase" or "dev". */
export interface Me {
  user_id: string;
  email: string;
  role: Role;
  auth_mode: string;
}

// ---------------------------------------------------------------- libraries

/** The caller's role on a library. "none" libraries are never returned (404). */
export type LibraryRole = "owner" | "editor" | "viewer";

export interface Library {
  library_id: string;
  name: string;
  description: string | null;
  owner_email: string | null;
  my_role: LibraryRole;
  is_owner: boolean;
  document_count: number;
  member_count: number;
  size_bytes: number;
  created_at: string;
  updated_at: string;
}

export interface LibraryMember {
  user_id: string;
  email: string;
  /** The owner is reported with role "owner" and is_owner true. */
  role: LibraryRole;
  is_owner: boolean;
}

/** `GET /libraries/{id}/tree`. */
export interface TreeVersion {
  version_id: string;
  version_no: number;
  status: VersionStatus;
  is_current: boolean;
  n_parents: number | null;
  n_children: number | null;
  created_at: string;
}

export interface TreeSection {
  /** Heading path, outermost first, e.g. ["Leave", "Parental leave"]. */
  path: string[];
  parents: number;
  children: number;
}

export interface TreeDocument {
  document_id: string;
  title: string;
  file_type: string;
  archived: boolean;
  current_version_no: number | null;
  versions: TreeVersion[];
  sections: TreeSection[];
}

export interface LibraryTree {
  library: Library;
  documents: TreeDocument[];
}

/** `GET /libraries/{id}/map`: PCA of current-version parent chunks, x/y/z in [-1, 1]. */
export interface MapPoint {
  id: string;
  document_id: string;
  title: string;
  version_no: number | null;
  section: string | null;
  snippet: string;
  x: number;
  y: number;
  z: number;
}

export interface LibraryMap {
  method: string;
  points: MapPoint[];
  documents: { document_id: string; title: string }[];
}

// ---------------------------------------------------------------- documents

export type VersionStatus = "queued" | "processing" | "ready" | "failed";

/** One version of a document (newest first in `GET /documents/{id}`). */
export interface DocVersion {
  version_id: string;
  version_no: number;
  status: VersionStatus;
  error: string | null;
  original_filename: string;
  file_type: string;
  size_bytes: number;
  content_hash: string;
  change_note: string | null;
  uploaded_by_email: string | null;
  /** ISO 8601. */
  created_at: string;
  processed_at: string | null;
  n_parents: number | null;
  n_children: number | null;
  is_current: boolean;
}

/** `GET /documents` entries. Until v1 is ready `current_version` is null. */
export interface LibraryDocument {
  document_id: string;
  library_id: string;
  library_name: string | null;
  /** The caller may upload, version, archive, rename and delete (editor or owner). */
  can_edit: boolean;
  title: string;
  file_type: string;
  archived: boolean;
  created_at: string;
  updated_at: string;
  created_by_email: string | null;
  current_version: DocVersion | null;
  latest_version: DocVersion | null;
  version_count: number;
}

/** `GET /documents/{id}`: the document plus every version, newest first. */
export interface DocumentDetail extends LibraryDocument {
  versions: DocVersion[];
}

/** Per-file result of `POST /documents` (and the body of `POST /documents/{id}/versions`). */
export interface UploadResult {
  status: "queued" | "duplicate" | "error";
  /** The uploaded file's name. */
  source: string;
  /** queued: the new document. duplicate: the existing document it matches. */
  document_id?: string;
  version_id?: string;
  version_no?: number;
  error?: string;
}

/** `GET /documents/{id}/diff`. */
export interface DiffResult {
  from_version_no: number;
  to_version_no: number;
  diff: string;
  added: number;
  removed: number;
  truncated: boolean;
}

// --------------------------------------------------------------------- chat

/**
 * One retrieved passage from the `sources` event. `index` is always present: the
 * 1-based number the answer cites inline as `[n]`, so chips map to sources by it
 * (never by array position).
 */
export interface Citation {
  source: string | null;
  document_id: string | null;
  file_type: string | null;
  snippet: string;
  index: number;
  /** Document title (Phase 3). Falls back to the file name. */
  title?: string | null;
  version_id?: string | null;
  version_no?: number | null;
  /** False when the cited version is no longer the document's current one. */
  is_current_version?: boolean;
  page?: number | string | null;
  /** Heading breadcrumb, e.g. "Handbook > Leave > Parental leave". */
  section?: string | null;
  chunk_index?: number | null;
  /** Reranker relevance score, when reranking is on. */
  score?: number | null;
}

export interface ChatMetrics {
  total_ms: number;
  retrieval_ms: number;
  generation_ms: number;
  ttft_ms: number | null;
  /** Rewriting a follow-up into a standalone query (multi-turn only). */
  condense_ms?: number | null;
  n_context_docs: number;
  answer_chars: number;
  retrieval_mode: string;
  rerank: boolean;
  model: string;
}

/** First event of every `/chat` stream. */
export interface ChatMeta {
  conversation_id: string;
  user_message_id: string;
  assistant_message_id: string;
  created_conversation: boolean;
}

/** Events of the NDJSON `POST /chat` stream. */
export type ChatEvent =
  | ({ type: "meta" } & ChatMeta)
  | { type: "token"; content: string }
  | { type: "sources"; sources: Citation[] }
  | { type: "metrics"; metrics: ChatMetrics }
  | { type: "done" }
  /** Ends the stream. `retry_after` (seconds) is present only when rate limited. */
  | { type: "error"; message: string; request_id?: string; retry_after?: number };

// ---------------------------------------------------- server conversations

/** `GET /conversations` entries. */
export interface ConversationScope {
  /** Empty = every library the user could access when the chat started. */
  library_ids: string[];
  /** Empty = all documents in those libraries. */
  document_ids: string[];
}

export interface ConversationSummary extends ConversationScope {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
  share_id: string | null;
}

/** A stored message from `GET /conversations/{id}`. */
export interface ServerMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[];
  metrics: ChatMetrics | null;
  status: "complete" | "stopped" | "error";
  error: string | null;
  created_at: string;
}

export interface ConversationDetail extends ConversationScope {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  messages: ServerMessage[];
  share_id: string | null;
}

/** `GET /shared/{share_id}`: a read-only snapshot (citations carry no ids). */
export interface SharedConversation {
  title: string;
  owner_email: string | null;
  created_at: string;
  messages: ServerMessage[];
}

// ---------------------------------------------------------- insights/admin

/** `GET /metrics` and `GET /admin/metrics` items. */
export interface MetricItem {
  created_at: string;
  total_ms: number;
  retrieval_ms: number;
  generation_ms: number;
  ttft_ms: number | null;
  condense_ms: number | null;
  n_context_docs: number;
  retrieval_mode: string;
  rerank: boolean;
  model: string;
  /** Only in `/admin/metrics`. */
  user_email?: string;
}

export interface AdminStats {
  libraries: number;
  storage_bytes: number;
  users: number;
  admins: number;
  documents: number;
  versions: number;
  conversations: number;
  questions_today: number;
  questions_7d: number;
}

export interface AdminUser {
  user_id: string;
  email: string;
  role: Role;
  created_at: string | null;
  last_sign_in_at: string | null;
  last_seen_at: string | null;
  library_count: number;
  document_count: number;
  storage_bytes: number;
}

/** `POST /admin/users`. `invite_link` only when no password was given. */
export interface CreatedUser {
  user_id: string;
  email: string;
  role: Role;
  invite_link?: string;
}

export interface AuditItem {
  created_at: string;
  actor_email: string | null;
  action: string;
  document_id?: string | null;
  document_title?: string | null;
  version_no?: number | null;
  details: unknown;
}

// ------------------------------------------------------------ conversations

export type AnswerStatus = "streaming" | "done" | "stopped" | "error";

export interface AnswerError {
  message: string;
  /** HTTP status, when the failure was an HTTP response. */
  status?: number;
  requestId?: string;
  /** Seconds to wait before retrying (rate limiting). */
  retryAfter?: number;
  /** Epoch ms when the error happened (anchors the retry countdown). */
  at: number;
}

export interface UserMessage {
  /** Stable client-side key (the server id for loaded messages). */
  id: string;
  /** Server id, once the `meta` event (or a load) has supplied it. */
  serverId?: string;
  role: "user";
  content: string;
  createdAt: number;
}

export interface AssistantMessage {
  id: string;
  serverId?: string;
  role: "assistant";
  /** The question this answers (used by Regenerate / Retry and for snippet highlighting). */
  question: string;
  content: string;
  status: AnswerStatus;
  createdAt: number;
  sources?: Citation[];
  metrics?: ChatMetrics;
  error?: AnswerError;
  /** Round trip measured in the browser, request to last byte. */
  clientMs?: number;
  /** Retrieval depth sent with the request (null = server default, undefined = unknown). */
  k?: number | null;
}

export type ChatMessage = UserMessage | AssistantMessage;

export interface Conversation {
  /** The server id, or a client draft id until the first `meta` event. */
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Raw `updated_at` from the server, used as the pagination cursor. */
  updatedAtIso?: string;
  messages: ChatMessage[];
  /** From the list endpoint; messages may not be loaded yet. */
  messageCount: number;
  /** True once the messages are known (loaded, or created in this session). */
  loaded: boolean;
  /** Not on the server yet (waiting for the first `meta` event). */
  draft?: boolean;
  /** Retrieval scope (empty arrays = everything accessible / all documents). */
  libraryIds: string[];
  documentIds: string[];
  shareId: string | null;
}
