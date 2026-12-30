"use client";

import { AlertCircle, Check, ChevronDown, Copy, RotateCcw, Square } from "lucide-react";
import dynamic from "next/dynamic";
import { memo, useCallback, useMemo, useState } from "react";
import { toast } from "sonner";

import { LogoMark } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  buildSourceMap,
  citedNumbers,
  groupSourcesByDocument,
  olderVersionNote,
  versionLabel,
} from "@/lib/citations";
import { fmtMs } from "@/lib/format";
import { extractKeyTerms } from "@/lib/highlight";
import type { AssistantMessage, UserMessage } from "@/lib/types";
import { cn } from "@/lib/utils";

import { CitationProvider, chipClass, type CitationContextValue } from "./citation-chip";
import { FileTypeIcon, fileTypeLabel } from "./file-type-icon";
import { IconButton } from "./icon-button";
import { useCountdown } from "./use-now";
import { useWorkspace } from "./workspace-provider";

/**
 * Streamdown + Shiki load on the client only. Shiki is an ESM package that Next
 * externalises in the SSR bundle as an async import, which would make every module
 * importing it async and break server rendering of the chat routes. Answers are
 * fetched on the client with the user's token anyway, so nothing is lost. ChatThread
 * prefetches the chunk on mount.
 */
const AnswerMarkdown = dynamic(() => import("./answer-markdown").then((m) => m.AnswerMarkdown), {
  ssr: false,
  loading: () => (
    <div className="space-y-2 py-1" aria-hidden>
      <div className="h-3 w-11/12 animate-pulse rounded bg-muted" />
      <div className="h-3 w-3/4 animate-pulse rounded bg-muted" />
    </div>
  ),
});

export function prefetchAnswerRenderer() {
  void import("./answer-markdown");
}

// ------------------------------------------------------------------- user

export const UserBubble = memo(function UserBubble({ message }: { message: UserMessage }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-[0.9375rem] leading-relaxed text-primary-foreground shadow-sm sm:max-w-[75%]">
        <span className="sr-only">You asked: </span>
        {message.content}
      </div>
    </div>
  );
});

// -------------------------------------------------------------- assistant

interface AssistantProps {
  message: AssistantMessage;
  conversationId: string;
  canHover: boolean;
  /** Another answer in this conversation is streaming (disables Regenerate). */
  busy: boolean;
  onOpenSources: (messageId: string, n: number | null) => void;
  onRegenerate: (messageId: string) => void;
}

export const AssistantItem = memo(function AssistantItem({
  message,
  canHover,
  busy,
  onOpenSources,
  onRegenerate,
}: AssistantProps) {
  const streaming = message.status === "streaming";
  const sourceMap = useMemo(() => buildSourceMap(message.sources), [message.sources]);
  const terms = useMemo(() => extractKeyTerms(message.question), [message.question]);
  const openAt = useCallback((n: number | null) => onOpenSources(message.id, n), [onOpenSources, message.id]);
  const { currentVersionNo } = useWorkspace();

  const citation = useMemo<CitationContextValue>(
    () => ({
      sources: sourceMap,
      terms,
      streaming,
      canHover,
      onOpen: (n: number) => openAt(n),
      currentVersionNo,
    }),
    [sourceMap, terms, streaming, canHover, openAt, currentVersionNo],
  );

  const searching = streaming && message.content.length === 0;
  const finished = !streaming;

  return (
    <div className="flex gap-3 sm:gap-4">
      <LogoMark className="mt-0.5 hidden size-7 shrink-0 sm:block" />
      <div className="min-w-0 flex-1">
        <span className="sr-only">Docent answered: </span>
        {searching ? (
          <SearchingIndicator />
        ) : message.content ? (
          <CitationProvider value={citation}>
            <AnswerMarkdown content={message.content} streaming={streaming} />
          </CitationProvider>
        ) : message.status === "done" ? (
          <p className="text-[0.9375rem] text-muted-foreground">The server returned an empty answer.</p>
        ) : null}

        {message.status === "stopped" && (
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">
            <Square className="size-3 fill-current" aria-hidden />
            Stopped
          </p>
        )}

        {message.status === "error" && message.error && (
          <AnswerErrorAlert message={message} busy={busy} onRetry={() => onRegenerate(message.id)} />
        )}

        {finished && message.sources && message.sources.length > 0 && (
          <SourcesRow message={message} onOpen={openAt} currentVersionNo={currentVersionNo} />
        )}

        {finished && (message.content || message.metrics) && (
          <AnswerFooter message={message} busy={busy} onRegenerate={() => onRegenerate(message.id)} />
        )}
      </div>
    </div>
  );
});

