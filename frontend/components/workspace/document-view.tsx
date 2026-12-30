"use client";

import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Check,
  Download,
  FileQuestion,
  GitCompareArrows,
  History,
  Loader2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  RotateCcw,
  Star,
  Trash2,
  Upload,
  X,
  Eye,
  Network,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useDropzone } from "react-dropzone";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ApiError,
  deleteDocument,
  deleteVersion,
  downloadVersion,
  getDocument,
  setCurrentVersion,
  updateDocument,
} from "@/lib/api";
import { absoluteTime, parseDate, plural } from "@/lib/format";
import { defaultComparePair, docState, isRollback } from "@/lib/library";
import { createPoller, hasPendingVersions, versionsKey } from "@/lib/polling";
import type { DocVersion, DocumentDetail } from "@/lib/types";
import { ACCEPT_ATTRIBUTE, DROPZONE_ACCEPT, FORMATS_LABEL, MAX_FILE_MB, formatBytes } from "@/lib/upload";
import { cn } from "@/lib/utils";

import { CompareVersions } from "./diff-view";
import { FileTypeIcon, fileTypeLabel } from "./file-type-icon";
import { IconButton } from "./icon-button";
import { RelativeDate } from "./relative-date";
import { documentHref, libraryHref } from "./routes";
import { PageShell } from "./page-shell";
import { useSession } from "./session-provider";
import { DocStateBadge, VersionStatusBadge } from "./version-status";
import { useWorkspace, type UploadItem } from "./workspace-provider";

type LoadState = "loading" | "ready" | "error" | "missing";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * /app/library/[libraryId]/doc/[documentId]: one document with its version history
 * and diffs. Everyone with access can read, download and compare; editors (`can_edit`)
 * also get uploads, make-current, archive, rename and delete.
 */
export function DocumentView({ libraryId, id }: { libraryId: string; id: string }) {
  const { status: sessionStatus } = useSession();
  const { upsertDocument, uploads } = useWorkspace();
  const router = useRouter();
  const [detail, setDetail] = useState<DocumentDetail | null>(null);
  const [state, setState] = useState<LoadState>("loading");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const d = await getDocument(id, signal);
        if (signal?.aborted) return;
        setDetail(d);
        setState("ready");
        setError(null);
      } catch (e) {
        if (signal?.aborted) return;
        if (e instanceof ApiError && (e.kind === "not_found" || e.kind === "validation")) setState("missing");
        else {
          setError(errorMessage(e, "Couldn't load the document."));
          setState((prev) => (prev === "ready" ? prev : "error"));
        }
      }
    },
    [id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const title = detail?.title;
  useEffect(() => {
    document.title = title ? `${title} · Library · Docent` : "Document · Docent";
  }, [title]);

  // Live status: poll while any version is queued or processing.
  const pending = detail ? hasPendingVersions(detail) : false;
  useEffect(() => {
    if (!pending) return;
    const poller = createPoller<DocumentDetail>({
      fetch: (signal) => getDocument(id, signal),
      isDone: (d) => !hasPendingVersions(d),
      key: (d) => versionsKey(d.versions),
      onUpdate: (d) => {
        setDetail(d);
        upsertDocument(d);
      },
    });
    poller.start();
    return () => poller.stop();
  }, [pending, id, upsertDocument]);

  // A new version uploaded from this page: reload once the server has accepted it.
  const accepted = uploads.filter((u) => u.documentId === id && u.versionId).map((u) => u.versionId);
  const acceptedKey = accepted.join(",");
  useEffect(() => {
    if (!acceptedKey || !detail) return;
    const known = new Set(detail.versions.map((v) => v.version_id));
    if (acceptedKey.split(",").some((v) => v && !known.has(v))) void load();
  }, [acceptedKey, detail, load]);

  const apply = useCallback(
    (doc: DocumentDetail) => {
      setDetail(doc);
      upsertDocument(doc);
    },
    [upsertDocument],
  );

  // An old or hand-edited link with the wrong library: fix the URL quietly.
  const actualLibrary = detail?.library_id;
  useEffect(() => {
    if (actualLibrary && actualLibrary !== libraryId) {
      router.replace(`${documentHref(actualLibrary, id)}${window.location.search}`, { scroll: false });
    }
  }, [actualLibrary, libraryId, id, router]);

  if (state === "missing") return <DocumentMissing libraryId={libraryId} />;
  if (state === "error" && !detail) return <DocumentLoadError message={error} onRetry={() => void load()} />;
  if (!detail || sessionStatus === "loading") return <DocumentSkeleton />;

  return <DocumentManager detail={detail} reload={load} apply={apply} />;
}

