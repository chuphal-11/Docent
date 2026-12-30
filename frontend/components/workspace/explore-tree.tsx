"use client";

import { Archive, ChevronRight, FileStack, Hash, Library as LibraryIcon, ListTree, Star } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { nestSections, visibleRows, type SectionNode } from "@/lib/explore";
import { fmtInt, plural } from "@/lib/format";
import type { LibraryTree, TreeDocument } from "@/lib/types";
import { cn } from "@/lib/utils";

import { FileTypeIcon } from "./file-type-icon";
import { documentHref } from "./routes";
import { VersionStatusBadge } from "./version-status";

/**
 * Library → documents → (versions, sections) as a WAI-ARIA tree: one tab stop,
 * arrows move, Right/Left expand and collapse, Home/End jump, Enter opens.
 */

interface Node {
  id: string;
  label: string;
  /** Row content after the twisty. */
  content: ReactNode;
  href?: string;
  children?: Node[];
}

function Count({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 rounded-full bg-muted px-1.5 text-[11px] font-medium tabular-nums leading-5 text-muted-foreground">
      {children}
    </span>
  );
}

function Meta({ children }: { children: ReactNode }) {
  return (
    <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground sm:inline">{children}</span>
  );
}

function sectionNodes(docId: string, sections: SectionNode[], href: string): Node[] {
  return sections.map((s) => ({
    id: `${docId}:s:${s.key}`,
    label: `${s.name}, ${plural(s.totalParents, "passage")}`,
    href,
    content: (
      <>
        <Hash className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{s.name}</span>
        <Meta>
          {plural(s.totalParents, "passage")} · {plural(s.totalChildren, "chunk")}
        </Meta>
      </>
    ),
    children: s.nodes.length ? sectionNodes(docId, s.nodes, href) : undefined,
  }));
}

function documentNode(libraryId: string, d: TreeDocument): Node {
  const href = documentHref(libraryId, d.document_id);
  const versions = [...d.versions].sort((a, b) => b.version_no - a.version_no);
  const sections = nestSections(d.sections);
  const current = versions.find((v) => v.is_current);
  const children: Node[] = [
    {
      id: `${d.document_id}:versions`,
      label: `Versions, ${versions.length}`,
      content: (
        <>
          <FileStack className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate font-medium">Versions</span>
          <Count>{fmtInt(versions.length)}</Count>
        </>
      ),
      children: versions.map((v) => ({
        id: `${d.document_id}:v:${v.version_id}`,
        label: `Version ${v.version_no}, ${v.status}${v.is_current ? ", current" : ""}`,
        href: `${href}?view=versions`,
        content: (
          <>
            <span className="w-8 shrink-0 font-mono text-xs font-medium">v{v.version_no}</span>
            <VersionStatusBadge status={v.status} />
            {v.is_current && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/30 px-1.5 text-[11px] font-medium leading-5 text-primary">
                <Star className="size-3" aria-hidden />
                Current
              </span>
            )}
            <span className="flex-1" />
            {v.n_parents !== null && (
              <Meta>
                {plural(v.n_parents, "passage")}
                {v.n_children !== null ? ` · ${plural(v.n_children, "chunk")}` : ""}
              </Meta>
            )}
          </>
        ),
      })),
    },
    {
      id: `${d.document_id}:sections`,
      label: `Sections${current ? ` of version ${current.version_no}` : ""}, ${sections.length}`,
      content: (
        <>
          <ListTree className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate font-medium">
            Sections
            {current && <span className="font-normal text-muted-foreground"> · v{current.version_no}</span>}
          </span>
          <Count>{fmtInt(sections.length)}</Count>
        </>
      ),
      children: sections.length ? sectionNodes(d.document_id, sections, href) : undefined,
    },
  ];
  return {
    id: d.document_id,
    label: `${d.title}${d.current_version_no ? `, version ${d.current_version_no}` : ""}${d.archived ? ", archived" : ""}`,
    href,
    content: (
      <>
        <FileTypeIcon type={d.file_type} name={d.title} size="sm" />
        <Link
          href={href}
          tabIndex={-1}
          className="min-w-0 flex-1 truncate font-medium hover:text-primary hover:underline"
          onClick={(e) => e.stopPropagation()}
        >
          {d.title}
        </Link>
        {d.archived && (
          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
            <Archive className="size-3" aria-hidden />
            Archived
          </span>
        )}
        {d.current_version_no !== null && (
          <span className="shrink-0 font-mono text-xs text-muted-foreground">v{d.current_version_no}</span>
        )}
        <Meta>
          {plural(d.versions.length, "version")} · {plural(sections.length, "section")}
        </Meta>
      </>
    ),
    children,
  };
}

