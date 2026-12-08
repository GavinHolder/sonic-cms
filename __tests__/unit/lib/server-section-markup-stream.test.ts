import { describe, it, expect } from "vitest";
import { createElement as h, lazy, use, Suspense, type ReactNode } from "react";
import { renderToPipeableStream } from "react-dom/server";
import { Writable } from "node:stream";
import ServerSectionMarkup from "@/components/sections/ServerSectionMarkup";

/**
 * The page's own render is a STREAMING render. These tests run one to the very end
 * (every late chunk included) and check that nothing belonging to the markup copy is
 * ever sent outside the <noscript>, whatever a section does.
 */

/** Full streamed document, read until the stream ends (not just the first flush). */
function streamToEnd(tree: ReactNode): Promise<{ html: string; errors: unknown[] }> {
  return new Promise((resolve, reject) => {
    let html = "";
    const errors: unknown[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        html += chunk.toString();
        cb();
      },
      final(cb) {
        cb();
        resolve({ html, errors });
      },
    });
    const stream = renderToPipeableStream(tree, {
      onShellReady() {
        stream.pipe(sink);
      },
      onShellError: reject,
      onError(error) {
        errors.push(error);
      },
    });
  });
}

const LazySection = lazy(
  () =>
    new Promise<{ default: () => ReactNode }>((resolve) =>
      setTimeout(
        () => resolve({ default: () => h("section", { id: "lazy" }, h("img", { src: "/x.png" }), "LAZY CONTENT") }),
        20,
      ),
    ),
);
function UseSection({ promise }: { promise: Promise<string> }) {
  return h("section", { id: "use" }, use(promise));
}
/** A section with a Suspense boundary of its own around something that suspends. */
function NestedSuspenseSection({ promise }: { promise: Promise<string> }) {
  return h(
    "section",
    { id: "nested" },
    h("h2", null, "Nested heading"),
    h(Suspense, { fallback: h("p", null, "nested fallback") }, h(UseSection, { promise })),
  );
}
function Boom(): never {
  throw new Error("window is not defined");
}

function page(...sections: ReactNode[]) {
  return h(
    "html",
    null,
    h(
      "body",
      null,
      h("div", { id: "spinner" }, "Loading page content..."),
      h(ServerSectionMarkup, null, ...sections),
      h("footer", { id: "after" }, "after"),
    ),
  );
}

/** Splits the document at the copy's wrapper. */
function parts(html: string) {
  const open = html.indexOf("<noscript");
  const close = html.indexOf("</noscript>");
  expect(open).toBeGreaterThan(-1);
  expect(close).toBeGreaterThan(open);
  return { inside: html.slice(open, close), outside: html.slice(0, open) + html.slice(close + "</noscript>".length) };
}

describe("ServerSectionMarkup in a streaming render", () => {
  it("sends nothing outside the <noscript> when sections suspend; they are just absent", async () => {
    const late = new Promise<string>((resolve) => setTimeout(() => resolve("USE CONTENT"), 20));
    const { html } = await streamToEnd(
      page(
        h(LazySection, { key: "a" }),
        h(UseSection, { key: "b", promise: late }),
        h("section", { key: "c", id: "inline" }, h("h1", null, "Inline heading")),
      ),
    );
    await late;

    const { inside, outside } = parts(html);
    // The section that rendered straight away is in the copy.
    expect(inside).toContain('<section id="inline"><h1>Inline heading</h1></section>');
    // The suspended ones are nowhere in the document: not in the copy, not streamed later.
    expect(html).not.toContain("LAZY CONTENT");
    expect(html).not.toContain("USE CONTENT");
    expect(html).not.toContain("/x.png");
    // No late segment, no boundary-completion script, no second wrapper.
    expect(html).not.toMatch(/id="S:/);
    expect(html).not.toContain("$RC");
    expect(html).not.toContain("<template");
    expect(html.match(/<\/noscript/gi)?.length).toBe(1);
    expect(outside).not.toContain("<section");
    expect(outside).toContain('<footer id="after">after</footer>');
  });

  it("keeps a section's own Suspense boundary inside the copy: fallback only, nothing streamed", async () => {
    const late = new Promise<string>((resolve) => setTimeout(() => resolve("NESTED LATE CONTENT"), 20));
    const { html } = await streamToEnd(page(h(NestedSuspenseSection, { key: "a", promise: late })));
    await late;

    const { inside, outside } = parts(html);
    expect(inside).toContain("<h2>Nested heading</h2>");
    expect(inside).toContain("nested fallback");
    expect(html).not.toContain("NESTED LATE CONTENT");
    expect(html).not.toMatch(/id="S:/);
    expect(html).not.toContain("$RC");
    expect(outside).not.toContain("<section");
  });

  it("leaves out a section that throws without failing the response or the other sections", async () => {
    const { html, errors } = await streamToEnd(
      page(
        h("section", { key: "a", id: "first" }, "First"),
        h(Boom, { key: "b" }),
        h("section", { key: "c", id: "last" }, "Last"),
      ),
    );
    const { inside, outside } = parts(html);
    expect(errors).toEqual([]);
    expect(inside).toContain('<section id="first">First</section>');
    expect(inside).toContain('<section id="last">Last</section>');
    expect(outside).toContain("Loading page content...");
    expect(outside).not.toContain("<section");
  });

  it("drops a section whose finished HTML would close the <noscript> early, keeps its neighbours", async () => {
    // The data never says "</noscript" in one piece; only the rendered output does.
    const breakout = h("section", {
      key: "b",
      id: "raw",
      dangerouslySetInnerHTML: { __html: ["<p>raw</p><", "/NoScript ><img src=/live.png><script>alert(1)</script>"].join("") },
    });
    const ownNoscript = h("section", { key: "c", id: "own" }, h("noscript", null, "fallback text"));
    const { html } = await streamToEnd(
      page(h("section", { key: "a", id: "first" }, "First"), breakout, ownNoscript, h("section", { key: "d", id: "last" }, "Last")),
    );
    const { inside, outside } = parts(html);
    expect(inside).toContain('<section id="first">First</section>');
    expect(inside).toContain('<section id="last">Last</section>');
    expect(html).not.toContain("live.png");
    expect(html).not.toContain("alert(1)");
    expect(html).not.toContain('id="raw"');
    expect(html).not.toContain('id="own"');
    expect(html.match(/<\/noscript/gi)?.length).toBe(1);
    expect(outside).not.toContain("<section");
  });

  it("keeps escaped text that merely mentions the tag", async () => {
    const { html } = await streamToEnd(page(h("section", { key: "a", id: "text" }, "write </noscript> to end it")));
    const { inside } = parts(html);
    expect(inside).toContain('<section id="text">write &lt;/noscript&gt; to end it</section>');
    expect(html.match(/<\/noscript/gi)?.length).toBe(1);
  });
});
