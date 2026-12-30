import { describe, expect, it } from "vitest";

import {
  conversationHref,
  conversationIdFromPath,
  documentHref,
  documentIdFromPath,
  isChatPath,
  isNavActive,
  libraryHref,
  libraryIdFromPath,
  NAV_ITEMS,
} from "@/components/workspace/routes";

describe("library routes", () => {
  it("builds library and document hrefs", () => {
    expect(libraryHref("lib-1")).toBe("/app/library/lib-1");
    expect(documentHref("lib-1", "doc-2")).toBe("/app/library/lib-1/doc/doc-2");
    expect(documentHref("a b", "c/d")).toBe("/app/library/a%20b/doc/c%2Fd");
  });

  it("reads the library id from any library path", () => {
    expect(libraryIdFromPath("/app/library/lib-1")).toBe("lib-1");
    expect(libraryIdFromPath("/app/library/lib-1/doc/doc-2")).toBe("lib-1");
    expect(libraryIdFromPath("/app/library/a%20b")).toBe("a b");
    expect(libraryIdFromPath("/app/library")).toBeNull();
    expect(libraryIdFromPath("/app/library/")).toBeNull();
    expect(libraryIdFromPath(null)).toBeNull();
  });

  it("reads the document id only from a document path", () => {
    expect(documentIdFromPath("/app/library/lib-1/doc/doc-2")).toBe("doc-2");
    expect(documentIdFromPath("/app/library/lib-1/doc/doc-2/")).toBe("doc-2");
    expect(documentIdFromPath("/app/library/lib-1/doc/c%2Fd")).toBe("c/d");
    expect(documentIdFromPath("/app/library/lib-1")).toBeNull();
    expect(documentIdFromPath("/app/library/lib-1/doc/doc-2/extra")).toBeNull();
    // A malformed escape falls back to the raw segment.
    expect(documentIdFromPath("/app/library/l/doc/%E0%A4%A")).toBe("%E0%A4%A");
  });

  it("round-trips hrefs", () => {
    const href = documentHref("lib x", "doc y");
    expect(libraryIdFromPath(href)).toBe("lib x");
    expect(documentIdFromPath(href)).toBe("doc y");
  });
});

describe("chat routes and nav", () => {
  it("conversation paths", () => {
    expect(conversationHref("c 1")).toBe("/app/c/c%201");
    expect(conversationIdFromPath("/app/c/c%201")).toBe("c 1");
    expect(conversationIdFromPath("/app/c/")).toBeNull();
    expect(isChatPath("/app")).toBe(true);
    expect(isChatPath("/app/c/x")).toBe(true);
    expect(isChatPath("/app/library")).toBe(false);
  });

  it("marks the libraries item active on nested pages", () => {
    const library = NAV_ITEMS.find((i) => i.key === "library")!;
    const chat = NAV_ITEMS.find((i) => i.key === "chat")!;
    expect(isNavActive(library, "/app/library/l/doc/d")).toBe(true);
    expect(isNavActive(library, "/app/libraryx")).toBe(false);
    expect(isNavActive(chat, "/app/c/1")).toBe(true);
    expect(NAV_ITEMS.find((i) => i.key === "admin")?.adminOnly).toBe(true);
    expect(NAV_ITEMS.some((i) => i.key === "explore" && i.href === "/app/explore")).toBe(true);
  });
});
