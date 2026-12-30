import type { MetricItem } from "./types";

export interface Summary {
  n: number;
  avg: number | null;
  median: number | null;
  p95: number | null;
}

/** Percentile with linear interpolation between closest ranks (p in 0..100). */
export function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const rank = (Math.min(100, Math.max(0, p)) / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

export function summarize(values: readonly (number | null | undefined)[]): Summary {
  const clean = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (clean.length === 0) return { n: 0, avg: null, median: null, p95: null };
  const sorted = [...clean].sort((a, b) => a - b);
  const avg = clean.reduce((a, b) => a + b, 0) / clean.length;
  return { n: clean.length, avg, median: percentile(sorted, 50), p95: percentile(sorted, 95) };
}

export interface AnswerSample {
  id: string;
  /** Epoch ms. */
  at: number;
  /** Who asked (only in the admin "Everyone" view). */
  userEmail?: string;
  metrics: Pick<
    MetricItem,
    | "total_ms"
    | "retrieval_ms"
    | "generation_ms"
    | "ttft_ms"
    | "condense_ms"
    | "retrieval_mode"
    | "rerank"
    | "model"
  >;
}

/** `/metrics` items -> chart samples, oldest first. Items without a valid date sort first. */
export function samplesFromMetrics(items: readonly MetricItem[]): AnswerSample[] {
  return items
    .map((m, i) => {
      const t = Date.parse(m.created_at);
      return {
        id: `${m.created_at}-${i}`,
        at: Number.isNaN(t) ? 0 : t,
        userEmail: m.user_email,
        metrics: m,
      };
    })
    .sort((a, b) => a.at - b.at);
}

/** Counts per label, most common first. */
export function breakdown(labels: readonly string[]): { label: string; count: number; share: number }[] {
  const counts = new Map<string, number>();
  for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
  const total = labels.length || 1;
  return Array.from(counts, ([label, count]) => ({ label, count, share: count / total })).sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label),
  );
}
