"use client";

import { useState } from "react";
import type { NoticeMedia } from "@/lib/status-notices-media-model";
import { adminNoticeMediaUrl } from "@/lib/status-notices-media-urls";
import { photoAlt, withFailedPhoto } from "@/lib/notice-media-view";
import NoticePhoto from "@/components/network-status/NoticePhoto";
import styles from "./NoticeMedia.module.css";

/**
 * The photos of one posted message in the admin thread: small thumbnails, each
 * a link that opens the full photo in a new tab. Staff addresses, so photos on
 * a removed notice still show here. The image itself is the one shared with the
 * public status page (components/network-status/NoticePhoto.tsx).
 */
export default function NoticeMediaStrip({ media }: { media: readonly NoticeMedia[] }) {
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  if (media.length === 0) return null;

  return (
    <ul className={styles.strip} aria-label="Photos on this message">
      {media.map((item, index) => {
        const alt = photoAlt(index, media.length);
        return (
          <li key={item.id}>
            <a className={styles.thumb} href={adminNoticeMediaUrl(item.id, "full")} target="_blank" rel="noopener noreferrer">
              {broken.has(item.id) ? (
                <span><span className="visually-hidden">{alt}: </span>Not available</span>
              ) : (
                <NoticePhoto
                  src={adminNoticeMediaUrl(item.id, "thumb")}
                  alt={alt}
                  width={96}
                  height={72}
                  onFailed={() => setBroken((before) => withFailedPhoto(before, item.id))}
                />
              )}
              <span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
