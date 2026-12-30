"use client";

import {
  Activity,
  Check,
  Copy,
  KeyRound,
  Link2,
  Loader2,
  LayoutDashboard,
  MoreHorizontal,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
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
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ApiError,
  createUser,
  deleteUser,
  getAdminStats,
  getAudit,
  listUsers,
  updateUserRole,
} from "@/lib/api";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth";
import { fmtBytes, fmtInt, plural } from "@/lib/format";
import type { AdminStats, AdminUser, AuditItem, CreatedUser, Role } from "@/lib/types";
import { cn } from "@/lib/utils";

import { ActivityList, ActivitySkeleton } from "./activity-list";
import { PageHeader, PageShell } from "./page-shell";
import { RelativeDate } from "./relative-date";
import { useSession } from "./session-provider";
import { RoleBadge } from "./sidebar";
import { useWorkspace } from "./workspace-provider";

type Tab = "overview" | "users" | "activity";
const TABS: Tab[] = ["overview", "users", "activity"];

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** /app/admin: overview, users and the audit log. Admins only (members get a 403). */
export function AdminView() {
  const { isAdmin, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const raw = params.get("tab");
  const tab: Tab = TABS.includes(raw as Tab) ? (raw as Tab) : "overview";

  if (status === "loading") {
    return (
      <PageShell>
        <Skeleton className="h-9 w-40" />
        <Skeleton className="mt-8 h-40 w-full rounded-xl" />
      </PageShell>
    );
  }
  if (!isAdmin) return <Forbidden />;

  return (
    <PageShell>
      <PageHeader
        title="Admin"
        description="People, usage and the audit log. Libraries belong to their owners; admins don't get access to them."
      />
      <Tabs
        value={tab}
        onValueChange={(v) =>
          router.replace(`${pathname}${v === "overview" ? "" : `?tab=${v}`}`, { scroll: false })
        }
      >
        <TabsList className="h-auto bg-muted/70 p-1">
          <TabsTrigger value="overview" className="h-9 gap-1.5 px-3.5 coarse:h-11">
            <LayoutDashboard className="size-4" aria-hidden />
            Overview
          </TabsTrigger>
          <TabsTrigger value="users" className="h-9 gap-1.5 px-3.5 coarse:h-11">
            <Users className="size-4" aria-hidden />
            Users
          </TabsTrigger>
          <TabsTrigger value="activity" className="h-9 gap-1.5 px-3.5 coarse:h-11">
            <Activity className="size-4" aria-hidden />
            Activity
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="mt-6">
          <Overview />
        </TabsContent>
        <TabsContent value="users" className="mt-6">
          <UsersPanel />
        </TabsContent>
        <TabsContent value="activity" className="mt-6">
          <ActivityPanel />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}

export function Forbidden() {
  useEffect(() => {
    document.title = "Admins only · Docent";
  }, []);
  return (
    <div className="flex h-full items-center justify-center px-6">
      <div className="max-w-sm text-center">
        <p className="font-mono text-sm text-brass">403</p>
        <span className="mx-auto mt-4 flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
          <ShieldAlert className="size-5" aria-hidden />
        </span>
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">Admins only</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          This area is for workspace admins. If you need access, ask an admin to change your role.
        </p>
        <Button asChild variant="outline" className="mt-6 h-10 bg-card coarse:h-11">
          <Link href="/app">Back to chat</Link>
        </Button>
      </div>
    </div>
  );
}

/** Load data for one panel with loading / error states and a reload. */
function useLoader<T>(fn: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    fn(controller.signal)
      .then((d) => {
        if (controller.signal.aborted) return;
        setData(d);
        setError(null);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setError(errorMessage(e, "Couldn't load this."));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, setData, error, loading, reload };
}

function PanelError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      className="flex flex-col items-center rounded-xl border border-destructive/30 bg-destructive/[0.05] px-6 py-10 text-center"
      role="alert"
    >
      <p className="font-medium">{message}</p>
      <Button variant="outline" size="sm" className="mt-4 h-9 bg-card coarse:h-11" onClick={onRetry}>
        <RefreshCw aria-hidden />
        Try again
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- overview

function Overview() {
  const { data, error, loading, reload } = useLoader<AdminStats>((s) => getAdminStats(s));
  if (error && !data) return <PanelError message={error} onRetry={reload} />;
  const tiles: { label: string; value: number | undefined; sub: string }[] = [
    { label: "People", value: data?.users, sub: `${fmtInt(data?.admins ?? 0)} admins` },
    {
      label: "Libraries",
      value: data?.libraries,
      sub: `${fmtBytes(data?.storage_bytes ?? 0)} of files stored`,
    },
    { label: "Documents", value: data?.documents, sub: `${fmtInt(data?.versions ?? 0)} versions stored` },
    { label: "Conversations", value: data?.conversations, sub: "Across all accounts" },
    {
      label: "Questions today",
      value: data?.questions_today,
      sub: `${fmtInt(data?.questions_7d ?? 0)} in the last 7 days`,
    },
  ];
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-xl border bg-card p-4 shadow-sm">
            <p className="text-xs font-medium text-muted-foreground">{t.label}</p>
            {loading && !data ? (
              <Skeleton className="mt-2 h-8 w-16" />
            ) : (
              <p className="mt-1.5 text-2xl font-semibold tabular-nums tracking-tight">
                {fmtInt(t.value ?? 0)}
              </p>
            )}
            <p className="mt-1 text-xs text-muted-foreground">{t.sub}</p>
          </div>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <QuickLink
          href="/app/admin?tab=users"
          icon={UserPlus}
          title="Add people"
          body="People can sign up themselves. You can also create accounts or invite links."
        />
        <QuickLink
          href="/app/admin?tab=activity"
          icon={ShieldCheck}
          title="Audit log"
          body="Every upload, version and access change."
        />
        <QuickLink
          href="/app/insights"
          icon={Activity}
          title="Usage and latency"
          body="See everyone's answer times in Insights."
        />
      </div>
    </div>
  );
}

function QuickLink({
  href,
  icon: Icon,
  title,
  body,
}: {
  href: string;
  icon: typeof Activity;
  title: string;
  body: string;
}) {
  return (
    <Link
      href={href}
      className="group flex items-start gap-3 rounded-xl border bg-card p-4 shadow-sm transition-colors hover:border-primary/40 hover:bg-accent/30"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <Icon className="size-4" aria-hidden />
      </span>
      <span>
        <span className="block text-sm font-medium group-hover:text-primary">{title}</span>
        <span className="block text-xs text-muted-foreground">{body}</span>
      </span>
    </Link>
  );
}

// ------------------------------------------------------------------- users

function UsageText({ user }: { user: AdminUser }) {
  return (
    <span className="tabular-nums">
      {plural(user.library_count, "library", "libraries")} · {plural(user.document_count, "doc")} ·{" "}
      {fmtBytes(user.storage_bytes)}
    </span>
  );
}

function UsersPanel() {
  const { user: me } = useSession();
  const { data, setData, error, loading, reload } = useLoader<AdminUser[]>((s) => listUsers(s));
  const [addOpen, setAddOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<AdminUser | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const changeRole = async (u: AdminUser, role: Role) => {
    if (u.role === role) return;
    setBusy(u.user_id);
    try {
      await updateUserRole(u.user_id, role);
      setData((prev) => prev?.map((x) => (x.user_id === u.user_id ? { ...x, role } : x)) ?? prev);
      toast.success(`${u.email} is now ${role === "admin" ? "an admin" : "a member"}`);
    } catch (e) {
      const lastAdmin = e instanceof ApiError && e.kind === "conflict";
      toast.error(lastAdmin ? "Can't remove the last admin" : "Couldn't change the role", {
        description: lastAdmin
          ? "Make someone else an admin first, so the workspace always has one."
          : errorMessage(e, "Please try again."),
      });
    } finally {
      setBusy(null);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const u = pendingDelete;
    setBusy(u.user_id);
    try {
      await deleteUser(u.user_id);
      setData((prev) => prev?.filter((x) => x.user_id !== u.user_id) ?? prev);
      toast.success(`Deleted ${u.email}`, { description: "Their account and conversations were removed." });
      setPendingDelete(null);
    } catch (e) {
      toast.error("Couldn't delete the user", { description: errorMessage(e, "Please try again.") });
    } finally {
      setBusy(null);
    }
  };

  const users = data ?? [];
  const admins = users.filter((u) => u.role === "admin").length;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="flex-1 text-sm text-muted-foreground">
          {data ? `${fmtInt(users.length)} people · ${fmtInt(admins)} admins` : "Loading…"}
        </p>
        <Button
          variant="outline"
          size="icon"
          className="size-10 bg-card coarse:size-11"
          aria-label="Refresh"
          onClick={reload}
        >
          <RefreshCw className={cn(loading && "animate-spin")} aria-hidden />
        </Button>
        <Button className="h-10 coarse:h-11" onClick={() => setAddOpen(true)}>
          <UserPlus aria-hidden />
          Add user
        </Button>
      </div>

      {error && !data ? (
        <PanelError message={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full rounded-lg" />
          ))}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
          <table className="w-full text-sm">
            <caption className="sr-only">People with access</caption>
            <thead className="hidden bg-sidebar md:table-header-group">
              <tr className="text-left text-xs text-muted-foreground">
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Person
                </th>
                <th scope="col" className="px-3 py-2.5 font-medium">
                  Role
                </th>
                <th scope="col" className="hidden px-3 py-2.5 font-medium lg:table-cell">
                  Usage
                </th>
                <th scope="col" className="px-3 py-2.5 font-medium">
                  Last sign-in
                </th>
                <th scope="col" className="px-3 py-2.5 font-medium">
                  Last seen
                </th>
                <th scope="col" className="w-12 px-3 py-2.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const self = u.user_id === me?.id;
                return (
                  <tr key={u.user_id} className="border-t first:border-t-0 md:first:border-t">
                    <td className="px-4 py-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium" title={u.email}>
                          {u.email}
                        </span>
                        {self && (
                          <span className="shrink-0 rounded-full border px-1.5 text-[10px] font-medium text-muted-foreground">
                            You
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground md:hidden">
                        <RoleBadge role={u.role} />
                        <span>
                          Seen <RelativeDate iso={u.last_seen_at} />
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground lg:hidden">
                        <UsageText user={u} />
                      </p>
                    </td>
                    <td className="hidden px-3 py-3 md:table-cell">
                      <RoleBadge role={u.role} />
                    </td>
                    <td className="hidden whitespace-nowrap px-3 py-3 text-muted-foreground lg:table-cell">
                      <UsageText user={u} />
                    </td>
                    <td className="hidden whitespace-nowrap px-3 py-3 text-muted-foreground md:table-cell">
                      {u.last_sign_in_at ? <RelativeDate iso={u.last_sign_in_at} /> : <span>Never</span>}
                    </td>
                    <td className="hidden whitespace-nowrap px-3 py-3 text-muted-foreground md:table-cell">
                      {u.last_seen_at ? <RelativeDate iso={u.last_seen_at} /> : <span>Never</span>}
                    </td>
                    <td className="px-2 py-2 text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-9 text-muted-foreground coarse:size-11"
                            aria-label={`Actions for ${u.email}`}
                            disabled={busy === u.user_id}
                          >
                            {busy === u.user_id ? (
                              <Loader2 className="animate-spin" aria-hidden />
                            ) : (
                              <MoreHorizontal aria-hidden />
                            )}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-52">
                          <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
                            Role
                          </DropdownMenuLabel>
                          <DropdownMenuRadioGroup
                            value={u.role}
                            onValueChange={(v) => void changeRole(u, v as Role)}
                          >
                            <DropdownMenuRadioItem value="member">Member</DropdownMenuRadioItem>
                            <DropdownMenuRadioItem value="admin">Admin</DropdownMenuRadioItem>
                          </DropdownMenuRadioGroup>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="gap-2 text-destructive focus:bg-destructive/10 focus:text-destructive"
                            disabled={self}
                            onSelect={() => setPendingDelete(u)}
                          >
                            <Trash2 className="size-4" aria-hidden />
                            {self ? "Can't delete yourself" : "Delete user…"}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <AddUserDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        onCreated={(u) => {
          setData((prev) =>
            prev
              ? [
                  ...prev.filter((x) => x.user_id !== u.user_id),
                  {
                    user_id: u.user_id,
                    email: u.email,
                    role: u.role,
                    created_at: new Date().toISOString(),
                    last_sign_in_at: null,
                    last_seen_at: null,
                    library_count: 0,
                    document_count: 0,
                    storage_bytes: 0,
                  },
                ]
              : prev,
          );
        }}
      />

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && busy === null && setPendingDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {pendingDelete?.email}?</AlertDialogTitle>
            <AlertDialogDescription>
              Their account and all of their conversations will be removed, and libraries they own may be
              deleted with them (including for people they shared them with). Documents they uploaded to other
              people&apos;s libraries stay there. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={busy !== null}
              onClick={(e) => {
                e.preventDefault();
                void confirmDelete();
              }}
            >
              {busy !== null && <Loader2 className="animate-spin" aria-hidden />}
              Delete user
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

const inputClass =
  "h-10 w-full rounded-lg border border-input/70 bg-card px-3 text-base outline-none placeholder:text-muted-foreground focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20 sm:text-sm";

function Choice({
  name,
  value,
  checked,
  onChange,
  icon,
  title,
  body,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  icon?: ReactNode;
  title: string;
  body: string;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
        checked ? "border-primary/60 bg-primary/[0.05]" : "hover:bg-foreground/[0.03]",
      )}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        className="mt-0.5 size-4 accent-[hsl(var(--primary))]"
      />
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          {icon}
          {title}
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{body}</span>
      </span>
    </label>
  );
}

function AddUserDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (u: CreatedUser) => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [mode, setMode] = useState<"password" | "invite">("invite");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedUser | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) return;
    const t = setTimeout(() => {
      setEmail("");
      setRole("member");
      setMode("invite");
      setPassword("");
      setError(null);
      setCreated(null);
      setCopied(false);
    }, 200);
    return () => clearTimeout(t);
  }, [open]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (mode === "password" && password.length < MIN_PASSWORD_LENGTH) {
      setError(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const u = await createUser({
        email: email.trim(),
        role,
        password: mode === "password" ? password : undefined,
      });
      onCreated(u);
      setCreated(u);
      if (!u.invite_link)
        toast.success(`Added ${u.email}`, { description: "They can sign in with the password you set." });
    } catch (err) {
      setError(errorMessage(err, "Couldn't add the user."));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.success("Invite link copied");
    } catch {
      toast.error("Couldn't copy", { description: "Select the link and copy it manually." });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-w-lg">
        {created?.invite_link ? (
          <>
            <DialogHeader>
              <DialogTitle>Invite link for {created.email}</DialogTitle>
              <DialogDescription>
                Docent doesn&apos;t email it. Send this link to them yourself (chat, email…). It opens a page
                where they choose a password.
              </DialogDescription>
            </DialogHeader>
            <div className="rounded-lg border bg-sidebar p-3">
              <p className="break-all font-mono text-xs leading-relaxed" data-testid="invite-link">
                {created.invite_link}
              </p>
            </div>
            <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
              This is shown only once and works for a limited time. If it expires, add the user again to get a
              new link.
            </p>
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Done
              </Button>
              <Button onClick={() => void copy(created.invite_link!)}>
                {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                {copied ? "Copied" : "Copy link"}
              </Button>
            </DialogFooter>
          </>
        ) : created ? (
          <>
            <DialogHeader>
              <DialogTitle>{created.email} can sign in now</DialogTitle>
              <DialogDescription>
                Share the password with them securely. They can change it in Settings after signing in.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>Add a user</DialogTitle>
              <DialogDescription>
                Anyone can create their own account at /signup. Use this to set one up for someone else: they
                appear in the list right away.
              </DialogDescription>
            </DialogHeader>
            <div className="mt-5 space-y-5">
              {error && (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2.5 text-sm"
                >
                  {error}
                </p>
              )}
              <label className="block text-sm">
                <span className="mb-1.5 block font-medium">Email</span>
                <input
                  type="email"
                  required
                  autoFocus
                  autoComplete="off"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  className={inputClass}
                />
              </label>
              <fieldset>
                <legend className="mb-2 text-sm font-medium">Role</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Choice
                    name="role"
                    value="member"
                    checked={role === "member"}
                    onChange={() => setRole("member")}
                    title="Member"
                    body="Gets their own library and can be added to others."
                  />
                  <Choice
                    name="role"
                    value="admin"
                    checked={role === "admin"}
                    onChange={() => setRole("admin")}
                    title="Admin"
                    body="Also manages people and sees usage and the audit log."
                  />
                </div>
              </fieldset>
              <fieldset>
                <legend className="mb-2 text-sm font-medium">How they get in</legend>
                <div className="grid gap-2">
                  <Choice
                    name="mode"
                    value="invite"
                    checked={mode === "invite"}
                    onChange={() => setMode("invite")}
                    icon={<Link2 className="size-4 text-primary" aria-hidden />}
                    title="Create invite link"
                    body="You get a one-time link to send them; they choose their own password."
                  />
                  <Choice
                    name="mode"
                    value="password"
                    checked={mode === "password"}
                    onChange={() => setMode("password")}
                    icon={<KeyRound className="size-4 text-primary" aria-hidden />}
                    title="Set a password now"
                    body="The account is ready immediately. No email is sent."
                  />
                </div>
              </fieldset>
              {mode === "password" && (
                <label className="block text-sm">
                  <span className="mb-1.5 block font-medium">Password</span>
                  <input
                    type="text"
                    required
                    minLength={MIN_PASSWORD_LENGTH}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={cn(inputClass, "font-mono")}
                  />
                  <span className="mt-1.5 block text-xs text-muted-foreground">
                    At least {MIN_PASSWORD_LENGTH} characters. Shown in plain text so you can copy it.
                  </span>
                </label>
              )}
            </div>
            <DialogFooter className="mt-6 gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !email.trim()}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : <UserPlus aria-hidden />}
                {mode === "invite" ? "Create invite link" : "Add user"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- activity

function ActivityPanel() {
  const { hrefForDocument } = useWorkspace();
  const { data, error, loading, reload } = useLoader<AuditItem[]>((s) => getAudit(100, s));
  if (error && !data) return <PanelError message={error} onRetry={reload} />;
  if (loading && !data) return <ActivitySkeleton />;
  // Admins have no implicit library access: only documents they can open are links.
  return <ActivityList items={data ?? []} hrefForDocument={hrefForDocument} />;
}
