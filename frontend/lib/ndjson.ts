/**
 * Incremental parser for newline-delimited JSON (one JSON value per line).
 *
 * Network chunks do not respect line boundaries: a line can be split across
 * chunks, a chunk can hold many lines, and the last line may have no trailing
 * newline. Blank lines are skipped; a malformed line is reported and skipped,
 * so one bad line never ends the stream.
 */

export interface NdjsonParser {
  /** Feed decoded text. Complete lines are parsed and emitted immediately. */
  push(text: string): void;
  /** Flush the trailing line (one without a final newline). Call once at end of input. */
  end(): void;
}

export interface NdjsonHandlers {
  onValue: (value: unknown) => void;
  onMalformed?: (line: string, error: unknown) => void;
}

export function createNdjsonParser({ onValue, onMalformed }: NdjsonHandlers): NdjsonParser {
  let buffer = "";

  const parseLine = (raw: string) => {
    const line = raw.trim();
    if (!line) return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      onMalformed?.(line, error);
      return;
    }
    onValue(value);
  };

  return {
    push(text: string) {
      if (!text) return;
      buffer += text;
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        // trim() in parseLine also drops a "\r" from CRLF line endings.
        parseLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    },
    end() {
      const rest = buffer;
      buffer = "";
      parseLine(rest);
    },
  };
}

/** Parse a complete NDJSON string (convenience for tests and non-streamed bodies). */
export function parseNdjson(text: string, onMalformed?: NdjsonHandlers["onMalformed"]): unknown[] {
  const out: unknown[] = [];
  const parser = createNdjsonParser({ onValue: (v) => out.push(v), onMalformed });
  parser.push(text);
  parser.end();
  return out;
}

/**
 * Read a byte stream as NDJSON. Multi-byte UTF-8 characters split across chunks
 * are handled by the streaming TextDecoder.
 */
export async function readNdjsonStream(
  stream: ReadableStream<Uint8Array>,
  handlers: NdjsonHandlers & { onChunk?: () => void },
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const parser = createNdjsonParser(handlers);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      handlers.onChunk?.();
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
  } finally {
    reader.releaseLock();
  }
}
