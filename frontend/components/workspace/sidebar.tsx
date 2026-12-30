"use client";

import {
  ChevronsUpDown,
  Loader2,
  LogOut,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Search,
  Settings,
  SquarePen,
  Trash2,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { LogoMark } from "@/components/brand/logo";
import { ThemeToggle } from "@/components/theme-toggle";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { fmtInt, plural } from "@/lib/format";
import { resolveConversationId } from "@/lib/conversations";
import { roleLabel, visibleNavItems } from "@/lib/roles";
import type { Conversation, Role } from "@/lib/types";
import { cn } from "@/lib/utils";

import { BackendStatusIndicator } from "./backend-status";
import { useChatActions, useChatState } from "./chat-provider";
import { useSession } from "./session-provider";
import { IconButton } from "./icon-button";
import {
  NAV_ITEMS,
  conversationHref,
  conversationIdFromPath,
  isMac,
  isNavActive,
  type NavItem,
} from "./routes";
import { useUI } from "./ui-provider";
import { useHydrated } from "./use-media-query";
import { useWorkspace } from "./workspace-provider";

export const SIDEBAR_ID = "workspace-sidebar";

/** Desktop sidebar (md and up): 264px, or a 64px icon rail when collapsed. */
export function DesktopSidebar() {
  const { sidebarCollapsed } = useUI();
  return (
    <aside
      id={SIDEBAR_ID}
      aria-label="Workspace"
      className={cn(
        "hidden h-full shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground transition-[width] duration-200 ease-out motion-reduce:transition-none md:flex",
        sidebarCollapsed ? "w-16" : "w-[264px]",
      )}
    >
      {sidebarCollapsed ? <SidebarRail /> : <SidebarContent variant="desktop" />}
    </aside>
  );
}

function useChatHref(): string {
  const { lastViewedId, conversations } = useChatState();
  return lastViewedId && conversations.some((c) => c.id === lastViewedId)
    ? conversationHref(lastViewedId)
    : "/app";
}

function useShortcutLabel(): string {
  const hydrated = useHydrated();
  return hydrated && isMac() ? "⌘K" : "Ctrl K";
}

/** Full sidebar. `sheet` is the mobile navigation drawer. */
export function SidebarContent({
  variant,
  onNavigate,
}: {
  variant: "desktop" | "sheet";
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const { toggleSidebar, setPaletteOpen } = useUI();
  const { newChat } = useChatActions();
  const chatHref = useChatHref();
  const shortcut = useShortcutLabel();
  const { role } = useSession();
  const navItems = visibleNavItems(NAV_ITEMS, role);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2 px-3">
        <Link
          href="/"
          onClick={onNavigate}
          className="flex min-h-11 items-center gap-2.5 rounded-md px-1.5"
          aria-label="Docent home"
        >
          <LogoMark className="size-7" />
          <span className="font-serif text-lg font-semibold tracking-tight">Docent</span>
        </Link>
        {variant === "desktop" && (
          <IconButton
            label="Collapse sidebar"
            side="right"
            className="ml-auto text-muted-foreground"
            onClick={toggleSidebar}
            aria-expanded
            aria-controls={SIDEBAR_ID}
          >
            <PanelLeftClose aria-hidden />
          </IconButton>
        )}
      </div>

      <div className="flex gap-2 px-3 pb-2">
        <Button
          variant="outline"
          className="h-10 flex-1 justify-start gap-2 bg-card font-medium coarse:h-11"
          onClick={() => {
            newChat();
            onNavigate?.();
          }}
        >
          <SquarePen aria-hidden />
          New chat
        </Button>
        <IconButton
          label="Search and commands"
          shortcut={shortcut}
          side="bottom"
          variant="outline"
          className="size-10 bg-card text-muted-foreground coarse:size-11"
          onClick={() => {
            onNavigate?.();
            setPaletteOpen(true);
          }}
        >
          <Search aria-hidden />
        </IconButton>
      </div>

      <nav aria-label="Workspace sections" className="px-3 py-1">
        <ul className="space-y-0.5">
          {navItems.map((item) => (
            <li key={item.key}>
              <NavLink
                item={item}
                href={item.key === "chat" ? chatHref : item.href}
                active={isNavActive(item, pathname)}
                onNavigate={onNavigate}
              />
            </li>
          ))}
        </ul>
      </nav>

      <ConversationList onNavigate={onNavigate} />

      <div className="space-y-2 border-t p-3">
        <DocumentsSummary />
        <div className="flex items-center justify-between gap-1">
          <BackendStatusIndicator />
          <div className="flex items-center gap-1">
            <DevModeBadge />
            <ThemeToggle className="size-9 coarse:size-11 sm:size-9" />
          </div>
        </div>
        <AccountMenu onNavigate={onNavigate} />
      </div>
    </div>
  );
}

function NavLink({
  item,
  href,
  active,
  onNavigate,
}: {
  item: NavItem;
  href: string;
  active: boolean;
  onNavigate?: () => void;
}) {
  const Icon = item.icon;
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors coarse:min-h-11",
        active
          ? "bg-primary/10 font-medium text-primary"
          : "text-foreground/80 hover:bg-foreground/5 hover:text-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {item.label}
    </Link>
  );
}

