"use client";

import { FileText, Search, Sparkles } from "lucide-react";
import { useInView, useReducedMotion } from "motion/react";
import { Fragment, useEffect, useRef, useState } from "react";

import { useHydrated } from "@/components/workspace/use-media-query";
import { cn } from "@/lib/utils";

type Segment = { kind: "text"; text: string } | { kind: "cite"; n: 1 | 2 };

const ANSWER: Segment[] = [
  { kind: "text", text: "New parents receive 16 weeks of fully paid leave" },
  { kind: "cite", n: 1 },
  { kind: "text", text: ", which can be split into up to two blocks within the first year" },
  { kind: "cite", n: 2 },
  { kind: "text", text: "." },
];

const TOTAL = ANSWER.reduce((n, s) => n + (s.kind === "text" ? s.text.length : 1), 0);

const SOURCES = {
  1: {
    file: "Employee-Handbook-2026.pdf",
    page: 14,
    score: "0.91",
    before: "4.2 Parental leave. ",
    cited:
      "Eligible employees receive 16 weeks of fully paid parental leave following the birth or adoption of a child.",
    after: " Leave is available to all parents regardless of gender.",
  },
  2: {
    file: "Employee-Handbook-2026.pdf",
    page: 15,
    score: "0.84",
    before: "Scheduling. ",
    cited: "Leave may be taken continuously or in up to two separate blocks within twelve months.",
    after: " Please give your manager four weeks' notice where possible.",
  },
} as const;

export function HeroDemo() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.4 });
  // Server render and hydration assume motion; reduced motion applies right after.
  const prefersReduced = useReducedMotion();
  const reduce = useHydrated() && Boolean(prefersReduced);
  const [shown, setShown] = useState(0);
  const [active, setActive] = useState<1 | 2>(1);
  const [userPicked, setUserPicked] = useState(false);

  const done = reduce || shown >= TOTAL;
  const visible = reduce ? TOTAL : shown;

  useEffect(() => {
    if (reduce || !inView || shown >= TOTAL) return;
    const t = window.setTimeout(() => setShown((s) => s + 1), shown === 0 ? 700 : 26);
    return () => window.clearTimeout(t);
  }, [inView, reduce, shown]);

  // Reveal the answer character by character; citation chips count as one step.
  let budget = visible;
  let latestCite: 1 | 2 | null = null;
  const rendered: React.ReactNode[] = [];
  for (let i = 0; i < ANSWER.length && budget > 0; i++) {
    const seg = ANSWER[i];
    if (seg.kind === "text") {
      const part = seg.text.slice(0, budget);
      budget -= part.length;
      rendered.push(<Fragment key={i}>{part}</Fragment>);
    } else {
      budget -= 1;
      latestCite = seg.n;
      const n = seg.n;
      rendered.push(
        <CiteChip
          key={i}
          n={n}
          active={active === n}
          onSelect={() => {
            setUserPicked(true);
            setActive(n);
          }}
        />,
      );
    }
  }

  // Follow the citation that has just been typed, until the visitor picks one.
  useEffect(() => {
    if (!userPicked && latestCite && latestCite !== active) setActive(latestCite);
  }, [latestCite, userPicked, active]);

  const source = SOURCES[active];
  const sourceVisible = latestCite !== null;

  return (
    <div ref={ref} className="relative mx-auto w-full max-w-xl">
      {/* Soft backdrop glow */}
      <div
        aria-hidden
        className="absolute -inset-6 -z-10 rounded-[2rem] bg-gradient-to-br from-primary/15 via-transparent to-brass/15 blur-2xl"
      />

      <div className="overflow-hidden rounded-2xl border bg-card shadow-lg">
        {/* Window chrome */}
        <div className="flex items-center gap-2 border-b bg-muted/60 px-4 py-2.5">
          <span className="flex gap-1.5" aria-hidden>
            <span className="size-2.5 rounded-full bg-border" />
            <span className="size-2.5 rounded-full bg-border" />
            <span className="size-2.5 rounded-full bg-border" />
          </span>
          <span className="ml-2 truncate text-xs text-muted-foreground">Docent · 3 documents indexed</span>
        </div>

        <div className="space-y-4 p-4 sm:p-5">
          {/* Question */}
          <div className="flex justify-end">
            <p className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm text-primary-foreground">
              How much parental leave do new parents get?
            </p>
          </div>

          {/* Answer */}
          <div className="flex gap-3">
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground">
              <Sparkles className="size-3.5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <div className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                <Search className="size-3" aria-hidden />
                {visible === 0 ? (
                  <span className="animate-pulse">Searching 3 documents…</span>
                ) : (
                  <span>Found 2 relevant passages</span>
                )}
              </div>
              <p className="min-h-[4.5rem] text-[15px] leading-relaxed text-foreground" aria-live="polite">
                {rendered}
                {!done && visible > 0 && (
                  <span
                    aria-hidden
                    className="ml-0.5 inline-block h-4 w-[3px] translate-y-0.5 animate-blink rounded-sm bg-primary"
                  />
                )}
              </p>
            </div>
          </div>

          {/* Source card */}
          <div
            className={cn(
              "rounded-xl border bg-background p-4 transition-all duration-300 motion-reduce:transition-none",
              sourceVisible ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0",
            )}
            aria-hidden={!sourceVisible}
          >
            <div className="mb-2 flex items-center justify-between gap-2 text-xs">
              <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">
                  {active}
                </span>
                <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{source.file}</span>
              </span>
              <span className="shrink-0 font-mono text-muted-foreground">
                p.{source.page} · {source.score}
              </span>
            </div>
            <p key={active} className="animate-fade-in text-sm leading-relaxed text-muted-foreground">
              {source.before}
              <mark className="rounded-sm bg-highlight px-0.5 text-foreground shadow-[inset_0_-2px_0_hsl(var(--brass)/0.55)]">
                {source.cited}
              </mark>
              {source.after}
            </p>
          </div>
        </div>
      </div>

      {/* Floating metric pill */}
      <div
        className={cn(
          "absolute -bottom-4 right-4 flex items-center gap-3 rounded-full border bg-card px-3.5 py-1.5 font-mono text-[11px] text-muted-foreground shadow-md transition-opacity duration-500 motion-reduce:transition-none sm:-right-4",
          done ? "opacity-100" : "opacity-0",
        )}
        aria-hidden
      >
        <span>
          retrieval <span className="text-foreground">142 ms</span>
        </span>
        <span className="h-3 w-px bg-border" />
        <span>
          TTFT <span className="text-foreground">381 ms</span>
        </span>
      </div>
    </div>
  );
}

function CiteChip({ n, active, onSelect }: { n: 1 | 2; active: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      aria-label={`Show source ${n}`}
      className={cn(
        "relative mx-0.5 inline-flex h-5 min-w-5 -translate-y-px items-center justify-center rounded-full px-1.5 align-middle font-mono text-[11px] font-semibold transition-colors",
        "before:absolute before:-inset-3 before:content-['']", // larger tap target
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
        active
          ? "bg-primary text-primary-foreground"
          : "bg-secondary text-secondary-foreground hover:bg-accent hover:text-accent-foreground",
      )}
    >
      {n}
    </button>
  );
}
