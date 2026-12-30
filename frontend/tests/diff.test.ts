import { describe, expect, it } from "vitest";

import { classifyDiffLine, parseUnifiedDiff } from "@/lib/diff";

describe("classifyDiffLine", () => {
  it.each([
    ["--- a/v1.txt", "meta"],
    ["+++ b/v2.txt", "meta"],
    ["diff --git a b", "meta"],
    ["index 123..456", "meta"],
    ["@@ -1,3 +1,4 @@", "hunk"],
    ["\\ No newline at end of file", "note"],
    ["+added", "add"],
    ["-removed", "remove"],
    [" context", "context"],
    ["", "context"],
    ["++not meta", "add"],
  ])("%j -> %s", (line, kind) => {
    expect(classifyDiffLine(line)).toBe(kind);
  });
});

describe("parseUnifiedDiff", () => {
  it("numbers old and new lines from the hunk headers", () => {
    const diff = [
      "--- v1",
      "+++ v2",
      "@@ -10,3 +10,4 @@ Section",
      " same",
      "-old line",
      "+new line",
      "+extra",
      " tail",
      "@@ -40 +41 @@",
      "-x",
      "+y",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    const lines = parseUnifiedDiff(diff);
    expect(lines.map((l) => [l.kind, l.text, l.oldNo, l.newNo])).toEqual([
      ["meta", "--- v1", null, null],
      ["meta", "+++ v2", null, null],
      ["hunk", "@@ -10,3 +10,4 @@ Section", null, null],
      ["context", "same", 10, 10],
      ["remove", "old line", 11, null],
      ["add", "new line", null, 11],
      ["add", "extra", null, 12],
      ["context", "tail", 12, 13],
      ["hunk", "@@ -40 +41 @@", null, null],
      ["remove", "x", 40, null],
      ["add", "y", null, 41],
      ["note", "\\ No newline at end of file", null, null],
    ]);
  });

  it("handles CRLF and an empty diff", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
    const lines = parseUnifiedDiff("@@ -1 +1 @@\r\n-a\r\n+b\r\n");
    expect(lines.map((l) => l.text)).toEqual(["@@ -1 +1 @@", "a", "b"]);
  });
});