// ---------------------------------------------------------- conversations

function groupByDate(list: readonly Conversation[], now: number) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  const day = 86_400_000;
  const buckets: { label: string; items: Conversation[] }[] = [
    { label: "Today", items: [] },
    { label: "Yesterday", items: [] },
    { label: "Previous 7 days", items: [] },
    { label: "Previous 30 days", items: [] },
    { label: "Older", items: [] },
  ];
  for (const c of list) {
    const t = c.updatedAt;
    const i =
      t >= today ? 0 : t >= today - day ? 1 : t >= today - 7 * day ? 2 : t >= today - 30 * day ? 3 : 4;
    buckets[i].items.push(c);
  }
  return buckets.filter((b) => b.items.length > 0);
}

function ConversationList({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { conversations, hydrated, streamingIds, listStatus, listError, hasMore, loadingMore, aliases } =
    useChatState();
  const { loadMore, reloadList } = useChatActions();
  const routeId = conversationIdFromPath(pathname);
  const activeId = routeId ? resolveConversationId({ aliases }, routeId) : null;
  const groups = useMemo(() => groupByDate(conversations, Date.now()), [conversations]);

  return (
    <div className="mt-3 flex min-h-0 flex-1 flex-col">
      <div className="flex items-baseline justify-between px-5 pb-1.5">
        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Recent</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {!hydrated ? (
          <div className="space-y-1.5 px-1 pt-1" aria-hidden>
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-7 w-full" />
            ))}
          </div>
        ) : listStatus === "error" && conversations.length === 0 ? (
          <div className="px-2 py-2 text-[13px] leading-relaxed text-muted-foreground" role="alert">
            <p>{listError || "Couldn't load your conversations."}</p>
            <button
              type="button"
              className="mt-1 font-medium text-primary hover:underline"
              onClick={() => void reloadList()}
            >
              Retry
            </button>
          </div>
        ) : conversations.length === 0 ? (
          <p className="px-2 py-2 text-[13px] leading-relaxed text-muted-foreground">
            No conversations yet. Questions you ask are kept here, private to your account.
          </p>
        ) : (
          groups.map((g) => (
            <section key={g.label} aria-label={g.label} className="mb-2">
              <p className="px-2.5 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">{g.label}</p>
              <ul className="space-y-0.5">
                {g.items.map((c) => (
                  <li key={c.id}>
                    <ConversationItem
                      conversation={c}
                      active={c.id === activeId}
                      streaming={streamingIds.has(c.id)}
                      onNavigate={onNavigate}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
        {hydrated && hasMore && conversations.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="mt-1 h-8 w-full text-xs text-muted-foreground coarse:h-11"
            disabled={loadingMore}
            onClick={() => void loadMore()}
          >
            {loadingMore && <Loader2 className="animate-spin" aria-hidden />}
            {loadingMore ? "Loading…" : "Load more"}
          </Button>
        )}
      </div>
    </div>
  );
}

function ConversationItem({
  conversation,
  active,
  streaming,
  onNavigate,
}: {
  conversation: Conversation;
  active: boolean;
  streaming: boolean;
  onNavigate?: () => void;
}) {
  const { rename, remove, newChat } = useChatActions();
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const wantsRename = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!renaming) return;
    const t = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => clearTimeout(t);
  }, [renaming]);

  const commit = () => {
    const value = inputRef.current?.value ?? "";
    if (value.trim() && value.trim() !== conversation.title) rename(conversation.id, value);
    setRenaming(false);
  };

  if (renaming) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          commit();
        }}
        className="px-0.5"
      >
        <input
          ref={inputRef}
          defaultValue={conversation.title}
          aria-label="Conversation title"
          maxLength={120}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setRenaming(false);
            }
          }}
          className="h-9 w-full rounded-md border border-primary/50 bg-card px-2 text-[13px] outline-none ring-2 ring-primary/15 coarse:h-11"
        />
      </form>
    );
  }

  return (
    <div
      className={cn(
        "group relative flex items-center rounded-md transition-colors",
        active ? "bg-primary/10" : "hover:bg-foreground/5",
      )}
    >
      <Link
        href={conversationHref(conversation.id)}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        title={conversation.title}
        className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 pl-2.5 pr-9 text-[13px] coarse:min-h-11"
      >
        {streaming && (
          <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" aria-hidden />
        )}
        <span className={cn("truncate", active ? "font-medium text-primary" : "text-foreground/85")}>
          {conversation.title}
        </span>
        {streaming && <span className="sr-only"> (answering)</span>}
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Options for “${conversation.title}”`}
            className="absolute right-1 flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 coarse:size-9 coarse:opacity-100"
          >
            <MoreHorizontal className="size-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          side="right"
          className="w-40"
          onCloseAutoFocus={(e) => {
            if (wantsRename.current) {
              e.preventDefault();
              wantsRename.current = false;
            }
          }}
        >
          <DropdownMenuItem
            className="gap-2"
            onSelect={() => {
              wantsRename.current = true;
              setRenaming(true);
            }}
          >
            <Pencil className="size-4" aria-hidden />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem
            className="gap-2 text-destructive focus:bg-destructive/10 focus:text-destructive"
            onSelect={() => setConfirming(true)}
          >
            <Trash2 className="size-4" aria-hidden />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this conversation?</AlertDialogTitle>
            <AlertDialogDescription>
              “{conversation.title}” and its answers will be deleted from your account. The library is not
              affected. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                remove(conversation.id)
                  .then(() => {
                    if (active) newChat();
                    toast.success("Conversation deleted");
                  })
                  .catch((error: unknown) =>
                    toast.error("Couldn't delete the conversation", {
                      description: error instanceof Error ? error.message : "Please try again.",
                    }),
                  );
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------- library

function DocumentsSummary() {
  const {
    searchableDocuments,
    documentsStatus,
    openFilePicker,
    uploading,
    refreshDocuments,
    canUpload,
    libraries,
    uploadTarget,
  } = useWorkspace();
  const passages = searchableDocuments.reduce((n, d) => n + (d.current_version?.n_children ?? 0), 0);
  return (
    <div className="rounded-xl border bg-card p-3 shadow-sm">
      <div className="flex items-center gap-2">
        <Link href="/app/library" className="text-[13px] font-medium hover:text-primary hover:underline">
          Libraries
        </Link>
        {uploading && (
          <span className="ml-auto flex items-center gap-1 text-[11px] text-muted-foreground">
            <Loader2 className="size-3 animate-spin" aria-hidden />
            Processing
          </span>
        )}
      </div>
      {documentsStatus === "loading" ? (
        <Skeleton className="mt-1.5 h-4 w-32" />
      ) : documentsStatus === "error" ? (
        <p className="mt-0.5 text-xs text-muted-foreground">
          Couldn&apos;t load.{" "}
          <button
            type="button"
            className="font-medium text-primary hover:underline"
            onClick={() => void refreshDocuments()}
          >
            Retry
          </button>
        </p>
      ) : (
        <p className="mt-0.5 text-xs text-muted-foreground">
          {plural(libraries.length, "library", "libraries")} ·{" "}
          {plural(searchableDocuments.length, "document")} · {fmtInt(passages)} passages
        </p>
      )}
      {canUpload && (
        <Button
          variant="outline"
          size="sm"
          className="mt-2.5 h-8 w-full gap-1.5 coarse:h-11"
          onClick={openFilePicker}
        >
          <Upload aria-hidden />
          <span className="truncate">Upload{uploadTarget ? ` to ${uploadTarget.name}` : ""}</span>
        </Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- account

function DevModeBadge() {
  const { devMode } = useSession();
  if (!devMode) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="inline-flex h-6 items-center rounded-full border border-warning/50 bg-warning/10 px-2 text-[11px] font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Dev mode
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-60">
        Sign-in is off because NEXT_PUBLIC_SUPABASE_URL isn&apos;t set. Requests carry no token.
      </TooltipContent>
    </Tooltip>
  );
}

function initials(email: string | undefined): string {
  const name = (email || "?").split("@")[0];
  const parts = name.split(/[._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

export function RoleBadge({ role, className }: { role: Role | null; className?: string }) {
  if (!role) return null;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide",
        role === "admin" ? "bg-brass/15 text-brass" : "bg-muted text-muted-foreground",
        className,
      )}
    >
      {roleLabel(role)}
    </span>
  );
}

function AccountAvatar({ email, className }: { email?: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary",
        className,
      )}
    >
      {initials(email)}
    </span>
  );
}

function AccountMenuItems({ onNavigate }: { onNavigate?: () => void }) {
  const { devMode, signOut } = useSession();
  return (
    <>
      <DropdownMenuItem asChild className="gap-2">
        <Link href="/app/settings" onClick={onNavigate}>
          <Settings className="size-4" aria-hidden />
          Settings
        </Link>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem className="gap-2" disabled={devMode} onSelect={() => void signOut()}>
        <LogOut className="size-4" aria-hidden />
        {devMode ? "Sign out (off in dev mode)" : "Sign out"}
      </DropdownMenuItem>
    </>
  );
}

function AccountMenu({ onNavigate }: { onNavigate?: () => void }) {
  const { user, role, status } = useSession();
  if (status === "loading" && !user) {
    return <Skeleton className="h-11 w-full rounded-lg" />;
  }
  const email = user?.email || "Unknown account";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-foreground/5"
          aria-label={`Account: ${email}${role ? `, ${roleLabel(role)}` : ""}. Open account menu`}
        >
          <AccountAvatar email={user?.email} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium leading-tight" title={email}>
              {email}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5">
              <RoleBadge role={role} />
              {status === "error" && <span className="text-[11px] text-muted-foreground">Role unknown</span>}
            </span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        className="w-[--radix-dropdown-menu-trigger-width] min-w-56"
      >
        <DropdownMenuLabel className="font-normal">
          <span className="block truncate text-sm font-medium">{email}</span>
          <span className="text-xs text-muted-foreground">{roleLabel(role)}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <AccountMenuItems onNavigate={onNavigate} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RailAccountMenu() {
  const { user, role } = useSession();
  const email = user?.email || "Account";
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Account: ${email}. Open account menu`}
              className="flex size-11 items-center justify-center rounded-md hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <AccountAvatar email={user?.email} />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">{email}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="end" className="min-w-56">
        <DropdownMenuLabel className="font-normal">
          <span className="block truncate text-sm font-medium">{email}</span>
          <span className="text-xs text-muted-foreground">{roleLabel(role)}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <AccountMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ------------------------------------------------------------------- rail

