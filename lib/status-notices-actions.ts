/**
 * Status notices — the ONE set of server functions that change notices.
 *
 * Every writer calls these: the admin API routes under /api/status-notices and
 * the Telegram status bot (lib/telegram). Input is validated with the schemas in
 * lib/status-notices-schemas.ts before it gets here; the change itself is one of
 * the pure functions in lib/status-notices.ts, saved through the file store
 * (which also drops its read cache, so the public page and the navbar pick the
 * change up on their next request).
 *
 * Server only.
 */

import { addNoticeEntry, closeNotice, createNotice, reopenNotice, setNoticeSchedule, type CreateNoticeInput, type NoticeChange } from "@/lib/status-notices";
import { bodyHasPlaceIds, createNoticeSchema, type NoticePatch } from "@/lib/status-notices-schemas";
import { changeStatusNotices } from "@/lib/status-notices-server";
import { getKnownStatusServices } from "@/lib/network-status-fetch";
import { listCoverageAreaOptions } from "@/lib/coverage-areas";
import { withinCoverageTimeout } from "@/lib/coverage-timeout";

/** The audit action recorded for each kind of PATCH. */
export function noticePatchAuditAction(patch: NoticePatch): "close" | "reopen" | "edit_times" {
  return patch.action === "schedule" ? "edit_times" : patch.action;
}

/**
 * Validation for a new notice: reads the service names known right now, then
 * returns the schema for one raw input (a request body, or what the bot collected).
 * - Services must be known names, unless the feed's names cannot be read at all
 *   (monitoring unreachable): staff must still be able to post during that outage.
 * - The coverage map list is read only when places were picked, and never for long:
 *   a notice without places (free-text "other area" only) posts without the database,
 *   and one with places is refused if the list cannot be read in time.
 * The returned function never throws.
 */
export async function currentCreateNoticeSchema() {
  const known = await getKnownStatusServices();
  return async (raw: unknown) => {
    const areas = bodyHasPlaceIds(raw) ? await withinCoverageTimeout(listCoverageAreaOptions()).catch(() => null) : null;
    return createNoticeSchema(known.complete ? known.names : null, areas);
  };
}

/** Post a new notice. `input` has passed currentCreateNoticeSchema(). The time and ids are the server's. */
export function createStatusNotice(input: CreateNoticeInput): Promise<NoticeChange> {
  return changeStatusNotices((notices, { now, newId }) => createNotice(notices, input, now, newId));
}

/** Add a follow-up entry. `text` has passed entryTextSchema. Timestamped by the server when it is saved. */
export function addStatusNoticeEntry(noticeId: string, text: string): Promise<NoticeChange> {
  return changeStatusNotices((notices, { now, newId }) => addNoticeEntry(notices, noticeId, text, now, newId));
}

/** Close, reopen, or change the times of one notice. `patch` has passed noticePatchSchema. */
export function patchStatusNotice(noticeId: string, patch: NoticePatch): Promise<NoticeChange> {
  return changeStatusNotices((notices, { now, newId }) => {
    if (patch.action === "close") return closeNotice(notices, noticeId, patch.message, now, newId);
    if (patch.action === "reopen") return reopenNotice(notices, noticeId);
    return setNoticeSchedule(notices, noticeId, patch.scheduledStart, patch.scheduledEnd);
  });
}
