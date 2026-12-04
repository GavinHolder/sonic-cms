/**
 * Status history — the pure rules behind the paged history views.
 *
 * Used by the public "Resolved" list (last 30 days, 10 a page) and the admin
 * "Update history" page (everything, 20 a page). No database, no clock, no DOM:
 * every function is given what it needs.
 *
 * ASSUMPTIONS:
 * 1. A "day" is a calendar day in ONE zone, HISTORY_DAY_ZONE (UTC for now). Every
 *    day key in the system comes from dayKeyOf, and every month range from
 *    monthRange, so a later site time-zone setting replaces the zone in one place.
 * 2. Staff notice times are real instants (ISO). Feed incident times are zone-less
 *    wall-clock text; their order uses `endedUtc`, the same text read as UTC
 *    (lib/status-feed-incidents.ts), so ordering between the two kinds is
 *    approximate, exactly as on the status page today.
 *
 * INVARIANTS:
 * 1. Rows come out newest first. Rows with the same instant keep a fixed order
 *    (staff notices before feed incidents, then the order they were given in),
 *    so a row can never jump between pages from one request to the next.
 * 2. A page number is always clamped to 1..pages; an empty list has one empty page.
 *
 * FAILURE MODES:
 * - An unreadable time → that row is left out (it cannot be placed on a day).
 * - A page size below 1 → treated as 1.
 */

/** The zone that decides which calendar day an instant falls on. The ONE place to change for a site time zone. */
export const HISTORY_DAY_ZONE = "UTC";

export const PUBLIC_HISTORY_PAGE_SIZE = 10;
export const ADMIN_HISTORY_PAGE_SIZE = 20;
/** The highest page number a request may ask for (the answer is clamped to the real last page anyway). */
export const MAX_HISTORY_PAGE = 100_000;

const DAY_MS = 24 * 60 * 60 * 1000;

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(zone: string): Intl.DateTimeFormat {
  let formatter = partsFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
    partsFormatters.set(zone, formatter);
  }
  return formatter;
}

function toMs(at: string | number | Date): number {
  return at instanceof Date ? at.getTime() : typeof at === "number" ? at : Date.parse(at);
}

