/**
 * The address of a status-notice photo. The ONLY place these URLs are built.
 * Pure and isomorphic.
 *
 * They are relative on purpose: the page that shows a photo loads it from its
 * own origin, which is what the photo's `Cross-Origin-Resource-Policy:
 * same-origin` header requires. Show them with a plain <img>, never through
 * the Next image optimizer (it would keep its own copy of a photo after the
 * photo was removed).
 */

export type NoticeMediaUrlVariant = "full" | "thumb";

/** What visitors load. Answers 404 as soon as the photo is no longer on a visible message. */
export function noticeMediaUrl(id: string, variant: NoticeMediaUrlVariant): string {
  return `/api/public/notice-media/${encodeURIComponent(id)}/${variant}`;
}

/** What signed-in staff load: also photos not yet posted, taken off a message, or on a removed notice. */
export function adminNoticeMediaUrl(id: string, variant: NoticeMediaUrlVariant): string {
  return `/api/status-notices/media/${encodeURIComponent(id)}/${variant}`;
}
