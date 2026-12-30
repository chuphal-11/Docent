"use client";

import { code } from "@streamdown/code";
import { Children, isValidElement, memo, type ComponentProps, type ReactNode } from "react";
import { Streamdown, defaultRehypePlugins } from "streamdown";

import { CITE_TAG, rehypeCitations } from "@/lib/citations";

import { CitationChip } from "./citation-chip";

/**
 * Assistant markdown, rendered with Streamdown (streaming-aware: unterminated
 * markdown is completed while tokens arrive). `[n]` markers become <docent-cite>
 * elements in a rehype pass that runs after Streamdown's sanitize/harden plugins,
 * and those render as CitationChip through `components`.
 */

const rehypePlugins = [...Object.values(defaultRehypePlugins), rehypeCitations];
const plugins = { code };
const controls = {
  code: { copy: true, download: false },
  table: { copy: true, download: false, fullscreen: false },
  mermaid: false,
  image: false,
} as const;
const linkSafety = { enabled: false };

function textOf(children: ReactNode): string {
  let out = "";
  Children.forEach(children, (child) => {
    if (typeof child === "string" || typeof child === "number") out += String(child);
    else if (isValidElement<{ children?: ReactNode }>(child)) out += textOf(child.props.children);
  });
  return out;
}

const INCOMPLETE_LINK = "streamdown:incomplete-link";

function AnswerLink({ href, children }: ComponentProps<"a"> & { node?: unknown }) {
  // While streaming, a trailing "[1" is parsed as an unfinished link. Show it as a
  // pending chip instead of a flash of bracket text.
  if (href === INCOMPLETE_LINK) {
    const text = textOf(children).trim();
    if (/^\d{1,2}$/.test(text)) return <CitationChip n={Number(text)} pending />;
    return <span>{children}</span>;
  }
  if (!href || !/^(https?:|mailto:)/i.test(href)) return <span>{children}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function CiteTag(props: Record<string, unknown>) {
  const n = Number(props["data-n"]);
  if (!Number.isInteger(n) || n < 1) return null;
  return <CitationChip n={n} />;
}

const components = { a: AnswerLink, [CITE_TAG]: CiteTag };

export const AnswerMarkdown = memo(function AnswerMarkdown({
  content,
  streaming,
}: {
  content: string;
  streaming: boolean;
}) {
  return (
    <Streamdown
      className="docent-md"
      mode="streaming"
      isAnimating={streaming}
      caret={streaming ? "block" : undefined}
      plugins={plugins}
      rehypePlugins={rehypePlugins}
      components={components}
      controls={controls}
      linkSafety={linkSafety}
      lineNumbers={false}
      codeBlockMaxHeight={480}
      tableMaxHeight={0}
    >
      {content}
    </Streamdown>
  );
});
