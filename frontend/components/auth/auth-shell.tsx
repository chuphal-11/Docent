import { BookOpenText, Quote, ShieldCheck } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Logo, LogoMark } from "@/components/brand/logo";
import { ThemeToggle } from "@/components/theme-toggle";

/**
 * Frame for /login, /signup, /auth/set-password and /auth/confirm: a brand panel on wide
 * screens and a centred card. Server component.
 */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh bg-background">
      <aside
        aria-hidden
        className="relative hidden w-[44%] max-w-[640px] flex-col justify-between overflow-hidden bg-primary p-10 text-primary-foreground lg:flex xl:p-14"
      >
        <div
          className="pointer-events-none absolute -right-24 -top-24 size-[28rem] rounded-full border-[40px] border-primary-foreground/[0.06]"
          aria-hidden
        />
        <div
          className="pointer-events-none absolute -bottom-40 -left-20 size-[34rem] rounded-full border-[56px] border-brass/20"
          aria-hidden
        />
        <div className="relative flex items-center gap-2.5">
          <LogoMark className="size-9 [&_rect]:fill-primary-foreground/15" />
          <span className="font-serif text-2xl font-semibold tracking-tight">Docent</span>
        </div>
        <div className="relative max-w-md">
          <Quote className="size-8 text-brass" />
          <p className="mt-5 text-balance font-serif text-[2.1rem] font-medium leading-[1.15] tracking-tight">
            Your documents, guided. Every answer cites the passage it came from.
          </p>
          <ul className="mt-10 space-y-4 text-[0.95rem] text-primary-foreground/85">
            <li className="flex items-start gap-3">
              <BookOpenText className="mt-0.5 size-5 shrink-0 text-brass" />
              Your own libraries, versioned, and shared with the people you choose.
            </li>
            <li className="flex items-start gap-3">
              <ShieldCheck className="mt-0.5 size-5 shrink-0 text-brass" />
              Private conversations: only you see your history.
            </li>
          </ul>
        </div>
        <p className="relative text-xs text-primary-foreground/60">
          Free accounts · a private library for everyone
        </p>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between px-4 sm:px-8">
          <Link
            href="/"
            aria-label="Docent home"
            className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:invisible"
          >
            <Logo />
          </Link>
          <ThemeToggle />
        </header>
        <main id="main" className="flex flex-1 items-center justify-center px-4 pb-16 pt-4 sm:px-8">
          <div className="w-full max-w-[400px]">{children}</div>
        </main>
      </div>
    </div>
  );
}

export function AuthHeading({
  eyebrow,
  title,
  children,
}: {
  eyebrow?: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="mb-8">
      {eyebrow && (
        <p className="mb-3 text-xs font-medium uppercase tracking-[0.14em] text-brass">{eyebrow}</p>
      )}
      <h1 className="text-balance text-[2rem] font-semibold leading-tight tracking-tight">{title}</h1>
      {children && (
        <div className="mt-2.5 text-[0.95rem] leading-relaxed text-muted-foreground">{children}</div>
      )}
    </div>
  );
}
