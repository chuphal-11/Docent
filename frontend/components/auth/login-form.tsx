"use client";

import { ArrowLeft, ArrowRight, Loader2, MailCheck } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { DEFAULT_AFTER_LOGIN, SET_PASSWORD_PATH, safeNext, signupHref } from "@/lib/auth";
import { friendlySignInError, isEmailNotConfirmed } from "@/lib/signup";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { AUTH_ENABLED } from "@/lib/supabase/config";

import { AuthHeading } from "./auth-shell";
import { FormAlert, PasswordField, TextField } from "./fields";
import { ResendConfirmation } from "./resend-confirmation";

export function LoginForm() {
  const params = useSearchParams();
  const next = safeNext(params.get("next"), DEFAULT_AFTER_LOGIN);
  const linkError = params.get("error");
  const [mode, setMode] = useState<"signin" | "forgot">("signin");
  const [email, setEmail] = useState("");

  if (!AUTH_ENABLED) {
    return (
      <>
        <AuthHeading eyebrow="Dev mode" title="Sign-in is turned off">
          <p>
            <code className="font-mono text-[0.85em]">NEXT_PUBLIC_SUPABASE_URL</code> isn&apos;t set, so the
            workspace runs without accounts and the backend treats every request as its dev admin.
          </p>
        </AuthHeading>
        <Button asChild className="h-11 w-full">
          <Link href={next}>
            Open the workspace
            <ArrowRight aria-hidden />
          </Link>
        </Button>
      </>
    );
  }

  return mode === "signin" ? (
    <SignIn
      next={next}
      linkError={linkError}
      email={email}
      setEmail={setEmail}
      onForgot={() => setMode("forgot")}
    />
  ) : (
    <ForgotPassword email={email} setEmail={setEmail} onBack={() => setMode("signin")} />
  );
}

function SignIn({
  next,
  linkError,
  email,
  setEmail,
  onForgot,
}: {
  next: string;
  linkError: string | null;
  email: string;
  setEmail: (v: string) => void;
  onForgot: () => void;
}) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(linkError);
  const [unconfirmed, setUnconfirmed] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase || busy) return;
    setBusy(true);
    setError(null);
    setUnconfirmed(false);
    const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (err) {
      setError(friendlySignInError(err));
      setUnconfirmed(isEmailNotConfirmed(err));
      setBusy(false);
      return;
    }
    // A full navigation so the middleware sees the new cookies on the first request.
    router.replace(next);
    router.refresh();
  };

  return (
    <>
      <AuthHeading eyebrow="Welcome back" title="Sign in to Docent">
        <p>Sign in with your email and password.</p>
      </AuthHeading>
      <form onSubmit={submit} className="space-y-4" noValidate={false}>
        {error && <FormAlert>{error}</FormAlert>}
        {unconfirmed && <ResendConfirmation email={email} next={next} />}
        <TextField
          label="Email"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          required
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@company.com"
          disabled={busy}
        />
        <PasswordField
          label="Password"
          name="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
          trailing={
            <button
              type="button"
              onClick={onForgot}
              className="rounded text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Forgot password?
            </button>
          }
        />
        <Button type="submit" className="h-11 w-full text-[0.95rem]" disabled={busy || !email || !password}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      <p className="mt-8 text-center text-sm text-muted-foreground">
        New to Docent?{" "}
        <Link
          href={signupHref(next === DEFAULT_AFTER_LOGIN ? null : next)}
          className="rounded font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Create an account
        </Link>
      </p>
    </>
  );
}

function ForgotPassword({
  email,
  setEmail,
  onBack,
}: {
  email: string;
  setEmail: (v: string) => void;
  onBack: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase || busy) return;
    setBusy(true);
    setError(null);
    const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(SET_PASSWORD_PATH)}`;
    const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo });
    setBusy(false);
    if (err) {
      setError(friendlySignInError(err));
      return;
    }
    setSent(true);
  };

  return (
    <>
      <AuthHeading eyebrow="Password help" title="Reset your password">
        <p>We&apos;ll email you a link to choose a new password.</p>
      </AuthHeading>
      {sent ? (
        <FormAlert tone="success">
          <p className="font-medium">Check your inbox</p>
          <p className="mt-0.5 text-muted-foreground">
            If an account exists for {email.trim() || "that address"}, a reset link is on its way. Open it in
            this browser.
          </p>
        </FormAlert>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {error && <FormAlert>{error}</FormAlert>}
          <TextField
            label="Email"
            type="email"
            name="email"
            autoComplete="email"
            required
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
            disabled={busy}
          />
          <Button type="submit" className="h-11 w-full" disabled={busy || !email}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <MailCheck aria-hidden />}
            {busy ? "Sending…" : "Email me a reset link"}
          </Button>
        </form>
      )}
      <FormAlert tone="info" className="mt-5 text-xs">
        Email delivery is limited on Supabase&apos;s free tier (a few messages an hour), so the link can take
        a few minutes. Check your spam folder too.
      </FormAlert>
      <button
        type="button"
        onClick={onBack}
        className="mt-6 inline-flex items-center gap-1.5 rounded text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ArrowLeft className="size-4" aria-hidden />
        Back to sign in
      </button>
    </>
  );
}
