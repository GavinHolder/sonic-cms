import { describe, it, expect } from "vitest";
import {
  HERO_FALLBACK_BACKGROUND,
  HERO_INK_DARK,
  HERO_INK_LIGHT,
  MAX_EXTRA_SERVICES,
  STATUS_TAB_EMPTY,
  STATUS_TAB_LABELS,
  THREAD_UPDATES_SHOWN_ENDED,
  THREAD_UPDATES_SHOWN_OPEN,
  buildStatusView,
  cardMatchesService,
  earlierUpdatesLabel,
  heroColoursFor,
  heroInkFor,
  knownServiceNames,
  mergeNoticesIntoStatus,
  normaliseExtraServices,
  noticeState,
  parseNetworkStatus,
  statusTabCounts,
  updateCountLabel,
  threadRows,
  worseState,
  type NetworkStatus,
} from "@/lib/network-status";
import { toPublicNotices, type Notice, type PublicNotice } from "@/lib/status-notices";

const NOW = "2026-12-03T10:00:00.000Z";
const HOUR = 60 * 60 * 1000;
const nowMs = Date.parse(NOW);
const iso = (offsetHours: number) => new Date(nowMs + offsetHours * HOUR).toISOString();

function feed(overrides: Partial<NetworkStatus> = {}): NetworkStatus {
  return {
    state: "operational",
    groups: [
      { name: "Core", state: "operational", since: null },
      { name: "Fibre", state: "operational", since: null },
      { name: "Wireless", state: "operational", since: null },
    ],
    activeIncidents: [],
    recentIncidents: [],
    checkedAt: NOW,
    notices: [],
    generatedAt: NOW,
    banner: [],
    bannerStyle: "bar",
    ...overrides,
  };
}

function notice(overrides: Partial<PublicNotice> = {}): PublicNotice {
  return {
    id: "n1",
    category: "outage",
    kind: "full",
    services: ["Fibre"],
    area: "",
    status: "open",
    createdAt: NOW,
    resolvedAt: null,
    scheduledStart: null,
    scheduledEnd: null,
    entries: [{ text: "Fibre is down.", at: NOW }],
    ...overrides,
  };
}

const maint = (overrides: Partial<PublicNotice> = {}) =>
  notice({ category: "maintenance", kind: "planned", services: ["Core"], ...overrides });
const stateOf = (status: NetworkStatus, name: string) => status.groups.find((g) => g.name === name)?.state;

describe("worseState", () => {
  it("ranks major > degraded > maintenance > operational > unknown", () => {
    expect(worseState("operational", "major")).toBe("major");
    expect(worseState("major", "degraded")).toBe("major");
    expect(worseState("maintenance", "degraded")).toBe("degraded");
    expect(worseState("operational", "maintenance")).toBe("maintenance");
    expect(worseState("unknown", "operational")).toBe("operational");
  });
});

describe("extra services", () => {
  it("accepts text with one per line or comma separated", () => {
    expect(normaliseExtraServices("Voice\n Hosting ,Email\r\n\n")).toEqual(["Voice", "Hosting", "Email"]);
  });
  it("trims, caps the length, and drops blanks, non-strings, General and repeats whatever the case", () => {
    expect(normaliseExtraServices(["  Voice ", "voice", "VOICE", "", 7, null, "General", "general", "x".repeat(60)])).toEqual(["Voice", "x".repeat(40)]);
  });
  it("keeps at most eight", () => {
    const many = Array.from({ length: 20 }, (_, i) => `Service ${i}`);
    expect(normaliseExtraServices(many)).toHaveLength(MAX_EXTRA_SERVICES);
  });
  it.each([null, undefined, 5, {}, true])("gives an empty list for %j", (value) => {
    expect(normaliseExtraServices(value)).toEqual([]);
  });
  it("names that differ only by an invisible character are one service", () => {
    const zeroWidth = String.fromCharCode(0x200b);
    const rightToLeft = String.fromCharCode(0x202e);
    expect(normaliseExtraServices(["Voice", `Vo${zeroWidth}ice`, `${rightToLeft}Voice`, `Voice${String.fromCharCode(0xfeff)}`])).toEqual(["Voice"]);
    expect(knownServiceNames(["Fibre"], [`Fib${zeroWidth}re`, "Voice"])).toEqual(["Fibre", "Voice"]);
  });
  it("knownServiceNames lists feed services first and drops extras that repeat a feed name whatever the case", () => {
    expect(knownServiceNames(["Core", "Fibre"], ["fibre", "Voice", "CORE ", "voice", "Hosting"])).toEqual(["Core", "Fibre", "Voice", "Hosting"]);
    expect(knownServiceNames([], ["Voice"])).toEqual(["Voice"]);
    expect(knownServiceNames(["Core"], [])).toEqual(["Core"]);
  });
});