export function ExploreTree({ tree }: { tree: LibraryTree }) {
  const router = useRouter();
  const libId = tree.library.library_id;

  const roots = useMemo<Node[]>(() => {
    const docs = tree.documents.map((d) => documentNode(libId, d));
    const versions = tree.documents.reduce((n, d) => n + d.versions.length, 0);
    return [
      {
        id: `lib:${libId}`,
        label: `${tree.library.name}, ${plural(tree.documents.length, "document")}`,
        content: (
          <>
            <LibraryIcon className="size-4 shrink-0 text-primary" aria-hidden />
            <span className="min-w-0 flex-1 truncate font-semibold">{tree.library.name}</span>
            <Meta>
              {plural(tree.documents.length, "document")} · {plural(versions, "version")}
            </Meta>
          </>
        ),
        children: docs,
      },
    ];
  }, [libId, tree]);

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([`lib:${libId}`]));
  const [focusId, setFocusId] = useState<string>(`lib:${libId}`);
  const refs = useRef(new Map<string, HTMLLIElement>());
  const focusOnUpdate = useRef(false);
  const [treeFocused, setTreeFocused] = useState(false);

  // A different library: start collapsed at its root.
  useEffect(() => {
    setExpanded(new Set([`lib:${libId}`]));
    setFocusId(`lib:${libId}`);
  }, [libId]);

  const rows = useMemo(() => visibleRows(roots, expanded), [roots, expanded]);

  useEffect(() => {
    if (!focusOnUpdate.current) return;
    focusOnUpdate.current = false;
    refs.current.get(focusId)?.focus();
  }, [focusId, rows]);

  const move = useCallback((id: string) => {
    focusOnUpdate.current = true;
    setFocusId(id);
  }, []);

  const toggle = useCallback((id: string, open?: boolean) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      const want = open ?? !next.has(id);
      if (want) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const expandAll = (open: boolean) => {
    if (!open) {
      setExpanded(new Set([`lib:${libId}`]));
      return;
    }
    const all = new Set<string>();
    const walk = (nodes: Node[]) =>
      nodes.forEach((n) => {
        if (n.children?.length) {
          all.add(n.id);
          walk(n.children);
        }
      });
    walk(roots);
    setExpanded(all);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const i = rows.findIndex((r) => r.node.id === focusId);
    if (i === -1) return;
    const row = rows[i];
    const hasKids = !!row.node.children?.length;
    const isOpen = expanded.has(row.node.id);
    let handled = true;
    switch (e.key) {
      case "ArrowDown":
        if (i < rows.length - 1) move(rows[i + 1].node.id);
        break;
      case "ArrowUp":
        if (i > 0) move(rows[i - 1].node.id);
        break;
      case "ArrowRight":
        if (hasKids && !isOpen) toggle(row.node.id, true);
        else if (hasKids && isOpen) move(rows[i + 1].node.id);
        break;
      case "ArrowLeft":
        if (hasKids && isOpen) toggle(row.node.id, false);
        else if (row.parentId) move(row.parentId);
        break;
      case "Home":
        move(rows[0].node.id);
        break;
      case "End":
        move(rows[rows.length - 1].node.id);
        break;
      case "Enter":
        if (row.node.href) router.push(row.node.href);
        else if (hasKids) toggle(row.node.id);
        break;
      case " ":
        if (hasKids) toggle(row.node.id);
        break;
      case "*": {
        const parent = row.parentId;
        const siblings = rows.filter((r) => r.parentId === parent && r.node.children?.length);
        setExpanded((prev) => new Set([...prev, ...siblings.map((r) => r.node.id)]));
        break;
      }
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  };

  const render = (nodes: Node[], level: number): ReactNode =>
    nodes.map((node, index) => {
      const hasKids = !!node.children?.length;
      const open = hasKids && expanded.has(node.id);
      return (
        <li
          key={node.id}
          ref={(el) => {
            if (el) refs.current.set(node.id, el);
            else refs.current.delete(node.id);
          }}
          role="treeitem"
          aria-level={level}
          aria-setsize={nodes.length}
          aria-posinset={index + 1}
          aria-expanded={hasKids ? open : undefined}
          aria-selected={focusId === node.id}
          aria-label={node.label}
          tabIndex={focusId === node.id ? 0 : -1}
          onFocus={(e) => {
            if (e.target === e.currentTarget) setFocusId(node.id);
          }}
          className="outline-none"
        >
          <div
            className={cn(
              "flex min-h-9 cursor-default items-center gap-2 rounded-md pr-2 text-sm coarse:min-h-11",
              "hover:bg-foreground/[0.04]",
              focusId === node.id && "bg-accent/40",
              focusId === node.id && treeFocused && "ring-2 ring-ring",
            )}
            style={{ paddingLeft: `${(level - 1) * 20 + 4}px` }}
            onClick={(e) => {
              e.stopPropagation();
              setFocusId(node.id);
              if (hasKids) toggle(node.id);
              else if (node.href) router.push(node.href);
            }}
          >
            <span
              className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
              aria-hidden
            >
              {hasKids && (
                <ChevronRight
                  className={cn(
                    "size-4 transition-transform motion-reduce:transition-none",
                    open && "rotate-90",
                  )}
                />
              )}
            </span>
            {node.content}
          </div>
          {open && (
            <ul role="group" className="relative">
              {render(node.children!, level + 1)}
            </ul>
          )}
        </li>
      );
    });

  if (tree.documents.length === 0) {
    return (
      <div className="rounded-xl border border-dashed px-6 py-12 text-center">
        <p className="font-medium">No documents in {tree.library.name} yet</p>
        <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
          Upload a document to this library and its versions and sections appear here.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border bg-card shadow-sm">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5 text-xs text-muted-foreground">
        <p className="flex-1">
          Use the arrow keys to move, Right and Left to open and close, Enter to open a document.
        </p>
        <button
          type="button"
          className="rounded px-1.5 py-1 font-medium hover:text-foreground"
          onClick={() => expandAll(true)}
        >
          Expand all
        </button>
        <button
          type="button"
          className="rounded px-1.5 py-1 font-medium hover:text-foreground"
          onClick={() => expandAll(false)}
        >
          Collapse all
        </button>
      </div>
      <ul
        role="tree"
        aria-label={`${tree.library.name}: documents, versions and sections`}
        className="p-2"
        onKeyDown={onKeyDown}
        onFocus={() => setTreeFocused(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) setTreeFocused(false);
        }}
      >
        {render(roots, 1)}
      </ul>
    </div>
  );
}
