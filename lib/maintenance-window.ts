/**
 * The maintenance window band on the public status page — the one place that
 * works out its countdown, progress, duration and date wording. Pure.
 *
 * INVARIANTS:
 * 1. A window that cannot be read gives null (no band), never "NaN" or "Invalid Date".
 * 2. `percent` is a whole number from 0 to 100 and is only set while the work is under way.
 * 3. An ended notice ("done") never has a countdown or a progress value.
 * 4. Before/under way/overdue use the same boundaries as maintenancePhase in
 *    lib/status-notices.ts: before the start is "upcoming", after the end is
 *    "overdue", the start and the end instants themselves are "active".
 */

import { STATUS_MONTHS } from "./network-status";

export type MaintenanceWindowPhase = "upcoming" | "active" | "overdue" | "done";

export interface MaintenanceWindowInput {
  /** ISO time, or null when no start was given. */
  start: string | null;
  /** ISO time, or null when no end was given. */
  end: string | null;
  /** The current instant (epoch ms). */
  now: number;
  /** "ended" once the notice is closed (or shown as completed); "open" otherwise. */
  status: "open" | "ended";
}

export interface MaintenanceWindowState {
  phase: MaintenanceWindowPhase;
  /** "Starts in 6 days", "Ends in 2 h 40 min", "In progress", "Past planned end time". Null when done. */
  label: string | null;
  /** How far through the window, 0 to 100. Only while active with both a start and an end. */
  percent: number | null;
  /** "5 hours", "1 hour 30 min", "2 days". Null without both times, or for a zero-length window. */
  durationLabel: string | null;
}

/** Visitors never read "Overdue": the page calls late work "In progress" (PUBLIC_PHASE_LABELS). */
const OVERDUE_LABEL = "Past planned end time";

const MINUTE_MS = 60_000;
const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 1440;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** A time that was not given reads null; one that was given but cannot be read reads NaN. */
function instant(value: string | null): number | null {
  return value === null ? null : Date.parse(value);
}

/**
 * Time left, rounded up to the minute: "6 days", "1 day 5 h", "1 day", "3 h 20 min",
 * "3 h", "1 min", "less than a minute". Whole days from two days up; under two
 * days the hours are kept, so "1 day" never stands for almost two.
 */
