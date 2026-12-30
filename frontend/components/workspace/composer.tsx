"use client";

import { ArrowUp, Info, Square } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { fmtInt } from "@/lib/format";
import { cn } from "@/lib/utils";

import { useChatActions, useChatState } from "./chat-provider";
import { ScopeBar } from "./scope-picker";
import { useUI } from "./ui-provider";
import { useCountdown } from "./use-now";
import { useWorkspace } from "./workspace-provider";

export const MAX_QUESTION_CHARS = 2000;
const COUNTER_FROM = 1600;
const MAX_LINES = 8;

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Why the composer can't be used right now (null = it can). */
function useDisabledReason(): { reason: string | null; action?: "upload" | "none" } {
  const { health, searchableDocuments: documents, documentsStatus, canUpload } = useWorkspace();
  if (health.status === "offline") {
    return {
      reason:
        "Docent's server is offline, so questions can't be answered right now. It is checked every 30 seconds.",
    };
  }
  if (health.status === "starting")
    return { reason: "Docent is still loading its models. This usually takes a few seconds." };
  if (documentsStatus === "ready" && documents.length === 0) {
    return canUpload
      ? { reason: "Add a document to one of your libraries to start asking questions.", action: "upload" }
      : { reason: "No documents are ready yet. Ask a library owner to share one with you.", action: "none" };
  }
  return { reason: null };
}

export function Composer({ conversationId }: { conversationId: string }) {
  const { streamingIds, rateLimitedUntil, hydrated } = useChatState();
  const { send, stop, getDraft, setDraft } = useChatActions();
  const { registerComposer } = useUI();
  const { openFilePicker } = useWorkspace();
  const { reason, action } = useDisabledReason();

  const [text, setText] = useState(() => getDraft(conversationId));
  const ref = useRef<HTMLTextAreaElement>(null);
  const streaming = streamingIds.has(conversationId);
  const limitLeft = useCountdown(rateLimitedUntil);

  const disabled = reason !== null;
  const tooLong = text.length > MAX_QUESTION_CHARS;
  const canSend =
    !disabled && hydrated && !streaming && text.trim().length > 0 && !tooLong && limitLeft === 0;

  useEffect(() => {
    registerComposer(ref.current);
    return () => registerComposer(null);
  }, [registerComposer]);

  // Grow with the content up to MAX_LINES, then scroll.
  useIsomorphicLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    const line = parseFloat(getComputedStyle(el).lineHeight) || 24;
    const max = line * MAX_LINES + 16;
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
  }, [text]);

  const submit = () => {
    if (!canSend) return;
    if (send(conversationId, text)) {
      setText("");
      setDraft(conversationId, "");
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (streaming) stop(conversationId);
    else submit();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey) return;
    // Don't send while an IME is composing (e.g. confirming a Japanese candidate).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    submit();
  };

  // useId, not the conversation id: a new chat's draft id is random, so it differs
  // between the server render and hydration.
  const uid = useId();
  const hintId = `composer-hint-${uid}`;
  const counterId = `composer-counter-${uid}`;
  const showCounter = text.length >= COUNTER_FROM;

  return (
    <div className="px-3 pb-[max(env(safe-area-inset-bottom),0.75rem)] pt-2 sm:px-6 sm:pb-4">
      <form onSubmit={onSubmit} className="mx-auto w-full max-w-3xl">
        <ScopeBar conversationId={conversationId} disabled={streaming} />
        <div
          className={cn(
            "rounded-2xl border bg-card shadow-sm transition-[border-color,box-shadow] duration-150",
            "focus-within:border-primary/50 focus-within:shadow-md focus-within:ring-4 focus-within:ring-primary/10",
            disabled && "bg-muted/60 shadow-none",
            tooLong &&
              "border-destructive/60 focus-within:border-destructive/60 focus-within:ring-destructive/10",
          )}
        >
          <textarea
            id={`composer-${uid}`}
            ref={ref}
            rows={1}
            value={text}
            disabled={disabled}
            aria-label="Ask a question about your documents"
            aria-describedby={
              [reason ? hintId : null, showCounter ? counterId : null].filter(Boolean).join(" ") || undefined
            }
            aria-invalid={tooLong || undefined}
            placeholder={disabled ? "Asking is unavailable right now" : "Ask anything about your documents…"}
            onChange={(e) => {
              setText(e.target.value);
              setDraft(conversationId, e.target.value);
            }}
            onKeyDown={onKeyDown}
            className="block w-full resize-none bg-transparent px-4 pb-1 pt-3.5 text-base leading-6 outline-none placeholder:text-muted-foreground focus-visible:ring-0 focus-visible:ring-offset-0 disabled:cursor-not-allowed sm:text-[0.9375rem]"
          />
          <div className="flex items-center gap-2 px-2.5 pb-2.5 pl-4">
            <p className="hidden min-w-0 flex-1 truncate text-xs text-muted-foreground sm:block">
              {limitLeft > 0 ? (
                <span className="font-medium text-warning">
                  Rate limited — you can ask again in {limitLeft}s
                </span>
              ) : disabled ? null : (
                <>
                  <kbd className="font-sans">Enter</kbd> to send · <kbd className="font-sans">Shift</kbd> +{" "}
                  <kbd className="font-sans">Enter</kbd> for a new line
                </>
              )}
            </p>
            {limitLeft > 0 && (
              <p className="flex-1 text-xs font-medium text-warning sm:hidden">Try again in {limitLeft}s</p>
            )}
            {limitLeft === 0 && <span className="flex-1 sm:hidden" />}
            {showCounter && (
              <span
                id={counterId}
                className={cn(
                  "font-mono text-xs tabular-nums",
                  tooLong ? "font-semibold text-destructive" : "text-muted-foreground",
                )}
                aria-live="polite"
              >
                {fmtInt(text.length)} / {fmtInt(MAX_QUESTION_CHARS)}
                {tooLong && <span className="sr-only"> characters: too long</span>}
              </span>
            )}
            {streaming ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="submit"
                    size="icon"
                    variant="outline"
                    className="size-9 rounded-full border-foreground/20 coarse:size-11"
                    aria-label="Stop generating"
                  >
                    <Square className="fill-current" aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Stop generating</TooltipContent>
              </Tooltip>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="submit"
                    size="icon"
                    disabled={!canSend}
                    className="size-9 rounded-full coarse:size-11"
                    aria-label="Send question"
                  >
                    <ArrowUp aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {tooLong
                    ? `Questions can be up to ${fmtInt(MAX_QUESTION_CHARS)} characters`
                    : "Send (Enter)"}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
        {reason ? (
          <p
            id={hintId}
            className="mt-2 flex items-start justify-center gap-1.5 px-2 text-center text-xs text-muted-foreground"
          >
            <Info className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>
              {reason}{" "}
              {action === "upload" && (
                <button
                  type="button"
                  onClick={openFilePicker}
                  className="font-medium text-primary underline-offset-2 hover:underline"
                >
                  Upload files
                </button>
              )}
              {action === undefined && (
                <Link
                  href="/app/settings"
                  className="font-medium text-primary underline-offset-2 hover:underline"
                >
                  Check status
                </Link>
              )}
            </span>
          </p>
        ) : (
          <p className="mt-2 hidden text-center text-xs text-muted-foreground sm:block">
            Answers come from your documents. Check the cited passages for anything important.
          </p>
        )}
      </form>
    </div>
  );
}
