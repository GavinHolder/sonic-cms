/**
 * Status history — server-side reads for the paged history views.
 *
 * Read-only on the notice tables (the one exception is filling the empty
 * `searchText` of older rows, see SEARCH TEXT). Writes stay in
 * lib/status-notices-server.ts. The rules for days, rows and pages are the pure
 * functions in lib/status-history.ts. Server only.
 *
 * INVARIANTS:
 * 1. Nothing here deletes or hides a stored record. The public list is a VIEW of
 *    the last N days (admin setting, 30 by default); the admin list shows everything ever posted, removed notices included.
 * 2. The public list never contains a removed (soft-deleted) notice, an author,
 *    or anything outside the visitor-safe shape (toPublicNotices).
 * 3. The admin list is paged by the database (count + LIMIT/OFFSET); the notices
 *    table is never loaded whole.
 *
 * ASSUMPTIONS:
 * 1. The public list covers 30 days of two tables that are merged and ordered
 *    together, so its small refs (id + times, no text) are read for that window
 *    only, at most RESOLVED_WINDOW_CAP per table, and only the notices of the
 *    page asked for are read in full. The refs are kept for 30 s and dropped at
 *    once when this process writes a notice. Requests that arrive while the refs
 *    are being read share that one read.
 * 2. Feed incident times are wall-clock text read as UTC (see lib/status-history.ts),
 *    so "30 days" for them is right to within the feed's offset from UTC.
 * 3. The kept refs do not depend on the roll-up or the site timezone: rows, days
 *    and pages are worked out from them on every request, with the settings the
 *    request was given. A changed setting therefore shows on the very next
 *    request and nothing kept here needs dropping for it.
 *
 * SEARCH TEXT: `searchText` is "" on rows stored before the column existed. It is
 * filled by every later write to the notice, and for the rest the first time
 * someone searches (ensureSearchText), always by noticeSearchText. The fill only
 * touches rows whose text is still "", so it can never overwrite a newer write.
 *
 * FAILURE MODES:
 * - Database down, hung (2 s limit) or tables missing on the public list → an
 *   empty page marked `unavailable`; the status page then keeps showing the
 *   resolved incidents of its live answer. Never throws.
 * - The same on the admin list or timeline → HistoryUnavailableError (the routes
 *   answer 500 with a plain message).
 * - The search-text fill fails → logged; the search still runs on what is filled.
 * - A stored row that does not read as a notice → left out of the page it is on.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  MAINTENANCE_AUTO_CLOSE_MS,
  NOTICE_CATEGORIES,
  PUBLIC_RESOLVED_DAYS,
  publicHistoryDays,
  emptyNoticePlaces,
  isGeneralNotice,
  noticeEndedAt,
  noticeThread,
  noticeTitle,
  noticeTypeLabel,
  serviceKey,
  toPublicNotices,
  type Notice,
  type NoticeCategory,
  type NoticeKind,
  type PublicNotice,
} from "@/lib/status-notices";
import { NOTICE_INCLUDE, noticeSearchText, noticesFromRows } from "@/lib/status-notices-rows";
import { noticeState, settleWithin } from "@/lib/status-notices-state";
import {
  HISTORY_DAY_ZONE,
  NO_ROLLUP,
  PUBLIC_HISTORY_PAGE_SIZE,
  buildResolvedRows,
  dayKeyOf,
  groupByDay,
  historyTimezone,
  monthRange,
  pageByDay,
  pageInfo,
  type BlipRule,
  type DayGroup,
  type EndedNoticeRef,
  type FeedIncidentRef,
  type PageInfo,
} from "@/lib/status-history";
import { emptyResolvedPage, type PublicResolvedPage, type PublicResolvedRow } from "@/lib/status-history-public";

const DAY_MS = 24 * 60 * 60 * 1000;
export const HISTORY_READ_TIMEOUT_MS = 2_000;
export const RESOLVED_WINDOW_CACHE_MS = 30_000;
/** The most refs read per table for the public 30-day list. */
export const RESOLVED_WINDOW_CAP = 5_000;
export const MAX_HISTORY_PAGE_SIZE = 100;
export const MAX_HISTORY_SEARCH = 100;
const LOG_EVERY_MS = 60_000;
const FILL_BATCH = 200;
const FILL_BATCHES = 10;

