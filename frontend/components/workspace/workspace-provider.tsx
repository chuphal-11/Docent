"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { toast } from "sonner";

import {
  ApiError,
  checkReadiness,
  getDocument,
  isAbortError,
  listDocuments,
  listLibraries,
  pingHealth,
  uploadDocuments,
  uploadVersion,
  type Readiness,
} from "@/lib/api";
import { createId } from "@/lib/conversations";
import { plural } from "@/lib/format";
import { createPoller, isVersionPending, versionsKey, type Poller } from "@/lib/polling";
import { canEditLibrary, defaultUploadLibrary } from "@/lib/roles";
import type { DocumentDetail, Library, LibraryDocument, UploadResult, VersionStatus } from "@/lib/types";
import { ACCEPT_ATTRIBUTE, distributeProgress, planUpload, validateFile } from "@/lib/upload";

import { documentHref, libraryIdFromPath } from "./routes";
import { useSession } from "./session-provider";
import { useUI } from "./ui-provider";

/**
 * Server-side workspace state: the libraries the user can open, every accessible
 * document, backend health and the upload queue (with live processing status per
 * uploaded version). Who may upload where comes from each library's `my_role`.
 */

const HEALTH_INTERVAL_MS = 30_000;
const STARTING_INTERVAL_MS = 5_000;

export type BackendStatus = "checking" | "online" | "starting" | "offline";

export interface HealthState {
  status: BackendStatus;
  readiness: Readiness | null;
  checkedAt: number | null;
}

export type DocumentsStatus = "loading" | "ready" | "error";

/**
 * queued (waiting to send) -> uploading -> processing (stored; the worker is
 * reading and indexing it) -> ready | duplicate | error.
 */
export type UploadStatus = "queued" | "uploading" | "processing" | "ready" | "duplicate" | "error";

export interface UploadItem {
  id: string;
  batchId: string;
  /** "document": a new document (v1). "version": the next version of `documentId`. */
  kind: "document" | "version";
  /** Target library (new documents). */
  libraryId?: string;
  name: string;
  size: number;
  status: UploadStatus;
  /** 0..1 while uploading. */
  progress: number;
  /** Server-side version status while processing. */
  serverStatus?: VersionStatus;
  /** Error text, or the reason a file was rejected before upload. */
  message?: string;
  documentId?: string;
  versionId?: string;
  versionNo?: number;
  /** Passages indexed, once ready. */
  chunks?: number;
  /** True for files rejected by client-side validation (never sent). */
  rejected?: boolean;
}

interface WorkspaceContextValue {
  /** Libraries the user can open: owned first, then shared. */
  libraries: Library[];
  librariesStatus: DocumentsStatus;
  librariesError: string | null;
  refreshLibraries: () => Promise<void>;
  upsertLibrary: (library: Library) => void;
  removeLibrary: (id: string) => void;
  libraryById: (id: string | null | undefined) => Library | null;

  /** Active (non-archived) documents, including ones whose v1 is still processing. */
  documents: LibraryDocument[];
  /** Documents with a ready current version: what retrieval searches. */
  searchableDocuments: LibraryDocument[];
  documentsStatus: DocumentsStatus;
  documentsError: string | null;
  refreshDocuments: () => Promise<void>;
  /** Replace or add one document after a change made elsewhere (detail page). */
  upsertDocument: (doc: LibraryDocument) => void;
  removeDocument: (id: string) => void;
  /** The current version number of a library document, if known. */
  currentVersionNo: (documentId: string | null | undefined) => number | null;
  /** Link to an accessible document's page, or null (unknown / no access). */
  hrefForDocument: (documentId: string | null | undefined) => string | null;

  health: HealthState;
  checkHealth: () => Promise<void>;

