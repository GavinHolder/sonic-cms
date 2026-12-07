"use client";

import { useState } from "react";
import type { NoticeMedia } from "@/lib/status-notices-media-model";
import { adminNoticeMediaUrl } from "@/lib/status-notices-media-urls";
import { photoAlt } from "./noticeMediaRules";
import styles from "./NoticeMedia.module.css";

/**
 * The photos of one posted message in the admin thread: small thumbnails, each
 * a link that opens the full photo in a new tab. Staff addresses, so photos on
 * a removed notice still show here. A plain <img> on purpose: these addresses
 * must never go through the image optimizer (lib/status-notices-media-urls.ts).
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
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={adminNoticeMediaUrl(item.id, "thumb")}
                  alt={alt}
                  width={96}
                  height={72}
                  loading="lazy"
                  decoding="async"
                  onError={() => setBroken((before) => new Set(before).add(item.id))}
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
