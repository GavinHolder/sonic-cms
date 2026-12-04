/**
 * Status history — the pure rules behind the paged history views.
 *
 * Used by the public "Resolved" list (last 30 days, 10 a page) and the admin
 * "Update history" page (everything, 20 a page). No database, no clock, no DOM:
 * every function is given what it needs.
 *
 * ASSUMPTIONS:
 * 1. A "day" is a calendar day in ONE zone: the site timezone (the admin setting
 *    `statusTimezone`, read through historySettings), UTC until it is set. Every
 *    day key in the system comes from dayKeyOf, and every month range from
 *    monthRange (which is built on dayKeyOf), so there is one rule for days.
 * 2. Staff notice times are real instants (ISO). Feed incident times are zone-less
 *    wall-clock text; they keep the date on their own clock, and their order uses
 *    `endedUtc`, the same text read as UTC (lib/status-feed-incidents.ts). A
 *    notice is ordered by its clock time in the site timezone, so the two kinds
 *    line up when the feed's clock is the site timezone. On UTC this is exactly
 *    the order the status page has always had.
 *
 * INVARIANTS:
 * 1. Rows come out newest day first, and newest first inside a day, with a group
 *    of short interruptions last in its day. Rows with the same time keep a fixed
 *    order (staff notices before feed incidents, then the order they were given
 *    in), so a row can never jump between pages from one request to the next.
 * 2. A page number is always clamped to 1..pages; an empty list has one empty page.
 * 3. A staff notice is never part of a group. A group is one row and is never
 *    split across pages.
 * 4. With the roll-up off and the timezone on UTC the rows are exactly those of
 *    the release before either setting existed.
 *
 * FAILURE MODES:
 * - An unreadable time → that row is left out (it cannot be placed on a day).
 * - A page size below 1 → treated as 1.
 * - A timezone this runtime does not know, or a limit that is not allowed → UTC,
 *   and nothing rolled up (today's behaviour), never an error.
 */

import { serviceKey } from "@/lib/status-notices";
import { isSupportedTimezone } from "@/lib/telegram/time";

/** The zone days are counted in until the site timezone is set. */
export const HISTORY_DAY_ZONE = "UTC";

// ── Settings: the roll-up of short interruptions and the site timezone ──────

/** The limits an admin can pick: an automatic incident shorter than this is a short interruption. */
export const BLIP_MINUTES = [2, 5, 10, 15] as const;
export type BlipMinutes = (typeof BLIP_MINUTES)[number];
export const DEFAULT_BLIP_MINUTES: BlipMinutes = 5;

export interface BlipRule { enabled: boolean; minutes: BlipMinutes }

/** Nothing rolled up: every feed incident is its own row. */
export const NO_ROLLUP: BlipRule = { enabled: false, minutes: DEFAULT_BLIP_MINUTES };

export function isBlipMinutes(value: unknown): value is BlipMinutes {
  return typeof value === "number" && (BLIP_MINUTES as readonly number[]).includes(value);
}

/** The site timezone from whatever was saved or sent: an IANA name this runtime knows, otherwise UTC. */
export function historyTimezone(value: unknown): string {
  return isSupportedTimezone(value) ? value : HISTORY_DAY_ZONE;
}

export interface HistorySettings { rule: BlipRule; timezone: string }

/**
 * The history settings of the navbar config (`statusBlipRollup`,
 * `statusBlipMinutes`, `statusTimezone`), read the same way everywhere. A value
 * that is missing or wrong gives the behaviour from before the settings
 * existed: roll-up off, UTC.
 */
export function historySettings(config: unknown): HistorySettings {
  const saved = (typeof config === "object" && config !== null ? config : {}) as Record<string, unknown>;
  return {
    rule: {
      enabled: saved.statusBlipRollup === true,
      minutes: isBlipMinutes(saved.statusBlipMinutes) ? saved.statusBlipMinutes : DEFAULT_BLIP_MINUTES,
    },
    timezone: historyTimezone(saved.statusTimezone),
  };
}

export const PUBLIC_HISTORY_PAGE_SIZE = 10;
export const ADMIN_HISTORY_PAGE_SIZE = 20;
/** The highest page number a request may ask for (the answer is clamped to the real last page anyway). */
export const MAX_HISTORY_PAGE = 100_000;