// ------------------------------------------------------------------ header

function BackLink({ detail }: { detail: DocumentDetail }) {
  const { libraryById } = useWorkspace();
  const name = libraryById(detail.library_id)?.name ?? detail.library_name ?? "Library";
  return (
    <Link
      href={libraryHref(detail.library_id)}
      className="mb-5 inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors hover:text-foreground coarse:min-h-11"
    >
      <ArrowLeft className="size-4 shrink-0" aria-hidden />
      <span className="truncate">{name}</span>
    </Link>
  );
}

function MetaLine({ detail }: { detail: DocumentDetail }) {
  const current = detail.current_version;
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
      <span className="inline-flex items-center rounded-md border bg-sidebar px-2 py-0.5 text-[11px] font-medium">
        {fileTypeLabel(detail.file_type, current?.original_filename)}
      </span>
      <span>
        {current ? (
          <>
            <span className="font-mono text-foreground">v{current.version_no}</span> current
          </>
        ) : (
          "No ready version yet"
        )}
        {detail.version_count > 1 && ` · ${plural(detail.version_count, "version")}`}
      </span>
      <span>
        Updated <RelativeDate iso={detail.updated_at} />
      </span>
      <DocStateBadge state={docState(detail)} />
    </p>
  );
}

// ---------------------------------------------------------------- document

type Pending =
  | { type: "current"; version: DocVersion }
  | { type: "delete-version"; version: DocVersion }
  | { type: "delete-document" }
  | null;

