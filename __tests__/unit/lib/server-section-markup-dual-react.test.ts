import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import NodeModule, { createRequire } from "node:module";
import { Writable } from "node:stream";
import * as ReactNs from "react";
import { createElement as h, use, useId, useState, type ReactNode } from "react";
import { preconnect, preinit, preload } from "react-dom";
import ServerSectionMarkup from "@/components/sections/ServerSectionMarkup";
import HeroCarousel from "@/components/sections/HeroCarousel";
import CTAFooter from "@/components/sections/CTAFooter";
import { resolveCtaDesign } from "@/lib/cta-design";

/**
 * ServerSectionMarkup with TWO COPIES OF REACT — the arrangement the production build has.
 *
 * In the real (Turbopack) server bundle, `require("react-dom/server")` inside
 * ServerSectionMarkup is bundled with its OWN copy of react / react-dom, while the
 * section components (and ServerSectionMarkup itself) use Next's vendored React. So the
 * nested `renderToStaticMarkup` call runs on copy B, but every hook and every react-dom
 * resource hint a section calls belongs to copy A — and copy A, at that moment, is in
 * the middle of the OUTER page render. The other ServerSectionMarkup tests use a single
 * copy of React and therefore never exercise this.
 *
 * HOW THE TWO COPIES ARE MADE HERE:
 * - Copy A = the ordinary `react` / `react-dom` every component in this file imports.
 * - Copy B = a second evaluation of react, react-dom and scheduler, obtained by clearing
 *   those packages from Node's module cache and requiring `react-dom/server` again.
 * - Copy A is then put back in the cache for everything EXCEPT the `react-dom/server`
 *   entry, which is pointed at copy B. That is the one module the component `require`s
 *   at render time, so the component gets B's renderer while the outer render below
 *   uses A's renderer (held by reference).
 * The first test proves the copies are distinct and that the component really used B.
 *
 * NOT REPRODUCED: the production build runs React's production bundles; vitest compiles
 * JSX with the development runtime, so both copies here are React's development builds.
 */

type ServerApi = typeof import("react-dom/server");
type CacheEntry = { exports: unknown };

const nodeRequire = createRequire(import.meta.url);
const moduleCache = (NodeModule as unknown as { _cache: Record<string, CacheEntry> })._cache;
const isReactFile = (file: string) => /node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(file);
const serverKey = nodeRequire.resolve("react-dom/server");

let reactA: typeof import("react");
let serverA: ServerApi;
let reactB: typeof import("react");
let serverB: ServerApi;
let domB: typeof import("react-dom");
let entryA: CacheEntry;
let entryB: CacheEntry;

beforeAll(() => {
  // Copy A: whatever is (or becomes) the cached instance — the one the imports above use.
  reactA = nodeRequire("react");
  serverA = nodeRequire("react-dom/server");
  nodeRequire("react-dom");
  entryA = moduleCache[serverKey];
  const savedA = Object.entries(moduleCache).filter(([file]) => isReactFile(file));

  // Copy B: evaluate the packages again from scratch.
  for (const [file] of savedA) delete moduleCache[file];
  serverB = nodeRequire("react-dom/server");
  reactB = nodeRequire("react");
  domB = nodeRequire("react-dom");
  entryB = moduleCache[serverKey];

  // Put copy A back for everything, then hand ONLY the server renderer of copy B to the component.
  for (const file of Object.keys(moduleCache)) if (isReactFile(file)) delete moduleCache[file];
  for (const [file, entry] of savedA) moduleCache[file] = entry;
  moduleCache[serverKey] = entryB;
});

afterAll(() => {
  moduleCache[serverKey] = entryA;
});

afterEach(() => {
  vi.restoreAllMocks();
  moduleCache[serverKey] = entryB;
});

/** The outer page render: copy A's streaming renderer, read to the very end. */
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
    const stream = serverA.renderToPipeableStream(tree, {
      onAllReady() {
        stream.pipe(sink);
      },
      onShellError: reject,
      onError(error) {
        errors.push(error);
      },
    });
  });
}

/** A sibling AFTER the wrapper that uses hooks, to show the outer render's state survived. */
function After() {
  const [text] = useState("after-ok");
  const id = useId();
  return h("footer", { id: "after", "data-uid": id }, text);
}

