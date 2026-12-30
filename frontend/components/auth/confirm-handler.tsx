"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DEFAULT_AFTER_LOGIN,
  SET_PASSWORD_PATH,
  linkErrorMessage,
  parseHashParams,
  safeNext,
} from "@/lib/auth";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

import { AuthHeading } from "./auth-shell";
import { FormAlert } from "./fields";

/**
 * Finishes implicit-flow links (admin invite links, and sign-up confirmations when the
 * project uses the implicit flow): the tokens arrive in the URL fragment, which only
 * the browser can read. Stores the session, clears the fragment, then continues to
 * `next` (the set-password page for invites and recovery, `next` or /app otherwise).
 */
export function ConfirmHandler() {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    const hash = parseHashParams(window.location.hash);
    const isPasswordLink = hash.type === "invite" || hash.type === "recovery";
    const next = safeNext(params.get("next"), isPasswordLink ? SET_PASSWORD_PATH : DEFAULT_AFTER_LOGIN);
    // Drop the tokens from the address bar and history straight away.
    window.history.replaceState(null, "", window.location.pathname + window.location.search);

    if (hash.error_description || hash.error) {
      setError(linkErrorMessage(hash.error_code ?? null, hash.error_description || hash.error));
      return;
    }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      router.replace(next);
      return;
    }
    if (!hash.access_token || !hash.refresh_token) {
      // Nothing in the fragment: maybe the session already exists.
      void supabase.auth.getSession().then(({ data }) => {
        if (data.session) router.replace(next);
        else setError("This link is incomplete. Open the full link from your email again.");
      });
      return;
    }
    const target = isPasswordLink ? SET_PASSWORD_PATH : next;
    void supabase.auth
      .setSession({ access_token: hash.access_token, refresh_token: hash.refresh_token })
      .then(({ error: err }) => {
        if (err) setError("This link has expired or was already used. Sign in, or ask for a new link.");
        else {
          router.replace(target);
          router.refresh();
        }
      });
  }, [params, router]);

  if (error) {
    return (
      <>
        <AuthHeading title="That link didn't work" />
        <FormAlert>{error}</FormAlert>
        <Button asChild variant="outline" className="mt-6 h-11 w-full">
          <Link href="/login">Go to sign in</Link>
        </Button>
      </>
    );
  }

  return (
    <div className="flex flex-col items-center text-center" role="status">
      <Loader2 className="size-6 animate-spin text-primary" aria-hidden />
      <p className="mt-4 text-sm text-muted-foreground">Signing you in…</p>
    </div>
  );
}
