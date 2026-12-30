"use client";

import { Maximize2, Minus, Plus, Table2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import { Button } from "@/components/ui/button";
import {
  IDENTITY_VIEW,
  assignColorSlots,
  gridTicks,
  mapDocuments,
  nearestPoint,
  panBy,
  project,
  wheelFactor,
  zoomAt,
  type Size,
  type View,
} from "@/lib/explore";
import { fmtInt, plural } from "@/lib/format";
import type { LibraryMap, MapPoint } from "@/lib/types";
import { cn } from "@/lib/utils";

import { documentHref } from "./routes";

/**
 * 2D map of a library: one dot per parent passage of each current version, placed by
 * the first two PCA components of its embedding (so nearby dots read alike).
 *
 * Colour encodes the document. Scatter forms cap categorical colour at three hues
 * (dataviz all-pairs validation, light #FFFFFF / dark #1A1D20 card surfaces); further
 * documents share a neutral "Other". Identity is never colour alone: the legend can
 * highlight any one document, the tooltip names it, and the table lists every point.
 */

// Slots 1-3 of the reference categorical palette, light and dark steps.
const SERIES_VARS =
  "[--series-1:#257de0] [--series-2:#f47230] [--series-3:#00b894] [--series-other:#9a9a9a] " +
  "dark:[--series-1:#338ced] dark:[--series-2:#e76624] dark:[--series-3:#00a888] dark:[--series-other:#6b7076]";

const SLOT_COLORS = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];
const OTHER_COLOR = "var(--series-other)";
const PAN_STEP = 48;
const TABLE_PAGE = 200;

function colorFor(slot: number | undefined): string {
  return slot !== undefined && slot >= 0 ? SLOT_COLORS[slot] : OTHER_COLOR;
}

