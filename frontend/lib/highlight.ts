/**
 * Key-term highlighting for source snippets: the words of the question that carry
 * meaning, matched as word prefixes ("fee" matches "fees"), case-insensitively.
 */

const STOPWORDS = new Set(
  (
    "a an and are as at be been but by can could did do does doing for from had has have how i if in " +
    "into is it its me my no not of on or our please should so tell than that the their them then " +
    "there these they this those to was we were what when where which who whom why will with would " +
    "you your about any all also between both each few more most other over same some such only own " +
    "just very give list show explain describe summarise summarize key points main document documents " +
    "doc docs file files according mentioned say says said"
  ).split(" "),
);

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

export function extractKeyTerms(question: string, max = 8): string[] {
  const terms = new Set<string>();
  for (const m of question.toLowerCase().matchAll(WORD)) {
    let w = m[0].replace(/['’]s$/, "").replace(/[-'’]+$/, "");
    if (w.length < 3 || STOPWORDS.has(w) || /^\d+$/.test(w)) continue;
    // Trim common English endings so "policies" also finds "policy".
    if (w.length > 5) w = w.replace(/(ies|es|s|ing|ed)$/, (end) => (end === "ies" ? "y" : ""));
    if (w.length >= 3) terms.add(w);
  }
  return Array.from(terms)
    .sort((a, b) => b.length - a.length)
    .slice(0, max);
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Split `text` into runs, marking words that start with one of `terms`. */
export function highlightSegments(text: string, terms: readonly string[]): HighlightSegment[] {
  if (!text || terms.length === 0) return [{ text, match: false }];
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${terms.map(escapeRegExp).join("|")})[\\p{L}\\p{N}]*`,
    "giu",
  );
  const out: HighlightSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    const start = m.index ?? 0;
    if (start > last) out.push({ text: text.slice(last, start), match: false });
    out.push({ text: m[0], match: true });
    last = start + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), match: false });
  return out.length ? out : [{ text, match: false }];
}
