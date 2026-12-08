"use client";

import { Children, Suspense, type ReactNode } from "react";

/**
 * ServerSectionMarkup — carries the server-rendered copy of a page's sections in
 * the initial HTML while the page still shows its loading spinner (SSR_SECTIONS).
 *
 * WHY <noscript>:
 * - Server: React renders the children into the HTML as real markup, so a reader
 *   that does not run JavaScript gets the page's headings, text and links.
 * - Browser with JavaScript: the HTML parser keeps <noscript> content as inert
 *   text. No elements exist, so there are no duplicate ids, no layout or scroll
 *   height, no images/videos/iframes loading, no scripts or styles applying, and
 *   nothing for the navbar or scroll code to find.
 * - React on the client never renders or hydrates the children of <noscript>, so
 *   the section components do not run here: no effects, observers, animations or
 *   fetches, and no hydration comparison against renderers that size themselves
 *   from the window.
 *
 * Each child sits in its own Suspense boundary so a section that throws during the
 * server render is simply left out; it can never turn the response into an error.
 * The page component removes this wrapper when it swaps the spinner for the real
 * tree, which mounts fresh exactly as it does without server data.
 */
export default function ServerSectionMarkup({ children }: { children: ReactNode }) {
  return (
    <noscript data-ssr-sections="">
      {Children.map(children, (child) => (
        <Suspense fallback={null}>{child}</Suspense>
      ))}
    </noscript>
  );
}