function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    setWidth(Math.round(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

export function ExploreMap({ libraryId, map }: { libraryId: string; map: LibraryMap }) {
  const router = useRouter();
  const docs = useMemo(() => mapDocuments(map.documents, map.points), [map]);
  const slots = useMemo(() => assignColorSlots(docs), [docs]);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [view, setView] = useState<View>(IDENTITY_VIEW);
  const [active, setActive] = useState<number>(-1);
  const [showTable, setShowTable] = useState(false);
  const [boxRef, width] = useElementSize<HTMLDivElement>();
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean; id: number } | null>(null);

  const size: Size = useMemo(
    () => ({ width, height: Math.round(Math.min(560, Math.max(320, width * 0.6))) }),
    [width],
  );

  // Draw the highlighted document last so its dots sit on top.
  const order = useMemo(() => {
    const idx = map.points.map((_, i) => i);
    if (!highlight) return idx;
    return [
      ...idx.filter((i) => map.points[i].document_id !== highlight),
      ...idx.filter((i) => map.points[i].document_id === highlight),
    ];
  }, [highlight, map.points]);

  const screen = useMemo(
    () => (width > 0 ? map.points.map((p) => project(p.x, p.y, view, size)) : []),
    [map.points, size, view, width],
  );

  useEffect(() => {
    setView(IDENTITY_VIEW);
    setActive(-1);
    setHighlight(null);
  }, [libraryId]);

  // React's wheel listener is passive, so it can't stop the page scrolling.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      setView((v) =>
        zoomAt(v, wheelFactor(e.deltaY, e.deltaMode), e.clientX - r.left, e.clientY - r.top, size),
      );
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [size]);

  const local = (e: PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };

  const pick = (x: number, y: number) =>
    nearestPoint(screen, x, y, 16, highlight ? (i) => map.points[i].document_id === highlight : undefined);

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, moved: false, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (d) {
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (d.moved || Math.abs(dx) + Math.abs(dy) > 3) {
        d.moved = true;
        d.x = e.clientX;
        d.y = e.clientY;
        setView((v) => panBy(v, dx, dy));
        setActive(-1);
        return;
      }
    }
    const [x, y] = local(e);
    setActive(pick(x, y));
  };

  const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (!d || d.moved) return;
    const [x, y] = local(e);
    const i = pick(x, y);
    if (i >= 0) router.push(documentHref(libraryId, map.points[i].document_id));
  };

  const zoomCenter = useCallback(
    (factor: number) => setView((v) => zoomAt(v, factor, size.width / 2, size.height / 2, size)),
    [size],
  );

  const navigable = useMemo(
    () => order.filter((i) => !highlight || map.points[i].document_id === highlight),
    [highlight, map.points, order],
  );

  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    let handled = true;
    switch (e.key) {
      case "ArrowLeft":
        setView((v) => panBy(v, PAN_STEP, 0));
        break;
      case "ArrowRight":
        setView((v) => panBy(v, -PAN_STEP, 0));
        break;
      case "ArrowUp":
        setView((v) => panBy(v, 0, PAN_STEP));
        break;
      case "ArrowDown":
        setView((v) => panBy(v, 0, -PAN_STEP));
        break;
      case "+":
      case "=":
        zoomCenter(1.4);
        break;
      case "-":
      case "_":
        zoomCenter(1 / 1.4);
        break;
      case "0":
        setView(IDENTITY_VIEW);
        break;
      case "n":
      case "p": {
        if (navigable.length === 0) break;
        const pos = navigable.indexOf(active);
        const next =
          e.key === "n"
            ? navigable[(pos + 1) % navigable.length]
            : navigable[(pos <= 0 ? navigable.length : pos) - 1];
        setActive(next);
        break;
      }
      case "Enter":
        if (active >= 0) router.push(documentHref(libraryId, map.points[active].document_id));
        else handled = false;
        break;
      case "Escape":
        if (active >= 0) setActive(-1);
        else handled = false;
        break;
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  };

  const activePoint = active >= 0 ? map.points[active] : null;
  const activeXY = active >= 0 ? screen[active] : null;
  const colored = docs.filter((d) => (slots.get(d.document_id) ?? -1) >= 0);
  const others = docs.filter((d) => (slots.get(d.document_id) ?? -1) < 0);
  const ticks = gridTicks(0.5);

  if (map.points.length === 0) {
    return (
      <div className="rounded-xl border border-dashed px-6 py-12 text-center">
        <p className="font-medium">Nothing to map yet</p>
        <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
          The map shows passages of each document&rsquo;s current version once processing finishes.
        </p>
      </div>
    );
  }

  return (
    <div className={cn("space-y-3", SERIES_VARS)}>
      <div className="rounded-xl border bg-card shadow-sm">
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
          <p className="w-full min-w-0 text-xs text-muted-foreground sm:w-auto sm:flex-1">
            {plural(map.points.length, "passage")} from {plural(docs.length, "document")}. Nearby dots have
            similar meaning ({map.method.toUpperCase()} of the embeddings).
          </p>
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon"
              className="size-8 bg-card coarse:size-11"
              aria-label="Zoom in"
              onClick={() => zoomCenter(1.4)}
            >
              <Plus aria-hidden />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-8 bg-card coarse:size-11"
              aria-label="Zoom out"
              onClick={() => zoomCenter(1 / 1.4)}
            >
              <Minus aria-hidden />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-8 bg-card coarse:size-11"
              aria-label="Reset zoom"
              disabled={view === IDENTITY_VIEW}
              onClick={() => setView(IDENTITY_VIEW)}
            >
              <Maximize2 aria-hidden />
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 bg-card coarse:h-11"
              aria-pressed={showTable}
              onClick={() => setShowTable((s) => !s)}
            >
              <Table2 aria-hidden />
              {showTable ? "Hide table" : "Show as table"}
            </Button>
          </div>
        </div>

        <div ref={boxRef} className="relative overflow-hidden" style={{ height: width ? size.height : 360 }}>
          {width > 0 && (
            <svg
              ref={svgRef}
              width={size.width}
              height={size.height}
              role="application"
              aria-roledescription="scatter map"
              aria-label={`Map of ${plural(map.points.length, "passage")}. Arrow keys pan, plus and minus zoom, 0 resets, N and P step through passages, Enter opens the document. The table view lists every passage.`}
              aria-describedby="explore-map-active"
              tabIndex={0}
              className="block cursor-grab touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={() => (drag.current = null)}
              onPointerLeave={() => {
                if (!drag.current) setActive(-1);
              }}
              onKeyDown={onKeyDown}
            >
              <g aria-hidden>
                {ticks.map((t) => {
                  const [x] = project(t, 0, view, size);
                  const [, y] = project(0, t, view, size);
                  const axis = t === 0;
                  return (
                    <g key={t}>
                      <line
                        x1={x}
                        x2={x}
                        y1={0}
                        y2={size.height}
                        className={axis ? "stroke-border" : "stroke-border/50"}
                        strokeWidth={1}
                      />
                      <line
                        x1={0}
                        x2={size.width}
                        y1={y}
                        y2={y}
                        className={axis ? "stroke-border" : "stroke-border/50"}
                        strokeWidth={1}
                      />
                    </g>
                  );
                })}
              </g>
              <g aria-hidden>
                {order.map((i) => {
                  const p = map.points[i];
                  const [x, y] = screen[i];
                  if (x < -10 || y < -10 || x > size.width + 10 || y > size.height + 10) return null;
                  const dim = highlight !== null && p.document_id !== highlight;
                  return (
                    <circle
                      key={p.id}
                      cx={x}
                      cy={y}
                      r={i === active ? 6 : 4.5}
                      fill={colorFor(slots.get(p.document_id))}
                      fillOpacity={dim ? 0.15 : 1}
                      className="stroke-card"
                      strokeOpacity={dim ? 0 : 1}
                      strokeWidth={i === active ? 2.5 : 1.5}
                    />
                  );
                })}
              </g>
              {activeXY && (
                <circle
                  cx={activeXY[0]}
                  cy={activeXY[1]}
                  r={9}
                  fill="none"
                  className="stroke-foreground"
                  strokeWidth={1.5}
                  aria-hidden
                />
              )}
              <text
                x={size.width - 8}
                y={size.height - 8}
                textAnchor="end"
                className="fill-muted-foreground text-[11px]"
                aria-hidden
              >
                Component 1 →
              </text>
              <text x={10} y={16} className="fill-muted-foreground text-[11px]" aria-hidden>
                ↑ Component 2
              </text>
            </svg>
          )}

          {activePoint && activeXY && (
            <MapTooltip
              point={activePoint}
              color={colorFor(slots.get(activePoint.document_id))}
              x={activeXY[0]}
              y={activeXY[1]}
              size={size}
            />
          )}
          <p id="explore-map-active" className="sr-only" aria-live="polite">
            {activePoint
              ? `${activePoint.title}${activePoint.version_no ? ` v${activePoint.version_no}` : ""}${activePoint.section ? `, ${activePoint.section}` : ""}: ${activePoint.snippet}`
              : ""}
          </p>
        </div>

        <Legend
          colored={colored}
          others={others}
          slots={slots}
          highlight={highlight}
          onToggle={(id) => {
            setHighlight((h) => (h === id ? null : id));
            setActive(-1);
          }}
        />
      </div>

      {showTable && (
        <PointsTable libraryId={libraryId} points={map.points} highlight={highlight} docs={docs} />
      )}
    </div>
  );
}

