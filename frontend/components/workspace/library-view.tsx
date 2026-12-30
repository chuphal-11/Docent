"use client";

import {
  AlertTriangle,
  ChevronRight,
  Loader2,
  LogOut,
  MoreHorizontal,
  Network,
  Pencil,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getLibraryActivity, listDocuments } from "@/lib/api";
import { fmtBytes, parseDate, plural, relativeTime } from "@/lib/format";
import { docState } from "@/lib/library";
import { canEditLibrary, canManageLibrary } from "@/lib/roles";
import type { AuditItem, Library, LibraryDocument } from "@/lib/types";
import { FORMATS_LABEL, MAX_FILE_MB } from "@/lib/upload";

import { ActivityList, ActivitySkeleton } from "./activity-list";
import { DropZoneCard } from "./empty-states";
import { FileTypeIcon, fileTypeLabel } from "./file-type-icon";
import { LibraryRoleBadge } from "./libraries-view";
import { DeleteLibraryDialog, LeaveLibraryDialog, LibraryFormDialog, MembersDialog } from "./library-dialogs";
import { PageShell } from "./page-shell";
import { RelativeDate } from "./relative-date";
import { documentHref } from "./routes";
import { useTick } from "./use-now";
import { DocStateBadge } from "./version-status";
import { useWorkspace } from "./workspace-provider";

type Sort = "updated" | "oldest" | "name-asc" | "name-desc";

const SORTS: { value: Sort; label: string }[] = [
  { value: "updated", label: "Recently updated" },
  { value: "oldest", label: "Oldest first" },
  { value: "name-asc", label: "Title, A to Z" },
  { value: "name-desc", label: "Title, Z to A" },
];

const time = (d: LibraryDocument) => parseDate(d.updated_at)?.getTime() ?? 0;

type Tab = "documents" | "activity";

/**
 * /app/library/[libraryId]: one library's documents and activity. What the user can
 * do comes from `my_role`: viewers read, editors upload and manage versions, the
 * owner also renames, deletes and shares the library.
 */
