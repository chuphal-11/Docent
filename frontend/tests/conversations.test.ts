import { describe, expect, it } from "vitest";

import {
  chatReducer,
  fromDetail,
  fromSummary,
  hasStreaming,
  initialChatState,
  messagesFromServer,
  resolveConversationId,
  sortByRecent,
  titleFromQuestion,
  type ChatState,
} from "@/lib/conversations";
import type {
  AssistantMessage,
  ConversationDetail,
  ConversationSummary,
  ServerMessage,
  UserMessage,
} from "@/lib/types";

function summary(id: string, updated: string, extra: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id,
    title: `Title ${id}`,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: updated,
    message_count: 2,
    share_id: null,
    library_ids: ["lib-1"],
    document_ids: [],
    ...extra,
  };
}

function serverMsg(
  id: string,
  role: "user" | "assistant",
  extra: Partial<ServerMessage> = {},
): ServerMessage {
  return {
    id,
    role,
    content: `${role} ${id}`,
    citations: [],
    metrics: null,
    status: "complete",
    error: null,
    created_at: "2026-01-02T00:00:00Z",
    ...extra,
  };
}

function detail(
  id: string,
  messages: ServerMessage[],
  extra: Partial<ConversationDetail> = {},
): ConversationDetail {
  return {
    id,
    title: `Detail ${id}`,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-03T00:00:00Z",
    messages,
    share_id: null,
    library_ids: [],
    document_ids: [],
    ...extra,
  };
}

const user = (id: string, content = "What is the leave policy?", createdAt = 1000): UserMessage => ({
  id,
  role: "user",
  content,
  createdAt,
});

const answer = (id: string, extra: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id,
  role: "assistant",
  question: "What is the leave policy?",
  content: "",
  status: "streaming",
  createdAt: 1000,
  ...extra,
});

function started(draftId = "draft-1"): ChatState {
  return chatReducer(initialChatState, {
    type: "start",
    conversationId: draftId,
    user: user("u1"),
    assistant: answer("a1"),
    scope: { library_ids: ["lib-1"], document_ids: ["doc-9"] },
  });
}

describe("titleFromQuestion", () => {
  it("collapses whitespace and truncates on a word boundary", () => {
    expect(titleFromQuestion("  hello\n  world ")).toBe("hello world");
    expect(titleFromQuestion("")).toBe("New conversation");
    const long = "word ".repeat(30);
    const t = titleFromQuestion(long, 20);
    expect(t.endsWith("…")).toBe(true);
    expect(t.length).toBeLessThanOrEqual(21);
  });
});

describe("helpers", () => {
  it("fromSummary maps fields and is not loaded", () => {
    const c = fromSummary(summary("c1", "2026-01-05T00:00:00Z", { share_id: "sh_1" }));
    expect(c).toMatchObject({
      id: "c1",
      loaded: false,
      messages: [],
      messageCount: 2,
      updatedAtIso: "2026-01-05T00:00:00Z",
      updatedAt: Date.parse("2026-01-05T00:00:00Z"),
      libraryIds: ["lib-1"],
      documentIds: [],
      shareId: "sh_1",
    });
  });

  it("messagesFromServer maps statuses and remembers the question", () => {
    const msgs = messagesFromServer([
      serverMsg("u1", "user", { content: "Q1" }),
      serverMsg("a1", "assistant"),
      serverMsg("u2", "user", { content: "Q2" }),
      serverMsg("a2", "assistant", { status: "stopped" }),
      serverMsg("u3", "user", { content: "Q3" }),
      serverMsg("a3", "assistant", { status: "error", error: null }),
    ]);
    expect(msgs.map((m) => (m.role === "assistant" ? m.status : "user"))).toEqual([
      "user",
      "done",
      "user",
      "stopped",
      "user",
      "error",
    ]);
    const a3 = msgs[5] as AssistantMessage;
    expect(a3.question).toBe("Q3");
    expect(a3.error?.message).toMatch(/Something went wrong/);
    expect((msgs[1] as AssistantMessage).error).toBeUndefined();
    expect((msgs[1] as AssistantMessage).sources).toBeUndefined();
    expect(msgs[0].serverId).toBe("u1");
  });

  it("fromDetail is loaded with a message count", () => {
    const c = fromDetail(detail("c1", [serverMsg("u1", "user"), serverMsg("a1", "assistant")]));
    expect(c.loaded).toBe(true);
    expect(c.messageCount).toBe(2);
  });

  it("sortByRecent orders newest first without mutating", () => {
    const list = [{ updatedAt: 1 }, { updatedAt: 3 }, { updatedAt: 2 }];
    expect(sortByRecent(list).map((x) => x.updatedAt)).toEqual([3, 2, 1]);
    expect(list[0].updatedAt).toBe(1);
  });
});

