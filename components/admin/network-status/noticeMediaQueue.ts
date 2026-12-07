/**
 * Photos on a status message, admin side: the list of photos being added to one
 * message, as a reducer. Pure; the hook (useNoticeMediaUploads.ts) feeds it.
 *
 * INVARIANTS:
 * 1. At most MAX_MEDIA_PER_ENTRY rows can still end up on the message (rows that
 *    are queued, uploading or ready). Failed rows take no place.
 * 2. At most one row is "uploading" (the server allows one upload per person).
 * 3. Only "ready" rows have a mediaId, and only those are sent (queueMediaIds),
 *    in the order shown.
 * 4. `baseline` is the photos the message had when its box OPENED (reset). What
 *    is sent is decided against that (queueMediaIdsField), never against the
 *    message as it is later: the list is reloaded in the background, and a
 *    change made by someone else must neither be undone nor refused by a save
 *    that did not touch photos.
 * 5. State is never mutated. An action that changes nothing returns the SAME
 *    object, so a late answer for a removed row causes no re-render.
 */

import { MAX_MEDIA_PER_ENTRY } from "@/lib/status-notices-media-model";
import { LIMIT_REACHED_MESSAGE, mediaIdsField, precheckFile, type UploadSource } from "./noticeMediaRules";

export type PhotoStatus = "queued" | "uploading" | "ready" | "failed";

export interface PhotoItem<F extends UploadSource = UploadSource> {
  key: string;
  /** The file's name; "" for a photo that was already on the message. */
  name: string;
  /** Bytes of the chosen file; null for a photo that was already on the message. */
  size: number | null;
  status: PhotoStatus;
  /** 0 to 100, while uploading. */
  progress: number;
  mediaId: string | null;
  /** True for a photo the message already had when editing started. */
  existing: boolean;
  error: string | null;
  retryable: boolean;
  /** Kept while the row can still be (re)sent. */
  file: F | null;
  /** A local preview address (object URL) until the server has the photo. */
  preview: string | null;
}

export interface PhotoQueue<F extends UploadSource = UploadSource> {
  items: ReadonlyArray<PhotoItem<F>>;
  /** A message about the whole list (the limit was reached), or null. */
  notice: string | null;
  /** Ids of the photos the message had when its box opened, in order. [] for a new message. */
  baseline: readonly string[];
}

export type QueueAction<F extends UploadSource = UploadSource> =
  | { type: "reset"; existingIds: readonly string[] }
  | { type: "add"; files: ReadonlyArray<{ key: string; file: F; preview: string | null }> }
  | { type: "start"; key: string }
  | { type: "progress"; key: string; percent: number }
  | { type: "uploaded"; key: string; mediaId: string }
  | { type: "failed"; key: string; message: string; retryable: boolean }
  | { type: "retry"; key: string }
  | { type: "remove"; key: string };

export const EMPTY_QUEUE: PhotoQueue<never> = { items: [], notice: null, baseline: [] };

const takesSlot = (item: PhotoItem): boolean => item.status !== "failed";
const isPending = (item: PhotoItem): boolean => item.status === "queued" || item.status === "uploading";

/** How many more photos this message can take. */
export function slotsLeft(queue: PhotoQueue): number {
  return Math.max(0, MAX_MEDIA_PER_ENTRY - queue.items.filter(takesSlot).length);
}

/** Rows not yet uploaded. The message cannot be sent while this is above 0. */
export function pendingCount(queue: PhotoQueue): number {
  return queue.items.filter(isPending).length;
}

/** The ids to send, in the order shown. */
export function queueMediaIds(queue: PhotoQueue): string[] {
  return queue.items.flatMap((item) => (item.status === "ready" && item.mediaId !== null ? [item.mediaId] : []));
}

/**
 * The `mediaIds` part of the write request for this box, to spread into its
 * body: nothing when the photos are as they were when the box opened.
 */
export function queueMediaIdsField(queue: PhotoQueue): { mediaIds?: string[] } {
  return mediaIdsField(queue.baseline, queueMediaIds(queue));
}

/** Photos added in this box (uploaded or on their way) that are lost if it closes without posting. */
export function unpostedCount(queue: PhotoQueue): number {
  return queue.items.filter((item) => !item.existing && item.status !== "failed").length;
}

/** The row to upload next, or null while one is uploading or none waits. */
export function nextQueued<F extends UploadSource>(queue: PhotoQueue<F>): PhotoItem<F> | null {
  if (queue.items.some((item) => item.status === "uploading")) return null;
  return queue.items.find((item) => item.status === "queued") ?? null;
}

