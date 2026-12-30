import type {
  AssistantMessage,
  ChatMessage,
  ChatMeta,
  Conversation,
  ConversationDetail,
  ConversationScope,
  ConversationSummary,
  ServerMessage,
  UserMessage,
} from "./types";

/**
 * Conversation state, kept on the server (`/conversations`, `/chat`).
 *
 * The provider renders from a client-side cache driven by the pure reducer below, so
 * the stream, the URL handoff and the sidebar can be unit-tested without React. A new
 * chat starts under a client "draft" id; the first `meta` event of `/chat` carries
 * the server's conversation id, and the reducer re-keys the conversation (recording
 * an alias so the open thread doesn't remount).
 */

export const CONVERSATIONS_PAGE_SIZE = 50;

// ------------------------------------------------------------ pure helpers

export function createId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** First question, collapsed to one line and truncated on a word boundary. */
export function titleFromQuestion(question: string, max = 60): string {
  const oneLine = question.replace(/\s+/g, " ").trim();
  if (!oneLine) return "New conversation";
  if (oneLine.length <= max) return oneLine;
  const cut = oneLine.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, "")}…`;
}

export function sortByRecent<T extends Pick<Conversation, "updatedAt">>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
}

function epoch(iso: string | null | undefined): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

export function fromSummary(s: ConversationSummary): Conversation {
  return {
    id: s.id,
    title: s.title,
    createdAt: epoch(s.created_at),
    updatedAt: epoch(s.updated_at),
    updatedAtIso: s.updated_at,
    messages: [],
    messageCount: s.message_count,
    loaded: false,
    libraryIds: s.library_ids,
    documentIds: s.document_ids,
    shareId: s.share_id,
  };
}

/** Server messages -> client messages. Each answer remembers the question before it. */
export function messagesFromServer(list: readonly ServerMessage[]): ChatMessage[] {
  let question = "";
  return list.map((m): ChatMessage => {
    const createdAt = epoch(m.created_at);
    if (m.role === "user") {
      question = m.content;
      const user: UserMessage = { id: m.id, serverId: m.id, role: "user", content: m.content, createdAt };
      return user;
    }
    const answer: AssistantMessage = {
      id: m.id,
      serverId: m.id,
      role: "assistant",
      question,
      content: m.content,
      status: m.status === "complete" ? "done" : m.status,
      createdAt,
      sources: m.citations.length > 0 ? m.citations : undefined,
      metrics: m.metrics ?? undefined,
      error:
        m.status === "error"
          ? { message: m.error || "Something went wrong while answering.", at: createdAt }
          : undefined,
    };
    return answer;
  });
}

export function fromDetail(d: ConversationDetail): Conversation {
  const messages = messagesFromServer(d.messages);
  return {
    id: d.id,
    title: d.title,
    createdAt: epoch(d.created_at),
    updatedAt: epoch(d.updated_at),
    updatedAtIso: d.updated_at,
    messages,
    messageCount: messages.length,
    loaded: true,
    libraryIds: d.library_ids,
    documentIds: d.document_ids,
    shareId: d.share_id,
  };
}

export function hasStreaming(c: Conversation): boolean {
  return c.messages.some((m) => m.role === "assistant" && m.status === "streaming");
}

/** The server id to send for a message (loaded messages use their own id). */
export function serverMessageId(m: ChatMessage | undefined): string | undefined {
  return m?.serverId;
}

// ----------------------------------------------------------------- reducer

export interface ChatState {
  conversations: Conversation[];
  /** Draft id -> server id, filled by `meta`. Keeps the open thread's React key stable. */
  aliases: Record<string, string>;
}

export const initialChatState: ChatState = { conversations: [], aliases: {} };

export type ChatAction =
  | { type: "listLoaded"; items: ConversationSummary[] }
  | { type: "detailLoaded"; detail: ConversationDetail }
  | {
      type: "start";
      conversationId: string;
      user: UserMessage;
      assistant: AssistantMessage;
      scope?: ConversationScope;
    }
  | {
      type: "meta";
      /** The id the conversation had when the request was sent (draft or server). */
      conversationId: string;
      userMessageId: string | null;
      assistantMessageId: string;
      meta: ChatMeta;
    }
  | { type: "append"; conversationId: string; messageId: string; text: string }
  | { type: "patch"; conversationId: string; messageId: string; patch: Partial<AssistantMessage> }
  | { type: "reset"; conversationId: string; answer: AssistantMessage }
  | { type: "rename"; id: string; title: string }
  | { type: "scope"; id: string; scope: ConversationScope }
  | { type: "share"; id: string; shareId: string | null }
  | { type: "remove"; id: string }
  | { type: "clear" };

function updateAssistant(
  list: Conversation[],
  conversationId: string,
  messageId: string,
  update: (m: AssistantMessage) => AssistantMessage,
): Conversation[] {
  let changed = false;
  const next = list.map((c) => {
    if (c.id !== conversationId) return c;
    const messages = c.messages.map((m) => {
      if (m.id !== messageId || m.role !== "assistant") return m;
      changed = true;
      return update(m);
    });
    return changed ? { ...c, messages } : c;
  });
  return changed ? next : list;
}

/** Follow an alias (draft -> server id) if there is one. */
export function resolveConversationId(state: Pick<ChatState, "aliases">, id: string): string {
  return state.aliases[id] ?? id;
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "listLoaded": {
      // Merge, never drop: a page only describes part of the list, and conversations
      // loaded or started in this session keep their messages.
      const byId = new Map(state.conversations.map((c) => [c.id, c]));
      for (const s of action.items) {
        const existing = byId.get(s.id);
        if (!existing) {
          byId.set(s.id, fromSummary(s));
        } else if (!hasStreaming(existing)) {
          byId.set(s.id, {
            ...existing,
            title: s.title,
            updatedAt: epoch(s.updated_at),
            updatedAtIso: s.updated_at,
            messageCount: existing.loaded
              ? Math.max(existing.messages.length, s.message_count)
              : s.message_count,
            shareId: s.share_id,
            libraryIds: existing.draft ? existing.libraryIds : s.library_ids,
            documentIds: existing.draft ? existing.documentIds : s.document_ids,
          });
        }
      }
      return { ...state, conversations: sortByRecent(Array.from(byId.values())) };
    }
    case "detailLoaded": {
      const next = fromDetail(action.detail);
      const existing = state.conversations.find((c) => c.id === next.id);
      // Never clobber an answer that is streaming in this tab.
      if (existing && hasStreaming(existing)) return state;
      const rest = state.conversations.filter((c) => c.id !== next.id);
      return { ...state, conversations: sortByRecent([next, ...rest]) };
    }
    case "start": {
      const { conversationId, user, assistant } = action;
      const now = user.createdAt;
      const existing = state.conversations.find((c) => c.id === conversationId);
      const conversation: Conversation = existing
        ? {
            ...existing,
            updatedAt: now,
            messages: [...existing.messages, user, assistant],
            messageCount: existing.messages.length + 2,
            ...(action.scope
              ? { libraryIds: action.scope.library_ids, documentIds: action.scope.document_ids }
              : {}),
          }
        : {
            id: conversationId,
            title: titleFromQuestion(user.content),
            createdAt: now,
            updatedAt: now,
            messages: [user, assistant],
            messageCount: 2,
            loaded: true,
            draft: true,
            libraryIds: action.scope?.library_ids ?? [],
            documentIds: action.scope?.document_ids ?? [],
            shareId: null,
          };
      const rest = state.conversations.filter((c) => c.id !== conversationId);
      return { ...state, conversations: [conversation, ...rest] };
    }
    case "meta": {
      const { conversationId, userMessageId, assistantMessageId, meta } = action;
      const serverId = meta.conversation_id;
      const current = state.conversations.find((c) => c.id === conversationId);
      if (!current) return state;
      const messages = current.messages.map((m): ChatMessage => {
        if (userMessageId && m.id === userMessageId && meta.user_message_id)
          return { ...m, serverId: meta.user_message_id };
        if (m.id === assistantMessageId && meta.assistant_message_id)
          return { ...m, serverId: meta.assistant_message_id };
        return m;
      });
      const rekeyed: Conversation = { ...current, id: serverId, messages, draft: false };
      const rest = state.conversations.filter((c) => c.id !== conversationId && c.id !== serverId);
      const aliases =
        serverId !== conversationId ? { ...state.aliases, [conversationId]: serverId } : state.aliases;
      return { conversations: sortByRecent([rekeyed, ...rest]), aliases };
    }
    case "append":
      return {
        ...state,
        conversations: updateAssistant(state.conversations, action.conversationId, action.messageId, (m) => ({
          ...m,
          content: m.content + action.text,
        })),
      };
    case "patch":
      return {
        ...state,
        conversations: updateAssistant(state.conversations, action.conversationId, action.messageId, (m) => ({
          ...m,
          ...action.patch,
        })),
      };
    case "reset": {
      const list = updateAssistant(
        state.conversations,
        action.conversationId,
        action.answer.id,
        () => action.answer,
      );
      return {
        ...state,
        conversations: sortByRecent(
          list.map((c) =>
            c.id === action.conversationId ? { ...c, updatedAt: action.answer.createdAt } : c,
          ),
        ),
      };
    }
    case "rename":
      return {
        ...state,
        conversations: state.conversations.map((c) =>
          c.id === action.id ? { ...c, title: action.title } : c,
        ),
      };
    case "scope":
      return {
        ...state,
        conversations: state.conversations.map((c) =>
          c.id === action.id
            ? { ...c, libraryIds: action.scope.library_ids, documentIds: action.scope.document_ids }
            : c,
        ),
      };
    case "share":
      return {
        ...state,
        conversations: state.conversations.map((c) =>
          c.id === action.id ? { ...c, shareId: action.shareId } : c,
        ),
      };
    case "remove":
      return { ...state, conversations: state.conversations.filter((c) => c.id !== action.id) };
    case "clear":
      return { conversations: [], aliases: {} };
  }
}
