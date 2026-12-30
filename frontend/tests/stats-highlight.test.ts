import { describe, expect, it } from "vitest";

import { extractKeyTerms, highlightSegments } from "@/lib/highlight";
import { breakdown, percentile, summarize } from "@/lib/stats";

describe("stats", () => {
  it("computes percentiles with interpolation", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2.5);
    expect(percentile([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 95)).toBe(95);
  });

  it("summarises and ignores missing values", () => {
    expect(summarize([300, null, 100, undefined, 200])).toEqual({ n: 3, avg: 200, median: 200, p95: 290 });
    expect(summarize([])).toEqual({ n: 0, avg: null, median: null, p95: null });
  });

  it("breaks labels down by frequency", () => {
    expect(breakdown(["hybrid", "dense", "hybrid"])).toEqual([
      { label: "hybrid", count: 2, share: 2 / 3 },
      { label: "dense", count: 1, share: 1 / 3 },
    ]);
  });
});

describe("highlight", () => {
  it("extracts meaningful terms from a question", () => {
    // Longest first; "parents" is reduced to "parent" so it also matches the singular.
    expect(extractKeyTerms("What is the parental leave policy for new parents?")).toEqual([
      "parental",
      "policy",
      "parent",
      "leave",
      "new",
    ]);
    expect(extractKeyTerms("What are the key points in the document?")).toEqual([]);
  });

  it("marks words that start with a term, case-insensitively", () => {
    expect(highlightSegments("Leave: parents receive 16 weeks.", ["parent", "leave"])).toEqual([
      { text: "Leave", match: true },
      { text: ": ", match: false },
      { text: "parents", match: true },
      { text: " receive 16 weeks.", match: false },
    ]);
    expect(highlightSegments("unparented", ["parent"])).toEqual([{ text: "unparented", match: false }]);
    expect(highlightSegments("abc", [])).toEqual([{ text: "abc", match: false }]);
  });
});
