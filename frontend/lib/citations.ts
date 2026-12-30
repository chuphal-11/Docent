import type { Citation } from "./types";

/**
 * Inline citation markers.
 *
 * The model cites retrieved passages as `[1]`, `[12]`, `[1][3]`, and sometimes
 * `[1, 2]` or `[2-4]`. Some models (gpt-oss in particular) use full-width
 * brackets instead, `【1】` or `【1†source】`, so those are accepted too.
 * The numbers are 1-based indexes into the `sources` event,
 * which arrives after the tokens, so markers are parsed without knowing whether
 * they are in range; the chip decides how to render once sources are known.
 */

/** Highest number treated as a citation (k is at most 20 server-side). */
export const MAX_CITATION = 99;
/** Longest range expanded from `[a-b]`. */
const MAX_RANGE = 20;

// Opening `[` / `【` / `［`, the numbers, an optional gpt-oss `†label`, then the close.
const MARKER = /[[【［](\d{1,2}(?:\s*[,，–-]\s*\d{1,2})*)(?:†[^\]】］\n]*)?[\]】］]/g;
const MARKER_OPEN = /[[【［]/;

export type CitationSegment =
  { type: "text"; value: string } | { type: "cite"; numbers: number[]; raw: string };

/** Expand the inside of a marker ("1", "1, 2", "2-4") into numbers, or null if it isn't one. */
export function expandMarker(inner: string): number[] | null {
  const out: number[] = [];
  for (const part of inner.split(/[,，]/)) {
    const p = part.trim();
    const range = /^(\d{1,2})\s*[–-]\s*(\d{1,2})$/.exec(p);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (a < 1 || b <= a || b - a > MAX_RANGE) return null;
      for (let n = a; n <= b; n++) out.push(n);
    } else if (/^\d{1,2}$/.test(p)) {
      const n = Number(p);
      if (n < 1 || n > MAX_CITATION) return null;
      out.push(n);
    } else {
      return null;
    }
  }
  return out.length ? Array.from(new Set(out)) : null;
}

