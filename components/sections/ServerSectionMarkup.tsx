"use client";

import { Children, Suspense, createElement, type ReactNode } from "react";
import { noscriptSafeHtml } from "@/lib/ssr-sections";

/**
 * ServerSectionMarkup — carries the server-rendered copy of a page's sections in
 * the initial HTML while the page still shows its loading spinner (SSR_SECTIONS).
 *
 * WHY <noscript>:
 * - Server: the sections' markup is in the HTML, so a reader that does not run
 *   JavaScript gets the page's headings, text and links.
 * - Browser with JavaScript: the HTML parser keeps <noscript> content as inert
 *   text. No elements exist, so there are no duplicate ids, no layout or scroll
 *   height, no images/videos/iframes loading, no scripts or styles applying, and
 *   nothing for the navbar or scroll code to find.
 * - On the client this component renders an empty <noscript>: the section
 *   components never run here (no effects, observers, animations or fetches, and
 *   no hydration comparison against renderers that size themselves from the window).
 *
 * WHY A FINISHED STRING (and not React children inside the <noscript>):
 * The page's own render is a streaming render. If a section were part of it and
 * suspended, React would send that section's markup later, at the end of the
 * document, OUTSIDE the <noscript>, as live DOM. So each section is rendered here
 * to a complete HTML string by a separate, synchronous render (which cannot stream:
 * a suspended part is simply left out) and only that string is placed inside the
 * <noscript>. The page's render sees one element with text in it, nothing that can
 * suspend, so nothing can be sent outside the wrapper.
 *
 * ASSUMPTIONS:
 * 1. The sections do not read React context from above this component (router,
 *    providers): the separate render does not carry it. A section that needs it
 *    throws and is left out of the copy; the live page is unaffected.
 * 2. Resource hints a section requests while rendering (react-dom preinit/preload)
 *    are not guaranteed to stay in the string, so renderers must not request them
 *    on the server (see the font hints in HeroCarousel / CTAFooter).
 *
 * FAILURE MODES:
 * - A section throws or suspends on the server → that section is absent from the copy.
 * - A section's finished HTML contains "</noscript" → that section is absent
 *   (noscriptSafeHtml), so the wrapper can never be closed early.
 * - The server renderer cannot be loaded → the copy is empty; the page still works.
 *
 * The page component removes this wrapper when it swaps the spinner for the real
 * tree, which mounts fresh exactly as it does without server data.
 */

type StaticRenderer = (element: ReactNode, options?: { identifierPrefix?: string }) => string;

/** react-dom's string renderer, on the server only (never bundled for the browser). */
function loadStaticRenderer(): StaticRenderer | null {
  if (typeof window === "undefined") {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return (require("react-dom/server") as typeof import("react-dom/server")).renderToStaticMarkup;
    } catch {
      return null;
    }
  }
  return null;
}

/** Finished, validated HTML of the copy: "" in a browser, on any failure, or with nothing to show. */
function renderCopyHtml(children: ReactNode): string {
  const renderToStaticMarkup = loadStaticRenderer();
  if (!renderToStaticMarkup) return "";
  return Children.toArray(children)
    .map((child, index) => {
      try {
        // Own Suspense boundary: a section that throws or suspends renders as nothing.
        return noscriptSafeHtml(
          renderToStaticMarkup(createElement(Suspense, { fallback: null }, child), {
            identifierPrefix: `ssr${index}-`,
          }),
        );
      } catch {
        return "";
      }
    })
    .join("");
}

export default function ServerSectionMarkup({ children }: { children: ReactNode }) {
  return (
    <noscript
      data-ssr-sections=""
      // The browser keeps the server's text; the client renders this element empty.
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: renderCopyHtml(children) }}
    />
  );
}
