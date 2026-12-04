/**
 * Status notices — the ONE set of server functions that change notices.
 *
 * Every writer calls these: the admin API routes under /api/status-notices and
 * the Telegram status bot (lib/telegram). Input is validated with the schemas in
 * lib/status-notices-schemas.ts before it gets here; the change itself is one of
 * the pure functions in lib/status-notices.ts, saved through the database store
 * (which also updates its read cache, so the public page and the navbar pick the
 * change up on their next request).
 *
 * Every function takes the `actor`: who is making the change ("user:<id>" for a
 * signed-in admin, "telegram:<chatId>" for the bot), stored with the row.
 *
 * Server only.
 */

import type { CreateNoticeInput, NoticeChange } from "@/lib/status-notices";
import { bodyHasPlaceIds, createNoticeSchema, type CreateNoticeRequest, type NoticePatch } from "@/lib/status-notices-schemas";
import { applyNoticeOp, type NoticeActor } from "@/lib/status-notices-server";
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

/** `{ mediaIds }` only when photos were named, so an op without photos is the object it always was. */
const withMediaIds = (mediaIds: string[] | undefined): { mediaIds?: string[] } => (mediaIds === undefined ? {} : { mediaIds });

/**
 * Post a new notice. `request` has passed currentCreateNoticeSchema(). The time and ids are the server's.
 * Photos named in `request.mediaIds` go on the first message (checked and claimed by the store).
 */
export function createStatusNotice(request: CreateNoticeRequest, actor: NoticeActor): Promise<NoticeChange> {
  const { mediaIds, ...rest } = request;
  const input: CreateNoticeInput = rest;
  return applyNoticeOp({ kind: "create", input, ...withMediaIds(mediaIds && mediaIds.length > 0 ? mediaIds : undefined) }, actor);
}

/** Add a follow-up entry. `text` (and `mediaIds`) have passed entryWriteSchema. Timestamped by the server when it is saved. */
export function addStatusNoticeEntry(noticeId: string, text: string, actor: NoticeActor, mediaIds?: string[]): Promise<NoticeChange> {
  return applyNoticeOp({ kind: "add_entry", noticeId, text, ...withMediaIds(mediaIds && mediaIds.length > 0 ? mediaIds : undefined) }, actor);
}

/**
 * Correct one entry. `text` (and `mediaIds`) have passed entryWriteSchema. The prior text is kept as a record.
 * `mediaIds` left out keeps the entry's photos; a list (even an empty one) replaces them.
 */
export function editStatusNoticeEntry(noticeId: string, entryId: string, text: string, actor: NoticeActor, mediaIds?: string[]): Promise<NoticeChange> {
  return applyNoticeOp({ kind: "edit_entry", noticeId, entryId, text, ...withMediaIds(mediaIds) }, actor);
}

/** Close, reopen, or change the times of one notice. `patch` has passed noticePatchSchema. */
export function patchStatusNotice(noticeId: string, patch: NoticePatch, actor: NoticeActor): Promise<NoticeChange> {
  if (patch.action === "close") return applyNoticeOp({ kind: "close", noticeId, message: patch.message }, actor);
  if (patch.action === "reopen") return applyNoticeOp({ kind: "reopen", noticeId }, actor);
  return applyNoticeOp({ kind: "schedule", noticeId, start: patch.scheduledStart, end: patch.scheduledEnd }, actor);
}

/** Remove a notice from the admin list and the public page. The row is kept (soft delete). */
export function deleteStatusNotice(noticeId: string, actor: NoticeActor): Promise<NoticeChange> {
  return applyNoticeOp({ kind: "delete", noticeId }, actor);
}
