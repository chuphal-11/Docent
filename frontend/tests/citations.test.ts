import { describe, expect, it } from "vitest";

import {
  buildSourceMap,
  CITE_TAG,
  citedNumbers,
  displayName,
  expandMarker,
  groupSourcesByDocument,
  olderVersionNote,
  rehypeCitations,
  splitCitations,
  versionLabel,
} from "@/lib/citations";
import type { Citation } from "@/lib/types";

const cites = (text: string) =>
  splitCitations(text)
    .filter((s) => s.type === "cite")
    .map((s) => (s.type === "cite" ? s.numbers : []));

describe("citation markers", () => {
  it("parses single and multi-digit markers", () => {
    expect(cites("Fees are waived [2].")).toEqual([[2]]);
    expect(cites("See clause [12] for details")).toEqual([[12]]);
  });

  it("parses adjacent markers separately", () => {
    expect(cites("Both apply [1][3].")).toEqual([[1], [3]]);
  });

  it("parses comma lists and short ranges", () => {
    expect(cites("Several [1, 2] and [4,5,6]")).toEqual([
      [1, 2],
      [4, 5, 6],
    ]);
    expect(cites("A range [2-4] and an en dash [5–6]")).toEqual([
      [2, 3, 4],
      [5, 6],
    ]);
  });

  it("keeps segments in order with the text between", () => {
    expect(splitCitations("A [1] b [2][3].")).toEqual([
      { type: "text", value: "A " },
      { type: "cite", numbers: [1], raw: "[1]" },
      { type: "text", value: " b " },
      { type: "cite", numbers: [2], raw: "[2]" },
      { type: "cite", numbers: [3], raw: "[3]" },
      { type: "text", value: "." },
    ]);
  });

  it("ignores things that are not citations", () => {
    for (const text of ["[0]", "[100]", "[a]", "[1, x]", "[3-3]", "[]", "array[ 1 ]x", "[1-50]"]) {
      expect(cites(text)).toEqual([]);
    }
    expect(expandMarker("0")).toBeNull();
    expect(expandMarker("2, 2")).toEqual([2]);
  });

  it("collects cited numbers in order and ignores code", () => {
    const md = "First [2] then [1][2].\n\n```py\nx = a[3]\n```\n\nInline `b[4]` and [5].";
    expect(citedNumbers(md)).toEqual([2, 1, 5]);
  });
});

describe("rehypeCitations", () => {
  it("replaces markers in prose with cite elements, leaving code and links alone", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "p",
          properties: {},
          children: [
            { type: "text", value: "Fees are waived [2][3]." },
            {
              type: "element",
              tagName: "code",
              properties: {},
              children: [{ type: "text", value: "a[1]" }],
            },
            {
              type: "element",
              tagName: "a",
              properties: { href: "https://example.com" },
              children: [{ type: "text", value: "link [1]" }],
            },
          ],
        },
      ],
    };
    rehypeCitations()(tree as never);
    const p = tree.children[0];
    expect(p.children.map((c) => (c.type === "text" ? c.value : (c as { tagName: string }).tagName))).toEqual(
      ["Fees are waived ", CITE_TAG, CITE_TAG, ".", "code", "a"],
    );
    expect((p.children[1] as unknown as { properties: { dataN: string } }).properties.dataN).toBe("2");
    expect((p.children[2] as unknown as { properties: { dataN: string } }).properties.dataN).toBe("3");
    expect((p.children[4] as unknown as { children: { value: string }[] }).children[0].value).toBe("a[1]");
    expect((p.children[5] as unknown as { children: { value: string }[] }).children[0].value).toBe(
      "link [1]",
    );
  });
});