const DAY_MS = 24 * 60 * 60 * 1000;

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(zone: string): Intl.DateTimeFormat {
  let formatter = partsFormatters.get(zone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
    } catch {
      // A zone this runtime does not know is read as UTC (and not remembered under its own name).
      return partsFormatter(HISTORY_DAY_ZONE);
    }
    partsFormatters.set(zone, formatter);
  }
  return formatter;
}

function toMs(at: string | number | Date): number {
  return at instanceof Date ? at.getTime() : typeof at === "number" ? at : Date.parse(at);
}

/** The calendar day ("YYYY-MM-DD") an instant falls on in `zone` (UTC when not given or not known). "" when the instant cannot be read. */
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

const HOUR_MS = 60 * 60 * 1000;

/**
 * The first instant of a calendar day in `zone`, given the UTC midnight of that
 * date: the earliest instant dayKeyOf puts on that day or later.
 *
 * ASSUMPTIONS: no zone is more than 14 hours ahead of UTC or 12 behind, so the
 * instant lies within 15 hours before and 13 hours after the UTC midnight; and
 * a zone's calendar date never goes backwards as time passes.
 * Found by halving that span with dayKeyOf itself, so it cannot disagree with
 * the day keys, and it is right on a day whose midnight is skipped by a clock
 * change (the day then starts at 01:00).
 */
function dayStartMs(utcMidnight: number, zone: string): number {
  if (zone === HISTORY_DAY_ZONE) return utcMidnight;
  const wanted = new Date(utcMidnight).toISOString().slice(0, 10);
  let before = utcMidnight - 15 * HOUR_MS;
  let onOrAfter = utcMidnight + 13 * HOUR_MS;
  while (onOrAfter - before > 1) {
    const middle = before + Math.floor((onOrAfter - before) / 2);
    if (dayKeyOf(middle, zone) >= wanted) onOrAfter = middle;
    else before = middle;
  }
  return onOrAfter;
}

/**
 * The instants a month ("YYYY-MM") covers in `zone` (UTC when not given or not
 * known): from `from` (inclusive) to `to` (exclusive), each the first instant of
 * the first day of a month there. Null when the key is not a month.
 */
export function monthRange(month: string, zone: string = HISTORY_DAY_ZONE): { from: Date; to: Date } | null {
  if (!MONTH_KEY.test(month)) return null;
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1;
  const site = historyTimezone(zone);
  return { from: new Date(dayStartMs(Date.UTC(year, index, 1), site)), to: new Date(dayStartMs(Date.UTC(year, index + 1, 1), site)) };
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
  /** The date it started on its own clock ("YYYY-MM-DD", the stored `dayKey`). Read from `startedAt` when not given. */
  startDay?: string;
}

/** One short interruption inside a group. */
export interface BlipItem { id: string; startedAt: string; endedAt: string; seconds: number }

interface RowBase {
  /** Unique within the list: "notice-<id>" / "incident-<id>" / "blips-<day>|<service key>". */
  key: string;
  /** The instant the row is ordered by (ISO). */
  at: string;
  /** The calendar day it is listed under. */
  day: string;
}

export type ResolvedRow =
  | (RowBase & { type: "notice"; id: string })
  | (RowBase & { type: "incident"; id: string; service: string; startedAt: string; endedAt: string; seconds: number })
  /** The short interruptions of one service on one day, newest first. `at` is the end of the newest. */
  | (RowBase & { type: "blips"; service: string; limitMinutes: BlipMinutes; items: BlipItem[] });

const wallFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * The clock time in `zone` at an instant, as the UTC instant that reads the
 * same (the form feed times are kept in). Only for ordering rows; UTC is itself.
 */
function wallClockMs(ms: number, zone: string): number {
  if (zone === HISTORY_DAY_ZONE) return ms;
  let formatter = wallFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    wallFormatters.set(zone, formatter);
  }
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(ms))) if (part.type !== "literal") parts[part.type] = Number(part.value);
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Number.isNaN(wall) ? ms : wall + (((ms % 1000) + 1000) % 1000);
}

