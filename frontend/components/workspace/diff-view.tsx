"use client";

import { ArrowLeftRight, Info, Loader2, Minus, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { getDiff } from "@/lib/api";
import { parseUnifiedDiff, type DiffLine } from "@/lib/diff";
import { fmtInt } from "@/lib/format";
import { comparableVersions } from "@/lib/library";
import type { DiffResult, DocVersion } from "@/lib/types";
import { cn } from "@/lib/utils";

/** "Compare versions": pick from/to, then the unified diff of the extracted text. */
export function CompareVersions({
  documentId,
  versions,
  from,
  to,
  onChange,
}: {
  documentId: string;
  versions: DocVersion[];
  from: string | null;
  to: string | null;
  onChange: (from: string, to: string) => void;
}) {
  const options = useMemo(
    () => comparableVersions(versions).sort((a, b) => b.version_no - a.version_no),
    [versions],
  );
  const [result, setResult] = useState<DiffResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!from || !to || from === to) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    getDiff(documentId, from, to, controller.signal)
      .then((r) => setResult(r))
      .catch((e) => {
        if (controller.signal.aborted) return;
        setResult(null);
        setError(e instanceof Error ? e.message : "Couldn't compare these versions.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [documentId, from, to]);

  if (options.length < 2) {
    return (
      <div className="rounded-xl border border-dashed px-6 py-12 text-center">
        <p className="font-medium">Nothing to compare yet</p>
        <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
          Comparing needs at least two processed versions. Upload a new version to see what changed.
        </p>
      </div>
    );
  }

  const label = (v: DocVersion) =>
    `v${v.version_no}${v.is_current ? " (current)" : ""} · ${v.original_filename}`;

  return (
    <div>
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-sm sm:flex-row sm:items-end">
        <label className="min-w-0 flex-1 text-sm">
          <span className="mb-1.5 block font-medium">From</span>
          <select
            value={from ?? ""}
            onChange={(e) => onChange(e.target.value, to ?? "")}
            className="h-10 w-full rounded-lg border border-input/60 bg-card px-2.5 text-sm outline-none focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20 coarse:h-11"
          >
            {options.map((v) => (
              <option key={v.version_id} value={v.version_id}>
                {label(v)}
              </option>
            ))}
          </select>
        </label>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-10 shrink-0 self-center bg-card coarse:size-11 sm:self-end"
          aria-label="Swap from and to"
          onClick={() => from && to && onChange(to, from)}
        >
          <ArrowLeftRight aria-hidden />
        </Button>
        <label className="min-w-0 flex-1 text-sm">
          <span className="mb-1.5 block font-medium">To</span>
          <select
            value={to ?? ""}
            onChange={(e) => onChange(from ?? "", e.target.value)}
            className="h-10 w-full rounded-lg border border-input/60 bg-card px-2.5 text-sm outline-none focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20 coarse:h-11"
          >
            {options.map((v) => (
              <option key={v.version_id} value={v.version_id}>
                {label(v)}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="mt-4" aria-live="polite" aria-busy={loading}>
        {from && to && from === to ? (
          <p className="rounded-lg bg-muted px-3.5 py-3 text-sm text-muted-foreground">
            Pick two different versions to compare.
          </p>
        ) : error ? (
          <p
            className="rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3.5 py-3 text-sm"
            role="alert"
          >
            {error}
          </p>
        ) : loading && !result ? (
          <div className="flex items-center gap-2 px-1 py-6 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Comparing…
          </div>
        ) : result ? (
          <DiffResultView result={result} loading={loading} />
        ) : null}
      </div>
    </div>
  );
}

function DiffResultView({ result, loading }: { result: DiffResult; loading: boolean }) {
  const lines = useMemo(() => parseUnifiedDiff(result.diff), [result.diff]);
  const body = lines.filter((l) => l.kind !== "meta");
  return (
    <section aria-label={`Changes from v${result.from_version_no} to v${result.to_version_no}`}>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <h3 className="font-sans font-semibold">
          v{result.from_version_no} → v{result.to_version_no}
        </h3>
        <span className="inline-flex items-center gap-1 font-mono text-[13px] text-success">
          <Plus className="size-3.5" aria-hidden />
          {fmtInt(result.added)} <span className="sr-only">lines added</span>
        </span>
        <span className="inline-flex items-center gap-1 font-mono text-[13px] text-destructive">
          <Minus className="size-3.5" aria-hidden />
          {fmtInt(result.removed)} <span className="sr-only">lines removed</span>
        </span>
        {loading && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Updating" />}
      </div>
      {result.truncated && (
        <p className="mb-3 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[13px]">
          <Info className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          The diff is large and was cut short (about 200 KB shown). Counts cover the whole change.
        </p>
      )}
      {body.length === 0 ? (
        <p className="rounded-lg bg-muted px-3.5 py-3 text-sm text-muted-foreground">
          No differences in the extracted text.
        </p>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
          <div className="max-h-[70vh] overflow-auto">
            <table className="w-full border-collapse font-mono text-[12.5px] leading-[1.6]">
              <caption className="sr-only">
                Unified diff. Added lines are marked with a plus, removed lines with a minus.
              </caption>
              <tbody>
                {body.map((line, i) => (
                  <DiffRow key={i} line={line} />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

function DiffRow({ line }: { line: DiffLine }) {
  if (line.kind === "hunk") {
    return (
      <tr className="bg-primary/[0.06] text-primary">
        <td colSpan={4} className="select-none px-3 py-1 text-[11.5px]">
          {line.text}
        </td>
      </tr>
    );
  }
  if (line.kind === "note") {
    return (
      <tr className="text-muted-foreground">
        <td colSpan={4} className="px-3 py-0.5 text-[11.5px] italic">
          {line.text}
        </td>
      </tr>
    );
  }
  const add = line.kind === "add";
  const remove = line.kind === "remove";
  return (
    <tr className={cn(add && "bg-success/[0.09]", remove && "bg-destructive/[0.08]")}>
      <td className="w-12 select-none border-r border-border/60 px-2 text-right align-top text-[11px] tabular-nums text-muted-foreground">
        {line.oldNo ?? ""}
      </td>
      <td className="w-12 select-none border-r border-border/60 px-2 text-right align-top text-[11px] tabular-nums text-muted-foreground">
        {line.newNo ?? ""}
      </td>
      <td
        className={cn(
          "w-6 select-none text-center align-top",
          add && "text-success",
          remove && "text-destructive",
        )}
        aria-hidden
      >
        {add ? "+" : remove ? "−" : ""}
      </td>
      <td className="whitespace-pre-wrap break-words py-px pr-4 align-top">
        <span className="sr-only">{add ? "Added: " : remove ? "Removed: " : ""}</span>
        {line.text || " "}
      </td>
    </tr>
  );
}
