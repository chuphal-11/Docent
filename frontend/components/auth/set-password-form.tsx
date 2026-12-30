"use client";

import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { DEFAULT_AFTER_LOGIN, MIN_PASSWORD_LENGTH, validateNewPassword } from "@/lib/auth";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

import { AuthHeading } from "./auth-shell";
import { FormAlert, PasswordField } from "./fields";

/** First password after an admin invite link, and password resets. Needs a session (middleware). */
export function SetPasswordForm() {
  const router = useRouter();
  const [email, setEmail] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    void supabase?.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? null));
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = validateNewPassword(password, confirm);
    if (problem) {
      setError(problem);
      return;
    }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      router.replace(DEFAULT_AFTER_LOGIN);
      return;
    }
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.auth.updateUser({ password });
    if (err) {
      setBusy(false);
      setError(
        err.message.toLowerCase().includes("different from the old")
          ? "Choose a password you haven't used before."
          : err.message || "Couldn't save the password.",
      );
      return;
    }
    router.replace(DEFAULT_AFTER_LOGIN);
    router.refresh();
  };

  return (
    <>
      <AuthHeading eyebrow="Account" title="Choose a password">
        <p>
          {email ? (
            <>
              For <span className="font-medium text-foreground">{email}</span>. You&apos;ll use it to sign in
              from now on.
            </>
          ) : (
            "You'll use it to sign in from now on."
          )}
        </p>
      </AuthHeading>
      <form onSubmit={submit} className="space-y-4">
        {error && <FormAlert>{error}</FormAlert>}
        <PasswordField
          label="New password"
          autoComplete="new-password"
          required
          minLength={MIN_PASSWORD_LENGTH}
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
          disabled={busy}
        />
        <PasswordField
          label="Confirm password"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          disabled={busy}
        />
        <Button type="submit" className="h-11 w-full" disabled={busy || !password || !confirm}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          {busy ? "Saving…" : "Save and continue"}
        </Button>
      </form>
    </>
  );
}
