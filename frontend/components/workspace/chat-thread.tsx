"use client";

import { ArrowDown, CloudOff, MessageSquareDashed, PanelRight, RefreshCw, SquarePen } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { resolveConversationId } from "@/lib/conversations";
import type { AssistantMessage, Conversation } from "@/lib/types";
import { cn } from "@/lib/utils";

import { useChatActions, useChatState } from "./chat-provider";
import { Composer } from "./composer";
import { ShareButton } from "./share-dialog";
import { DocumentsErrorState, Greeting, GreetingSkeleton, NoDocumentsState } from "./empty-states";
import { IconButton } from "./icon-button";
import { AssistantItem, UserBubble, prefetchAnswerRenderer } from "./message-item";
import { conversationHref, conversationIdFromPath } from "./routes";
import { useUI } from "./ui-provider";
import { CAN_HOVER_QUERY, useMediaQuery } from "./use-media-query";
import { useWorkspace } from "./workspace-provider";

/**
 * Shared by /app and /app/c/[id]. The conversation id comes from the pathname, with
 * the provider's draft id standing in at /app. After the first question the URL is
 * moved to /app/c/<id> with history.replaceState: Next keeps the current tree
 * mounted, usePathname updates, and the id stays the same, so nothing remounts and
 * the stream keeps going.
 */
export function ChatRoute() {
  const pathname = usePathname();
  const { conversations, draftId, aliases, loadStatus } = useChatState();
  const { setLastViewed, ensureLoaded } = useChatActions();

  const routeId = conversationIdFromPath(pathname);
  const rawId = routeId ?? draftId;
  // After the first `meta` event a draft id resolves to the server's conversation id.
  const id = resolveConversationId({ aliases }, rawId);
  // Keep the thread's React key at the draft id across the handoff so nothing remounts.
  const threadKey = Object.keys(aliases).find((k) => aliases[k] === id) ?? id;
  const conversation = conversations.find((c) => c.id === id);
  const onServer = Boolean(conversation && !conversation.draft);
  const loaded = conversation?.loaded ?? false;

  useEffect(() => {
    if (!routeId && onServer && id !== rawId) window.history.replaceState(null, "", conversationHref(id));
  }, [routeId, onServer, id, rawId]);

  useEffect(() => {
    if (routeId && !loaded) ensureLoaded(id);
  }, [routeId, loaded, id, ensureLoaded]);

  useEffect(() => {
    if (onServer) setLastViewed(id);
  }, [onServer, id, setLastViewed]);

  const title = conversation?.title;
  useEffect(() => {
    document.title = title ? `${title} · Docent` : "New chat · Docent";
  }, [title]);

  if (routeId && !loaded) {
    const status = loadStatus[id];
    if (status === "missing") return <ConversationNotFound />;
    if (status === "error") return <ConversationLoadError onRetry={() => ensureLoaded(id, true)} />;
    return <ThreadSkeleton />;
  }
  return <ChatThread key={threadKey} conversationId={id} conversation={conversation} />;
}

function ConversationLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex h-full items-center justify-center px-6">
      <div className="max-w-sm text-center" role="alert">
        <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
          <CloudOff className="size-5" aria-hidden />
        </span>
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">Couldn&apos;t load this conversation</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The server didn&apos;t respond. Your conversation is safe; try again in a moment.
        </p>
        <Button variant="outline" className="mt-6 h-10 bg-card coarse:h-11" onClick={onRetry}>
          <RefreshCw aria-hidden />
          Try again
        </Button>
      </div>
    </div>
  );
}

function ThreadSkeleton() {
  return (
    <div
      className="mx-auto w-full max-w-3xl space-y-8 px-4 py-10"
      role="status"
      aria-label="Loading conversation"
    >
      <Skeleton className="ml-auto h-11 w-2/3 rounded-2xl" />
      <div className="space-y-2.5">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    </div>
  );
}

function ConversationNotFound() {
  const { newChat } = useChatActions();
  useEffect(() => {
    document.title = "Conversation not found · Docent";
  }, []);
  return (
    <div className="flex h-full items-center justify-center px-6">
      <div className="max-w-sm text-center">
        <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
          <MessageSquareDashed className="size-5" aria-hidden />
        </span>
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">Conversation not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          It may have been deleted, or it belongs to another account. Conversations are private to the person
          who started them.
        </p>
        <Button className="mt-6 h-10 coarse:h-11" onClick={newChat}>
          <SquarePen aria-hidden />
          New chat
        </Button>
      </div>
    </div>
  );
}

const NEAR_BOTTOM_PX = 96;

