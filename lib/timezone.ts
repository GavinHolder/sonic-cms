/**
 * Timezones — the one place that asks Intl about a zone. Pure.
 *
 * Used by the Telegram plugin (times typed in a chat) and the status history
 * (which day an update is listed under), so both read a zone's clock the same way.
 *
 * INVARIANTS:
 * 1. There is ONE formatter per zone, kept in ONE cache here. Nothing else in
 *    the app builds its own Intl.DateTimeFormat for a zone's clock.
 */

let zones: Set<string> | null = null;

const ZONE_SHAPE = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){1,2}$/;

/** The zone names this runtime lists. Empty when it cannot list them (an older browser). */
function listedZones(): Set<string> {
  try {
    return new Set(Intl.supportedValuesOf("timeZone"));
  } catch {
    return new Set();
  }
}

/**
 * True for an IANA zone this server can use, plus "UTC".
 * Intl.supportedValuesOf lists one name per zone, but browsers report older or
 * newer names for the same place (Asia/Kolkata and Asia/Calcutta). So a name
 * that is not in the list is still accepted when it has the Area/City shape and
 * the server's Intl can build a clock for it.
 */
export function isSupportedTimezone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;
  if (value === "UTC") return true;
  if (zones === null) zones = listedZones();
  if (zones.has(value)) return true;
  if (!ZONE_SHAPE.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: value });
    zones.add(value);
    return true;
  } catch {
    return false;
  }
}

/** `second` is only set on a time read from a zone's clock; asUtcMs ignores it. */
export interface WallTime { year: number; month: number; day: number; hour: number; minute: number; second?: number }

const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * The formatter for a zone's clock: date and time to the second, 24 hour.
 * Throws (RangeError) for a zone this runtime does not know; such a zone is not remembered.
 */
export function formatterFor(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(timezone, formatter);
  }
  return formatter;
}

/** The wall-clock time in `timezone` at the instant `ms`. */
export function wallTimeAt(ms: number, timezone: string): WallTime {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timezone).formatToParts(new Date(ms))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, second: parts.second };
}

/** A wall-clock time as the UTC instant that reads the same, to the minute. */
export function asUtcMs(w: WallTime): number {
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
}
