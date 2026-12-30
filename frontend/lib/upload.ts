/**
 * Client-side upload rules, mirroring the backend (src/rag/api/main.py, config.py):
 * supported extensions, 25 MB per file, at most 10 files per request.
 * The server re-validates everything; this only gives faster, clearer feedback.
 */

export const ACCEPTED_EXTENSIONS = [".pdf", ".docx", ".pptx", ".html", ".htm", ".md"] as const;
export const MAX_FILE_MB = 25;
export const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;
export const MAX_FILES_PER_BATCH = 10;

/** For `<input accept>` and react-dropzone (extensions plus the usual MIME types). */
export const ACCEPT_ATTRIBUTE = ACCEPTED_EXTENSIONS.join(",");
export const DROPZONE_ACCEPT: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
  "text/html": [".html", ".htm"],
  "text/markdown": [".md"],
};

/** Human-readable list for help text: "PDF, DOCX, PPTX, HTML, Markdown". */
export const FORMATS_LABEL = "PDF, DOCX, PPTX, HTML, Markdown";

export interface FileLike {
  name: string;
  size: number;
}

export function fileExtension(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

export type ValidationResult = { ok: true } | { ok: false; reason: string };

export function validateFile(file: FileLike): ValidationResult {
  const ext = fileExtension(file.name);
  if (!ext || !(ACCEPTED_EXTENSIONS as readonly string[]).includes(ext)) {
    return { ok: false, reason: `Unsupported file type${ext ? ` (${ext})` : ""}. Use ${FORMATS_LABEL}.` };
  }
  if (file.size === 0) return { ok: false, reason: "The file is empty." };
  if (file.size > MAX_FILE_BYTES) {
    return { ok: false, reason: `Too large (${formatBytes(file.size)}). The limit is ${MAX_FILE_MB} MB.` };
  }
  return { ok: true };
}

export function splitIntoBatches<T>(items: readonly T[], size = MAX_FILES_PER_BATCH): T[][] {
  if (size < 1) throw new Error("Batch size must be at least 1");
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches;
}

export interface UploadPlan<T extends FileLike> {
  accepted: T[];
  rejected: { file: T; reason: string }[];
  batches: T[][];
}

/** Validate a selection and split the valid files into request-sized batches. */
export function planUpload<T extends FileLike>(
  files: readonly T[],
  batchSize = MAX_FILES_PER_BATCH,
): UploadPlan<T> {
  const accepted: T[] = [];
  const rejected: { file: T; reason: string }[] = [];
  for (const file of files) {
    const result = validateFile(file);
    if (result.ok) accepted.push(file);
    else rejected.push({ file, reason: result.reason });
  }
  return { accepted, rejected, batches: splitIntoBatches(accepted, batchSize) };
}

/**
 * Per-file progress inside one multipart request. Parts are sent in order, so the
 * body bytes sent so far map onto files cumulatively (multipart overhead is spread
 * proportionally, which is close enough for a progress bar).
 */
export function distributeProgress(sizes: readonly number[], loaded: number, total: number): number[] {
  const sum = sizes.reduce((a, b) => a + b, 0);
  if (sum <= 0 || total <= 0) return sizes.map(() => 0);
  const sentPayload = (Math.min(loaded, total) / total) * sum;
  let offset = 0;
  return sizes.map((size) => {
    const p =
      size > 0 ? Math.min(1, Math.max(0, (sentPayload - offset) / size)) : sentPayload >= offset ? 1 : 0;
    offset += size;
    return p;
  });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