describe("noticeState", () => {
  it.each([
    ["full outage", notice(), "major"],
    ["partial outage", notice({ kind: "partial" }), "degraded"],
    ["information", notice({ category: "info", kind: null }), null],
    ["resolved outage", notice({ status: "resolved", resolvedAt: NOW }), null],
    ["scheduled maintenance", maint({ scheduledStart: iso(5), scheduledEnd: iso(8) }), null],
    ["maintenance in progress", maint({ scheduledStart: iso(-1), scheduledEnd: iso(2) }), "maintenance"],
    ["emergency maintenance with no times", maint({ kind: "emergency" }), "maintenance"],
    ["overdue maintenance", maint({ scheduledStart: iso(-6), scheduledEnd: iso(-2) }), "maintenance"],
    ["maintenance exactly 24 hours past its end", maint({ scheduledStart: iso(-30), scheduledEnd: iso(-24) }), "maintenance"],
    ["maintenance closed by the safety net", maint({ scheduledStart: iso(-40), scheduledEnd: iso(-25) }), null],
    ["maintenance cleared by staff", maint({ status: "resolved", resolvedAt: NOW, scheduledStart: iso(-1), scheduledEnd: iso(2) }), null],
  ] as const)("%s → %s", (_name, n, expected) => {
    expect(noticeState(n, NOW)).toBe(expected);
  });
});