function ChatThread({
  conversationId,
  conversation,
}: {
  conversationId: string;
  conversation?: Conversation;
}) {
  const { streamingIds } = useChatState();
  const { send, regenerate } = useChatActions();
  const { openSources, sources, sourcesOpen, closeSources } = useUI();
  const { searchableDocuments: documents, documentsStatus, documentsError, health } = useWorkspace();
  const canHover = useMediaQuery(CAN_HOVER_QUERY, true);

  const messages = conversation?.messages ?? [];
  const busy = streamingIds.has(conversationId);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  // Empty states (greeting, drop zone) read from the top; only a thread follows the bottom.
  const following = useRef(messages.length > 0);
  following.current = messages.length > 0;

  useEffect(() => prefetchAnswerRenderer(), []);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    stick.current = true;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduce ? "smooth" : "auto" });
  }, []);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    stick.current = near;
    setAtBottom(near);
  }, []);

  // Follow new content only while the reader is near the bottom. Instant scroll, no
  // per-token smooth scrolling.
  useEffect(() => {
    const content = contentRef.current;
    const el = scrollRef.current;
    if (!content || !el) return;
    const ro = new ResizeObserver(() => {
      if (!following.current) return;
      if (stick.current) el.scrollTop = el.scrollHeight;
      else setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX);
    });
    ro.observe(content);
    if (following.current) el.scrollTop = el.scrollHeight;
    return () => ro.disconnect();
  }, []);

  // A new question always brings the thread to the bottom.
  const userCount = messages.filter((m) => m.role === "user").length;
  const prevUserCount = useRef(userCount);
  useEffect(() => {
    if (userCount > prevUserCount.current) scrollToBottom();
    prevUserCount.current = userCount;
  }, [userCount, scrollToBottom]);

  // The Sources panel belongs to one conversation; close it when switching away.
  useEffect(() => {
    if (sources && sources.conversationId !== conversationId) closeSources();
  }, [sources, conversationId, closeSources]);

  const onOpenSources = useCallback(
    (messageId: string, n: number | null) => openSources(conversationId, messageId, n),
    [openSources, conversationId],
  );
  const onRegenerate = useCallback(
    (messageId: string) => regenerate(conversationId, messageId),
    [regenerate, conversationId],
  );
  const ask = useCallback((q: string) => send(conversationId, q), [send, conversationId]);

  const lastWithSources = [...messages]
    .reverse()
    .find((m): m is AssistantMessage => m.role === "assistant" && (m.sources?.length ?? 0) > 0);
  const sourcesToggle = () => {
    if (sourcesOpen && sources?.conversationId === conversationId) closeSources();
    else if (sources?.conversationId === conversationId)
      openSources(conversationId, sources.messageId, sources.focus);
    else if (lastWithSources) openSources(conversationId, lastWithSources.id, null);
  };

  let empty: ReactNode = null;
  if (messages.length === 0) {
    if (documentsStatus === "loading") empty = <GreetingSkeleton />;
    else if (documentsStatus === "error")
      empty = <DocumentsErrorState message={documentsError} offline={health.status === "offline"} />;
    else if (documents.length === 0) empty = <NoDocumentsState />;
    else empty = <Greeting onAsk={ask} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {conversation && (
        <header className="hidden h-14 shrink-0 items-center gap-3 border-b border-border/60 px-4 md:flex lg:px-6">
          <h1 className="min-w-0 flex-1 truncate font-sans text-sm font-medium" title={conversation.title}>
            {conversation.title}
          </h1>
          <ShareButton conversation={conversation} />
          {lastWithSources && (
            <IconButton
              label={sourcesOpen ? "Hide sources" : "Show sources"}
              side="bottom"
              onClick={sourcesToggle}
              aria-expanded={sourcesOpen}
              aria-controls="sources-panel"
              className={cn(sourcesOpen && "bg-accent text-accent-foreground")}
            >
              <PanelRight aria-hidden />
            </IconButton>
          )}
        </header>
      )}

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div ref={contentRef} className="mx-auto w-full max-w-3xl px-4 pb-8 pt-6 sm:px-6">
          {empty ?? (
            <ol className="space-y-8" aria-label="Conversation">
              {messages.map((m) => (
                <li key={m.id}>
                  {m.role === "user" ? (
                    <UserBubble message={m} />
                  ) : (
                    <AssistantItem
                      message={m}
                      conversationId={conversationId}
                      canHover={canHover}
                      busy={busy}
                      onOpenSources={onOpenSources}
                      onRegenerate={onRegenerate}
                    />
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>

      <div className="relative shrink-0">
        {!atBottom && messages.length > 0 && (
          <div className="pointer-events-none absolute inset-x-0 -top-14 flex justify-center">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => scrollToBottom(true)}
              className="pointer-events-auto h-9 gap-1.5 rounded-full bg-card shadow-md animate-in fade-in-0 slide-in-from-bottom-1 coarse:h-11"
            >
              <ArrowDown aria-hidden />
              Jump to latest
            </Button>
          </div>
        )}
        <Composer conversationId={conversationId} />
      </div>
    </div>
  );
}
