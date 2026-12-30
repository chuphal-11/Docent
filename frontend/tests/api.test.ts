import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  describeDetail,
  errorFromResponse,
  isAbortError,
  parseRetryAfter,
  streamChat,
  toChatEvent,
} from "@/lib/api";
import type { ChatEvent } from "@/lib/types";

const headers = (h: Record<string, string>) => ({ get: (name: string) => h[name.toLowerCase()] ?? null });

function ndjsonResponse(lines: string[], init: ResponseInit = {}) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const l of lines) controller.enqueue(encoder.encode(l));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "application/x-ndjson", "x-request-id": "req-123" },
    ...init,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("toChatEvent", () => {
  it("validates and normalises events", () => {
    expect(toChatEvent({ type: "token", content: "Hi" })).toEqual({ type: "token", content: "Hi" });
    expect(toChatEvent({ type: "token" })).toBeNull();
    expect(toChatEvent({ type: "mystery" })).toBeNull();
    expect(toChatEvent("nope")).toBeNull();
    expect(toChatEvent({ type: "done" })).toEqual({ type: "done" });
    expect(toChatEvent({ type: "error", retry_after: 7 })).toMatchObject({ type: "error", retry_after: 7 });
  });

  it("keeps optional citation metadata and tolerates missing fields", () => {
    const event = toChatEvent({
      type: "sources",
      sources: [
        {
          source: "a.pdf",
          document_id: "d",
          file_type: "pdf",
          snippet: "s",
          index: 1,
          page: 4,
          section: "A > B",
          score: 0.8,
        },
        { snippet: "only a snippet" },
        "junk",
      ],
    });
    expect(event).toMatchObject({
      type: "sources",
      sources: [
        { source: "a.pdf", index: 1, page: 4, section: "A > B", score: 0.8 },
        // `index` missing (older payload): falls back to the 1-based position.
        { source: null, document_id: null, snippet: "only a snippet", index: 2, page: null },
      ],
    });
  });
});

describe("errors", () => {
  it("parses Retry-After as seconds or an HTTP date", () => {
    expect(parseRetryAfter("12")).toBe(12);
    expect(parseRetryAfter("1.2")).toBe(2);
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseRetryAfter("Thu, 01 Jan 2026 00:00:30 GMT", now)).toBe(30);
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });

  it("describes FastAPI details", () => {
    expect(describeDetail("Too many files")).toBe("Too many files");
    expect(
      describeDetail([{ loc: ["body", "question"], msg: "String should have at most 2000 characters" }]),
    ).toBe("question: String should have at most 2000 characters");
    expect(describeDetail(undefined)).toBeUndefined();
  });

  it("maps statuses to error kinds", () => {
    const rl = errorFromResponse(429, '{"detail":"busy","retry_after":9}', headers({ "x-request-id": "r1" }));
    expect(rl).toMatchObject({ kind: "rate_limit", retryAfter: 9, requestId: "r1", status: 429 });
    const rlHeader = errorFromResponse(429, "", headers({ "retry-after": "20" }));
    expect(rlHeader.retryAfter).toBe(20);
    expect(errorFromResponse(422, '{"detail":[{"msg":"bad"}]}', headers({})).kind).toBe("validation");
    // No request id on a 5xx: the proxy answered, not the backend.
    expect(errorFromResponse(500, "Internal Server Error", headers({})).kind).toBe("network");
    expect(errorFromResponse(500, '{"detail":"x failed"}', headers({ "x-request-id": "r2" }))).toMatchObject({
      kind: "http",
      message: "x failed",
      requestId: "r2",
    });
  });

  it("matches the final /ingest and DELETE /documents error contract", () => {
    const tooMany = errorFromResponse(
      400,
      '{"detail":"Too many files: at most 10 per request."}',
      headers({ "x-request-id": "a" }),
    );
    expect(tooMany).toMatchObject({
      kind: "http",
      status: 400,
      message: "Too many files: at most 10 per request.",
    });
    const tooLarge = errorFromResponse(
      413,
      '{"detail":"Upload too large."}',
      headers({ "x-request-id": "b" }),
    );
    expect(tooLarge.message).toBe("Upload too large. Try fewer or smaller files.");
    const unknown = errorFromResponse(
      404,
      '{"detail":"Unknown document_id."}',
      headers({ "x-request-id": "c" }),
    );
    expect(unknown).toMatchObject({
      kind: "not_found",
      status: 404,
      message: "Unknown document_id.",
      requestId: "c",
    });
    const malformed = errorFromResponse(
      422,
      '{"detail":[{"type":"uuid_parsing","loc":["path","document_id"],"msg":"Input should be a valid UUID"}]}',
      headers({ "x-request-id": "d" }),
    );
    expect(malformed).toMatchObject({
      kind: "validation",
      message: "path.document_id: Input should be a valid UUID",
    });
  });

  it("reads the stream error event (request_id always, retry_after only when rate limited)", () => {
    expect(toChatEvent({ type: "error", message: "Model failed", request_id: "r9" })).toEqual({
      type: "error",
      message: "Model failed",
      request_id: "r9",
      retry_after: undefined,
    });
    expect(
      toChatEvent({ type: "error", message: "Slow down", request_id: "r10", retry_after: 12 }),
    ).toMatchObject({
      retry_after: 12,
    });
  });
});

describe("streamChat", () => {
  it("streams events in order and reports the request id", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        ndjsonResponse([
          '{"type":"token","content":"Fees are "}\n{"type":"tok',
          'en","content":"waived [1]."}\n',
          '{"type":"sources","sources":[{"source":"a.pdf","snippet":"s"}]}\n',
          '{"type":"metrics","metrics":{"total_ms":10,"retrieval_ms":2,"generation_ms":8,"ttft_ms":3,"n_context_docs":1,"answer_chars":20,"retrieval_mode":"hybrid","rerank":false,"model":"m"}}\n',
          '{"type":"done"}',
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);
    const events: ChatEvent[] = [];
    const onResponse = vi.fn();
    const result = await streamChat({ question: "q", k: 5, onEvent: (e) => events.push(e), onResponse });
    expect(result.requestId).toBe("req-123");
    expect(onResponse).toHaveBeenCalledWith("req-123");
    expect(events.map((e) => e.type)).toEqual(["token", "token", "sources", "metrics", "done"]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ question: "q", k: 5 });
  });

  it("throws a rate-limit error with the Retry-After delay", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response('{"detail":"busy","retry_after":30}', {
          status: 429,
          headers: { "retry-after": "15", "x-request-id": "rid" },
        }),
      ),
    );
    const error = await streamChat({ question: "q", k: null, onEvent: () => {} }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: "rate_limit", retryAfter: 15, requestId: "rid" });
  });

  it("rejects with an AbortError when the caller aborts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }),
    );
    const controller = new AbortController();
    const pending = streamChat({ question: "q", k: null, onEvent: () => {}, signal: controller.signal });
    controller.abort();
    const error = await pending.catch((e) => e);
    expect(isAbortError(error)).toBe(true);
  });

  it("turns a network failure into a friendly ApiError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const error = await streamChat({ question: "q", k: null, onEvent: () => {} }).catch((e) => e);
    expect(error).toMatchObject({ kind: "network" });
  });
});
