"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";

import {
  ApiError,
  deleteAllConversations,
  deleteConversation,
  getConversation,
  isAbortError,
  listConversations,
  renameConversation,
  revokeShare,
  shareConversation,
  streamChat,
  updateConversationScope,
} from "@/lib/api";
import {
  CONVERSATIONS_PAGE_SIZE,
  chatReducer,
  createId,
  hasStreaming,
  initialChatState,
  resolveConversationId,
} from "@/lib/conversations";
import type {
  AnswerError,
  AssistantMessage,
  ChatMeta,
  Conversation,
  ConversationScope,
  UserMessage,
} from "@/lib/types";

import { useUI } from "./ui-provider";

/**
 * Conversations, messages and streaming, stored on the server.
 *
 * This provider lives in the /app layout, above every route segment, so moving
 * between /app, /app/c/[id], Library, Insights and Settings never unmounts it and
 * never aborts an answer that is still streaming. Streams are keyed by conversation
 * (one at a time per conversation), each with its own AbortController.
 *
 * The sidebar list comes from `GET /conversations` (50 at a time, "Load more"), a
 * conversation's messages from `GET /conversations/{id}` when it is opened. A new
 * chat streams under a client draft id until the first `meta` event names the
 * server conversation; the reducer re-keys it and records an alias.
 */

export type ListStatus = "loading" | "ready" | "error";
export type LoadStatus = "loading" | "error" | "missing";

interface ChatStateValue {
  conversations: Conversation[];
  /** The first page of the list has loaded (or failed). */
  hydrated: boolean;
  listStatus: ListStatus;
  listError: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  /** Per-conversation message loading (absent = loaded or not requested). */
  loadStatus: Readonly<Record<string, LoadStatus>>;
  /** Draft id -> server id once `meta` arrives. */
  aliases: Readonly<Record<string, string>>;
  /** Id the next new conversation at /app will get. */
  draftId: string;
  /** Conversations with an answer streaming right now. */
  streamingIds: ReadonlySet<string>;
  /** Epoch ms until which the server asked us to wait (429 / retry_after). */
  rateLimitedUntil: number | null;
  lastViewedId: string | null;
  /** Scopes chosen for chats that aren't on the server yet (by draft id). */
  pendingScopes: Readonly<Record<string, ConversationScope>>;
}

interface ChatActionsValue {
  send: (conversationId: string, question: string) => boolean;
  stop: (conversationId: string) => void;
  regenerate: (conversationId: string, messageId: string) => void;
  rename: (id: string, title: string) => void;
  remove: (id: string) => Promise<void>;
  clearAll: () => Promise<void>;
  loadMore: () => Promise<void>;
  reloadList: () => Promise<void>;
  /** Fetch a conversation's messages (no-op when loaded or streaming). */
  ensureLoaded: (id: string, force?: boolean) => void;
  /** Fresh draft id and navigate to /app. */
  newChat: () => void;
  setLastViewed: (id: string | null) => void;
  getDraft: (conversationId: string) => string;
  setDraft: (conversationId: string, text: string) => void;
  /**
   * Change what a conversation searches. Saved on the server for existing chats;
   * kept here for a new chat and sent with its first question.
   */
  setScope: (conversationId: string, scope: ConversationScope) => void;
  /** Create (idempotent) or revoke the read-only link. Returns the share id. */
  share: (conversationId: string) => Promise<string>;
  unshare: (conversationId: string) => Promise<void>;
}

const ChatStateContext = createContext<ChatStateValue | null>(null);
const ChatActionsContext = createContext<ChatActionsValue | null>(null);

export function useChatState(): ChatStateValue {
  const ctx = useContext(ChatStateContext);
  if (!ctx) throw new Error("useChatState must be used inside <ChatProvider>");
  return ctx;
}

export function useChatActions(): ChatActionsValue {
  const ctx = useContext(ChatActionsContext);
  if (!ctx) throw new Error("useChatActions must be used inside <ChatProvider>");
  return ctx;
}

