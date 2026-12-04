import { describe, it, expect } from "vitest";
import { countdownLabel, durationLabel, maintenanceWindow, maintenanceWindowText } from "@/lib/maintenance-window";
import { AREA_BADGES_SHOWN, areaBadges, badgedCardTitle, noticePlaceRows, noticeTitle, type PublicNotice } from "@/lib/status-notices";
import { bandStateLine, buildStatusView, unknownStatus } from "@/lib/network-status";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const START = "2026-12-09T21:00:00.000Z";
const END = "2026-12-10T02:00:00.000Z";
const startMs = Date.parse(START);
const endMs = Date.parse(END);

const open = (now: number, start: string | null = START, end: string | null = END) =>
  maintenanceWindow({ start, end, now, status: "open" });

describe("maintenanceWindow — phase, countdown and progress", () => {
  it("counts down in days before the start", () => {
    expect(open(startMs - 6 * DAY - 11 * HOUR)).toEqual({ phase: "upcoming", label: "Starts in 6 days", percent: null, durationLabel: "5 hours" });
    expect(open(startMs - DAY)?.label).toBe("Starts in 1 day");
    expect(open(startMs - 2 * DAY)?.label).toBe("Starts in 2 days");
    expect(open(startMs - 2 * DAY + MIN)?.label).toBe("Starts in 1 day 23 h");
    expect(open(startMs - DAY - 5 * HOUR - 10 * MIN)?.label).toBe("Starts in 1 day 5 h");
    expect(open(startMs - DAY - 59 * MIN)?.label).toBe("Starts in 1 day");
  });

  it("counts down in hours and minutes inside the last day", () => {
    expect(open(startMs - 3 * HOUR - 20 * MIN)?.label).toBe("Starts in 3 h 20 min");
    expect(open(startMs - 3 * HOUR)?.label).toBe("Starts in 3 h");
    expect(open(startMs - HOUR)?.label).toBe("Starts in 1 h");
    expect(open(startMs - 20 * MIN)?.label).toBe("Starts in 20 min");
    expect(open(startMs - MIN)?.label).toBe("Starts in 1 min");
    expect(open(startMs - 1)?.label).toBe("Starts in 1 min");
    expect(open(startMs - DAY + 1)?.label).toBe("Starts in 1 day");
  });

  it("copes with a start more than 30 days away", () => {
    expect(open(startMs - 45 * DAY)?.label).toBe("Starts in 45 days");
    expect(open(startMs - 400 * DAY)?.label).toBe("Starts in 400 days");
  });

  it("is under way from the start instant to the end instant, both included", () => {
    expect(open(startMs)).toEqual({ phase: "active", label: "Ends in 5 h", percent: 0, durationLabel: "5 hours" });
    expect(open(startMs + 2 * HOUR + 20 * MIN)).toEqual({ phase: "active", label: "Ends in 2 h 40 min", percent: 47, durationLabel: "5 hours" });
    expect(open(endMs - MIN)).toMatchObject({ phase: "active", label: "Ends in 1 min", percent: 100 });
    expect(open(endMs - 1)).toMatchObject({ phase: "active", label: "Ends in 1 min", percent: 100 });
    expect(open(endMs)).toEqual({ phase: "active", label: "Ends in less than a minute", percent: 100, durationLabel: "5 hours" });
  });

  it("is overdue after the end while the notice is still open", () => {
    expect(open(endMs + 1)).toEqual({ phase: "overdue", label: "Past planned end time", percent: null, durationLabel: "5 hours" });
    expect(open(endMs + 3 * DAY)?.phase).toBe("overdue");
  });

  it("an ended notice has no countdown and no progress, whatever the time", () => {
    for (const now of [startMs - DAY, startMs + HOUR, endMs + HOUR]) {
      expect(maintenanceWindow({ start: START, end: END, now, status: "ended" })).toEqual({
        phase: "done", label: null, percent: null, durationLabel: "5 hours",
      });
    }
  });

  it("keeps the percentage a whole number from 0 to 100", () => {
    for (let step = 0; step <= 300; step += 7) {
      const percent = open(startMs + step * MIN)?.percent;
      expect(Number.isInteger(percent)).toBe(true);
      expect(percent).toBeGreaterThanOrEqual(0);
      expect(percent).toBeLessThanOrEqual(100);
    }
  });

  it("a multi-day window counts the end down in days and reads its length in days", () => {
    const end = "2026-12-12T00:00:00.000Z";
    expect(open(startMs + HOUR, START, end)).toMatchObject({ phase: "active", label: "Ends in 2 days", durationLabel: "2 days 3 hours" });
  });
});