describe("mergeNoticesIntoStatus", () => {
  it("with no notices and no extras the feed is unchanged", () => {
    const merged = mergeNoticesIntoStatus(feed(), [], NOW);
    expect(merged).toEqual(feed());
  });

  it("a notice sets every service it lists, and the overall state", () => {
    const merged = mergeNoticesIntoStatus(feed(), [notice({ services: ["Fibre", "Wireless"] })], NOW);
    expect(merged.state).toBe("major");
    expect(stateOf(merged, "Fibre")).toBe("major");
    expect(stateOf(merged, "Wireless")).toBe("major");
    expect(stateOf(merged, "Core")).toBe("operational");
    expect(merged.notices).toHaveLength(1);
  });

  it("the worse of several notices and the feed wins per service", () => {
    const base = feed({ state: "degraded", groups: [
      { name: "Core", state: "operational", since: null },
      { name: "Fibre", state: "degraded", since: null },
      { name: "Wireless", state: "major", since: null },
    ] });
    const merged = mergeNoticesIntoStatus(base, [
      notice({ id: "a", kind: "partial", services: ["Core", "Wireless"] }),
      notice({ id: "b", kind: "full", services: ["Core"] }),
      maint({ id: "c", services: ["Fibre"], kind: "emergency" }),
    ], NOW);
    expect(stateOf(merged, "Core")).toBe("major");
    expect(stateOf(merged, "Fibre")).toBe("degraded");
    expect(stateOf(merged, "Wireless")).toBe("major");
    expect(merged.state).toBe("major");
  });

  it("matches service names whatever the case", () => {
    expect(stateOf(mergeNoticesIntoStatus(feed(), [notice({ services: ["fibre"] })], NOW), "Fibre")).toBe("major");
  });

  it("a General notice changes the overall state and no single service", () => {
    const merged = mergeNoticesIntoStatus(feed(), [notice({ kind: "partial", services: ["General"] })], NOW);
    expect(merged.state).toBe("degraded");
    expect(merged.groups.map((g) => g.state)).toEqual(["operational", "operational", "operational"]);
    expect(merged.groups.some((g) => g.name === "General")).toBe(false);
  });

  it("information, resolved notices and scheduled maintenance change nothing", () => {
    const merged = mergeNoticesIntoStatus(feed(), [
      notice({ id: "a", category: "info", kind: null }),
      notice({ id: "b", status: "resolved", resolvedAt: NOW }),
      maint({ id: "c", scheduledStart: iso(5) }),
    ], NOW);
    expect(merged.state).toBe("operational");
    expect(merged.groups).toEqual(feed().groups);
  });

  it("overdue maintenance still affects the state; maintenance closed by the safety net does not", () => {
    const overdue = mergeNoticesIntoStatus(feed(), [maint({ scheduledStart: iso(-6), scheduledEnd: iso(-2) })], NOW);
    expect(overdue.state).toBe("maintenance");
    expect(stateOf(overdue, "Core")).toBe("maintenance");

    const closed = mergeNoticesIntoStatus(feed(), [maint({ scheduledStart: iso(-40), scheduledEnd: iso(-25) })], NOW);
    expect(closed.state).toBe("operational");
    expect(stateOf(closed, "Core")).toBe("operational");
  });

  it("extras are listed after the feed services and are operational unless a notice affects them", () => {
    const quiet = mergeNoticesIntoStatus(feed(), [], NOW, ["Voice", "fibre"]);
    expect(quiet.groups.map((g) => g.name)).toEqual(["Core", "Fibre", "Wireless", "Voice"]);
    expect(stateOf(quiet, "Voice")).toBe("operational");
    expect(quiet.state).toBe("operational");

    const hit = mergeNoticesIntoStatus(feed(), [notice({ kind: "partial", services: ["Fibre", "Voice"] })], NOW, ["Voice"]);
    expect(stateOf(hit, "Voice")).toBe("degraded");
    expect(stateOf(hit, "Fibre")).toBe("degraded");
  });

  it("feed unavailable and no notice that stands for a state: stays unknown", () => {
    const down = feed({ state: "unknown", groups: [] });
    expect(mergeNoticesIntoStatus(down, [], NOW).state).toBe("unknown");
    expect(mergeNoticesIntoStatus(down, [notice({ category: "info", kind: null })], NOW).state).toBe("unknown");
    expect(mergeNoticesIntoStatus(down, [], NOW, ["Voice"]).state).toBe("unknown");
  });

  it("feed unavailable with an open outage notice: the state and the service come from the notice", () => {
    const merged = mergeNoticesIntoStatus(feed({ state: "unknown", groups: [] }), [notice({ kind: "partial", services: ["Fibre", "Voice"] })], NOW);
    expect(merged.state).toBe("degraded");
    expect(merged.groups).toEqual([
      { name: "Fibre", state: "degraded", since: null },
      { name: "Voice", state: "degraded", since: null },
    ]);
  });

  it("records the instant it worked the states out, and the page view uses that same instant", () => {
    const later = iso(3);
    const window = maint({ scheduledStart: iso(2), scheduledEnd: iso(5) });
    const merged = mergeNoticesIntoStatus(feed({ checkedAt: NOW }), [window], later);
    expect(merged.generatedAt).toBe(later);
    expect(merged.checkedAt).toBe(NOW);
    // At checkedAt it would still be "Scheduled"; the state says maintenance, so the card must too.
    expect(merged.state).toBe("maintenance");
    expect(buildStatusView(merged).maintenance[0].phaseLabel).toBe("In progress");
    const round = parseNetworkStatus(JSON.parse(JSON.stringify(merged)));
    expect(round.generatedAt).toBe(later);
    expect(buildStatusView(round).maintenance[0].phaseLabel).toBe("In progress");
    expect(parseNetworkStatus({ ...merged, generatedAt: "nonsense" }).generatedAt).toBe(NOW);
  });

  it("does not change what it was given", () => {
    const base = feed();
    const frozen = JSON.stringify(base);
    mergeNoticesIntoStatus(base, [notice()], NOW, ["Voice"]);
    expect(JSON.stringify(base)).toBe(frozen);
  });
});

