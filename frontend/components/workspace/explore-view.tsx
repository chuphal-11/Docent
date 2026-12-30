"use client";

import { AlertTriangle, ListTree, Network, RefreshCw, ScatterChart } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getLibraryMap, getLibraryTree, isAbortError } from "@/lib/api";
import { plural } from "@/lib/format";
import type { LibraryMap, LibraryTree } from "@/lib/types";

import { ExploreMap } from "./explore-map";
import { ExploreTree } from "./explore-tree";
import { PageHeader, PageShell } from "./page-shell";
import { useWorkspace } from "./workspace-provider";

/**
 * /app/explore: pick a library (`?library=`), then browse it as a Tree (default) or
 * a 2D Map (`?view=map`). Data loads per library and per view, on demand.
 */

type ExploreTab = "tree" | "map";

type Load<T> = {
  status: "idle" | "loading" | "ready" | "error";
  data: T | null;
  error: string | null;
  /** `${libraryId}:${nonce}` the data belongs to. */
  key: string | null;
};

/** Loads once per library (and per Retry), only while its tab is shown. */
function useLibraryData<T>(
  libraryId: string | null,
  enabled: boolean,
  fetcher: (id: string, signal: AbortSignal) => Promise<T>,
) {
  const [state, setState] = useState<Load<T>>({ status: "idle", data: null, error: null, key: null });
  const [nonce, setNonce] = useState(0);
  const key = libraryId ? `${libraryId}:${nonce}` : null;
  const loadedKey = state.status === "ready" ? state.key : null;

  useEffect(() => {
    if (!libraryId || !enabled || !key || loadedKey === key) return;
    const controller = new AbortController();
    const sameLibrary = (k: string | null) => k?.startsWith(`${libraryId}:`) ?? false;
    setState((s) => ({ status: "loading", error: null, key, data: sameLibrary(s.key) ? s.data : null }));
    fetcher(libraryId, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setState({ status: "ready", data, error: null, key });
      })
      .catch((e) => {
        if (controller.signal.aborted || isAbortError(e)) return;
        setState({
          status: "error",
          data: null,
          error: e instanceof Error ? e.message : "Couldn't load this view.",
          key,
        });
      });
    return () => controller.abort();
  }, [libraryId, enabled, fetcher, key, loadedKey]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const mine = libraryId !== null && (state.key?.startsWith(`${libraryId}:`) ?? false);
  return mine
    ? { ...state, reload }
    : { status: "idle" as const, data: null, error: null, key: null, reload };
}

const fetchTree = (id: string, signal: AbortSignal) => getLibraryTree(id, signal);
const fetchMap = (id: string, signal: AbortSignal) => getLibraryMap(id, 1500, signal);

export function ExploreView() {
  const { libraries, librariesStatus, librariesError, refreshLibraries } = useWorkspace();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const view: ExploreTab = params.get("view") === "map" ? "map" : "tree";
  const requested = params.get("library");
  const library = libraries.find((l) => l.library_id === requested) ?? libraries[0] ?? null;
  const libraryId = library?.library_id ?? null;

  const setParams = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) next.delete(k);
        else next.set(k, v);
      }
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [params, pathname, router],
  );

  const tree = useLibraryData<LibraryTree>(libraryId, view === "tree", fetchTree);
  const map = useLibraryData<LibraryMap>(libraryId, view === "map", fetchMap);

  const header = (
    <PageHeader
      title="Explore"
      description="See what a library holds: every document, its versions and sections, or a map of its passages."
    />
  );

  if (librariesStatus === "loading" && libraries.length === 0) {
    return (
      <PageShell>
        {header}
        <Skeleton className="mb-4 h-10 w-72" />
        <Skeleton className="h-80 w-full rounded-xl" />
      </PageShell>
    );
  }

  if (librariesStatus === "error" && libraries.length === 0) {
    return (
      <PageShell>
        {header}
        <ErrorBox
          message={librariesError ?? "Couldn't load your libraries."}
          onRetry={() => void refreshLibraries()}
        />
      </PageShell>
    );
  }

  if (!library) {
    return (
      <PageShell>
        {header}
        <div className="rounded-xl border border-dashed px-6 py-12 text-center">
          <Network className="mx-auto size-6 text-muted-foreground" aria-hidden />
          <p className="mt-2 font-medium">No libraries yet</p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
            Create a library and add documents to explore them here.
          </p>
          <Button asChild className="mt-4">
            <Link href="/app/library">Go to libraries</Link>
          </Button>
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell className="max-w-6xl">
      {header}
      <Tabs value={view} onValueChange={(v) => setParams({ view: v === "map" ? "map" : null })}>
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="min-w-0 text-sm sm:w-80">
            <span className="mb-1.5 block font-medium">Library</span>
            <select
              value={library.library_id}
              onChange={(e) => setParams({ library: e.target.value })}
              className="h-10 w-full rounded-lg border border-input/60 bg-card px-2.5 text-sm outline-none focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20 coarse:h-11"
            >
              {libraries.map((l) => (
                <option key={l.library_id} value={l.library_id}>
                  {l.name}
                  {l.is_owner ? "" : ` · shared by ${l.owner_email ?? "someone"}`} (
                  {plural(l.document_count, "doc")})
                </option>
              ))}
            </select>
          </label>
          <div className="flex-1" />
          <TabsList className="h-auto self-start bg-muted/70 p-1 sm:self-auto">
            <TabsTrigger value="tree" className="h-9 gap-1.5 px-3.5 coarse:h-11">
              <ListTree className="size-4" aria-hidden />
              Tree
            </TabsTrigger>
            <TabsTrigger value="map" className="h-9 gap-1.5 px-3.5 coarse:h-11">
              <ScatterChart className="size-4" aria-hidden />
              Map
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="tree" className="mt-0">
          {tree.status === "error" ? (
            <ErrorBox message={tree.error ?? "Couldn't load the tree."} onRetry={tree.reload} />
          ) : tree.data ? (
            <div
              className={tree.status === "loading" ? "opacity-60 transition-opacity" : undefined}
              aria-busy={tree.status === "loading"}
            >
              <ExploreTree tree={tree.data} />
            </div>
          ) : (
            <TreeSkeleton />
          )}
        </TabsContent>

        <TabsContent value="map" className="mt-0">
          {map.status === "error" ? (
            <ErrorBox message={map.error ?? "Couldn't load the map."} onRetry={map.reload} />
          ) : map.data ? (
            <div
              className={map.status === "loading" ? "opacity-60 transition-opacity" : undefined}
              aria-busy={map.status === "loading"}
            >
              <ExploreMap libraryId={library.library_id} map={map.data} />
            </div>
          ) : (
            <div aria-busy className="space-y-3">
              <Skeleton className="h-[420px] w-full rounded-xl" />
              <p className="text-center text-xs text-muted-foreground">
                Placing passages… large libraries take a few seconds.
              </p>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}

function TreeSkeleton() {
  return (
    <div className="space-y-2 rounded-xl border bg-card p-4 shadow-sm" aria-busy>
      <Skeleton className="h-6 w-56" />
      {Array.from({ length: 5 }).map((_, i) => (
        <Skeleton key={i} className="ml-6 h-6" style={{ width: `${60 - i * 6}%` }} />
      ))}
    </div>
  );
}

function ErrorBox({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      className="flex flex-col items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-6 py-10 text-center"
      role="alert"
    >
      <AlertTriangle className="size-5 text-destructive" aria-hidden />
      <p className="text-sm">{message}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw aria-hidden />
        Try again
      </Button>
    </div>
  );
}
