"use client";

import { ArrowRight } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { displayName, olderVersionNote, sourceSection, versionLabel } from "@/lib/citations";
import type { Citation } from "@/lib/types";
import { cn } from "@/lib/utils";

import { FileTypeIcon, fileTypeLabel } from "./file-type-icon";
import { HighlightedText } from "./highlighted-text";

/**
 * Citation chips. Streamdown memoises each markdown block, so chips do not get their
 * data through props: they read this per-answer context, which updates when the
 * `sources` event arrives and re-renders every chip inside the memoised blocks.
 */

export interface CitationContextValue {
  sources: ReadonlyMap<number, Citation>;
  terms: readonly string[];
  /** Answer still streaming: sources arrive after the last token. */
  streaming: boolean;
  /** Real hover (mouse/trackpad) -> HoverCard; touch -> Popover on tap. */
  canHover: boolean;
  /** Open the Sources panel at source n (absent on read-only shared pages). */
  onOpen?: (n: number) => void;
  /** Current version number of a document, for the "older version · now vN" note. */
  currentVersionNo?: (documentId: string | null | undefined) => number | null;
}

const CitationContext = createContext<CitationContextValue | null>(null);

export function CitationProvider({ value, children }: { value: CitationContextValue; children: ReactNode }) {
  return <CitationContext.Provider value={value}>{children}</CitationContext.Provider>;
}

export const chipClass =
  "relative mx-[1px] inline-flex h-[1.2rem] min-w-[1.2rem] select-none items-center justify-center rounded-[5px] px-1 align-[0.12em] font-sans text-[0.7rem] font-semibold leading-none tabular-nums no-underline transition-colors";

export function sourceMeta(source: Citation): string {
  const parts: string[] = [];
  if (source.page !== null && source.page !== undefined && source.page !== "")
    parts.push(`Page ${source.page}`);
  const section = sourceSection(source);
  if (section) {
    const crumbs = section.split(/\s*>\s*/).filter(Boolean);
    parts.push(crumbs.slice(-2).join(" › "));
  }
  return parts.join(" · ");
}

export function CitationPreview({
  n,
  source,
  terms,
  onOpen,
  currentNo,
}: {
  n: number;
  source: Citation;
  terms: readonly string[];
  onOpen?: () => void;
  currentNo?: number | null;
}) {
  const name = displayName(source);
  const meta = sourceMeta(source) || fileTypeLabel(source.file_type, source.source);
  const version = versionLabel(source.version_no);
  const older = olderVersionNote(source, currentNo);
  return (
    <div className="p-3.5">
      <div className="flex items-start gap-2.5">
        <FileTypeIcon type={source.file_type} name={source.source} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={name}>
            {name}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {version && <span className="font-mono text-foreground/80">{version}</span>}
            {version && meta ? " · " : ""}
            {meta}
          </p>
          {older && (
            <p className="mt-1 inline-flex rounded-full bg-warning/15 px-1.5 py-px text-[11px] font-medium text-warning">
              {older}
            </p>
          )}
        </div>
        <span className={cn(chipClass, "bg-primary/10 text-primary")} aria-label={`Source ${n}`}>
          {n}
        </span>
      </div>
      <p className="mt-2.5 line-clamp-6 text-[13px] leading-relaxed text-foreground/90">
        <HighlightedText text={source.snippet} terms={terms} />
      </p>
      {onOpen && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-mx-2 mt-2 h-8 gap-1.5 px-2 text-primary hover:bg-primary/10 hover:text-primary coarse:h-11"
          onClick={onOpen}
        >
          Open in sources
          <ArrowRight aria-hidden />
        </Button>
      )}
    </div>
  );
}

/** One `[n]` marker. `pending` is for a marker still being typed (`[1` mid-stream). */
export function CitationChip({ n, pending = false }: { n: number; pending?: boolean }) {
  const ctx = useContext(CitationContext);
  const source = ctx?.sources.get(n);

  if (!ctx || !source || pending) {
    const waiting = pending || ctx?.streaming;
    return (
      <span
        className={cn(chipClass, "bg-muted text-muted-foreground")}
        title={waiting ? undefined : "This source wasn't returned with the answer"}
      >
        <span className="sr-only">{waiting ? "Citation " : "Citation (source unavailable) "}</span>
        {n}
      </span>
    );
  }

  const name = displayName(source);
  const meta = sourceMeta(source);
  const version = versionLabel(source.version_no);
  const label = `Source ${n}: ${name}${version ? ` ${version}` : ""}${meta ? `, ${meta}` : ""}`;
  const currentNo = ctx.currentVersionNo?.(source.document_id) ?? null;
  const open = ctx.onOpen ? () => ctx.onOpen?.(n) : undefined;
  const trigger = (
    <button
      type="button"
      aria-label={label}
      className={cn(
        chipClass,
        "cursor-pointer bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground focus-visible:ring-offset-1 data-[state=open]:bg-primary data-[state=open]:text-primary-foreground",
        // Bigger hit area on touch screens without changing the layout.
        "coarse:after:absolute coarse:after:-inset-x-2 coarse:after:-inset-y-3 coarse:after:content-['']",
      )}
      onClick={ctx.canHover ? open : undefined}
    >
      {n}
    </button>
  );

  if (ctx.canHover) {
    return (
      <HoverCard openDelay={150} closeDelay={100}>
        <HoverCardTrigger asChild>{trigger}</HoverCardTrigger>
        <HoverCardContent side="top" align="start" className="w-80 p-0">
          <CitationPreview n={n} source={source} terms={ctx.terms} onOpen={open} currentNo={currentNo} />
        </HoverCardContent>
      </HoverCard>
    );
  }

  return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent side="top" align="center" className="w-[min(20rem,calc(100vw-2rem))] p-0">
        <CitationPreview n={n} source={source} terms={ctx.terms} onOpen={open} currentNo={currentNo} />
      </PopoverContent>
    </Popover>
  );
}
