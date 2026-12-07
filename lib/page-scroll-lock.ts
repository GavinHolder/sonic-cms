/**
 * Stops the page behind an overlay from scrolling, and puts it back.
 *
 * Public pages scroll inside #snap-container (components/layout/ClientLayout.tsx)
 * and the body never scrolls there (app/globals.css), so the container is what
 * is locked. The body is locked only on a page without that container.
 *
 * Why not always the body: `body.style.overflow === "hidden"` is what the
 * website notice bar reads as "the navbar's menu is open" and hides itself for
 * (components/layout/SiteNoticeBanner.tsx). Locking the body on a public page
 * would take the bar away, and move the page under the overlay, every time.
 *
 * FAILURE MODES:
 * - No #snap-container on the page -> the body is locked instead.
 * - Unlock called twice, or after something else locked the page -> a value this
 *   lock did not set is left alone.
 */

interface Styled<K extends string> {
  style: Record<K, string>;
}

export interface ScrollLockDocument {
  body: Styled<"overflow">;
  getElementById(id: string): Styled<"overflowY"> | null;
}

export const PAGE_SCROLL_CONTAINER_ID = "snap-container";

/** Locks page scroll and returns the function that undoes exactly this lock. */
export function lockPageScroll(doc: ScrollLockDocument): () => void {
  const container = doc.getElementById(PAGE_SCROLL_CONTAINER_ID);
  let locked = true;

  if (container !== null) {
    const before = container.style.overflowY;
    container.style.overflowY = "hidden";
    return () => {
      if (!locked) return;
      locked = false;
      if (container.style.overflowY === "hidden") container.style.overflowY = before;
    };
  }

  const body = doc.body;
  const before = body.style.overflow;
  body.style.overflow = "hidden";
  return () => {
    if (!locked) return;
    locked = false;
    if (body.style.overflow === "hidden") body.style.overflow = before;
  };
}
