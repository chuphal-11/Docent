import type { MapPoint, TreeSection } from "./types";

/**
 * Pure helpers for /app/explore: section nesting for the tree, colour slots and the
 * zoom/pan maths for the map. No React here so they stay unit-testable.
 */

// ------------------------------------------------------------------- tree

export interface SectionNode {
  /** Stable key: the path joined with " › ". */
  key: string;
  name: string;
  path: string[];
  /** Parent passages directly under this heading. */
  parents: number;
  children: number;
  /** Including every nested heading. */
  totalParents: number;
  totalChildren: number;
  nodes: SectionNode[];
}

export const SECTION_SEPARATOR = " › ";

/**
 * Nest a flat list of heading paths (`["Leave", "Parental leave"]`) into a tree,
 * keeping first-seen order. Missing intermediate headings are created with zero
 * direct counts; duplicate paths are summed. Empty paths are counted under
 * "(No heading)".
 */
export function nestSections(sections: readonly TreeSection[]): SectionNode[] {
  const roots: SectionNode[] = [];
  const byKey = new Map<string, SectionNode>();

  const ensure = (path: string[]): SectionNode => {
    const key = path.join(SECTION_SEPARATOR);
    const existing = byKey.get(key);
    if (existing) return existing;
    const node: SectionNode = {
      key,
      name: path[path.length - 1],
      path,
      parents: 0,
      children: 0,
      totalParents: 0,
      totalChildren: 0,
      nodes: [],
    };
    byKey.set(key, node);
    if (path.length === 1) roots.push(node);
    else ensure(path.slice(0, -1)).nodes.push(node);
    return node;
  };

  for (const s of sections) {
    const clean = s.path.map((p) => p.trim()).filter(Boolean);
    const node = ensure(clean.length > 0 ? clean : ["(No heading)"]);
    node.parents += s.parents;
    node.children += s.children;
  }

  const total = (n: SectionNode): [number, number] => {
    let p = n.parents;
    let c = n.children;
    for (const child of n.nodes) {
      const [cp, cc] = total(child);
      p += cp;
      c += cc;
    }
    n.totalParents = p;
    n.totalChildren = c;
    return [p, c];
  };
  roots.forEach(total);
  return roots;
}

/** Visible rows of a tree in display order (depth-first, only into expanded nodes). */
export function visibleRows<T extends { id: string; children?: T[] }>(
  nodes: readonly T[],
  expanded: ReadonlySet<string>,
  level = 1,
  parentId: string | null = null,
): { node: T; level: number; parentId: string | null }[] {
  const out: { node: T; level: number; parentId: string | null }[] = [];
  for (const node of nodes) {
    out.push({ node, level, parentId });
    if (node.children?.length && expanded.has(node.id)) {
      out.push(...visibleRows(node.children, expanded, level + 1, node.id));
    }
  }
  return out;
}

// ----------------------------------------------------------------- colour

/**
 * Categorical slots validated all-pairs (scatter) on the app's card surfaces
 * (light #ffffff, dark #1A1D20) with the dataviz validator: at most three hues on
 * one scatter. Further documents fold into a neutral "Other".
 */
export const MAP_SERIES_SLOTS = 3;

/**
 * Colour slot per document: 0..2 by first appearance in `documents` (the server's
 * order, never by point count), -1 for "Other". Stable when a document is
 * hidden or highlighted, so colours never repaint.
 */
export function assignColorSlots(documents: readonly { document_id: string }[]): Map<string, number> {
  const slots = new Map<string, number>();
  for (const d of documents) {
    if (slots.has(d.document_id)) continue;
    slots.set(d.document_id, slots.size < MAP_SERIES_SLOTS ? slots.size : -1);
  }
  return slots;
}

/** Documents in legend order: the map's list, plus any only seen in points. */
export function mapDocuments(
  documents: readonly { document_id: string; title: string }[],
  points: readonly MapPoint[],
): { document_id: string; title: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const p of points) counts.set(p.document_id, (counts.get(p.document_id) ?? 0) + 1);
  const seen = new Set<string>();
  const out: { document_id: string; title: string; count: number }[] = [];
  for (const d of documents) {
    if (seen.has(d.document_id)) continue;
    seen.add(d.document_id);
    out.push({ ...d, count: counts.get(d.document_id) ?? 0 });
  }
  for (const p of points) {
    if (seen.has(p.document_id)) continue;
    seen.add(p.document_id);
    out.push({ document_id: p.document_id, title: p.title, count: counts.get(p.document_id) ?? 0 });
  }
  return out;
}

// -------------------------------------------------------------- zoom / pan

/** Screen = data * k * (size / 2) + (size / 2) + t, with y flipped (up is +y). */
export interface View {
  k: number;
  tx: number;
  ty: number;
}

export const IDENTITY_VIEW: View = { k: 1, tx: 0, ty: 0 };
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 24;

export interface Size {
  width: number;
  height: number;
}

/** Plot radius in px for a unit of data: the shorter side, minus padding. */
export function unitPx(size: Size, padding = 24): number {
  return Math.max(1, Math.min(size.width, size.height) / 2 - padding);
}

export function project(x: number, y: number, view: View, size: Size, padding = 24): [number, number] {
  const u = unitPx(size, padding) * view.k;
  return [size.width / 2 + x * u + view.tx, size.height / 2 - y * u + view.ty];
}

export function clampZoom(k: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
}

/** Zoom by `factor` keeping the screen point (cx, cy) fixed. */
export function zoomAt(view: View, factor: number, cx: number, cy: number, size: Size): View {
  const k = clampZoom(view.k * factor);
  const ratio = k / view.k;
  // The point under the cursor, relative to the plot centre, scales with the zoom.
  const ox = cx - size.width / 2;
  const oy = cy - size.height / 2;
  return {
    k,
    tx: ox - (ox - view.tx) * ratio,
    ty: oy - (oy - view.ty) * ratio,
  };
}

export function panBy(view: View, dx: number, dy: number): View {
  return { ...view, tx: view.tx + dx, ty: view.ty + dy };
}

/** Wheel delta -> zoom factor (smooth for trackpads, ~1.2x per mouse notch). */
export function wheelFactor(deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(-Math.max(-300, Math.min(300, px)) * 0.0015);
}

/**
 * Index of the point nearest to (px, py) in screen space within `maxDist` px, or -1.
 * Linear scan: the map holds at most a few thousand points.
 */
export function nearestPoint(
  screen: readonly (readonly [number, number])[],
  px: number,
  py: number,
  maxDist = 16,
  include?: (i: number) => boolean,
): number {
  let best = -1;
  let bestD = maxDist * maxDist;
  for (let i = 0; i < screen.length; i++) {
    if (include && !include(i)) continue;
    const dx = screen[i][0] - px;
    const dy = screen[i][1] - py;
    const d = dx * dx + dy * dy;
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Evenly spaced tick values in [-1, 1] that are visible for this view. */
export function gridTicks(step = 0.5): number[] {
  const out: number[] = [];
  for (let v = -1; v <= 1 + 1e-9; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}
