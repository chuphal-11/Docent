import type { Conversation, ConversationScope, Library, LibraryDocument } from "./types";

/**
 * Chat scope: which libraries (and optionally which documents) a conversation
 * searches. Empty `library_ids` means "every library I can access"; empty
 * `document_ids` means "all documents in those libraries".
 */

export const ALL_SCOPE: ConversationScope = { library_ids: [], document_ids: [] };

/** The scope shown for a conversation: its stored one, else the one picked before the first question. */
export function effectiveScope(
  conversation: Pick<Conversation, "libraryIds" | "documentIds" | "draft"> | undefined,
  pending: ConversationScope | undefined,
): ConversationScope {
  if (conversation && !conversation.draft) {
    return { library_ids: conversation.libraryIds, document_ids: conversation.documentIds };
  }
  if (pending) return pending;
  if (conversation) return { library_ids: conversation.libraryIds, document_ids: conversation.documentIds };
  return ALL_SCOPE;
}

export function sameScope(a: ConversationScope, b: ConversationScope): boolean {
  const eq = (x: string[], y: string[]) =>
    x.length === y.length && [...x].sort().join() === [...y].sort().join();
  return eq(a.library_ids, b.library_ids) && eq(a.document_ids, b.document_ids);
}

/** Library ids the scope covers, out of those the user can access. */
export function scopedLibraryIds(
  scope: ConversationScope,
  libraries: readonly Pick<Library, "library_id">[],
): string[] {
  const all = libraries.map((l) => l.library_id);
  if (scope.library_ids.length === 0) return all;
  const allowed = new Set(all);
  return scope.library_ids.filter((id) => allowed.has(id));
}

/**
 * Turn one library on or off. Starting from "all", turning one off lists the rest
 * explicitly; turning every library on collapses back to "all". Document filters in
 * a library that is turned off are dropped.
 */
export function toggleLibrary(
  scope: ConversationScope,
  libraryId: string,
  libraries: readonly Pick<Library, "library_id">[],
  documents: readonly Pick<LibraryDocument, "document_id" | "library_id">[],
): ConversationScope {
  const current = new Set(scopedLibraryIds(scope, libraries));
  if (current.has(libraryId)) current.delete(libraryId);
  else current.add(libraryId);
  const everything = libraries.length > 0 && libraries.every((l) => current.has(l.library_id));
  const libOf = new Map(documents.map((d) => [d.document_id, d.library_id]));
  const document_ids = scope.document_ids.filter((id) => {
    const lib = libOf.get(id);
    return lib === undefined || current.has(lib);
  });
  return {
    library_ids: everything ? [] : libraries.map((l) => l.library_id).filter((id) => current.has(id)),
    document_ids,
  };
}

export function toggleDocument(scope: ConversationScope, documentId: string): ConversationScope {
  const has = scope.document_ids.includes(documentId);
  return {
    ...scope,
    document_ids: has
      ? scope.document_ids.filter((id) => id !== documentId)
      : [...scope.document_ids, documentId],
  };
}

/** Searchable documents the scope reaches. */
export function documentsInScope<T extends Pick<LibraryDocument, "document_id" | "library_id">>(
  scope: ConversationScope,
  libraries: readonly Pick<Library, "library_id">[],
  documents: readonly T[],
): T[] {
  const libs = new Set(scopedLibraryIds(scope, libraries));
  const docs = new Set(scope.document_ids);
  return documents.filter((d) => libs.has(d.library_id) && (docs.size === 0 || docs.has(d.document_id)));
}

export type ScopeChip =
  | { kind: "all"; label: string }
  | { kind: "library"; id: string; label: string; missing?: boolean }
  | { kind: "document"; id: string; label: string; missing?: boolean };

/** Chips describing a scope, e.g. ["HR Policies", "Research notes"] or ["All libraries"]. */
export function scopeChips(
  scope: ConversationScope,
  libraries: readonly Pick<Library, "library_id" | "name">[],
  documents: readonly Pick<LibraryDocument, "document_id" | "title">[],
): ScopeChip[] {
  const libName = new Map(libraries.map((l) => [l.library_id, l.name]));
  const docTitle = new Map(documents.map((d) => [d.document_id, d.title]));
  const chips: ScopeChip[] = [];
  if (scope.library_ids.length === 0) chips.push({ kind: "all", label: "All libraries" });
  for (const id of scope.library_ids) {
    const name = libName.get(id);
    chips.push(
      name
        ? { kind: "library", id, label: name }
        : { kind: "library", id, label: "Unavailable library", missing: true },
    );
  }
  for (const id of scope.document_ids) {
    const title = docTitle.get(id);
    chips.push(
      title
        ? { kind: "document", id, label: title }
        : { kind: "document", id, label: "Unavailable document", missing: true },
    );
  }
  return chips;
}
