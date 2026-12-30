"use client";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { absoluteTime } from "@/lib/format";
import { cn } from "@/lib/utils";

import type { BackendStatus as Status } from "./workspace-provider";
import { useWorkspace } from "./workspace-provider";

const COPY: Record<Status, { label: string; detail: string; dot: string }> = {
  checking: { label: "Checking…", detail: "Contacting Docent's server.", dot: "bg-muted-foreground/60" },
  online: { label: "Connected", detail: "The server is up and ready to answer.", dot: "bg-success" },
  starting: {
    label: "Starting up…",
    detail: "The server is loading its models.",
    dot: "bg-warning animate-pulse",
  },
  offline: {
    label: "Offline",
    detail: "The server isn't responding. Retrying every 30 seconds.",
    dot: "bg-destructive",
  },
};

export function statusCopy(status: Status) {
  return COPY[status];
}

/** Dot + text (never colour alone). `compact` shows just the dot with a tooltip (sidebar rail). */
export function BackendStatusIndicator({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  const { health, checkHealth } = useWorkspace();
  const c = COPY[health.status];
  const checked = health.checkedAt ? `Last checked ${absoluteTime(new Date(health.checkedAt))}.` : "";

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => void checkHealth()}
          className={cn(
            "flex min-h-9 items-center gap-2 rounded-md text-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground coarse:min-h-11",
            compact ? "size-11 justify-center" : "px-2",
            className,
          )}
          aria-label={`Server status: ${c.label}. Check again`}
        >
          <span className="relative flex size-2.5 items-center justify-center" aria-hidden>
            <span className={cn("size-2 rounded-full", c.dot)} />
          </span>
          {!compact && <span className="font-medium">{c.label}</span>}
        </button>
      </TooltipTrigger>
      <TooltipContent side={compact ? "right" : "top"} className="max-w-60">
        <p className="font-medium">{c.label}</p>
        <p className="opacity-90">
          {c.detail} {checked} Click to check now.
        </p>
      </TooltipContent>
    </Tooltip>
  );
}
