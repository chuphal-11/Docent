"use client";

import { BarChart3, MessageSquare, Table2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { absoluteTime, fmtInt, fmtMs } from "@/lib/format";
import { getMetrics } from "@/lib/api";
import { breakdown, samplesFromMetrics, summarize, type AnswerSample, type Summary } from "@/lib/stats";
import type { MetricItem } from "@/lib/types";
import { cn } from "@/lib/utils";

import { PageHeader, PageShell } from "./page-shell";
import { useSession } from "./session-provider";

const CHART_LIMIT = 50;

type Scope = "own" | "all";

/** Answer timings from the server: your own (`/metrics`), or everyone's for admins. */
export function InsightsView() {
  const { isAdmin } = useSession();
  const [scope, setScope] = useState<Scope>("own");
  const [user, setUser] = useState<string>("");
  const [items, setItems] = useState<MetricItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const effectiveScope: Scope = isAdmin ? scope : "own";

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getMetrics({ scope: effectiveScope, signal: controller.signal })
      .then((list) => {
        if (controller.signal.aborted) return;
        setItems(list);
        setError(null);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : "Couldn't load metrics.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [effectiveScope, nonce]);

  const users = useMemo(
    () =>
      effectiveScope === "all"
        ? Array.from(
            new Set((items ?? []).map((m) => m.user_email).filter((e): e is string => Boolean(e))),
          ).sort()
        : [],
    [items, effectiveScope],
  );
  const filtered = useMemo(
    () =>
      effectiveScope === "all" && user ? (items ?? []).filter((m) => m.user_email === user) : (items ?? []),
    [items, user, effectiveScope],
  );
  const samples = useMemo(() => samplesFromMetrics(filtered), [filtered]);
  const showUser = effectiveScope === "all";

  const summaries = useMemo(
    () => ({
      total: summarize(samples.map((s) => s.metrics.total_ms)),
      retrieval: summarize(samples.map((s) => s.metrics.retrieval_ms)),
      generation: summarize(samples.map((s) => s.metrics.generation_ms)),
      ttft: summarize(samples.map((s) => s.metrics.ttft_ms)),
      condense: summarize(samples.map((s) => s.metrics.condense_ms)),
    }),
    [samples],
  );
  const modes = useMemo(
    () => breakdown(samples.map((s) => s.metrics.retrieval_mode || "unknown")),
    [samples],
  );
  const models = useMemo(() => breakdown(samples.map((s) => s.metrics.model || "unknown")), [samples]);
  const rerank = useMemo(
    () => breakdown(samples.map((s) => (s.metrics.rerank ? "Rerank on" : "Rerank off"))),
    [samples],
  );
  const people = useMemo(() => breakdown(samples.map((s) => s.userEmail || "unknown")), [samples]);

  return (
    <PageShell>
      <PageHeader
        title="Insights"
        description={
          effectiveScope === "all"
            ? "How fast Docent answers everyone, and how it retrieves."
            : "How fast Docent answers your questions, and how it retrieves."
        }
        actions={
          isAdmin ? (
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="radiogroup"
                aria-label="Whose answers"
                className="inline-flex rounded-lg border bg-card p-0.5"
              >
                {(["own", "all"] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={scope === v}
                    onClick={() => {
                      setScope(v);
                      setUser("");
                    }}
                    className={cn(
                      "h-9 rounded-md px-3 text-sm font-medium transition-colors coarse:h-11",
                      scope === v
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {v === "own" ? "Mine" : "Everyone"}
                  </button>
                ))}
              </div>
              {scope === "all" && users.length > 0 && (
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  <span className="sr-only">Filter by person</span>
                  <select
                    value={user}
                    onChange={(e) => setUser(e.target.value)}
                    className="h-10 max-w-[14rem] rounded-lg border border-input/60 bg-card px-2.5 text-sm text-foreground outline-none focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20 coarse:h-11"
                  >
                    <option value="">All people</option>
                    {users.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          ) : undefined
        }
      />

      {error && !items ? (
        <div
          className="flex flex-col items-center rounded-2xl border border-destructive/30 bg-destructive/[0.05] px-6 py-14 text-center"
          role="alert"
        >
          <h2 className="text-xl font-semibold tracking-tight">Couldn&apos;t load metrics</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">{error}</p>
          <Button
            variant="outline"
            className="mt-6 h-10 bg-card coarse:h-11"
            onClick={() => setNonce((n) => n + 1)}
          >
            Try again
          </Button>
        </div>
      ) : loading && !items ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-hidden>
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-[104px] rounded-xl" />
          ))}
          <Skeleton className="h-72 rounded-xl sm:col-span-2 lg:col-span-4" />
        </div>
      ) : samples.length === 0 ? (
        <InsightsEmpty everyone={effectiveScope === "all"} />
      ) : (
        <div className={cn("space-y-6 transition-opacity", loading && "opacity-60")}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile
              label="Answers timed"
              value={fmtInt(samples.length)}
              sub={showUser ? `${fmtInt(users.length)} people` : "Your most recent answers"}
            />
            <StatTile
              label="Median answer time"
              value={fmtMs(summaries.total.median)}
              sub="Server total, request to done"
            />
            <StatTile
              label="p95 answer time"
              value={fmtMs(summaries.total.p95)}
              sub="95% of answers were faster"
            />
            <StatTile
              label="Median first token"
              value={fmtMs(summaries.ttft.median)}
              sub="Time until text starts"
            />
          </div>

          <LatencyCard samples={samples.slice(-CHART_LIMIT)} showUser={showUser} />

          <section aria-labelledby="latency-summary" className="rounded-xl border bg-card shadow-sm">
            <h2 id="latency-summary" className="border-b px-5 py-3.5 font-sans text-sm font-semibold">
              Latency summary
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th scope="col" className="px-5 py-2.5 font-medium">
                      Stage
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">
                      Average
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">
                      Median
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">
                      p95
                    </th>
                    <th scope="col" className="px-5 py-2.5 text-right font-medium">
                      Answers
                    </th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  <SummaryRow label="Total (server)" s={summaries.total} />
                  <SummaryRow label="Retrieval" s={summaries.retrieval} />
                  <SummaryRow label="Generation" s={summaries.generation} />
                  <SummaryRow label="First token" s={summaries.ttft} />
                  <SummaryRow label="Follow-up rewrite" s={summaries.condense} />
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid gap-4 lg:grid-cols-3">
            {showUser && !user && <BreakdownCard title="People" items={people} />}
            <BreakdownCard title="Retrieval mode" items={modes} />
            <BreakdownCard title="Model" items={models} />
            <BreakdownCard title="Reranking" items={rerank} />
          </div>
        </div>
      )}
    </PageShell>
  );
}

function InsightsEmpty({ everyone }: { everyone: boolean }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed bg-card/60 px-6 py-16 text-center">
      <span className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <BarChart3 className="size-5" aria-hidden />
      </span>
      <h2 className="mt-5 text-xl font-semibold tracking-tight">No answers to measure yet</h2>
      <p className="mt-2 max-w-sm text-sm text-muted-foreground">
        {everyone
          ? "Nobody has asked a question yet. Timings appear here as people use Docent."
          : "Ask a few questions and Docent will chart how long retrieval and generation take."}
      </p>
      <Button asChild className="mt-6 h-10 coarse:h-11">
        <Link href="/app">
          <MessageSquare aria-hidden />
          Ask a question
        </Link>
      </Button>
    </div>
  );
}

function StatTile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border bg-card p-3.5 shadow-sm sm:p-4">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-1.5 text-xl font-semibold tracking-tight sm:text-2xl">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{sub}</p>
    </div>
  );
}

