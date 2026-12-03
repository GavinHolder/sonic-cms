import { describe, it, expect } from "vitest";
import {
  BANNER_TONE_COLOURS,
  MAX_BANNER_ITEMS,
  MAX_BANNER_SUMMARY,
  addDismissed,
  bannerBreakdown,
  bannerHeadline,
  bannerLook,
  buildBanner,
  combinedDismissKey,
  dismissKey,
  isSiteNoticeStyle,
  parseDismissed,
  readSiteNoticeSettings,
  sanitiseBanner,
  truncateSummary,
  visibleBannerItems,
  type BannerItem,
  type SiteNoticeSettings,
} from "@/lib/site-notices";
import { heroInkFor, parseNetworkStatus } from "@/lib/network-status";
import type { Notice } from "@/lib/status-notices";

const NOW = "2026-12-03T10:00:00.000Z";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const nowMs = Date.parse(NOW);
const at = (offsetMs: number) => new Date(nowMs + offsetMs).toISOString();

const ALL: SiteNoticeSettings = { outages: true, maintenanceInProgress: true, maintenanceUpcoming: true, style: "bar", active: true };
const only = (key: "outages" | "maintenanceInProgress" | "maintenanceUpcoming"): SiteNoticeSettings => ({
  outages: false, maintenanceInProgress: false, maintenanceUpcoming: false, style: "bar", active: true, [key]: true,
});

function notice(id: string, overrides: Partial<Notice> = {}): Notice {
  return {
    id, category: "outage", kind: "full", services: ["Fibre"], area: "", status: "open",
    createdAt: at(-2 * HOUR), resolvedAt: null, scheduledStart: null, scheduledEnd: null,
    entries: [{ id: "e1", text: "Fibre is down.", at: at(-2 * HOUR) }],
    ...overrides,
  };
}
const maint = (id: string, overrides: Partial<Notice> = {}) =>
  notice(id, { category: "maintenance", kind: "planned", services: ["Core"], ...overrides });
const ids = (items: BannerItem[]) => items.map((i) => i.id);

function item(overrides: Partial<BannerItem> = {}): BannerItem {
  return {
    id: "n1", category: "outage", kind: "full", phase: null, services: ["Fibre"], area: "",
    summary: "Fibre is down.", updatedAt: NOW, scheduledStart: null, scheduledEnd: null,
    ...overrides,
  };
}

describe("settings", () => {
  it("everything is off by default, and the style defaults to bar", () => {
    for (const config of [null, undefined, {}, "x", [], { statusEnabled: true }]) {
      expect(readSiteNoticeSettings(config)).toEqual({ outages: false, maintenanceInProgress: false, maintenanceUpcoming: false, style: "bar", active: false });
    }
  });

  it("reads each switch and the style", () => {
    expect(readSiteNoticeSettings({ statusEnabled: true, noticeShowOutages: true, noticeShowMaintenanceUpcoming: true, noticeStyle: "popup" })).toEqual({
      outages: true, maintenanceInProgress: false, maintenanceUpcoming: true, style: "popup", active: true,
    });
  });

  it("nothing is on unless the status feature itself is on", () => {
    const switches = { noticeShowOutages: true, noticeShowMaintenanceInProgress: true, noticeShowMaintenanceUpcoming: true };
    expect(readSiteNoticeSettings(switches).active).toBe(false);
    expect(readSiteNoticeSettings({ ...switches, statusEnabled: "true" }).active).toBe(false);
    expect(readSiteNoticeSettings({ ...switches, statusEnabled: true }).active).toBe(true);
  });

  it("only real true counts as on, and unknown styles fall back to bar", () => {
    const s = readSiteNoticeSettings({ statusEnabled: true, noticeShowOutages: "yes", noticeShowMaintenanceInProgress: 1, noticeStyle: "modal" });
    expect(s).toMatchObject({ outages: false, maintenanceInProgress: false, style: "bar", active: false });
    expect(isSiteNoticeStyle("bar")).toBe(true);
    expect(isSiteNoticeStyle("popup")).toBe(true);
    for (const bad of ["Bar", "", null, 1, ["bar"]]) expect(isSiteNoticeStyle(bad)).toBe(false);
  });
});

