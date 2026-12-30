import { isVersionPending } from "./polling";
import type { DocVersion, LibraryDocument } from "./types";

/**
 * What a document's row says about it:
 * - processing: v1 is still queued/processing (not searchable yet)
 * - failed: v1 failed (never searchable)
 * - updating: a newer version is processing; the current one keeps serving
 * - update_failed: the newest upload failed; the current one keeps serving
 * - ready / archived
 */
export type DocState = "ready" | "processing" | "failed" | "updating" | "update_failed" | "archived";

export function docState(
  doc: Pick<LibraryDocument, "archived" | "current_version" | "latest_version">,
): DocState {
  if (doc.archived) return "archived";
  const current = doc.current_version;
  const latest = doc.latest_version;
  if (!current) {
    if (latest?.status === "failed") return "failed";
    return "processing";
  }
  if (latest && latest.version_no > current.version_no) {
    if (isVersionPending(latest.status)) return "updating";
    if (latest.status === "failed") return "update_failed";
  }
  return "ready";
}

export const DOC_STATE_LABEL: Record<DocState, string> = {
  ready: "Ready",
  processing: "Processing",
  failed: "Failed",
  updating: "Updating",
  update_failed: "Update failed",
  archived: "Archived",
};

/** Rolling back = making an older version current. */
export function isRollback(
  target: Pick<DocVersion, "version_no">,
  current: Pick<DocVersion, "version_no"> | null,
) {
  return current !== null && target.version_no < current.version_no;
}

/** Versions that can be compared (anything with extracted text). */
export function comparableVersions(versions: readonly DocVersion[]): DocVersion[] {
  return versions.filter((v) => v.status === "ready");
}

/** Default compare pair: the version before current -> current (or the two newest ready). */
export function defaultComparePair(versions: readonly DocVersion[]): { from: string; to: string } | null {
  const ready = comparableVersions(versions).sort((a, b) => b.version_no - a.version_no);
  if (ready.length < 2) return null;
  const current = ready.find((v) => v.is_current) ?? ready[0];
  const older = ready.find((v) => v.version_no < current.version_no);
  if (older) return { from: older.version_id, to: current.version_id };
  return { from: ready[1].version_id, to: ready[0].version_id };
}
