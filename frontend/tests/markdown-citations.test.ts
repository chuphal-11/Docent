import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultRehypePlugins, Streamdown } from "streamdown";
import { describe, expect, it } from "vitest";

import { CITE_TAG, rehypeCitations } from "@/lib/citations";

/**
 * Integration check for the citation chips: Streamdown sanitises and hardens the HTML,
 * so the custom element only survives if our rehype step runs after those defaults,
 * and the component override must receive the citation number.
 */
const rehypePlugins = [...Object.values(defaultRehypePlugins), rehypeCitations];

function Chip(props: Record<string, unknown>) {
  return createElement("button", { "data-chip": String(props["data-n"]) }, `#${String(props["data-n"])}`);
}

function render(markdown: string) {
  return renderToStaticMarkup(
    createElement(
      Streamdown,
      {
        mode: "static",
        rehypePlugins,
        components: { [CITE_TAG]: Chip },
      },
      markdown,
    ),
  );
}

describe("Streamdown + citation chips", () => {
  it("renders markers in paragraphs, lists and tables as chips", () => {
    const html = render(
      [
        "Fees are waived [2]. Both rules apply [1][3].",
        "",
        "- First item [4]",
        "- Second [1, 2]",
        "",
        "| Plan | Fee |",
        "| --- | --- |",
        "| Basic | 0 [5] |",
      ].join("\n"),
    );
    const chips = [...html.matchAll(/data-chip="(\d+)"/g)].map((m) => Number(m[1]));
    expect(chips).toEqual([2, 1, 3, 4, 1, 2, 5]);
    expect(html).not.toContain("[2]");
  });

  it("leaves code and links untouched", () => {
    const html = render(
      "Use `items[1]` or see [the docs](https://example.com/a[1]).\n\n```js\nconst x = a[2];\n```",
    );
    expect(html).not.toContain("data-chip");
    expect(html).toContain("items[1]");
  });

  it("keeps sanitising raw HTML", () => {
    const html = render('Hello <docent-cite data-n="9"></docent-cite><img src=x onerror="alert(1)"> [1]');
    expect(html).not.toContain("onerror");
    expect([...html.matchAll(/data-chip="(\d+)"/g)].map((m) => m[1])).toEqual(["1"]);
  });
});