function SearchingIndicator() {
  return (
    <div className="py-1" aria-hidden>
      <p className="animate-shimmer bg-[linear-gradient(90deg,hsl(var(--muted-foreground))_25%,hsl(var(--foreground))_50%,hsl(var(--muted-foreground))_75%)] bg-[length:200%_100%] bg-clip-text text-[0.9375rem] font-medium text-transparent">
        Searching your documents…
      </p>
      <div className="mt-3 space-y-2">
        <div className="h-3 w-11/12 animate-pulse rounded bg-muted" />
        <div className="h-3 w-4/5 animate-pulse rounded bg-muted" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- sources

/** Cited documents under an answer. Without `onOpen` (shared pages) the items are not buttons. */
export function SourcesRow({
  message,
  onOpen,
  currentVersionNo,
}: {
  message: Pick<AssistantMessage, "id" | "sources" | "content">;
  onOpen?: (n: number | null) => void;
  currentVersionNo?: (documentId: string | null | undefined) => number | null;
}) {
  const { groups, count, extra } = useMemo(() => {
    const all = message.sources ?? [];
    const available = new Set(buildSourceMap(all).keys());
    const cited = new Set(citedNumbers(message.content).filter((n) => available.has(n)));
    const only = cited.size > 0 ? cited : undefined;
    const g = groupSourcesByDocument(all, only);
    const shown = only ? cited.size : available.size;
    return { groups: g, count: shown, extra: Math.max(0, available.size - shown) };
  }, [message.sources, message.content]);

  const labelId = `sources-${message.id}`;
  return (
    <div className="mt-4">
      <p id={labelId} className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        Sources ({count})
      </p>
      <ul aria-labelledby={labelId} className="flex flex-wrap gap-2">
        {groups.map((g) => {
          const version = versionLabel(g.versionNo);
          const older = g.isCurrent
            ? null
            : olderVersionNote({ is_current_version: false }, currentVersionNo?.(g.documentId));
          const where =
            g.pages.length > 0
              ? `${g.pages.length > 1 ? "Pages" : "Page"} ${g.pages.slice(0, 4).join(", ")}`
              : fileTypeLabel(g.fileType, g.name);
          const body = (
            <>
              <FileTypeIcon type={g.fileType} name={g.name} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium leading-tight">
                  {g.name}
                  {version && (
                    <span className="ml-1 font-mono text-xs font-normal text-muted-foreground">
                      {version}
                    </span>
                  )}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {older ? <span className="font-medium text-warning">{older}</span> : where}
                </span>
              </span>
              <span className="flex shrink-0 gap-0.5" aria-hidden>
                {g.numbers.slice(0, 4).map((n) => (
                  <span key={n} className={cn(chipClass, "bg-primary/10 text-primary")}>
                    {n}
                  </span>
                ))}
                {g.numbers.length > 4 && (
                  <span className={cn(chipClass, "bg-muted text-muted-foreground")}>
                    +{g.numbers.length - 4}
                  </span>
                )}
              </span>
            </>
          );
          const label = `${g.name}${version ? ` ${version}` : ""}${older ? ` (${older})` : ""}, citations ${g.numbers.join(", ")}`;
          const itemClass =
            "group flex min-h-11 max-w-[18rem] items-center gap-2.5 rounded-lg border bg-card px-2.5 py-1.5 text-left shadow-sm";
          return (
            <li key={g.key} className="min-w-0 max-w-full">
              {onOpen ? (
                <button
                  type="button"
                  onClick={() => onOpen(g.numbers[0] ?? null)}
                  className={cn(itemClass, "transition-colors hover:border-primary/40 hover:bg-accent/40")}
                  aria-label={`${label}. Open in sources`}
                >
                  {body}
                </button>
              ) : (
                <div className={itemClass} aria-label={label} role="group">
                  {body}
                </div>
              )}
            </li>
          );
        })}
        {extra > 0 && onOpen && (
          <li>
            <button
              type="button"
              onClick={() => onOpen(null)}
              className="flex min-h-11 items-center rounded-lg px-2.5 text-[13px] font-medium text-primary hover:bg-primary/10"
            >
              {extra} more retrieved
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}

// ----------------------------------------------------------------- footer

function AnswerFooter({
  message,
  busy,
  onRegenerate,
}: {
  message: AssistantMessage;
  busy: boolean;
  onRegenerate: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const detailsId = `details-${message.id}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      toast.success("Answer copied");
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Couldn't copy", { description: "Your browser blocked clipboard access." });
    }
  };

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-3">
      <div className="-ml-2 flex flex-wrap items-center gap-0.5">
        {message.content && (
          <IconButton
            label={copied ? "Copied" : "Copy answer"}
            onClick={copy}
            className="text-muted-foreground"
          >
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          </IconButton>
        )}
        <IconButton
          label="Regenerate answer"
          onClick={onRegenerate}
          disabled={busy}
          className="text-muted-foreground"
        >
          <RotateCcw aria-hidden />
        </IconButton>
        {message.metrics && (
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-9 gap-1 px-2 text-xs font-medium text-muted-foreground coarse:h-11"
              aria-controls={detailsId}
            >
              Retrieval details
              <ChevronDown
                className={cn("transition-transform duration-200", open && "rotate-180")}
                aria-hidden
              />
            </Button>
          </CollapsibleTrigger>
        )}
        {message.metrics && !open && (
          <span className="ml-1 font-mono text-xs text-muted-foreground">
            {fmtMs(message.metrics.total_ms)}
          </span>
        )}
      </div>
      {message.metrics && (
        <CollapsibleContent
          id={detailsId}
          className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down"
        >
          <RetrievalDetails message={message} />
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}

function RetrievalDetails({ message }: { message: AssistantMessage }) {
  const m = message.metrics!;
  const rows: [string, string][] = [
    ["Total", fmtMs(m.total_ms)],
    ["Retrieval", fmtMs(m.retrieval_ms)],
    ["Generation", fmtMs(m.generation_ms)],
    ["First token", fmtMs(m.ttft_ms)],
    ["Context passages", String(m.n_context_docs)],
    ["Retrieval mode", m.retrieval_mode || "—"],
    ["Rerank", m.rerank ? "on" : "off"],
    ["Depth (k)", message.k == null ? "server default" : String(message.k)],
    ["Model", m.model || "—"],
  ];
  if (message.clientMs) rows.push(["Round trip (browser)", fmtMs(message.clientMs)]);
  return (
    <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-2 rounded-lg border bg-sidebar p-3.5 font-mono text-xs sm:grid-cols-3">
      {rows.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="truncate text-foreground" title={v}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// ------------------------------------------------------------------ error

function AnswerErrorAlert({
  message,
  busy,
  onRetry,
}: {
  message: AssistantMessage;
  busy: boolean;
  onRetry: () => void;
}) {
  const error = message.error!;
  const until = error.retryAfter ? error.at + error.retryAfter * 1000 : null;
  const left = useCountdown(until);
  const limited = Boolean(error.retryAfter);

  return (
    <div className="mt-3 flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/[0.06] p-3.5 text-sm sm:flex-row sm:items-start">
      <AlertCircle className="mt-0.5 hidden size-4 shrink-0 text-destructive sm:block" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-foreground">
          {limited
            ? left > 0
              ? `Rate limited — try again in ${left}s`
              : "Rate limit passed — you can try again"
            : message.content
              ? "The answer was interrupted"
              : "Couldn't answer this question"}
        </p>
        <p className="mt-0.5 text-muted-foreground">{error.message}</p>
        {error.requestId && (
          <p className="mt-1.5 font-mono text-xs text-muted-foreground">
            Request ID: <span className="select-all text-foreground">{error.requestId}</span>
          </p>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-9 shrink-0 self-start bg-card coarse:h-11"
        onClick={onRetry}
        disabled={busy || left > 0}
      >
        <RotateCcw aria-hidden />
        {left > 0 ? `Retry in ${left}s` : "Retry"}
      </Button>
    </div>
  );
}
