"use client";

import { ArrowRight, Eye, Link2Off, RefreshCw } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { Logo, LogoMark } from "@/components/brand/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, getSharedConversation } from "@/lib/api";
import { buildSourceMap } from "@/lib/citations";
import { messagesFromServer } from "@/lib/conversations";
import { absoluteTime, parseDate } from "@/lib/format";
import { extractKeyTerms } from "@/lib/highlight";
import type { AssistantMessage, SharedConversation } from "@/lib/types";

import { CitationProvider, type CitationContextValue } from "@/components/workspace/citation-chip";
import { SourcesRow, UserBubble } from "@/components/workspace/message-item";
import { SessionProvider } from "@/components/workspace/session-provider";
import { CAN_HOVER_QUERY, useMediaQuery } from "@/components/workspace/use-media-query";

const AnswerMarkdown = dynamic(
  () => import("@/components/workspace/answer-markdown").then((m) => m.AnswerMarkdown),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-2 py-1" aria-hidden>
        <div className="h-3 w-11/12 animate-pulse rounded bg-muted" />
        <div className="h-3 w-3/4 animate-pulse rounded bg-muted" />
      </div>
    ),
  },
);

/** /share/[shareId]: a read-only conversation someone shared by link (signed-in users). */
export function SharedConversationPage({ shareId }: { shareId: string }) {
  return (
    <SessionProvider>
      <SharedConversationView shareId={shareId} />
    </SessionProvider>
  );
}

type State =
  | { status: "loading" }
  | { status: "ready"; data: SharedConversation }
  | { status: "missing" }
  | { status: "error"; message: string };

function SharedConversationView({ shareId }: { shareId: string }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    getSharedConversation(shareId, controller.signal)
      .then((data) => setState({ status: "ready", data }))
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        if (e instanceof ApiError && (e.kind === "not_found" || e.kind === "validation"))
          setState({ status: "missing" });
        else
          setState({ status: "error", message: e instanceof Error ? e.message : "Couldn't load the chat." });
      });
    return () => controller.abort();
  }, [shareId, attempt]);

  const title = state.status === "ready" ? state.data.title : null;
  useEffect(() => {
    document.title = title ? `${title} · Shared chat · Docent` : "Shared chat · Docent";
  }, [title]);

  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-3 px-4 sm:px-6">
          <Link href="/app" aria-label="Docent workspace" className="shrink-0">
            <Logo className="h-6" />
          </Link>
          <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            <Eye className="size-3" aria-hidden />
            Read-only
          </span>
          <span className="flex-1" />
          <ThemeToggle />
          <Button asChild size="sm" className="h-9 coarse:h-11">
            <Link href="/app">
              Open Docent
              <ArrowRight aria-hidden />
            </Link>
          </Button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl px-4 pb-20 pt-8 sm:px-6">
        {state.status === "loading" ? (
          <div className="space-y-6" role="status" aria-label="Loading the shared chat">
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="ml-auto h-12 w-1/2 rounded-2xl" />
            <Skeleton className="h-28 w-full" />
          </div>
        ) : state.status === "missing" ? (
          <div className="mx-auto flex max-w-sm flex-col items-center pt-[12vh] text-center">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
              <Link2Off className="size-5" aria-hidden />
            </span>
            <h1 className="mt-5 text-2xl font-semibold tracking-tight">
              This link doesn&apos;t work any more
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              The person who shared it may have stopped sharing, or deleted the chat.
            </p>
          </div>
        ) : state.status === "error" ? (
          <div className="mx-auto flex max-w-sm flex-col items-center pt-[12vh] text-center">
            <h1 className="text-2xl font-semibold tracking-tight">Couldn&apos;t load the chat</h1>
            <p className="mt-2 text-sm text-muted-foreground">{state.message}</p>
            <Button variant="outline" className="mt-6 h-10 bg-card" onClick={() => setAttempt((n) => n + 1)}>
              <RefreshCw aria-hidden />
              Try again
            </Button>
          </div>
        ) : (
          <SharedThread data={state.data} />
        )}
      </main>
    </div>
  );
}

function SharedThread({ data }: { data: SharedConversation }) {
  const messages = useMemo(() => messagesFromServer(data.messages), [data.messages]);
  const created = parseDate(data.created_at);
  return (
    <>
      <h1 className="text-balance text-3xl font-semibold tracking-tight">{data.title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Shared by {data.owner_email ?? "a Docent user"}
        {created ? ` · ${absoluteTime(created)}` : ""}
      </p>
      {messages.length === 0 ? (
        <p className="mt-10 text-sm text-muted-foreground">This chat has no messages yet.</p>
      ) : (
        <ol className="mt-8 space-y-8" aria-label="Conversation">
          {messages.map((m) => (
            <li key={m.id}>
              {m.role === "user" ? <UserBubble message={m} /> : <SharedAnswer message={m} />}
            </li>
          ))}
        </ol>
      )}
      <p className="mt-12 border-t pt-4 text-xs text-muted-foreground">
        Answers were generated from the sharer&apos;s documents. Cited passages are quoted; the documents
        themselves aren&apos;t shared.
      </p>
    </>
  );
}

function SharedAnswer({ message }: { message: AssistantMessage }) {
  const canHover = useMediaQuery(CAN_HOVER_QUERY, true);
  const sources = useMemo(() => buildSourceMap(message.sources), [message.sources]);
  const terms = useMemo(() => extractKeyTerms(message.question), [message.question]);
  const ctx = useMemo<CitationContextValue>(
    () => ({ sources, terms, streaming: false, canHover }),
    [sources, terms, canHover],
  );
  return (
    <div className="flex gap-3 sm:gap-4">
      <LogoMark className="mt-0.5 hidden size-7 shrink-0 sm:block" />
      <div className="min-w-0 flex-1">
        <span className="sr-only">Docent answered: </span>
        {message.content ? (
          <CitationProvider value={ctx}>
            <AnswerMarkdown content={message.content} streaming={false} />
          </CitationProvider>
        ) : (
          <p className="text-sm text-muted-foreground">
            {message.status === "error" ? (message.error?.message ?? "This answer failed.") : "No answer."}
          </p>
        )}
        {message.status === "stopped" && (
          <p className="mt-2 inline-flex rounded-md bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">
            Stopped
          </p>
        )}
        {message.sources && message.sources.length > 0 && <SourcesRow message={message} />}
      </div>
    </div>
  );
}
