import { ArrowLeft, Compass } from "lucide-react";
import Link from "next/link";

import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main id="main" className="flex min-h-dvh flex-col bg-background px-4">
      <div className="mx-auto flex w-full max-w-6xl py-5 sm:px-2">
        <Link
          href="/"
          aria-label="Docent home"
          className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Logo />
        </Link>
      </div>
      <div className="flex flex-1 items-center justify-center pb-24">
        <div className="max-w-md text-center">
          <p className="font-mono text-sm text-brass">404</p>
          <span className="mx-auto mt-4 flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <Compass className="size-7" aria-hidden />
          </span>
          <h1 className="mt-6 text-balance font-serif text-4xl font-semibold tracking-tight">
            This room isn&rsquo;t on the map
          </h1>
          <p className="mt-4 leading-relaxed text-muted-foreground">
            The page you were looking for doesn&rsquo;t exist or has moved. Let&rsquo;s get you back to the
            entrance.
          </p>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <Button asChild className="h-11 rounded-full px-6">
              <Link href="/">
                <ArrowLeft className="size-4" aria-hidden /> Back home
              </Link>
            </Button>
            <Button asChild variant="outline" className="h-11 rounded-full px-6">
              <Link href="/app">Open app</Link>
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}