function DocumentManager({
  detail,
  reload,
  apply,
}: {
  detail: DocumentDetail;
  reload: () => Promise<void>;
  apply: (d: DocumentDetail) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { refreshDocuments, removeDocument } = useWorkspace();
  const [pendingAction, setPendingAction] = useState<Pending>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const canEdit = detail.can_edit;

  const view = params.get("view") === "compare" ? "compare" : "versions";
  const fallbackPair = useMemo(() => defaultComparePair(detail.versions), [detail.versions]);
  const from = params.get("from") ?? fallbackPair?.from ?? null;
  const to = params.get("to") ?? fallbackPair?.to ?? null;

  const setQuery = (next: Record<string, string | null>) => {
    const q = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v === null) q.delete(k);
      else q.set(k, v);
    }
    const s = q.toString();
    router.replace(`${pathname}${s ? `?${s}` : ""}`, { scroll: false });
  };

  const mutate = async (fn: () => Promise<unknown>, success: string, failure: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(success);
      await reload();
      void refreshDocuments();
      return true;
    } catch (e) {
      toast.error(failure, { description: errorMessage(e, "Please try again.") });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const toggleArchive = () =>
    mutate(
      () => updateDocument(detail.document_id, { archived: !detail.archived }),
      detail.archived ? "Restored to the library" : "Archived: hidden from answers",
      detail.archived ? "Couldn't restore the document" : "Couldn't archive the document",
    );

  const confirmPending = async () => {
    if (!pendingAction) return;
    if (pendingAction.type === "current") {
      const v = pendingAction.version;
      const ok = await mutate(
        () => setCurrentVersion(detail.document_id, v.version_id),
        `v${v.version_no} is now the current version`,
        "Couldn't switch the version",
      );
      if (ok) setPendingAction(null);
    } else if (pendingAction.type === "delete-version") {
      const v = pendingAction.version;
      const ok = await mutate(
        () => deleteVersion(detail.document_id, v.version_id),
        `Deleted v${v.version_no}`,
        "Couldn't delete the version",
      );
      if (ok) setPendingAction(null);
    } else {
      setBusy(true);
      try {
        await deleteDocument(detail.document_id);
        removeDocument(detail.document_id);
        toast.success(`Deleted “${detail.title}”`, {
          description: "Every version and its passages were removed.",
        });
        setPendingAction(null);
        router.push(libraryHref(detail.library_id));
        void refreshDocuments();
      } catch (e) {
        toast.error("Couldn't delete the document", { description: errorMessage(e, "Please try again.") });
      } finally {
        setBusy(false);
      }
    }
  };

  const current = detail.current_version;

  return (
    <PageShell>
      <BackLink detail={detail} />
      <header className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 items-start gap-4">
          <FileTypeIcon
            type={detail.file_type}
            name={current?.original_filename}
            size="lg"
            className="mt-1.5"
          />
          <div className="min-w-0 flex-1">
            {canEdit ? (
              <TitleEditor detail={detail} onSaved={apply} />
            ) : (
              <h1 className="text-balance break-words text-3xl font-semibold tracking-tight">
                {detail.title}
              </h1>
            )}
            <MetaLine detail={detail} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit ? (
            <Button
              className="h-10 coarse:h-11"
              onClick={() => setUploadOpen(true)}
              disabled={detail.archived}
            >
              <Upload aria-hidden />
              Upload new version
            </Button>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
              <Eye className="size-3.5" aria-hidden />
              View only
            </span>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                className="size-10 bg-card coarse:size-11"
                aria-label="More actions"
              >
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {current && (
                <DropdownMenuItem
                  className="gap-2"
                  onSelect={() =>
                    void downloadVersion(
                      detail.document_id,
                      current.version_id,
                      current.original_filename,
                    ).catch((e) =>
                      toast.error("Couldn't download", { description: errorMessage(e, "Please try again.") }),
                    )
                  }
                >
                  <Download className="size-4" aria-hidden />
                  Download current
                </DropdownMenuItem>
              )}
              <DropdownMenuItem asChild className="gap-2">
                <Link href={`/app/explore?library=${encodeURIComponent(detail.library_id)}`}>
                  <Network className="size-4" aria-hidden />
                  Explore the library
                </Link>
              </DropdownMenuItem>
              {canEdit && (
                <>
                  <DropdownMenuItem className="gap-2" onSelect={() => void toggleArchive()} disabled={busy}>
                    {detail.archived ? (
                      <ArchiveRestore className="size-4" aria-hidden />
                    ) : (
                      <Archive className="size-4" aria-hidden />
                    )}
                    {detail.archived ? "Restore" : "Archive"}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="gap-2 text-destructive focus:bg-destructive/10 focus:text-destructive"
                    onSelect={() => setPendingAction({ type: "delete-document" })}
                  >
                    <Trash2 className="size-4" aria-hidden />
                    Delete document…
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {detail.archived && (
        <div className="mt-6 flex flex-col gap-3 rounded-xl border bg-muted/60 px-4 py-3.5 sm:flex-row sm:items-center">
          <Archive className="hidden size-5 shrink-0 text-muted-foreground sm:block" aria-hidden />
          <p className="flex-1 text-sm">
            <span className="font-medium">Archived.</span>{" "}
            <span className="text-muted-foreground">
              Docent doesn&apos;t use it in answers, and viewers don&apos;t see it in the library.
            </span>
          </p>
          {canEdit && (
            <Button
              variant="outline"
              size="sm"
              className="h-9 bg-card coarse:h-11"
              onClick={() => void toggleArchive()}
              disabled={busy}
            >
              <ArchiveRestore aria-hidden />
              Restore
            </Button>
          )}
        </div>
      )}

      <Tabs
        value={view}
        onValueChange={(v) => setQuery({ view: v === "compare" ? "compare" : null })}
        className="mt-8"
      >
        <TabsList className="h-auto bg-muted/70 p-1">
          <TabsTrigger value="versions" className="h-9 gap-1.5 px-3.5 coarse:h-11">
            <History className="size-4" aria-hidden />
            Version history
          </TabsTrigger>
          <TabsTrigger value="compare" className="h-9 gap-1.5 px-3.5 coarse:h-11">
            <GitCompareArrows className="size-4" aria-hidden />
            Compare versions
          </TabsTrigger>
        </TabsList>
        <TabsContent value="versions" className="mt-5">
          <VersionTimeline
            detail={detail}
            canEdit={canEdit}
            busy={busy}
            onMakeCurrent={(v) => setPendingAction({ type: "current", version: v })}
            onDelete={(v) => setPendingAction({ type: "delete-version", version: v })}
            onCompare={(v) => {
              const base = current && current.version_id !== v.version_id ? current : null;
              setQuery({
                view: "compare",
                from: base && base.version_no > v.version_no ? v.version_id : (base?.version_id ?? null),
                to: base && base.version_no > v.version_no ? base.version_id : v.version_id,
              });
            }}
          />
        </TabsContent>
        <TabsContent value="compare" className="mt-5">
          <CompareVersions
            documentId={detail.document_id}
            versions={detail.versions}
            from={from}
            to={to}
            onChange={(f, t) => setQuery({ view: "compare", from: f || null, to: t || null })}
          />
        </TabsContent>
      </Tabs>

      {canEdit && <UploadVersionDialog open={uploadOpen} onOpenChange={setUploadOpen} detail={detail} />}
      <ConfirmDialogs
        detail={detail}
        pending={pendingAction}
        busy={busy}
        onCancel={() => !busy && setPendingAction(null)}
        onConfirm={() => void confirmPending()}
      />
    </PageShell>
  );
}

// ------------------------------------------------------------ rename inline

function TitleEditor({ detail, onSaved }: { detail: DocumentDetail; onSaved: (d: DocumentDetail) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(detail.title);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setValue(detail.title);
  }, [detail.title, editing]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    const title = value.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!title || title === detail.title) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      const doc = await updateDocument(detail.document_id, { title });
      onSaved({ ...detail, ...doc, versions: detail.versions });
      toast.success("Renamed");
      setEditing(false);
    } catch (err) {
      toast.error("Couldn't rename the document", { description: errorMessage(err, "Please try again.") });
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <form onSubmit={save} className="flex items-center gap-1.5">
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="Document title"
          maxLength={200}
          disabled={saving}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setEditing(false);
            }
          }}
          className="h-12 min-w-0 flex-1 rounded-lg border border-primary/50 bg-card px-3 font-serif text-2xl font-semibold tracking-tight outline-none ring-2 ring-primary/15 sm:text-3xl"
        />
        <IconButton label="Save title" type="submit" disabled={saving} className="size-10 text-primary">
          {saving ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
        </IconButton>
        <IconButton label="Cancel" onClick={() => setEditing(false)} disabled={saving} className="size-10">
          <X aria-hidden />
        </IconButton>
      </form>
    );
  }

  return (
    <div className="group flex items-start gap-1.5">
      <h1 className="min-w-0 text-balance break-words text-3xl font-semibold tracking-tight">
        {detail.title}
      </h1>
      <IconButton
        label="Rename"
        onClick={() => setEditing(true)}
        className="mt-1 shrink-0 text-muted-foreground opacity-70 hover:opacity-100 group-hover:opacity-100"
      >
        <Pencil aria-hidden />
      </IconButton>
    </div>
  );
}