describe("buildStatusView — tabs", () => {
  const view = (notices: PublicNotice[], extra: Partial<NetworkStatus> = {}) =>
    buildStatusView(mergeNoticesIntoStatus(feed(extra), notices, NOW), NOW);

  it("labels and empty wording", () => {
    expect(STATUS_TAB_LABELS).toEqual({ outages: "Outages", maintenance: "Maintenance", resolved: "Resolved" });
    expect(STATUS_TAB_EMPTY).toEqual({ outages: "No current outages", maintenance: "No maintenance planned", resolved: "No resolved incidents" });
    expect(view([])).toEqual({ outages: [], maintenance: [], resolved: [] });
  });

  it("puts each kind of notice in its tab", () => {
    const v = view([
      notice({ id: "out" }),
      notice({ id: "info", category: "info", kind: null, services: ["General"] }),
      maint({ id: "sched", scheduledStart: iso(5), scheduledEnd: iso(8) }),
      maint({ id: "running", scheduledStart: iso(-1), scheduledEnd: iso(2) }),
      maint({ id: "overdue", scheduledStart: iso(-6), scheduledEnd: iso(-2) }),
      maint({ id: "auto", scheduledStart: iso(-40), scheduledEnd: iso(-25) }),
      maint({ id: "cleared", status: "resolved", resolvedAt: iso(-1) }),
      notice({ id: "fixed", status: "resolved", resolvedAt: iso(-3) }),
    ]);
    expect(v.outages.map((c) => c.key).sort()).toEqual(["notice-info", "notice-out"]);
    expect(v.maintenance.map((c) => c.key)).toEqual(["notice-overdue", "notice-running", "notice-sched"]);
    expect(v.resolved.map((c) => c.key)).toEqual(["notice-cleared", "notice-fixed", "notice-auto"]);
  });

  it("state lines and headings", () => {
    const v = view([
      notice({ id: "a", services: ["Fibre", "Voice"], area: "Northfield, Southgate" }),
      notice({ id: "b", kind: "partial", services: ["Wireless"], entries: [{ text: "x", at: iso(-1) }] }),
      notice({ id: "c", category: "info", kind: null, services: ["General"], entries: [{ text: "x", at: iso(-2) }] }),
      maint({ id: "d", scheduledStart: iso(5) }),
      maint({ id: "e", kind: "emergency", services: ["Fibre"] }),
      maint({ id: "f", status: "resolved", resolvedAt: iso(-1), services: ["Core", "Fibre"] }),
      notice({ id: "g", status: "resolved", resolvedAt: iso(-2) }),
    ]);
    const by = (key: string) => [...v.outages, ...v.maintenance, ...v.resolved].find((c) => c.key === `notice-${key}`);
    expect(by("a")).toMatchObject({ title: "Northfield, Southgate", stateLine: "Full outage • Fibre, Voice", tone: "down", symbol: "cross" });
    expect(by("b")).toMatchObject({ title: "Wireless", stateLine: "Partly affected • Wireless", tone: "warn" });
    expect(by("c")).toMatchObject({ title: "General", stateLine: "Information • General", general: true, symbol: "info" });
    expect(by("d")).toMatchObject({ stateLine: "Planned maintenance • Core", phaseLabel: "Scheduled", tone: "neutral" });
    expect(by("e")).toMatchObject({ stateLine: "Emergency maintenance • Fibre", phaseLabel: "In progress", tone: "warn", window: null });
    expect(by("f")).toMatchObject({ title: "Core • Fibre", stateLine: "Completed • Core, Fibre", phaseLabel: null, tone: "ok", symbol: "tick" });
    expect(by("g")).toMatchObject({ stateLine: "Resolved • Fibre", tone: "ok" });
  });

  it("overdue maintenance reads In progress to visitors and keeps its window", () => {
    const [card] = view([maint({ scheduledStart: iso(-6), scheduledEnd: iso(-2) })]).maintenance;
    expect(card.phaseLabel).toBe("In progress");
    expect(card.window).toEqual({ start: iso(-6), end: iso(-2) });
  });

  it("maintenance is soonest first; resolved is newest first; entries are newest first", () => {
    const v = view([
      maint({ id: "late", scheduledStart: iso(48) }),
      maint({ id: "soon", scheduledStart: iso(2) }),
      notice({ id: "old", status: "resolved", resolvedAt: iso(-50) }),
      notice({ id: "new", status: "resolved", resolvedAt: iso(-1), entries: [{ text: "first", at: iso(-5) }, { text: "last", at: iso(-1) }] }),
    ]);
    expect(v.maintenance.map((c) => c.key)).toEqual(["notice-soon", "notice-late"]);
    expect(v.resolved.map((c) => c.key)).toEqual(["notice-new", "notice-old"]);
    expect(v.resolved[0].entries.map((e) => e.text)).toEqual(["last", "first"]);
  });

  it("the feed's incidents become cards with standard wording", () => {
    const v = view([], {
      state: "major",
      groups: [
        { name: "Core", state: "operational", since: null },
        { name: "Fibre", state: "major", since: "2026-12-03 09:42:00" },
        { name: "Wireless", state: "degraded", since: "2026-12-03 09:50:00" },
      ],
      activeIncidents: [{ group: "Fibre", startedAt: "2026-12-03 09:42:00" }, { group: "Wireless", startedAt: "2026-12-03 09:50:00" }],
      recentIncidents: [{ group: "Core", startedAt: "2026-12-02 08:00:00", endedAt: "2026-12-02 08:25:00" }],
    });
    expect(v.outages.map((c) => c.stateLine)).toEqual(["Partly affected • Wireless", "Full outage • Fibre"]);
    expect(v.outages[1]).toMatchObject({ source: "feed", title: "Fibre", services: ["Fibre"], tone: "down" });
    expect(v.outages[1].entries[0].text).toContain("Fibre is currently down");
    expect(v.outages[1].entries[0].timeLabel).toContain("09:42");
    expect(v.resolved[0]).toMatchObject({ stateLine: "Resolved • Core", tone: "ok" });
    expect(v.resolved[0].entries[0].text).toBe("Resolved after 25 minutes. Service was restored at 08:25.");
  });

  it("an open outage notice replaces the feed's own card for every service it lists", () => {
    const incidents = {
      activeIncidents: [
        { group: "Fibre", startedAt: "2026-12-03 09:42:00" },
        { group: "Wireless", startedAt: "2026-12-03 09:50:00" },
        { group: "Core", startedAt: "2026-12-03 09:55:00" },
      ],
    };
    const v = view([notice({ services: ["fibre", "Wireless"] })], incidents);
    expect(v.outages.map((c) => c.key)).toEqual(["notice-n1", "feed-active-2-Core"]);
  });

  it("information, maintenance and resolved notices do not hide the feed's card", () => {
    const incidents = { activeIncidents: [{ group: "Fibre", startedAt: "2026-12-03 09:42:00" }] };
    for (const n of [
      notice({ category: "info", kind: null }),
      maint({ services: ["Fibre"], kind: "emergency" }),
      notice({ status: "resolved", resolvedAt: NOW }),
      notice({ services: ["General"] }),
    ]) {
      expect(view([n], incidents).outages.some((c) => c.source === "feed")).toBe(true);
    }
  });

  it("never shows counts or who posted", () => {
    const raw = {
      state: "major", checkedAt: NOW, total: 19, down: 3, show_counts: true,
      groups: [{ name: "Fibre", state: "major", down: 3, total: 9, partial: 1, maintenance: 0, peak_down: 4, peak_total: 9 }],
      active_incidents: [{ group: "Fibre", started_at: "2026-12-03 09:42:00", down: 3, peak_down: 4 }],
      notices: [{ ...notice(), postedBy: "alice", author: "alice@example.com", down: 3 }],
    };
    const parsed = parseNetworkStatus(raw);
    const json = JSON.stringify({ parsed, view: buildStatusView(parsed, NOW) });
    for (const leak of ["alice", "postedBy", "author", "peak_down", "peak_total", "show_counts", "\"down\":", "\"total\":", "\"partial\":"]) {
      expect(json).not.toContain(leak);
    }
    expect(parsed.notices).toHaveLength(1);
  });
});