function SidebarRail() {
  const pathname = usePathname();
  const { toggleSidebar, setPaletteOpen } = useUI();
  const { newChat } = useChatActions();
  const { openFilePicker, canUpload } = useWorkspace();
  const { role } = useSession();
  const chatHref = useChatHref();
  const shortcut = useShortcutLabel();

  return (
    <div className="flex h-full flex-col items-center gap-1 py-2.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            href="/"
            aria-label="Docent home"
            className="mb-1 flex size-11 items-center justify-center rounded-md"
          >
            <LogoMark className="size-7" />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">Docent home</TooltipContent>
      </Tooltip>
      <IconButton
        label="Expand sidebar"
        side="right"
        onClick={toggleSidebar}
        aria-expanded={false}
        aria-controls={SIDEBAR_ID}
        className="size-10 text-muted-foreground"
      >
        <PanelLeftOpen aria-hidden />
      </IconButton>
      <IconButton label="New chat" side="right" onClick={newChat} className="size-10">
        <SquarePen aria-hidden />
      </IconButton>
      <IconButton
        label="Search and commands"
        shortcut={shortcut}
        side="right"
        onClick={() => setPaletteOpen(true)}
        className="size-10 text-muted-foreground"
      >
        <Search aria-hidden />
      </IconButton>
      <div className="my-1.5 h-px w-8 bg-border" />
      <nav aria-label="Workspace sections">
        <ul className="flex flex-col items-center gap-1">
          {visibleNavItems(NAV_ITEMS, role).map((item) => {
            const Icon = item.icon;
            const active = isNavActive(item, pathname);
            return (
              <li key={item.key}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Link
                      href={item.key === "chat" ? chatHref : item.href}
                      aria-label={item.label}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex size-10 items-center justify-center rounded-md transition-colors",
                        active
                          ? "bg-primary/10 text-primary"
                          : "text-foreground/75 hover:bg-foreground/5 hover:text-foreground",
                      )}
                    >
                      <Icon className="size-[18px]" aria-hidden />
                    </Link>
                  </TooltipTrigger>
                  <TooltipContent side="right">{item.label}</TooltipContent>
                </Tooltip>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="mt-auto flex flex-col items-center gap-1">
        {canUpload && (
          <IconButton
            label="Upload documents"
            side="right"
            onClick={openFilePicker}
            className="size-10 text-muted-foreground"
          >
            <Upload aria-hidden />
          </IconButton>
        )}
        <BackendStatusIndicator compact />
        <ThemeToggle className="size-10 sm:size-10" />
        <RailAccountMenu />
      </div>
    </div>
  );
}