// ---------------------------------------------------------------- timeline

function VersionTimeline({
  detail,
  canEdit,
  busy,
  onMakeCurrent,
  onDelete,
  onCompare,
}: {
  detail: DocumentDetail;
  canEdit: boolean;
  busy: boolean;
  onMakeCurrent: (v: DocVersion) => void;
  onDelete: (v: DocVersion) => void;
  onCompare: (v: DocVersion) => void;
}) {
  if (detail.versions.length === 0) {
    return <p className="text-sm text-muted-foreground">No versions yet.</p>;
  }
  return (
    <ol className="relative" aria-label="Versions, newest first">
      {detail.versions.map((v, i) => (
        <li key={v.version_id} className="relative pb-4 pl-9 last:pb-0">
          {i < detail.versions.length - 1 && (
            <span className="absolute bottom-0 left-[11px] top-7 w-px bg-border" aria-hidden />
          )}
          <span
            className={cn(
              "absolute left-0 top-3.5 flex size-[23px] items-center justify-center rounded-full border-2 bg-background",
              v.is_current ? "border-primary bg-primary text-primary-foreground" : "border-input",
              v.status === "failed" && "border-destructive/60",
            )}
            aria-hidden
          >
            {v.is_current && <Star className="size-3 fill-current" />}
          </span>
          <VersionCard
            documentId={detail.document_id}
            version={v}
            current={detail.current_version}
            canCompare={detail.versions.filter((x) => x.status === "ready").length > 1}
            canEdit={canEdit}
            busy={busy}
            onMakeCurrent={() => onMakeCurrent(v)}
            onDelete={() => onDelete(v)}
            onCompare={() => onCompare(v)}
          />
        </li>
      ))}
    </ol>
  );
}