describe("buildBanner — what qualifies", () => {
  const list = [
    notice("out"),
    notice("partial", { kind: "partial" }),
    notice("info", { category: "info", kind: null }),
    notice("resolved", { status: "resolved", resolvedAt: at(-HOUR) }),
    maint("running", { scheduledStart: at(-HOUR), scheduledEnd: at(2 * HOUR) }),
    maint("emergency", { kind: "emergency" }),
    maint("overdue", { scheduledStart: at(-6 * HOUR), scheduledEnd: at(-2 * HOUR) }),
    maint("auto-closed", { scheduledStart: at(-40 * HOUR), scheduledEnd: at(-25 * HOUR) }),
    maint("cleared", { status: "resolved", resolvedAt: at(-HOUR), scheduledStart: at(-3 * HOUR) }),
    maint("soon", { scheduledStart: at(DAY) }),
    maint("far", { scheduledStart: at(10 * DAY) }),
  ];

  it("switches off → nothing, whatever is open", () => {
    expect(buildBanner(list, { ...ALL, outages: false, maintenanceInProgress: false, maintenanceUpcoming: false, active: false }, NOW)).toEqual([]);
    expect(buildBanner(list, { ...ALL, active: false }, NOW)).toEqual([]);
    expect(buildBanner(list, readSiteNoticeSettings({}), NOW)).toEqual([]);
  });

  it("outages switch: open outage notices only", () => {
    expect(ids(buildBanner(list, only("outages"), NOW))).toEqual(["out", "partial"]);
  });

  it("in-progress switch: maintenance under way or overdue (overdue reads as in progress)", () => {
    const out = buildBanner(list, only("maintenanceInProgress"), NOW);
    expect(ids(out).sort()).toEqual(["emergency", "overdue", "running"]);
    expect(out.every((i) => i.phase === "in_progress")).toBe(true);
  });

  it("upcoming switch: scheduled maintenance starting within 3 days", () => {
    const out = buildBanner(list, only("maintenanceUpcoming"), NOW);
    expect(ids(out)).toEqual(["soon"]);
    expect(out[0].phase).toBe("scheduled");
  });

  it("information, resolved, cleared and auto-closed notices never show", () => {
    const shown = ids(buildBanner(list, { ...ALL }, NOW).concat(buildBanner(list.slice(5), ALL, NOW)));
    for (const never of ["info", "resolved", "auto-closed", "cleared", "far"]) expect(shown).not.toContain(never);
  });

  it.each([
    ["exactly 3 days away", 3 * DAY, true],
    ["one millisecond over 3 days", 3 * DAY + 1, false],
    ["just under 3 days", 3 * DAY - 1, true],
    ["one minute away", 60 * 1000, true],
    ["4 days away", 4 * DAY, false],
  ])("upcoming window: %s", (_name, offset, shows) => {
    const out = buildBanner([maint("m", { scheduledStart: at(offset) })], only("maintenanceUpcoming"), NOW);
    expect(out.length === 1).toBe(shows);
  });

  it("at its start time maintenance stops being upcoming and is in progress", () => {
    const starting = [maint("m", { scheduledStart: NOW, scheduledEnd: at(2 * HOUR) })];
    expect(buildBanner(starting, only("maintenanceUpcoming"), NOW)).toEqual([]);
    expect(buildBanner(starting, only("maintenanceInProgress"), NOW)[0].phase).toBe("in_progress");
  });

  it("accepts the time as a number too", () => {
    expect(ids(buildBanner(list, only("outages"), nowMs))).toEqual(["out", "partial"]);
  });
});

