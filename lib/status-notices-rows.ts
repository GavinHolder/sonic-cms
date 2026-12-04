/**
 * Status notices — mapping between database rows and the notice model.
 *
 * Pure (no database access). Rows are turned back into the LEGACY raw shape and
 * read with the existing readers in lib/status-notices.ts, so the database store
 * gives exactly what the file store gave: same normalisation, same key order,
 * same 200 cap.
 *
 * INVARIANTS:
 * 1. A superseded closing entry and an entry's `revisions` are never mapped: they
 *    are records, not part of the notice anyone sees.
 * 2. `ord`, the author columns and the delete columns never leave this module.
 * 3. Times are written with Date#toISOString(), the form the file store wrote.
 * 4. Photos: only {id, kind, width, height} of an attached photo is mapped, in
 *    `position` order, and only when the entry has at least one. An entry
 *    without photos maps to exactly what it mapped to before photos existed
 *    (rowToRawNoticeBase), and the legacy export never carries photos at all.
 */

import {
  NOTICE_CATEGORY_LABELS,
  NoticeStoreError,
  noticePlaceNames,
  noticeTypeLabel,
  parseStoredNotices,
  parseStoredNoticesStrict,
  type Notice,
  type NoticeEntry,
} from "@/lib/status-notices";
import type { NoticeActor } from "@/lib/status-notices-ops";

/** The columns of a status_notice_media row that the notice model is built from. */
export interface MediaRow {
  id: string;
  kind: string;
  width: number;
  height: number;
  position: number | null;
}

export interface EntryRow {
  id: string;
  seq: number;
  text: string;
  at: Date;
  closing: boolean;
  supersededAt: Date | null;
  /** Present only when the row was read with NOTICE_INCLUDE. */
  media?: MediaRow[];
}

/**
 * THE include for reading a notice with its messages and their photos: attached
 * photos only (never a detached or expired one), in the order staff put them.
 */
export const NOTICE_INCLUDE = {
  entries: { include: { media: { where: { detachedAt: null, expiredAt: null }, orderBy: { position: "asc" } } } },
} as const;

export interface NoticeRow {
  id: string;
  category: string;
  kind: string | null;
  services: string[];
  area: string;
  places: unknown;
  status: string;
  createdAt: Date;
  resolvedAt: Date | null;
  scheduledStart: Date | null;
  scheduledEnd: Date | null;
  entries: EntryRow[];
}

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

const shownEntries = (row: NoticeRow): EntryRow[] => row.entries.filter((e) => e.supersededAt === null).sort((a, b) => a.seq - b.seq);

/** One row in the shape (and key order) the file store wrote. Never carries photos: this is what the legacy export writes. */
export function rowToRawNoticeBase(row: NoticeRow): Record<string, unknown> {
  return {
    id: row.id,
    category: row.category,
    kind: row.kind,
    services: row.services,
    area: row.area,
    places: row.places,
    status: row.status,
    createdAt: iso(row.createdAt),
    resolvedAt: iso(row.resolvedAt),
    scheduledStart: iso(row.scheduledStart),
    scheduledEnd: iso(row.scheduledEnd),
    entries: shownEntries(row).map((e) => ({ id: e.id, text: e.text, at: e.at.toISOString(), ...(e.closing ? { closing: true } : {}) })),
  };
}

/** The photos of one entry row as the model lists them, in position order. A closing message has none. */
function entryRowMedia(entry: EntryRow): Array<Record<string, unknown>> {
  if (entry.closing || !entry.media) return [];
  return [...entry.media]
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((m) => ({ id: m.id, kind: m.kind, width: m.width, height: m.height }));
}

/** rowToRawNoticeBase plus, on each entry that has photos, `media` as its last key. */
export function rowToRawNotice(row: NoticeRow): Record<string, unknown> {
  const base = rowToRawNoticeBase(row);
  const rows = shownEntries(row);
  if (!rows.some((entry) => entryRowMedia(entry).length > 0)) return base;
  const entries = (base.entries as Array<Record<string, unknown>>).map((entry, index) => {
    const media = entryRowMedia(rows[index]);
    return media.length === 0 ? entry : { ...entry, media };
  });
  return { ...base, entries };
}

/** Rows (newest first) → the notices to show, through the lenient reader: a row that does not read is left out. */
export function noticesFromRows(rows: NoticeRow[]): Notice[] {
  return parseStoredNotices(rows.map(rowToRawNotice));
}

/** One row for the write path: throws NoticeStoreError unless the notice and every entry read cleanly. */
export function noticeFromRowStrict(row: NoticeRow): Notice {
  const notice = parseStoredNoticesStrict([rowToRawNotice(row)])?.[0];
  if (!notice) throw new NoticeStoreError();
  return notice;
}

/** The legacy file's contents for these rows (newest first). Same output as scripts/status-notices-export.sql. */
export function legacyExport(rows: NoticeRow[]): Array<Record<string, unknown>> {
  return rows.map(rowToRawNoticeBase);
}

const date = (value: string | null): Date | null => (value === null ? null : new Date(value));

/**
 * What the history search looks through for one notice: its area, place names,
 * services, type words and every message it shows, lower-cased, on one line.
 * THE one place this text is worked out (new rows, every later write, and the
 * backfill of older rows all call it). Never empty for a readable notice; a
 * single space stands in when there is nothing, so "" always means "not worked
 * out yet".
 */
export function noticeSearchText(notice: Notice): string {
  const words = [
    notice.area,
    ...noticePlaceNames(notice),
    ...notice.services,
    NOTICE_CATEGORY_LABELS[notice.category],
    noticeTypeLabel(notice),
    ...notice.entries.map((entry) => entry.text),
  ];
  return words.join(" ").replace(/\s+/g, " ").trim().toLowerCase() || " ";
}

/** Column values for a notice row. `ord` is left to the database. */
export function noticeRowData(notice: Notice, actor: NoticeActor) {
  return {
    id: notice.id,
    category: notice.category as string,
    kind: notice.kind as string | null,
    services: [...notice.services],
    area: notice.area,
    places: { fibre: notice.places.fibre.map((p) => ({ id: p.id, name: p.name })), towers: notice.places.towers.map((p) => ({ id: p.id, name: p.name })) },
    status: notice.status as string,
    createdAt: new Date(notice.createdAt),
    resolvedAt: date(notice.resolvedAt),
    scheduledStart: date(notice.scheduledStart),
    scheduledEnd: date(notice.scheduledEnd),
    authorRef: actor?.ref ?? null,
    authorName: actor?.name ?? null,
    searchText: noticeSearchText(notice),
  };
}

/** Column values for an entry row at position `seq` of its notice. */
export function entryRowData(noticeId: string, entry: NoticeEntry, seq: number, actor: NoticeActor) {
  return {
    noticeId,
    id: entry.id,
    seq,
    text: entry.text,
    at: new Date(entry.at),
    closing: entry.closing === true,
    authorRef: actor?.ref ?? null,
    authorName: actor?.name ?? null,
  };
}
