"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type TouchEvent } from "react";
import NoticePhoto from "@/components/network-status/NoticePhoto";
import {
  PHOTO_LOADING,
  PHOTO_UNAVAILABLE,
  photoAlt,
  photoCounter,
  touchGestureEnd,
  touchGestureStart,
  viewerAnnouncement,
  viewerKeyStep,
  type PhotoLoad,
  type TouchGesture,
} from "@/lib/notice-media-view";
import { lockPageScroll } from "@/lib/page-scroll-lock";
import type { PublicNoticeMedia } from "@/lib/status-notices-media-model";
import { noticeMediaUrl } from "@/lib/status-notices-media-urls";
import page from "./network-status.module.css";
import head from "./notice-card-header.module.css";
import styles from "./notice-media.module.css";

interface NoticeMediaViewerProps {
  /** The photo to show. Which one that is, is decided by viewerReduce (lib/notice-media-view.ts), not here. */
  photo: PublicNoticeMedia;
  /** Its place among the message's photos, and how many there are. */
  index: number;
  total: number;
  onStep: (delta: 1 | -1) => void;
  /** Called once the viewer has closed. The opener takes the focus back there. */
  onClose: () => void;
  /**
   * Called when the viewer leaves the page, closed or not (a refresh can take
   * it away while it is open). Puts the focus somewhere sensible; harmless to
   * call after onClose already did.
   */
  onGone: () => void;
}

/**
 * One photo of a status message, large, over the page. Mounted only while open.
 *
 * A native <dialog> opened with showModal(), which is what gives it:
 * - the top layer: it is above the navbar and everything else, whatever their
 *   z-index, so no z-index is used or needed here;
 * - the rest of the page made inert, and Tab kept inside the viewer;
 * - Escape closing it (the browser's own "cancel", then "close").
 * Close, Escape and a click on the veil all end in the dialog's "close" event,
 * the one place onClose is called from.
 *
 * Keyboard: focus starts on Close; Left and Right step through the photos.
 * The page behind is scroll-locked while it is open (lib/page-scroll-lock.ts),
 * without hiding the website notice bar.
 * Nothing here moves or fades, so there is nothing to switch off for
 * prefers-reduced-motion.
 *
 * FAILURE MODES:
 * - The photo cannot be loaded (removed, or the connection dropped; the two
 *   cannot be told apart here) -> "This photo could not be loaded." in its
 *   place, also announced; Previous, Next and Close keep working.
 * - Text is drag-selected from inside the panel and the button is let go over
 *   the veil -> not a click on the veil: it closes only when the press started
 *   on the veil too.
 * - Two fingers on the photo (zoom) -> never a step (touchGestureEnd).
 * - Slow connection -> "Loading photo…" in the reserved box until it arrives.
 * - The effect runs twice (React strict mode) -> showModal is only called on a
 *   dialog that is not open yet, and the dialog is never closed from cleanup
 *   (that would fire "close" and shut a viewer that was just opened).
 */
export default function NoticeMediaViewer({ photo, index, total, onStep, onClose, onGone }: NoticeMediaViewerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const gesture = useRef<TouchGesture | null>(null);
  const pressedOnVeil = useRef(false);
  const gone = useRef(onGone);
  useEffect(() => {
    gone.current = onGone;
  });
  const counterId = useId();
  // Remembered with the photo it belongs to: stepping to another photo starts at "loading" again.
  const [loaded, setLoaded] = useState<{ id: string; load: PhotoLoad }>({ id: photo.id, load: "loading" });
  const load: PhotoLoad = loaded.id === photo.id ? loaded.load : "loading";
  const settle = (next: PhotoLoad) =>
    setLoaded((before) => (before.id === photo.id && before.load === next ? before : { id: photo.id, load: next }));

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (!dialog.open) dialog.showModal();
    closeRef.current?.focus();
    const unlock = lockPageScroll(document);
    return () => {
      unlock();
      gone.current();
    };
  }, []);

  const close = () => dialogRef.current?.close();
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    const step = viewerKeyStep(event.key, total);
    if (step === 0) return;
    event.preventDefault();
    onStep(step);
  };
  // The dialog itself is the veil around the panel. It closes on a click that both started and ended on it.
  const onVeilPointerDown = (event: PointerEvent<HTMLDialogElement>) => {
    pressedOnVeil.current = event.target === event.currentTarget;
  };
  const onVeilClick = (event: MouseEvent<HTMLDialogElement>) => {
    const onVeil = pressedOnVeil.current && event.target === event.currentTarget;
    pressedOnVeil.current = false;
    if (onVeil) close();
  };
  const onTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    gesture.current = touchGestureStart(gesture.current, event.touches);
  };
  const onTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const ended = touchGestureEnd(gesture.current, event.touches.length, event.changedTouches[0], total);
    gesture.current = ended.gesture;
    if (ended.step !== 0) onStep(ended.step);
  };
  const onTouchCancel = () => {
    gesture.current = null;
  };

  return (
    <dialog
      ref={dialogRef}
      className={styles.viewer}
      aria-label="Photo viewer"
      aria-describedby={counterId}
      onClose={onClose}
      onPointerDown={onVeilPointerDown}
      onClick={onVeilClick}
      onKeyDown={onKeyDown}
    >
      <div className={styles.panel}>
        <div className={styles.stage} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} onTouchCancel={onTouchCancel}>
          {load !== "ready" && <p className={styles.note}>{load === "failed" ? PHOTO_UNAVAILABLE : PHOTO_LOADING}</p>}
          {load !== "failed" && (
            <NoticePhoto
              key={photo.id}
              className={load === "ready" ? styles.full : `${styles.full} ${styles.fullPending}`}
              src={noticeMediaUrl(photo.id, "full")}
              alt={photoAlt(index, total)}
              width={photo.width}
              height={photo.height}
              lazy={false}
              onShown={() => settle("ready")}
              onFailed={() => settle("failed")}
            />
          )}
        </div>
        <div className={styles.bar}>
          <p className={styles.counter} id={counterId}>{photoCounter(index, total)}</p>
          <span className={head.srOnly} aria-live="polite" aria-atomic="true">{viewerAnnouncement(index, total, load)}</span>
          <div className={styles.buttons}>
            {total > 1 && (
              <>
                <button type="button" className={page.pageButton} onClick={() => onStep(-1)}>Previous</button>
                <button type="button" className={page.pageButton} onClick={() => onStep(1)}>Next</button>
              </>
            )}
            <button type="button" className={page.pageButton} ref={closeRef} onClick={close}>Close</button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