  /**
   * Where new files go: the open library when the user can edit it, else their own
   * (or first editable) library. Null when they can edit none.
   */
  uploadTarget: Library | null;
  canUpload: boolean;
  uploads: UploadItem[];
  /** Upload new documents to `libraryId` (default: `uploadTarget`). */
  uploadFiles: (files: readonly File[], libraryId?: string) => void;
  uploadNewVersion: (documentId: string, file: File, changeNote?: string) => string | null;
  openFilePicker: () => void;
  dismissUpload: (id: string) => void;
  clearFinishedUploads: () => void;
  cancelUploads: () => void;
  uploading: boolean;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used inside <WorkspaceProvider>");
  return ctx;
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof ApiError || error instanceof Error) return error.message || fallback;
  return fallback;
}

export const FINISHED_UPLOADS: UploadStatus[] = ["ready", "duplicate", "error"];
const PENDING_UPLOADS: UploadStatus[] = ["queued", "uploading", "processing"];

type QueueEntry =
  | { kind: "document"; batchId: string; files: File[]; ids: string[]; libraryId: string }
  | {
      kind: "version";
      batchId: string;
      files: [File];
      ids: [string];
      documentId: string;
      changeNote?: string;
    };

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { announce } = useUI();
  const { status: sessionStatus } = useSession();
  const pathname = usePathname();

  const [libraries, setLibraries] = useState<Library[]>([]);
  const [librariesStatus, setLibrariesStatus] = useState<DocumentsStatus>("loading");
  const [librariesError, setLibrariesError] = useState<string | null>(null);
  const libsRequest = useRef<AbortController | null>(null);

  const [documents, setDocuments] = useState<LibraryDocument[]>([]);
  const [documentsStatus, setDocumentsStatus] = useState<DocumentsStatus>("loading");
  const [documentsError, setDocumentsError] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthState>({ status: "checking", readiness: null, checkedAt: null });
  const [uploads, setUploads] = useState<UploadItem[]>([]);

  const docsRequest = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadsRef = useRef(uploads);
  uploadsRef.current = uploads;

  // ------------------------------------------------------------- libraries

  const refreshLibraries = useCallback(async () => {
    libsRequest.current?.abort();
    const controller = new AbortController();
    libsRequest.current = controller;
    try {
      const libs = await listLibraries(controller.signal);
      if (controller.signal.aborted) return;
      setLibraries(libs);
      setLibrariesStatus("ready");
      setLibrariesError(null);
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted) return;
      setLibrariesStatus("error");
      setLibrariesError(errorText(error, "Couldn't load your libraries."));
    }
  }, []);

  const upsertLibrary = useCallback((library: Library) => {
    setLibraries((prev) => {
      const i = prev.findIndex((l) => l.library_id === library.library_id);
      if (i === -1) return library.is_owner ? [library, ...prev] : [...prev, library];
      const next = [...prev];
      next[i] = library;
      return next;
    });
  }, []);

  const removeLibrary = useCallback((id: string) => {
    setLibraries((prev) => prev.filter((l) => l.library_id !== id));
    setDocuments((prev) => prev.filter((d) => d.library_id !== id));
  }, []);

  const libraryMap = useMemo(() => new Map(libraries.map((l) => [l.library_id, l])), [libraries]);
  const libraryById = useCallback(
    (id: string | null | undefined) => (id ? (libraryMap.get(id) ?? null) : null),
    [libraryMap],
  );

  const openLibraryId = libraryIdFromPath(pathname);
  const uploadTarget = useMemo(() => {
    const open = openLibraryId ? libraryMap.get(openLibraryId) : undefined;
    if (open && canEditLibrary(open.my_role)) return open;
    return defaultUploadLibrary(libraries);
  }, [libraries, libraryMap, openLibraryId]);
  const canUpload = uploadTarget !== null;

  // ------------------------------------------------------------- documents

  const refreshDocuments = useCallback(async () => {
    docsRequest.current?.abort();
    const controller = new AbortController();
    docsRequest.current = controller;
    try {
      const docs = await listDocuments({ signal: controller.signal });
      if (controller.signal.aborted) return;
      setDocuments(docs);
      setDocumentsStatus("ready");
      setDocumentsError(null);
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted) return;
      setDocumentsStatus("error");
      setDocumentsError(errorText(error, "Couldn't load the library."));
    }
  }, []);

  const upsertDocument = useCallback((doc: LibraryDocument) => {
    setDocuments((prev) => {
      if (doc.archived) return prev.filter((d) => d.document_id !== doc.document_id);
      const i = prev.findIndex((d) => d.document_id === doc.document_id);
      if (i === -1) return [doc, ...prev];
      const next = [...prev];
      // Keep only the summary fields (a DocumentDetail carries its versions too).
      const { versions: _versions, ...summary } = doc as DocumentDetail;
      void _versions;
      next[i] = summary;
      return next;
    });
  }, []);

  const removeDocument = useCallback((id: string) => {
    setDocuments((prev) => prev.filter((d) => d.document_id !== id));
  }, []);

  const searchableDocuments = useMemo(
    () => documents.filter((d) => !d.archived && d.current_version !== null),
    [documents],
  );

  const versionByDoc = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of documents) if (d.current_version) m.set(d.document_id, d.current_version.version_no);
    return m;
  }, [documents]);

  const libraryByDoc = useMemo(
    () => new Map(documents.map((d) => [d.document_id, d.library_id])),
    [documents],
  );
  const hrefForDocument = useCallback(
    (documentId: string | null | undefined) => {
      const lib = documentId ? libraryByDoc.get(documentId) : undefined;
      return documentId && lib ? documentHref(lib, documentId) : null;
    },
    [libraryByDoc],
  );

  const currentVersionNo = useCallback(
    (documentId: string | null | undefined) => (documentId ? (versionByDoc.get(documentId) ?? null) : null),
    [versionByDoc],
  );

  // ---------------------------------------------------------------- health

  const checkHealth = useCallback(async () => {
    const alive = await pingHealth();
    if (!alive) {
      setHealth({ status: "offline", readiness: null, checkedAt: Date.now() });
      return;
    }
    const readiness = await checkReadiness();
    setHealth({
      status: readiness === "starting" ? "starting" : "online",
      readiness,
      checkedAt: Date.now(),
    });
  }, []);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  // Wait for /me: the first request bootstraps the profile and the user's "My library".
  useEffect(() => {
    if (sessionStatus !== "ready") return;
    void refreshLibraries();
    void refreshDocuments();
    return () => {
      docsRequest.current?.abort();
      libsRequest.current?.abort();
    };
  }, [sessionStatus, refreshDocuments, refreshLibraries]);

  // Poll every 30 s (5 s while not ready), and on focus / reconnect.
  useEffect(() => {
    const interval = health.status === "starting" ? STARTING_INTERVAL_MS : HEALTH_INTERVAL_MS;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void checkHealth();
    }, interval);
    return () => clearInterval(timer);
  }, [health.status, checkHealth]);

  useEffect(() => {
    const onFocus = () => void checkHealth();
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onFocus);
    };
  }, [checkHealth]);

  // Coming back online (or finishing start-up): reload the library if it failed.
  const prevStatus = useRef<BackendStatus>(health.status);
  useEffect(() => {
    const prev = prevStatus.current;
    prevStatus.current = health.status;
    if (health.status === "online" && prev !== "online" && prev !== "checking") {
      void refreshLibraries();
      void refreshDocuments();
    }
  }, [health.status, refreshDocuments, refreshLibraries]);

  // ------------------------------------------------------ status polling

  const pollers = useRef(new Map<string, Poller>());

  const patchItems = useCallback(
    (ids: readonly string[], patch: (item: UploadItem, i: number) => UploadItem) => {
      setUploads((prev) =>
        prev.map((item) => (ids.includes(item.id) ? patch(item, ids.indexOf(item.id)) : item)),
      );
    },
    [],
  );

  /** Items of this document still waiting for the worker. */
  const waitingFor = useCallback(
    (documentId: string) =>
      uploadsRef.current.filter(
        (u) => u.documentId === documentId && u.status === "processing" && u.versionId,
      ),
    [],
  );

  const applyDetail = useCallback(
    (detail: DocumentDetail) => {
      const waiting = waitingFor(detail.document_id);
      // Count settled versions here, synchronously: React runs the setUploads
      // updater below later (during render), so a counter mutated inside it
      // would still read 0 at the check after it.
      const settled = waiting.filter((u) => {
        const v = detail.versions.find((x) => x.version_id === u.versionId);
        return v?.status === "ready" || v?.status === "failed";
      }).length;
      setUploads((prev) =>
        prev.map((item) => {
          if (item.documentId !== detail.document_id || item.status !== "processing") return item;
          const v = detail.versions.find((x) => x.version_id === item.versionId);
          if (!v) return item;
          if (v.status === "ready") {
            return { ...item, status: "ready", serverStatus: v.status, chunks: v.n_children ?? undefined };
          }
          if (v.status === "failed") {
            return {
              ...item,
              status: "error",
              serverStatus: v.status,
              message: v.error || "Processing failed. The previous version is still in use.",
            };
          }
          return { ...item, serverStatus: v.status };
        }),
      );
      if (settled > 0 || waiting.length === 0) {
        upsertDocument(detail);
        void refreshDocuments();
        // Library cards and the sidebar show document counts and sizes.
        void refreshLibraries();
      }
    },
    [refreshDocuments, refreshLibraries, upsertDocument, waitingFor],
  );

  const watchDocument = useCallback(
    (documentId: string) => {
      if (pollers.current.has(documentId)) return;
      const poller = createPoller<DocumentDetail>({
        fetch: (signal) => getDocument(documentId, signal),
        onUpdate: applyDetail,
        isDone: (detail) => {
          const ids = new Set(waitingFor(documentId).map((u) => u.versionId));
          return !detail.versions.some((v) => ids.has(v.version_id) && isVersionPending(v.status));
        },
        key: (detail) => versionsKey(detail.versions),
        onError: (error) => {
          if (error instanceof ApiError && error.kind === "not_found") {
            pollers.current.get(documentId)?.stop();
            setUploads((prev) =>
              prev.map((u) =>
                u.documentId === documentId && u.status === "processing"
                  ? { ...u, status: "error", message: "The document was deleted while processing." }
                  : u,
              ),
            );
          }
        },
      });
      pollers.current.set(documentId, poller);
      poller.start();
      // Forget finished pollers so a later upload can watch the same document again.
      const sweep = setInterval(() => {
        if (!poller.running) {
          pollers.current.delete(documentId);
          clearInterval(sweep);
        }
      }, 1000);
    },
    [applyDetail, waitingFor],
  );

  useEffect(() => {
    const map = pollers.current;
    return () => {
      map.forEach((p) => p.stop());
      map.clear();
    };
  }, []);

  // ---------------------------------------------------------------- upload

  const queue = useRef<QueueEntry[]>([]);
  const running = useRef(false);
  const uploadAbort = useRef<AbortController | null>(null);

  const resultPatch = useCallback((item: UploadItem, r: UploadResult | undefined): UploadItem => {
    if (!r) return { ...item, status: "error", message: "The server returned no result for this file." };
    if (r.status === "queued") {
      return {
        ...item,
        status: "processing",
        serverStatus: "queued",
        progress: 1,
        documentId: r.document_id,
        versionId: r.version_id,
        versionNo: r.version_no,
      };
    }
    if (r.status === "duplicate") {
      return { ...item, status: "duplicate", progress: 1, documentId: r.document_id };
    }
    return { ...item, status: "error", message: r.error || "Couldn't add this file." };
  }, []);

  const pump = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      while (queue.current.length > 0) {
        const batch = queue.current.shift()!;
        const controller = new AbortController();
        uploadAbort.current = controller;
        const sizes = batch.files.map((f) => f.size);
        patchItems(batch.ids, (item) => ({ ...item, status: "uploading", progress: 0 }));
        const callbacks = {
          signal: controller.signal,
          onProgress: (loaded: number, total: number) => {
            const parts = distributeProgress(sizes, loaded, total);
            patchItems(batch.ids, (item, i) =>
              item.status === "uploading" ? { ...item, progress: parts[i] ?? 0 } : item,
            );
          },
        };
        try {
          const results =
            batch.kind === "document"
              ? await uploadDocuments(batch.libraryId, batch.files, callbacks)
              : [
                  await uploadVersion(batch.documentId, batch.files[0], {
                    ...callbacks,
                    changeNote: batch.changeNote,
                  }),
                ];
          patchItems(batch.ids, (item, i) => resultPatch(item, results[i]));
          const queued = results.filter((r) => r.status === "queued");
          const dupes = results.filter((r) => r.status === "duplicate").length;
          const failed = results.filter((r) => r.status === "error").length;
          const parts = [
            queued.length ? `${plural(queued.length, "file")} processing` : "",
            dupes ? `${plural(dupes, "duplicate")} skipped` : "",
            failed ? `${plural(failed, "file")} failed` : "",
          ].filter(Boolean);
          announce(`Upload sent: ${parts.join(", ") || "nothing to add"}.`);
          // Let the queued state render before polling reads uploadsRef.
          setTimeout(() => {
            for (const docId of new Set(queued.map((r) => r.document_id).filter(Boolean) as string[]))
              watchDocument(docId);
          }, 0);
        } catch (error) {
          const cancelled = isAbortError(error);
          const message = cancelled ? "Upload cancelled." : errorText(error, "The upload failed.");
          patchItems(batch.ids, (item) =>
            FINISHED_UPLOADS.includes(item.status) || item.status === "processing"
              ? item
              : { ...item, status: "error", message },
          );
          if (!cancelled) announce(`Upload failed: ${message}`);
        } finally {
          uploadAbort.current = null;
          await refreshDocuments();
          void refreshLibraries();
        }
      }
    } finally {
      running.current = false;
    }
  }, [announce, patchItems, refreshDocuments, refreshLibraries, resultPatch, watchDocument]);

  const addItems = useCallback((items: UploadItem[]) => {
    setUploads((prev) => {
      // Keep every pending item; drop the oldest finished results beyond 30.
      const next = [...prev, ...items];
      const finished = next.filter((u) => FINISHED_UPLOADS.includes(u.status));
      if (finished.length <= 30) return next;
      const drop = new Set(finished.slice(0, finished.length - 30).map((u) => u.id));
      return next.filter((u) => !drop.has(u.id));
    });
  }, []);

  const uploadFiles = useCallback(
    (files: readonly File[], libraryId?: string) => {
      if (files.length === 0) return;
      const target = libraryId ? libraryMap.get(libraryId) : uploadTarget;
      if (!target || !canEditLibrary(target.my_role)) {
        toast.message("You can't add documents here", {
          description: target
            ? `You can view “${target.name}” but not change it. Ask its owner for edit access.`
            : "Create a library of your own first.",
        });
        return;
      }
      const plan = planUpload(files);
      const rejected: UploadItem[] = plan.rejected.map(({ file, reason }) => ({
        id: createId(),
        batchId: "rejected",
        kind: "document",
        libraryId: target.library_id,
        name: file.name,
        size: file.size,
        status: "error",
        progress: 0,
        message: reason,
        rejected: true,
      }));
      const queued: UploadItem[] = [];
      for (const batchFiles of plan.batches) {
        const batchId = createId();
        const ids = batchFiles.map(() => createId());
        batchFiles.forEach((file, i) =>
          queued.push({
            id: ids[i],
            batchId,
            kind: "document",
            libraryId: target.library_id,
            name: file.name,
            size: file.size,
            status: "queued",
            progress: 0,
          }),
        );
        queue.current.push({
          kind: "document",
          batchId,
          files: batchFiles,
          ids,
          libraryId: target.library_id,
        });
      }
      addItems([...queued, ...rejected]);
      if (rejected.length > 0 && queued.length === 0) {
        announce(`${plural(rejected.length, "file")} couldn't be added.`);
      }
      if (plan.batches.length > 1) {
        toast.message(`Uploading ${plural(plan.accepted.length, "file")} in ${plan.batches.length} batches`, {
          description: "The server accepts up to 10 files per request.",
        });
      }
      void pump();
    },
    [addItems, announce, libraryMap, pump, uploadTarget],
  );

  const uploadNewVersion = useCallback(
    (documentId: string, file: File, changeNote?: string) => {
      const check = validateFile(file);
      const id = createId();
      if (!check.ok) {
        addItems([
          {
            id,
            batchId: "rejected",
            kind: "version",
            name: file.name,
            size: file.size,
            status: "error",
            progress: 0,
            message: check.reason,
            rejected: true,
            documentId,
          },
        ]);
        return id;
      }
      const batchId = createId();
      addItems([
        {
          id,
          batchId,
          kind: "version",
          name: file.name,
          size: file.size,
          status: "queued",
          progress: 0,
          documentId,
        },
      ]);
      queue.current.push({ kind: "version", batchId, files: [file], ids: [id], documentId, changeNote });
      void pump();
      return id;
    },
    [addItems, pump],
  );

  const openFilePicker = useCallback(() => {
    if (!canUpload) {
      toast.message("You can't add documents here", { description: "Create a library of your own first." });
      return;
    }
    inputRef.current?.click();
  }, [canUpload]);

  const dismissUpload = useCallback((id: string) => {
    setUploads((prev) => prev.filter((u) => u.id !== id));
  }, []);

  const clearFinishedUploads = useCallback(() => {
    setUploads((prev) => prev.filter((u) => !FINISHED_UPLOADS.includes(u.status)));
  }, []);

  const cancelUploads = useCallback(() => {
    const pending = queue.current.flatMap((b) => b.ids);
    queue.current = [];
    uploadAbort.current?.abort();
    patchItems(pending, (item) => ({ ...item, status: "error", message: "Upload cancelled." }));
  }, [patchItems]);

  const uploading = uploads.some((u) => PENDING_UPLOADS.includes(u.status));

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      libraries,
      librariesStatus,
      librariesError,
      refreshLibraries,
      upsertLibrary,
      removeLibrary,
      libraryById,
      documents,
      searchableDocuments,
      documentsStatus,
      documentsError,
      refreshDocuments,
      upsertDocument,
      removeDocument,
      currentVersionNo,
      hrefForDocument,
      health,
      checkHealth,
      uploadTarget,
      canUpload,
      uploads,
      uploadFiles,
      uploadNewVersion,
      openFilePicker,
      dismissUpload,
      clearFinishedUploads,
      cancelUploads,
      uploading,
    }),
    [
      libraries,
      librariesStatus,
      librariesError,
      refreshLibraries,
      upsertLibrary,
      removeLibrary,
      libraryById,
      documents,
      searchableDocuments,
      documentsStatus,
      documentsError,
      refreshDocuments,
      upsertDocument,
      removeDocument,
      currentVersionNo,
      hrefForDocument,
      health,
      checkHealth,
      uploadTarget,
      canUpload,
      uploads,
      uploadFiles,
      uploadNewVersion,
      openFilePicker,
      dismissUpload,
      clearFinishedUploads,
      cancelUploads,
      uploading,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
      {canUpload && (
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT_ATTRIBUTE}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            uploadFiles(files);
          }}
        />
      )}
    </WorkspaceContext.Provider>
  );
}
