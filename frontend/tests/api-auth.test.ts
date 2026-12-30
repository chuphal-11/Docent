import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  getMe,
  setAuthBridge,
  streamChat,
  toChatEvent,
  uploadDocuments,
  withAuthRetry,
} from "@/lib/api";
import type { ChatEvent } from "@/lib/types";

const ME = { user_id: "u1", email: "a@example.com", role: "admin", auth_mode: "supabase" };

function json(status: number, body: unknown = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "x-request-id": "req-1" },
  });
}

function authHeader(init: RequestInit | undefined): string | undefined {
  return (init?.headers as Record<string, string> | undefined)?.Authorization;
}

function bridge(opts: { token?: string | null; refreshed?: string | null } = {}) {
  return {
    getAccessToken: vi.fn(async () => (opts.token === undefined ? "tok-1" : opts.token)),
    refreshSession: vi.fn(async () => (opts.refreshed === undefined ? "tok-2" : opts.refreshed)),
    onUnauthorized: vi.fn(),
  };
}

afterEach(() => {
  setAuthBridge(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("auth header", () => {
  it("sends no Authorization without a bridge (dev mode)", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json(200, ME));
    vi.stubGlobal("fetch", fetchMock);
    await getMe();
    expect(authHeader(fetchMock.mock.calls[0][1])).toBeUndefined();
  });

  it("sends the bearer token from the bridge", async () => {
    const b = bridge();
    setAuthBridge(b);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json(200, ME));
    vi.stubGlobal("fetch", fetchMock);
    const me = await getMe();
    expect(me.email).toBe("a@example.com");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/me");
    expect(authHeader(fetchMock.mock.calls[0][1])).toBe("Bearer tok-1");
    expect(b.refreshSession).not.toHaveBeenCalled();
  });

  it("omits the header when the bridge has no token", async () => {
    setAuthBridge(bridge({ token: null }));
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json(200, ME));
    vi.stubGlobal("fetch", fetchMock);
    await getMe();
    expect(authHeader(fetchMock.mock.calls[0][1])).toBeUndefined();
  });
});

