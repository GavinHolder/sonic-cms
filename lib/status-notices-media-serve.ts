/**
 * Status notices — photos: answering a request for one.
 *
 * Server only. The ONE place a stored photo is turned into a response; the
 * public route and the staff route only decide WHICH photo may be served and
 * call serveNoticeMedia.
 *
 * INVARIANTS:
 * 1. (I1) Visitors get a photo only when lib/status-notices-media-live.ts says
 *    it is live at this moment. Nothing here caches that answer.
 * 2. (I5) The file is found from the validated id and variant alone.
 * 3. Every "no" is the same response: an id that never existed, a photo not yet
 *    posted, one taken off its message, one on a removed notice, a bad id, a bad
 *    variant, a missing file. Nobody can tell them apart from outside.
 * 4. The headers come from lib/media/serve-headers.ts and are set only here.
 * 5. An address without the `?v=1` every built address carries is a "no" too
 *    (lib/status-notices-media-urls.ts): that is what keeps the Next image
 *    optimizer, which only fetches local addresses without a query, from ever
 *    holding a copy of a photo.
 *
 * 6. While public history is switched off (publicHistoryWindow, the admin
 *    setting), visitors get a photo only when it is on a notice that is still
 *    current (mediaOnCurrentNotice): the photos of an ended notice are the same
 *    "no" from the moment it ends. With history on, nothing here changes.
 *
 * ASSUMPTIONS:
 * 1. A photo's content never changes once stored, so its ETag is its id and variant.
 * 2. One server process (the 404 limit is in memory).
 *
 * FAILURE MODES:
 * - Database down → live photos already known are still served; others are
 *   answered from the last good copy of the notices; anything else is 404.
 * - File missing (restored database without the files) → 404, never an error page.
 * - One address asking for many photos that do not exist → 429 after 60 in a
 *   minute. Photos that are known to be live are still served to that address,
 *   so a shared office address cannot be locked out of real photos.
 */

import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { Readable } from "stream";
import { NextResponse, type NextRequest } from "next/server";
import { noticePhotoHeaders } from "@/lib/media/serve-headers";
import { prisma } from "@/lib/prisma";
import { checkRateLimitWith, getClientIp, isRateLimited, type RateLimitOptions } from "@/lib/rate-limit";
import { isNoticeMediaId, isNoticeMediaVariant, type NoticeMediaVariant } from "@/lib/status-notices-media-model";
import { NOTICE_MEDIA_QUERY } from "@/lib/status-notices-media-urls";
import { isKnownLiveMedia, isLiveNoticeMedia } from "@/lib/status-notices-media-live";
import { mediaFilePath } from "@/lib/status-notices-media-store";
import { readNavbarConfig } from "@/lib/navbar-config-server";
import { mediaOnCurrentNotice, publicHistoryWindow } from "@/lib/status-notices";
import { readStatusNotices } from "@/lib/status-notices-server";

/** The one "no" (invariant 3). */
export function noticeMediaNotFound(): NextResponse {
  return new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

/** Whether the address carries the query every built address has (invariant 5). */
function hasMediaQuery(request: NextRequest): boolean {
  return request.nextUrl.searchParams.get(NOTICE_MEDIA_QUERY.name) === NOTICE_MEDIA_QUERY.value;
}

function etagMatches(request: NextRequest, etag: string): boolean {
  const sent = request.headers.get("if-none-match");
  if (sent === null) return false;
  return sent.split(",").some((part) => part.trim().replace(/^W\//, "") === etag);
}

/**
 * Send one stored photo. `row` = the photo the caller decided may be served, or
 * null for "no".
 *
 * ASSUMPTIONS: the caller has already decided access (visitors: the photo is
 * live; staff: signed in as editor and the photo exists and is not expired).
 * `variant` is whatever the URL carried; it is checked here.
 *
 * FAILURE MODES: bad id or variant, or the file is not there → the one 404.
 * The browser already has it (If-None-Match) → 304 with the same headers and no body.
 */
export async function serveNoticeMedia(request: NextRequest, row: { id: string } | null, variant: string, options: { admin: boolean }): Promise<NextResponse> {
  if (row === null || !isNoticeMediaId(row.id) || !isNoticeMediaVariant(variant)) return noticeMediaNotFound();
  const fileName = `${row.id}-${variant}.webp`;
  const etag = `"${row.id}-${variant}"`;
  const filePath = mediaFilePath(row.id, variant as NoticeMediaVariant);
  const info = await stat(filePath).catch(() => null);
  if (info === null || !info.isFile()) return noticeMediaNotFound();

  if (etagMatches(request, etag)) return new NextResponse(null, { status: 304, headers: noticePhotoHeaders(fileName, null, { admin: options.admin, etag }) });
  const body = Readable.toWeb(createReadStream(filePath)) as ReadableStream;
  return new NextResponse(body, { status: 200, headers: noticePhotoHeaders(fileName, info.size, { admin: options.admin, etag }) });
}

/**
 * GET for visitors. No sign-in.
 *
 * ASSUMPTIONS: `id` and `variant` are the raw URL segments.
 * FAILURE MODES: see the module comment. `limiter` = own limits and clock (tests).
 */
export async function servePublicNoticeMedia(request: NextRequest, id: string, variant: string, limiter?: RateLimitOptions): Promise<NextResponse> {
  if (!hasMediaQuery(request) || !isNoticeMediaId(id) || !isNoticeMediaVariant(variant)) {
    checkRateLimitWith(getClientIp(request), "noticeMedia404", limiter);
    return noticeMediaNotFound();
  }
  if (!isKnownLiveMedia(id)) {
    const ip = getClientIp(request);
    if (isRateLimited(ip, "noticeMedia404", limiter)) {
      return new NextResponse(null, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
    }
    if (!(await isLiveNoticeMedia(id))) {
      checkRateLimitWith(ip, "noticeMedia404", limiter);
      return noticeMediaNotFound();
    }
  }
  if (await hiddenWithHistoryOff(id)) return noticeMediaNotFound();
  return serveNoticeMedia(request, { id }, variant, { admin: false });
}

/**
 * Invariant 6: with public history off, a live photo whose notice has ended (or
 * that no notice in the store lists) is not served. Asked only for a photo that
 * is already known to be live, so made-up ids never reach it.
 *
 * FAILURE MODES: the settings file unreadable → read as defaults (history off);
 * the notices unreadable → their last good copy, or none (the photo is then
 * hidden). Both err towards not serving.
 */
async function hiddenWithHistoryOff(id: string): Promise<boolean> {
  if (publicHistoryWindow(await readNavbarConfig()).enabled) return false;
  return !mediaOnCurrentNotice(await readStatusNotices(), id, Date.now());
}

/**
 * GET for signed-in staff (the route has checked the role): any photo that was
 * stored and not cleaned up, whether or not it is on a message.
 *
 * FAILURE MODES: database down → throws to the route, which answers 500 (staff
 * see an error rather than a wrong "not found").
 */
export async function serveAdminNoticeMedia(request: NextRequest, id: string, variant: string): Promise<NextResponse> {
  if (!hasMediaQuery(request) || !isNoticeMediaId(id) || !isNoticeMediaVariant(variant)) return noticeMediaNotFound();
  const row = await prisma.statusNoticeMedia.findFirst({ where: { id, state: "ready", expiredAt: null }, select: { id: true } });
  return serveNoticeMedia(request, row, variant, { admin: true });
}
