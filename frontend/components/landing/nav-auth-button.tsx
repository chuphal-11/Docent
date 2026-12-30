"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { SIGNUP_PATH } from "@/lib/auth";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { AUTH_ENABLED } from "@/lib/supabase/config";
import { cn } from "@/lib/utils";

/** Whether there is a Supabase session in this browser (always true in dev mode). */
export function useSignedIn(): boolean {
  const [signedIn, setSignedIn] = useState(!AUTH_ENABLED);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    void supabase.auth.getSession().then(({ data }) => setSignedIn(Boolean(data.session)));
    const { data } = supabase.auth.onAuthStateChange((_event, session) => setSignedIn(Boolean(session)));
    return () => data.subscription.unsubscribe();
  }, []);

  return signedIn;
}

/** Signed out: "Sign in" + "Get started". Signed in (or dev mode): "Open app". */
export function NavAuthButton() {
  const signedIn = useSignedIn();

  if (signedIn) {
    return (
      <Button asChild className="h-11 min-w-[6.5rem] rounded-full px-5 sm:h-10">
        <Link href="/app">Open app</Link>
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-1 sm:gap-2">
      <Button asChild variant="ghost" className="h-11 rounded-full px-3 sm:h-10 sm:px-4">
        <Link href="/login">Sign in</Link>
      </Button>
      <Button asChild className="h-11 rounded-full px-4 sm:h-10 sm:px-5">
        <Link href={SIGNUP_PATH}>Get started</Link>
      </Button>
    </div>
  );
}

/** A call to action: "/signup" when signed out, "/app" when signed in. */
export function PrimaryCta({
  signedOutLabel,
  signedInLabel,
  className,
  icon = true,
}: {
  signedOutLabel: ReactNode;
  signedInLabel: ReactNode;
  className?: string;
  icon?: boolean;
}) {
  const signedIn = useSignedIn();
  return (
    <Button asChild size="lg" className={cn("h-12 rounded-full px-7 text-base", className)}>
      <Link href={signedIn ? "/app" : SIGNUP_PATH}>
        {signedIn ? signedInLabel : signedOutLabel}
        {icon && <ArrowRight className="size-4" aria-hidden />}
      </Link>
    </Button>
  );
}
