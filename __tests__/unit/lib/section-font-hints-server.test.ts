import { describe, it, expect } from "vitest";
import { createElement as h, type ReactNode } from "react";
import { renderToPipeableStream } from "react-dom/server";
import { Writable } from "node:stream";
import HeroCarousel from "@/components/sections/HeroCarousel";

/**
 * A hero rendered on the server (the SSR_SECTIONS markup copy) must not put a font
 * stylesheet into the document: react-dom's preinit hoists it into <head>, where it
 * would block first paint for every visitor. The hint is for the browser only.
 */
function streamToEnd(tree: ReactNode): Promise<string> {
  return new Promise((resolve, reject) => {
    let html = "";
    const sink = new Writable({
      write(chunk, _enc, cb) {
        html += chunk.toString();
        cb();
      },
      final(cb) {
        cb();
        resolve(html);
      },
    });
    const stream = renderToPipeableStream(tree, {
      onAllReady() {
        stream.pipe(sink);
      },
      onShellError: reject,
      onError() {
        /* client-only parts bail out on the server; not what this test is about */
      },
    });
  });
}

describe("section font hints on the server", () => {
  it("a hero with a web font emits no font stylesheet or font-host hint in a server render", async () => {
    const section = {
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
    const html = await streamToEnd(
      h("html", null, h("head", null), h("body", null, h(HeroCarousel, { section: section as never }))),
    );
    // The hero itself rendered (so the font code path ran with real families).
    expect(html).toContain("Server heading");
    expect(html).not.toContain("fonts.googleapis.com");
    expect(html).not.toContain("fonts.gstatic.com");
    expect(html).not.toMatch(/rel="stylesheet"/);
  });
});