describe("statusTabCounts: the numbers on the tabs are for every service", () => {
  const v = buildStatusView(mergeNoticesIntoStatus(feed(), [
    notice({ id: "fibre", services: ["Fibre"] }),
    notice({ id: "core", services: ["Core"] }),
    notice({ id: "work", category: "maintenance", kind: "planned", services: ["Core"], scheduledStart: iso(2), scheduledEnd: iso(4) }),
    notice({ id: "done", status: "resolved", resolvedAt: iso(-1), services: ["Fibre"] }),
  ], NOW), NOW);
  const none = { failed: false, total: null, remembered: null };

  it("outages and maintenance count every card of the view, not the picked service's", () => {
    const fibreOnly = v.outages.filter((c) => cardMatchesService(c, "Fibre"));
    expect(fibreOnly.length).toBeLessThan(v.outages.length);
    expect(statusTabCounts(v, none)).toMatchObject({ outages: v.outages.length, maintenance: v.maintenance.length });
  });

  it("resolved: the total of the list for all services when it has arrived", () => {
    expect(statusTabCounts(v, { failed: false, total: 42, remembered: 7 }).resolved).toBe(42);
    expect(statusTabCounts(v, { failed: false, total: 0, remembered: 7 }).resolved).toBe(0);
  });

  it("resolved: the last total known stays while the next answer loads", () => {
    expect(statusTabCounts(v, { failed: false, total: null, remembered: 7 }).resolved).toBe(7);
  });

  it("resolved: the live answer's count before any answer, and when the list cannot be read", () => {
    expect(statusTabCounts(v, none).resolved).toBe(v.resolved.length);
    expect(statusTabCounts(v, { failed: true, total: null, remembered: 7 }).resolved).toBe(v.resolved.length);
    expect(statusTabCounts(v, { failed: true, total: 42, remembered: 7 }).resolved).toBe(v.resolved.length);
  });

  it("an empty view counts nothing", () => {
    expect(statusTabCounts({ outages: [], maintenance: [], resolved: [] }, none)).toEqual({ outages: 0, maintenance: 0, resolved: 0 });
  });
});