function page(...sections: ReactNode[]) {
  return h(
    "html",
    null,
    h("head", null),
    h(
      "body",
      null,
      h("div", { id: "spinner" }, "Loading page content..."),
      h(ServerSectionMarkup, null, ...sections),
      h(After),
    ),
  );
}

/** Splits the document at the copy's wrapper. */
function parts(html: string) {
  const open = html.indexOf("<noscript");
  const close = html.indexOf("</noscript>");
  expect(open).toBeGreaterThan(-1);
  expect(close).toBeGreaterThan(open);
  return {
    inside: html.slice(open, close),
    before: html.slice(0, open),
    after: html.slice(close + "</noscript>".length),
  };
}

function expectNothingStreamedLate(html: string) {
  expect(html).not.toMatch(/id="S:/);
  expect(html).not.toContain("$RC");
  expect(html).not.toContain("<template");
  expect(html.match(/<\/noscript/gi)?.length).toBe(1);
}

/** A section with ordinary hooks (served, in this arrangement, by the outer render). */
function HookSection({ name }: { name: string }) {
  const [state] = useState(`state-${name}`);
  const id = useId();
  return h("section", { id: `hook-${name}`, "data-uid": id }, h("h2", null, state));
}
function Boom(): never {
  throw new Error("window is not defined");
}
function UseSection({ promise }: { promise: Promise<string> }) {
  return h("section", { id: "use" }, use(promise));
}

const HAZARD_STYLE = "https://hazard.example/unguarded.css";
const HAZARD_FONT = "https://hazard.example/unguarded.woff2";
const HAZARD_ORIGIN = "https://hazard-origin.example";
/** What a renderer must NOT do: resource hints during render with no `typeof window` guard. */
function UnguardedHintSection() {
  preconnect(HAZARD_ORIGIN);
  preinit(HAZARD_STYLE, { as: "style", precedence: "default" });
  preload(HAZARD_FONT, { as: "font", crossOrigin: "anonymous" });
  return h("section", { id: "hinting" }, "Hinting section body");
}

const heroSection = {
  id: "hero-1",
  type: "HERO",
  enabled: true,
  order: 0,
  content: {
    slides: [
      {
        id: "s1",
        type: "color",
        src: "",
        overlay: {
          heading: { text: "Server heading", fontFamily: "'Poppins', sans-serif", fontSize: 48, fontWeight: 700, color: "#ffffff" },
          subheading: { text: "Server subheading", fontFamily: "'Lora', serif", fontSize: 20, fontWeight: 400, color: "#ffffff" },
          buttons: [],
          position: "center",
          spacing: { betweenHeadingSubheading: 16, betweenSubheadingButtons: 24 },
        },
      },
    ],
  },
};
const ctaDesign = { headingFont: "'Poppins', sans-serif", bodyFont: "'Lora', serif" };

describe("ServerSectionMarkup with two copies of React (the production arrangement)", () => {
  it("really runs on two distinct React instances, and the component uses the second one", async () => {
    // The components' React is copy A …
    expect(ReactNs.useState).toBe(reactA.useState);
    expect(nodeRequire("react")).toBe(reactA);
    // … copy B is a different evaluation of every package …
    expect(reactB).not.toBe(reactA);
    expect(reactB.useState).not.toBe(reactA.useState);
    expect(reactB.createElement).not.toBe(reactA.createElement);
    expect(serverB).not.toBe(serverA);
    expect(serverB.renderToStaticMarkup).not.toBe(serverA.renderToStaticMarkup);
    expect(domB.preinit).not.toBe(preinit);
    // … and the module the component requires at render time is B's.
    expect(nodeRequire("react-dom/server")).toBe(serverB);

    const innerB = vi.spyOn(serverB, "renderToStaticMarkup");
    const innerA = vi.spyOn(serverA, "renderToStaticMarkup");
    const { html } = await streamToEnd(page(h(HookSection, { key: "a", name: "one" })));
    expect(innerB).toHaveBeenCalledTimes(1);
    expect(innerA).not.toHaveBeenCalled();
    expect(html).toContain("state-one");
  });

  it("completes the outer render with the sections inside the <noscript> only", async () => {
    const { html, errors } = await streamToEnd(
      page(
        h(HookSection, { key: "a", name: "one" }),
        h("section", { key: "b", id: "plain" }, h("h1", null, "Plain heading"), h("a", { href: "/contact" }, "Contact")),
        h(HookSection, { key: "c", name: "two" }),
      ),
    );
    const { inside, before, after } = parts(html);
    expect(errors).toEqual([]);
    expect(inside).toContain("<h2>state-one</h2>");
    expect(inside).toContain('<section id="plain"><h1>Plain heading</h1><a href="/contact">Contact</a></section>');
    expect(inside).toContain("<h2>state-two</h2>");
    for (const outside of [before, after]) {
      expect(outside).not.toContain("<section");
      expect(outside).not.toContain("state-");
      expect(outside).not.toContain("Plain heading");
    }
    expectNothingStreamedLate(html);
    // The sibling after the wrapper rendered, hooks and all, and the document closed properly.
    expect(after).toMatch(/^<footer id="after" data-uid="[^"]+">after-ok<\/footer>/);
    expect(html).toMatch(/<\/body><\/html>$/);
  });

  it("real HeroCarousel and CTAFooter with web fonts add no Google Fonts link anywhere in the document", async () => {
    // The CTA design really resolves to web fonts, so its hint code path has something to request.
    expect(
      resolveCtaDesign(ctaDesign, { background: "blue", hasBgImage: false, style: "contact-form", hasFormHint: false }).fonts,
    ).toEqual(["Poppins", "Lora"]);

    const { html } = await streamToEnd(
      page(
        h(HeroCarousel, { key: "hero", section: heroSection as never }),
        h(CTAFooter, {
          key: "cta",
          heading: "Talk to us today",
          subheading: "We reply within one business day",
          background: "blue",
          style: "contact-form",
          design: ctaDesign,
        }),
      ),
    );
    const { inside, before, after } = parts(html);
    // Both real renderers ran with their fonts and are in the copy.
    expect(inside).toContain("Server heading");
    expect(inside).toContain("Poppins");
    expect(inside).toContain("Talk to us today");
    // No font host anywhere: not hoisted into <head>, not in the body, not in the copy.
    expect(html).not.toContain("fonts.googleapis.com");
    expect(html).not.toContain("fonts.gstatic.com");
    expect(html).not.toMatch(/rel="stylesheet"/);
    expect(html).not.toMatch(/rel="preconnect"/);
    expect(html).not.toMatch(/rel="preload"/);
    expect(before).not.toContain("<link");
    expect(after).not.toContain("<link");
    expectNothingStreamedLate(html);
    expect(after).toContain("after-ok");
  });

  /**
   * KNOWN LIMITATION, pinned on purpose — this test passing is NOT a good thing in itself.
   *
   * A section that calls a react-dom resource hint while rendering, with no guard, does
   * not keep that hint inside the copy's string: the call belongs to the components'
   * react-dom (copy A), whose hint handler looks for the render in progress and finds
   * the OUTER page render. So the <link>s land in the real page's <head> for every
   * visitor — a render-blocking stylesheet included — which is exactly what the copy
   * must never cause.
   *
   * ServerSectionMarkup cannot prevent this. The rule that does:
   *     if (typeof window !== "undefined") { preconnect(...); preinit(...); }
   * (see the font hints in HeroCarousel.tsx and CTAFooter.tsx), enforced for the section
   * tree by __tests__/unit/lib/section-resource-hints-guard.test.ts.
   *
   * If React ever changes so that this stops leaking, this test fails: update it and the
   * ASSUMPTIONS in ServerSectionMarkup.tsx together.
   */
  it("KNOWN LIMITATION: an unguarded preinit/preload/preconnect in a section leaks into the real page <head>", async () => {
    const { html, errors } = await streamToEnd(page(h(UnguardedHintSection, { key: "a" })));
    const { inside, before, after } = parts(html);
    expect(errors).toEqual([]);
    // The section's markup is where it belongs …
    expect(inside).toContain('<section id="hinting">Hinting section body</section>');
    // … but none of its hints stayed with it …
    expect(inside).not.toContain("hazard");
    expect(after).not.toContain("hazard");
    // … they were all hoisted into the outer document's <head>.
    const head = before.slice(before.indexOf("<head>"), before.indexOf("</head>"));
    expect(head).toContain(`<link rel="preconnect" href="${HAZARD_ORIGIN}"/>`);
    expect(head).toContain(`<link rel="preload" href="${HAZARD_FONT}" as="font" crossorigin=""/>`);
    expect(head).toContain(`<link rel="stylesheet" href="${HAZARD_STYLE}" data-precedence="default"/>`);
    // The rest of the page is still intact.
    expectNothingStreamedLate(html);
    expect(after).toContain("after-ok");
  });

  it("KNOWN LIMITATION: the same unguarded hints leak with a single copy of React too, so the guard rule does not depend on the build", async () => {
    moduleCache[serverKey] = entryA; // the component now gets copy A's renderer (restored after each test)
    const innerA = vi.spyOn(serverA, "renderToStaticMarkup");
    const { html } = await streamToEnd(page(h(UnguardedHintSection, { key: "a" })));
    expect(innerA).toHaveBeenCalledTimes(1);
    const { inside, before } = parts(html);
    expect(inside).not.toContain("hazard");
    expect(before).toContain(`<link rel="stylesheet" href="${HAZARD_STYLE}" data-precedence="default"/>`);
    expect(before).toContain(`<link rel="preconnect" href="${HAZARD_ORIGIN}"/>`);
    expect(before).toContain(`<link rel="preload" href="${HAZARD_FONT}" as="font" crossorigin=""/>`);
  });

  it("KNOWN BEHAVIOUR: sections' hooks are served by the outer render (outer context is visible, identifierPrefix is not honoured)", async () => {
    const Ctx = ReactNs.createContext("default-value");
    function ContextSection() {
      return h("section", { id: "ctx", "data-uid": useId() }, ReactNs.useContext(Ctx));
    }
    const { html, errors } = await streamToEnd(
      h(Ctx.Provider, { value: "outer-value" }, page(h(ContextSection, { key: "a" }))),
    );
    const { inside, after } = parts(html);
    expect(errors).toEqual([]);
    // Context provided ABOVE the wrapper reaches the section in the copy.
    expect(inside).toContain(">outer-value</section>");
    expect(inside).not.toContain("default-value");
    // useId comes from the outer render: the `ssr0-` prefix passed to the nested render is not used.
    expect(inside).toMatch(/data-uid="[^"]+"/);
    expect(inside).not.toContain("ssr0-");
    expect(after).toContain("after-ok");
  });

  it("leaves out a section that throws and one that suspends, without disturbing the other sections or the page", async () => {
    const late = new Promise<string>((resolve) => setTimeout(() => resolve("USE CONTENT"), 20));
    const { html, errors } = await streamToEnd(
      page(
        h(HookSection, { key: "a", name: "first" }),
        h(Boom, { key: "b" }),
        h(UseSection, { key: "c", promise: late }),
        h(HookSection, { key: "d", name: "last" }),
      ),
    );
    await late;
    const { inside, before, after } = parts(html);
    // Neither failure reached the outer render.
    expect(errors).toEqual([]);
    // The healthy sections on either side are in the copy, complete.
    expect(inside).toMatch(/<section id="hook-first" data-uid="[^"]+"><h2>state-first<\/h2><\/section>/);
    expect(inside).toMatch(/<section id="hook-last" data-uid="[^"]+"><h2>state-last<\/h2><\/section>/);
    // The failed ones are nowhere in the document, now or later.
    expect(html).not.toContain("window is not defined");
    expect(html).not.toContain("USE CONTENT");
    expect(html).not.toContain('id="use"');
    expectNothingStreamedLate(html);
    expect(before).not.toContain("<section");
    expect(after).not.toContain("<section");
    // The sibling after the wrapper (with its own hooks) and the end of the document are intact.
    expect(after).toMatch(/^<footer id="after" data-uid="[^"]+">after-ok<\/footer><\/body><\/html>$/);
  });
});
