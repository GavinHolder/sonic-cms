/**
 * Status notices — the explicit list of changes a writer can ask for.
 *
 * Pure (no storage, no clock): safe to import anywhere, including tests that
 * stand in for the store. The store (lib/status-notices-server.ts) persists a
 * change by its `kind`, never by comparing two lists, so a notice that the
 * list rules leave out (the 200 cap in capNotices) is never mistaken for a delete.
 *
 * INVARIANTS:
 * 1. Every kind maps to exactly one pure function in lib/status-notices.ts,
 *    which stays the only place the rules for that change live.
 * 2. Photos: `mediaIds` on an op are only ids. The store turns them into the
 *    `media` passed to runNoticeOp after checking each one (who uploaded it,
 *    that it is unused). Nothing here trusts an id.
 * 3. A message never gets more than MAX_MEDIA_PER_ENTRY photos, and a closing
 *    message never gets any: both are refused here, whatever the caller checked.
 * 4. On edit_entry, no `media` means "leave the photos alone"; a list, even an
 *    empty one, replaces them.
 */

import {
  addNoticeEntry,
  closeNotice,
  createNotice,
  deleteNotice,
  editNoticeEntry,
  reopenNotice,
  setNoticeSchedule,
  type CreateNoticeInput,
  type Notice,
  type NoticeChange,
} from "@/lib/status-notices";
import { MAX_MEDIA_PER_ENTRY, MEDIA_NOT_ALLOWED_MESSAGE, MEDIA_TOO_MANY_MESSAGE, type NoticeMedia } from "@/lib/status-notices-media-model";

/** Who made a change: "user:<id>" or "telegram:<chatId>" plus a display name. Null = not recorded. */
export type NoticeActor = { ref: string; name: string } | null;

export type NoticeOp =
  | { kind: "create"; input: CreateNoticeInput; mediaIds?: string[] }
  | { kind: "add_entry"; noticeId: string; text: string; mediaIds?: string[] }
  | { kind: "edit_entry"; noticeId: string; entryId: string; text: string; mediaIds?: string[] }
  | { kind: "close"; noticeId: string; message: string }
  | { kind: "reopen"; noticeId: string }
  | { kind: "schedule"; noticeId: string; start: string | null; end: string | null }
  | { kind: "delete"; noticeId: string };

/** The server's time (ISO) and id maker for one change. */
export interface NoticeTools { now: string; newId: () => string }

/** The ids of the photos an op asks for, or undefined when it does not mention photos. */
export function opMediaIds(op: NoticeOp): string[] | undefined {
  return op.kind === "create" || op.kind === "add_entry" || op.kind === "edit_entry" ? op.mediaIds : undefined;
}

export const MEDIA_NOT_ALLOWED: NoticeChange = { ok: false, code: "MEDIA_NOT_ALLOWED", message: MEDIA_NOT_ALLOWED_MESSAGE, field: "mediaIds" };

/**
 * Apply one operation to a list with the unchanged rules. Nothing is stored.
 * `media` = the checked photos for the op's `mediaIds`, in order (see INVARIANTS).
 */
export function runNoticeOp(notices: Notice[], op: NoticeOp, { now, newId }: NoticeTools, media?: NoticeMedia[]): NoticeChange {
  if (media !== undefined && media.length > MAX_MEDIA_PER_ENTRY) {
    return { ok: false, code: "INVALID", message: MEDIA_TOO_MANY_MESSAGE, field: "mediaIds" };
  }
  if (media !== undefined && op.kind === "edit_entry") {
    const target = notices.find((n) => n.id === op.noticeId)?.entries.find((e) => e.id === op.entryId);
    if (target?.closing) return MEDIA_NOT_ALLOWED;
  }
  switch (op.kind) {
    case "create": return createNotice(notices, op.input, now, newId, media);
    case "add_entry": return addNoticeEntry(notices, op.noticeId, op.text, now, newId, media);
    case "edit_entry": return editNoticeEntry(notices, op.noticeId, op.entryId, op.text, media);
    case "close": return closeNotice(notices, op.noticeId, op.message, now, newId);
    case "reopen": return reopenNotice(notices, op.noticeId);
    case "schedule": return setNoticeSchedule(notices, op.noticeId, op.start, op.end);
    case "delete": return deleteNotice(notices, op.noticeId);
  }
}