const existingKey = (id: string) => `existing:${id}`;

/** The photos a message already has, as the box treats them: no repeats, at most MAX_MEDIA_PER_ENTRY. */
function normaliseExisting(ids: readonly string[]): string[] {
  return [...new Set(ids)].slice(0, MAX_MEDIA_PER_ENTRY);
}

function existingItems(ids: readonly string[]): PhotoItem<never>[] {
  return ids.map((id) => ({
    key: existingKey(id), name: "", size: null, status: "ready", progress: 100, mediaId: id, existing: true, error: null, retryable: false, file: null, preview: null,
  }));
}

/** Refused rows (wrong type, too large) are only a message: keep the newest few so the list stays short. */
function dropOldRefusals<F extends UploadSource>(items: ReadonlyArray<PhotoItem<F>>): PhotoItem<F>[] {
  const refused = items.filter((item) => item.status === "failed" && !item.retryable);
  const drop = new Set(refused.slice(0, Math.max(0, refused.length - MAX_MEDIA_PER_ENTRY)).map((item) => item.key));
  return items.filter((item) => !drop.has(item.key));
}

function addFiles<F extends UploadSource>(queue: PhotoQueue<F>, files: ReadonlyArray<{ key: string; file: F; preview: string | null }>): PhotoQueue<F> {
  let free = slotsLeft(queue);
  let overflow = false;
  const added: PhotoItem<F>[] = [];
  for (const { key, file, preview } of files) {
    const base = { key, name: file.name, size: Number.isFinite(file.size) ? file.size : null, progress: 0, mediaId: null, existing: false };
    const problem = precheckFile(file);
    if (problem !== null) {
      added.push({ ...base, status: "failed", error: problem, retryable: false, file: null, preview: null });
    } else if (free > 0) {
      free -= 1;
      added.push({ ...base, status: "queued", error: null, retryable: false, file, preview });
    } else {
      overflow = true;
    }
  }
  if (added.length === 0 && !overflow) return queue;
  return { ...queue, items: dropOldRefusals([...queue.items, ...added]), notice: overflow ? LIMIT_REACHED_MESSAGE : null };
}

/** Change the row with this key when `when` holds for it; otherwise the same queue object. */
function patch<F extends UploadSource>(queue: PhotoQueue<F>, key: string, when: (item: PhotoItem<F>) => boolean, change: (item: PhotoItem<F>) => PhotoItem<F>): PhotoQueue<F> {
  const found = queue.items.find((item) => item.key === key);
  if (found === undefined || !when(found)) return queue;
  return { ...queue, items: queue.items.map((item) => (item === found ? change(item) : item)) };
}

export function queueReducer<F extends UploadSource>(queue: PhotoQueue<F>, action: QueueAction<F>): PhotoQueue<F> {
  switch (action.type) {
    case "reset": {
      const baseline = normaliseExisting(action.existingIds);
      return { items: existingItems(baseline), notice: null, baseline };
    }
    case "add":
      return addFiles(queue, action.files);
    case "start":
      if (queue.items.some((item) => item.status === "uploading")) return queue;
      return patch(queue, action.key, (item) => item.status === "queued", (item) => ({ ...item, status: "uploading", progress: 0 }));
    case "progress": {
      const percent = Math.min(100, Math.max(0, Math.round(action.percent)));
      return patch(queue, action.key, (item) => item.status === "uploading" && item.progress !== percent, (item) => ({ ...item, progress: percent }));
    }
    case "uploaded":
      return patch(queue, action.key, (item) => item.status === "uploading", (item) => ({
        ...item, status: "ready", progress: 100, mediaId: action.mediaId, error: null, retryable: false, file: null, preview: null,
      }));
    case "failed":
      return patch(queue, action.key, (item) => item.status === "uploading", (item) => ({
        ...item, status: "failed", error: action.message, retryable: action.retryable, file: action.retryable ? item.file : null,
      }));
    case "retry": {
      const found = queue.items.find((item) => item.key === action.key);
      if (found === undefined || found.status !== "failed" || !found.retryable || found.file === null) return queue;
      if (slotsLeft(queue) === 0) return queue.notice === LIMIT_REACHED_MESSAGE ? queue : { ...queue, notice: LIMIT_REACHED_MESSAGE };
      return patch(queue, action.key, () => true, (item) => ({ ...item, status: "queued", progress: 0, error: null }));
    }
    case "remove":
      if (!queue.items.some((item) => item.key === action.key)) return queue;
      return { ...queue, items: queue.items.filter((item) => item.key !== action.key), notice: null };
  }
}
