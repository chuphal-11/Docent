/**
 * Unified diff rendering helpers for "Compare versions". The server sends the diff
 * of the extracted text; the UI only classifies lines and numbers them.
 */

export type DiffLineKind = "add" | "remove" | "context" | "hunk" | "meta" | "note";

export function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith("+++ ") || line.startsWith("--- ") || line === "+++" || line === "---") return "meta";
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("\\")) return "note"; // "\ No newline at end of file"
  if (line.startsWith("diff ") || line.startsWith("index ")) return "meta";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "remove";
  return "context";
}

export interface DiffLine {
  kind: DiffLineKind;
  /** The line without its +/-/space marker (hunk and meta lines keep their text). */
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseUnifiedDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  const lines = diff.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const raw of lines) {
    const kind = classifyDiffLine(raw);
    switch (kind) {
      case "hunk": {
        const m = HUNK.exec(raw);
        if (m) {
          oldNo = Number(m[1]);
          newNo = Number(m[2]);
        }
        out.push({ kind, text: raw, oldNo: null, newNo: null });
        break;
      }
      case "add":
        out.push({ kind, text: raw.slice(1), oldNo: null, newNo: newNo++ });
        break;
      case "remove":
        out.push({ kind, text: raw.slice(1), oldNo: oldNo++, newNo: null });
        break;
      case "context":
        out.push({ kind, text: raw.startsWith(" ") ? raw.slice(1) : raw, oldNo: oldNo++, newNo: newNo++ });
        break;
      default:
        out.push({ kind, text: raw, oldNo: null, newNo: null });
    }
  }
  return out;
}