function VersionCard({
  documentId,
  version: v,
  current,
  canCompare,
  canEdit,
  busy,
  onMakeCurrent,
  onDelete,
  onCompare,
}: {
  documentId: string;
  version: DocVersion;
  current: DocVersion | null;
  canCompare: boolean;
  canEdit: boolean;
  busy: boolean;
  onMakeCurrent: () => void;
  onDelete: () => void;
  onCompare: () => void;
}) {
  const [downloading, setDownloading] = useState(false);
  const download = async () => {
    setDownloading(true);
    try {
      await downloadVersion(documentId, v.version_id, v.original_filename);
    } catch (e) {
      toast.error("Couldn't download", { description: errorMessage(e, "Please try again.") });
    } finally {
      setDownloading(false);
    }
  };
  const created = parseDate(v.created_at);

  return (
    <article
      aria-label={`Version ${v.version_no}${v.is_current ? ", current" : ""}`}
      className={cn(
        "rounded-xl border bg-card p-4 shadow-sm",
        v.is_current && "border-primary/40 ring-1 ring-primary/10",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-mono text-base font-semibold">v{v.version_no}</h3>
        {v.is_current && (
          <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground">
            Current
          </span>
        )}
        <VersionStatusBadge status={v.status} />
        <span className="ml-auto text-xs text-muted-foreground">
          {created ? (
            <time dateTime={v.created_at} title={absoluteTime(created)}>
              {absoluteTime(created)}
            </time>
          ) : null}
        </span>
      </div>

      <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="min-w-0 truncate font-medium" title={v.original_filename}>
          {v.original_filename}
        </span>
        <span className="text-muted-foreground">· {formatBytes(v.size_bytes)}</span>
        {typeof v.n_children === "number" && v.status === "ready" && (
          <span className="text-muted-foreground">· {plural(v.n_children, "passage")}</span>
        )}
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground">Uploaded by {v.uploaded_by_email ?? "unknown"}</p>

      {v.change_note && (
        <blockquote className="mt-3 border-l-2 border-brass/60 pl-3 text-sm italic text-foreground/85">
          {v.change_note}
        </blockquote>
      )}

      {v.status === "failed" && (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2.5 text-[13px]">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          <span>
            <span className="font-medium">Processing failed.</span> {v.error || "The file couldn't be read."}
            {current && !v.is_current && (
              <span className="text-muted-foreground"> v{current.version_no} is still serving answers.</span>
            )}
          </span>
        </p>
      )}
      {(v.status === "queued" || v.status === "processing") && (
        <p className="mt-3 text-[13px] text-muted-foreground" role="status">
          {v.status === "queued" ? "Waiting for the worker…" : "Reading and indexing the file…"} It becomes
          current automatically when it&apos;s ready
          {current && current.version_no > v.version_no ? " (unless a newer version is current)" : ""}.
        </p>
      )}

      <div className="-mb-1 -ml-2 mt-3 flex flex-wrap items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          className="h-8 gap-1.5 text-muted-foreground coarse:h-11"
          onClick={() => void download()}
          disabled={downloading}
        >
          {downloading ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
          Download
        </Button>
        {canEdit && v.status === "ready" && !v.is_current && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 text-primary hover:bg-primary/10 hover:text-primary coarse:h-11"
            onClick={onMakeCurrent}
            disabled={busy}
          >
            {isRollback(v, current) ? <RotateCcw aria-hidden /> : <Star aria-hidden />}
            Make current
          </Button>
        )}
        {v.status === "ready" && canCompare && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 text-muted-foreground coarse:h-11"
            onClick={onCompare}
          >
            <GitCompareArrows aria-hidden />
            Compare
          </Button>
        )}
        {canEdit && !v.is_current && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive coarse:h-11"
            onClick={onDelete}
            disabled={busy}
          >
            <Trash2 aria-hidden />
            Delete
          </Button>
        )}
      </div>
    </article>
  );
}

// ----------------------------------------------------------------- dialogs

