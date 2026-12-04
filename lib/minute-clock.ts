/**
 * A clock that ticks on the minute, shared by every countdown on a page.
 *
 * INVARIANTS:
 * 1. At most ONE timer and ONE visibility listener exist, and only while
 *    something is subscribed. The last unsubscribe clears both.
 * 2. A tick lands on a minute boundary of the wall clock, so every label
 *    changes on the minute and all of them change together.
 * 3. minuteNow() returns the same value until the next tick or refresh
 *    (what useSyncExternalStore needs from a snapshot).
 *
 * FAILURE MODES:
 * - A browser slows the timers of a tab in the background → the reading is
 *   refreshed as soon as the page is visible again.
 * - No `document` (the server, tests) → the visibility refresh is skipped.
 */

const MINUTE_MS = 60_000;

const listeners = new Set<() => void>();
let current: number | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

function refresh(): void {
  current = Date.now();
  listeners.forEach((notify) => notify());
}

function schedule(): void {
  // A few milliseconds past the boundary, so the minute has really changed when the tick lands.
  const wait = MINUTE_MS - (Date.now() % MINUTE_MS) + 5;
  timer = setTimeout(() => {
    refresh();
    schedule();
  }, wait);
}

function onVisibility(): void {
  if (document.visibilityState !== "visible") return;
  if (timer !== null) clearTimeout(timer);
  refresh();
  schedule();
}

/** Start listening. Returns the function that stops it. */
export function subscribeMinute(listener: () => void): () => void {
  if (listeners.size === 0) {
    // Nothing was watching, so the last reading may be old.
    current = Date.now();
    schedule();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
  }
  listeners.add(listener);
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
  };
}

/** The time of the last tick (epoch ms); read fresh the first time. */
export function minuteNow(): number {
  if (current === null) current = Date.now();
  return current;
}
