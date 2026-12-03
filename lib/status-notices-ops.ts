/**
 * Status notices — the explicit list of changes a writer can ask for.
 *
 * Pure (no storage, no clock): safe to import anywhere, including tests that
 * stand in for the store. The store (lib/status-notices-server.ts) persists a
 * change by its `kind`, never by comparing two lists, so a notice that the
 * list rules leave out (the 200 cap in capNotices) is never mistaken for a delete.
 *
 * INVARIANT: every kind maps to exactly one pure function in lib/status-notices.ts,
 * which stays the only place the rules for that change live.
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

/** Who made a change: "user:<id>" or "telegram:<chatId>" plus a display name. Null = not recorded. */
export type NoticeActor = { ref: string; name: string } | null;

export type NoticeOp =
  | { kind: "create"; input: CreateNoticeInput }
  | { kind: "add_entry"; noticeId: string; text: string }
  | { kind: "edit_entry"; noticeId: string; entryId: string; text: string }
  | { kind: "close"; noticeId: string; message: string }
  | { kind: "reopen"; noticeId: string }
  | { kind: "schedule"; noticeId: string; start: string | null; end: string | null }
  | { kind: "delete"; noticeId: string };

/** The server's time (ISO) and id maker for one change. */
export interface NoticeTools { now: string; newId: () => string }

/** Apply one operation to a list with the unchanged rules. Nothing is stored. */
export function runNoticeOp(notices: Notice[], op: NoticeOp, { now, newId }: NoticeTools): NoticeChange {
  switch (op.kind) {
    case "create": return createNotice(notices, op.input, now, newId);
    case "add_entry": return addNoticeEntry(notices, op.noticeId, op.text, now, newId);
    case "edit_entry": return editNoticeEntry(notices, op.noticeId, op.entryId, op.text);
    case "close": return closeNotice(notices, op.noticeId, op.message, now, newId);
    case "reopen": return reopenNotice(notices, op.noticeId);
    case "schedule": return setNoticeSchedule(notices, op.noticeId, op.start, op.end);
    case "delete": return deleteNotice(notices, op.noticeId);
  }
}