describe("buildBanner — order, cap and contents", () => {
  it("full outages, partial outages, maintenance in progress, then upcoming soonest first", () => {
    const out = buildBanner([
      maint("up-late", { scheduledStart: at(2 * DAY) }),
      maint("running", { kind: "emergency" }),
      notice("partial", { kind: "partial" }),
      maint("up-soon", { scheduledStart: at(DAY) }),
      notice("full"),
    ], ALL, NOW);
    expect(ids(out)).toEqual(["full", "partial", "running", "up-soon", "up-late"]);
  });

  it("within outages the most recently updated is first", () => {
    const out = buildBanner([
      notice("older", { entries: [{ id: "e", text: "a", at: at(-5 * HOUR) }] }),
      notice("newer", { entries: [{ id: "e", text: "b", at: at(-HOUR) }] }),
    ], ALL, NOW);
    expect(ids(out)).toEqual(["newer", "older"]);
  });

  it("sends at most five, keeping the most important", () => {
    const many = [
      ...Array.from({ length: 4 }, (_, i) => maint(`up${i}`, { scheduledStart: at((i + 1) * HOUR) })),
      ...Array.from({ length: 4 }, (_, i) => notice(`out${i}`)),
    ];
    const out = buildBanner(many, ALL, NOW);
    expect(out).toHaveLength(MAX_BANNER_ITEMS);
    expect(out.filter((i) => i.category === "outage")).toHaveLength(4);
    expect(out[4].id).toBe("up0");
  });

  it("the summary is the latest update that is not a closing message, with its time", () => {
    const reopened = notice("n", { entries: [
      { id: "a", text: "Fibre is down.", at: at(-5 * HOUR) },
      { id: "b", text: "This issue has been resolved.", at: at(-3 * HOUR), closing: true },
    ] });
    expect(buildBanner([reopened], ALL, NOW)[0]).toMatchObject({ summary: "Fibre is down.", updatedAt: at(-5 * HOUR) });

    const followed = notice("n", { entries: [
      { id: "a", text: "Fibre is down.", at: at(-5 * HOUR) },
      { id: "b", text: "Engineers are on site.", at: at(-HOUR) },
    ] });
    expect(buildBanner([followed], ALL, NOW)[0]).toMatchObject({ summary: "Engineers are on site.", updatedAt: at(-HOUR) });
  });

  it("each item has exactly the allow-listed fields: no entry ids, no author, no counts", () => {
    const stored = { ...notice("n", { area: "Northfield", services: ["Fibre", "Voice"] }), postedBy: "alice", author: "alice@example.com", total: 9 } as Notice;
    const [out] = buildBanner([stored], ALL, NOW);
    expect(Object.keys(out).sort()).toEqual(["area", "category", "id", "kind", "phase", "scheduledEnd", "scheduledStart", "services", "summary", "updatedAt"]);
    expect(out).toMatchObject({ category: "outage", kind: "full", phase: null, services: ["Fibre", "Voice"], area: "Northfield" });
    const json = JSON.stringify(out);
    for (const leak of ["alice", "postedBy", "author", "total", "e1", "entries"]) expect(json).not.toContain(leak);
  });

  it("does not change the list it was given", () => {
    const list = [notice("a"), maint("b", { kind: "emergency" })];
    const frozen = JSON.stringify(list);
    buildBanner(list, ALL, NOW);
    expect(JSON.stringify(list)).toBe(frozen);
  });
});

describe("truncateSummary", () => {
  it("leaves short text alone and joins lines", () => {
    expect(truncateSummary("Engineers are on site.")).toBe("Engineers are on site.");
    expect(truncateSummary("Line one.\nLine two.")).toBe("Line one. Line two.");
    expect(truncateSummary("x".repeat(MAX_BANNER_SUMMARY))).toHaveLength(MAX_BANNER_SUMMARY);
  });

  it("cuts on a word boundary, ends with an ellipsis and never exceeds the limit", () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const out = truncateSummary(long);
    expect(out.length).toBeLessThanOrEqual(MAX_BANNER_SUMMARY);
    expect(out.endsWith("…")).toBe(true);
    expect(long.startsWith(out.slice(0, -1))).toBe(true);
    // The cut is between words: what was kept ends with a whole word.
    expect(long[out.length - 1]).toBe(" ");
  });

  it("drops trailing punctuation before the ellipsis", () => {
    const text = `${"a".repeat(60)} ${"b".repeat(60)}, ${"c".repeat(60)}`;
    expect(truncateSummary(text)).toBe(`${"a".repeat(60)} ${"b".repeat(60)}…`);
  });

  it("a single very long word is cut hard", () => {
    const out = truncateSummary("x".repeat(500));
    expect(out).toHaveLength(MAX_BANNER_SUMMARY);
    expect(out.endsWith("…")).toBe(true);
  });

  it("respects a custom limit", () => {
    expect(truncateSummary("one two three four five", 12)).toBe("one two…");
  });
});

