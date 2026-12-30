"use client";

import { Loader2, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { friendlySignUpError, signUpRedirectUrl } from "@/lib/signup";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

import { FormAlert } from "./fields";

const COOLDOWN_SECONDS = 60;

/** "Resend confirmation email" with a cooldown (Supabase also rate-limits resends). */
export function ResendConfirmation({
  email,
  next,
  variant = "outline",
  className,
}: {
  email: string;
  next: string;
  variant?: "outline" | "default" | "secondary";
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const [result, setResult] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const t = window.setTimeout(() => setWait((w) => w - 1), 1000);
    return () => window.clearTimeout(t);
  }, [wait]);

  const resend = async () => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || busy || wait > 0 || !email.trim()) return;
    setBusy(true);
    setResult(null);
    const { error } = await supabase.auth.resend({
      type: "signup",
      email: email.trim(),
      options: { emailRedirectTo: signUpRedirectUrl(window.location.origin, next) },
    });
    setBusy(false);
    if (error) {
      setResult({ tone: "error", text: friendlySignUpError(error) });
      return;
    }
    setWait(COOLDOWN_SECONDS);
    setResult({ tone: "success", text: `A new confirmation link is on its way to ${email.trim()}.` });
  };

  return (
    <div className={className}>
      <Button
        type="button"
        variant={variant}
        className="h-11 w-full"
        onClick={() => void resend()}
        disabled={busy || wait > 0 || !email.trim()}
      >
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <RotateCw aria-hidden />}
        {busy ? "Sending…" : wait > 0 ? `Resend available in ${wait}s` : "Resend confirmation email"}
      </Button>
      {result && (
        <FormAlert tone={result.tone} className="mt-3">
          {result.text}
        </FormAlert>
      )}
    </div>
  );
}
