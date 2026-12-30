import { cn } from "@/lib/utils";

/** Docent mark: a gallery arch with a brass point of interest. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" fill="none" aria-hidden className={cn("size-8", className)}>
      <rect width="64" height="64" rx="14" className="fill-primary" />
      <path
        d="M18 48V30a14 14 0 0 1 28 0v18"
        className="stroke-primary-foreground"
        strokeWidth="4.5"
        strokeLinecap="round"
      />
      <path d="M14 48h36" className="stroke-primary-foreground" strokeWidth="4.5" strokeLinecap="round" />
      <circle cx="32" cy="31" r="4.5" className="fill-brass" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <LogoMark />
      <span className="font-serif text-xl font-semibold tracking-tight">Docent</span>
    </span>
  );
}
