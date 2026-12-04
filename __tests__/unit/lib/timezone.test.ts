import { describe, it, expect, vi, afterEach } from "vitest";
import { asUtcMs, formatterFor, isSupportedTimezone, wallTimeAt } from "@/lib/timezone";
import { isSupportedTimezone as fromTelegram } from "@/lib/telegram/time";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("lib/timezone — one place for zone rules", () => {
  it("the Telegram plugin hands out the very same check", () => {
    expect(fromTelegram).toBe(isSupportedTimezone);
  });

  it("keeps one formatter per zone", () => {
    expect(formatterFor("Africa/Johannesburg")).toBe(formatterFor("Africa/Johannesburg"));
    expect(formatterFor("UTC")).not.toBe(formatterFor("Africa/Johannesburg"));
  });

  it("refuses to build a clock for a zone that does not exist", () => {
    expect(() => formatterFor("Nowhere/City")).toThrow(RangeError);
  });

  it("reads a zone's clock to the second, and turns it back into an instant to the minute", () => {
    const ms = Date.parse("2026-12-31T23:30:45.000Z");
    expect(wallTimeAt(ms, "Africa/Johannesburg")).toEqual({ year: 2027, month: 1, day: 1, hour: 1, minute: 30, second: 45 });
    expect(wallTimeAt(ms, "UTC")).toEqual({ year: 2026, month: 12, day: 31, hour: 23, minute: 30, second: 45 });
    expect(asUtcMs(wallTimeAt(ms, "Africa/Johannesburg"))).toBe(Date.parse("2027-01-01T01:30:00.000Z"));
    expect(asUtcMs({ year: 2026, month: 12, day: 3, hour: 14, minute: 30 })).toBe(Date.parse("2026-12-03T14:30:00.000Z"));
  });
});

describe("isSupportedTimezone — a runtime that cannot list its zones", () => {
  it.each([
    ["throws", () => { throw new RangeError("Invalid key : timeZone"); }],
    ["is missing", undefined],
  ])("still accepts real zones and refuses wrong ones when Intl.supportedValuesOf %s", async (_name, replacement) => {
    vi.resetModules();
    const original = Intl.supportedValuesOf;
    (Intl as { supportedValuesOf: unknown }).supportedValuesOf = replacement;
    try {
      const fresh = await import("@/lib/timezone");
      expect(fresh.isSupportedTimezone("UTC")).toBe(true);
      expect(fresh.isSupportedTimezone("Africa/Johannesburg")).toBe(true);
      expect(fresh.isSupportedTimezone("America/Argentina/Buenos_Aires")).toBe(true);
      for (const bad of ["", "utc", "Nowhere/City", "+02:00", "GMT+2", 2, null, undefined, "A".repeat(200)]) {
        expect(fresh.isSupportedTimezone(bad)).toBe(false);
      }
    } finally {
      (Intl as { supportedValuesOf: unknown }).supportedValuesOf = original;
    }
  });
});