describe("cardMatchesService", () => {
  const v = buildStatusView(
    mergeNoticesIntoStatus(feed({ activeIncidents: [{ group: "Core", startedAt: "2026-12-03 09:55:00" }] }), [
      notice({ id: "multi", services: ["Fibre", "Voice"] }),
      notice({ id: "gen", category: "info", kind: null, services: ["General"] }),
    ], NOW),
    NOW,
  );
  const keysFor = (service: string | null) => v.outages.filter((c) => cardMatchesService(c, service)).map((c) => c.key).sort();

  it("All services shows everything", () => {
    expect(keysFor(null)).toEqual(["feed-active-0-Core", "notice-gen", "notice-multi"]);
  });
  it("a notice shows under each of its services, whatever the case", () => {
    expect(keysFor("Fibre")).toEqual(["notice-gen", "notice-multi"]);
    expect(keysFor("voice")).toEqual(["notice-gen", "notice-multi"]);
  });
  it("General notices show under every filter; others only under their own", () => {
    expect(keysFor("Core")).toEqual(["feed-active-0-Core", "notice-gen"]);
    expect(keysFor("Wireless")).toEqual(["notice-gen"]);
  });
});

describe("end to end: stored notices → public → page", () => {
  it("a stored notice reaches the page without ids of entries or anything extra", () => {
    const stored: Notice = {
      id: "s1", category: "maintenance", kind: "planned", services: ["Core"], area: "Eastside", status: "open",
      createdAt: NOW, resolvedAt: null, scheduledStart: iso(-1), scheduledEnd: iso(3),
      entries: [{ id: "e1", text: "Router upgrade.", at: NOW }],
    };
    const status = mergeNoticesIntoStatus(feed(), toPublicNotices([stored], NOW), NOW);
    expect(status.state).toBe("maintenance");
    const round = parseNetworkStatus(JSON.parse(JSON.stringify(status)));
    expect(round.notices).toEqual(status.notices);
    const [card] = buildStatusView(round, NOW).maintenance;
    expect(card).toMatchObject({ title: "Eastside", stateLine: "Planned maintenance • Core", phaseLabel: "In progress" });
  });
});

describe("hero text colour", () => {
  it("picks light text on dark colours and dark text on light colours", () => {
    expect(heroInkFor("#b91c1c")).toMatchObject({ text: HERO_INK_LIGHT, light: true });
    expect(heroInkFor("rgb(19, 31, 66)")).toMatchObject({ text: HERO_INK_LIGHT, light: true });
    expect(heroInkFor("#fde047")).toMatchObject({ text: HERO_INK_DARK, light: false });
    expect(heroInkFor("rgba(255, 255, 255, 1)")).toMatchObject({ text: HERO_INK_DARK });
    expect(heroInkFor("#fff")?.contrast).toBeGreaterThan(15);
  });
  it.each(["", "transparent", "red", "var(--x)", "rgb(300, 0, 0)", "#12345"])("gives null for %j", (value) => {
    expect(heroInkFor(value)).toBeNull();
  });
  it("heroColoursFor keeps a readable brand colour and falls back otherwise", () => {
    expect(heroColoursFor("#b91c1c")).toEqual({ background: null, text: HERO_INK_LIGHT, light: true });
    expect(heroColoursFor("#fde047")).toEqual({ background: null, text: HERO_INK_DARK, light: false });
    expect(heroColoursFor("nonsense")).toEqual({ background: HERO_FALLBACK_BACKGROUND, text: HERO_INK_LIGHT, light: true });
  });
  it("every colour ends with text of at least 4.5:1", () => {
    for (let v = 0; v <= 255; v += 5) {
      const bg = `rgb(${v}, ${v}, ${v})`;
      const colours = heroColoursFor(bg);
      const ink = heroInkFor(colours.background ?? bg);
      expect(ink?.contrast).toBeGreaterThanOrEqual(4.5);
      expect(ink?.text).toBe(colours.text);
    }
  });
});