describe("sanitiseBanner", () => {
  it("keeps a well-formed list as it is", () => {
    const list = buildBanner([notice("a", { area: "Northfield" }), maint("b", { scheduledStart: at(DAY), scheduledEnd: at(DAY + HOUR) })], ALL, NOW);
    expect(sanitiseBanner(JSON.parse(JSON.stringify(list)))).toEqual(list);
  });

  it.each([null, undefined, "x", 5, {}, { banner: [] }])("gives an empty list for %j", (raw) => {
    expect(sanitiseBanner(raw)).toEqual([]);
  });

  it("drops extra fields and cleans the text", () => {
    const nul = String.fromCharCode(0);
    const zeroWidth = String.fromCharCode(0x200b);
    const [out] = sanitiseBanner([{ ...item(), postedBy: "alice", down: 3, entries: [{ id: "e1" }], area: `North${nul}field`, services: [`Fib${zeroWidth}re`, 7, ""], summary: `Down${nul}.\nMore soon.` }]);
    expect(Object.keys(out).sort()).toEqual(["area", "category", "id", "kind", "phase", "scheduledEnd", "scheduledStart", "services", "summary", "updatedAt"]);
    expect(out).toMatchObject({ area: "North field", services: ["Fibre"], summary: "Down . More soon." });
    expect(JSON.stringify(out)).not.toContain("alice");
  });

  it.each([
    ["no id", { ...item(), id: "" }],
    ["information", { ...item(), category: "info" }],
    ["a type from another category", { ...item(), kind: "planned" }],
    ["no type", { ...item(), kind: null }],
    ["maintenance with no phase", { ...item(), category: "maintenance", kind: "planned", phase: null }],
    ["maintenance with an unknown phase", { ...item(), category: "maintenance", kind: "planned", phase: "overdue" }],
    ["an unreadable time", { ...item(), updatedAt: "yesterday" }],
    ["no services", { ...item(), services: [] }],
    ["no summary", { ...item(), summary: "  " }],
    ["not an object", "junk"],
  ])("drops an item with %s", (_name, bad) => {
    expect(sanitiseBanner([bad, item({ id: "good" })]).map((i) => i.id)).toEqual(["good"]);
  });

  it("caps the list at five, shortens an oversize summary and ignores a window on an outage", () => {
    expect(sanitiseBanner(Array.from({ length: 30 }, (_, i) => item({ id: `n${i}` })))).toHaveLength(MAX_BANNER_ITEMS);
    const [out] = sanitiseBanner([{ ...item(), summary: "word ".repeat(200), scheduledStart: NOW, scheduledEnd: NOW, phase: "in_progress" }]);
    expect(out.summary.length).toBeLessThanOrEqual(MAX_BANNER_SUMMARY);
    expect(out).toMatchObject({ phase: null, scheduledStart: null, scheduledEnd: null });
  });

  it("parseNetworkStatus re-checks the banner the proxy sent", () => {
    const raw = { state: "major", groups: [], checkedAt: NOW, banner: [{ ...item(), postedBy: "alice", total: 4 }, { id: "x" }] };
    const parsed = parseNetworkStatus(raw);
    expect(parsed.banner).toEqual([item()]);
    expect(parseNetworkStatus({ state: "operational", checkedAt: NOW }).banner).toEqual([]);
    expect(parseNetworkStatus("<html>").banner).toEqual([]);
  });
});

