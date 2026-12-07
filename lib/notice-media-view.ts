/**
 * Photos on a status message: how they are shown. Wording, which tiles show,
 * and which photo the viewer is on.
 *
 * Pure and isomorphic (no DOM, no fetch). THE one place for these rules: the
 * admin thread (components/admin/network-status/NoticeMediaStrip.tsx) and the
 * public status page (app/network-status/NoticeMediaStrip.tsx and
 * NoticeMediaViewer.tsx) both read them from here.
 *
 * INVARIANTS:
 * 1. A photo is numbered by its place among the photos that are SHOWN: a tile
 *    that failed to load is left out, and the rest are counted without a gap.
 * 2. The viewer is either closed (null) or on a photo that is in the list it
 *    was given: viewerReduce and viewerSync never return an index outside it.
 * 3. With one photo there is nothing to step to: keys, swipes and step actions
 *    leave the viewer where it is.
 * 4. A failed photo is asked for again at most ONCE (photosDueRetry): a photo
 *    that was really removed is never requested over and over.
 * 5. A touch gesture that ever had more than one finger down is a zoom, never a
 *    step (touchGestureStart / touchGestureEnd).
 */

import type { StatusCardThread } from "@/lib/network-status";
import type { PublicNoticeMedia } from "@/lib/status-notices-media-model";

// ── Wording ────────────────────────────────────────────────────────────────

/** There is no caption field, so a photo is described by its place in the message. */
export function photoAlt(index: number, total: number): string {
  return total <= 1 ? "Photo attached to this update" : `Photo ${index + 1} of ${total} attached to this update`;
}

/** The name of the button that opens a photo in the viewer. */
export function openPhotoLabel(index: number, total: number): string {
  return total <= 1 ? "Open photo" : `Open photo ${index + 1} of ${total}`;
}

/** The viewer's counter: "Photo 2 of 4". */
export function photoCounter(index: number, total: number): string {
  return `Photo ${index + 1} of ${Math.max(1, total)}`;
}

export type PhotoLoad = "loading" | "ready" | "failed";

export const PHOTO_LOADING = "Loading photo…";
/** Neutral on purpose: a photo that was removed and a network error look the same from here. */
export const PHOTO_UNAVAILABLE = "This photo could not be loaded.";

/** What a screen reader hears when the viewer moves to a photo, or the photo turns out to be gone. */
export function viewerAnnouncement(index: number, total: number, load: PhotoLoad): string {
  const counter = photoCounter(index, total);
  return load === "failed" ? `${counter}. ${PHOTO_UNAVAILABLE}` : counter;
}

// ── Tiles ──────────────────────────────────────────────────────────────────

/** `before` with `id` added. The same set when it was already there, so nothing re-renders. */
export function withFailedPhoto(before: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return before.has(id) ? before : new Set(before).add(id);
}

/** The photos that are shown: every one whose tile did not fail to load, in order. */
export function visiblePhotos<M extends { id: string }>(media: readonly M[] | undefined, failed: ReadonlySet<string>): M[] {
  return media === undefined ? [] : media.filter((item) => !failed.has(item.id));
}

/**
 * The failed photos that have not had their one automatic retry yet. A tile can
 * fail because the connection dropped for a moment, not only because the photo
 * was removed, so each gets a single second try.
 */
export function photosDueRetry(failed: ReadonlySet<string>, retried: ReadonlySet<string>): string[] {
  return [...failed].filter((id) => !retried.has(id));
}

/** `before` without `ids`. The same set when none of them was in it. */
export function withoutFailedPhotos(before: ReadonlySet<string>, ids: readonly string[]): ReadonlySet<string> {
  if (!ids.some((id) => before.has(id))) return before;
  return new Set([...before].filter((id) => !ids.includes(id)));
}

/**
 * Where focus goes when the viewer goes away: the tile it was opened from while
 * that is still on the page, otherwise the first tile, otherwise nowhere.
 */
export function focusBackTarget<E extends { isConnected: boolean }>(opener: E | undefined, first: E | undefined): E | null {
  if (opener?.isConnected) return opener;
  return first?.isConnected ? first : null;
}

/**
 * True for an <img> the browser has finished with and could not show. An image
 * can fail before the page's scripts are running, and then no error event is
 * ever seen: this is how such a tile is found afterwards. It is a hint, not a
 * verdict (a lazy image may read the same before it has started): the caller
 * restarts the load and waits for a real error event.
 */
