import { describe, expect, it } from "vitest";

import {
  distributeProgress,
  fileExtension,
  formatBytes,
  MAX_FILE_BYTES,
  planUpload,
  splitIntoBatches,
  validateFile,
} from "@/lib/upload";

const file = (name: string, size = 1000) => ({ name, size });

describe("validateFile", () => {
  it("accepts every supported extension, case-insensitively", () => {
    for (const name of ["a.pdf", "b.DOCX", "c.pptx", "d.html", "e.htm", "f.md", "report.final.PDF"]) {
      expect(validateFile(file(name))).toEqual({ ok: true });
    }
  });

  it("rejects unsupported or missing extensions", () => {
    for (const name of ["notes.txt", "sheet.xlsx", "README", ".md", "archive.md.zip"]) {
      const result = validateFile(file(name));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(/Unsupported file type/);
    }
  });

  it("rejects empty and oversized files; 25 MB exactly is allowed", () => {
    expect(validateFile(file("a.pdf", 0))).toEqual({ ok: false, reason: "The file is empty." });
    expect(validateFile(file("a.pdf", MAX_FILE_BYTES))).toEqual({ ok: true });
    const big = validateFile(file("a.pdf", MAX_FILE_BYTES + 1));
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.reason).toMatch(/limit is 25 MB/);
  });

  it("reads extensions from the last path component", () => {
    expect(fileExtension("dir.v2/notes")).toBe("");
    expect(fileExtension("C:\\docs\\Plan.PPTX")).toBe(".pptx");
  });
});

describe("batching", () => {
  it("splits into batches of at most 10", () => {
    const items = Array.from({ length: 23 }, (_, i) => i);
    expect(splitIntoBatches(items).map((b) => b.length)).toEqual([10, 10, 3]);
    expect(splitIntoBatches([])).toEqual([]);
    expect(splitIntoBatches([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
    expect(() => splitIntoBatches([1], 0)).toThrow();
  });

  it("plans an upload: rejected files are reported, valid ones batched in order", () => {
    const files = [
      ...Array.from({ length: 12 }, (_, i) => file(`doc-${i}.md`)),
      file("image.png"),
      file("huge.pdf", MAX_FILE_BYTES * 2),
    ];
    const plan = planUpload(files);
    expect(plan.accepted).toHaveLength(12);
    expect(plan.rejected.map((r) => r.file.name)).toEqual(["image.png", "huge.pdf"]);
    expect(plan.batches.map((b) => b.length)).toEqual([10, 2]);
    expect(plan.batches[1][0].name).toBe("doc-10.md");
  });
});

describe("distributeProgress", () => {
  it("maps request bytes onto files in order", () => {
    expect(distributeProgress([100, 300], 0, 400)).toEqual([0, 0]);
    expect(distributeProgress([100, 300], 200, 400)).toEqual([1, 1 / 3]);
    expect(distributeProgress([100, 300], 400, 400)).toEqual([1, 1]);
    // Multipart overhead: total exceeds the payload; progress stays proportional.
    expect(distributeProgress([100, 100], 110, 220)).toEqual([1, 0]);
    expect(distributeProgress([], 10, 10)).toEqual([]);
  });
});

describe("formatBytes", () => {
  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(30 * 1024 * 1024)).toBe("30.0 MB");
  });
});