/** The date a feed incident started, on its own clock. */
function startDayOf(incident: FeedIncidentRef, endedMs: number): string {
  if (incident.startDay !== undefined && DAY_KEY.test(incident.startDay)) return incident.startDay;
  const fromText = incident.startedAt.slice(0, 10);
  return DAY_KEY.test(fromText) ? fromText : dayKeyOf(endedMs - incident.seconds * 1000);
}

/**
 * One list of everything that has ended: resolved staff notices and the feed's
 * ended incidents, newest first (see INVARIANT 1).
 *
 * With `rule.enabled`, a feed incident shorter than `rule.minutes` is a short
 * interruption: those of one service that started on one day become a single
 * "blips" row, listed last in that day. Readers must ignore a row type they do
 * not know.
 *
 * ASSUMPTIONS:
 * 1. Every feed incident given has ended (the table only holds ended ones), and
 *    `seconds` is its length. The limit is compared in seconds, never in the
 *    rounded minutes a card shows: 299 s is under 5 minutes, 300 s is not.
 * 2. A staff notice's day is its end in the site timezone. A feed incident keeps
 *    the date on its own clock: its end date as a row, its START date in a group
 *    (so one that spans midnight is counted on the day it began).
 *
 * FAILURE MODES:
 * - A length that is not a number, or negative → not a short interruption; the
 *   incident stays a row of its own.
 * - A limit outside 2/5/10/15, or an unknown timezone → nothing rolled up / UTC.
 */
export function buildResolvedRows(
  notices: readonly EndedNoticeRef[],
  incidents: readonly FeedIncidentRef[],
  rule: BlipRule = NO_ROLLUP,
  timezone: string = HISTORY_DAY_ZONE,
): ResolvedRow[] {
  // `ms` orders rows inside a day; `last` is 1 for a group, which closes its day.
  type Sortable = { row: ResolvedRow; ms: number; last: 0 | 1; rank: number; index: number };
  const zone = historyTimezone(timezone);
  const limitSeconds = rule.enabled && isBlipMinutes(rule.minutes) ? rule.minutes * 60 : null;
  const items: Sortable[] = [];
  notices.forEach((notice, index) => {
    const ms = Date.parse(notice.endedAt);
    if (Number.isNaN(ms)) return;
    const at = new Date(ms).toISOString();
    items.push({ ms: wallClockMs(ms, zone), last: 0, rank: 0, index, row: { type: "notice", key: `notice-${notice.id}`, id: notice.id, at, day: dayKeyOf(ms, zone) } });
  });

  type Blip = { ms: number; index: number; service: string; item: BlipItem };
  const groups = new Map<string, { day: string; blips: Blip[] }>();
  incidents.forEach((incident, index) => {
    const ms = toMs(incident.endedUtc);
    if (Number.isNaN(ms)) return;
    const { id, service, startedAt, endedAt, seconds } = incident;
    if (limitSeconds !== null && Number.isFinite(seconds) && seconds >= 0 && seconds < limitSeconds) {
      const day = startDayOf(incident, ms);
      const key = `${day}|${serviceKey(service)}`;
      const group = groups.get(key) ?? { day, blips: [] };
      group.blips.push({ ms, index, service, item: { id, startedAt, endedAt, seconds } });
      groups.set(key, group);
      return;
    }
    items.push({
      ms, last: 0, rank: 1, index,
      row: { type: "incident", key: `incident-${id}`, id, service, startedAt, endedAt, seconds, at: new Date(ms).toISOString(), day: dayKeyOf(ms) },
    });
  });
  for (const [key, group] of groups) {
    const blips = [...group.blips].sort((a, b) => b.ms - a.ms || a.index - b.index);
    const newest = blips[0];
    items.push({
      ms: newest.ms, last: 1, rank: 2, index: Math.min(...blips.map((blip) => blip.index)),
      row: {
        type: "blips", key: `blips-${key}`, service: newest.service, limitMinutes: rule.minutes,
        items: blips.map((blip) => blip.item), at: new Date(newest.ms).toISOString(), day: group.day,
      },
    });
  }
  const byDay = (a: string, b: string) => (a === b ? 0 : a < b ? 1 : -1);
  return items
    .sort((a, b) => byDay(a.row.day, b.row.day) || a.last - b.last || b.ms - a.ms || a.rank - b.rank || a.index - b.index)
    .map((item) => item.row);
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
