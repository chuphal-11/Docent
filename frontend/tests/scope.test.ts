import { describe, expect, it } from "vitest";

import {
  ALL_SCOPE,
  documentsInScope,
  effectiveScope,
  sameScope,
  scopeChips,
  scopedLibraryIds,
  toggleDocument,
  toggleLibrary,
} from "@/lib/scope";

const libs = [
  { library_id: "a", name: "Mine" },
  { library_id: "b", name: "HR" },
  { library_id: "c", name: "Research" },
];
const docs = [
  { document_id: "d1", library_id: "a", title: "Handbook" },
  { document_id: "d2", library_id: "b", title: "Leave policy" },
  { document_id: "d3", library_id: "c", title: "Notes" },
];

describe("effectiveScope", () => {
  it("uses the stored scope for server conversations", () => {
    expect(
      effectiveScope(
        { libraryIds: ["a"], documentIds: [], draft: false },
        { library_ids: ["b"], document_ids: [] },
      ),
    ).toEqual({
      library_ids: ["a"],
      document_ids: [],
    });
  });
  it("uses the pending scope for drafts and new chats", () => {
    const pending = { library_ids: ["b"], document_ids: ["d2"] };
    expect(effectiveScope({ libraryIds: [], documentIds: [], draft: true }, pending)).toEqual(pending);
    expect(effectiveScope(undefined, pending)).toEqual(pending);
    expect(effectiveScope(undefined, undefined)).toEqual(ALL_SCOPE);
  });
});

describe("toggleLibrary", () => {
  it("turning one off from 'all' lists the rest", () => {
    expect(toggleLibrary(ALL_SCOPE, "b", libs, docs)).toEqual({ library_ids: ["a", "c"], document_ids: [] });
  });
  it("turning every library back on collapses to 'all'", () => {
    expect(toggleLibrary({ library_ids: ["a", "c"], document_ids: [] }, "b", libs, docs)).toEqual(ALL_SCOPE);
  });
  it("drops document filters from a library turned off", () => {
    const next = toggleLibrary({ library_ids: ["a", "b"], document_ids: ["d1", "d2"] }, "b", libs, docs);
    expect(next).toEqual({ library_ids: ["a"], document_ids: ["d1"] });
  });
  it("ignores libraries the user no longer has", () => {
    expect(scopedLibraryIds({ library_ids: ["a", "gone"], document_ids: [] }, libs)).toEqual(["a"]);
  });
});

describe("documents and chips", () => {
  it("toggles a document filter", () => {
    const s = toggleDocument(ALL_SCOPE, "d1");
    expect(s.document_ids).toEqual(["d1"]);
    expect(toggleDocument(s, "d1").document_ids).toEqual([]);
  });
  it("finds the documents in scope", () => {
    expect(documentsInScope(ALL_SCOPE, libs, docs).map((d) => d.document_id)).toEqual(["d1", "d2", "d3"]);
    expect(
      documentsInScope({ library_ids: ["b"], document_ids: [] }, libs, docs).map((d) => d.document_id),
    ).toEqual(["d2"]);
    expect(
      documentsInScope({ library_ids: [], document_ids: ["d3"] }, libs, docs).map((d) => d.document_id),
    ).toEqual(["d3"]);
  });
  it("describes the scope as chips", () => {
    expect(scopeChips(ALL_SCOPE, libs, docs)).toEqual([{ kind: "all", label: "All libraries" }]);
    expect(scopeChips({ library_ids: ["b", "x"], document_ids: ["d2"] }, libs, docs)).toEqual([
      { kind: "library", id: "b", label: "HR" },
      { kind: "library", id: "x", label: "Unavailable library", missing: true },
      { kind: "document", id: "d2", label: "Leave policy" },
    ]);
  });
  it("compares scopes ignoring order", () => {
    expect(
      sameScope({ library_ids: ["a", "b"], document_ids: [] }, { library_ids: ["b", "a"], document_ids: [] }),
    ).toBe(true);
    expect(sameScope(ALL_SCOPE, { library_ids: ["a"], document_ids: [] })).toBe(false);
  });
});