/** The admin history or a timeline could not be read. */
export class HistoryUnavailableError extends Error {
  constructor() {
    super("The history could not be loaded just now.");
    this.name = "HistoryUnavailableError";
  }
}

type StoredNotice = Prisma.StatusNoticeGetPayload<{ include: { entries: true } }>;

interface WindowNotice { id: string; general: boolean; serviceKeys: string[]; timing: PublicNotice }
interface WindowIncident extends FeedIncidentRef { serviceKey: string; endedMs: number }
interface ResolvedWindow { at: number; writes: number; fromMs: number; notices: WindowNotice[]; incidents: WindowIncident[] }

interface HistoryState {
  window: ResolvedWindow | null;
  /** The read of the refs that is running now, shared by every request it suits. */
  windowLoading: { at: number; writes: number; fromMs: number; promise: Promise<ResolvedWindow> } | null;
  /** True once no row with an empty search text is left. */
  searchReady: boolean;
  filling: Promise<void> | null;
  lastLogAt: number;
}

// On globalThis for the same reason as lib/status-notices-state.ts: the module may be loaded twice.
function historyState(): HistoryState {
  const holder = globalThis as { __statusHistory?: HistoryState };
  holder.__statusHistory ??= { window: null, windowLoading: null, searchReady: false, filling: null, lastLogAt: 0 };
  return holder.__statusHistory;
}

function logFailure(what: string, error: unknown): void {
  const state = historyState();
  if (Date.now() - state.lastLogAt < LOG_EVERY_MS) return;
  state.lastLogAt = Date.now();
  console.error(`[status-history] ${what}:`, error instanceof Error ? error.message : error);
}

const isCategory = (value: string): value is NoticeCategory => (NOTICE_CATEGORIES as readonly string[]).includes(value);

// ── Public: resolved in the last 30 days ────────────────────────────────────

/**
 * The refs of everything that may have ended inside the window: a superset,
 * narrowed exactly by resolvedRefs with the same rule the status page uses.
 */
function loadResolvedWindow(nowMs: number, days: number): Promise<ResolvedWindow> {
  const state = historyState();
  const writes = noticeState().writes;
  // One day of slack, so a window kept for 30 s (and a feed in another zone) never misses a row at the edge.
  const fromMs = nowMs - (days + 1) * DAY_MS;
  const suits = (other: { writes: number; fromMs: number }) => other.writes === writes && Math.abs(other.fromMs - fromMs) < 60 * 60 * 1000;
  const kept = state.window;
  if (kept && suits(kept) && Date.now() - kept.at < RESOLVED_WINDOW_CACHE_MS) return Promise.resolve(kept);
  // One read shared by everyone who asks while it runs (as sharedQuery does in
  // lib/status-notices-server.ts). A read older than the time a request waits is
  // not joined, so one hung read cannot hold up every later request.
  const loading = state.windowLoading;
  if (loading && suits(loading) && Date.now() - loading.at < HISTORY_READ_TIMEOUT_MS) return loading.promise;
  const promise = readResolvedWindow(fromMs, writes).finally(() => {
    if (state.windowLoading?.promise === promise) state.windowLoading = null;
  });
  state.windowLoading = { at: Date.now(), writes, fromMs, promise };
  return promise;
}

