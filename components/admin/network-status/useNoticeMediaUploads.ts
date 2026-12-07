"use client";

/**
 * The photos being added to one status message: the queue (noticeMediaQueue.ts)
 * wired to the browser. Uploads start as soon as a file is chosen, one at a time.
 *
 * ASSUMPTIONS:
 * 1. One instance belongs to one message box at a time; `reset` is called when
 *    the box opens (with the photos the message already has) and when it closes.
 *
 * FAILURE MODES:
 * - A row is removed, the box is reset, or the component unmounts while its
 *   photo is uploading → the request is cancelled; its late answer is ignored by
 *   the reducer. A photo the server had already stored is never posted and is
 *   cleaned up by the server after 24 hours.
 * - The browser goes offline → nothing new is started until it is back online.
 *   An upload cut off mid-way becomes a failed row with Retry.
 * - Local preview addresses (object URLs) are released as soon as no row shows
 *   them, and all of them on unmount.
 */

import { useCallback, useEffect, useMemo, useReducer, useRef, useSyncExternalStore } from "react";
import { uploadNoticeMedia } from "./noticeMediaClient";
import {
  EMPTY_QUEUE, nextQueued, pendingCount, queueMediaIdsField, queueReducer, slotsLeft, unpostedCount,
  type PhotoItem, type PhotoQueue, type QueueAction,
} from "./noticeMediaQueue";
import { networkError, precheckFile } from "./noticeMediaRules";

export interface NoticeMediaUploads {
  items: ReadonlyArray<PhotoItem<File>>;
  /** A message about the whole list (the limit was reached), or null. */
  notice: string | null;
  /** Photos not uploaded yet. The message must not be sent while this is above 0. */
  pending: number;
  /** How many more photos can be added. */
  slotsLeft: number;
  online: boolean;
  /**
   * To spread into the write request: `{ mediaIds }` in the order shown when the
   * photos differ from what the message had WHEN THE BOX OPENED, otherwise `{}`.
   */
  mediaField: { mediaIds?: string[] };
  /** Photos added in this box that are lost if it closes without posting. */
  unposted: number;
  addFiles: (files: readonly File[]) => void;
  remove: (key: string) => void;
  retry: (key: string) => void;
  /** Start again: cancel what is running and show only these photos (the ones already on the message). */
  reset: (existingIds?: readonly string[]) => void;
}

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}
const readOnline = () => navigator.onLine;
const assumeOnline = () => true;

function cancelUpload(running: Map<string, AbortController>, key: string): void {
  running.get(key)?.abort();
  running.delete(key);
}

const reducer = (queue: PhotoQueue<File>, action: QueueAction<File>) => queueReducer(queue, action);

export function useNoticeMediaUploads(): NoticeMediaUploads {
  const [queue, dispatch] = useReducer(reducer, EMPTY_QUEUE as PhotoQueue<File>);
  const online = useSyncExternalStore(subscribeOnline, readOnline, assumeOnline);
  const nextKey = useRef(0);
  const controllers = useRef(new Map<string, AbortController>());
  const previews = useRef(new Set<string>());

  // Start the next photo when none is uploading. The reducer refuses a second
  // "start", and a key is only ever started once per time it is queued.
  useEffect(() => {
    if (!online) return;
    const next = nextQueued(queue);
    if (next === null || next.file === null || controllers.current.has(next.key)) return;
    const { key, file } = next;
    const controller = new AbortController();
    controllers.current.set(key, controller);
    dispatch({ type: "start", key });
    uploadNoticeMedia(file, (percent) => dispatch({ type: "progress", key, percent }), controller.signal)
      .then((result) => {
        if (controllers.current.get(key) === controller) controllers.current.delete(key);
        if (result.ok) dispatch({ type: "uploaded", key, mediaId: result.mediaId });
        else if (result.aborted !== true) dispatch({ type: "failed", key, message: result.message, retryable: result.retryable });
      })
      .catch(() => {
        // Not expected (the upload resolves), but a row must never stay "uploading": it would hold up every photo after it.
        if (controllers.current.get(key) === controller) controllers.current.delete(key);
        dispatch({ type: "failed", key, ...networkError(true) });
      });
  }, [queue, online]);

  // Release previews no row shows any more.
  useEffect(() => {
    for (const url of [...previews.current]) {
      if (!queue.items.some((item) => item.preview === url)) {
        URL.revokeObjectURL(url);
        previews.current.delete(url);
      }
    }
  }, [queue.items]);

  useEffect(() => {
    const running = controllers.current;
    const shown = previews.current;
    return () => {
      for (const controller of running.values()) controller.abort();
      running.clear();
      for (const url of shown) URL.revokeObjectURL(url);
      shown.clear();
    };
  }, []);

  const addFiles = useCallback((files: readonly File[]) => {
    if (files.length === 0) return;
    dispatch({
      type: "add",
      files: files.map((file) => {
        nextKey.current += 1;
        // Only a file that will be tried gets a preview; a preview the queue does not keep is released by the effect above.
        const preview = precheckFile(file) === null ? URL.createObjectURL(file) : null;
        if (preview !== null) previews.current.add(preview);
        return { key: `upload:${nextKey.current}`, file, preview };
      }),
    });
  }, []);

  const remove = useCallback((key: string) => {
    cancelUpload(controllers.current, key);
    dispatch({ type: "remove", key });
  }, []);
  const retry = useCallback((key: string) => dispatch({ type: "retry", key }), []);
  const reset = useCallback((existingIds: readonly string[] = []) => {
    for (const key of [...controllers.current.keys()]) cancelUpload(controllers.current, key);
    dispatch({ type: "reset", existingIds });
  }, []);

  return useMemo(
    () => ({
      items: queue.items,
      notice: queue.notice,
      pending: pendingCount(queue),
      slotsLeft: slotsLeft(queue),
      online,
      mediaField: queueMediaIdsField(queue),
      unposted: unpostedCount(queue),
      addFiles,
      remove,
      retry,
      reset,
    }),
    [queue, online, addFiles, remove, retry, reset],
  );
}
