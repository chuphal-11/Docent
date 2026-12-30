"use client";

import {
  AlertTriangle,
  Eye,
  Library as LibraryIcon,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Share2,
  Trash2,
  UserRound,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { fmtBytes, plural } from "@/lib/format";
import { canManageLibrary, libraryRoleLabel } from "@/lib/roles";
import type { Library, LibraryRole } from "@/lib/types";
import { cn } from "@/lib/utils";

import { DeleteLibraryDialog, LeaveLibraryDialog, LibraryFormDialog, MembersDialog } from "./library-dialogs";
import { PageHeader, PageShell } from "./page-shell";
import { RelativeDate } from "./relative-date";
import { libraryHref } from "./routes";
import { useTick } from "./use-now";
import { useWorkspace } from "./workspace-provider";

/** The caller's access to a library, as a small badge. */
export function LibraryRoleBadge({ role, className }: { role: LibraryRole; className?: string }) {
  const Icon = role === "owner" ? UserRound : role === "editor" ? Pencil : Eye;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
        role === "owner"
          ? "bg-primary/10 text-primary"
          : role === "editor"
            ? "bg-brass/15 text-brass"
            : "bg-muted text-muted-foreground",
        className,
      )}
    >
      <Icon className="size-3" aria-hidden />
      {libraryRoleLabel(role)}
    </span>
  );
}

/** /app/library: the libraries the user owns, then those shared with them. */
export function LibrariesView() {
  const { libraries, librariesStatus, librariesError, refreshLibraries } = useWorkspace();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Library | null>(null);
  const [sharing, setSharing] = useState<Library | null>(null);
  const [deleting, setDeleting] = useState<Library | null>(null);
  const [leaving, setLeaving] = useState<Library | null>(null);
  useTick(60_000);

  const owned = libraries.filter((l) => l.is_owner);
  const shared = libraries.filter((l) => !l.is_owner);
  const loading = librariesStatus === "loading" && libraries.length === 0;

  const actions = {
    onEdit: setEditing,
    onShare: setSharing,
    onDelete: setDeleting,
    onLeave: setLeaving,
  };

  return (
    <PageShell>
      <PageHeader
        title="Libraries"
        description="Each library is a set of documents Docent can answer from. Keep your own, and open the ones others share with you."
        actions={
          <Button className="h-10 coarse:h-11" onClick={() => setCreating(true)}>
            <Plus aria-hidden />
            New library
          </Button>
        }
      />

      {librariesStatus === "error" && libraries.length === 0 ? (
        <div className="flex flex-col items-center rounded-2xl border border-destructive/30 bg-destructive/[0.05] px-6 py-14 text-center">
          <AlertTriangle className="size-6 text-destructive" aria-hidden />
          <h2 className="mt-4 text-xl font-semibold tracking-tight">Couldn&apos;t load your libraries</h2>
          <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">
            {librariesError || "The server didn't respond."}
          </p>
          <Button
            variant="outline"
            className="mt-6 h-10 bg-card coarse:h-11"
            onClick={() => void refreshLibraries()}
          >
            <RefreshCw aria-hidden />
            Try again
          </Button>
        </div>
      ) : loading ? (
        <div
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
          role="status"
          aria-label="Loading libraries"
        >
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-40 rounded-xl" />
          ))}
        </div>
      ) : (
        <div className="space-y-10">
          <section aria-labelledby="owned-heading">
            <h2 id="owned-heading" className="mb-3 text-sm font-medium text-muted-foreground">
              Your libraries
            </h2>
            {owned.length === 0 ? (
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="flex w-full flex-col items-center rounded-xl border-2 border-dashed border-input/50 px-6 py-10 text-center transition-colors hover:border-primary/40"
              >
                <Plus className="size-5 text-primary" aria-hidden />
                <span className="mt-2 font-medium">Create your first library</span>
                <span className="mt-1 text-sm text-muted-foreground">
                  Upload documents into it, then chat with them.
                </span>
              </button>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {owned.map((l) => (
                  <li key={l.library_id}>
                    <LibraryCard library={l} {...actions} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="shared-heading">
            <h2 id="shared-heading" className="mb-3 text-sm font-medium text-muted-foreground">
              Shared with you
            </h2>
            {shared.length === 0 ? (
              <p className="rounded-xl border border-dashed px-6 py-8 text-center text-sm text-muted-foreground">
                Nothing yet. When someone shares a library with your email, it shows up here.
              </p>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {shared.map((l) => (
                  <li key={l.library_id}>
                    <LibraryCard library={l} {...actions} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      <LibraryFormDialog open={creating} onOpenChange={setCreating} />
      <LibraryFormDialog
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        library={editing}
      />
      {sharing && (
        <MembersDialog
          library={sharing}
          open
          onOpenChange={(o) => !o && setSharing(null)}
          onLeave={() => {
            setLeaving(sharing);
            setSharing(null);
          }}
        />
      )}
      <DeleteLibraryDialog library={deleting} onOpenChange={(o) => !o && setDeleting(null)} />
      <LeaveLibraryDialog library={leaving} onOpenChange={(o) => !o && setLeaving(null)} />
    </PageShell>
  );
}

function LibraryCard({
  library: l,
  onEdit,
  onShare,
  onDelete,
  onLeave,
}: {
  library: Library;
  onEdit: (l: Library) => void;
  onShare: (l: Library) => void;
  onDelete: (l: Library) => void;
  onLeave: (l: Library) => void;
}) {
  const owner = canManageLibrary(l.my_role);
  return (
    <div className="group relative flex h-full flex-col rounded-xl border bg-card p-4 shadow-sm transition-colors focus-within:border-primary/40 hover:border-primary/40">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <LibraryIcon className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <Link
            href={libraryHref(l.library_id)}
            className="block truncate font-medium after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:outline-none group-hover:text-primary"
            title={l.name}
          >
            {l.name}
          </Link>
          <p className="truncate text-xs text-muted-foreground">
            {l.is_owner ? "Owned by you" : `Shared by ${l.owner_email ?? "someone"}`}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="relative z-10 -mr-1.5 -mt-1 size-8 text-muted-foreground coarse:size-10"
              aria-label={`Actions for ${l.name}`}
            >
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem className="gap-2" onSelect={() => onShare(l)}>
              <Share2 className="size-4" aria-hidden />
              {owner ? "Share…" : "People…"}
            </DropdownMenuItem>
            {owner ? (
              <>
                <DropdownMenuItem className="gap-2" onSelect={() => onEdit(l)}>
                  <Pencil className="size-4" aria-hidden />
                  Rename…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="gap-2 text-destructive focus:bg-destructive/10 focus:text-destructive"
                  onSelect={() => onDelete(l)}
                >
                  <Trash2 className="size-4" aria-hidden />
                  Delete…
                </DropdownMenuItem>
              </>
            ) : (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="gap-2" onSelect={() => onLeave(l)}>
                  <LogOut className="size-4" aria-hidden />
                  Leave library
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {l.description && <p className="mt-3 line-clamp-2 text-sm text-muted-foreground">{l.description}</p>}
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-4 text-xs text-muted-foreground">
        <LibraryRoleBadge role={l.my_role} />
        <span className="tabular-nums">{plural(l.document_count, "document")}</span>
        <span className="tabular-nums">{fmtBytes(l.size_bytes)}</span>
        {l.member_count > 0 && <span className="tabular-nums">{plural(l.member_count, "member")}</span>}
        <span className="relative z-10 ml-auto">
          <RelativeDate iso={l.updated_at} />
        </span>
      </div>
    </div>
  );
}