async function readResolvedWindow(fromMs: number, writes: number): Promise<ResolvedWindow> {
  const state = historyState();
  const from = new Date(fromMs);
  const [notices, incidents] = await Promise.all([
    prisma.statusNotice.findMany({
      where: {
        deletedAt: null,
        OR: [
          { status: "resolved", resolvedAt: { gte: from } },
          { status: "resolved", resolvedAt: null, createdAt: { gte: from } },
          // Maintenance nobody marked completed: ended for visitors 24 hours after its planned end.
          { status: { not: "resolved" }, category: "maintenance", scheduledEnd: { gte: from } },
        ],
      },
      select: { id: true, category: true, services: true, status: true, createdAt: true, resolvedAt: true, scheduledStart: true, scheduledEnd: true },
      orderBy: { ord: "desc" },
      take: RESOLVED_WINDOW_CAP,
    }),
    prisma.statusFeedIncident.findMany({
      where: { endedUtc: { gte: from } },
      select: { id: true, service: true, serviceKey: true, startedAt: true, endedAt: true, endedUtc: true, seconds: true, dayKey: true },
      orderBy: { endedUtc: "desc" },
      take: RESOLVED_WINDOW_CAP,
    }),
  ]);
  const iso = (value: Date | null) => (value === null ? null : value.toISOString());
  const window: ResolvedWindow = {
    at: Date.now(),
    writes,
    fromMs,
    notices: notices.flatMap((row) =>
      isCategory(row.category)
        ? [{
            id: row.id,
            general: isGeneralNotice(row),
            serviceKeys: row.services.map(serviceKey),
            // Only the fields noticeEndedAt reads are real; the rest are empty on purpose and never sent.
            timing: {
              id: row.id, category: row.category, kind: null, services: row.services, area: "", places: emptyNoticePlaces(),
              status: row.status === "resolved" ? "resolved" as const : "open" as const,
              createdAt: row.createdAt.toISOString(), resolvedAt: iso(row.resolvedAt),
              scheduledStart: iso(row.scheduledStart), scheduledEnd: iso(row.scheduledEnd), entries: [],
            },
          }]
        : [],
    ),
    incidents: incidents.map(({ dayKey, ...row }) => ({ ...row, startDay: dayKey, endedMs: row.endedUtc.getTime() })),
  };
  // Kept only if no write landed while it was being read.
  if (noticeState().writes === writes) state.window = window;
  return window;
}

/** The window narrowed to what has really ended in the last `days` days, for one service filter. */
function resolvedRefs(window: ResolvedWindow, nowIso: string, service: string | null, days: number): { notices: EndedNoticeRef[]; incidents: FeedIncidentRef[] } {
  const cutoff = Date.parse(nowIso) - days * DAY_MS;
  const key = service === null ? null : serviceKey(service);
  const notices = window.notices.flatMap((notice) => {
    if (key !== null && !notice.general && !notice.serviceKeys.includes(key)) return [];
    const endedAt = noticeEndedAt(notice.timing, nowIso);
    return endedAt !== null && Date.parse(endedAt) >= cutoff ? [{ id: notice.id, endedAt }] : [];
  });
  const incidents = window.incidents.filter((incident) => incident.endedMs >= cutoff && (key === null || incident.serviceKey === key));
  return { notices, incidents };
}

