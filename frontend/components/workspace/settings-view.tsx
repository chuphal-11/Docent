"use client";

import { KeyRound, Loader2, LogOut, Monitor, Moon, RefreshCw, Sun, Trash2 } from "lucide-react";
import { useTheme } from "next-themes";
import Link from "next/link";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { FormAlert, PasswordField } from "@/components/auth/fields";
import { Button } from "@/components/ui/button";
import { API_BASE } from "@/lib/api";
import { MIN_PASSWORD_LENGTH, validateNewPassword } from "@/lib/auth";
import { absoluteTime, plural } from "@/lib/format";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { MAX_K, MIN_K } from "@/lib/preferences";
import type { AssistantMessage } from "@/lib/types";
import { cn } from "@/lib/utils";

import { statusCopy } from "./backend-status";
import { useChatActions, useChatState } from "./chat-provider";
import { PageHeader, PageShell } from "./page-shell";
import { isMac } from "./routes";
import { useSession } from "./session-provider";
import { RoleBadge } from "./sidebar";
import { useUI } from "./ui-provider";
import { useHydrated } from "./use-media-query";
import { useWorkspace } from "./workspace-provider";

const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || "dev";

function Section({
  title,
  description,
  badge,
  children,
}: {
  title: string;
  description?: string;
  badge?: string;
  children: ReactNode;
}) {
  const id = `settings-${title.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="rounded-xl border bg-card p-5 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={id} className="font-sans text-base font-semibold">
          {title}
        </h2>
        {badge && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            {badge}
          </span>
        )}
      </div>
      {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}

const THEMES = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
] as const;

export function SettingsView() {
  return (
    <PageShell className="max-w-3xl">
      <PageHeader
        title="Settings"
        description="Your account, preferences for this device, and the state of Docent's server."
      />
      <div className="space-y-5">
        <AccountSection />
        <AppearanceSection />
        <RetrievalSection />
        <HistorySection />
        <ServerSection />
        <AboutSection />
      </div>
    </PageShell>
  );
}

function AppearanceSection() {
  const { theme, setTheme } = useTheme();
  const hydrated = useHydrated();
  const current = hydrated ? (theme ?? "system") : null;
  return (
    <Section title="Appearance" badge="This device only">
      <fieldset>
        <legend className="mb-2.5 text-sm font-medium">Theme</legend>
        <div className="grid grid-cols-3 gap-2.5">
          {THEMES.map(({ value, label, icon: Icon }) => (
            <label
              key={value}
              className={cn(
                "relative flex min-h-11 cursor-pointer flex-col items-center gap-1.5 rounded-lg border px-3 py-3 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-card",
                current === value
                  ? "border-primary/60 bg-primary/[0.06] font-medium text-primary"
                  : "hover:bg-foreground/[0.03]",
              )}
            >
              <input
                type="radio"
                name="theme"
                value={value}
                checked={current === value}
                onChange={() => setTheme(value)}
                className="sr-only"
              />
              <Icon className="size-4" aria-hidden />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
    </Section>
  );
}

function RetrievalSection() {
  const { prefs, setK, prefsLoaded } = useUI();
  const custom = prefs.k !== null;
  const [lastCustom, setLastCustom] = useState(prefs.k ?? 6);
  const value = prefs.k ?? lastCustom;

  return (
    <Section
      title="Retrieval depth"
      badge="This device only"
      description="How many passages Docent retrieves for each question (k). More passages give the model more context, but answers can get slower and less focused."
    >
      <fieldset disabled={!prefsLoaded} className="space-y-3">
        <legend className="sr-only">Retrieval depth</legend>
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3.5 has-[:checked]:border-primary/60 has-[:checked]:bg-primary/[0.04]">
          <input
            type="radio"
            name="k-mode"
            checked={!custom}
            onChange={() => setK(null)}
            className="mt-0.5 size-4 accent-[hsl(var(--primary))]"
          />
          <span>
            <span className="block text-sm font-medium">Server default</span>
            <span className="block text-xs text-muted-foreground">Let the server choose (recommended).</span>
          </span>
        </label>
        <div className="rounded-lg border p-3.5 has-[:checked]:border-primary/60 has-[:checked]:bg-primary/[0.04]">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="radio"
              name="k-mode"
              checked={custom}
              onChange={() => setK(lastCustom)}
              className="mt-0.5 size-4 accent-[hsl(var(--primary))]"
            />
            <span>
              <span className="block text-sm font-medium">Custom</span>
              <span className="block text-xs text-muted-foreground">
                Send a fixed k between {MIN_K} and {MAX_K} with every question.
              </span>
            </span>
          </label>
          <div className={cn("mt-4 flex items-center gap-4 pl-7", !custom && "opacity-50")}>
            <input
              type="range"
              min={MIN_K}
              max={MAX_K}
              step={1}
              value={value}
              disabled={!custom}
              aria-label="Passages to retrieve (k)"
              aria-valuetext={`${value} passages`}
              onChange={(e) => {
                const k = Number(e.target.value);
                setLastCustom(k);
                setK(k);
              }}
              className="h-2 flex-1 cursor-pointer accent-[hsl(var(--primary))] disabled:cursor-not-allowed"
            />
            <output
              className="w-14 rounded-md border bg-sidebar py-1 text-center font-mono text-sm tabular-nums"
              aria-live="polite"
            >
              {value}
            </output>
          </div>
        </div>
      </fieldset>
    </Section>
  );
}

function AccountSection() {
  const { user, role, devMode, signOut } = useSession();
  const { libraries } = useWorkspace();
  const owned = libraries.filter((l) => l.is_owner).length;
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    const invalid = validateNewPassword(password, confirm);
    if (invalid) {
      setResult({ tone: "error", text: invalid });
      return;
    }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setSaving(true);
    setResult(null);
    const { error } = await supabase.auth.updateUser({ password });
    setSaving(false);
    if (error) {
      setResult({
        tone: "error",
        text:
          error.message === "New password should be different from the old password."
            ? "Pick a password you haven't used for this account."
            : error.message || "Couldn't change the password.",
      });
      return;
    }
    setPassword("");
    setConfirm("");
    setResult({ tone: "success", text: "Password changed. Use the new one next time you sign in." });
  };

  return (
    <Section title="Account">
      <dl className="divide-y rounded-lg border">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
          <dt className="text-muted-foreground">Email</dt>
          <dd className="min-w-0 truncate">{user?.email ?? "—"}</dd>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
          <dt className="text-muted-foreground">Role</dt>
          <dd>
            <RoleBadge role={role} />
          </dd>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
          <dt className="text-muted-foreground">Libraries</dt>
          <dd>
            <Link href="/app/library" className="text-primary hover:underline">
              {plural(owned, "of your own", "of your own")} ·{" "}
              {plural(libraries.length - owned, "shared with you", "shared with you")}
            </Link>
          </dd>
        </div>
      </dl>

      {devMode ? (
        <p className="mt-4 text-sm text-muted-foreground">
          Dev mode: sign-in is off (NEXT_PUBLIC_SUPABASE_URL is unset), so there is no password to change.
        </p>
      ) : (
        <form onSubmit={changePassword} className="mt-5 space-y-3" noValidate>
          <h3 className="font-sans text-sm font-medium">Change password</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <PasswordField
              label="New password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
            />
            <PasswordField
              label="Confirm new password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          {result && <FormAlert tone={result.tone}>{result.text}</FormAlert>}
          <Button type="submit" variant="outline" className="h-10 bg-card coarse:h-11" disabled={saving}>
            {saving ? <Loader2 className="animate-spin" aria-hidden /> : <KeyRound aria-hidden />}
            Change password
          </Button>
        </form>
      )}

      <div className="mt-5 border-t pt-5">
        <Button
          variant="outline"
          className="h-10 bg-card coarse:h-11"
          disabled={devMode || signingOut}
          onClick={async () => {
            setSigningOut(true);
            await signOut();
          }}
        >
          {signingOut ? <Loader2 className="animate-spin" aria-hidden /> : <LogOut aria-hidden />}
          Sign out
        </Button>
      </div>
    </Section>
  );
}

function HistorySection() {
  const { conversations, hydrated, hasMore } = useChatState();
  const { clearAll } = useChatActions();
  const [clearing, setClearing] = useState(false);
  const count = `${plural(conversations.length, "conversation")}${hasMore ? "+" : ""}`;

  return (
    <Section
      title="Conversation history"
      description="Your conversations are saved to your account on Docent's server, so they follow you to any device you sign in on. Nobody else can see them unless you share a link."
    >
      <div className="flex flex-wrap items-center gap-4">
        <p className="flex-1 text-sm">{hydrated ? count : "Loading…"}</p>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              variant="outline"
              className="h-10 border-destructive/40 bg-card text-destructive hover:bg-destructive/10 hover:text-destructive coarse:h-11"
              disabled={!hydrated || conversations.length === 0 || clearing}
            >
              {clearing ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
              Delete all my conversations
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete all your conversations?</AlertDialogTitle>
              <AlertDialogDescription>
                This permanently deletes every conversation on your account ({count}), on every device, and
                turns off any share links. Answers still streaming are stopped. Your libraries and documents
                are not affected. This can&apos;t be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={async () => {
                  setClearing(true);
                  try {
                    await clearAll();
                    toast.success("All conversations deleted");
                  } catch (e) {
                    toast.error("Couldn't delete your conversations", {
                      description: e instanceof Error ? e.message : "Please try again.",
                    });
                  } finally {
                    setClearing(false);
                  }
                }}
              >
                Delete everything
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </Section>
  );
}

function ServerSection() {
  const { health, checkHealth } = useWorkspace();
  const { conversations } = useChatState();
  const [checking, setChecking] = useState(false);
  const c = statusCopy(health.status);

  const lastModel = useMemo(() => {
    let best: AssistantMessage | null = null;
    for (const conv of conversations) {
      for (const m of conv.messages) {
        if (m.role === "assistant" && m.metrics && (!best || m.createdAt > best.createdAt)) best = m;
      }
    }
    return best?.metrics?.model ?? null;
  }, [conversations]);

  const rows: [string, ReactNode][] = [
    [
      "API",
      <span key="api" className="inline-flex items-center gap-2">
        <span
          className={cn(
            "size-2 rounded-full",
            health.status === "online"
              ? "bg-success"
              : health.status === "offline"
                ? "bg-destructive"
                : "bg-warning",
          )}
          aria-hidden
        />
        {health.status === "offline"
          ? "Not reachable"
          : health.status === "checking"
            ? "Checking…"
            : "Reachable"}
      </span>,
    ],
    [
      "Pipeline",
      health.readiness === "ready"
        ? "Ready"
        : health.readiness === "starting"
          ? "Loading models…"
          : "Unknown",
    ],
    [
      "Model",
      lastModel ? (
        <code key="m" className="font-mono text-[13px]">
          {lastModel}
        </code>
      ) : (
        "Not known yet (ask a question)"
      ),
    ],
    [
      "Endpoint",
      <code key="e" className="font-mono text-[13px]">
        {API_BASE}
      </code>,
    ],
    ["Last checked", health.checkedAt ? absoluteTime(new Date(health.checkedAt)) : "—"],
  ];

  return (
    <Section title="Server" description={c.detail}>
      <dl className="divide-y rounded-lg border">
        {rows.map(([k, v]) => (
          <div key={k} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 truncate text-right">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-muted-foreground">
        The model is read from the most recent answer loaded in this session.
      </p>
      <Button
        variant="outline"
        className="mt-4 h-10 bg-card coarse:h-11"
        disabled={checking}
        onClick={async () => {
          setChecking(true);
          await checkHealth();
          setChecking(false);
        }}
      >
        <RefreshCw className={cn(checking && "animate-spin")} aria-hidden />
        Check now
      </Button>
    </Section>
  );
}

function AboutSection() {
  const hydrated = useHydrated();
  const mod = hydrated && isMac() ? "⌘" : "Ctrl";
  const shortcuts: [string, string][] = [
    [`${mod} K`, "Command palette and conversation search"],
    ["/", "Focus the question box"],
    ["Enter", "Send"],
    ["Shift Enter", "New line"],
    ["Esc", "Close the Sources panel or a dialog"],
  ];
  return (
    <Section title="About">
      <p className="text-sm">
        Docent <span className="font-mono text-[13px] text-muted-foreground">v{APP_VERSION}</span>
      </p>
      <h3 className="mt-5 font-sans text-sm font-medium">Keyboard shortcuts</h3>
      <dl className="mt-2 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {shortcuts.map(([keys, label]) => (
          <div key={keys} className="flex items-center gap-3">
            <dt className="min-w-[5.5rem]">
              <kbd className="rounded border bg-sidebar px-1.5 py-0.5 font-sans text-xs">{keys}</kbd>
            </dt>
            <dd className="text-muted-foreground">{label}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <Link href="/" className="font-medium text-primary underline-offset-4 hover:underline">
          Docent home
        </Link>
        <Link href="/app/library" className="font-medium text-primary underline-offset-4 hover:underline">
          Libraries
        </Link>
        <Link href="/app/insights" className="font-medium text-primary underline-offset-4 hover:underline">
          Insights
        </Link>
      </div>
    </Section>
  );
}
