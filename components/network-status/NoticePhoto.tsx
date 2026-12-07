"use client";

import { useEffect, useRef } from "react";
import { imageBroken } from "@/lib/notice-media-view";

interface NoticePhotoProps {
  /** From noticeMediaUrl / adminNoticeMediaUrl (lib/status-notices-media-urls.ts), never built here. */
  src: string;
  alt: string;
  /** Reserve the space before the photo arrives. */
  width: number;
  height: number;
  className?: string;
  /** False for a photo the visitor has just asked to see. */
  lazy?: boolean;
  /** The photo could not be shown (most often: it was removed in the meantime). May be called more than once. */
  onFailed: () => void;
  onShown?: () => void;
}

/**
 * THE <img> of a status-notice photo, for the admin thread and the public page.
 * A plain <img> on purpose: these addresses must never go through the image
 * optimizer, which could keep its own copy of a removed photo
 * (lib/status-notices-media-urls.ts).
 *
 * FAILURE MODES:
 * - The photo fails before the page's scripts run, so no error event is seen ->
 *   an image that looks broken once it is on the page (imageBroken) has its
 *   load started again, ONCE per mount, so a real failure arrives as a real
 *   error event. It is never reported as failed from the look alone: a lazy
 *   image that has not started could look the same, and would vanish.
 * - The photo was already loaded from the cache, so no load event is seen ->
 *   the same check reports it as shown.
 */
export default function NoticePhoto({ src, alt, width, height, className, lazy = true, onFailed, onShown }: NoticePhotoProps) {
  const ref = useRef<HTMLImageElement>(null);
  const restarted = useRef(false);
  useEffect(() => {
    const image = ref.current;
    if (image === null) return;
    if (imageBroken(image)) {
      if (restarted.current) return;
      restarted.current = true;
      image.src = src;
    } else if (image.complete) {
      onShown?.();
    }
  }, [src, onShown]);

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={ref}
      className={className}
      src={src}
      alt={alt}
      width={width}
      height={height}
      loading={lazy ? "lazy" : undefined}
      decoding="async"
      onLoad={onShown}
      onError={onFailed}
    />
  );
}