/** The calendar day ("YYYY-MM-DD") an instant falls on in the history zone. "" when the instant cannot be read. */
export function dayKeyOf(at: string | number | Date, zone: string = HISTORY_DAY_ZONE): string {
  const ms = toMs(at);
  if (Number.isNaN(ms)) return "";
  const parts = partsFormatter(zone).formatToParts(new Date(ms));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A day key as the UTC midnight of that calendar date (only for arithmetic between day keys), or NaN. */
function dayKeyMs(day: string): number {
  const match = DAY_KEY.exec(day);
  return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : NaN;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/**
 * The heading of a day group: "Today · Thursday 3 December 2026", "Yesterday · …",
 * otherwise the date alone. `today` is the day key of "now" (dayKeyOf(now)).
 * An unreadable key is returned as it is.
 */
export function dayLabel(day: string, today: string): string {
  const ms = dayKeyMs(day);
  if (Number.isNaN(ms)) return day;
  const date = new Date(ms);
  const full = `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
  const days = Math.round((dayKeyMs(today) - ms) / DAY_MS);
  return days === 0 ? `Today · ${full}` : days === 1 ? `Yesterday · ${full}` : full;
}

export const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * The instants a month ("YYYY-MM") covers in the history zone: from `from`
 * (inclusive) to `to` (exclusive). Null when the key is not a month.
 * UTC for now, like dayKeyOf (see HISTORY_DAY_ZONE).
 */
export function monthRange(month: string): { from: Date; to: Date } | null {
  if (!MONTH_KEY.test(month)) return null;
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1;
  return { from: new Date(Date.UTC(year, index, 1)), to: new Date(Date.UTC(year, index + 1, 1)) };
}

/** "December 2026" for "2026-12"; the key itself when it is not a month. */
export function monthLabel(month: string): string {
  return MONTH_KEY.test(month) ? `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}` : month;
}

// ── The public "Resolved" rows ──────────────────────────────────────────────

/** A staff notice that has ended: its id and the instant it ended (ISO). */
export interface EndedNoticeRef { id: string; endedAt: string }

/** An ended incident the monitoring feed reported (table status_feed_incidents). */
export interface FeedIncidentRef {
  id: string;
  service: string;
  /** Wall-clock text exactly as the feed sent it. */
  startedAt: string;
  endedAt: string;
  /** `endedAt` read as UTC (ISO, or a Date): used for ordering and the day only. */
  endedUtc: string | Date;
  seconds: number;
}

interface RowBase {
  /** Unique within the list: "notice-<id>" / "incident-<id>". */
  key: string;
  /** The instant the row is ordered by (ISO). */
  at: string;
  /** The calendar day it is listed under (dayKeyOf(at)). */
  day: string;
}

export type ResolvedRow =
  | (RowBase & { type: "notice"; id: string })
  | (RowBase & { type: "incident"; id: string; service: string; startedAt: string; endedAt: string; seconds: number });

/**
 * One list of everything that has ended: resolved staff notices and the feed's
 * ended incidents, newest first (see INVARIANT 1 for equal times).
 *
 * Every feed incident is its own row. Grouping short ones per service and day is
 * a later release: it will add a row type here, which is why the rows are a
 * tagged union and readers must ignore a type they do not know.
 */
export function buildResolvedRows(
  notices: readonly EndedNoticeRef[],
  incidents: readonly FeedIncidentRef[],
  zone: string = HISTORY_DAY_ZONE,
): ResolvedRow[] {
  type Sortable = { row: ResolvedRow; ms: number; rank: number; index: number };
  const items: Sortable[] = [];
  notices.forEach((notice, index) => {
    const ms = Date.parse(notice.endedAt);
    if (Number.isNaN(ms)) return;
    const at = new Date(ms).toISOString();
    items.push({ ms, rank: 0, index, row: { type: "notice", key: `notice-${notice.id}`, id: notice.id, at, day: dayKeyOf(ms, zone) } });
  });
  incidents.forEach((incident, index) => {
    const ms = toMs(incident.endedUtc);
    if (Number.isNaN(ms)) return;
    items.push({
      ms, rank: 1, index,
      row: {
        type: "incident", key: `incident-${incident.id}`, id: incident.id, service: incident.service,
        startedAt: incident.startedAt, endedAt: incident.endedAt, seconds: incident.seconds,
        at: new Date(ms).toISOString(), day: dayKeyOf(ms, zone),
      },
    });
  });
  return items.sort((a, b) => b.ms - a.ms || a.rank - b.rank || a.index - b.index).map((item) => item.row);
}

// ── Paging and day groups ───────────────────────────────────────────────────

export interface DayGroup<R> { day: string; rows: R[] }

/**
 * Rows grouped by their calendar day, in the order the days first appear (so
 * newest-first rows give newest-first days). The order inside a day is kept.
 */
export function groupByDay<R extends { day: string }>(rows: readonly R[]): DayGroup<R>[] {
  const groups = new Map<string, R[]>();
  for (const row of rows) {
    const group = groups.get(row.day);
    if (group) group.push(row);
    else groups.set(row.day, [row]);
  }
  return [...groups.entries()].map(([day, list]) => ({ day, rows: list }));
}

export interface PageInfo { page: number; pages: number; total: number; perPage: number }

/** Page numbers for `total` rows: at least one page, and `page` clamped into 1..pages. */
export function pageInfo(total: number, page: number, perPage: number): PageInfo {
  const size = Math.max(1, Math.floor(perPage) || 1);
  const count = Math.max(0, Math.floor(total) || 0);
  const pages = Math.max(1, Math.ceil(count / size));
  const wanted = Number.isFinite(page) ? Math.floor(page) : 1;
  return { page: Math.min(pages, Math.max(1, wanted)), pages, total: count, perPage: size };
}

export interface PagedDays<R> extends PageInfo { days: DayGroup<R>[] }

/** One page of rows (already newest first), grouped by day. A page past the end gives the last page. */
export function pageByDay<R extends { day: string }>(rows: readonly R[], page: number, perPage: number): PagedDays<R> {
  const info = pageInfo(rows.length, page, perPage);
  const start = (info.page - 1) * info.perPage;
  return { ...info, days: groupByDay(rows.slice(start, start + info.perPage)) };
}

/**
 * The page buttons to draw: the first and last page, the current one and its
 * neighbours, with "gap" where pages are skipped. e.g. [1, "gap", 4, 5, 6, "gap", 12].
 */
export function pageNumbers(page: number, pages: number): Array<number | "gap"> {
  const out: Array<number | "gap"> = [];
  for (let i = 1; i <= pages; i++) {
    if (i === 1 || i === pages || Math.abs(i - page) <= 1) out.push(i);
    else if (out[out.length - 1] !== "gap") out.push("gap");
  }
  return out;
}

/** "Showing 21 to 40 of 53"; "" when there is nothing to show. */
export function pageRangeLabel(info: PageInfo): string {
  if (info.total === 0) return "";
  const first = (info.page - 1) * info.perPage + 1;
  return `Showing ${first} to ${Math.min(info.total, info.page * info.perPage)} of ${info.total}`;
}

/** "45 min" / "2 h 5 min", as in the history lists. Never negative. */
export function durationLabel(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes));
  return whole < 60 ? `${whole} min` : `${Math.floor(whole / 60)} h ${whole % 60} min`;
}