describe("maintenanceWindow — windows that are incomplete or wrong", () => {
  it("draws no band when the end is before the start", () => {
    expect(open(startMs, END, START)).toBeNull();
  });

  it("draws no band when neither time was given", () => {
    expect(open(startMs, null, null)).toBeNull();
  });

  it("draws no band for a time that cannot be read, rather than NaN", () => {
    for (const bad of ["", "not a date", "2026-13-45T99:00:00Z", "NaN"]) {
      expect(open(startMs, bad, END)).toBeNull();
      expect(open(startMs, START, bad)).toBeNull();
      expect(open(startMs, bad, null)).toBeNull();
      expect(open(startMs, null, bad)).toBeNull();
    }
    expect(open(Number.NaN)).toBeNull();
    expect(open(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("with no end: counts down to the start, then reads In progress with no progress value", () => {
    expect(open(startMs - 2 * HOUR, START, null)).toEqual({ phase: "upcoming", label: "Starts in 2 h", percent: null, durationLabel: null });
    expect(open(startMs, START, null)).toEqual({ phase: "active", label: "In progress", percent: null, durationLabel: null });
    expect(open(startMs + 90 * DAY, START, null)?.phase).toBe("active");
  });

  it("with no start: is under way until the end, with no progress value, then overdue", () => {
    expect(open(endMs - 2 * HOUR - 40 * MIN, null, END)).toEqual({ phase: "active", label: "Ends in 2 h 40 min", percent: null, durationLabel: null });
    expect(open(endMs + MIN, null, END)).toMatchObject({ phase: "overdue", label: "Past planned end time" });
  });

  it("a zero-length window has no duration and never divides by zero", () => {
    expect(open(startMs - MIN, START, START)).toEqual({ phase: "upcoming", label: "Starts in 1 min", percent: null, durationLabel: null });
    expect(open(startMs, START, START)).toEqual({ phase: "active", label: "Ends in less than a minute", percent: 100, durationLabel: null });
    expect(open(startMs + 1, START, START)?.phase).toBe("overdue");
  });

  it("never puts NaN, Infinity or undefined in any wording", () => {
    const times = [null, START, END, "", "rubbish"];
    for (const start of times) for (const end of times) for (const now of [startMs - DAY, startMs, endMs, endMs + DAY]) {
      for (const status of ["open", "ended"] as const) {
        const text = JSON.stringify(maintenanceWindow({ start, end, now, status }));
        expect(text).not.toMatch(/NaN|Infinity|undefined|Invalid/);
      }
    }
  });
});

describe("countdownLabel and durationLabel — singular and plural", () => {
  it("countdown", () => {
    expect(countdownLabel(0)).toBe("less than a minute");
    expect(countdownLabel(-5 * MIN)).toBe("less than a minute");
    expect(countdownLabel(Number.NaN)).toBe("less than a minute");
    expect(countdownLabel(MIN)).toBe("1 min");
    expect(countdownLabel(59 * MIN)).toBe("59 min");
    expect(countdownLabel(59 * MIN + 1)).toBe("1 h");
    expect(countdownLabel(23 * HOUR + 59 * MIN)).toBe("23 h 59 min");
    expect(countdownLabel(DAY)).toBe("1 day");
    expect(countdownLabel(DAY + HOUR)).toBe("1 day 1 h");
    expect(countdownLabel(2 * DAY - MIN)).toBe("1 day 23 h");
    expect(countdownLabel(2 * DAY)).toBe("2 days");
    expect(countdownLabel(3 * DAY - MIN)).toBe("2 days");
  });

  it("duration", () => {
    expect(durationLabel(0)).toBeNull();
    expect(durationLabel(-HOUR)).toBeNull();
    expect(durationLabel(Number.NaN)).toBeNull();
    expect(durationLabel(MIN)).toBe("1 min");
    expect(durationLabel(30 * MIN)).toBe("30 min");
    expect(durationLabel(HOUR)).toBe("1 hour");
    expect(durationLabel(5 * HOUR)).toBe("5 hours");
    expect(durationLabel(HOUR + 30 * MIN)).toBe("1 hour 30 min");
    expect(durationLabel(DAY)).toBe("1 day");
    expect(durationLabel(DAY + HOUR)).toBe("1 day 1 hour");
    expect(durationLabel(3 * DAY + 20 * MIN)).toBe("3 days");
  });
});

// Built from local-clock parts, so these read the same in whatever zone the tests run in.
const local = (year: number, month: number, day: number, hour = 0, minute = 0) => new Date(year, month - 1, day, hour, minute);
const iso = (date: Date) => date.toISOString();

describe("maintenanceWindowText — the date block and the range", () => {
  const now = local(2026, 12, 3, 11, 15).getTime();

  it("names both days when the window crosses midnight on another day", () => {
    expect(maintenanceWindowText(iso(local(2026, 12, 9, 23)), iso(local(2026, 12, 10, 4)), now)).toEqual({
      month: "DEC", day: "09", lead: "", start: "Wed 9 Dec, 23:00", end: "Thu 10 Dec, 04:00", range: "Wed 9 Dec, 23:00 to Thu 10 Dec, 04:00",
    });
  });

  it("says Today, and leaves the end's day out, for a window that starts today", () => {
    expect(maintenanceWindowText(iso(local(2026, 12, 3, 22)), iso(local(2026, 12, 4, 2)), now)).toEqual({
      month: "DEC", day: "03", lead: "", start: "Today, 22:00", end: "02:00", range: "Today, 22:00 to 02:00",
    });
    // Exactly 12 hours is still short.
    expect(maintenanceWindowText(iso(local(2026, 12, 3, 20)), iso(local(2026, 12, 4, 8)), now)?.range).toBe("Today, 20:00 to 08:00");
    expect(maintenanceWindowText(iso(local(2026, 12, 3, 13)), iso(local(2026, 12, 3, 15, 30)), now)?.range).toBe("Today, 13:00 to 15:30");
  });

  it("names the end's day when a window that starts today runs past midnight for more than 12 hours", () => {
    expect(maintenanceWindowText(iso(local(2026, 12, 3, 13)), iso(local(2026, 12, 4, 2)), now)?.range).toBe("Today, 13:00 to Fri 4 Dec, 02:00");
    expect(maintenanceWindowText(iso(local(2026, 12, 3, 22)), iso(local(2026, 12, 5, 6)), now)?.range).toBe("Today, 22:00 to Sat 5 Dec, 06:00");
  });

  it("names the day once for a window inside one other day", () => {
    expect(maintenanceWindowText(iso(local(2026, 12, 9, 1)), iso(local(2026, 12, 9, 4, 5)), now)?.range).toBe("Wed 9 Dec, 01:00 to 04:05");
  });

  it("says today, in lower case, when it is not the first word", () => {
    expect(maintenanceWindowText(iso(local(2026, 12, 3, 22)), null, now)?.range).toBe("From today, 22:00");
    expect(maintenanceWindowText(null, iso(local(2026, 12, 3, 22)), now)?.range).toBe("Until today, 22:00");
    expect(maintenanceWindowText(iso(local(2026, 12, 2, 23)), iso(local(2026, 12, 3, 4)), now)?.range).toBe("Wed 2 Dec, 23:00 to today, 04:00");
  });

  it("adds the year when it is not this year", () => {
    expect(maintenanceWindowText(iso(local(2027, 1, 2, 1)), iso(local(2027, 1, 2, 3)), now)).toMatchObject({
      month: "JAN", day: "02", range: "Sat 2 Jan 2027, 01:00 to 03:00",
    });
  });

  it("reads From or Until when one time is missing", () => {
    expect(maintenanceWindowText(iso(local(2026, 12, 9, 23)), null, now)).toEqual({ month: "DEC", day: "09", lead: "From ", start: "Wed 9 Dec, 23:00", end: null, range: "From Wed 9 Dec, 23:00" });
    expect(maintenanceWindowText(null, iso(local(2026, 12, 10, 4)), now)).toEqual({ month: "DEC", day: "10", lead: "Until ", start: null, end: "Thu 10 Dec, 04:00", range: "Until Thu 10 Dec, 04:00" });
  });

  it("gives nothing for times that cannot be read", () => {
    expect(maintenanceWindowText(null, null, now)).toBeNull();
    expect(maintenanceWindowText("rubbish", "", now)).toBeNull();
    expect(maintenanceWindowText(iso(local(2026, 12, 9)), null, Number.NaN)).toBeNull();
  });
});

describe("areaBadges — the badges in a card header", () => {
  const places = {
    fibre: [{ id: "a1", name: "Central" }, { id: "a2", name: "West park" }],
    towers: [{ id: "t1", name: "Water tower" }],
  };

  it("fibre areas first, then towers, then the free-text area as its own kind", () => {
    expect(areaBadges(noticePlaceRows({ area: "Riverside", places }))).toEqual([
      { kind: "area", name: "Central" },
      { kind: "area", name: "West park" },
      { kind: "tower", name: "Water tower" },
      { kind: "other", name: "Riverside" },
    ]);
  });

  it("a notice with only a free-text area gets one badge", () => {
    expect(areaBadges(noticePlaceRows({ area: "Riverside" }))).toEqual([{ kind: "other", name: "Riverside" }]);
  });

  it("a notice with no place gets no badge", () => {
    expect(areaBadges(noticePlaceRows({ area: "" }))).toEqual([]);
    expect(areaBadges([])).toEqual([]);
  });

  it("keeps the towers row label the page already shows, and three badges before +N more", () => {
    expect(noticePlaceRows({ area: "Riverside", places }).map((row) => row.label)).toEqual(["Fibre areas", "Wireless towers", "Other"]);
    expect(AREA_BADGES_SHOWN).toBe(3);
  });
});

describe("badgedCardTitle — the heading of a page card whose places are badges", () => {
  it("outage: the services and the word outage, whatever the kind", () => {
    expect(badgedCardTitle({ services: ["Fibre"], category: "outage", kind: "partial" })).toBe("Fibre outage");
    expect(badgedCardTitle({ services: ["Fibre", "Wireless"], category: "outage", kind: "full" })).toBe("Fibre and Wireless outage");
    expect(badgedCardTitle({ services: ["Fibre", "Wireless", "Voice"], category: "outage", kind: "full" })).toBe("Fibre, Wireless and Voice outage");
  });

  it("maintenance: the type, as the state line words it", () => {
    expect(badgedCardTitle({ services: ["Fibre"], category: "maintenance", kind: "planned" })).toBe("Planned maintenance");
    expect(badgedCardTitle({ services: ["Core", "Fibre"], category: "maintenance", kind: "emergency" })).toBe("Emergency maintenance");
  });

  it("information: worded like its state line", () => {
    expect(badgedCardTitle({ services: ["Fibre", "Voice"], category: "info", kind: null })).toBe("Information • Fibre, Voice");
  });

  it("a General notice, or one with no service, reads as the plain label", () => {
    expect(badgedCardTitle({ services: ["General"], category: "outage", kind: "full" })).toBe("Outage");
    expect(badgedCardTitle({ services: [" general "], category: "outage", kind: "partial" })).toBe("Outage");
    expect(badgedCardTitle({ services: ["General"], category: "info", kind: null })).toBe("Information");
    expect(badgedCardTitle({ services: ["General"], category: "maintenance", kind: "planned" })).toBe("Planned maintenance");
    expect(badgedCardTitle({ services: [], category: "outage", kind: "full" })).toBe("Outage");
  });

  it("bandStateLine: the phase and the services on a card with a phase, otherwise the card's own line", () => {
    expect(bandStateLine({ phaseLabel: "Scheduled", services: ["Fibre"], stateLine: "Planned maintenance • Fibre" })).toBe("Scheduled • Fibre");
    expect(bandStateLine({ phaseLabel: "In progress", services: ["Core", "Fibre"], stateLine: "Emergency maintenance • Core, Fibre" })).toBe("In progress • Core, Fibre");
    expect(bandStateLine({ phaseLabel: null, services: ["Core"], stateLine: "Completed • Core" })).toBe("Completed • Core");
  });

  const notice = (over: Partial<PublicNotice>): PublicNotice => ({
    id: "n1", category: "outage", kind: "partial", services: ["Fibre"], area: "", places: { fibre: [], towers: [] },
    status: "open", scheduledStart: null, scheduledEnd: null, createdAt: "2026-12-03T12:07:00.000Z", resolvedAt: null,
    entries: [{ text: "Down.", at: "2026-12-03T12:07:00.000Z" }], ...over,
  } as PublicNotice);
  const card = (n: PublicNotice) =>
    buildStatusView({ ...unknownStatus("2026-12-03T12:10:00.000Z"), notices: [n] }, "2026-12-03T12:10:00.000Z").outages[0];

  it("is set on a page card with places, and only there; every other heading is unchanged", () => {
    const withArea = notice({ area: "River bend" });
    expect(card(withArea)).toMatchObject({ title: "River bend", badgeTitle: "Fibre outage" });
    expect(noticeTitle(withArea)).toBe("River bend");
    const withPlaces = notice({ services: ["Fibre", "Wireless"], kind: "full", places: { fibre: [{ id: "a", name: "Central" }], towers: [{ id: "t", name: "Water tower" }] } });
    expect(card(withPlaces)).toMatchObject({ title: "Central, Water tower", badgeTitle: "Fibre and Wireless outage" });
    const plain = card(notice({}));
    expect(plain.title).toBe("Fibre");
    expect("badgeTitle" in plain).toBe(false);
  });
});