function SummaryRow({ label, s }: { label: string; s: Summary }) {
  return (
    <tr className="border-t">
      <th scope="row" className="px-5 py-2.5 text-left font-medium">
        {label}
      </th>
      <td className="px-3 py-2.5 text-right font-mono text-[13px]">{fmtMs(s.avg)}</td>
      <td className="px-3 py-2.5 text-right font-mono text-[13px]">{fmtMs(s.median)}</td>
      <td className="px-3 py-2.5 text-right font-mono text-[13px]">{fmtMs(s.p95)}</td>
      <td className="px-5 py-2.5 text-right font-mono text-[13px] text-muted-foreground">{fmtInt(s.n)}</td>
    </tr>
  );
}

// -------------------------------------------------------------- breakdown

function BreakdownCard({
  title,
  items,
}: {
  title: string;
  items: { label: string; count: number; share: number }[];
}) {
  const max = Math.max(1, ...items.map((i) => i.count));
  const shown = items.slice(0, 6);
  const other = items.slice(6).reduce((n, i) => n + i.count, 0);
  const rows = other > 0 ? [...shown, { label: "Other", count: other, share: 0 }] : shown;
  return (
    <section aria-label={title} className="rounded-xl border bg-card p-5 shadow-sm">
      <h2 className="font-sans text-sm font-semibold">{title}</h2>
      <ul className="mt-4 space-y-3.5">
        {rows.map((item) => (
          <li
            key={item.label}
            title={`${item.label}: ${item.count} answers (${Math.round(item.share * 100)}%)`}
          >
            <div className="flex items-baseline justify-between gap-3 text-[13px]">
              <span className="min-w-0 truncate font-mono text-[12px]">{item.label}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{fmtInt(item.count)}</span>
            </div>
            <div
              className="mt-1.5 h-2 overflow-hidden rounded-full"
              style={{ background: "color-mix(in srgb, var(--viz-1) 16%, transparent)" }}
            >
              <div
                className="h-full rounded-full"
                style={{ width: `${(item.count / max) * 100}%`, background: "var(--viz-1)" }}
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------- latency chart

const PLOT_H = 220;
/** Surface-coloured outline so chart text stays legible where it crosses a line. */
const HALO = {
  paintOrder: "stroke",
  stroke: "hsl(var(--card))",
  strokeWidth: 3,
  strokeLinejoin: "round",
} as const;
const AXIS_W = 52;
const PAD_TOP = 12;
const PAD_RIGHT = 84;
const X_BAND = 26;

function niceStep(max: number, ticks = 4): number {
  const raw = max / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * pow;
}

function tickLabel(ms: number): string {
  if (ms === 0) return "0";
  return ms >= 1000 ? `${Number((ms / 1000).toFixed(1))} s` : `${Math.round(ms)} ms`;
}

/** Path for a column segment with 4px rounded top corners and a square base. */
function topRounded(x: number, y: number, w: number, h: number, r = 4): string {
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

function LatencyCard({ samples, showUser }: { samples: AnswerSample[]; showUser: boolean }) {
  const [showTable, setShowTable] = useState(false);
  return (
    <section aria-labelledby="latency-title" className="rounded-xl border bg-card shadow-sm">
      <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3.5">
        <div className="w-full min-w-0 sm:w-auto sm:flex-1">
          <h2 id="latency-title" className="font-sans text-sm font-semibold">
            Time per answer
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Last {samples.length} {samples.length === 1 ? "answer" : "answers"}, oldest to newest. Each column
            splits into retrieval and generation.
          </p>
        </div>
        <ul className="flex items-center gap-4 text-xs text-muted-foreground" aria-label="Legend">
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px]" style={{ background: "var(--viz-1)" }} aria-hidden />
            Retrieval
          </li>
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px]" style={{ background: "var(--viz-2)" }} aria-hidden />
            Generation
          </li>
        </ul>
        <Button
          variant="outline"
          size="sm"
          className="ml-auto h-8 gap-1.5 text-xs coarse:h-11"
          aria-pressed={showTable}
          onClick={() => setShowTable((v) => !v)}
        >
          <Table2 aria-hidden />
          {showTable ? "Show chart" : "Show table"}
        </Button>
      </div>
      <div className="p-5 pt-4">
        {showTable ? (
          <LatencyTable samples={samples} showUser={showUser} />
        ) : (
          <LatencyChart samples={samples} />
        )}
      </div>
    </section>
  );
}

function LatencyTable({ samples, showUser }: { samples: AnswerSample[]; showUser: boolean }) {
  return (
    <div className="max-h-96 overflow-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Time per answer, newest first</caption>
        <thead className="sticky top-0 bg-card">
          <tr className="text-left text-xs text-muted-foreground">
            <th scope="col" className="py-2 pr-3 font-medium">
              When
            </th>
            {showUser && (
              <th scope="col" className="px-3 py-2 font-medium">
                Person
              </th>
            )}
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Retrieval
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Generation
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              First token
            </th>
            <th scope="col" className="py-2 pl-3 text-right font-medium">
              Total
            </th>
          </tr>
        </thead>
        <tbody className="font-mono text-[13px] tabular-nums">
          {[...samples].reverse().map((s) => (
            <tr key={s.id} className="border-t">
              <td className="whitespace-nowrap py-2 pr-3 font-sans">
                {s.at ? absoluteTime(new Date(s.at)) : "—"}
              </td>
              {showUser && (
                <td className="max-w-[14rem] truncate px-3 py-2 font-sans" title={s.userEmail}>
                  {s.userEmail ?? "—"}
                </td>
              )}
              <td className="px-3 py-2 text-right">{fmtMs(s.metrics.retrieval_ms)}</td>
              <td className="px-3 py-2 text-right">{fmtMs(s.metrics.generation_ms)}</td>
              <td className="px-3 py-2 text-right">{fmtMs(s.metrics.ttft_ms)}</td>
              <td className="py-2 pl-3 text-right">{fmtMs(s.metrics.total_ms)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LatencyChart({ samples }: { samples: AnswerSample[] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const [viaKeyboard, setViaKeyboard] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const stacks = samples.map(
    (s) => Math.max(0, s.metrics.retrieval_ms) + Math.max(0, s.metrics.generation_ms),
  );
  const maxV = Math.max(1, ...stacks);
  const step = niceStep(maxV);
  const top = Math.ceil(maxV / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const median = summarize(stacks).median ?? 0;

  const plotW = Math.max(0, width - AXIS_W - PAD_RIGHT);
  const slot = samples.length > 0 ? plotW / samples.length : 0;
  const barW = Math.max(2, Math.min(24, slot - 2));
  const y = (v: number) => PAD_TOP + PLOT_H - (v / top) * PLOT_H;
  const xOf = (i: number) => AXIS_W + i * slot + (slot - barW) / 2;
  const height = PAD_TOP + PLOT_H + X_BAND;

  const indexAt = (clientX: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || slot <= 0) return null;
    const i = Math.floor((clientX - rect.left - AXIS_W) / slot);
    return i >= 0 && i < samples.length ? i : null;
  };

  const onPointerMove = (e: PointerEvent) => {
    setViaKeyboard(false);
    setActive(indexAt(e.clientX));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const last = samples.length - 1;
    let next: number | null = active;
    if (e.key === "ArrowRight") next = active === null ? last : Math.min(last, active + 1);
    else if (e.key === "ArrowLeft") next = active === null ? last : Math.max(0, active - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else if (e.key === "Escape") next = null;
    else return;
    e.preventDefault();
    setViaKeyboard(true);
    setActive(next);
  };

  const a = active !== null ? samples[active] : null;
  const lastI = samples.length - 1;
  const last = samples[lastI];
  const lastR = last ? Math.max(0, last.metrics.retrieval_ms) : 0;
  const lastG = last ? Math.max(0, last.metrics.generation_ms) : 0;
  const rH = (lastR / top) * PLOT_H;
  const gH = (lastG / top) * PLOT_H;
  const yMedian = y(median);
  const yLabelR = y(lastR / 2);
  const yLabelG = y(lastR + lastG / 2);
  // Direct labels only when both segments are tall enough and neither label would sit
  // on the median line; otherwise the legend and the tooltip carry the names.
  const canLabel =
    rH >= 14 && gH >= 14 && Math.abs(yLabelR - yMedian) > 12 && Math.abs(yLabelG - yMedian) > 12;

  return (
    <div
      ref={wrapRef}
      className="relative outline-none focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
      style={{ height }}
      tabIndex={0}
      role="group"
      aria-label={`Time per answer for the last ${samples.length} answers. Median ${fmtMs(median)}. Use the left and right arrow keys to read each answer, or switch to the table.`}
      onPointerMove={onPointerMove}
      onPointerLeave={() => !viaKeyboard && setActive(null)}
      onKeyDown={onKeyDown}
      onBlur={() => viaKeyboard && setActive(null)}
    >
      {width > 0 && (
        <svg width={width} height={height} className="block overflow-visible" aria-hidden>
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={AXIS_W}
                x2={AXIS_W + plotW}
                y1={y(t)}
                y2={y(t)}
                stroke="hsl(var(--border))"
                strokeWidth={1}
                shapeRendering="crispEdges"
              />
              <text
                x={AXIS_W - 8}
                y={y(t)}
                dy="0.32em"
                textAnchor="end"
                className="fill-muted-foreground text-[11px] tabular-nums"
              >
                {tickLabel(t)}
              </text>
            </g>
          ))}

          {samples.map((s, i) => {
            const r = Math.max(0, s.metrics.retrieval_ms);
            const g = Math.max(0, s.metrics.generation_ms);
            const x = xOf(i);
            const yR = y(r);
            const yTop = y(r + g);
            const rHeight = PAD_TOP + PLOT_H - yR;
            // 2px surface gap between the two segments.
            const gHeight = Math.max(0, yR - yTop - (r > 0 ? 2 : 0));
            const dim = active !== null && active !== i;
            const gOnTop = gHeight > 0.5;
            return (
              <g key={s.id} opacity={dim ? 0.45 : 1} className="transition-opacity duration-150">
                {rHeight > 0.5 &&
                  (gOnTop ? (
                    <rect x={x} y={yR} width={barW} height={rHeight} fill="var(--viz-1)" />
                  ) : (
                    <path d={topRounded(x, yR, barW, rHeight)} fill="var(--viz-1)" />
                  ))}
                {gOnTop && <path d={topRounded(x, yTop, barW, gHeight)} fill="var(--viz-2)" />}
              </g>
            );
          })}

          {/* Median reference line: dashed, secondary ink, named with its value. */}
          {median > 0 && (
            <g>
              <line
                x1={AXIS_W}
                x2={AXIS_W + plotW}
                y1={y(median)}
                y2={y(median)}
                stroke="hsl(var(--muted-foreground))"
                strokeWidth={1.5}
                strokeDasharray="6 4"
              />
              <text
                x={AXIS_W + plotW + 8}
                y={y(median)}
                dy="0.32em"
                className="fill-muted-foreground text-[11px]"
                style={HALO}
              >
                median {tickLabel(median)}
              </text>
            </g>
          )}

          {/* Direct labels on the newest column, only when both segments have room. */}
          {last && canLabel && (
            <>
              <text
                x={xOf(lastI) + barW + 6}
                y={yLabelR}
                dy="0.32em"
                className="fill-foreground text-[11px]"
                style={HALO}
              >
                Retrieval
              </text>
              <text
                x={xOf(lastI) + barW + 6}
                y={yLabelG}
                dy="0.32em"
                className="fill-foreground text-[11px]"
                style={HALO}
              >
                Generation
              </text>
            </>
          )}

          <line
            x1={AXIS_W}
            x2={AXIS_W + plotW}
            y1={PAD_TOP + PLOT_H}
            y2={PAD_TOP + PLOT_H}
            stroke="hsl(var(--input))"
            strokeWidth={1}
            shapeRendering="crispEdges"
          />
          <text x={AXIS_W} y={PAD_TOP + PLOT_H + 18} className="fill-muted-foreground text-[11px]">
            Oldest
          </text>
          <text
            x={AXIS_W + plotW}
            y={PAD_TOP + PLOT_H + 18}
            textAnchor="end"
            className="fill-muted-foreground text-[11px]"
          >
            Latest
          </text>
        </svg>
      )}

      {a && active !== null && (
        <div
          role={viaKeyboard ? "status" : undefined}
          aria-live={viaKeyboard ? "polite" : undefined}
          className="pointer-events-none absolute z-10 w-56 rounded-lg border bg-popover p-3 text-xs text-popover-foreground shadow-lg"
          style={{
            left: Math.min(Math.max(0, xOf(active) + barW / 2 - 112), Math.max(0, width - 224)),
            top: 0,
          }}
        >
          <p className="text-base font-semibold">{fmtMs(a.metrics.total_ms)}</p>
          {a.userEmail && <p className="mb-2 truncate text-muted-foreground">{a.userEmail}</p>}
          <dl className="space-y-1 tabular-nums">
            <TooltipRow color="var(--viz-1)" label="Retrieval" value={fmtMs(a.metrics.retrieval_ms)} />
            <TooltipRow color="var(--viz-2)" label="Generation" value={fmtMs(a.metrics.generation_ms)} />
            <TooltipRow label="First token" value={fmtMs(a.metrics.ttft_ms)} />
          </dl>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Answer {active + 1} of {samples.length}
            {a.at ? ` · ${absoluteTime(new Date(a.at))}` : ""}
          </p>
        </div>
      )}
    </div>
  );
}

function TooltipRow({ color, label, value }: { color?: string; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2">
      <span
        className={cn("h-0.5 w-3 rounded-full", !color && "bg-muted-foreground/50")}
        style={color ? { background: color } : undefined}
        aria-hidden
      />
      <dt className="flex-1 text-muted-foreground">{label}</dt>
      <dd className="font-medium text-foreground">{value}</dd>
    </div>
  );
}