function MapTooltip({
  point,
  color,
  x,
  y,
  size,
}: {
  point: MapPoint;
  color: string;
  x: number;
  y: number;
  size: Size;
}) {
  const W = 288;
  const left = Math.min(Math.max(8, x + 14), Math.max(8, size.width - W - 8));
  const above = y > size.height / 2;
  return (
    <div
      className="pointer-events-none absolute z-10 rounded-lg border bg-popover p-3 text-popover-foreground shadow-md"
      style={{
        left,
        width: Math.min(W, size.width - 16),
        ...(above ? { bottom: size.height - y + 14 } : { top: y + 14 }),
      }}
      aria-hidden
    >
      <p className="flex items-center gap-2 text-sm font-semibold">
        <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: color }} />
        <span className="min-w-0 truncate">{point.title}</span>
        {point.version_no !== null && (
          <span className="shrink-0 font-mono text-xs font-normal text-muted-foreground">
            v{point.version_no}
          </span>
        )}
      </p>
      {point.section && <p className="mt-0.5 truncate text-xs text-muted-foreground">{point.section}</p>}
      {point.snippet && <p className="mt-1.5 line-clamp-4 text-xs leading-relaxed">{point.snippet}</p>}
      <p className="mt-2 text-[11px] text-muted-foreground">Click to open the document</p>
    </div>
  );
}

