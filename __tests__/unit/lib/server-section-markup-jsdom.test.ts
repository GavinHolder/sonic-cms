// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { createElement as h, useEffect, useState, act } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import ServerSectionMarkup from "@/components/sections/ServerSectionMarkup";

// React's act() needs this flag in a test environment.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Stand-in for a section renderer that is NOT hydration-safe: its markup depends on
 * where it runs, and it has an effect. If the client ever rendered or hydrated it,
 * the counters below would move and React would report a mismatch.
 */
const calls = { render: 0, effect: 0 };
function UnsafeSection({ id, title }: { id: string; title: string }) {
  calls.render += 1;
  useEffect(() => {
    calls.effect += 1;
  }, []);
  const where = typeof window === "undefined" || (globalThis as { __asServer?: boolean }).__asServer ? "server" : "client";
  return h("section", { id, "data-where": where }, h("h1", null, title));
}
function Boom(): never {
  throw new Error("section failed on the server");
}

/** Same shape as the page components: spinner + markup copy first, real tree after mount. */
function Page({ withServerData }: { withServerData: boolean }) {
  const [loading, setLoading] = useState(true);
  useEffect(() => setLoading(false), []);
  if (loading) {
    return h(
      "div",
      { id: "page" },
      h("p", { id: "spinner" }, "Loading page content..."),
      withServerData
        ? h(
            ServerSectionMarkup,
            null,
            h(UnsafeSection, { key: "a", id: "about", title: "Real heading" }),
            h(Boom, { key: "b" }),
            h(UnsafeSection, { key: "c", id: "contact", title: "Second heading" }),
          )
        : null,
    );
  }
  return h("div", { id: "page" }, h(UnsafeSection, { id: "about", title: "Real heading" }));
}

function serverRender(withServerData: boolean): string {
  const g = globalThis as { __asServer?: boolean };
  g.__asServer = true;
  // A server has no window: the markup copy is only produced there.
  vi.stubGlobal("window", undefined);
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    return renderToString(h(Page, { withServerData }));
  } finally {
    g.__asServer = false;
    spy.mockRestore();
    vi.unstubAllGlobals();
  }
}

describe("ServerSectionMarkup", () => {
  it("puts the sections' real markup in the server HTML, inside <noscript>", () => {
    const html = serverRender(true);
    expect(html).toContain("Loading page content...");
    const inside = html.slice(html.indexOf("<noscript"), html.indexOf("</noscript>"));
    expect(inside).toContain('<section id="about"');
    expect(inside).toContain("<h1>Real heading</h1>");
    expect(inside).toContain("<h1>Second heading</h1>");
  });

  it("leaves out a section that throws on the server instead of failing the render", () => {
    expect(() => serverRender(true)).not.toThrow();
    // The sections before and after the failing one are still present.
    const html = serverRender(true);
    expect(html.match(/<h1>/g)?.length).toBe(2);
  });

  it("renders nothing extra without server data", () => {
    const html = serverRender(false);
    expect(html).not.toContain("noscript");
    expect(html).toBe('<div id="page"><p id="spinner">Loading page content...</p></div>');
  });

  it("hydrates with no mismatch, never runs the copy on the client, then mounts the real tree once", async () => {
    const html = serverRender(true);
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;

    calls.render = 0;
    calls.effect = 0;
    const recoverable: unknown[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, h(Page, { withServerData: true }), {
        onRecoverableError: (e) => recoverable.push(e),
      });
    });

    // No hydration mismatch of any kind, although the copy's markup says "server".
    expect(recoverable).toEqual([]);
    expect(errorSpy).not.toHaveBeenCalled();
    // The copy is gone with the spinner; exactly one live section, rendered by the client.
    expect(container.querySelector("noscript")).toBeNull();
    expect(container.querySelector("#spinner")).toBeNull();
    const live = container.querySelectorAll("section#about");
    expect(live.length).toBe(1);
    expect(live[0].getAttribute("data-where")).toBe("client");
    expect(container.querySelector("#contact")).toBeNull();
    // Only the real tree's section ever rendered/ran its effect on the client.
    expect(calls.effect).toBe(1);

    await act(async () => root?.unmount());
    errorSpy.mockRestore();
    container.remove();
  });

  it("does not render the copy's components on a client-only mount either", async () => {
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    calls.render = 0;
    calls.effect = 0;
    const renderedDuringSpinner: number[] = [];

    function Probe() {
      // Holds the spinner branch open so the copy can be inspected.
      return h(
        "div",
        null,
        h(ServerSectionMarkup, null, h(UnsafeSection, { id: "about", title: "Real heading" })),
      );
    }
    const root = createRoot(container);
    await act(async () => root.render(h(Probe)));
    renderedDuringSpinner.push(calls.render, calls.effect);

    expect(renderedDuringSpinner).toEqual([0, 0]);
    expect(container.querySelector("noscript")?.childNodes.length).toBe(0);
    await act(async () => root.unmount());
    container.remove();
  });
});
