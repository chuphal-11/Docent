"use client";

import { AlertTriangle, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main id="main" className="flex min-h-dvh items-center justify-center bg-background px-4">
      <div className="max-w-md text-center" role="alert">
        <span className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
          <AlertTriangle className="size-7" aria-hidden />
        </span>
        <h1 className="mt-6 font-serif text-3xl font-semibold tracking-tight">Something went wrong</h1>
        <p className="mt-3 leading-relaxed text-muted-foreground">
          An unexpected error stopped this page from loading. You can try again, or head back home.
        </p>
        {error.digest && (
          <p className="mt-3 font-mono text-xs text-muted-foreground">Reference: {error.digest}</p>
        )}
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Button onClick={reset} className="h-11 rounded-full px-6">
            <RotateCcw className="size-4" aria-hidden /> Try again
          </Button>
          <Button asChild variant="outline" className="h-11 rounded-full px-6">
            <Link href="/">Back home</Link>
          </Button>
        </div>
      </div>
    </main>
  );
}