const TOKEN_FLUSH_MS = 40;

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function ChatProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { prefs, announce, closeSources } = useUI();

  const [state, dispatch] = useReducer(chatReducer, initialChatState);
  const [draftId, setDraftId] = useState(() => createId());
  const [rateLimitedUntil, setRateLimitedUntil] = useState<number | null>(null);
  const [lastViewedId, setLastViewedId] = useState<string | null>(null);
  const [listStatus, setListStatus] = useState<ListStatus>("loading");
  const [listError, setListError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadStatus, setLoadStatus] = useState<Record<string, LoadStatus>>({});
  const [pendingScopes, setPendingScopes] = useState<Record<string, ConversationScope>>({});
  const pendingScopesRef = useRef(pendingScopes);
  pendingScopesRef.current = pendingScopes;

  const latest = useRef(state);
  latest.current = state;
  const kRef = useRef(prefs.k);
  kRef.current = prefs.k;
  const announceRef = useRef(announce);
  announceRef.current = announce;

  /** Streams by the conversation id they were started under (aliases resolve to it). */
  const streams = useRef(new Map<string, { controller: AbortController; messageId: string }>());
  const drafts = useRef(new Map<string, string>());
  const loading = useRef(new Set<string>());

  const streamFor = useCallback((id: string) => {
    const s = streams.current;
    if (s.has(id)) return s.get(id);
    for (const [from, to] of Object.entries(latest.current.aliases)) {
      if ((to === id || from === id) && s.has(from)) return s.get(from);
      if ((to === id || from === id) && s.has(to)) return s.get(to);
    }
    return undefined;
  }, []);

  // ----------------------------------------------------------------- list

  const reloadList = useCallback(async () => {
    try {
      const items = await listConversations({ limit: CONVERSATIONS_PAGE_SIZE });
      dispatch({ type: "listLoaded", items });
      setHasMore(items.length >= CONVERSATIONS_PAGE_SIZE);
      setListStatus("ready");
      setListError(null);
    } catch (error) {
      setListStatus((prev) => (prev === "ready" ? prev : "error"));
      setListError(message(error, "Couldn't load your conversations."));
    }
  }, []);

  useEffect(() => {
    void reloadList();
  }, [reloadList]);

  const loadMore = useCallback(async () => {
    if (loadingMore) return;
    const known = latest.current.conversations.filter((c) => !c.draft && c.updatedAtIso);
    const oldest = known[known.length - 1];
    if (!oldest) return;
    setLoadingMore(true);
    try {
      const items = await listConversations({ limit: CONVERSATIONS_PAGE_SIZE, before: oldest.updatedAtIso });
      dispatch({ type: "listLoaded", items });
      setHasMore(items.length >= CONVERSATIONS_PAGE_SIZE);
    } catch (error) {
      toast.error("Couldn't load more conversations", { description: message(error, "Please try again.") });
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore]);

  const ensureLoaded = useCallback((id: string, force = false) => {
    const resolved = resolveConversationId(latest.current, id);
    const existing = latest.current.conversations.find((c) => c.id === resolved);
    if (!force && existing?.loaded) return;
    if (existing && hasStreaming(existing)) return;
    if (loading.current.has(resolved)) return;
    loading.current.add(resolved);
    setLoadStatus((prev) => ({ ...prev, [resolved]: "loading" }));
    getConversation(resolved)
      .then((detail) => {
        dispatch({ type: "detailLoaded", detail });
        setLoadStatus((prev) => {
          const next = { ...prev };
          delete next[resolved];
          return next;
        });
      })
      .catch((error) => {
        const missing =
          error instanceof ApiError && (error.kind === "not_found" || error.kind === "validation");
        setLoadStatus((prev) => ({ ...prev, [resolved]: missing ? "missing" : "error" }));
      })
      .finally(() => loading.current.delete(resolved));
  }, []);

  // ------------------------------------------------------- token batching

  const pending = useRef(new Map<string, { conversationId: string; text: string }>());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (flushTimer.current) clearTimeout(flushTimer.current);
    flushTimer.current = null;
    if (pending.current.size === 0) return;
    const entries = Array.from(pending.current);
    pending.current.clear();
    for (const [messageId, { conversationId, text }] of entries) {
      dispatch({ type: "append", conversationId, messageId, text });
    }
  }, []);

  const bufferToken = useCallback(
    (conversationId: string, messageId: string, text: string) => {
      const entry = pending.current.get(messageId);
      if (entry) entry.text += text;
      else pending.current.set(messageId, { conversationId, text });
      if (!flushTimer.current) flushTimer.current = setTimeout(flush, TOKEN_FLUSH_MS);
    },
    [flush],
  );

  // ------------------------------------------------------------- streaming

  const limitFor = useCallback((seconds: number | undefined) => {
    if (!seconds || seconds <= 0) return;
    setRateLimitedUntil(Date.now() + seconds * 1000);
  }, []);

  const run = useCallback(
    async ({
      startedUnder,
      messageId,
      userMessageId,
      question,
      k,
      serverConversationId,
      regenerateMessageId,
      scope,
    }: {
      /** Id of the conversation in state when the request started. */
      startedUnder: string;
      messageId: string;
      userMessageId: string | null;
      question: string;
      k: number | null;
      serverConversationId?: string;
      regenerateMessageId?: string;
      /** Sent to set or update the conversation's scope. */
      scope?: ConversationScope;
    }) => {
      const controller = new AbortController();
      streams.current.set(startedUnder, { controller, messageId });
      // The id the conversation has in state right now (changes once, at `meta`).
      let conversationId = startedUnder;
      const started = performance.now();
      const elapsed = () => Math.round(performance.now() - started);
      const patch = (p: Partial<AssistantMessage>) =>
        dispatch({ type: "patch", conversationId, messageId, patch: p });
      const fail = (error: Omit<AnswerError, "at">) => {
        patch({ status: "error", clientMs: elapsed(), error: { ...error, at: Date.now() } });
        limitFor(error.retryAfter);
        announceRef.current(
          error.retryAfter
            ? `Rate limited. Try again in ${error.retryAfter} seconds.`
            : `Couldn't answer: ${error.message}`,
        );
      };
      const onMeta = (meta: ChatMeta) => {
        flush();
        dispatch({ type: "meta", conversationId, userMessageId, assistantMessageId: messageId, meta });
        conversationId = meta.conversation_id;
      };

      let requestId: string | undefined;
      let done = false;
      let failed = false;
      try {
        await streamChat({
          question,
          k,
          conversationId: serverConversationId,
          regenerateMessageId,
          libraryIds: scope?.library_ids,
          documentIds: scope?.document_ids,
          signal: controller.signal,
          onResponse: (id) => {
            requestId = id;
          },
          onEvent: (event) => {
            if (failed) return;
            switch (event.type) {
              case "meta":
                onMeta(event);
                break;
              case "token":
                bufferToken(conversationId, messageId, event.content);
                break;
              case "sources":
                flush();
                patch({ sources: event.sources });
                break;
              case "metrics":
                patch({ metrics: event.metrics });
                break;
              case "done":
                done = true;
                break;
              case "error":
                failed = true;
                flush();
                fail({
                  message: event.message,
                  requestId: event.request_id ?? requestId,
                  retryAfter: event.retry_after,
                });
                break;
            }
          },
        });
        flush();
        if (failed) return;
        if (done) {
          patch({ status: "done", clientMs: elapsed() });
          announceRef.current("Answer ready.");
        } else {
          fail({ message: "The connection closed before the answer finished.", requestId });
        }
      } catch (error) {
        flush();
        if (isAbortError(error)) {
          // The server keeps the partial text as a "stopped" answer.
          patch({ status: "stopped", clientMs: elapsed() });
          return;
        }
        const e = error instanceof ApiError ? error : null;
        fail({
          message: e?.message || "Something went wrong while answering.",
          status: e?.status,
          requestId: e?.requestId ?? requestId,
          retryAfter: e?.retryAfter,
        });
      } finally {
        if (streams.current.get(startedUnder)?.controller === controller)
          streams.current.delete(startedUnder);
      }
    },
    [bufferToken, flush, limitFor],
  );

  const send = useCallback(
    (id: string, question: string) => {
      const q = question.trim();
      const conversationId = resolveConversationId(latest.current, id);
      if (!q || streamFor(conversationId)) return false;
      const existing = latest.current.conversations.find((c) => c.id === conversationId);
      const now = Date.now();
      const k = kRef.current;
      const user: UserMessage = { id: createId(), role: "user", content: q, createdAt: now };
      const assistant: AssistantMessage = {
        id: createId(),
        role: "assistant",
        question: q,
        content: "",
        status: "streaming",
        createdAt: now,
        k,
      };
      const onServer = Boolean(existing && !existing.draft);
      // A new chat sends the scope picked before its first question (none = everything).
      const scope = onServer
        ? undefined
        : (pendingScopesRef.current[conversationId] ?? pendingScopesRef.current[id]);
      dispatch({ type: "start", conversationId, user, assistant, scope });
      drafts.current.delete(id);
      void run({
        startedUnder: conversationId,
        messageId: assistant.id,
        userMessageId: user.id,
        question: q,
        k,
        serverConversationId: onServer ? conversationId : undefined,
        scope,
      });
      return true;
    },
    [run, streamFor],
  );

  const stop = useCallback(
    (conversationId: string) => {
      streamFor(resolveConversationId(latest.current, conversationId))?.controller.abort();
    },
    [streamFor],
  );

  const regenerate = useCallback(
    (id: string, messageId: string) => {
      const conversationId = resolveConversationId(latest.current, id);
      if (streamFor(conversationId)) return;
      const conversation = latest.current.conversations.find((c) => c.id === conversationId);
      const msg = conversation?.messages.find(
        (m): m is AssistantMessage => m.id === messageId && m.role === "assistant",
      );
      if (!conversation || !msg) return;
      const k = kRef.current;
      const answer: AssistantMessage = {
        id: msg.id,
        serverId: msg.serverId,
        role: "assistant",
        question: msg.question,
        content: "",
        status: "streaming",
        createdAt: Date.now(),
        k,
      };
      dispatch({ type: "reset", conversationId, answer });
      const onServer = !conversation.draft;
      const scope = onServer
        ? undefined
        : conversation.libraryIds.length || conversation.documentIds.length
          ? { library_ids: conversation.libraryIds, document_ids: conversation.documentIds }
          : undefined;
      void run({
        scope,
        startedUnder: conversationId,
        messageId: msg.id,
        userMessageId: null,
        question: msg.question,
        k,
        serverConversationId: onServer ? conversationId : undefined,
        // Without a server id (the first request never got a `meta`), ask again instead.
        regenerateMessageId: onServer ? msg.serverId : undefined,
      });
    },
    [run, streamFor],
  );

  const rename = useCallback((id: string, title: string) => {
    const t = title.replace(/\s+/g, " ").trim().slice(0, 120);
    if (!t) return;
    const resolved = resolveConversationId(latest.current, id);
    const before = latest.current.conversations.find((c) => c.id === resolved)?.title;
    dispatch({ type: "rename", id: resolved, title: t });
    renameConversation(resolved, t).catch((error) => {
      if (before) dispatch({ type: "rename", id: resolved, title: before });
      toast.error("Couldn't rename the conversation", { description: message(error, "Please try again.") });
    });
  }, []);

  const remove = useCallback(
    async (id: string) => {
      const resolved = resolveConversationId(latest.current, id);
      const conversation = latest.current.conversations.find((c) => c.id === resolved);
      streamFor(resolved)?.controller.abort();
      if (conversation && !conversation.draft) await deleteConversation(resolved);
      dispatch({ type: "remove", id: resolved });
      drafts.current.delete(id);
      setLastViewedId((prev) => (prev === resolved || prev === id ? null : prev));
      closeSources();
    },
    [closeSources, streamFor],
  );

  const clearAll = useCallback(async () => {
    await deleteAllConversations();
    streams.current.forEach(({ controller }) => controller.abort());
    streams.current.clear();
    dispatch({ type: "clear" });
    drafts.current.clear();
    setLastViewedId(null);
    setHasMore(false);
    setDraftId(createId());
    closeSources();
  }, [closeSources]);

  const newChat = useCallback(() => {
    setDraftId(createId());
    closeSources();
    router.push("/app");
  }, [closeSources, router]);

  const getDraft = useCallback((id: string) => drafts.current.get(id) ?? "", []);
  const setDraft = useCallback((id: string, text: string) => {
    if (text) drafts.current.set(id, text);
    else drafts.current.delete(id);
  }, []);

  // Leaving /app entirely: stop streams (the server stores partial answers as "stopped").
  useEffect(() => {
    const live = streams.current;
    return () => {
      live.forEach(({ controller }) => controller.abort());
      live.clear();
    };
  }, []);

  // Rate limit expiry.
  useEffect(() => {
    if (rateLimitedUntil === null) return;
    const ms = rateLimitedUntil - Date.now();
    const timer = setTimeout(() => setRateLimitedUntil(null), Math.max(0, ms));
    return () => clearTimeout(timer);
  }, [rateLimitedUntil]);

  const streamingIds = useMemo(
    () => new Set(state.conversations.filter(hasStreaming).map((c) => c.id)),
    [state.conversations],
  );

  const stateValue = useMemo<ChatStateValue>(
    () => ({
      conversations: state.conversations,
      hydrated: listStatus !== "loading",
      listStatus,
      listError,
      hasMore,
      loadingMore,
      loadStatus,
      aliases: state.aliases,
      draftId,
      streamingIds,
      rateLimitedUntil,
      lastViewedId,
      pendingScopes,
    }),
    [
      pendingScopes,
      state.conversations,
      state.aliases,
      listStatus,
      listError,
      hasMore,
      loadingMore,
      loadStatus,
      draftId,
      streamingIds,
      rateLimitedUntil,
      lastViewedId,
    ],
  );

  const setScope = useCallback((id: string, scope: ConversationScope) => {
    const resolved = resolveConversationId(latest.current, id);
    const existing = latest.current.conversations.find((c) => c.id === resolved);
    if (!existing || existing.draft) {
      // Not on the server yet: remember it for the first question.
      setPendingScopes((prev) => ({ ...prev, [resolved]: scope }));
      if (existing) dispatch({ type: "scope", id: resolved, scope });
      return;
    }
    const before: ConversationScope = {
      library_ids: existing.libraryIds,
      document_ids: existing.documentIds,
    };
    dispatch({ type: "scope", id: resolved, scope });
    updateConversationScope(resolved, scope).catch((error) => {
      dispatch({ type: "scope", id: resolved, scope: before });
      toast.error("Couldn't change what this chat searches", {
        description: message(error, "Please try again."),
      });
    });
  }, []);

  const share = useCallback(async (id: string) => {
    const resolved = resolveConversationId(latest.current, id);
    const { share_id } = await shareConversation(resolved);
    dispatch({ type: "share", id: resolved, shareId: share_id });
    return share_id;
  }, []);

  const unshare = useCallback(async (id: string) => {
    const resolved = resolveConversationId(latest.current, id);
    await revokeShare(resolved);
    dispatch({ type: "share", id: resolved, shareId: null });
  }, []);

  const actionsValue = useMemo<ChatActionsValue>(
    () => ({
      send,
      stop,
      regenerate,
      rename,
      remove,
      clearAll,
      loadMore,
      reloadList,
      ensureLoaded,
      newChat,
      setLastViewed: setLastViewedId,
      getDraft,
      setDraft,
      setScope,
      share,
      unshare,
    }),
    [
      send,
      stop,
      regenerate,
      rename,
      remove,
      clearAll,
      loadMore,
      reloadList,
      ensureLoaded,
      newChat,
      getDraft,
      setDraft,
      setScope,
      share,
      unshare,
    ],
  );

  return (
    <ChatActionsContext.Provider value={actionsValue}>
      <ChatStateContext.Provider value={stateValue}>{children}</ChatStateContext.Provider>
    </ChatActionsContext.Provider>
  );
}
