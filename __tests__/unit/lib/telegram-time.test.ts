import { describe, it, expect } from "vitest";
import { describeTimeProblem, formatInTimezone, isSupportedTimezone, parseLocalTime, TIME_EXAMPLE } from "@/lib/telegram/time";

const iso = (text: string, zone: string) => {
  const parsed = parseLocalTime(text, zone);
  return parsed.ok ? parsed.iso : `refused:${parsed.reason}`;
};

describe("parseLocalTime", () => {
  it("converts a time in a fixed-offset zone to UTC", () => {
    expect(iso("2026-12-03 14:30", "Africa/Johannesburg")).toBe("2026-12-03T12:30:00.000Z");
    expect(iso("2026-01-01 00:30", "Africa/Johannesburg")).toBe("2025-12-31T22:30:00.000Z");
    expect(iso("2026-12-03 14:30", "UTC")).toBe("2026-12-03T14:30:00.000Z");
    expect(iso("  2026-12-03 14:30  ", "UTC")).toBe("2026-12-03T14:30:00.000Z");
  });

  it("uses the right offset on each side of a clock change (New York)", () => {
    expect(iso("2026-01-15 09:00", "America/New_York")).toBe("2026-01-15T14:00:00.000Z"); // winter, UTC-5
    expect(iso("2026-07-15 09:00", "America/New_York")).toBe("2026-07-15T13:00:00.000Z"); // summer, UTC-4
    expect(iso("2026-03-08 01:59", "America/New_York")).toBe("2026-03-08T06:59:00.000Z"); // last minute before the change
    expect(iso("2026-03-08 03:00", "America/New_York")).toBe("2026-03-08T07:00:00.000Z"); // first minute after
    expect(iso("2026-11-01 00:59", "America/New_York")).toBe("2026-11-01T04:59:00.000Z");
    expect(iso("2026-11-01 02:00", "America/New_York")).toBe("2026-11-01T07:00:00.000Z");
  });

  it("refuses a time the clocks skip, and a time that happens twice", () => {
    expect(iso("2026-03-08 02:30", "America/New_York")).toBe("refused:missing");
    expect(iso("2026-11-01 01:30", "America/New_York")).toBe("refused:ambiguous");
    expect(iso("2026-03-29 01:30", "Europe/London")).toBe("refused:missing");
    expect(iso("2026-10-25 01:30", "Europe/London")).toBe("refused:ambiguous");
  });

  it("handles a half-hour zone and one a day ahead of UTC", () => {
    expect(iso("2026-12-03 05:30", "Asia/Kolkata")).toBe("2026-12-03T00:00:00.000Z");
    expect(iso("2026-12-03 01:00", "Pacific/Auckland")).toBe("2026-12-02T12:00:00.000Z");
  });

  it("refuses anything that is not exactly YYYY-MM-DD HH:MM", () => {
    for (const bad of ["", "tomorrow", "2026-12-03", "14:30", "2026-12-03T14:30", "2026-12-03 14:30:00", "2026/12/03 14:30", "03-12-2026 14:30", "2026-12-3 14:30", "2026-12-03 2:30", "2026-12-03 14:30 PM", "2026-12-03  14:30", "2026-12-03 14:30Z"]) {
      expect(iso(bad, "UTC"), bad).toBe("refused:format");
    }
  });

  it("refuses dates and times that do not exist", () => {
    for (const bad of ["2026-02-30 10:00", "2026-13-01 10:00", "2026-00-10 10:00", "2026-12-32 10:00", "2026-12-03 24:00", "2026-12-03 23:60", "2025-02-29 10:00", "1999-01-01 10:00", "2101-01-01 10:00"]) {
      expect(iso(bad, "UTC"), bad).toBe("refused:date");
    }
    expect(iso("2028-02-29 10:00", "UTC")).toBe("2028-02-29T10:00:00.000Z"); // a real leap day
  });

  it("refuses an unknown timezone", () => {
    expect(iso("2026-12-03 14:30", "Mars/Olympus")).toBe("refused:timezone");
    expect(iso("2026-12-03 14:30", "")).toBe("refused:timezone");
  });

  it("explains each refusal with an example", () => {
    for (const reason of ["format", "date", "missing", "ambiguous"] as const) expect(describeTimeProblem(reason)).toContain(TIME_EXAMPLE);
    expect(describeTimeProblem("timezone")).toMatch(/administrator/);
  });
});

describe("isSupportedTimezone", () => {
  it("accepts known zones and UTC only", () => {
    expect(isSupportedTimezone("Africa/Johannesburg")).toBe(true);
    expect(isSupportedTimezone("UTC")).toBe(true);
    for (const bad of ["", "utc", "Nowhere/City", "+02:00", 2, null, undefined, "A".repeat(200)]) expect(isSupportedTimezone(bad)).toBe(false);
  });
});

describe("formatInTimezone", () => {
  it("shows a stored UTC time in the plugin timezone", () => {
    expect(formatInTimezone("2026-12-03T12:07:00.000Z", "Africa/Johannesburg")).toBe("3 Dec 2026, 14:07");
    expect(formatInTimezone("2026-12-31T23:30:00.000Z", "Africa/Johannesburg")).toBe("1 Jan 2027, 01:30");
    expect(formatInTimezone("2026-07-15T13:00:00.000Z", "America/New_York")).toBe("15 Jul 2026, 09:00");
    expect(formatInTimezone("2026-12-03T00:05:00.000Z", "UTC")).toBe("3 Dec 2026, 00:05");
  });
  it("falls back safely on a bad time or zone", () => {
    expect(formatInTimezone("not a time", "UTC")).toBe("unknown time");
    expect(formatInTimezone("2026-12-03T12:07:00.000Z", "Nowhere/City")).toBe("3 Dec 2026, 12:07");
  });
  it("round-trips with parseLocalTime", () => {
    const parsed = parseLocalTime("2026-06-01 08:15", "America/New_York");
    expect(parsed.ok && formatInTimezone(parsed.iso, "America/New_York")).toBe("1 Jun 2026, 08:15");
  });
});