type LegendDoc = { document_id: string; title: string; count: number };

function Legend({
  colored,
  others,
  slots,
  highlight,
  onToggle,
}: {
  colored: LegendDoc[];
  others: LegendDoc[];
  slots: Map<string, number>;
  highlight: string | null;
  onToggle: (id: string) => void;
}) {
  const item = (d: LegendDoc) => (
    <li key={d.document_id}>
      <button
        type="button"
        aria-pressed={highlight === d.document_id}
        onClick={() => onToggle(d.document_id)}
        className={cn(
          "flex max-w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-foreground/[0.04] coarse:py-2",
          highlight === d.document_id && "bg-accent/50 font-medium",
          highlight !== null && highlight !== d.document_id && "text-muted-foreground",
        )}
      >
        <span
          className="size-2.5 shrink-0 rounded-full"
          style={{ background: colorFor(slots.get(d.document_id)) }}
          aria-hidden
        />
        <span className="min-w-0 truncate">{d.title}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">{fmtInt(d.count)}</span>
      </button>
    </li>
  );
  return (
    <div className="border-t px-3 py-2.5">
      <p className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">
        Documents · click one to highlight it{highlight ? " (click again to show all)" : ""}
      </p>
      <ul className="flex flex-wrap gap-x-1 gap-y-0.5" aria-label="Legend">
        {colored.map(item)}
      </ul>
      {others.length > 0 && (
        <div className="mt-1">
          <p className="flex items-center gap-2 px-2 pt-1 text-[11px] text-muted-foreground">
            <span
              className="size-2.5 shrink-0 rounded-full"
              style={{ background: OTHER_COLOR }}
              aria-hidden
            />
            Other documents ({others.length}) share one colour; highlight one to pick it out.
          </p>
          <ul
            className="flex max-h-28 flex-wrap gap-x-1 gap-y-0.5 overflow-y-auto"
            aria-label="Other documents"
          >
            {others.map(item)}
          </ul>
        </div>
      )}
    </div>
  );
}

function PointsTable({
  libraryId,
  points,
  highlight,
  docs,
}: {
  libraryId: string;
  points: MapPoint[];
  highlight: string | null;
  docs: LegendDoc[];
}) {
  const [limit, setLimit] = useState(TABLE_PAGE);
  const rows = useMemo(
    () => (highlight ? points.filter((p) => p.document_id === highlight) : points),
    [highlight, points],
  );
  const title = highlight ? docs.find((d) => d.document_id === highlight)?.title : null;
  return (
    <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="px-4 py-2.5 text-left text-xs text-muted-foreground">
            {title ? `Passages from ${title}` : "Every passage on the map"} ({fmtInt(rows.length)})
          </caption>
          <thead className="bg-sidebar">
            <tr className="text-left text-xs text-muted-foreground">
              <th scope="col" className="px-4 py-2 font-medium">
                Document
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Section
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Passage
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                x
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                y
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((p) => (
              <tr key={p.id} className="border-t align-top">
                <td className="px-4 py-2">
                  <Link
                    href={documentHref(libraryId, p.document_id)}
                    className="font-medium text-primary hover:underline"
                  >
                    {p.title}
                  </Link>
                  {p.version_no !== null && (
                    <span className="ml-1 font-mono text-xs text-muted-foreground">v{p.version_no}</span>
                  )}
                </td>
                <td className="px-3 py-2 text-muted-foreground">{p.section ?? "—"}</td>
                <td className="min-w-64 px-3 py-2 text-xs leading-relaxed">{p.snippet || "—"}</td>
                <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">{p.x.toFixed(2)}</td>
                <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">{p.y.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > limit && (
        <div className="border-t px-4 py-2.5 text-center">
          <Button variant="ghost" size="sm" onClick={() => setLimit((l) => l + TABLE_PAGE)}>
            Show {fmtInt(Math.min(TABLE_PAGE, rows.length - limit))} more
          </Button>
        </div>
      )}
    </div>
  );
}