export function imageBroken(image: { complete: boolean; naturalWidth: number }): boolean {
  return image.complete && image.naturalWidth === 0;
}

/**
 * The photos of one row of a thread, by the row's place in time order (0 = the
 * first post; see ThreadRow.position in lib/network-status.ts). Undefined when
 * the row has none or does not exist.
 */
export function threadRowMedia(thread: StatusCardThread, position: number): PublicNoticeMedia[] | undefined {
  if (position === 0) return thread.opening.media;
  return Number.isInteger(position) && position > 0 ? thread.updates[position - 1]?.media : undefined;
}

// ── Viewer ─────────────────────────────────────────────────────────────────

/** The photo the viewer is on. `index` is its place in the list of shown photos. */
export interface ViewerAt {
  id: string;
  index: number;
}

export type ViewerAction =
  | { type: "open"; id: string }
  | { type: "step"; delta: 1 | -1 }
  | { type: "close" };

/**
 * `at` made to fit `ids`, the photos shown now. The same photo when it is still
 * there (even if its place changed); the one that took its place when it was
 * removed; closed when no photo is left.
 */
export function viewerSync(at: ViewerAt | null, ids: readonly string[]): ViewerAt | null {
  if (at === null || ids.length === 0) return null;
  const index = ids.indexOf(at.id);
  if (index === at.index) return at;
  if (index !== -1) return { id: at.id, index };
  const next = Math.min(Math.max(0, at.index), ids.length - 1);
  return { id: ids[next], index: next };
}

/** THE one rule for which photo the viewer is on after `action`. `ids` are the photos shown now, in order. */
export function viewerReduce(at: ViewerAt | null, action: ViewerAction, ids: readonly string[]): ViewerAt | null {
  if (action.type === "close") return null;
  if (action.type === "open") {
    const index = ids.indexOf(action.id);
    return index === -1 ? null : { id: action.id, index };
  }
  const from = viewerSync(at, ids);
  if (from === null || ids.length <= 1) return from;
  const index = (from.index + action.delta + ids.length) % ids.length;
  return { id: ids[index], index };
}

/** The step a key asks for in the viewer: 1 (next), -1 (previous) or 0 (not a viewer key). */
export function viewerKeyStep(key: string, total: number): 1 | -1 | 0 {
  if (total <= 1) return 0;
  return key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
}

const SWIPE_MIN_PX = 48;

/**
 * The step a finger movement asks for: left for the next photo, right for the
 * one before. 0 when it was short or more up-and-down than sideways (a scroll).
 */
export function swipeStep(dx: number, dy: number, total: number): 1 | -1 | 0 {
  if (total <= 1 || !Number.isFinite(dx) || !Number.isFinite(dy)) return 0;
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

/** A touch gesture in the viewer, from the first finger down until the last one lifts. */
export interface TouchGesture {
  x: number;
  y: number;
  /** More than one finger was down at some point: a zoom, not a swipe. */
  multi: boolean;
}

interface TouchPoint {
  clientX: number;
  clientY: number;
}

/** The gesture after fingers land. `touches` are all the fingers down now. */
export function touchGestureStart(before: TouchGesture | null, touches: ArrayLike<TouchPoint>): TouchGesture | null {
  if (touches.length === 0) return before;
  if (touches.length > 1) return { x: before?.x ?? touches[0].clientX, y: before?.y ?? touches[0].clientY, multi: true };
  return before ?? { x: touches[0].clientX, y: touches[0].clientY, multi: false };
}

/**
 * The gesture after a finger lifts, and the step it asks for. Nothing is
 * decided while a finger is still down (`remaining` > 0).
 */
export function touchGestureEnd(
  gesture: TouchGesture | null,
  remaining: number,
  end: TouchPoint | undefined,
  total: number,
): { gesture: TouchGesture | null; step: 1 | -1 | 0 } {
  if (gesture !== null && remaining > 0) return { gesture, step: 0 };
  if (gesture === null || gesture.multi || end === undefined) return { gesture: null, step: 0 };
  return { gesture: null, step: swipeStep(end.clientX - gesture.x, end.clientY - gesture.y, total) };
}
