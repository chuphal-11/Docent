import { AlertTriangle, Archive, CheckCircle2, Clock, Loader2 } from "lucide-react";

import { DOC_STATE_LABEL, type DocState } from "@/lib/library";
import type { VersionStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

const base =
  "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4";

const VERSION_LABEL: Record<VersionStatus, string> = {
  queued: "Queued",
  processing: "Processing",
  ready: "Ready",
  failed: "Failed",
};

/** Status of one version. Icon + text, never colour alone. */
export function VersionStatusBadge({ status, className }: { status: VersionStatus; className?: string }) {
  return (
    <span
      className={cn(
        base,
        status === "ready" && "border-success/30 bg-success/10 text-success",
        status === "failed" && "border-destructive/30 bg-destructive/10 text-destructive",
        (status === "queued" || status === "processing") &&
          "border-primary/25 bg-primary/[0.07] text-primary",
        className,
      )}
    >
      {status === "ready" && <CheckCircle2 className="size-3" aria-hidden />}
      {status === "failed" && <AlertTriangle className="size-3" aria-hidden />}
      {status === "queued" && <Clock className="size-3" aria-hidden />}
      {status === "processing" && (
        <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
      )}
      {VERSION_LABEL[status]}
    </span>
  );
}

/** Status of a document in the library list. */
export function DocStateBadge({ state, className }: { state: DocState; className?: string }) {
  return (
    <span
      className={cn(
        base,
        state === "ready" && "border-success/30 bg-success/10 text-success",
        (state === "failed" || state === "update_failed") &&
          "border-destructive/30 bg-destructive/10 text-destructive",
        (state === "processing" || state === "updating") &&
          "border-primary/25 bg-primary/[0.07] text-primary",
        state === "archived" && "border-border bg-muted text-muted-foreground",
        className,
      )}
    >
      {state === "ready" && <CheckCircle2 className="size-3" aria-hidden />}
      {(state === "failed" || state === "update_failed") && <AlertTriangle className="size-3" aria-hidden />}
      {(state === "processing" || state === "updating") && (
        <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
      )}
      {state === "archived" && <Archive className="size-3" aria-hidden />}
      {DOC_STATE_LABEL[state]}
    </span>
  );
}