describe("buildStatusView: updates shown under their incident", () => {
  const messages = (count: number) => Array.from({ length: count }, (_, i) => ({ text: `message ${i}`, at: iso(-10 + i) }));
  const view = (notices: PublicNotice[], extra: Partial<NetworkStatus> = {}) =>
    buildStatusView(mergeNoticesIntoStatus(feed(extra), notices, NOW), NOW);

  it("an open notice: the first message opens, later ones are UPDATEs oldest to newest, two show until asked", () => {
    const card = view([notice({ entries: messages(5) })]).outages[0];
    expect(card.thread?.opening).toEqual({ text: "message 0", at: iso(-10) });
    expect(card.thread?.updates.map((u) => [u.text, u.label])).toEqual([
      ["message 1", "UPDATE"], ["message 2", "UPDATE"], ["message 3", "UPDATE"], ["message 4", "UPDATE"],
    ]);
    expect(card.thread?.collapsedCount).toBe(2);
    // The older newest-first list is still there, unchanged.
    expect(card.entries.map((e) => e.text)).toEqual(["message 4", "message 3", "message 2", "message 1", "message 0"]);
  });

  it("a notice with one message has a thread with no updates", () => {
    const card = view([notice()]).outages[0];
    expect(card.thread).toEqual({ opening: { text: "Fibre is down.", at: NOW }, updates: [], collapsedCount: 2 });
  });

  it("a resolved notice: its closing message is RESOLVED and one update shows until asked", () => {
    const card = view([notice({ status: "resolved", resolvedAt: iso(-1), entries: messages(4) })]).resolved[0];
    expect(card.thread?.updates.map((u) => u.label)).toEqual(["UPDATE", "UPDATE", "RESOLVED"]);
    expect(card.thread?.updates[2].text).toBe("message 3");
    expect(card.thread?.collapsedCount).toBe(1);
  });

  it("maintenance closed by the 24-hour safety net sits under Resolved with nothing marked RESOLVED", () => {
    const card = view([maint({ scheduledStart: iso(-72), scheduledEnd: iso(-48), entries: messages(3) })]).resolved[0];
    expect(card.thread?.updates.map((u) => u.label)).toEqual(["UPDATE", "UPDATE"]);
    expect(card.thread?.collapsedCount).toBe(1);
  });

  it("an incident that only monitoring reported has no thread and is exactly as before", () => {
    const v = view([], {
      state: "major",
      groups: [{ name: "Fibre", state: "major", since: "2026-12-03 09:42:00" }],
      activeIncidents: [{ group: "Fibre", startedAt: "2026-12-03 09:42:00" }],
      recentIncidents: [{ group: "Core", startedAt: "2026-12-02 08:00:00", endedAt: "2026-12-02 08:25:00" }],
    });
    expect(v.outages[0].thread).toBeNull();
    expect(v.resolved[0].thread).toBeNull();
    expect(v.outages[0]).toEqual({
      thread: null,
      key: "feed-active-0-Fibre", source: "feed", services: ["Fibre"], general: false, title: "Fibre", where: [],
      stateLine: "Full outage • Fibre", tone: "down", symbol: "cross", phaseLabel: null, window: null,
      entries: [{ text: v.outages[0].entries[0].text, at: null, timeLabel: v.outages[0].entries[0].timeLabel }],
    });
    expect(v.outages[0].entries[0].text).toContain("Fibre is currently down");
  });

  describe("threadRows: newest first, the first post last", () => {
    const threadOf = (count: number, overrides: Partial<PublicNotice> = {}) => {
      const card = view([notice({ entries: messages(count), ...overrides })]);
      const thread = (card.outages[0] ?? card.resolved[0]).thread;
      if (!thread) throw new Error("no thread");
      return thread;
    };
    const texts = (rows: { text: string }[]) => rows.map((row) => row.text);

    it("one entry: only the first post, nothing to expand", () => {
      expect(threadRows(threadOf(1), false)).toEqual({
        hidden: 0, shown: [{ text: "message 0", at: iso(-10), label: null, position: 0 }], earlier: [],
      });
    });

    it("two entries: the update on top, the first post under it", () => {
      const rows = threadRows(threadOf(2), false);
      expect(rows.shown).toEqual([
        { text: "message 1", at: iso(-9), label: "UPDATE", position: 1 },
        { text: "message 0", at: iso(-10), label: null, position: 0 },
      ]);
      expect([rows.hidden, rows.earlier]).toEqual([0, []]);
    });

    it("exactly at the threshold (first post + two updates): all show, nothing to expand", () => {
      const thread = threadOf(1 + THREAD_UPDATES_SHOWN_OPEN);
      for (const expanded of [false, true]) {
        const rows = threadRows(thread, expanded);
        expect(texts(rows.shown)).toEqual(["message 2", "message 1", "message 0"]);
        expect([rows.hidden, rows.earlier]).toEqual([0, []]);
      }
    });

    it("one over the threshold: the same number show, now the newest; the first post is the one held back", () => {
      const thread = threadOf(4);
      const folded = threadRows(thread, false);
      expect(texts(folded.shown)).toEqual(["message 3", "message 2", "message 1"]);
      expect([folded.hidden, folded.earlier]).toEqual([1, []]);
      const open = threadRows(thread, true);
      expect(open.shown).toEqual(folded.shown);
      expect(open.hidden).toBe(1);
      expect(open.earlier).toEqual([{ text: "message 0", at: iso(-10), label: null, position: 0 }]);
    });

    it("a long thread: the count on the control is what it was, and expanding adds the older ones underneath", () => {
      const thread = threadOf(6);
      const folded = threadRows(thread, false);
      expect(texts(folded.shown)).toEqual(["message 5", "message 4", "message 3"]);
      expect(folded.hidden).toBe(thread.updates.length - THREAD_UPDATES_SHOWN_OPEN);
      const open = threadRows(thread, true);
      expect(texts(open.shown)).toEqual(texts(folded.shown));
      expect(texts(open.earlier)).toEqual(["message 2", "message 1", "message 0"]);
      expect(open.earlier.map((row) => row.label)).toEqual(["UPDATE", "UPDATE", null]);
    });

    it("resolved: the closing message is on top, and an ended incident shows it with one more", () => {
      const thread = threadOf(4, { status: "resolved", resolvedAt: NOW });
      expect(thread.collapsedCount).toBe(THREAD_UPDATES_SHOWN_ENDED);
      const folded = threadRows(thread, false);
      expect(folded.shown.map((row) => [row.text, row.label])).toEqual([["message 3", "RESOLVED"], ["message 2", "UPDATE"]]);
      expect(folded.hidden).toBe(2);
      expect(texts(threadRows(thread, true).earlier)).toEqual(["message 1", "message 0"]);
    });

    it("identical times: the stored order decides, the same way every time", () => {
      const same = iso(-5);
      const entries = ["first", "second", "third", "fourth"].map((text) => ({ text, at: same }));
      const thread = view([notice({ entries })]).outages[0].thread;
      if (!thread) throw new Error("no thread");
      const once = threadRows(thread, true);
      expect(texts([...once.shown, ...once.earlier])).toEqual(["fourth", "third", "second", "first"]);
      expect(threadRows(thread, true)).toEqual(once);
      expect([...once.shown, ...once.earlier].map((row) => row.position)).toEqual([3, 2, 1, 0]);
    });

    it("a count of zero or less can never hide the newest update", () => {
      const thread = { ...threadOf(5), collapsedCount: 0 };
      expect(texts(threadRows(thread, false).shown)).toEqual(["message 4", "message 3"]);
      expect(threadRows(thread, false).hidden).toBe(3);
    });

    it("does not change the thread it is given", () => {
      const thread = threadOf(5);
      const before = JSON.stringify(thread);
      threadRows(thread, true);
      expect(JSON.stringify(thread)).toBe(before);
    });
  });

  it("wording: singular and plural, and no count for none", () => {
    expect(earlierUpdatesLabel(1)).toBe("Show 1 earlier update");
    expect(earlierUpdatesLabel(3)).toBe("Show 3 earlier updates");
    expect(updateCountLabel(0)).toBe("");
    expect(updateCountLabel(1)).toBe("1 update");
    expect(updateCountLabel(4)).toBe("4 updates");
  });
});
