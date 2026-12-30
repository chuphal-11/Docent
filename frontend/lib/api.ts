import { readNdjsonStream } from "./ndjson";
import type {
  AdminStats,
  AdminUser,
  AuditItem,
  ChatEvent,
  ChatMetrics,
  Citation,
  ConversationDetail,
  ConversationSummary,
  CreatedUser,
  DiffResult,
  DocVersion,
  DocumentDetail,
  Library,
  LibraryDocument,
  LibraryMap,
  LibraryMember,
  LibraryRole,
  LibraryTree,
  Me,
  MetricItem,
  Role,
  ServerMessage,
  SharedConversation,
  UploadResult,
  VersionStatus,
} from "./types";

/**
 * Defaults to the same-origin `/api` proxy (see next.config.mjs rewrites).
 * Set NEXT_PUBLIC_API_BASE to call a backend directly instead (needs CORS).
 */
export const API_BASE = process.env.NEXT_PUBLIC_API_BASE?.replace(/\/$/, "") || "/api";

const DEFAULT_TIMEOUT_MS = 15_000;
/** Abort a chat stream when the server sends nothing for this long. */
const CHAT_IDLE_TIMEOUT_MS = 120_000;
/** Uploads return 202 once stored; processing happens in the background. */
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

// ------------------------------------------------------------------- errors

export type ApiErrorKind =
  | "network"
  | "timeout"
  | "http"
  | "rate_limit"
  | "validation"
  | "stream"
  | "auth"
  | "forbidden"
  | "conflict"
  | "not_found";

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;
  readonly requestId?: string;
  /** Seconds, for rate limiting. */
  readonly retryAfter?: number;

  constructor(
    kind: ApiErrorKind,
    message: string,
    extra: { status?: number; requestId?: string; retryAfter?: number } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = extra.status;
    this.requestId = extra.requestId;
    this.retryAfter = extra.retryAfter;
  }
}

/** True for a user-initiated cancel (fetch abort, XHR abort). Not an error to show. */
export function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

function abortError(message = "The operation was aborted."): Error {
  try {
    return new DOMException(message, "AbortError");
  } catch {
    const e = new Error(message);
    e.name = "AbortError";
    return e;
  }
}

