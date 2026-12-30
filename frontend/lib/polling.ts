import type { DocVersion, VersionStatus } from "./types";

/**
 * Live status for uploaded versions: poll `GET /documents/{id}` while any version is
 * queued or processing, starting at ~2 s and backing off while nothing changes, and
 * pause while the page is hidden. Pure logic plus a small scheduler, so it is tested
 * with fake timers.
 */

export const POLL_BASE_MS = 2000;
export const POLL_MAX_MS = 15_000;
export const POLL_FACTOR = 1.5;
/** Give up after this many consecutive failed requests. */
export const POLL_MAX_ERRORS = 5;

export function isVersionPending(status: VersionStatus | null | undefined): boolean {
  return status === "queued" || status === "processing";
}

export function hasPendingVersions(doc: {
  versions?: readonly Pick<DocVersion, "status">[];
  latest_version?: Pick<DocVersion, "status"> | null;
}): boolean {
  if (doc.versions?.some((v) => isVersionPending(v.status))) return true;
  return isVersionPending(doc.latest_version?.status);
}

/** Delay before poll number `attempt` (0-based) without a change: 2 s, 3 s, 4.5 s … capped at 15 s. */
export function pollDelay(attempt: number, base = POLL_BASE_MS, max = POLL_MAX_MS): number {
  return Math.min(max, Math.round(base * POLL_FACTOR ** Math.max(0, attempt)));
}

/** A compact fingerprint of version statuses: a change resets the backoff. */
export function versionsKey(versions: readonly Pick<DocVersion, "version_id" | "status">[]): string {
  return versions.map((v) => `${v.version_id}:${v.status}`).join("|");
}

export interface VisibilitySource {
  isVisible(): boolean;
  subscribe(onChange: () => void): () => void;
}

export const documentVisibility: VisibilitySource = {
  isVisible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
  subscribe: (onChange) => {
    if (typeof document === "undefined") return () => {};
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  },
};

export interface PollerOptions<T> {
  fetch: (signal: AbortSignal) => Promise<T>;
  /** Stop once this is true (nothing is pending any more). */
  isDone: (value: T) => boolean;
  onUpdate: (value: T) => void;
  onError?: (error: unknown) => void;
  /** Change fingerprint; a new key resets the delay to the base. */
  key?: (value: T) => string;
  visibility?: VisibilitySource;
  baseMs?: number;
  maxMs?: number;
}

export interface Poller {
  start(): void;
  stop(): void;
  readonly running: boolean;
}

export function createPoller<T>(opts: PollerOptions<T>): Poller {
  const visibility = opts.visibility ?? documentVisibility;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  let unsubscribe: (() => void) | null = null;
  let running = false;
  let attempt = 0;
  let errors = 0;
  let lastKey: string | undefined;
  let waitingForVisible = false;

  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const stop = () => {
    running = false;
    clear();
    controller?.abort();
    controller = null;
    unsubscribe?.();
    unsubscribe = null;
  };

  const schedule = (ms: number) => {
    clear();
    if (!running) return;
    timer = setTimeout(tick, ms);
  };

  async function tick() {
    timer = null;
    if (!running) return;
    if (!visibility.isVisible()) {
      waitingForVisible = true;
      return;
    }
    controller = new AbortController();
    try {
      const value = await opts.fetch(controller.signal);
      if (!running) return;
      errors = 0;
      opts.onUpdate(value);
      if (opts.isDone(value)) {
        stop();
        return;
      }
      const key = opts.key?.(value);
      if (key !== undefined && key !== lastKey) attempt = 0;
      else attempt += 1;
      lastKey = key;
    } catch (error) {
      if (!running) return;
      errors += 1;
      opts.onError?.(error);
      if (errors >= POLL_MAX_ERRORS) {
        stop();
        return;
      }
      attempt += 1;
    }
    schedule(pollDelay(attempt, opts.baseMs, opts.maxMs));
  }

  return {
    start() {
      if (running) return;
      running = true;
      attempt = 0;
      errors = 0;
      unsubscribe = visibility.subscribe(() => {
        // Back on screen after a pause: check right away.
        if (running && waitingForVisible && visibility.isVisible()) {
          waitingForVisible = false;
          attempt = 0;
          schedule(0);
        }
      });
      schedule(pollDelay(0, opts.baseMs, opts.maxMs));
    },
    stop,
    get running() {
      return running;
    },
  };
}