describe("401 refresh", () => {
  it("refreshes once and retries with the new token", async () => {
    const b = bridge();
    setAuthBridge(b);
    const fetchMock = vi
      .fn(async (_url: string, _init?: RequestInit) => json(200, ME))
      .mockResolvedValueOnce(json(401, { detail: "expired" }));
    vi.stubGlobal("fetch", fetchMock);
    const me = await getMe();
    expect(me.user_id).toBe("u1");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authHeader(fetchMock.mock.calls[0][1])).toBe("Bearer tok-1");
    expect(authHeader(fetchMock.mock.calls[1][1])).toBe("Bearer tok-2");
    expect(b.refreshSession).toHaveBeenCalledTimes(1);
    expect(b.onUnauthorized).not.toHaveBeenCalled();
  });

  it("shares one refresh between concurrent 401s", async () => {
    const b = bridge();
    let release!: (t: string) => void;
    b.refreshSession.mockImplementation(() => new Promise<string>((r) => (release = r)));
    setAuthBridge(b);
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      authHeader(init) === "Bearer tok-1" ? json(401) : json(200, ME),
    );
    vi.stubGlobal("fetch", fetchMock);
    const all = Promise.all([getMe(), getMe(), getMe()]);
    await vi.waitFor(() => expect(b.refreshSession).toHaveBeenCalled());
    // Let the other requests reach the refresh too.
    await new Promise((r) => setTimeout(r, 0));
    release("tok-2");
    const results = await all;
    expect(results).toHaveLength(3);
    expect(b.refreshSession).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("calls onUnauthorized once when still 401 after the refresh", async () => {
    const b = bridge();
    setAuthBridge(b);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(401)),
    );
    await expect(getMe()).rejects.toMatchObject({ kind: "auth", status: 401 });
    await new Promise((r) => setTimeout(r, 0));
    await expect(getMe()).rejects.toBeInstanceOf(ApiError);
    expect(b.onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("calls onUnauthorized without retrying when the refresh fails", async () => {
    const b = bridge({ refreshed: null });
    setAuthBridge(b);
    const send = vi.fn(async () => ({ status: 401 }));
    const res = await withAuthRetry(send);
    expect(res.status).toBe(401);
    expect(send).toHaveBeenCalledTimes(1);
    expect(b.onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("treats a throwing refresh as a failed refresh", async () => {
    const b = bridge();
    b.refreshSession.mockRejectedValue(new Error("boom"));
    setAuthBridge(b);
    const send = vi.fn(async () => ({ status: 401 }));
    await withAuthRetry(send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(b.onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("does nothing special on a 401 without a bridge", async () => {
    const send = vi.fn(async () => ({ status: 401 }));
    const res = await withAuthRetry(send);
    expect(res.status).toBe(401);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

function ndjson(lines: unknown[]) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const l of lines) controller.enqueue(encoder.encode(`${JSON.stringify(l)}\n`));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } });
}

describe("streamChat", () => {
  it("sends the token and only the fields that are present", async () => {
    setAuthBridge(bridge());
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ndjson([{ type: "done" }]));
    vi.stubGlobal("fetch", fetchMock);
    await streamChat({ question: "Q", k: null, onEvent: () => {} });
    const init = fetchMock.mock.calls[0][1]!;
    expect(authHeader(init)).toBe("Bearer tok-1");
    expect(JSON.parse(init.body as string)).toEqual({ question: "Q", k: null });

    await streamChat({
      question: "Q",
      k: 6,
      conversationId: "c1",
      regenerateMessageId: "m1",
      libraryIds: ["l1"],
      documentIds: ["d1", "d2"],
      onEvent: () => {},
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1]!.body as string)).toEqual({
      question: "Q",
      k: 6,
      conversation_id: "c1",
      regenerate_message_id: "m1",
      library_ids: ["l1"],
      document_ids: ["d1", "d2"],
    });

    await streamChat({ question: "Q", k: 3, libraryIds: [], documentIds: [], onEvent: () => {} });
    expect(JSON.parse(fetchMock.mock.calls[2][1]!.body as string)).toEqual({ question: "Q", k: 3 });
  });

  it("retries the stream request after a 401 refresh", async () => {
    const b = bridge();
    setAuthBridge(b);
    const fetchMock = vi
      .fn(async (_url: string, _init?: RequestInit) => ndjson([{ type: "done" }]))
      .mockResolvedValueOnce(json(401));
    vi.stubGlobal("fetch", fetchMock);
    const events: ChatEvent[] = [];
    await streamChat({ question: "Q", k: null, onEvent: (e) => events.push(e) });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authHeader(fetchMock.mock.calls[1][1])).toBe("Bearer tok-2");
    expect(events).toEqual([{ type: "done" }]);
  });

  it("delivers the meta event first", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ndjson([
          {
            type: "meta",
            conversation_id: "c9",
            user_message_id: "u9",
            assistant_message_id: "a9",
            created_conversation: true,
          },
          { type: "token", content: "Hi" },
          { type: "done" },
        ]),
      ),
    );
    const events: ChatEvent[] = [];
    await streamChat({ question: "Q", k: null, onEvent: (e) => events.push(e) });
    expect(events[0]).toEqual({
      type: "meta",
      conversation_id: "c9",
      user_message_id: "u9",
      assistant_message_id: "a9",
      created_conversation: true,
    });
    expect(events.map((e) => e.type)).toEqual(["meta", "token", "done"]);
  });
});

describe("toChatEvent meta", () => {
  it("requires a conversation id and defaults the rest", () => {
    expect(toChatEvent({ type: "meta" })).toBeNull();
    expect(toChatEvent({ type: "meta", conversation_id: "c1" })).toEqual({
      type: "meta",
      conversation_id: "c1",
      user_message_id: "",
      assistant_message_id: "",
      created_conversation: false,
    });
  });
});

// ------------------------------------------------------------- XHR upload

class FakeXHR {
  static instances: FakeXHR[] = [];
  static statuses: number[] = [];
  method = "";
  url = "";
  headers: Record<string, string> = {};
  status = 0;
  responseText = "";
  timeout = 0;
  body: unknown;
  upload: { onprogress?: (e: unknown) => void; onload?: () => void } = {};
  onload?: () => void;
  onerror?: () => void;
  ontimeout?: () => void;
  onabort?: () => void;
  constructor() {
    FakeXHR.instances.push(this);
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  getResponseHeader() {
    return null;
  }
  abort() {
    this.onabort?.();
  }
  send(body: unknown) {
    this.body = body;
    const status = FakeXHR.statuses.shift() ?? 202;
    queueMicrotask(() => {
      this.upload.onprogress?.({ lengthComputable: true, loaded: 10, total: 10 });
      this.status = status;
      this.responseText =
        status === 202
          ? JSON.stringify({
              results: [
                { status: "queued", source: "a.txt", document_id: "d1", version_id: "v1", version_no: 1 },
              ],
            })
          : JSON.stringify({ detail: "expired" });
      this.onload?.();
    });
  }
}

describe("uploadDocuments (XHR)", () => {
  beforeEach(() => {
    FakeXHR.instances = [];
    FakeXHR.statuses = [];
    vi.stubGlobal("XMLHttpRequest", FakeXHR);
  });

  it("sends the bearer header and library_id, reporting progress", async () => {
    setAuthBridge(bridge());
    const onProgress = vi.fn();
    const file = new File(["hello"], "a.txt", { type: "text/plain" });
    const results = await uploadDocuments("lib-1", [file], { onProgress });
    expect(results).toEqual([
      {
        status: "queued",
        source: "a.txt",
        document_id: "d1",
        version_id: "v1",
        version_no: 1,
        error: undefined,
      },
    ]);
    const xhr = FakeXHR.instances[0];
    expect(xhr.method).toBe("POST");
    expect(xhr.url).toBe("/api/documents");
    expect(xhr.headers.Authorization).toBe("Bearer tok-1");
    expect((xhr.body as FormData).get("library_id")).toBe("lib-1");
    expect(onProgress).toHaveBeenCalledWith(10, 10);
  });

  it("refreshes and resends after a 401", async () => {
    const b = bridge();
    setAuthBridge(b);
    FakeXHR.statuses = [401, 202];
    await uploadDocuments("lib-1", [new File(["x"], "a.txt")]);
    expect(FakeXHR.instances).toHaveLength(2);
    expect(FakeXHR.instances[1].headers.Authorization).toBe("Bearer tok-2");
    expect(b.refreshSession).toHaveBeenCalledTimes(1);
  });
});
