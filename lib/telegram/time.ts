/**
 * Times typed in Telegram: strict "YYYY-MM-DD HH:MM" in the plugin's timezone,
 * converted to ISO UTC, and the reverse for showing a stored time. Pure.
 *
 * The conversion never uses `new Date("...")` on what the person typed. It
 * builds the instant from numbers and asks Intl what the zone's offset is at
 * that instant, then checks the answer by formatting it back.
 */

export const DEFAULT_TIMEZONE = "UTC";
export const TIME_EXAMPLE = "2026-12-03 14:30";

let zones: Set<string> | null = null;

const ZONE_SHAPE = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){1,2}$/;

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
  if (zones === null) zones = new Set(Intl.supportedValuesOf("timeZone"));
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

interface WallTime { year: number; month: number; day: number; hour: number; minute: number }

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    formatters.set(timezone, formatter);
  }
  return formatter;
}

/** The wall-clock time in `timezone` at the instant `ms`. */
function wallTimeAt(ms: number, timezone: string): WallTime {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timezone).formatToParts(new Date(ms))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute };
}

function asUtcMs(w: WallTime): number {
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
}

function sameWallTime(a: WallTime, b: WallTime): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day && a.hour === b.hour && a.minute === b.minute;
}

export type ParsedLocalTime =
  | { ok: true; iso: string }
  | { ok: false; reason: "format" | "date" | "missing" | "ambiguous" | "timezone" };

const SHAPE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;

/**
 * "YYYY-MM-DD HH:MM" in `timezone` → ISO UTC.
 *
 * Refused: anything not exactly that shape; a date or time that does not exist
 * (month 13, 30 February, 24:00); a time skipped when clocks go forward
 * ("missing"); a time that happens twice when clocks go back ("ambiguous").
 */
export function parseLocalTime(text: string, timezone: string): ParsedLocalTime {
  if (!isSupportedTimezone(timezone)) return { ok: false, reason: "timezone" };
  const match = SHAPE.exec(text.trim());
  if (!match) return { ok: false, reason: "format" };
  const wanted: WallTime = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), hour: Number(match[4]), minute: Number(match[5]) };
  if (wanted.year < 2000 || wanted.year > 2100 || wanted.hour > 23 || wanted.minute > 59) return { ok: false, reason: "date" };
  const naive = asUtcMs(wanted);
  // Date.UTC rolls 30 February over into March: a date that reads back differently does not exist.
  if (!sameWallTime(wallTimeAt(naive, "UTC"), wanted)) return { ok: false, reason: "date" };

  // The zone's offset a day either side covers both sides of any clock change.
  const offsets = new Set<number>();
  for (const probe of [naive - 86_400_000, naive, naive + 86_400_000]) {
    offsets.add(asUtcMs(wallTimeAt(probe, timezone)) - probe);
  }
  const matches = [...offsets].map((offset) => naive - offset).filter((ms) => sameWallTime(wallTimeAt(ms, timezone), wanted));
  if (matches.length === 0) return { ok: false, reason: "missing" };
  if (matches.length > 1) return { ok: false, reason: "ambiguous" };
  return { ok: true, iso: new Date(matches[0]).toISOString() };
}

/** Why a typed time was refused, in plain words with an example. */
export function describeTimeProblem(reason: Exclude<ParsedLocalTime, { ok: true }>["reason"]): string {
  if (reason === "missing") return `That time does not exist on that day because the clocks change. Choose another time, for example ${TIME_EXAMPLE}.`;
  if (reason === "ambiguous") return `That time happens twice on that day because the clocks change. Choose a time an hour earlier or later, for example ${TIME_EXAMPLE}.`;
  if (reason === "date") return `That date or time does not exist. Type it like this: ${TIME_EXAMPLE}`;
  if (reason === "timezone") return "The bot's timezone is not set correctly. Ask an administrator to check it.";
  return `Type the date and time like this: ${TIME_EXAMPLE}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** An ISO time shown in `timezone`, e.g. "3 Dec 2026, 14:07". An unreadable time shows as "unknown time". */
export function formatInTimezone(iso: string, timezone: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "unknown time";
  const w = wallTimeAt(ms, isSupportedTimezone(timezone) ? timezone : DEFAULT_TIMEZONE);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${w.day} ${MONTHS[w.month - 1]} ${w.year}, ${two(w.hour)}:${two(w.minute)}`;
}
