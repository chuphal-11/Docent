"use client";

import { BookOpenText, FileText, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef } from "react";

import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { citedNumbers, displayName, olderVersionNote, sourceNumber, versionLabel } from "@/lib/citations";
import { extractKeyTerms } from "@/lib/highlight";
import type { AssistantMessage, Citation } from "@/lib/types";
import { cn } from "@/lib/utils";

import { useChatState } from "./chat-provider";
import { chipClass, sourceMeta } from "./citation-chip";
import { FileTypeIcon, fileTypeLabel } from "./file-type-icon";
import { HighlightedText } from "./highlighted-text";
import { IconButton } from "./icon-button";
import { useUI } from "./ui-provider";
import { useWorkspace } from "./workspace-provider";

/**
 * Every passage retrieved for one answer, in citation order. Used in the resizable
 * right panel (lg and up) and in a bottom sheet below lg.
 */
export function SourcesPanel({ variant }: { variant: "panel" | "sheet" }) {
  const { sources: target, closeSources } = useUI();
  const { conversations } = useChatState();

  const message = useMemo(() => {
    if (!target) return null;
    const c = conversations.find((x) => x.id === target.conversationId);
    const m = c?.messages.find((x) => x.id === target.messageId);
    return m && m.role === "assistant" ? (m as AssistantMessage) : null;
  }, [conversations, target]);

  const list = message?.sources ?? [];
  const cited = useMemo(() => new Set(citedNumbers(message?.content ?? "")), [message?.content]);
  const terms = useMemo(() => extractKeyTerms(message?.question ?? ""), [message?.question]);
  const listRef = useRef<HTMLDivElement>(null);

  // Scroll to (and focus) the requested citation every time a chip is activated.
  useEffect(() => {
    if (!target?.focus || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-source="${target.focus}"]`);
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const raf = requestAnimationFrame(() => {
      el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
      el.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [target?.focus, target?.nonce, message?.id]);

  const heading =
    variant === "sheet" ? (
      <SheetTitle className="font-sans text-sm font-semibold">Sources</SheetTitle>
    ) : (
      <h2 className="font-sans text-sm font-semibold">Sources</h2>
    );

  return (
    <aside id="sources-panel" aria-label="Sources" className="flex h-full min-h-0 flex-col bg-sidebar">
      <div
        className={cn("flex h-14 shrink-0 items-center gap-2 border-b px-4", variant === "sheet" && "pr-14")}
      >
        <BookOpenText className="size-4 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">{heading}</div>
        {list.length > 0 && (
          <span className="text-xs text-muted-foreground">
            {cited.size > 0
              ? `${[...cited].filter((n) => list.some((s, i) => sourceNumber(s, i) === n)).length} cited · `
              : ""}
            {list.length} retrieved
          </span>
        )}
        {variant === "panel" && (
          <IconButton label="Close sources" shortcut="Esc" side="bottom" onClick={closeSources}>
            <X aria-hidden />
          </IconButton>
        )}
      </div>
      {variant === "sheet" && (
        <SheetDescription className="sr-only">Passages retrieved for the selected answer.</SheetDescription>
      )}

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        {!message || list.length === 0 ? (
          <p className="pt-10 text-center text-sm text-muted-foreground">
            {message
              ? "This answer came back without sources."
              : "Select a citation in an answer to see its passage."}
          </p>
        ) : (
          <>
            <p className="mb-3 line-clamp-2 text-xs text-muted-foreground">
              For: <span className="text-foreground">{message.question}</span>
            </p>
            <ol className="space-y-3">
              {list.map((s, i) => {
                const n = sourceNumber(s, i);
                return (
                  <li key={`${n}-${i}`}>
                    <SourceCard
                      n={n}
                      source={s}
                      cited={cited.has(n)}
                      focused={target?.focus === n}
                      terms={terms}
                    />
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </div>
    </aside>
  );
}

function SourceCard({
  n,
  source,
  cited,
  focused,
  terms,
}: {
  n: number;
  source: Citation;
  cited: boolean;
  focused: boolean;
  terms: readonly string[];
}) {
  const { currentVersionNo, hrefForDocument } = useWorkspace();
  const name = displayName(source);
  const meta = sourceMeta(source);
  const version = versionLabel(source.version_no);
  const older = olderVersionNote(source, currentVersionNo(source.document_id));
  const href = hrefForDocument(source.document_id);
  return (
    <article
      data-source={n}
      tabIndex={-1}
      aria-label={`Source ${n}: ${name}`}
      className={cn(
        "scroll-mt-2 rounded-xl border bg-card p-3.5 shadow-sm outline-none transition-[border-color,box-shadow] duration-200",
        focused && "border-primary/50 ring-2 ring-primary/15",
      )}
    >
      <header className="flex items-start gap-2.5">
        <span
          className={cn(
            chipClass,
            "mt-0.5",
            cited ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
          )}
        >
          {n}
        </span>
        <FileTypeIcon type={source.file_type} name={source.source} size="sm" className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium leading-5" title={name}>
            {name}
            {version && (
              <span className="ml-1.5 font-mono text-xs font-normal text-muted-foreground">{version}</span>
            )}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {meta || fileTypeLabel(source.file_type, source.source)}
          </p>
          {older && (
            <p className="mt-1 inline-flex rounded-full bg-warning/15 px-1.5 py-px text-[11px] font-medium text-warning">
              {older}
            </p>
          )}
        </div>
      </header>
      <p className="mt-2.5 whitespace-pre-line text-[13px] leading-relaxed text-foreground/90">
        <HighlightedText text={source.snippet} terms={terms} />
      </p>
      <footer className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className={cn("font-medium", cited ? "text-primary" : undefined)}>
          {cited ? "Cited in the answer" : "Retrieved, not cited"}
        </span>
        {typeof source.score === "number" && (
          <span className="font-mono">relevance {source.score.toFixed(2)}</span>
        )}
        {typeof source.chunk_index === "number" && (
          <span className="font-mono">passage #{source.chunk_index}</span>
        )}
        {href && (
          <Link
            href={href}
            className="ml-auto inline-flex items-center gap-1 font-medium text-primary hover:underline"
          >
            <FileText className="size-3" aria-hidden />
            Open document
          </Link>
        )}
      </footer>
    </article>
  );
}
