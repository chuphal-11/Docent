"use client";

import { ArrowLeft, ArrowRight, Loader2, MailCheck } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { DEFAULT_AFTER_LOGIN, MIN_PASSWORD_LENGTH, loginHref, safeNext } from "@/lib/auth";
import { passwordStrength, performSignUp } from "@/lib/signup";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { AUTH_ENABLED } from "@/lib/supabase/config";
import { cn } from "@/lib/utils";

import { AuthHeading } from "./auth-shell";
import { FormAlert, PasswordField, TextField } from "./fields";
import { ResendConfirmation } from "./resend-confirmation";

const linkClass =
  "rounded font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function SignUpForm() {
  const params = useSearchParams();
  const next = safeNext(params.get("next"), DEFAULT_AFTER_LOGIN);
  const signInHref = loginHref(next === DEFAULT_AFTER_LOGIN ? null : next);
  const [sentTo, setSentTo] = useState<string | null>(null);

  if (!AUTH_ENABLED) {
    return (
      <>
        <AuthHeading eyebrow="Dev mode" title="Accounts are turned off">
          <p>
            <code className="font-mono text-[0.85em]">NEXT_PUBLIC_SUPABASE_URL</code> isn&apos;t set, so there
            is nothing to sign up for: the workspace runs without accounts.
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

  if (sentTo) {
    return <CheckEmail email={sentTo} next={next} signInHref={signInHref} onBack={() => setSentTo(null)} />;
  }
  return <SignUpFields next={next} signInHref={signInHref} onConfirmEmail={setSentTo} />;
}

function SignUpFields({
  next,
  signInHref,
  onConfirmEmail,
}: {
  next: string;
  signInHref: string;
  onConfirmEmail: (email: string) => void;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const strength = passwordStrength(password);
  const mismatch = confirm.length > 0 && confirm !== password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase || busy) return;
    setBusy(true);
    setError(null);
    const outcome = await performSignUp(
      supabase,
      { name, email, password, confirm },
      { origin: window.location.origin, next },
    );
    if (outcome.kind === "error") {
      setError(outcome.message);
      setBusy(false);
      return;
    }
    if (outcome.kind === "confirm-email") {
      setBusy(false);
      onConfirmEmail(outcome.email);
      return;
    }
    // "Confirm email" is off: we're signed in. Refresh so the middleware sees the cookies.
    router.replace(next);
    router.refresh();
  };

  return (
    <>
      <AuthHeading eyebrow="Get started" title="Create your account">
        <p>Free to use. You get a private library for your documents and your own chat history.</p>
      </AuthHeading>
      <form onSubmit={submit} className="space-y-4">
        {error && <FormAlert>{error}</FormAlert>}
        <TextField
          label="Name"
          trailing={<span className="text-xs text-muted-foreground">Optional</span>}
          name="name"
          autoComplete="name"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Ada Lovelace"
          maxLength={120}
          disabled={busy}
        />
        <TextField
          label="Email"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@company.com"
          disabled={busy}
        />
        <div>
          <PasswordField
            label="Password"
            name="password"
            autoComplete="new-password"
            required
            minLength={MIN_PASSWORD_LENGTH}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
          />
          <StrengthMeter score={strength.score} label={strength.label} active={password.length > 0} />
        </div>
        <PasswordField
          label="Confirm password"
          name="confirm-password"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          aria-invalid={mismatch || undefined}
          hint={mismatch ? "The passwords don't match yet." : undefined}
          disabled={busy}
        />
        <Button
          type="submit"
          className="h-11 w-full text-[0.95rem]"
          disabled={busy || !email || password.length < MIN_PASSWORD_LENGTH || !confirm || mismatch}
        >
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {busy ? "Creating your account…" : "Create account"}
        </Button>
      </form>
      <p className="mt-8 text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link href={signInHref} className={linkClass}>
          Sign in
        </Link>
      </p>
    </>
  );
}

function StrengthMeter({ score, label, active }: { score: 0 | 1 | 2 | 3; label: string; active: boolean }) {
  const tone =
    score >= 3 ? "bg-success" : score === 2 ? "bg-primary" : score === 1 ? "bg-brass" : "bg-destructive/70";
  return (
    <div className="mt-2" aria-live="polite">
      <div className="flex gap-1.5" aria-hidden>
        {[1, 2, 3].map((i) => (
          <span
            key={i}
            className={cn(
              "h-1 flex-1 rounded-full transition-colors",
              active && (score >= i || (score === 0 && i === 1)) ? tone : "bg-muted",
            )}
          />
        ))}
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        <span className="sr-only">Password strength: </span>
        {label}
      </p>
    </div>
  );
}

export function CheckEmail({
  email,
  next,
  signInHref,
  onBack,
}: {
  email: string;
  next: string;
  signInHref: string;
  onBack?: () => void;
}) {
  return (
    <>
      <div className="mb-6 flex size-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
        <MailCheck className="size-6" aria-hidden />
      </div>
      <AuthHeading eyebrow="One more step" title="Check your email to confirm your account">
        <p>
          We sent a confirmation link to <span className="font-medium text-foreground">{email}</span>. Open it
          in this browser and you&apos;ll go straight to your workspace.
        </p>
      </AuthHeading>
      <ResendConfirmation email={email} next={next} />
      <FormAlert tone="info" className="mt-5 text-xs">
        Confirmation emails on Supabase&apos;s free tier can take a few minutes and are limited to a few an
        hour. Check your spam folder before resending.
      </FormAlert>
      <div className="mt-8 flex flex-wrap items-center justify-between gap-3 text-sm">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            className={cn(linkClass, "inline-flex items-center gap-1.5")}
          >
            <ArrowLeft className="size-4" aria-hidden />
            Use a different email
          </button>
        ) : (
          <span />
        )}
        <Link href={signInHref} className={linkClass}>
          Already confirmed? Sign in
        </Link>
      </div>
    </>
  );
}