describe("wording and look", () => {
  it("headline: the kind of notice, then the area when given, otherwise the services", () => {
    expect(bannerHeadline(item({ area: "Northfield" }))).toBe("Outage: Northfield");
    expect(bannerHeadline(item({ services: ["Fibre", "Voice"] }))).toBe("Outage: Fibre, Voice");
    expect(bannerHeadline(item({ kind: "partial", services: ["Wireless"] }))).toBe("Partly affected: Wireless");
    expect(bannerHeadline(item({ category: "maintenance", kind: "planned", phase: "in_progress", services: ["Core"] }))).toBe("Maintenance in progress: Core");
    expect(bannerHeadline(item({ category: "maintenance", kind: "emergency", phase: "in_progress", area: "Eastside" }))).toBe("Maintenance in progress: Eastside");
    expect(bannerHeadline(item({ category: "maintenance", kind: "planned", phase: "scheduled" }))).toBe("Planned maintenance: Fibre");
  });

  it("each kind has its own colour AND its own icon", () => {
    expect(bannerLook(item())).toEqual({ tone: "down", icon: "alert" });
    expect(bannerLook(item({ kind: "partial" }))).toEqual({ tone: "down", icon: "alert" });
    expect(bannerLook(item({ category: "maintenance", kind: "planned", phase: "in_progress" }))).toEqual({ tone: "warn", icon: "tool" });
    expect(bannerLook(item({ category: "maintenance", kind: "planned", phase: "scheduled" }))).toEqual({ tone: "sched", icon: "calendar" });
  });

  it("white text is at least 4.5:1 on every tone", () => {
    for (const colour of Object.values(BANNER_TONE_COLOURS)) {
      const ink = heroInkFor(colour);
      expect(ink?.light).toBe(true);
      expect(ink?.contrast).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("the combined form says how many of each, in plain words", () => {
    const outage = item();
    const running = item({ id: "m", category: "maintenance", kind: "planned", phase: "in_progress" });
    const upcoming = item({ id: "u", category: "maintenance", kind: "planned", phase: "scheduled" });
    expect(bannerBreakdown([outage, running])).toBe("1 outage and 1 maintenance in progress");
    expect(bannerBreakdown([outage, item({ id: "o2", kind: "partial" })])).toBe("2 outages");
    expect(bannerBreakdown([outage, running, upcoming])).toBe("1 outage, 1 maintenance in progress and 1 planned maintenance");
    expect(bannerBreakdown([running, item({ ...running, id: "m2" }), upcoming])).toBe("2 maintenance in progress and 1 planned maintenance");
    expect(bannerBreakdown([])).toBe("");
  });

  it("the combined form takes its look from the most important notice", () => {
    const out = buildBanner([maint("up", { scheduledStart: at(DAY) }), maint("run", { kind: "emergency" }), notice("out", { kind: "partial" })], ALL, NOW);
    expect(bannerLook(out[0]).tone).toBe("down");
    expect(bannerLook(buildBanner([maint("up", { scheduledStart: at(DAY) }), maint("run", { kind: "emergency" })], ALL, NOW)[0]).tone).toBe("warn");
  });
});

describe("dismissal", () => {
  const a = item({ id: "a", updatedAt: "2026-12-03T09:00:00.000Z" });
  const b = item({ id: "b", updatedAt: "2026-12-03T09:30:00.000Z" });

  it("a key is the notice id plus the time of its latest update", () => {
    expect(dismissKey(a)).toBe("a@2026-12-03T09:00:00.000Z");
    expect(dismissKey({ ...a, updatedAt: NOW })).not.toBe(dismissKey(a));
  });

  it("the combined key is its members' keys, sorted, whatever order they arrive in", () => {
    expect(combinedDismissKey([b, a])).toBe(combinedDismissKey([a, b]));
    expect(combinedDismissKey([a, b])).toBe("a@2026-12-03T09:00:00.000Z|b@2026-12-03T09:30:00.000Z");
    expect(combinedDismissKey([a, { ...b, updatedAt: NOW }])).not.toBe(combinedDismissKey([a, b]));
    expect(combinedDismissKey([a])).toBe(dismissKey(a));
  });

  it("a dismissed notice stays hidden until a newer update is posted on it", () => {
    const dismissed = addDismissed([], [a]);
    expect(visibleBannerItems([a, b], dismissed)).toEqual([b]);
    expect(visibleBannerItems([a], dismissed)).toEqual([]);
    const updated = { ...a, updatedAt: NOW, summary: "New update." };
    expect(visibleBannerItems([updated], dismissed)).toEqual([updated]);
  });

  it("dismissing the combined form hides every member; a new member shows again", () => {
    const dismissed = addDismissed([], [a, b]);
    expect(visibleBannerItems([a, b], dismissed)).toEqual([]);
    expect(visibleBannerItems([b, a], dismissed)).toEqual([]);
    const c = item({ id: "c" });
    expect(visibleBannerItems([a, b, c], dismissed)).toEqual([c]);
  });

  it("addDismissed does not repeat keys, does not change its input, and keeps only the newest 50", () => {
    const start = [dismissKey(a)];
    const next = addDismissed(start, [a, b]);
    expect(next).toEqual([dismissKey(b), dismissKey(a)].sort());
    expect(start).toEqual([dismissKey(a)]);
    let list: string[] = [];
    for (let i = 0; i < 80; i += 1) list = addDismissed(list, [item({ id: `n${i}` })]);
    expect(list).toHaveLength(50);
    expect(list.at(-1)).toBe(dismissKey(item({ id: "n79" })));
    expect(list).not.toContain(dismissKey(item({ id: "n0" })));
  });

  it("parseDismissed reads the stored list and treats anything unreadable as empty", () => {
    expect(parseDismissed(JSON.stringify(["a@x", "b@y"]))).toEqual(["a@x", "b@y"]);
    expect(parseDismissed(JSON.stringify(["a@x", 7, null, "k".repeat(500)]))).toEqual(["a@x"]);
    for (const bad of [null, "", "{not json", "{}", "\"text\"", "7"]) expect(parseDismissed(bad)).toEqual([]);
    expect(parseDismissed(JSON.stringify(Array.from({ length: 90 }, (_, i) => `k${i}`)))).toHaveLength(50);
  });
});