export function countdownLabel(ms: number): string {
  const minutes = Math.ceil(ms / MINUTE_MS);
  if (!(minutes >= 1)) return "less than a minute";
  if (minutes >= 2 * MINUTES_PER_DAY) return plural(Math.floor(minutes / MINUTES_PER_DAY), "day");
  if (minutes >= MINUTES_PER_DAY) {
    const extraHours = Math.floor((minutes - MINUTES_PER_DAY) / MINUTES_PER_HOUR);
    return extraHours === 0 ? "1 day" : `1 day ${extraHours} h`;
  }
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const rest = minutes % MINUTES_PER_HOUR;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** How long the window is: "5 hours", "1 hour 30 min", "45 min", "2 days 3 hours". Null under a minute. */
export function durationLabel(ms: number): string | null {
  const minutes = Math.round(ms / MINUTE_MS);
  if (!(minutes >= 1)) return null;
  const days = Math.floor(minutes / MINUTES_PER_DAY);
  const hours = Math.floor((minutes % MINUTES_PER_DAY) / MINUTES_PER_HOUR);
  const rest = minutes % MINUTES_PER_HOUR;
  const parts = [
    days > 0 ? plural(days, "day") : "",
    hours > 0 ? plural(hours, "hour") : "",
    // Minutes are left out of a window of a day or more: "2 days 3 hours" is exact enough.
    rest > 0 && days === 0 ? `${rest} min` : "",
  ].filter((part) => part !== "");
  return parts.join(" ");
}

/**
 * Where a maintenance window stands at `now`.
 *
 * ASSUMPTIONS:
 * 1. `start` and `end` are ISO instants as stored on a notice (or null when not given).
 * 2. `now` is epoch ms from the viewer's clock.
 *
 * FAILURE MODES:
 * - A time that was given but cannot be read, an end before the start, or no
 *   times at all → null, and the page draws no band.
 * - `now` is not a number → null.
 * - No start: nothing to count down to, so the window is under way until its end.
 * - No end: once started it reads "In progress" with no progress value.
 */
export function maintenanceWindow(input: MaintenanceWindowInput): MaintenanceWindowState | null {
  const start = instant(input.start);
  const end = instant(input.end);
  if (start === null && end === null) return null;
  if ((start !== null && Number.isNaN(start)) || (end !== null && Number.isNaN(end))) return null;
  if (start !== null && end !== null && end < start) return null;
  if (!Number.isFinite(input.now)) return null;

  const length = start !== null && end !== null ? durationLabel(end - start) : null;
  if (input.status === "ended") return { phase: "done", label: null, percent: null, durationLabel: length };

  const now = input.now;
  if (start !== null && now < start) {
    return { phase: "upcoming", label: `Starts in ${countdownLabel(start - now)}`, percent: null, durationLabel: length };
  }
  if (end !== null && now > end) {
    return { phase: "overdue", label: OVERDUE_LABEL, percent: null, durationLabel: length };
  }
  if (end === null) return { phase: "active", label: "In progress", percent: null, durationLabel: length };
  const percent =
    start === null ? null
    : end === start ? 100
    : Math.min(100, Math.max(0, Math.round(((now - start) / (end - start)) * 100)));
  return {
    phase: "active",
    label: `Ends in ${countdownLabel(end - now)}`,
    percent,
    durationLabel: length,
  };
}

// ── Date wording (in the viewer's own time zone, like the rest of the page) ──

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "Wed 9 Dec" ("Today" for today, "today" after other words; the year is added when it is not this year). */
function dayText(date: Date, now: Date, first: boolean): string {
  if (sameDay(date, now)) return first ? "Today" : "today";
  const year = date.getFullYear() === now.getFullYear() ? "" : ` ${date.getFullYear()}`;
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${STATUS_MONTHS[date.getMonth()]}${year}`;
}

export interface MaintenanceWindowText {
  /** "DEC" and "09" for the date block: the day the work starts (or ends, when no start was given). */
  month: string;
  day: string;
  /** "From " or "Until " when only one time was given; otherwise empty. */
  lead: string;
  /** "Wed 9 Dec, 23:00" / "Today, 22:00". Null when no start was given. */
  start: string | null;
  /** "Thu 10 Dec, 04:00", or just "02:00" when the day is left out. Null when no end was given. */
  end: string | null;
  /** The whole line: "Wed 9 Dec, 23:00 to Thu 10 Dec, 04:00", "Today, 22:00 to 02:00", "From …", "Until …". */
  range: string;
}

/** A window that starts today leaves the end's day out only when it is this short. */
const SHORT_WINDOW_MS = 12 * MINUTES_PER_HOUR * MINUTE_MS;

/**
 * The wording of a window in the time zone the Date objects read in (the
 * viewer's). Null when neither time can be read. The end's day is left out when
 * it is the start's day, and for a window of 12 hours or less that starts today
 * ("Today, 22:00 to 02:00").
 */
export function maintenanceWindowText(startIso: string | null, endIso: string | null, nowMs: number): MaintenanceWindowText | null {
  const read = (iso: string | null) => {
    if (iso === null) return null;
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? null : date;
  };
  const start = read(startIso);
  const end = read(endIso);
  const anchor = start ?? end;
  if (anchor === null || !Number.isFinite(nowMs)) return null;
  const now = new Date(nowMs);
  const lead = start === null ? "Until " : end === null ? "From " : "";
  const point = (date: Date, first: boolean) => `${dayText(date, now, first)}, ${clock(date)}`;

  const startText = start === null ? null : point(start, lead === "");
  let endText: string | null = null;
  if (end !== null) {
    const short = start !== null && end.getTime() - start.getTime() <= SHORT_WINDOW_MS;
    const dayLeftOut = start !== null && (sameDay(start, end) || (sameDay(start, now) && short));
    endText = dayLeftOut ? clock(end) : point(end, false);
  }
  const range = `${lead}${startText ?? ""}${startText !== null && endText !== null ? " to " : ""}${endText ?? ""}`;
  return { month: STATUS_MONTHS[anchor.getMonth()].toUpperCase(), day: pad(anchor.getDate()), lead, start: startText, end: endText, range };
}
