import { describe, expect, it } from "vitest";

import { fmtBytes } from "@/lib/format";
import { comparableVersions, defaultComparePair, docState, isRollback } from "@/lib/library";
import { samplesFromMetrics } from "@/lib/stats";
import type { DocVersion, MetricItem } from "@/lib/types";

function v(no: number, status: DocVersion["status"], is_current = false): DocVersion {
  return { version_id: `v${no}`, version_no: no, status, is_current } as DocVersion;
}

describe("fmtBytes", () => {
  it.each<[number | null | undefined, string]>([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1.0 KB"],
    [1536, "1.5 KB"],
    [10 * 1024, "10 KB"],
    [5.25 * 1024 * 1024, "5.3 MB"],
    [200 * 1024 * 1024, "200 MB"],
    [3 * 1024 ** 3, "3.0 GB"],
    [null, "—"],
    [undefined, "—"],
    [-1, "—"],
    [Number.NaN, "—"],
  ])("%s -> %s", (bytes, out) => {
    expect(fmtBytes(bytes)).toBe(out);
  });
});

describe("docState", () => {
  it("covers every state", () => {
    expect(docState({ archived: true, current_version: v(1, "ready"), latest_version: v(1, "ready") })).toBe(
      "archived",
    );
    expect(docState({ archived: false, current_version: null, latest_version: v(1, "queued") })).toBe(
      "processing",
    );
    expect(docState({ archived: false, current_version: null, latest_version: v(1, "failed") })).toBe(
      "failed",
    );
    expect(
      docState({ archived: false, current_version: v(1, "ready"), latest_version: v(2, "processing") }),
    ).toBe("updating");
    expect(
      docState({ archived: false, current_version: v(1, "ready"), latest_version: v(2, "failed") }),
    ).toBe("update_failed");
    expect(docState({ archived: false, current_version: v(2, "ready"), latest_version: v(2, "ready") })).toBe(
      "ready",
    );
  });

  it("rollbacks and compare pairs", () => {
    expect(isRollback(v(1, "ready"), v(3, "ready"))).toBe(true);
    expect(isRollback(v(3, "ready"), v(1, "ready"))).toBe(false);
    expect(isRollback(v(1, "ready"), null)).toBe(false);
    const versions = [v(4, "ready", true), v(3, "failed"), v(2, "ready"), v(1, "ready")];
    expect(comparableVersions(versions).map((x) => x.version_no)).toEqual([4, 2, 1]);
    expect(defaultComparePair(versions)).toEqual({ from: "v2", to: "v4" });
    // Current is the oldest ready one: compare the two newest instead.
    expect(defaultComparePair([v(3, "ready"), v(1, "ready", true)])).toEqual({ from: "v1", to: "v3" });
    expect(defaultComparePair([v(1, "ready", true)])).toBeNull();
  });
});

describe("samplesFromMetrics", () => {
  const item = (created_at: string, extra: Partial<MetricItem> = {}): MetricItem => ({
    created_at,
    total_ms: 100,
    retrieval_ms: 10,
    generation_ms: 80,
    ttft_ms: 20,
    condense_ms: null,
    n_context_docs: 4,
    retrieval_mode: "hybrid",
    rerank: false,
    model: "m",
    ...extra,
  });

  it("sorts oldest first, keeps the email, and puts bad dates first", () => {
    const samples = samplesFromMetrics([
      item("2026-01-03T00:00:00Z", { user_email: "b@x" }),
      item("not a date"),
      item("2026-01-01T00:00:00Z", { user_email: "a@x", total_ms: 5 }),
    ]);
    expect(samples.map((s) => s.at)).toEqual([
      0,
      Date.parse("2026-01-01T00:00:00Z"),
      Date.parse("2026-01-03T00:00:00Z"),
    ]);
    expect(samples[1].userEmail).toBe("a@x");
    expect(samples[1].metrics.total_ms).toBe(5);
    expect(new Set(samples.map((s) => s.id)).size).toBe(3);
  });

  it("handles an empty list", () => {
    expect(samplesFromMetrics([])).toEqual([]);
  });
});
