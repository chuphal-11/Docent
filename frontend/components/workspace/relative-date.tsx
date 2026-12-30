"use client";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { absoluteTime, parseDate, relativeTime } from "@/lib/format";

/** "3 min ago", with the absolute time in a tooltip. */
export function RelativeDate({ iso, prefix }: { iso: string | null | undefined; prefix?: string }) {
  const date = parseDate(iso);
  if (!date || !iso) return <span className="text-muted-foreground">—</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time
          dateTime={iso}
          className="cursor-default underline decoration-muted-foreground/50 decoration-dotted underline-offset-4"
          tabIndex={0}
        >
          {prefix}
          {relativeTime(date)}
        </time>
      </TooltipTrigger>
      <TooltipContent>{absoluteTime(date)}</TooltipContent>
    </Tooltip>
  );
}