describe("chatReducer", () => {
  it("listLoaded merges pages and never drops conversations", () => {
    let s = chatReducer(initialChatState, {
      type: "listLoaded",
      items: [summary("a", "2026-01-02T00:00:00Z"), summary("b", "2026-01-03T00:00:00Z")],
    });
    s = chatReducer(s, { type: "listLoaded", items: [summary("c", "2026-01-01T00:00:00Z")] });
    expect(s.conversations.map((c) => c.id)).toEqual(["b", "a", "c"]);
  });

  it("listLoaded keeps loaded messages and updates the title", () => {
    let s = chatReducer(initialChatState, {
      type: "detailLoaded",
      detail: detail("a", [serverMsg("u1", "user"), serverMsg("a1", "assistant")]),
    });
    s = chatReducer(s, {
      type: "listLoaded",
      items: [summary("a", "2026-02-01T00:00:00Z", { title: "Renamed", message_count: 1, share_id: "sh" })],
    });
    const a = s.conversations[0];
    expect(a.title).toBe("Renamed");
    expect(a.messages).toHaveLength(2);
    expect(a.messageCount).toBe(2);
    expect(a.shareId).toBe("sh");
  });

  it("listLoaded does not touch a streaming conversation", () => {
    let s = started();
    s = chatReducer(s, {
      type: "meta",
      conversationId: "draft-1",
      userMessageId: "u1",
      assistantMessageId: "a1",
      meta: {
        conversation_id: "srv-1",
        user_message_id: "su1",
        assistant_message_id: "sa1",
        created_conversation: true,
      },
    });
    const before = s.conversations[0];
    s = chatReducer(s, {
      type: "listLoaded",
      items: [summary("srv-1", "2026-01-01T00:00:00Z", { title: "Server" })],
    });
    expect(s.conversations[0]).toBe(before);
  });

  it("detailLoaded is skipped while an answer streams", () => {
    const s = started("c1");
    const next = chatReducer(s, { type: "detailLoaded", detail: detail("c1", []) });
    expect(next).toBe(s);
  });

  it("detailLoaded replaces a summary with loaded messages", () => {
    let s = chatReducer(initialChatState, {
      type: "listLoaded",
      items: [summary("c1", "2026-01-01T00:00:00Z")],
    });
    s = chatReducer(s, {
      type: "detailLoaded",
      detail: detail("c1", [serverMsg("u1", "user"), serverMsg("a1", "assistant")]),
    });
    expect(s.conversations).toHaveLength(1);
    expect(s.conversations[0].loaded).toBe(true);
    expect(s.conversations[0].messages).toHaveLength(2);
  });

  it("start creates a draft with the scope and a title from the question", () => {
    const s = started();
    const c = s.conversations[0];
    expect(c).toMatchObject({
      id: "draft-1",
      draft: true,
      loaded: true,
      title: "What is the leave policy?",
      messageCount: 2,
      libraryIds: ["lib-1"],
      documentIds: ["doc-9"],
      shareId: null,
    });
    expect(hasStreaming(c)).toBe(true);
  });

  it("start without a scope uses empty arrays", () => {
    const s = chatReducer(initialChatState, {
      type: "start",
      conversationId: "d",
      user: user("u"),
      assistant: answer("a"),
    });
    expect(s.conversations[0].libraryIds).toEqual([]);
    expect(s.conversations[0].documentIds).toEqual([]);
  });

  it("start on an existing conversation appends and updates the scope", () => {
    let s = chatReducer(initialChatState, {
      type: "detailLoaded",
      detail: detail("c1", [serverMsg("u0", "user"), serverMsg("a0", "assistant")]),
    });
    s = chatReducer(s, {
      type: "start",
      conversationId: "c1",
      user: user("u1", "Next", 5000),
      assistant: answer("a1"),
      scope: { library_ids: ["lib-2"], document_ids: [] },
    });
    const c = s.conversations[0];
    expect(c.messages).toHaveLength(4);
    expect(c.messageCount).toBe(4);
    expect(c.updatedAt).toBe(5000);
    expect(c.libraryIds).toEqual(["lib-2"]);
    expect(c.title).toBe("Detail c1");
  });

  it("meta re-keys the draft, records an alias and keeps local message ids", () => {
    let s = started();
    s = chatReducer(s, {
      type: "meta",
      conversationId: "draft-1",
      userMessageId: "u1",
      assistantMessageId: "a1",
      meta: {
        conversation_id: "srv-1",
        user_message_id: "su1",
        assistant_message_id: "sa1",
        created_conversation: true,
      },
    });
    expect(s.conversations.map((c) => c.id)).toEqual(["srv-1"]);
    const c = s.conversations[0];
    expect(c.draft).toBe(false);
    expect(c.messages.map((m) => [m.id, m.serverId])).toEqual([
      ["u1", "su1"],
      ["a1", "sa1"],
    ]);
    expect(s.aliases).toEqual({ "draft-1": "srv-1" });
    expect(resolveConversationId(s, "draft-1")).toBe("srv-1");
    expect(resolveConversationId(s, "other")).toBe("other");
  });

  it("meta for an existing server conversation adds no alias", () => {
    let s = started("srv-1");
    s = chatReducer(s, {
      type: "meta",
      conversationId: "srv-1",
      userMessageId: null,
      assistantMessageId: "a1",
      meta: {
        conversation_id: "srv-1",
        user_message_id: "",
        assistant_message_id: "sa1",
        created_conversation: false,
      },
    });
    expect(s.aliases).toEqual({});
    expect(s.conversations[0].messages[0].serverId).toBeUndefined();
    expect(s.conversations[0].messages[1].serverId).toBe("sa1");
  });

  it("meta for an unknown conversation is a no-op", () => {
    const s = started();
    const next = chatReducer(s, {
      type: "meta",
      conversationId: "nope",
      userMessageId: null,
      assistantMessageId: "a",
      meta: {
        conversation_id: "x",
        user_message_id: "",
        assistant_message_id: "",
        created_conversation: true,
      },
    });
    expect(next).toBe(s);
  });

  it("append and patch update only the assistant message", () => {
    let s = started();
    s = chatReducer(s, { type: "append", conversationId: "draft-1", messageId: "a1", text: "Hel" });
    s = chatReducer(s, { type: "append", conversationId: "draft-1", messageId: "a1", text: "lo" });
    s = chatReducer(s, {
      type: "patch",
      conversationId: "draft-1",
      messageId: "a1",
      patch: { status: "done" },
    });
    const a = s.conversations[0].messages[1] as AssistantMessage;
    expect(a.content).toBe("Hello");
    expect(a.status).toBe("done");
    expect(hasStreaming(s.conversations[0])).toBe(false);
    // The user message id is not an assistant: unchanged state.
    const same = chatReducer(s, { type: "append", conversationId: "draft-1", messageId: "u1", text: "x" });
    expect(same.conversations).toBe(s.conversations);
  });

  it("reset replaces an answer for regenerate", () => {
    let s = started();
    s = chatReducer(s, {
      type: "patch",
      conversationId: "draft-1",
      messageId: "a1",
      patch: { content: "old", status: "done" },
    });
    s = chatReducer(s, {
      type: "reset",
      conversationId: "draft-1",
      answer: answer("a1", { createdAt: 9000 }),
    });
    const a = s.conversations[0].messages[1] as AssistantMessage;
    expect(a.content).toBe("");
    expect(a.status).toBe("streaming");
    expect(s.conversations[0].updatedAt).toBe(9000);
  });

  it("rename, scope and share", () => {
    let s = started();
    s = chatReducer(s, { type: "rename", id: "draft-1", title: "New title" });
    s = chatReducer(s, {
      type: "scope",
      id: "draft-1",
      scope: { library_ids: ["l2", "l3"], document_ids: [] },
    });
    s = chatReducer(s, { type: "share", id: "draft-1", shareId: "sh_1" });
    expect(s.conversations[0]).toMatchObject({
      title: "New title",
      libraryIds: ["l2", "l3"],
      documentIds: [],
      shareId: "sh_1",
    });
    s = chatReducer(s, { type: "share", id: "draft-1", shareId: null });
    expect(s.conversations[0].shareId).toBeNull();
  });

  it("remove and clear", () => {
    let s = chatReducer(initialChatState, {
      type: "listLoaded",
      items: [summary("a", "2026-01-02T00:00:00Z"), summary("b", "2026-01-03T00:00:00Z")],
    });
    s = chatReducer(s, { type: "remove", id: "a" });
    expect(s.conversations.map((c) => c.id)).toEqual(["b"]);
    s = { ...s, aliases: { d: "b" } };
    s = chatReducer(s, { type: "clear" });
    expect(s).toEqual({ conversations: [], aliases: {} });
  });
});