async function resolvedPage(page: number, service: string | null, now: Date, days: number, rule: BlipRule, timezone: string): Promise<PublicResolvedPage> {
  const nowIso = now.toISOString();
  const refs = resolvedRefs(await loadResolvedWindow(now.getTime(), days), nowIso, service, days);
  const paged = pageByDay(buildResolvedRows(refs.notices, refs.incidents, rule, timezone), page, PUBLIC_HISTORY_PAGE_SIZE);

  // Only the notices on this page are read in full, and read fresh: one removed or
  // reopened since the refs were kept is dropped here.
  const ids = paged.days.flatMap((day) => day.rows.flatMap((row) => (row.type === "notice" ? [row.id] : [])));
  const stored = ids.length === 0 ? [] : await prisma.statusNotice.findMany({ where: { id: { in: ids }, deletedAt: null }, include: NOTICE_INCLUDE });
  const visible = new Map(
    toPublicNotices(noticesFromRows(stored), nowIso, days)
      .filter((notice) => noticeEndedAt(notice, nowIso) !== null)
      .map((notice) => [notice.id, notice]),
  );

  const dayGroups: DayGroup<PublicResolvedRow>[] = paged.days
    .map((day) => ({
      day: day.day,
      rows: day.rows.flatMap((row): PublicResolvedRow[] => {
        if (row.type === "incident") return [{ type: "incident", id: row.id, service: row.service, startedAt: row.startedAt, endedAt: row.endedAt }];
        if (row.type === "blips") {
          // Whole minutes, rounded DOWN: a 299 s interruption in a group of "under 5 minutes" reads "4 min", never "5 min".
          const items = row.items.map((item) => ({ startedAt: item.startedAt, minutes: Math.floor(item.seconds / 60) }));
          return [{ type: "blips", service: row.service, limitMinutes: row.limitMinutes, items }];
        }
        const notice = visible.get(row.id);
        return notice ? [{ type: "notice", notice }] : [];
      }),
    }))
    .filter((day) => day.rows.length > 0);
  return {
    page: paged.page, pages: paged.pages, total: paged.total, perPage: paged.perPage, windowDays: days, generatedAt: nowIso,
    // On UTC the answer is exactly the one from before the timezone setting: the page then reads "today" from generatedAt.
    ...(timezone === HISTORY_DAY_ZONE ? {} : { today: dayKeyOf(now, timezone) }),
    days: dayGroups,
  };
}

/**
 * One page of the public "Resolved" list: staff notices that have ended and the
 * feed's ended incidents from the last `days` days (the admin setting; 30 when
 * not given), newest first, grouped by day.
 * Never throws; see FAILURE MODES.
 *
 * ASSUMPTIONS: `page` is a whole number (it is clamped to the pages there are);
 * `service` is a cleaned service name or null. Neither is trusted beyond that:
 * the name is only ever compared, never put into a query.
 * `rule` (roll short automatic incidents into one row per service and day) and
 * `timezone` (which day a row is listed under) are the admin settings as read
 * by historySettings; left out, nothing is rolled up and days are UTC days.
 */
export async function readResolvedPage(input: {
  page: number; service: string | null; days?: number; now?: Date; rule?: BlipRule; timezone?: string;
}): Promise<PublicResolvedPage> {
  const now = input.now ?? new Date();
  // The admin setting, read again here so no caller can widen it past 30 days.
  const days = publicHistoryDays(input.days ?? PUBLIC_RESOLVED_DAYS);
  const timezone = historyTimezone(input.timezone);
  const FAILED = Symbol("failed");
  const work = resolvedPage(input.page, input.service, now, days, input.rule ?? NO_ROLLUP, timezone).catch((error: unknown) => {
    logFailure("The resolved history could not be read", error);
    return FAILED;
  });
  const result = await settleWithin(work, HISTORY_READ_TIMEOUT_MS, FAILED);
  return typeof result === "symbol" ? emptyResolvedPage(now.toISOString(), true, days) : result;
}

// ── Admin: everything ever posted ───────────────────────────────────────────

export interface HistoryQuery {
  page: number;
  pageSize: number;
  /** "YYYY-MM": only notices posted in that month. Null = all time. */
  month?: string | null;
  /** Free text, matched anywhere in the notice's search text. */
  q?: string | null;
  category?: NoticeCategory | null;
  /** Exact service name. */
  service?: string | null;
  /** Whether removed notices are listed too (marked `deleted`). */
  includeDeleted: boolean;
  /**
   * True = only notices that have ended (noticeEndedAt is not null), and never a
   * removed one, whatever `includeDeleted` says. Left out or false, nothing is narrowed.
   */
  ended?: boolean;
  /** The site timezone: decides each notice's day and what a month covers. UTC when left out or not known. */
  timezone?: string;
}

