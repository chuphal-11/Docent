"use client";

import { Loader2, LogOut, Trash2, UserPlus, Users } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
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
import { Skeleton } from "@/components/ui/skeleton";
import {
  addMember,
  ApiError,
  createLibrary,
  deleteLibrary,
  listMembers,
  removeMember,
  updateLibrary,
  updateMemberRole,
} from "@/lib/api";
import { plural } from "@/lib/format";
import { canManageLibrary, libraryRoleLabel } from "@/lib/roles";
import type { Library, LibraryMember } from "@/lib/types";
import { cn } from "@/lib/utils";

import { useSession } from "./session-provider";
import { useWorkspace } from "./workspace-provider";

/** Create / edit / delete / leave a library, and manage who it is shared with. */

export const inputClass =
  "h-10 w-full rounded-lg border border-input/60 bg-card px-3 text-base outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20 coarse:h-11 sm:text-sm";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

// ------------------------------------------------------------ create / edit

export function LibraryFormDialog({
  open,
  onOpenChange,
  library,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Edit this library; omit to create one. */
  library?: Library | null;
  onSaved?: (library: Library) => void;
}) {
  const { upsertLibrary } = useWorkspace();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(library?.name ?? "");
    setDescription(library?.description ?? "");
    setError(null);
  }, [open, library]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Give the library a name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let saved: Library | null;
      if (library) {
        saved = await updateLibrary(library.library_id, { name: trimmed, description: description.trim() });
        saved = saved ?? { ...library, name: trimmed, description: description.trim() || null };
      } else {
        saved = await createLibrary({ name: trimmed, description: description.trim() || undefined });
      }
      upsertLibrary(saved);
      toast.success(library ? "Library updated" : `Created “${saved.name}”`);
      onOpenChange(false);
      onSaved?.(saved);
    } catch (err) {
      setError(errorMessage(err, "Couldn't save the library."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>{library ? "Edit library" : "New library"}</DialogTitle>
            <DialogDescription>
              {library
                ? "Rename the library or change its description. Members see the change right away."
                : "A library is a set of documents you can chat with. You can share it with others later."}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-5 space-y-4">
            <label className="block text-sm font-medium">
              Name
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={120}
                placeholder="e.g. Team handbook"
                className={cn(inputClass, "mt-1.5 font-normal")}
                aria-invalid={error ? true : undefined}
              />
            </label>
            <label className="block text-sm font-medium">
              Description <span className="font-normal text-muted-foreground">(optional)</span>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={500}
                rows={3}
                placeholder="What's in it, and who it's for"
                className={cn(inputClass, "mt-1.5 h-auto resize-none py-2 font-normal")}
              />
            </label>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter className="mt-6">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              {library ? "Save" : "Create library"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------ delete / leave

export function DeleteLibraryDialog({
  library,
  onOpenChange,
  onDeleted,
}: {
  library: Library | null;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  const { removeLibrary } = useWorkspace();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setTyped(""), [library]);

  const confirm = async () => {
    if (!library) return;
    setBusy(true);
    try {
      await deleteLibrary(library.library_id);
      removeLibrary(library.library_id);
      toast.success(`Deleted “${library.name}”`);
      onOpenChange(false);
      onDeleted?.();
    } catch (err) {
      const last = err instanceof ApiError && err.kind === "conflict";
      toast.error(last ? "This is your only library" : "Couldn't delete the library", {
        description: last
          ? "Create another library before deleting this one."
          : errorMessage(err, "Please try again."),
      });
    } finally {
      setBusy(false);
    }
  };

  const matches = library !== null && typed.trim() === library.name.trim();
  return (
    <AlertDialog open={library !== null} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{library?.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes {plural(library?.document_count ?? 0, "document")}, every version and
            their files. People it&apos;s shared with lose access, and chats that searched it will have less
            to search.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <label className="block text-sm">
          Type <span className="font-semibold">{library?.name}</span> to confirm
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className={cn(inputClass, "mt-1.5")}
            autoComplete="off"
          />
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            disabled={!matches || busy}
            onClick={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
            Delete library
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function LeaveLibraryDialog({
  library,
  onOpenChange,
  onLeft,
}: {
  library: Library | null;
  onOpenChange: (open: boolean) => void;
  onLeft?: () => void;
}) {
  const { user } = useSession();
  const { removeLibrary } = useWorkspace();
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    if (!library || !user) return;
    setBusy(true);
    try {
      await removeMember(library.library_id, user.id);
      removeLibrary(library.library_id);
      toast.success(`You left “${library.name}”`);
      onOpenChange(false);
      onLeft?.();
    } catch (err) {
      toast.error("Couldn't leave the library", { description: errorMessage(err, "Please try again.") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={library !== null} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Leave “{library?.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            You&apos;ll stop seeing its documents, and your chats won&apos;t search it any more. Ask{" "}
            {library?.owner_email ?? "the owner"} to share it again if you need it back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy || !user}
            onClick={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <LogOut aria-hidden />}
            Leave library
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ------------------------------------------------------------------ members

type Access = "viewer" | "editor";

export function MembersDialog({
  library,
  open,
  onOpenChange,
  onLeave,
}: {
  library: Library;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLeave?: () => void;
}) {
  const { user } = useSession();
  const { refreshLibraries } = useWorkspace();
  const owner = canManageLibrary(library.my_role);
  const [members, setMembers] = useState<LibraryMember[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Access>("viewer");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = async (signal?: AbortSignal) => {
    setLoadError(null);
    try {
      setMembers(await listMembers(library.library_id, signal));
    } catch (err) {
      if (signal?.aborted) return;
      setLoadError(errorMessage(err, "Couldn't load the members."));
    }
  };

  useEffect(() => {
    if (!open) return;
    setEmail("");
    setAddError(null);
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, library.library_id]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const value = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setAddError("Enter the email address they sign in with.");
      return;
    }
    if (members?.some((m) => m.email.toLowerCase() === value)) {
      setAddError("They already have access.");
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      await addMember(library.library_id, value, role);
      setEmail("");
      toast.success(`Shared with ${value}`, {
        description: role === "editor" ? "They can edit." : "They can view.",
      });
      await load();
      void refreshLibraries();
    } catch (err) {
      setAddError(
        err instanceof ApiError && err.kind === "not_found"
          ? "No one with that email has a Docent account yet. Ask them to sign up first."
          : errorMessage(err, "Couldn't share the library."),
      );
    } finally {
      setAdding(false);
    }
  };

  const change = async (m: LibraryMember, next: Access) => {
    if (m.role === next) return;
    setBusy(m.user_id);
    try {
      await updateMemberRole(library.library_id, m.user_id, next);
      setMembers((prev) => prev?.map((x) => (x.user_id === m.user_id ? { ...x, role: next } : x)) ?? prev);
      toast.success(`${m.email} ${next === "editor" ? "can now edit" : "can now only view"}`);
    } catch (err) {
      toast.error("Couldn't change their access", { description: errorMessage(err, "Please try again.") });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (m: LibraryMember) => {
    setBusy(m.user_id);
    try {
      await removeMember(library.library_id, m.user_id);
      setMembers((prev) => prev?.filter((x) => x.user_id !== m.user_id) ?? prev);
      toast.success(`Removed ${m.email}`);
      void refreshLibraries();
    } catch (err) {
      toast.error("Couldn't remove them", { description: errorMessage(err, "Please try again.") });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{owner ? `Share “${library.name}”` : `People in “${library.name}”`}</DialogTitle>
          <DialogDescription>
            {owner
              ? "Viewers can read and chat with these documents. Editors can also upload and change versions."
              : `Only the owner, ${library.owner_email ?? "who created it"}, can change who has access.`}
          </DialogDescription>
        </DialogHeader>

        {owner && (
          <form onSubmit={add} className="mt-2" noValidate>
            <label htmlFor="share-email" className="text-sm font-medium">
              Add someone by email
            </label>
            <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
              <input
                id="share-email"
                type="email"
                inputMode="email"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className={cn(inputClass, "flex-1")}
                aria-invalid={addError ? true : undefined}
                aria-describedby={addError ? "share-email-error" : undefined}
              />
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as Access)}
                aria-label="Access for the new member"
                className={cn(inputClass, "sm:w-32")}
              >
                <option value="viewer">Can view</option>
                <option value="editor">Can edit</option>
              </select>
              <Button type="submit" className="h-10 coarse:h-11" disabled={adding}>
                {adding ? <Loader2 className="animate-spin" aria-hidden /> : <UserPlus aria-hidden />}
                Share
              </Button>
            </div>
            {addError && (
              <p id="share-email-error" role="alert" className="mt-1.5 text-sm text-destructive">
                {addError}
              </p>
            )}
          </form>
        )}

        <div className="mt-4">
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Users className="size-3.5" aria-hidden />
            {members ? plural(members.length, "person", "people") + " with access" : "People with access"}
          </h3>
          {loadError ? (
            <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {loadError}{" "}
              <button type="button" className="font-medium underline" onClick={() => void load()}>
                Try again
              </button>
            </p>
          ) : !members ? (
            <div className="space-y-2">
              <Skeleton className="h-11 w-full rounded-lg" />
              <Skeleton className="h-11 w-full rounded-lg" />
            </div>
          ) : (
            <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border">
              {members.map((m) => {
                const self = m.user_id === user?.id;
                return (
                  <li key={m.user_id} className="flex items-center gap-3 px-3 py-2">
                    <span
                      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold uppercase text-primary"
                      aria-hidden
                    >
                      {m.email.slice(0, 1) || "?"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium" title={m.email}>
                        {m.email}
                        {self && <span className="ml-1.5 font-normal text-muted-foreground">(you)</span>}
                      </span>
                    </span>
                    {m.is_owner ? (
                      <span className="shrink-0 text-xs font-medium text-muted-foreground">Owner</span>
                    ) : owner ? (
                      <span className="flex shrink-0 items-center gap-1">
                        <select
                          value={m.role}
                          disabled={busy === m.user_id}
                          onChange={(e) => void change(m, e.target.value as Access)}
                          aria-label={`Access for ${m.email}`}
                          className="h-8 rounded-md border border-input/60 bg-card px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary/20 coarse:h-10"
                        >
                          <option value="viewer">Can view</option>
                          <option value="editor">Can edit</option>
                        </select>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-8 text-muted-foreground hover:text-destructive coarse:size-10"
                          aria-label={`Remove ${m.email}`}
                          disabled={busy === m.user_id}
                          onClick={() => void remove(m)}
                        >
                          {busy === m.user_id ? (
                            <Loader2 className="animate-spin" aria-hidden />
                          ) : (
                            <Trash2 aria-hidden />
                          )}
                        </Button>
                      </span>
                    ) : (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {libraryRoleLabel(m.role)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <DialogFooter className="mt-2 gap-2 sm:justify-between">
          {!owner && onLeave ? (
            <Button variant="outline" className="text-destructive hover:text-destructive" onClick={onLeave}>
              <LogOut aria-hidden />
              Leave library
            </Button>
          ) : (
            <span />
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
