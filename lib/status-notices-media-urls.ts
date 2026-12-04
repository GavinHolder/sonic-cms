/**
 * The address of a status-notice photo. The ONLY place these URLs are built.
 * Pure and isomorphic.
 *
 * INVARIANTS:
 * 1. Every address ends in `?v=1`, and the routes answer 404 without it. The
 *    Next image optimizer (/_next/image) only fetches local addresses that have
 *    NO query string unless next.config's `images.localPatterns` says otherwise,
 *    so it refuses these and can never keep its own copy of a photo after the
 *    photo was removed. (A test guards next.config against a pattern that would
 *    reopen this.)
 * 2. The addresses are relative: the page that shows a photo loads it from its
 *    own origin, which the photo's `Cross-Origin-Resource-Policy: same-origin`
 *    header requires. Show them with a plain <img>.
 */

import type { NoticeMediaVariant } from "@/lib/status-notices-media-model";

/** The query every photo address carries, as a parameter name and its value. */
export const NOTICE_MEDIA_QUERY = { name: "v", value: "1" } as const;
const QUERY = `?${NOTICE_MEDIA_QUERY.name}=${NOTICE_MEDIA_QUERY.value}`;

/** What visitors load. Answers 404 as soon as the photo is no longer on a visible message. */
export function noticeMediaUrl(id: string, variant: NoticeMediaVariant): string {
  return `/api/public/notice-media/${encodeURIComponent(id)}/${variant}${QUERY}`;
}

/** What signed-in staff load: also photos not yet posted, taken off a message, or on a removed notice. */
export function adminNoticeMediaUrl(id: string, variant: NoticeMediaVariant): string {
  return `/api/status-notices/media/${encodeURIComponent(id)}/${variant}${QUERY}`;
}
