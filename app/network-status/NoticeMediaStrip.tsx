"use client";

import { useRef, useState } from "react";
import NoticePhoto from "@/components/network-status/NoticePhoto";
import {
  openPhotoLabel,
  photoAlt,
  viewerReduce,
  viewerSync,
  visiblePhotos,
  withFailedPhoto,
  type ViewerAction,
  type ViewerAt,
} from "@/lib/notice-media-view";
import type { PublicNoticeMedia } from "@/lib/status-notices-media-model";
import { noticeMediaUrl } from "@/lib/status-notices-media-urls";
import NoticeMediaViewer from "./NoticeMediaViewer";
import styles from "./notice-media.module.css";

/** Drawn size of a thumbnail on a wide screen (4:3). On a phone the tiles are a third of the card each. */
const THUMB = { width: 112, height: 84 } as const;

/**
 * The photos of one message on the public status page: a row of small
 * thumbnails under the text, each a button that opens the photo in the viewer.
 *
 * INVARIANT: a message without photos renders NOTHING: no wrapper, no class, no
 * attribute. The page's markup for it is exactly what it was before photos
 * (guarded by __tests__/unit/lib/network-status-page-golden.test.ts).
 *
 * Only divs and buttons on purpose: the site styles every <section> as a
 * full-screen snap section.
 */
export default function NoticeMediaStrip({ media }: { media: readonly PublicNoticeMedia[] | undefined }) {
  if (media === undefined || media.length === 0) return null;
  return <Strip media={media} />;
}

/**
 * FAILURE MODES:
 * - A photo was removed after the page loaded (its address answers 404) -> its
 *   tile is left out, with no broken-image icon and no gap; when every tile
 *   failed the row is gone.
 * - A photo is removed while the viewer is on it -> the viewer shows that it is
 *   no longer available; once the list no longer has it the viewer moves to its
 *   neighbour, or closes when none is left (viewerSync).
 * - A browser without <dialog> -> the button goes to the full photo instead.
 */
function Strip({ media }: { media: readonly PublicNoticeMedia[] }) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [at, setAt] = useState<ViewerAt | null>(null);
  const tiles = useRef(new Map<string, HTMLButtonElement>());
  // The tile the viewer was opened from: focus goes back to it on close.
  const opener = useRef<string | null>(null);

  const photos = visiblePhotos(media, failed);
  if (photos.length === 0) return null;
  const ids = photos.map((photo) => photo.id);
  // The 30-second refresh or a failed tile can change the list under an open viewer.
  const open = viewerSync(at, ids);
  const act = (action: ViewerAction) => setAt((before) => viewerReduce(before, action, ids));

  const openPhoto = (id: string) => {
    if (typeof HTMLDialogElement === "undefined") {
      window.location.assign(noticeMediaUrl(id, "full"));
      return;
    }
    opener.current = id;
    act({ type: "open", id });
  };
  const closeViewer = () => {
    act({ type: "close" });
    const back = (opener.current !== null ? tiles.current.get(opener.current) : undefined) ?? tiles.current.get(ids[0]);
    back?.focus();
  };

  return (
    <div className={styles.media} role="group" aria-label="Photos on this message">
      {photos.map((photo, index) => (
        <button
          key={photo.id}
          type="button"
          className={styles.thumb}
          aria-label={openPhotoLabel(index, photos.length)}
          aria-haspopup="dialog"
          ref={(element) => {
            if (element !== null) tiles.current.set(photo.id, element);
            else tiles.current.delete(photo.id);
          }}
          onClick={() => openPhoto(photo.id)}
        >
          <NoticePhoto
            className={styles.thumbImage}
            src={noticeMediaUrl(photo.id, "thumb")}
            alt={photoAlt(index, photos.length)}
            width={THUMB.width}
            height={THUMB.height}
            onFailed={() => setFailed((before) => withFailedPhoto(before, photo.id))}
          />
        </button>
      ))}
      {open !== null && (
        <NoticeMediaViewer
          photo={photos[open.index]}
          index={open.index}
          total={photos.length}
          onStep={(delta) => act({ type: "step", delta })}
          onClose={closeViewer}
        />
      )}
    </div>
  );
}
