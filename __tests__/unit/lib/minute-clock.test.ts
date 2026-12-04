import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const BASE = Date.parse("2026-12-04T10:00:20.000Z");

type Clock = typeof import("@/lib/minute-clock");

/** A stand-in for `document`: just what the clock uses. */
function fakeDocument() {
  const handlers = new Set<() => void>();
  const doc = {
    visibilityState: "visible",
    addEventListener: vi.fn((type: string, handler: () => void) => { if (type === "visibilitychange") handlers.add(handler); }),
    removeEventListener: vi.fn((type: string, handler: () => void) => { if (type === "visibilitychange") handlers.delete(handler); }),
  };
  return { doc, handlers, fire: () => handlers.forEach((handler) => handler()) };
}

let clock: Clock;
let page: ReturnType<typeof fakeDocument>;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(BASE);
  page = fakeDocument();
  vi.stubGlobal("document", page.doc);
  vi.resetModules();
  clock = await import("@/lib/minute-clock");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("lib/minute-clock — one shared clock that ticks on the minute", () => {
  it("reads the time when first asked and keeps that reading until a tick", () => {
    expect(clock.minuteNow()).toBe(BASE);
    vi.setSystemTime(BASE + 5_000);
    expect(clock.minuteNow()).toBe(BASE);
  });

  it("ticks on the next minute boundary, then every minute, and tells every listener", () => {
    const a = vi.fn();
    const b = vi.fn();
    const stopA = clock.subscribeMinute(a);
    const stopB = clock.subscribeMinute(b);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(39_000);
    expect(a).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_010);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    // 20 s past the minute at the start, so the first tick is just after 10:01:00.
    expect(Math.floor(clock.minuteNow() / 60_000)).toBe(Math.floor(BASE / 60_000) + 1);
    expect(clock.minuteNow() % 60_000).toBeLessThan(100);

    vi.advanceTimersByTime(60_000);
    expect(a).toHaveBeenCalledTimes(2);
    expect(clock.minuteNow() % 60_000).toBeLessThan(100);
    expect(vi.getTimerCount()).toBe(1);
    stopA();
    stopB();
  });

  it("the last unsubscribe clears the timer and the visibility listener; an earlier one does not", () => {
    const stopA = clock.subscribeMinute(vi.fn());
    const stopB = clock.subscribeMinute(vi.fn());
    expect(page.doc.addEventListener).toHaveBeenCalledTimes(1);
    stopA();
    expect(vi.getTimerCount()).toBe(1);
    expect(page.handlers.size).toBe(1);
    stopB();
    expect(vi.getTimerCount()).toBe(0);
    expect(page.handlers.size).toBe(0);
    // Stopping twice is harmless.
    stopB();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("subscribe, unsubscribe, subscribe again (StrictMode) leaves exactly one timer and one listener", () => {
    const listener = vi.fn();
    clock.subscribeMinute(listener)();
    const stop = clock.subscribeMinute(listener);
    expect(vi.getTimerCount()).toBe(1);
    expect(page.handlers.size).toBe(1);
    vi.advanceTimersByTime(60_000);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a new first subscriber gets a fresh reading, not the one left from before", () => {
    clock.subscribeMinute(vi.fn())();
    vi.setSystemTime(BASE + 3_600_000);
    const stop = clock.subscribeMinute(vi.fn());
    expect(clock.minuteNow()).toBe(BASE + 3_600_000);
    stop();
  });

  it("refreshes at once when the page becomes visible again, and keeps one timer", () => {
    const listener = vi.fn();
    const stop = clock.subscribeMinute(listener);
    // The tab was in the background and its timers did not run.
    vi.setSystemTime(BASE + 10 * 60_000 + 7_000);
    page.doc.visibilityState = "hidden";
    page.fire();
    expect(listener).not.toHaveBeenCalled();
    page.doc.visibilityState = "visible";
    page.fire();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(clock.minuteNow()).toBe(BASE + 10 * 60_000 + 7_000);
    expect(vi.getTimerCount()).toBe(1);
    stop();
  });

  it("works where there is no document", async () => {
    vi.unstubAllGlobals();
    vi.resetModules();
    const plain: Clock = await import("@/lib/minute-clock");
    const listener = vi.fn();
    const stop = plain.subscribeMinute(listener);
    vi.advanceTimersByTime(60_000);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
