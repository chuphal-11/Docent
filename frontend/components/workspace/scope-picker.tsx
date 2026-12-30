"use client";

import {
  AlertTriangle,
  ChevronDown,
  FileText,
  Library as LibraryIcon,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { plural } from "@/lib/format";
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
import type { ConversationScope } from "@/lib/types";
import { cn } from "@/lib/utils";

import { useChatActions, useChatState } from "./chat-provider";
import { FileTypeIcon } from "./file-type-icon";
import { useWorkspace } from "./workspace-provider";

/** The current scope of a conversation (stored, or picked for a new chat). */
export function useConversationScope(conversationId: string): ConversationScope {
  const { conversations, pendingScopes } = useChatState();
  const conversation = conversations.find((c) => c.id === conversationId);
  return effectiveScope(conversation, pendingScopes[conversationId]);
}

/**
 * Chips above the composer showing what this chat searches, with a popover to pick
 * libraries and, optionally, specific documents. Changes apply when the popover
 * closes (one PATCH for an existing chat).
 */
export function ScopeBar({ conversationId, disabled }: { conversationId: string; disabled?: boolean }) {
  const { libraries, searchableDocuments, documents } = useWorkspace();
  const { setScope } = useChatActions();
  const scope = useConversationScope(conversationId);
  const [open, setOpen] = useState(false);
  const [draft, setDraftScope] = useState<ConversationScope>(scope);

  const chips = scopeChips(scope, libraries, documents);
  const reachable = documentsInScope(scope, libraries, searchableDocuments).length;
  const empty = libraries.length > 0 && reachable === 0;

  const onOpenChange = (next: boolean) => {
    if (next) setDraftScope(scope);
    else if (!sameScope(draft, scope)) setScope(conversationId, draft);
    setOpen(next);
  };

  const removeChip = (kind: "library" | "document", id: string) => {
    const next =
      kind === "library" ? toggleLibrary(scope, id, libraries, documents) : toggleDocument(scope, id);
    setScope(conversationId, next);
  };

  if (libraries.length === 0) return null;

  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1">
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-input/70 bg-card px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 coarse:h-9"
            aria-label="Choose what this chat searches"
          >
            <SlidersHorizontal className="size-3.5" aria-hidden />
            Searching
            <ChevronDown className="size-3" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" side="top" className="w-[min(22rem,calc(100vw-1.5rem))] p-0">
          <ScopeEditor scope={draft} onChange={setDraftScope} />
        </PopoverContent>
      </Popover>
      <ul className="contents" aria-label="This chat searches">
        {chips.map((chip) => (
          <li key={chip.kind === "all" ? "all" : `${chip.kind}:${chip.id}`}>
            <span
              className={cn(
                "inline-flex h-7 max-w-[14rem] items-center gap-1 rounded-full pl-2.5 text-xs coarse:h-9",
                chip.kind === "all" ? "bg-primary/10 pr-2.5 text-primary" : "bg-muted pr-1 text-foreground",
                "missing" in chip && chip.missing && "text-muted-foreground line-through",
              )}
            >
              {chip.kind === "document" ? (
                <FileText className="size-3 shrink-0" aria-hidden />
              ) : (
                <LibraryIcon className="size-3 shrink-0" aria-hidden />
              )}
              <span className="truncate">{chip.label}</span>
              {chip.kind !== "all" && !disabled && (
                <button
                  type="button"
                  onClick={() => removeChip(chip.kind, chip.id)}
                  className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground coarse:size-7"
                  aria-label={`Stop searching ${chip.label}`}
                >
                  <X className="size-3" aria-hidden />
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {empty && (
        <span className="inline-flex items-center gap-1 text-xs text-warning" role="status">
          <AlertTriangle className="size-3.5" aria-hidden />
          No ready documents in scope
        </span>
      )}
    </div>
  );
}

export function ScopeEditor({
  scope,
  onChange,
}: {
  scope: ConversationScope;
  onChange: (scope: ConversationScope) => void;
}) {
  const { libraries, searchableDocuments, documents } = useWorkspace();
  const [query, setQuery] = useState("");
  const selected = new Set(scopedLibraryIds(scope, libraries));
  const all = scope.library_ids.length === 0;

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return searchableDocuments
      .filter((d) => selected.has(d.library_id))
      .filter((d) => !q || d.title.toLowerCase().includes(q))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchableDocuments, query, scope, libraries]);

  const reachable = documentsInScope(scope, libraries, searchableDocuments).length;
  const docCount = (libraryId: string) =>
    searchableDocuments.filter((d) => d.library_id === libraryId).length;

  return (
    <div className="flex max-h-[min(32rem,70vh)] flex-col">
      <div className="border-b px-4 py-3">
        <p className="text-sm font-medium">What this chat searches</p>
        <p className="mt-0.5 text-xs text-muted-foreground" aria-live="polite">
          {plural(reachable, "ready document")} in scope
        </p>
      </div>
      <div className="overflow-y-auto">
        <fieldset className="px-2 py-2">
          <legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Libraries</legend>
          <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-accent/60 coarse:py-2.5">
            <Checkbox
              checked={all}
              onCheckedChange={() => onChange(all ? scope : { ...ALL_SCOPE })}
              aria-describedby="scope-all-hint"
            />
            <span className="flex-1">All my libraries</span>
            <span id="scope-all-hint" className="text-xs text-muted-foreground">
              {libraries.length}
            </span>
          </label>
          {libraries.map((l) => (
            <label
              key={l.library_id}
              className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-accent/60 coarse:py-2.5"
            >
              <Checkbox
                checked={selected.has(l.library_id)}
                onCheckedChange={() => onChange(toggleLibrary(scope, l.library_id, libraries, documents))}
              />
              <span className="min-w-0 flex-1 truncate">
                {l.name}
                {!l.is_owner && <span className="ml-1.5 text-xs text-muted-foreground">shared</span>}
              </span>
              <span className="text-xs tabular-nums text-muted-foreground">{docCount(l.library_id)}</span>
            </label>
          ))}
        </fieldset>
        <fieldset className="border-t px-2 py-2">
          <legend className="sr-only">Limit to specific documents</legend>
          <div className="flex items-center justify-between px-2 pb-1 pt-1">
            <span className="text-xs font-medium text-muted-foreground" aria-hidden>
              Only these documents <span className="font-normal">(optional)</span>
            </span>
            {scope.document_ids.length > 0 && (
              <button
                type="button"
                onClick={() => onChange({ ...scope, document_ids: [] })}
                className="text-xs font-medium text-primary hover:underline"
              >
                Clear
              </button>
            )}
          </div>
          <div className="relative mx-2 mb-1.5">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter documents"
              aria-label="Filter documents by title"
              className="h-8 w-full rounded-md border border-input/60 bg-background pl-8 pr-2 text-base outline-none focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20 coarse:h-10 sm:text-sm"
            />
          </div>
          {candidates.length === 0 ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
              {selected.size === 0 ? "Pick a library first." : "No ready documents match."}
            </p>
          ) : (
            candidates.map((d) => (
              <label
                key={d.document_id}
                className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-accent/60 coarse:py-2.5"
              >
                <Checkbox
                  checked={scope.document_ids.includes(d.document_id)}
                  onCheckedChange={() => onChange(toggleDocument(scope, d.document_id))}
                />
                <FileTypeIcon size="sm" type={d.file_type} name={d.current_version?.original_filename} />
                <span className="min-w-0 flex-1 truncate" title={d.title}>
                  {d.title}
                </span>
              </label>
            ))
          )}
        </fieldset>
      </div>
      <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
        With no documents ticked, the chat searches everything in the chosen libraries.
      </p>
    </div>
  );
}