export interface HistoryNoticeRow {
  id: string;
  /** The calendar day it was posted on, in the site timezone (dayKeyOf). */
  day: string;
  createdAt: string;
  title: string;
  typeLabel: string;
  category: NoticeCategory;
  kind: NoticeKind | null;
  services: string[];
  /** The message it was opened with. */
  text: string;
  /** How many messages followed the first one (the closing message included). */
  updateCount: number;
  /** False while it is still current for visitors. */
  ended: boolean;
  /** Minutes from posting to its end; null while current. */
  resolvedAfterMinutes: number | null;
  postedBy: string;
  /** True for a removed notice: kept as a record, hidden from visitors. */
  deleted: boolean;
}

export interface HistoryPage extends PageInfo { days: DayGroup<HistoryNoticeRow>[] }

/** Who posted it, as staff read it. Only ever shown in the admin. */
function postedBy(row: { authorRef: string | null; authorName: string | null }): string {
  if (row.authorName === null || row.authorName === "") return "Not recorded";
  return row.authorRef?.startsWith("telegram:") ? `Telegram: ${row.authorName}` : row.authorName;
}

/**
 * noticeEndedAt (lib/status-notices.ts) as a database condition, so the list can
 * be counted and paged by the database: closed by staff, or maintenance the
 * safety net closed. The second branch is maintenancePhase's "completed" for a
 * notice that is not resolved: the start (if any) has been reached and now is
 * more than MAINTENANCE_AUTO_CLOSE_MS past the planned end. A notice with no
 * planned end never matches (`lt` is false for null).
 */
function endedWhere(now: Date): Prisma.StatusNoticeWhereInput {
  return {
    OR: [
      { status: "resolved" },
      {
        status: { not: "resolved" },
        category: "maintenance",
        scheduledEnd: { lt: new Date(now.getTime() - MAINTENANCE_AUTO_CLOSE_MS) },
        OR: [{ scheduledStart: null }, { scheduledStart: { lte: now } }],
      },
    ],
  };
}

function historyWhere(query: HistoryQuery, now: Date): Prisma.StatusNoticeWhereInput {
  const range = query.month ? monthRange(query.month, historyTimezone(query.timezone)) : null;
  // Prisma sends `contains` to PostgreSQL as LIKE '%…%' without escaping, so the
  // LIKE wildcards (% and _) and the escape character are escaped here: a search
  // for "100%" then finds that text, not everything.
  const q = (query.q ?? "").trim().toLowerCase().slice(0, MAX_HISTORY_SEARCH).replace(/[\\%_]/g, (c) => `\\${c}`);
  return {
    ...(query.includeDeleted && query.ended !== true ? {} : { deletedAt: null }),
    ...(query.ended === true ? endedWhere(now) : {}),
    ...(range ? { createdAt: { gte: range.from, lt: range.to } } : {}),
    ...(query.category ? { category: query.category } : {}),
    ...(query.service ? { services: { has: query.service } } : {}),
    ...(q !== "" ? { searchText: { contains: q } } : {}),
  };
}

function historyRow(row: StoredNotice, nowIso: string, timezone: string): HistoryNoticeRow[] {
  const notice = noticesFromRows([row])[0];
  if (!notice) return [];
  const thread = noticeThread(notice);
  const endedAt = noticeEndedAt(notice, nowIso);
  const minutes = endedAt === null ? null : Math.max(0, Math.round((Date.parse(endedAt) - Date.parse(notice.createdAt)) / 60_000));
  return [{
    id: notice.id,
    day: dayKeyOf(notice.createdAt, timezone),
    createdAt: notice.createdAt,
    title: noticeTitle(notice),
    typeLabel: noticeTypeLabel(notice),
    category: notice.category,
    kind: notice.kind,
    services: notice.services,
    text: thread?.opening.text ?? "",
    updateCount: thread?.items.length ?? 0,
    ended: endedAt !== null,
    resolvedAfterMinutes: minutes !== null && Number.isFinite(minutes) ? minutes : null,
    postedBy: postedBy(row),
    deleted: row.deletedAt !== null,
  }];
}