describe("sources", () => {
  const sources: Citation[] = [
    { source: "handbook.pdf", document_id: "d1", file_type: "pdf", snippet: "a", index: 1, page: 3 },
    { source: "policy.docx", document_id: "d2", file_type: "docx", snippet: "b", index: 2 },
    { source: "handbook.pdf", document_id: "d1", file_type: "pdf", snippet: "c", index: 3, page: 9 },
  ];

  it("maps numbers by the index field", () => {
    const map = buildSourceMap(sources);
    expect(map.get(1)?.snippet).toBe("a");
    expect(map.get(3)?.snippet).toBe("c");
    expect(map.get(4)).toBeUndefined();
  });

  it("prefers the explicit index field", () => {
    const map = buildSourceMap([
      { source: null, document_id: null, file_type: null, snippet: "x", index: 2 },
      { source: null, document_id: null, file_type: null, snippet: "y", index: 1 },
    ]);
    expect(map.get(1)?.snippet).toBe("y");
    expect(map.get(2)?.snippet).toBe("x");
  });

  it("groups citations by document", () => {
    expect(groupSourcesByDocument(sources)).toEqual([
      {
        key: "d1@",
        documentId: "d1",
        name: "handbook.pdf",
        fileType: "pdf",
        versionNo: null,
        isCurrent: true,
        numbers: [1, 3],
        pages: ["3", "9"],
      },
      {
        key: "d2@",
        documentId: "d2",
        name: "policy.docx",
        fileType: "docx",
        versionNo: null,
        isCurrent: true,
        numbers: [2],
        pages: [],
      },
    ]);
    expect(groupSourcesByDocument(sources, new Set([3])).map((g) => [g.name, g.numbers])).toEqual([
      ["handbook.pdf", [3]],
    ]);
  });

  it("groups by document and version, preferring the title", () => {
    const versioned: Citation[] = [
      {
        ...sources[0],
        title: "Employee Handbook",
        version_id: "v4",
        version_no: 4,
        is_current_version: true,
      },
      {
        ...sources[2],
        title: "Employee Handbook",
        version_id: "v2",
        version_no: 2,
        is_current_version: false,
      },
      { ...sources[0], index: 4, title: "Employee Handbook", version_id: "v4", version_no: 4 },
    ];
    const groups = groupSourcesByDocument(versioned);
    expect(groups.map((g) => [g.key, g.name, g.versionNo, g.isCurrent, g.numbers])).toEqual([
      ["d1@v4", "Employee Handbook", 4, true, [1, 4]],
      ["d1@v2", "Employee Handbook", 2, false, [3]],
    ]);
  });

  it("labels versions and older-version notes", () => {
    expect(versionLabel(3)).toBe("v3");
    expect(versionLabel(0)).toBe("");
    expect(versionLabel(null)).toBe("");
    expect(versionLabel(undefined)).toBe("");
    expect(olderVersionNote({ is_current_version: true }, 4)).toBeNull();
    // A missing flag is treated as current.
    expect(olderVersionNote({}, 4)).toBeNull();
    expect(olderVersionNote({ is_current_version: false }, 4)).toBe("older version · now v4");
    expect(olderVersionNote({ is_current_version: false }, null)).toBe("older version");
  });

  it("displays the title, else the file name", () => {
    expect(displayName({ source: "docs/a/handbook.pdf", title: null })).toBe("handbook.pdf");
    expect(displayName({ source: "x.pdf", title: "  Handbook " })).toBe("Handbook");
    expect(displayName({ source: null })).toBe("Unknown document");
  });
});

describe("full-width citation markers (gpt-oss style)", () => {
  it("parses 【n】, ［n］ and 【n†label】 like [n]", () => {
    expect(citedNumbers("Fees are waived 【1】 and capped ［2］.")).toEqual([1, 2]);
    expect(citedNumbers("See the guide 【3†harbor-museum-guide.md】.")).toEqual([3]);
    expect(citedNumbers("Both apply 【1，2】.")).toEqual([1, 2]);
  });

  it("turns full-width markers into cite elements", () => {
    const tree = { children: [{ type: "text", value: "accessible 【1】." }] };
    rehypeCitations()(tree as never);
    const tags = tree.children.filter((c) => (c as { tagName?: string }).tagName === CITE_TAG);
    expect(tags).toHaveLength(1);
  });
});

describe("shared-snapshot citations (no ids)", () => {
  it("groups by title and version number when ids are absent", () => {
    const shared: Citation[] = [
      {
        source: null,
        document_id: null,
        file_type: null,
        snippet: "a",
        index: 1,
        title: "Handbook",
        version_no: 2,
      },
      {
        source: null,
        document_id: null,
        file_type: null,
        snippet: "b",
        index: 2,
        title: "Handbook",
        version_no: 2,
      },
      {
        source: null,
        document_id: null,
        file_type: null,
        snippet: "c",
        index: 3,
        title: "Handbook",
        version_no: 3,
      },
    ];
    expect(groupSourcesByDocument(shared).map((g) => [g.key, g.documentId, g.numbers])).toEqual([
      ["name:Handbook@2", null, [1, 2]],
      ["name:Handbook@3", null, [3]],
    ]);
  });
});
