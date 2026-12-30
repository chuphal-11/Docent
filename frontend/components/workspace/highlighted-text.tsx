import { Fragment, useMemo } from "react";

import { highlightSegments } from "@/lib/highlight";

/** Snippet text with the question's key terms marked using the highlight token. */
export function HighlightedText({ text, terms }: { text: string; terms: readonly string[] }) {
  const segments = useMemo(() => highlightSegments(text, terms), [text, terms]);
  return (
    <>
      {segments.map((s, i) =>
        s.match ? (
          <mark key={i} className="rounded-[3px] bg-highlight px-0.5 text-highlight-foreground">
            {s.text}
          </mark>
        ) : (
          <Fragment key={i}>{s.text}</Fragment>
        ),
      )}
    </>
  );
}