/** `Retry-After` is either delay-seconds or an HTTP date. Returns whole seconds. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.max(0, Math.ceil(Number(trimmed)));
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

/** Turn a FastAPI `detail` (string, or a list of validation errors) into one sentence. */
export function describeDetail(detail: unknown): string | undefined {
  if (typeof detail === "string" && detail.trim()) return detail.trim();
  if (Array.isArray(detail) && detail.length > 0) {
    const first = detail[0] as { msg?: unknown; loc?: unknown };
    if (first && typeof first.msg === "string") {
      const field = Array.isArray(first.loc) ? first.loc.filter((p) => p !== "body").join(".") : "";
      return field ? `${field}: ${first.msg}` : first.msg;
    }
  }
  return undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function strList(value: unknown): string[] {
  return list(value).filter((v): v is string => typeof v === "string");
}

/**
 * Build an ApiError from a non-2xx response body. Without a request id the response
 * did not come from the backend (the Next proxy answers 500 when it cannot connect).
 */
export function errorFromResponse(
  status: number,
  bodyText: string,
  headers: { get(name: string): string | null },
  what = "Request",
): ApiError {
  const body = asRecord(parseJson(bodyText));
  const requestId = headers.get("x-request-id") ?? str(body?.request_id) ?? undefined;
  const detail = describeDetail(body?.detail);

  if (status === 401) {
    return new ApiError("auth", "Your session has ended. Please sign in again.", { status, requestId });
  }
  if (status === 403) {
    return new ApiError("forbidden", detail ?? "You don't have access to this.", { status, requestId });
  }
  if (status === 404) {
    return new ApiError("not_found", detail ?? "Not found.", { status, requestId });
  }
  if (status === 409) {
    return new ApiError("conflict", detail ?? "That change conflicts with the current state.", {
      status,
      requestId,
    });
  }
  if (status === 429) {
    const retryAfter = parseRetryAfter(headers.get("retry-after")) ?? num(body?.retry_after);
    return new ApiError("rate_limit", detail ?? "Too many requests. Please wait and try again.", {
      status,
      requestId,
      retryAfter: retryAfter !== undefined ? Math.ceil(retryAfter) : undefined,
    });
  }
  if (status === 422) {
    return new ApiError("validation", detail ?? "The request was not valid.", { status, requestId });
  }
  if (status === 413) {
    return new ApiError("http", `${detail ?? "Upload too large."} Try fewer or smaller files.`, {
      status,
      requestId,
    });
  }
  if (status >= 500 && !requestId) {
    return new ApiError(
      "network",
      "Docent's server isn't responding. Check that the backend is running, then try again.",
      { status },
    );
  }
  return new ApiError("http", detail ?? `${what} failed (HTTP ${status}).`, { status, requestId });
}

// --------------------------------------------------------------------- auth

/**
 * How API calls get a bearer token. The auth provider installs this once Supabase is
 * configured; in dev mode nothing is installed and requests carry no Authorization.
 */
export interface AuthBridge {
  /** The current access token (refreshed by Supabase when close to expiry), or null. */
  getAccessToken(): Promise<string | null>;
  /** Force a refresh. Resolves with the new token, or null when the session is gone. */
  refreshSession(): Promise<string | null>;
  /** Called once when a request is still 401 after a refresh: sign out and go to /login. */
  onUnauthorized(): void;
}

let authBridge: AuthBridge | null = null;
let refreshing: Promise<string | null> | null = null;
let unauthorizedFired = false;

export function setAuthBridge(bridge: AuthBridge | null): void {
  authBridge = bridge;
  refreshing = null;
  unauthorizedFired = false;
}

async function bearer(): Promise<Record<string, string>> {
  if (!authBridge) return {};
  let token: string | null = null;
  try {
    token = await authBridge.getAccessToken();
  } catch {
    token = null;
  }
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** One shared refresh for every request that hit a 401 at the same time. */
function refreshOnce(): Promise<string | null> {
  if (!authBridge) return Promise.resolve(null);
  if (!refreshing) {
    const bridge = authBridge;
    refreshing = bridge
      .refreshSession()
      .catch(() => null)
      .finally(() => {
        // Let later 401s (a new expiry) refresh again.
        setTimeout(() => {
          refreshing = null;
        }, 0);
      });
  }
  return refreshing;
}

function unauthorized(): void {
  if (!authBridge || unauthorizedFired) return;
  unauthorizedFired = true;
  authBridge.onUnauthorized();
}

/**
 * Run `send` with the bearer header. On a 401, refresh the session once and retry;
 * if it is still 401 (or the refresh failed), hand over to `onUnauthorized`.
 */
export async function withAuthRetry<T extends { status: number }>(
  send: (headers: Record<string, string>) => Promise<T>,
): Promise<T> {
  const first = await send(await bearer());
  if (first.status !== 401 || !authBridge) return first;
  const token = await refreshOnce();
  if (!token) {
    unauthorized();
    return first;
  }
  const second = await send({ Authorization: `Bearer ${token}` });
  if (second.status === 401) unauthorized();
  return second;
}

// -------------------------------------------------------------------- fetch

interface RequestOptions extends RequestInit {
  timeoutMs?: number;
}

/** fetch with a timeout and auth; network failures and timeouts become ApiErrors. */
async function request(
  path: string,
  { timeoutMs = DEFAULT_TIMEOUT_MS, signal, headers, ...init }: RequestOptions = {},
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    return await withAuthRetry((auth) => {
      if (controller.signal.aborted) throw abortError();
      return fetch(`${API_BASE}${path}`, {
        cache: "no-store",
        ...init,
        headers: { ...(headers as Record<string, string> | undefined), ...auth },
        signal: controller.signal,
      });
    });
  } catch (error) {
    if (timedOut) throw new ApiError("timeout", "The server took too long to respond.");
    if (signal?.aborted || isAbortError(error)) throw abortError();
    throw new ApiError("network", "Couldn't reach Docent's server. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function requestJson(path: string, options: RequestOptions = {}, what = "Request"): Promise<unknown> {
  const res = await request(path, options);
  const text = await res.text().catch(() => "");
  if (!res.ok) throw errorFromResponse(res.status, text, res.headers, what);
  if (!text) return {};
  const json = parseJson(text);
  if (json === undefined) throw new ApiError("http", `${what} returned an unreadable response.`);
  return json;
}

function jsonBody(method: string, body: unknown): RequestOptions {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

const enc = encodeURIComponent;

// ------------------------------------------------------------------- health

/** `GET /health`: true when the API process answers. */
export async function pingHealth(signal?: AbortSignal): Promise<boolean> {
  try {
    const json = asRecord(await requestJson("/health", { timeoutMs: 8000, signal }));
    return json?.status === "ok";
  } catch {
    return false;
  }
}

export type Readiness = "ready" | "starting" | "unknown";

/** `GET /health/ready`: 200 when the database (and Redis, if used) answer, 503 otherwise. */
export async function checkReadiness(signal?: AbortSignal): Promise<Readiness> {
  try {
    const res = await request("/health/ready", { timeoutMs: 8000, signal });
    if (res.ok) return "ready";
    if (res.status === 404) return "ready";
    return "starting";
  } catch {
    return "unknown";
  }
}

// ----------------------------------------------------------------------- me

function toRole(value: unknown): Role {
  return value === "admin" ? "admin" : "member";
}

export async function getMe(signal?: AbortSignal): Promise<Me> {
  const json = asRecord(await requestJson("/me", { signal }, "Loading your account"));
  return {
    user_id: str(json?.user_id) ?? "",
    email: str(json?.email) ?? "",
    role: toRole(json?.role),
    auth_mode: str(json?.auth_mode) ?? "unknown",
  };
}

// ---------------------------------------------------------------- documents

const VERSION_STATUSES: VersionStatus[] = ["queued", "processing", "ready", "failed"];

export function toVersion(value: unknown): DocVersion | null {
  const v = asRecord(value);
  const id = str(v?.version_id);
  if (!v || !id) return null;
  const status = VERSION_STATUSES.includes(v.status as VersionStatus)
    ? (v.status as VersionStatus)
    : "queued";
  return {
    version_id: id,
    version_no: num(v.version_no) ?? 0,
    status,
    error: str(v.error) ?? null,
    original_filename: str(v.original_filename) || "Untitled file",
    file_type: (str(v.file_type) || "").toLowerCase(),
    size_bytes: num(v.size_bytes) ?? 0,
    content_hash: str(v.content_hash) ?? "",
    change_note: str(v.change_note) || null,
    uploaded_by_email: str(v.uploaded_by_email) ?? null,
    created_at: str(v.created_at) ?? "",
    processed_at: str(v.processed_at) ?? null,
    n_parents: num(v.n_parents) ?? null,
    n_children: num(v.n_children) ?? null,
    is_current: v.is_current === true,
  };
}

export function toDocument(value: unknown): LibraryDocument | null {
  const d = asRecord(value);
  const id = str(d?.document_id);
  if (!d || !id) return null;
  const latest = toVersion(d.latest_version);
  return {
    document_id: id,
    library_id: str(d.library_id) ?? "",
    library_name: str(d.library_name) ?? null,
    can_edit: d.can_edit === true,
    title: str(d.title) || latest?.original_filename || "Untitled document",
    file_type: (str(d.file_type) || latest?.file_type || "").toLowerCase(),
    archived: d.archived === true,
    created_at: str(d.created_at) ?? "",
    updated_at: str(d.updated_at) ?? str(d.created_at) ?? "",
    created_by_email: str(d.created_by_email) ?? null,
    current_version: toVersion(d.current_version),
    latest_version: latest,
    version_count: num(d.version_count) ?? 0,
  };
}

function toDocumentDetail(value: unknown): DocumentDetail {
  const doc = toDocument(value);
  if (!doc) throw new ApiError("http", "The server returned an unreadable document.");
  const versions = list(asRecord(value)?.versions)
    .map(toVersion)
    .filter((v): v is DocVersion => v !== null)
    .sort((a, b) => b.version_no - a.version_no);
  return { ...doc, versions };
}

export async function listDocuments({
  libraryId,
  includeArchived = false,
  signal,
}: { libraryId?: string; includeArchived?: boolean; signal?: AbortSignal } = {}): Promise<LibraryDocument[]> {
  const q = new URLSearchParams();
  if (libraryId) q.set("library_id", libraryId);
  if (includeArchived) q.set("include_archived", "true");
  const qs = q.toString();
  const json = asRecord(
    await requestJson(`/documents${qs ? `?${qs}` : ""}`, { signal }, "Loading documents"),
  );
  return list(json?.documents)
    .map(toDocument)
    .filter((d): d is LibraryDocument => d !== null);
}

export async function getDocument(id: string, signal?: AbortSignal): Promise<DocumentDetail> {
  return toDocumentDetail(await requestJson(`/documents/${enc(id)}`, { signal }, "Loading the document"));
}

export async function updateDocument(
  id: string,
  patch: { title?: string; archived?: boolean },
): Promise<LibraryDocument> {
  const doc = toDocument(
    await requestJson(`/documents/${enc(id)}`, jsonBody("PATCH", patch), "Updating the document"),
  );
  if (!doc) throw new ApiError("http", "The server returned an unreadable document.");
  return doc;
}

export async function setCurrentVersion(id: string, versionId: string): Promise<LibraryDocument> {
  const doc = toDocument(
    await requestJson(
      `/documents/${enc(id)}/current`,
      jsonBody("POST", { version_id: versionId }),
      "Switching the version",
    ),
  );
  if (!doc) throw new ApiError("http", "The server returned an unreadable document.");
  return doc;
}

export async function deleteDocument(id: string): Promise<void> {
  await requestJson(`/documents/${enc(id)}`, { method: "DELETE" }, "Deleting the document");
}

export async function deleteVersion(id: string, versionId: string): Promise<void> {
  await requestJson(
    `/documents/${enc(id)}/versions/${enc(versionId)}`,
    { method: "DELETE" },
    "Deleting the version",
  );
}

export async function getDiff(
  id: string,
  from: string,
  to: string,
  signal?: AbortSignal,
): Promise<DiffResult> {
  const json = asRecord(
    await requestJson(
      `/documents/${enc(id)}/diff?from=${enc(from)}&to=${enc(to)}`,
      { signal, timeoutMs: 30_000 },
      "Comparing versions",
    ),
  );
  return {
    from_version_no: num(json?.from_version_no) ?? 0,
    to_version_no: num(json?.to_version_no) ?? 0,
    diff: str(json?.diff) ?? "",
    added: num(json?.added) ?? 0,
    removed: num(json?.removed) ?? 0,
    truncated: json?.truncated === true,
  };
}

/**
 * Download one stored version. The endpoint answers 302 to a short-lived signed
 * Storage URL; fetch follows it (dropping Authorization on the cross-origin hop) and
 * the file is saved from a blob, because a plain link can't carry the bearer token.
 */
export async function downloadVersion(id: string, versionId: string, filename: string): Promise<void> {
  const res = await request(`/documents/${enc(id)}/versions/${enc(versionId)}/download`, {
    timeoutMs: 120_000,
    redirect: "follow",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw errorFromResponse(res.status, text, res.headers, "Downloading");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

// ------------------------------------------------------------------ uploads

function toUploadResult(value: unknown, fallbackName: string): UploadResult {
  const r = asRecord(value);
  const status = r?.status;
  if (status !== "queued" && status !== "duplicate" && status !== "error") {
    return { status: "error", source: fallbackName, error: "The server returned no result for this file." };
  }
  return {
    status,
    source: str(r?.source) || fallbackName,
    document_id: str(r?.document_id),
    version_id: str(r?.version_id),
    version_no: num(r?.version_no),
    error: str(r?.error),
  };
}

export interface UploadCallbacks {
  /** Bytes of the multipart body sent so far. */
  onProgress?: (loaded: number, total: number) => void;
  /** The body has been fully sent; the server is now storing it. */
  onUploaded?: () => void;
  signal?: AbortSignal;
}

interface XhrResult {
  status: number;
  text: string;
  headers: { get(name: string): string | null };
}

/** One XHR POST (fetch has no upload progress). Resolves for any HTTP status. */
function xhrPost(path: string, form: FormData, auth: Record<string, string>, cb: UploadCallbacks) {
  return new Promise<XhrResult>((resolve, reject) => {
    if (cb.signal?.aborted) {
      reject(abortError("Upload cancelled."));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}${path}`);
    xhr.timeout = UPLOAD_TIMEOUT_MS;
    for (const [k, v] of Object.entries(auth)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) cb.onProgress?.(e.loaded, e.total);
    };
    xhr.upload.onload = () => cb.onUploaded?.();
    xhr.onload = () =>
      resolve({
        status: xhr.status,
        text: xhr.responseText,
        headers: { get: (name: string) => xhr.getResponseHeader(name) },
      });
    xhr.onerror = () =>
      reject(new ApiError("network", "The upload failed. Check your connection and try again."));
    xhr.ontimeout = () => reject(new ApiError("timeout", "The server took too long to accept the upload."));
    xhr.onabort = () => reject(abortError("Upload cancelled."));
    cb.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}

/** XHR upload with the same 401 refresh-and-retry as every other call. */
async function uploadForm(path: string, form: FormData, cb: UploadCallbacks, what: string): Promise<unknown> {
  const res = await withAuthRetry((auth) => xhrPost(path, form, auth, cb));
  if (res.status < 200 || res.status >= 300) throw errorFromResponse(res.status, res.text, res.headers, what);
  return parseJson(res.text);
}

/**
 * `POST /documents` (editor or owner of `libraryId`): up to 10 files, each becoming a new document (v1).
 * Resolves with one result per file, in order (202 even if some fail).
 */
export async function uploadDocuments(
  libraryId: string,
  files: File[],
  { changeNote, ...cb }: UploadCallbacks & { changeNote?: string } = {},
): Promise<UploadResult[]> {
  const form = new FormData();
  form.append("library_id", libraryId);
  for (const file of files) form.append("files", file, file.name);
  if (changeNote) form.append("change_note", changeNote);
  const json = asRecord(await uploadForm("/documents", form, cb, "Upload"));
  const raw = list(json?.results);
  return files.map((f, i) => toUploadResult(raw[i], f.name));
}

/** `POST /documents/{id}/versions` (editor or owner): one file as the next version. */
export async function uploadVersion(
  documentId: string,
  file: File,
  { changeNote, ...cb }: UploadCallbacks & { changeNote?: string } = {},
): Promise<UploadResult> {
  const form = new FormData();
  form.append("file", file, file.name);
  if (changeNote?.trim()) form.append("change_note", changeNote.trim());
  const json = await uploadForm(`/documents/${enc(documentId)}/versions`, form, cb, "Upload");
  const result = toUploadResult(json, file.name);
  return { ...result, document_id: result.document_id ?? documentId };
}

// ---------------------------------------------------------------- libraries

const LIBRARY_ROLES: LibraryRole[] = ["owner", "editor", "viewer"];

function toLibraryRole(value: unknown): LibraryRole {
  return LIBRARY_ROLES.includes(value as LibraryRole) ? (value as LibraryRole) : "viewer";
}

export function toLibrary(value: unknown): Library | null {
  const l = asRecord(value);
  const id = str(l?.library_id);
  if (!l || !id) return null;
  const isOwner = l.is_owner === true || l.my_role === "owner";
  return {
    library_id: id,
    name: str(l.name) || "Untitled library",
    description: str(l.description) || null,
    owner_email: str(l.owner_email) ?? null,
    my_role: isOwner ? "owner" : toLibraryRole(l.my_role),
    is_owner: isOwner,
    document_count: num(l.document_count) ?? 0,
    member_count: num(l.member_count) ?? 0,
    size_bytes: num(l.size_bytes) ?? 0,
    created_at: str(l.created_at) ?? "",
    updated_at: str(l.updated_at) ?? str(l.created_at) ?? "",
  };
}

function libraryOrThrow(value: unknown): Library {
  const lib = toLibrary(value);
  if (!lib) throw new ApiError("http", "The server returned an unreadable library.");
  return lib;
}

export async function listLibraries(signal?: AbortSignal): Promise<Library[]> {
  const json = asRecord(await requestJson("/libraries", { signal }, "Loading libraries"));
  return list(json?.libraries)
    .map(toLibrary)
    .filter((l): l is Library => l !== null);
}

export async function createLibrary(input: { name: string; description?: string }): Promise<Library> {
  return libraryOrThrow(await requestJson("/libraries", jsonBody("POST", input), "Creating the library"));
}

export async function updateLibrary(
  id: string,
  patch: { name?: string; description?: string },
): Promise<Library | null> {
  return toLibrary(
    await requestJson(`/libraries/${enc(id)}`, jsonBody("PATCH", patch), "Updating the library"),
  );
}

export async function deleteLibrary(id: string): Promise<void> {
  await requestJson(`/libraries/${enc(id)}`, { method: "DELETE" }, "Deleting the library");
}

function toMember(value: unknown): LibraryMember | null {
  const m = asRecord(value);
  const id = str(m?.user_id);
  if (!m || !id) return null;
  const isOwner = m.is_owner === true || m.role === "owner";
  return {
    user_id: id,
    email: str(m.email) ?? "",
    role: isOwner ? "owner" : toLibraryRole(m.role),
    is_owner: isOwner,
  };
}

export async function listMembers(libraryId: string, signal?: AbortSignal): Promise<LibraryMember[]> {
  const json = asRecord(
    await requestJson(`/libraries/${enc(libraryId)}/members`, { signal }, "Loading members"),
  );
  return list(json?.members)
    .map(toMember)
    .filter((m): m is LibraryMember => m !== null);
}

export async function addMember(libraryId: string, email: string, role: "viewer" | "editor"): Promise<void> {
  await requestJson(
    `/libraries/${enc(libraryId)}/members`,
    jsonBody("POST", { email, role }),
    "Sharing the library",
  );
}

export async function updateMemberRole(
  libraryId: string,
  userId: string,
  role: "viewer" | "editor",
): Promise<void> {
  await requestJson(
    `/libraries/${enc(libraryId)}/members/${enc(userId)}`,
    jsonBody("PATCH", { role }),
    "Changing access",
  );
}

/** The owner removing someone, or a member leaving (their own user id). */
export async function removeMember(libraryId: string, userId: string): Promise<void> {
  await requestJson(
    `/libraries/${enc(libraryId)}/members/${enc(userId)}`,
    { method: "DELETE" },
    "Removing access",
  );
}

export async function getLibraryTree(libraryId: string, signal?: AbortSignal): Promise<LibraryTree> {
  const j = asRecord(
    await requestJson(`/libraries/${enc(libraryId)}/tree`, { signal, timeoutMs: 30_000 }, "Loading the tree"),
  );
  const documents = list(j?.documents).flatMap((value) => {
    const d = asRecord(value);
    const id = str(d?.document_id);
    if (!d || !id) return [];
    return [
      {
        document_id: id,
        title: str(d.title) || "Untitled document",
        file_type: (str(d.file_type) || "").toLowerCase(),
        archived: d.archived === true,
        current_version_no: num(d.current_version_no) ?? null,
        versions: list(d.versions).flatMap((vv) => {
          const v = asRecord(vv);
          const vid = str(v?.version_id);
          if (!v || !vid) return [];
          return [
            {
              version_id: vid,
              version_no: num(v.version_no) ?? 0,
              status: VERSION_STATUSES.includes(v.status as VersionStatus)
                ? (v.status as VersionStatus)
                : ("queued" as VersionStatus),
              is_current: v.is_current === true,
              n_parents: num(v.n_parents) ?? null,
              n_children: num(v.n_children) ?? null,
              created_at: str(v.created_at) ?? "",
            },
          ];
        }),
        sections: list(d.sections).flatMap((ss) => {
          const sec = asRecord(ss);
          if (!sec) return [];
          return [
            { path: strList(sec.path), parents: num(sec.parents) ?? 0, children: num(sec.children) ?? 0 },
          ];
        }),
      },
    ];
  });
  const library = toLibrary(j?.library);
  if (!library) throw new ApiError("http", "The server returned an unreadable tree.");
  return { library, documents };
}

export async function getLibraryMap(
  libraryId: string,
  maxPoints = 1500,
  signal?: AbortSignal,
): Promise<LibraryMap> {
  const j = asRecord(
    await requestJson(
      `/libraries/${enc(libraryId)}/map?max_points=${maxPoints}`,
      { signal, timeoutMs: 60_000 },
      "Loading the map",
    ),
  );
  const clamp = (v: unknown) => Math.max(-1, Math.min(1, num(v) ?? 0));
  return {
    method: str(j?.method) ?? "pca",
    points: list(j?.points).flatMap((pp, i) => {
      const p = asRecord(pp);
      const docId = str(p?.document_id);
      if (!p || !docId || num(p.x) === undefined || num(p.y) === undefined) return [];
      return [
        {
          id: str(p.id) ?? String(i),
          document_id: docId,
          title: str(p.title) || "Untitled document",
          version_no: num(p.version_no) ?? null,
          section: str(p.section) || null,
          snippet: (str(p.snippet) ?? "").slice(0, 160),
          x: clamp(p.x),
          y: clamp(p.y),
          z: clamp(p.z),
        },
      ];
    }),
    documents: list(j?.documents).flatMap((dd) => {
      const d = asRecord(dd);
      const id = str(d?.document_id);
      return d && id ? [{ document_id: id, title: str(d.title) || "Untitled document" }] : [];
    }),
  };
}

function toAuditItems(value: unknown): AuditItem[] {
  return list(value).flatMap((v): AuditItem[] => {
    const a = asRecord(v);
    if (!a) return [];
    return [
      {
        created_at: str(a.created_at) ?? "",
        actor_email: str(a.actor_email) ?? null,
        action: str(a.action) ?? "unknown",
        document_id: str(a.document_id) ?? null,
        document_title: str(a.document_title) ?? null,
        version_no: num(a.version_no) ?? null,
        details: a.details ?? null,
      },
    ];
  });
}

export async function getLibraryActivity(libraryId: string, signal?: AbortSignal): Promise<AuditItem[]> {
  const j = asRecord(
    await requestJson(`/libraries/${enc(libraryId)}/activity`, { signal }, "Loading activity"),
  );
  return toAuditItems(j?.items);
}

// ------------------------------------------------------------ conversations

function toSummary(value: unknown): ConversationSummary | null {
  const c = asRecord(value);
  const id = str(c?.id);
  if (!c || !id) return null;
  return {
    id,
    title: str(c.title) || "Untitled conversation",
    created_at: str(c.created_at) ?? "",
    updated_at: str(c.updated_at) ?? str(c.created_at) ?? "",
    message_count: num(c.message_count) ?? 0,
    library_ids: strList(c.library_ids),
    document_ids: strList(c.document_ids),
    share_id: str(c.share_id) ?? null,
  };
}

function toServerMessage(value: unknown): ServerMessage | null {
  const m = asRecord(value);
  const id = str(m?.id);
  if (!m || !id || (m.role !== "user" && m.role !== "assistant")) return null;
  const status = m.status === "stopped" || m.status === "error" ? m.status : "complete";
  return {
    id,
    role: m.role,
    content: str(m.content) ?? "",
    citations: list(m.citations)
      .map((c, i) => toCitation(c, i))
      .filter((c): c is Citation => c !== null),
    metrics: toMetrics(m.metrics),
    status,
    error: str(m.error) ?? null,
    created_at: str(m.created_at) ?? "",
  };
}

export async function listConversations({
  limit = 50,
  before,
  signal,
}: { limit?: number; before?: string; signal?: AbortSignal } = {}): Promise<ConversationSummary[]> {
  const q = new URLSearchParams({ limit: String(limit) });
  if (before) q.set("before", before);
  const json = asRecord(await requestJson(`/conversations?${q}`, { signal }, "Loading conversations"));
  return list(json?.conversations)
    .map(toSummary)
    .filter((c): c is ConversationSummary => c !== null);
}

export async function getConversation(id: string, signal?: AbortSignal): Promise<ConversationDetail> {
  const json = asRecord(
    await requestJson(`/conversations/${enc(id)}`, { signal }, "Loading the conversation"),
  );
  return {
    id: str(json?.id) ?? id,
    title: str(json?.title) || "Untitled conversation",
    created_at: str(json?.created_at) ?? "",
    updated_at: str(json?.updated_at) ?? "",
    messages: list(json?.messages)
      .map(toServerMessage)
      .filter((m): m is ServerMessage => m !== null),
    library_ids: strList(json?.library_ids),
    document_ids: strList(json?.document_ids),
    share_id: str(json?.share_id) ?? null,
  };
}

export async function renameConversation(id: string, title: string): Promise<void> {
  await requestJson(`/conversations/${enc(id)}`, jsonBody("PATCH", { title }), "Renaming");
}

export async function updateConversationScope(
  id: string,
  scope: { library_ids: string[]; document_ids: string[] },
): Promise<void> {
  await requestJson(`/conversations/${enc(id)}`, jsonBody("PATCH", scope), "Updating the chat's scope");
}

/** `POST /conversations/{id}/share` (idempotent). */
export async function shareConversation(id: string): Promise<{ share_id: string; url_path: string }> {
  const j = asRecord(
    await requestJson(`/conversations/${enc(id)}/share`, { method: "POST" }, "Creating the link"),
  );
  const shareId = str(j?.share_id) ?? "";
  return { share_id: shareId, url_path: str(j?.url_path) || `/share/${shareId}` };
}

export async function revokeShare(id: string): Promise<void> {
  await requestJson(`/conversations/${enc(id)}/share`, { method: "DELETE" }, "Revoking the link");
}

export async function getSharedConversation(
  shareId: string,
  signal?: AbortSignal,
): Promise<SharedConversation> {
  const j = asRecord(await requestJson(`/shared/${enc(shareId)}`, { signal }, "Loading the shared chat"));
  return {
    title: str(j?.title) || "Shared conversation",
    owner_email: str(j?.owner_email) ?? null,
    created_at: str(j?.created_at) ?? "",
    messages: list(j?.messages)
      .map(toServerMessage)
      .filter((m): m is ServerMessage => m !== null),
  };
}

export async function deleteConversation(id: string): Promise<void> {
  await requestJson(`/conversations/${enc(id)}`, { method: "DELETE" }, "Deleting the conversation");
}

export async function deleteAllConversations(): Promise<void> {
  await requestJson("/conversations", { method: "DELETE" }, "Deleting conversations");
}

// --------------------------------------------------------------------- chat

/** `index` is always sent by the backend; the position fallback only guards old payloads. */
export function toCitation(value: unknown, position: number): Citation | null {
  const c = asRecord(value);
  if (!c) return null;
  const page = c.page;
  const index = num(c.index);
  return {
    source: str(c.source) ?? null,
    document_id: str(c.document_id) ?? null,
    file_type: str(c.file_type) ?? null,
    snippet: str(c.snippet) ?? "",
    index: index !== undefined && index > 0 ? Math.round(index) : position + 1,
    title: str(c.title) ?? null,
    version_id: str(c.version_id) ?? null,
    version_no: num(c.version_no) ?? null,
    // Missing means an older payload: treat it as current rather than warn wrongly.
    is_current_version: c.is_current_version !== false,
    page: typeof page === "number" || typeof page === "string" ? page : null,
    section: str(c.section) ?? null,
    chunk_index: num(c.chunk_index) ?? null,
    score: num(c.score) ?? null,
  };
}

function toMetrics(value: unknown): ChatMetrics | null {
  const m = asRecord(value);
  if (!m) return null;
  return {
    total_ms: num(m.total_ms) ?? 0,
    retrieval_ms: num(m.retrieval_ms) ?? 0,
    generation_ms: num(m.generation_ms) ?? 0,
    ttft_ms: num(m.ttft_ms) ?? null,
    condense_ms: num(m.condense_ms) ?? null,
    n_context_docs: num(m.n_context_docs) ?? 0,
    answer_chars: num(m.answer_chars) ?? 0,
    retrieval_mode: str(m.retrieval_mode) ?? "unknown",
    rerank: m.rerank === true,
    model: str(m.model) ?? "unknown",
  };
}

/** Validate one parsed NDJSON value. Unknown event types are ignored (null). */
export function toChatEvent(value: unknown): ChatEvent | null {
  const e = asRecord(value);
  switch (e?.type) {
    case "meta": {
      const conversationId = str(e.conversation_id);
      if (!conversationId) return null;
      return {
        type: "meta",
        conversation_id: conversationId,
        user_message_id: str(e.user_message_id) ?? "",
        assistant_message_id: str(e.assistant_message_id) ?? "",
        created_conversation: e.created_conversation === true,
      };
    }
    case "token":
      return typeof e.content === "string" ? { type: "token", content: e.content } : null;
    case "sources":
      return Array.isArray(e.sources)
        ? {
            type: "sources",
            sources: e.sources.map((s, i) => toCitation(s, i)).filter((c): c is Citation => c !== null),
          }
        : null;
    case "metrics": {
      const metrics = toMetrics(e.metrics);
      return metrics ? { type: "metrics", metrics } : null;
    }
    case "done":
      return { type: "done" };
    case "error":
      return {
        type: "error",
        message: str(e.message) || "Something went wrong while answering.",
        retry_after: num(e.retry_after),
        request_id: str(e.request_id),
      };
    default:
      return null;
  }
}

export interface StreamChatOptions {
  question: string;
  k: number | null;
  /** Omit to start a new conversation (the `meta` event carries its id). */
  conversationId?: string;
  /** Replace this assistant message's answer instead of adding a new turn. */
  regenerateMessageId?: string;
  /** Scope: sets it on a new conversation, updates it on an existing one. */
  libraryIds?: string[];
  documentIds?: string[];
  signal?: AbortSignal;
  onEvent: (event: ChatEvent) => void;
  /** Called with the X-Request-ID once the response headers arrive. */
  onResponse?: (requestId: string | undefined) => void;
  idleTimeoutMs?: number;
}

/**
 * Stream an answer from `POST /chat` (NDJSON). Resolves when the stream ends; throws
 * an ApiError for HTTP errors, network failures and stalls, or an AbortError when
 * `signal` aborts.
 */
export async function streamChat({
  question,
  k,
  conversationId,
  regenerateMessageId,
  libraryIds,
  documentIds,
  signal,
  onEvent,
  onResponse,
  idleTimeoutMs = CHAT_IDLE_TIMEOUT_MS,
}: StreamChatOptions): Promise<{ requestId?: string }> {
  const controller = new AbortController();
  let stalled = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const armIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, idleTimeoutMs);
  };
  const onAbort = () => controller.abort();
  if (signal?.aborted) throw abortError();
  signal?.addEventListener("abort", onAbort, { once: true });

  const body: Record<string, unknown> = { question, k };
  if (conversationId) body.conversation_id = conversationId;
  if (regenerateMessageId) body.regenerate_message_id = regenerateMessageId;
  if (libraryIds && libraryIds.length > 0) body.library_ids = libraryIds;
  if (documentIds && documentIds.length > 0) body.document_ids = documentIds;
  const payload = JSON.stringify(body);

  let requestId: string | undefined;
  try {
    armIdle();
    let res: Response;
    try {
      res = await withAuthRetry((auth) => {
        if (controller.signal.aborted) throw abortError();
        return fetch(`${API_BASE}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/x-ndjson", ...auth },
          body: payload,
          signal: controller.signal,
          cache: "no-store",
        });
      });
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (stalled) throw new ApiError("timeout", "The server took too long to start answering.");
      if (isAbortError(error)) throw abortError();
      throw new ApiError("network", "Couldn't reach Docent's server. Check your connection and try again.");
    }

    requestId = res.headers.get("x-request-id") ?? undefined;
    onResponse?.(requestId);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw errorFromResponse(res.status, text, res.headers, "Asking");
    }
    if (!res.body) throw new ApiError("stream", "The server sent an empty response.", { requestId });

    try {
      await readNdjsonStream(res.body, {
        onChunk: armIdle,
        onValue: (value) => {
          const event = toChatEvent(value);
          if (event) onEvent(event);
        },
      });
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (stalled) {
        throw new ApiError("timeout", "The answer stalled: the server stopped sending data.", { requestId });
      }
      if (error instanceof ApiError) throw error;
      throw new ApiError("stream", "The connection dropped while the answer was streaming.", { requestId });
    }
    return { requestId };
  } finally {
    clearTimeout(idleTimer);
    signal?.removeEventListener("abort", onAbort);
  }
}

// ----------------------------------------------------------------- insights

function toMetricItem(value: unknown): MetricItem | null {
  const m = asRecord(value);
  if (!m) return null;
  return {
    created_at: str(m.created_at) ?? "",
    total_ms: num(m.total_ms) ?? 0,
    retrieval_ms: num(m.retrieval_ms) ?? 0,
    generation_ms: num(m.generation_ms) ?? 0,
    ttft_ms: num(m.ttft_ms) ?? null,
    condense_ms: num(m.condense_ms) ?? null,
    n_context_docs: num(m.n_context_docs) ?? 0,
    retrieval_mode: str(m.retrieval_mode) ?? "unknown",
    rerank: m.rerank === true,
    model: str(m.model) ?? "unknown",
    user_email: str(m.user_email),
  };
}

export async function getMetrics({
  scope = "own",
  limit,
  signal,
}: { scope?: "own" | "all"; limit?: number; signal?: AbortSignal } = {}): Promise<MetricItem[]> {
  const path = scope === "all" ? `/admin/metrics?limit=${limit ?? 500}` : `/metrics?limit=${limit ?? 200}`;
  const json = asRecord(await requestJson(path, { signal }, "Loading metrics"));
  return list(json?.items)
    .map(toMetricItem)
    .filter((m): m is MetricItem => m !== null);
}

// -------------------------------------------------------------------- admin

export async function getAdminStats(signal?: AbortSignal): Promise<AdminStats> {
  const j = asRecord(await requestJson("/admin/stats", { signal }, "Loading stats"));
  return {
    libraries: num(j?.libraries) ?? 0,
    storage_bytes: num(j?.storage_bytes) ?? 0,
    users: num(j?.users) ?? 0,
    admins: num(j?.admins) ?? 0,
    documents: num(j?.documents) ?? 0,
    versions: num(j?.versions) ?? 0,
    conversations: num(j?.conversations) ?? 0,
    questions_today: num(j?.questions_today) ?? 0,
    questions_7d: num(j?.questions_7d) ?? 0,
  };
}

function toAdminUser(value: unknown): AdminUser | null {
  const u = asRecord(value);
  const id = str(u?.user_id);
  if (!u || !id) return null;
  return {
    user_id: id,
    email: str(u.email) ?? "",
    role: toRole(u.role),
    created_at: str(u.created_at) ?? null,
    last_sign_in_at: str(u.last_sign_in_at) ?? null,
    last_seen_at: str(u.last_seen_at) ?? null,
    library_count: num(u.library_count) ?? 0,
    document_count: num(u.document_count) ?? 0,
    storage_bytes: num(u.storage_bytes) ?? 0,
  };
}

export async function listUsers(signal?: AbortSignal): Promise<AdminUser[]> {
  const json = asRecord(await requestJson("/admin/users", { signal }, "Loading users"));
  return list(json?.users)
    .map(toAdminUser)
    .filter((u): u is AdminUser => u !== null);
}

export async function createUser(input: {
  email: string;
  role: Role;
  password?: string;
}): Promise<CreatedUser> {
  const body: Record<string, unknown> = { email: input.email, role: input.role };
  if (input.password) body.password = input.password;
  const j = asRecord(await requestJson("/admin/users", jsonBody("POST", body), "Adding the user"));
  return {
    user_id: str(j?.user_id) ?? "",
    email: str(j?.email) ?? input.email,
    role: toRole(j?.role ?? input.role),
    invite_link: str(j?.invite_link),
  };
}

export async function updateUserRole(userId: string, role: Role): Promise<void> {
  await requestJson(`/admin/users/${enc(userId)}`, jsonBody("PATCH", { role }), "Changing the role");
}

export async function deleteUser(userId: string): Promise<void> {
  await requestJson(`/admin/users/${enc(userId)}`, { method: "DELETE" }, "Deleting the user");
}

export async function getAudit(limit = 100, signal?: AbortSignal): Promise<AuditItem[]> {
  const json = asRecord(await requestJson(`/admin/audit?limit=${limit}`, { signal }, "Loading activity"));
  return toAuditItems(json?.items);
}
