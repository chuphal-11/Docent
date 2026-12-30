import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  POLL_BASE_MS,
  POLL_MAX_ERRORS,
  POLL_MAX_MS,
  createPoller,
  hasPendingVersions,
  isVersionPending,
  pollDelay,
  versionsKey,
  type VisibilitySource,
} from "@/lib/polling";

function fakeVisibility(initial = true) {
  let visible = initial;
  const listeners = new Set<() => void>();
  const source: VisibilitySource = {
    isVisible: () => visible,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return {
    source,
    set(v: boolean) {
      visible = v;
      listeners.forEach((fn) => fn());
    },
    get listeners() {
      return listeners.size;
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("helpers", () => {
  it("pending statuses", () => {
    expect(isVersionPending("queued")).toBe(true);
    expect(isVersionPending("processing")).toBe(true);
    expect(isVersionPending("ready")).toBe(false);
    expect(isVersionPending("failed")).toBe(false);
    expect(isVersionPending(null)).toBe(false);
    expect(hasPendingVersions({ versions: [{ status: "ready" }, { status: "queued" }] })).toBe(true);
    expect(
      hasPendingVersions({ versions: [{ status: "ready" }], latest_version: { status: "processing" } }),
    ).toBe(true);
    expect(hasPendingVersions({ versions: [], latest_version: null })).toBe(false);
  });

  it("pollDelay backs off by 1.5x up to the cap", () => {
    expect(pollDelay(0)).toBe(POLL_BASE_MS);
    expect(pollDelay(1)).toBe(3000);
    expect(pollDelay(2)).toBe(4500);
    expect(pollDelay(3)).toBe(6750);
    expect(pollDelay(20)).toBe(POLL_MAX_MS);
    expect(pollDelay(-3)).toBe(POLL_BASE_MS);
  });

  it("versionsKey fingerprints statuses", () => {
    expect(
      versionsKey([
        { version_id: "a", status: "ready" },
        { version_id: "b", status: "queued" },
      ]),
    ).toBe("a:ready|b:queued");
  });
});

describe("createPoller", () => {
  it("polls at the base delay, backs off while nothing changes, and resets on a new key", async () => {
    const vis = fakeVisibility();
    let status = "queued";
    const fetch = vi.fn(async () => status);
    const poller = createPoller({
      fetch,
      isDone: (s) => s === "ready",
      onUpdate: () => {},
      key: (s) => s,
      visibility: vis.source,
    });
    poller.start();
    expect(poller.running).toBe(true);
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS - 1);
    expect(fetch).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(1); // first key seen: attempt stays 0
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetch).toHaveBeenCalledTimes(2); // same key: next delay 3000
    await vi.advanceTimersByTimeAsync(2999);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(3); // next 4500
    status = "processing";
    await vi.advanceTimersByTimeAsync(4500);
    expect(fetch).toHaveBeenCalledTimes(4); // key changed: back to 2000
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetch).toHaveBeenCalledTimes(5);
    poller.stop();
    expect(poller.running).toBe(false);
  });

  it("caps the delay", async () => {
    const fetch = vi.fn(async () => "same");
    const poller = createPoller({
      fetch,
      isDone: () => false,
      onUpdate: () => {},
      key: (s) => s,
      visibility: fakeVisibility().source,
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(120_000);
    const n = fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MAX_MS);
    expect(fetch.mock.calls.length).toBe(n + 1);
    poller.stop();
  });

  it("stops when isDone and reports updates", async () => {
    const onUpdate = vi.fn();
    const fetch = vi.fn().mockResolvedValueOnce("queued").mockResolvedValue("ready");
    const poller = createPoller({
      fetch,
      isDone: (s) => s === "ready",
      onUpdate,
      visibility: fakeVisibility().source,
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(onUpdate).toHaveBeenLastCalledWith("ready");
    expect(poller.running).toBe(false);
  });

  it("pauses while hidden and checks right away when visible again", async () => {
    const vis = fakeVisibility(false);
    const fetch = vi.fn(async () => "queued");
    const poller = createPoller({ fetch, isDone: () => false, onUpdate: () => {}, visibility: vis.source });
    poller.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).not.toHaveBeenCalled();
    vis.set(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    poller.stop();
    expect(vis.listeners).toBe(0);
  });

  it("gives up after consecutive errors", async () => {
    const onError = vi.fn();
    const fetch = vi.fn(async () => {
      throw new Error("down");
    });
    const poller = createPoller({
      fetch,
      isDone: () => false,
      onUpdate: () => {},
      onError,
      visibility: fakeVisibility().source,
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fetch).toHaveBeenCalledTimes(POLL_MAX_ERRORS);
    expect(onError).toHaveBeenCalledTimes(POLL_MAX_ERRORS);
    expect(poller.running).toBe(false);
  });

  it("a success resets the error count", async () => {
    let calls = 0;
    const fetch = vi.fn(async () => {
      calls++;
      if (calls === 5) return "ok";
      if (calls > 9) return "ok";
      throw new Error("flaky");
    });
    const poller = createPoller({
      fetch,
      isDone: () => false,
      onUpdate: () => {},
      visibility: fakeVisibility().source,
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(poller.running).toBe(true);
    poller.stop();
  });

  it("start is idempotent and stop prevents further fetches", async () => {
    const fetch = vi.fn(async () => "x");
    const poller = createPoller({
      fetch,
      isDone: () => false,
      onUpdate: () => {},
      visibility: fakeVisibility().source,
    });
    poller.start();
    poller.start();
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS);
    expect(fetch).toHaveBeenCalledTimes(1);
    poller.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
