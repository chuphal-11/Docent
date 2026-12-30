import { Info } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Scrollable page body for Library, Insights and Settings. */
export function PageShell({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className={cn("mx-auto w-full max-w-5xl px-4 pb-16 pt-6 sm:px-6 md:pt-10 lg:px-8", className)}>
        {children}
      </div>
    </div>
  );
}

export function PageHeader({
  title,
  description,
  note,
  actions,
}: {
  title: string;
  description: string;
  /** A short note under the description, e.g. where the data comes from. */
  note?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end">
      <div className="min-w-0 flex-1">
        <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1.5 text-muted-foreground">{description}</p>
        {note && (
          <p className="mt-3 inline-flex items-start gap-1.5 rounded-md bg-muted px-2.5 py-1.5 text-xs text-muted-foreground">
            <Info className="mt-px size-3.5 shrink-0" aria-hidden />
            {note}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