function ConfirmDialogs({
  detail,
  pending,
  busy,
  onCancel,
  onConfirm,
}: {
  detail: DocumentDetail;
  pending: Pending;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [typed, setTyped] = useState("");
  useEffect(() => {
    if (pending?.type !== "delete-document") setTyped("");
  }, [pending]);
  const current = detail.current_version;

  let title = "";
  let body: React.ReactNode = null;
  let action = "";
  let destructive = false;
  let disabled = busy;

  if (pending?.type === "current") {
    const v = pending.version;
    const rollback = isRollback(v, current);
    title = rollback ? `Roll back to v${v.version_no}?` : `Make v${v.version_no} current?`;
    body = rollback ? (
      <>
        Answers will come from v{v.version_no} instead of v{current?.version_no}. Newer versions stay in the
        history and you can switch back at any time. Note that a newer upload finishing later only becomes
        current if its number is higher than the current one.
      </>
    ) : (
      <>Answers will come from v{v.version_no}. The other versions stay in the history.</>
    );
    action = rollback ? "Roll back" : "Make current";
  } else if (pending?.type === "delete-version") {
    const v = pending.version;
    title = `Delete v${v.version_no}?`;
    body = (
      <>
        “{v.original_filename}” and its indexed passages will be removed. Old answers that cited it keep their
        quoted text. This can&apos;t be undone.
      </>
    );
    action = "Delete version";
    destructive = true;
  } else if (pending?.type === "delete-document") {
    title = "Delete this document?";
    body = (
      <>
        This removes “{detail.title}”, all {plural(detail.version_count, "version")}, their passages and
        stored files for everyone. Old answers keep their quoted text. This can&apos;t be undone.
      </>
    );
    action = "Delete document";
    destructive = true;
    disabled = busy || typed.trim() !== detail.title.trim();
  }

  return (
    <AlertDialog open={pending !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        {pending?.type === "delete-document" && (
          <label className="block text-sm">
            <span className="mb-1.5 block">
              Type <span className="select-all font-semibold">{detail.title}</span> to confirm
            </span>
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="h-10 w-full rounded-lg border border-input/70 bg-card px-3 text-base outline-none focus:border-destructive/60 focus-visible:ring-2 focus-visible:ring-destructive/20 sm:text-sm"
            />
          </label>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className={cn(
              destructive && "bg-destructive text-destructive-foreground hover:bg-destructive/90",
            )}
            disabled={disabled}
            onClick={(e) => {
              e.preventDefault();
              onConfirm();
            }}
          >
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function UploadVersionDialog({
  open,
  onOpenChange,
  detail,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail: DocumentDetail;
}) {
  const { uploadNewVersion, uploads } = useWorkspace();
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [itemId, setItemId] = useState<string | null>(null);
  const item: UploadItem | undefined = uploads.find((u) => u.id === itemId);

  useEffect(() => {
    if (!open) {
      const t = setTimeout(() => {
        setFile(null);
        setNote("");
        setItemId(null);
      }, 200);
      return () => clearTimeout(t);
    }
  }, [open]);

  const {
    getRootProps,
    getInputProps,
    isDragActive,
    open: browse,
  } = useDropzone({
    onDrop: (accepted, rejected) => setFile(accepted[0] ?? rejected[0]?.file ?? null),
    multiple: false,
    noClick: true,
    accept: DROPZONE_ACCEPT,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setItemId(uploadNewVersion(detail.document_id, file, note));
  };

  const nextNo = Math.max(0, ...detail.versions.map((v) => v.version_no)) + 1;
  const sent = item !== undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Upload a new version</DialogTitle>
          <DialogDescription>
            It becomes v{nextNo} of “{detail.title}”. When processing finishes it replaces the current version
            in answers; if it fails, the current version keeps serving.
          </DialogDescription>
        </DialogHeader>

        {!sent ? (
          <form onSubmit={submit} className="space-y-4">
            <div
              {...getRootProps({
                className: cn(
                  "flex flex-col items-center rounded-xl border-2 border-dashed px-4 py-7 text-center transition-colors",
                  isDragActive ? "border-primary bg-primary/[0.05]" : "border-input/60 bg-card/60",
                ),
              })}
            >
              <input {...getInputProps()} accept={ACCEPT_ATTRIBUTE} aria-label="Choose a file" />
              {file ? (
                <div className="flex w-full items-center gap-3 text-left">
                  <FileTypeIcon name={file.name} size="lg" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{file.name}</p>
                    <p className="text-xs text-muted-foreground">{formatBytes(file.size)}</p>
                  </div>
                  <Button type="button" variant="ghost" size="sm" onClick={browse} className="coarse:h-11">
                    Change
                  </Button>
                </div>
              ) : (
                <>
                  <Upload className="size-5 text-primary" aria-hidden />
                  <p className="mt-2 text-sm font-medium">Drop a file here, or</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-2 bg-card coarse:h-11"
                    onClick={browse}
                  >
                    Browse files
                  </Button>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {FORMATS_LABEL} · up to {MAX_FILE_MB} MB
                  </p>
                </>
              )}
            </div>
            <label className="block text-sm">
              <span className="mb-1.5 flex items-baseline justify-between">
                <span className="font-medium">Change note</span>
                <span className="text-xs text-muted-foreground">Optional</span>
              </span>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={3}
                maxLength={500}
                placeholder="What changed? e.g. “Updated the 2027 leave policy”"
                className="w-full resize-none rounded-lg border border-input/70 bg-card px-3 py-2 text-base outline-none placeholder:text-muted-foreground focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20 sm:text-sm"
              />
            </label>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!file}>
                <Upload aria-hidden />
                Upload v{nextNo}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <UploadProgress item={item} onClose={() => onOpenChange(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function UploadProgress({ item, onClose }: { item: UploadItem; onClose: () => void }) {
  const pct = Math.round(item.progress * 100);
  const label =
    item.status === "queued"
      ? "Waiting to upload…"
      : item.status === "uploading"
        ? `Uploading · ${pct}%`
        : item.status === "processing"
          ? item.serverStatus === "processing"
            ? `v${item.versionNo ?? "?"} · reading and indexing…`
            : `v${item.versionNo ?? "?"} stored · waiting to be processed…`
          : item.status === "ready"
            ? `v${item.versionNo ?? ""} is ready${typeof item.chunks === "number" ? ` · ${plural(item.chunks, "passage")}` : ""}`
            : item.status === "duplicate"
              ? "This file is identical to the current version, so nothing changed."
              : item.message || "The upload failed.";
  const done = item.status === "ready" || item.status === "duplicate" || item.status === "error";
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 rounded-xl border bg-card p-3.5">
        <FileTypeIcon name={item.name} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{item.name}</p>
          <p
            className={cn(
              "mt-0.5 text-xs",
              item.status === "error"
                ? "text-destructive"
                : item.status === "ready"
                  ? "text-success"
                  : "text-muted-foreground",
            )}
            role="status"
          >
            {label}
          </p>
          {!done && (
            <div
              className="mt-2 h-1.5 overflow-hidden rounded-full bg-primary/15"
              role="progressbar"
              aria-label="Upload progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={item.status === "uploading" ? pct : undefined}
            >
              {item.status === "uploading" ? (
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-200"
                  style={{ width: `${Math.max(2, pct)}%` }}
                />
              ) : (
                <div className="h-full w-2/5 animate-indeterminate rounded-full bg-primary motion-reduce:w-full motion-reduce:animate-none motion-reduce:opacity-60" />
              )}
            </div>
          )}
        </div>
      </div>
      {!done && (
        <p className="text-xs text-muted-foreground">
          You can close this; processing continues and the history updates live.
        </p>
      )}
      <DialogFooter>
        <Button onClick={onClose}>{done ? "Done" : "Close"}</Button>
      </DialogFooter>
    </div>
  );
}

// ------------------------------------------------------------------ states

function DocumentSkeleton() {
  return (
    <PageShell>
      <div role="status" aria-label="Loading document" className="space-y-6">
        <Skeleton className="h-5 w-20" />
        <div className="flex gap-4">
          <Skeleton className="size-9 rounded-lg" />
          <div className="flex-1 space-y-2.5">
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        </div>
        <Skeleton className="h-36 w-full rounded-xl" />
        <Skeleton className="h-36 w-full rounded-xl" />
      </div>
    </PageShell>
  );
}

function DocumentMissing({ libraryId }: { libraryId: string }) {
  return (
    <div className="flex h-full items-center justify-center px-6">
      <div className="max-w-sm text-center">
        <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
          <FileQuestion className="size-5" aria-hidden />
        </span>
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">Document not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          It may have been deleted, or it&apos;s in a library that isn&apos;t shared with you.
        </p>
        <Button asChild variant="outline" className="mt-6 h-10 bg-card coarse:h-11">
          <Link href={libraryHref(libraryId)}>
            <ArrowLeft aria-hidden />
            Back to the library
          </Link>
        </Button>
      </div>
    </div>
  );
}

function DocumentLoadError({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  return (
    <div className="flex h-full items-center justify-center px-6">
      <div className="max-w-sm text-center" role="alert">
        <h1 className="text-2xl font-semibold tracking-tight">Couldn&apos;t load the document</h1>
        <p className="mt-2 text-sm text-muted-foreground">{message || "The server didn't respond."}</p>
        <Button variant="outline" className="mt-6 h-10 bg-card coarse:h-11" onClick={onRetry}>
          <RefreshCw aria-hidden />
          Try again
        </Button>
      </div>
    </div>
  );
}