export function LibraryView({ libraryId }: { libraryId: string }) {
  const { libraryById, librariesStatus, librariesError, refreshLibraries } = useWorkspace();
  const library = libraryById(libraryId);
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const tab: Tab = params.get("tab") === "activity" ? "activity" : "documents";
  const [membersOpen, setMembersOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (library) document.title = `${library.name} · Docent`;
  }, [library]);

  if (!library) {
    if (librariesStatus === "loading") return <LibraryPageSkeleton />;
    if (librariesStatus === "error") {
      return (
        <PageShell>
          <ErrorBox
            title="Couldn't load this library"
            message={librariesError}
            onRetry={() => void refreshLibraries()}
          />
        </PageShell>
      );
    }
    return (
      <PageShell>
        <div className="mx-auto flex max-w-md flex-col items-center pt-[10vh] text-center">
          <h1 className="text-2xl font-semibold tracking-tight">Library not found</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            It may have been deleted, or it isn&apos;t shared with you any more.
          </p>
          <Button asChild variant="outline" className="mt-6 h-10 bg-card coarse:h-11">
            <Link href="/app/library">All libraries</Link>
          </Button>
        </div>
      </PageShell>
    );
  }

  const owner = canManageLibrary(library.my_role);
  const setTab = (next: string) => {
    const q = new URLSearchParams(params.toString());
    if (next === "documents") q.delete("tab");
    else q.set("tab", next);
    const qs = q.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  return (
    <PageShell>
      <nav aria-label="Breadcrumb" className="mb-3 text-sm text-muted-foreground">
        <Link href="/app/library" className="hover:text-foreground hover:underline">
          Libraries
        </Link>
        <ChevronRight className="mx-1 inline size-3.5" aria-hidden />
        <span aria-current="page" className="text-foreground">
          {library.name}
        </span>
      </nav>
      <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 truncate text-3xl font-semibold tracking-tight">{library.name}</h1>
            <LibraryRoleBadge role={library.my_role} />
          </div>
          <p className="mt-1.5 text-muted-foreground">
            {library.description ||
              (library.is_owner
                ? "Your library."
                : `Shared with you by ${library.owner_email ?? "its owner"}.`)}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            {plural(library.document_count, "document")} · {fmtBytes(library.size_bytes)}
            {!library.is_owner && library.owner_email ? ` · Owner ${library.owner_email}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" className="h-10 bg-card coarse:h-11" onClick={() => setMembersOpen(true)}>
            {owner ? <Share2 aria-hidden /> : <Users aria-hidden />}
            {owner ? "Share" : "People"}
          </Button>
          <Button asChild variant="outline" size="icon" className="size-10 bg-card coarse:size-11">
            <Link
              href={`/app/explore?library=${encodeURIComponent(library.library_id)}`}
              aria-label="Explore this library"
            >
              <Network aria-hidden />
            </Link>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                className="size-10 bg-card coarse:size-11"
                aria-label="More library actions"
              >
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              {owner ? (
                <>
                  <DropdownMenuItem className="gap-2" onSelect={() => setEditing(true)}>
                    <Pencil className="size-4" aria-hidden />
                    Rename…
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="gap-2 text-destructive focus:bg-destructive/10 focus:text-destructive"
                    onSelect={() => setDeleting(true)}
                  >
                    <Trash2 className="size-4" aria-hidden />
                    Delete library…
                  </DropdownMenuItem>
                </>
              ) : (
                <DropdownMenuItem className="gap-2" onSelect={() => setLeaving(true)}>
                  <LogOut className="size-4" aria-hidden />
                  Leave library
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-5">
          <TabsTrigger value="documents">Documents</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>
        <TabsContent value="documents" className="mt-0">
          <LibraryDocuments library={library} />
        </TabsContent>
        <TabsContent value="activity" className="mt-0">
          {tab === "activity" && <LibraryActivity library={library} />}
        </TabsContent>
      </Tabs>

      <MembersDialog
        library={library}
        open={membersOpen}
        onOpenChange={setMembersOpen}
        onLeave={() => {
          setMembersOpen(false);
          setLeaving(true);
        }}
      />
      <LibraryFormDialog open={editing} onOpenChange={setEditing} library={library} />
      <DeleteLibraryDialog
        library={deleting ? library : null}
        onOpenChange={setDeleting}
        onDeleted={() => router.replace("/app/library")}
      />
      <LeaveLibraryDialog
        library={leaving ? library : null}
        onOpenChange={setLeaving}
        onLeft={() => router.replace("/app/library")}
      />
    </PageShell>
  );
}

function ErrorBox({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string | null;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-destructive/30 bg-destructive/[0.05] px-6 py-14 text-center">
      <AlertTriangle className="size-6 text-destructive" aria-hidden />
      <h2 className="mt-4 text-xl font-semibold tracking-tight">{title}</h2>
      <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">
        {message || "The server didn't respond."} Nothing was lost; this is a connection problem.
      </p>
      <Button variant="outline" className="mt-6 h-10 bg-card coarse:h-11" onClick={onRetry}>
        <RefreshCw aria-hidden />
        Try again
      </Button>
    </div>
  );
}

function LibraryActivity({ library }: { library: Library }) {
  const { hrefForDocument } = useWorkspace();
  const [items, setItems] = useState<AuditItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    getLibraryActivity(library.library_id, controller.signal)
      .then(setItems)
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Couldn't load activity.");
      });
    return () => controller.abort();
  }, [library.library_id, attempt]);

  if (error && !items)
    return (
      <ErrorBox title="Couldn't load activity" message={error} onRetry={() => setAttempt((n) => n + 1)} />
    );
  if (!items) return <ActivitySkeleton />;
  return (
    <ActivityList
      items={items}
      hrefForDocument={(id) => hrefForDocument(id) ?? documentHref(library.library_id, id)}
      empty="Nothing has happened in this library yet."
    />
  );
}

function LibraryDocuments({ library }: { library: Library }) {
  const {
    documents: allDocuments,
    documentsStatus,
    documentsError,
    refreshDocuments,
    openFilePicker,
    uploading,
  } = useWorkspace();
  const canEdit = canEditLibrary(library.my_role);
  const documents = useMemo(
    () => allDocuments.filter((d) => d.library_id === library.library_id),
    [allDocuments, library.library_id],
  );
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("updated");
  const [showArchived, setShowArchived] = useState(false);
  const [archived, setArchived] = useState<LibraryDocument[] | null>(null);
  useTick(60_000);

  // Archived documents are hidden from the list; editors can ask for them.
  useEffect(() => {
    if (!showArchived || !canEdit) return;
    const controller = new AbortController();
    listDocuments({ libraryId: library.library_id, includeArchived: true, signal: controller.signal })
      .then((all) => setArchived(all.filter((d) => d.archived)))
      .catch(() => setArchived([]));
    return () => controller.abort();
  }, [showArchived, canEdit, library.library_id, documents]);

  const all = useMemo(
    () => (showArchived && archived ? [...documents, ...archived] : documents),
    [documents, archived, showArchived],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? all.filter(
          (d) =>
            d.title.toLowerCase().includes(q) ||
            (d.current_version?.original_filename ?? "").toLowerCase().includes(q),
        )
      : [...all];
    list.sort((a, b) => {
      switch (sort) {
        case "updated":
          return time(b) - time(a);
        case "oldest":
          return time(a) - time(b);
        case "name-asc":
          return a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true });
        case "name-desc":
          return b.title.localeCompare(a.title, undefined, { sensitivity: "base", numeric: true });
      }
    });
    return list;
  }, [all, query, sort]);

  const ready = documents.filter((d) => d.current_version !== null).length;
  const loading = documentsStatus === "loading" && allDocuments.length === 0;

  if (documentsStatus === "error" && allDocuments.length === 0) {
    return (
      <ErrorBox
        title="Couldn't load the documents"
        message={documentsError}
        onRetry={() => void refreshDocuments()}
      />
    );
  }
  if (loading) return <LibrarySkeleton />;
  if (documents.length === 0 && !showArchived) {
    return canEdit ? (
      <DropZoneCard />
    ) : (
      <div className="rounded-2xl border border-dashed bg-card/60 px-6 py-14 text-center">
        <h2 className="text-xl font-semibold tracking-tight">No documents yet</h2>
        <p className="mx-auto mt-1.5 max-w-sm text-sm text-muted-foreground">
          You can view this library but not add to it. Documents appear here once{" "}
          {library.owner_email ?? "the owner"} or an editor uploads them.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by title or file name"
            aria-label="Search documents by title or file name"
            className="h-10 w-full rounded-lg border border-input/60 bg-card pl-9 pr-9 text-base outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20 focus-visible:ring-offset-0 coarse:h-11 sm:text-sm [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/5 coarse:size-9"
            >
              <X className="size-4" aria-hidden />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {canEdit && (
            <label className="flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-input/60 bg-card px-3 text-sm coarse:h-11">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
                className="size-4 accent-[hsl(var(--primary))]"
              />
              Show archived
            </label>
          )}
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <span className="sr-only sm:not-sr-only sm:shrink-0">Sort</span>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as Sort)}
              className="h-10 rounded-lg border border-input/60 bg-card px-2.5 text-sm text-foreground outline-none focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20 focus-visible:ring-offset-0 coarse:h-11"
            >
              {SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          {canEdit && (
            <Button className="h-10 coarse:h-11" onClick={openFilePicker}>
              {uploading ? <Loader2 className="animate-spin" aria-hidden /> : <Upload aria-hidden />}
              Upload
            </Button>
          )}
        </div>
      </div>

      <p className="mb-2 text-xs text-muted-foreground" aria-live="polite">
        {query
          ? `${plural(visible.length, "document")} match “${query.trim()}”`
          : `${plural(documents.length, "document")} · ${ready} ready to search`}
      </p>

      {visible.length === 0 ? (
        <div className="rounded-xl border border-dashed px-6 py-12 text-center">
          <p className="font-medium">
            {query ? `No documents match “${query.trim()}”` : "No archived documents"}
          </p>
          {query && (
            <Button variant="link" className="mt-1" onClick={() => setQuery("")}>
              Clear search
            </Button>
          )}
        </div>
      ) : (
        <>
          <DocumentTable documents={visible} />
          <ul className="space-y-2 md:hidden">
            {visible.map((d) => (
              <li key={d.document_id}>
                <DocumentCard document={d} />
              </li>
            ))}
          </ul>
        </>
      )}

      {canEdit && (
        <div className="mt-6 flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-input/50 px-5 py-5 text-center sm:flex-row sm:text-left">
          <Upload className="size-5 shrink-0 text-primary" aria-hidden />
          <p className="flex-1 text-sm text-muted-foreground">
            Drop files anywhere on this page to add them to {library.name}. {FORMATS_LABEL}, up to{" "}
            {MAX_FILE_MB} MB each. To update an existing document, open it and upload a new version.
          </p>
          <Button variant="outline" size="sm" className="h-9 bg-card coarse:h-11" onClick={openFilePicker}>
            Browse files
          </Button>
        </div>
      )}
    </>
  );
}

function LibraryPageSkeleton() {
  return (
    <PageShell>
      <Skeleton className="mb-3 h-4 w-32" />
      <Skeleton className="h-9 w-64" />
      <Skeleton className="mt-3 h-4 w-80 max-w-full" />
      <div className="mt-8">
        <LibrarySkeleton />
      </div>
    </PageShell>
  );
}

function TypeBadge({ document }: { document: LibraryDocument }) {
  return (
    <span className="inline-flex items-center rounded-md border bg-sidebar px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
      {fileTypeLabel(document.file_type, document.current_version?.original_filename)}
    </span>
  );
}

function VersionCell({ document: d }: { document: LibraryDocument }) {
  const current = d.current_version;
  return (
    <span className="font-mono text-[13px] tabular-nums">
      {current ? `v${current.version_no}` : "—"}
      {d.version_count > 1 && (
        <span className="ml-1.5 font-sans text-xs text-muted-foreground">of {d.version_count}</span>
      )}
    </span>
  );
}

function DocumentTable({ documents }: { documents: LibraryDocument[] }) {
  return (
    <div className="hidden overflow-hidden rounded-xl border bg-card shadow-sm md:block">
      <table className="w-full table-fixed text-sm">
        <caption className="sr-only">Library documents</caption>
        <colgroup>
          <col />
          <col className="w-28" />
          <col className="w-24" />
          <col className="w-36" />
          <col className="w-36" />
          <col className="w-10" />
        </colgroup>
        <thead className="bg-sidebar">
          <tr className="text-left text-xs text-muted-foreground">
            <th scope="col" className="px-4 py-2.5 font-medium">
              Title
            </th>
            <th scope="col" className="px-3 py-2.5 font-medium">
              Type
            </th>
            <th scope="col" className="px-3 py-2.5 font-medium">
              Version
            </th>
            <th scope="col" className="px-3 py-2.5 font-medium">
              Updated
            </th>
            <th scope="col" className="px-3 py-2.5 font-medium">
              Status
            </th>
            <th scope="col" className="px-2 py-2.5">
              <span className="sr-only">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {documents.map((d) => (
            <tr
              key={d.document_id}
              className="group relative border-t transition-colors focus-within:bg-foreground/[0.03] hover:bg-foreground/[0.03]"
            >
              <td className="px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-3">
                  <FileTypeIcon type={d.file_type} name={d.current_version?.original_filename} />
                  <div className="min-w-0">
                    <Link
                      href={documentHref(d.library_id, d.document_id)}
                      className="block truncate font-medium after:absolute after:inset-0 after:content-[''] focus-visible:outline-none group-hover:text-primary"
                      title={d.title}
                    >
                      {d.title}
                    </Link>
                    {d.current_version && d.current_version.original_filename !== d.title && (
                      <p className="truncate text-xs text-muted-foreground">
                        {d.current_version.original_filename}
                      </p>
                    )}
                  </div>
                </div>
              </td>
              <td className="px-3 py-2.5">
                <TypeBadge document={d} />
              </td>
              <td className="px-3 py-2.5">
                <VersionCell document={d} />
              </td>
              <td className="relative z-10 whitespace-nowrap px-3 py-2.5 text-muted-foreground">
                <RelativeDate iso={d.updated_at} />
              </td>
              <td className="px-3 py-2.5">
                <DocStateBadge state={docState(d)} />
              </td>
              <td className="px-2 py-2.5 text-muted-foreground">
                <ChevronRight
                  className="size-4 transition-transform group-hover:translate-x-0.5"
                  aria-hidden
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DocumentCard({ document: d }: { document: LibraryDocument }) {
  return (
    <Link
      href={documentHref(d.library_id, d.document_id)}
      className="flex items-center gap-3 rounded-xl border bg-card p-3 shadow-sm transition-colors hover:border-primary/40"
    >
      <FileTypeIcon type={d.file_type} name={d.current_version?.original_filename} size="lg" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={d.title}>
          {d.title}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <TypeBadge document={d} />
          <VersionCell document={d} />
          <DocStateBadge state={docState(d)} />
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Updated {relativeTime(parseDate(d.updated_at) ?? new Date())}
        </p>
      </div>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  );
}

function LibrarySkeleton() {
  return (
    <div className="space-y-4" role="status" aria-label="Loading documents">
      <div className="flex gap-3">
        <Skeleton className="h-10 flex-1 rounded-lg" />
        <Skeleton className="h-10 w-40 rounded-lg" />
      </div>
      <div className="overflow-hidden rounded-xl border bg-card">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 border-t px-4 py-3 first:border-t-0">
            <Skeleton className="size-7 rounded-md" />
            <Skeleton className="h-4 flex-1" />
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-4 w-20" />
          </div>
        ))}
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
