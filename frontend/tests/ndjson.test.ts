import { describe, expect, it, vi } from "vitest";

import { createNdjsonParser, parseNdjson, readNdjsonStream } from "@/lib/ndjson";

function collect() {
  const values: unknown[] = [];
  const malformed: string[] = [];
  const parser = createNdjsonParser({
    onValue: (v) => values.push(v),
    onMalformed: (line) => malformed.push(line),
  });
  return { parser, values, malformed };
}

function byteStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
}

describe("NDJSON parser", () => {
  it("joins a line split across chunks", () => {
    const { parser, values } = collect();
    parser.push('{"type":"tok');
    expect(values).toEqual([]);
    parser.push('en","content":"Hel');
    parser.push('lo"}\n{"type":"done"}\n');
    expect(values).toEqual([{ type: "token", content: "Hello" }, { type: "done" }]);
  });

  it("emits every complete line in a chunk, keeping the partial tail", () => {
    const { parser, values } = collect();
    parser.push('{"a":1}\n{"a":2}\n{"a":');
    expect(values).toEqual([{ a: 1 }, { a: 2 }]);
    parser.push("3}\n");
    expect(values).toEqual([{ a: 1 }, { a: 2 }, { a: 3 }]);
  });

  it("flushes a trailing line without a newline on end()", () => {
    const { parser, values } = collect();
    parser.push('{"type":"token","content":"x"}\n{"type":"done"}');
    expect(values).toHaveLength(1);
    parser.end();
    expect(values).toEqual([{ type: "token", content: "x" }, { type: "done" }]);
  });

  it("skips blank lines and tolerates CRLF line endings", () => {
    const { parser, values, malformed } = collect();
    parser.push('\n\n{"a":1}\r\n\r\n  \n{"a":2}\r\n');
    parser.end();
    expect(values).toEqual([{ a: 1 }, { a: 2 }]);
    expect(malformed).toEqual([]);
  });

  it("reports a malformed line, skips it and keeps parsing", () => {
    const { parser, values, malformed } = collect();
    parser.push('{"a":1}\n{not json}\n{"a":2}\n');
    parser.push('{"a":');
    parser.end();
    expect(values).toEqual([{ a: 1 }, { a: 2 }]);
    expect(malformed).toEqual(["{not json}", '{"a":']);
  });

  it("parseNdjson handles a whole body", () => {
    const onMalformed = vi.fn();
    expect(parseNdjson('{"x":1}\nnope\n{"x":2}', onMalformed)).toEqual([{ x: 1 }, { x: 2 }]);
    expect(onMalformed).toHaveBeenCalledTimes(1);
  });

  it("reads a byte stream, including a multi-byte character split across chunks", async () => {
    const bytes = new TextEncoder().encode('{"content":"café ✓"}\n{"type":"done"}');
    // Split inside the 2-byte "é" and inside the 3-byte "✓".
    const e = bytes.indexOf(0xc3);
    const check = bytes.indexOf(0xe2);
    const chunks = [bytes.slice(0, e + 1), bytes.slice(e + 1, check + 2), bytes.slice(check + 2)];
    const values: unknown[] = [];
    const onChunk = vi.fn();
    await readNdjsonStream(byteStream(chunks), { onValue: (v) => values.push(v), onChunk });
    expect(values).toEqual([{ content: "café ✓" }, { type: "done" }]);
    expect(onChunk).toHaveBeenCalledTimes(3);
  });
});