/** Split text into plain runs and citation markers. */
export function splitCitations(text: string): CitationSegment[] {
  const segments: CitationSegment[] = [];
  let last = 0;
  MARKER.lastIndex = 0;
  for (let m = MARKER.exec(text); m; m = MARKER.exec(text)) {
    const numbers = expandMarker(m[1]);
    if (!numbers) continue;
    if (m.index > last) segments.push({ type: "text", value: text.slice(last, m.index) });
    segments.push({ type: "cite", numbers, raw: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) segments.push({ type: "text", value: text.slice(last) });
  return segments;
}

/** Numbers cited in a markdown answer, in order of first appearance (code is ignored). */
export function citedNumbers(markdown: string): number[] {
  const prose = markdown
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/~~~[\s\S]*?(~~~|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ");
  const seen = new Set<number>();
  for (const seg of splitCitations(prose)) {
    if (seg.type === "cite") seg.numbers.forEach((n) => seen.add(n));
  }
  return Array.from(seen);
}

// ---------------------------------------------------------- rehype plugin

/** Custom element the rehype step emits; rendered by the chip component. */
export const CITE_TAG = "docent-cite";

/** Minimal hast shapes (structural, so no direct dependency on @types/hast). */
interface HastText {
  type: "text";
  value: string;
}
interface HastElement {
  type: "element";
  tagName: string;
  properties: Record<string, unknown>;
  children: HastNode[];
}
type HastNode = HastText | HastElement | { type: string; children?: HastNode[] };
interface HastParent {
  children: HastNode[];
}

const SKIP_TAGS = new Set(["a", "code", "pre", "kbd", "samp", "script", "style", "svg", "math", CITE_TAG]);

function citeElement(n: number): HastElement {
  return { type: "element", tagName: CITE_TAG, properties: { dataN: String(n) }, children: [] };
}

function transform(parent: HastParent) {
  const { children } = parent;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.type === "element") {
      const el = child as HastElement;
      if (!SKIP_TAGS.has(el.tagName)) transform(el);
      continue;
    }
    if (child.type !== "text") continue;
    const value = (child as HastText).value;
    if (!MARKER_OPEN.test(value)) continue;
    const segments = splitCitations(value);
    if (!segments.some((s) => s.type === "cite")) continue;
    const replacement: HastNode[] = segments.flatMap((s): HastNode[] =>
      s.type === "text" ? [{ type: "text", value: s.value }] : s.numbers.map(citeElement),
    );
    children.splice(i, 1, ...replacement);
    i += replacement.length - 1;
  }
}

/**
 * Rehype plugin: turn `[n]` markers in prose into `<docent-cite data-n>` elements.
 * It must run after Streamdown's sanitize/harden steps (which would strip an unknown
 * tag), so it is appended to the default rehype plugin list. Text inside links and
 * code is left alone.
 */
export function rehypeCitations() {
  return (tree: HastParent) => transform(tree);
}

// --------------------------------------------------------------- sources

/** The `[n]` number of a source: its `index` field, else its 1-based position. */
export function sourceNumber(source: Citation, position: number): number {
  return typeof source.index === "number" && source.index > 0 ? source.index : position + 1;
}

export function buildSourceMap(sources: readonly Citation[] | undefined): Map<number, Citation> {
  const map = new Map<number, Citation>();
  sources?.forEach((s, i) => {
    const n = sourceNumber(s, i);
    if (!map.has(n)) map.set(n, s);
  });
  return map;
}

export interface SourceGroup {
  key: string;
  documentId: string | null;
  name: string;
  fileType: string | null;
  versionNo: number | null;
  /** False when the cited version has since been replaced. */
  isCurrent: boolean;
  /** Citation numbers from this document, ascending. */
  numbers: number[];
  /** Distinct pages, in citation order. */
  pages: string[];
}

/** The document title when the server sent one, else the file name. */
export function displayName(source: Pick<Citation, "source" | "title">): string {
  const title = source.title?.trim();
  if (title) return title;
  const raw = source.source?.trim();
  if (!raw) return "Unknown document";
  return raw.split(/[\\/]/).pop() || raw;
}

/**
 * Group sources by document. With `only`, keep just those citation numbers (the ones
 * the answer cites). Groups are ordered by their lowest number.
 */
export function groupSourcesByDocument(
  sources: readonly Citation[] | undefined,
  only?: ReadonlySet<number>,
): SourceGroup[] {
  const groups = new Map<string, SourceGroup>();
  sources?.forEach((s, i) => {
    const n = sourceNumber(s, i);
    if (only && !only.has(n)) return;
    const name = displayName(s);
    const key = `${s.document_id || `name:${name}`}@${s.version_id ?? s.version_no ?? ""}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        documentId: s.document_id ?? null,
        name,
        fileType: s.file_type ?? null,
        versionNo: s.version_no ?? null,
        isCurrent: s.is_current_version !== false,
        numbers: [],
        pages: [],
      };
      groups.set(key, g);
    }
    if (!g.numbers.includes(n)) g.numbers.push(n);
    if (s.page !== null && s.page !== undefined && s.page !== "") {
      const page = String(s.page);
      if (!g.pages.includes(page)) g.pages.push(page);
    }
  });
  const list = Array.from(groups.values());
  list.forEach((g) => g.numbers.sort((a, b) => a - b));
  return list.sort((a, b) => a.numbers[0] - b.numbers[0]);
}

/** "Section" metadata, accepting the alternative field names. */
export function sourceSection(source: Citation): string | null {
  const s = source.section;
  return s && s.trim() ? s.trim() : null;
}

/** "v3", or "" when the version is unknown. */
export function versionLabel(versionNo: number | null | undefined): string {
  return typeof versionNo === "number" && versionNo > 0 ? `v${versionNo}` : "";
}

/**
 * The note for a citation from a superseded version: "older version · now v3"
 * (`currentNo` comes from the library; without it, just "older version").
 */
export function olderVersionNote(
  source: Pick<Citation, "is_current_version">,
  currentNo: number | null | undefined,
): string | null {
  if (source.is_current_version !== false) return null;
  return typeof currentNo === "number" && currentNo > 0
    ? `older version · now v${currentNo}`
    : "older version";
}