async function fillSearchText(): Promise<void> {
  const state = historyState();
  for (let batch = 0; batch < FILL_BATCHES; batch++) {
    const rows = await prisma.statusNotice.findMany({ where: { searchText: "" }, include: { entries: true }, orderBy: { ord: "desc" }, take: FILL_BATCH });
    if (rows.length === 0) {
      state.searchReady = true;
      return;
    }
    for (const row of rows) {
      const notice = noticesFromRows([row])[0];
      // Only while it is still empty: a write that landed meanwhile has already stored the newer text.
      await prisma.statusNotice.updateMany({ where: { id: row.id, searchText: "" }, data: { searchText: notice ? noticeSearchText(notice) : " " } });
    }
  }
}

/**
 * Make older notices searchable: fill the search text of rows stored before the
 * column existed. Runs once per process until nothing is left (2,000 rows a
 * call at most), one run at a time. Never throws.
 */
export async function ensureSearchText(): Promise<void> {
  const state = historyState();
  if (state.searchReady) return;
  state.filling ??= fillSearchText()
    .catch((error: unknown) => logFailure("Older updates could not be made searchable", error))
    .finally(() => { state.filling = null; });
  await state.filling;
}

/**
 * One page of everything ever posted, newest first by the time it was posted,
 * grouped by day. Paged and filtered by the database. With `ended`, only the
 * notices that have ended and are not removed.
 *
 * ASSUMPTIONS: the query has passed the route's schema (month is "YYYY-MM",
 * category is one of the three, q and service are short cleaned text). Every
 * value reaches the database as a bound parameter through Prisma.
 * Throws HistoryUnavailableError when the database cannot be read.
 */
export async function listNoticeHistory(query: HistoryQuery, now: Date = new Date()): Promise<HistoryPage> {
  const where = historyWhere(query, now);
  if (where.searchText !== undefined) await ensureSearchText();
  try {
    const total = await prisma.statusNotice.count({ where });
    const info = pageInfo(total, query.page, Math.min(MAX_HISTORY_PAGE_SIZE, query.pageSize));
    const rows = total === 0 ? [] : await prisma.statusNotice.findMany({
      where,
      include: NOTICE_INCLUDE,
      // `ord` settles notices posted in the same millisecond, so paging is stable.
      orderBy: [{ createdAt: "desc" }, { ord: "desc" }],
      skip: (info.page - 1) * info.perPage,
      take: info.perPage,
    });
    const nowIso = now.toISOString();
    const timezone = historyTimezone(query.timezone);
    return { ...info, days: groupByDay(rows.flatMap((row) => historyRow(row, nowIso, timezone))) };
  } catch (error) {
    logFailure("The update history could not be read", error);
    throw new HistoryUnavailableError();
  }
}

export interface NoticeTimeline {
  /** The notice with every message it shows, oldest first (the same shape the admin list uses). */
  notice: Notice;
  postedBy: string;
  deleted: boolean;
  /** ISO time it was removed, or null. */
  deletedAt: string | null;
}

/**
 * One notice with its full timeline, removed ones included. Null when there is
 * no such notice. Throws HistoryUnavailableError when the database cannot be read.
 */
export async function readNoticeTimeline(id: string): Promise<NoticeTimeline | null> {
  let row: StoredNotice | null;
  try {
    row = await prisma.statusNotice.findFirst({ where: { id }, include: NOTICE_INCLUDE });
  } catch (error) {
    logFailure("An update's timeline could not be read", error);
    throw new HistoryUnavailableError();
  }
  if (row === null) return null;
  const notice = noticesFromRows([row])[0];
  if (!notice) return null;
  return { notice, postedBy: postedBy(row), deleted: row.deletedAt !== null, deletedAt: row.deletedAt?.toISOString() ?? null };
}
