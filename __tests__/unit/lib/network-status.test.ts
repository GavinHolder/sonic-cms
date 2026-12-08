import { describe, it, expect } from "vitest";
import {
  NETWORK_STATES,
  STATUS_META,
  MAX_GROUPS,
  MAX_INCIDENTS,
  normaliseState,
  sanitiseStatusFeed,
  parseNetworkStatus,
  unknownStatus,
  validateStatusFeedUrl,
  isPrivateAddress,
  formatStatusTime,
  incidentMinutes,
  readNavbarStatusSettings,
} from "@/lib/network-status";

const NOW = "2026-12-03T10:10:00.000Z";

const FEED = {
  enabled: true,
  title: "Network status",
  state: "operational",
  generated_at: "2026-12-03 10:10:00",
  show_counts: true,
  groups: [
    { name: "Core", state: "operational", down: 0, total: 19, partial: 0, maintenance: 0, since: "2026-11-30 21:29:41" },
    { name: "Access", state: "degraded", down: 2, total: 40, partial: 1, maintenance: 0, since: "2026-12-03 09:42:00" },
  ],
  active_incidents: [{ group: "Access", started_at: "2026-12-03 09:42:00", peak_down: 2, peak_total: 40 }],
  recent_incidents: [
    { group: "Core", started_at: "2026-11-30 21:17:41", ended_at: "2026-11-30 21:29:41", peak_down: 1, peak_total: 19 },
  ],
};

const COUNT_KEYS = ["down", "total", "partial", "maintenance", "peak_down", "peak_total", "show_counts"];

describe("sanitiseStatusFeed", () => {
  it("returns only the sanitised shape", () => {
    const out = sanitiseStatusFeed(FEED, NOW);
    expect(out).toEqual({
      state: "operational",
      groups: [
        { name: "Core", state: "operational", since: "2026-11-30 21:29:41" },
        { name: "Access", state: "degraded", since: "2026-12-03 09:42:00" },
      ],
      activeIncidents: [{ group: "Access", startedAt: "2026-12-03 09:42:00" }],
      recentIncidents: [{ group: "Core", startedAt: "2026-11-30 21:17:41", endedAt: "2026-11-30 21:29:41" }],
      historyEnabled: false,
      checkedAt: NOW,
      notices: [],
      generatedAt: NOW,
      banner: [],
      bannerStyle: "bar",
    });
  });

  it("strips every device-count field at every level", () => {
    const json = JSON.stringify(sanitiseStatusFeed(FEED, NOW));
    for (const key of COUNT_KEYS) expect(json).not.toContain(`"${key}"`);
    expect(json).not.toContain("19");
    expect(json).not.toContain("40");
    expect(Object.keys(sanitiseStatusFeed(FEED, NOW)).sort()).toEqual(
      ["activeIncidents", "banner", "bannerStyle", "checkedAt", "generatedAt", "groups", "historyEnabled", "notices", "recentIncidents", "state"],
    );
  });

  it.each(NETWORK_STATES)("passes through upstream state %s", (state) => {
    expect(sanitiseStatusFeed({ ...FEED, state }, NOW).state).toBe(state);
  });

  it.each(["OPERATIONAL", "ok", "", "up", 1, null, undefined, {}, ["operational"]])(
    "maps unrecognised state %j to unknown",
    (state) => {
      expect(sanitiseStatusFeed({ ...FEED, state }, NOW).state).toBe("unknown");
    },
  );

  it.each([null, undefined, "text", 42, [], true])("malformed root %j gives unknown with empty lists", (raw) => {
    expect(sanitiseStatusFeed(raw, NOW)).toEqual(unknownStatus(NOW));
  });

  it("treats an upstream feed that reports itself disabled as unknown", () => {
    expect(sanitiseStatusFeed({ ...FEED, enabled: false }, NOW)).toEqual(unknownStatus(NOW));
  });

  it("tolerates missing or non-array groups and incidents", () => {
    const out = sanitiseStatusFeed({ state: "major", groups: "nope", active_incidents: null }, NOW);
    expect(out.state).toBe("major");
    expect(out.groups).toEqual([]);
    expect(out.activeIncidents).toEqual([]);
    expect(out.recentIncidents).toEqual([]);
  });

  it("drops malformed entries and coerces bad fields", () => {
    const out = sanitiseStatusFeed(
      {
        state: "degraded",
        groups: [null, "x", { name: 5 }, { name: "  ", state: "major" }, { name: "Edge", state: "bogus", since: "<script>" }],
        active_incidents: [{ group: "", started_at: "2026-12-03 09:00:00" }, { group: "Edge", started_at: 12 }],
        recent_incidents: [{ group: "Edge", started_at: "2026-12-01 09:00:00", ended_at: {} }],
      },
      NOW,
    );
    expect(out.groups).toEqual([{ name: "Edge", state: "unknown", since: null }]);
    expect(out.activeIncidents).toEqual([{ group: "Edge", startedAt: null }]);
    expect(out.recentIncidents).toEqual([{ group: "Edge", startedAt: "2026-12-01 09:00:00", endedAt: null }]);
  });

  it("caps oversized arrays and truncates long names", () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ name: `G${i}`, state: "operational" }));
    const incidents = Array.from({ length: 500 }, (_, i) => ({ group: `G${i}`, started_at: "2026-12-01 09:00:00" }));
    const out = sanitiseStatusFeed(
      { state: "operational", groups: [{ name: "x".repeat(5000), state: "operational" }, ...many], active_incidents: incidents, recent_incidents: incidents },
      NOW,
    );
    expect(out.groups).toHaveLength(MAX_GROUPS);
    expect(out.activeIncidents).toHaveLength(MAX_INCIDENTS);
    expect(out.recentIncidents).toHaveLength(MAX_INCIDENTS);
    expect(out.groups[0].name.length).toBeLessThanOrEqual(60);
  });
});

describe("parseNetworkStatus (our own proxy response)", () => {
  it("round-trips a sanitised status unchanged", () => {
    const clean = sanitiseStatusFeed(FEED, NOW);
    expect(parseNetworkStatus(JSON.parse(JSON.stringify(clean)))).toEqual(clean);
  });
  it("drops anything extra and never trusts a garbage body", () => {
    const out = parseNetworkStatus({ ...sanitiseStatusFeed(FEED, NOW), total: 19, feedUrl: "https://example.com", groups: [{ name: "Core", state: "operational", since: null, down: 3 }] });
    expect(Object.keys(out).sort()).toEqual(["activeIncidents", "banner", "bannerStyle", "checkedAt", "generatedAt", "groups", "historyEnabled", "notices", "recentIncidents", "state"]);
    expect(out.groups).toEqual([{ name: "Core", state: "operational", since: null }]);
    expect(parseNetworkStatus("<html>502</html>").state).toBe("unknown");
    expect(parseNetworkStatus({ state: "fine" }).state).toBe("unknown");
  });
  it("keeps the website notice style only when it is one of the two known values", () => {
    const clean = sanitiseStatusFeed(FEED, NOW);
    expect(parseNetworkStatus({ ...clean, bannerStyle: "popup" }).bannerStyle).toBe("popup");
    expect(parseNetworkStatus({ ...clean, bannerStyle: "bar" }).bannerStyle).toBe("bar");
    for (const bad of ["modal", "", 1, null, { style: "popup" }, undefined]) {
      expect(parseNetworkStatus({ ...clean, bannerStyle: bad }).bannerStyle).toBe("bar");
    }
  });
});

describe("state rules", () => {
  it("normaliseState accepts exactly the five states", () => {
    for (const s of NETWORK_STATES) expect(normaliseState(s)).toBe(s);
    expect(normaliseState("Operational")).toBe("unknown");
  });

  it("maps each state to its label, colour token and symbol", () => {
    expect(STATUS_META.operational).toMatchObject({ label: "All systems online", shortLabel: "Network online", serviceLabel: "Online", tone: "ok", symbol: "tick" });
    expect(STATUS_META.degraded).toMatchObject({ label: "Some systems affected", serviceLabel: "Partly affected", tone: "warn", symbol: "exclamation" });
    expect(STATUS_META.major).toMatchObject({ label: "Major outage", serviceLabel: "Down", tone: "down", symbol: "cross" });
    expect(STATUS_META.maintenance).toMatchObject({ label: "Planned maintenance", serviceLabel: "Maintenance", tone: "neutral" });
    expect(STATUS_META.unknown).toMatchObject({ label: "Status unavailable", tone: "neutral" });
  });

  it("never shows a tick for anything but operational", () => {
    for (const s of NETWORK_STATES) {
      if (s !== "operational") expect(STATUS_META[s].symbol).not.toBe("tick");
    }
  });
});

describe("validateStatusFeedUrl", () => {
  it.each([
    "https://status.example.com/api/public/status",
    "https://example.com",
    "https://example.com/feed.json?x=1",
    "https://8.8.8.8/status",
  ])("accepts %s", (url) => {
    expect(validateStatusFeedUrl(url)).toEqual({ ok: true, url: new URL(url).toString() });
  });

  it("accepts the default port written out", () => {
    expect(validateStatusFeedUrl("https://example.com:443/")).toEqual({ ok: true, url: "https://example.com/" });
  });

  it.each([
    ["", "empty"],
    ["   ", "blank"],
    ["not a url", "non-URL"],
    ["example.com/status", "no scheme"],
    ["http://example.com/status", "http"],
    ["ftp://example.com/status", "ftp"],
    ["file:///etc/passwd", "file"],
    ["javascript:alert(1)", "javascript"],
    ["https://localhost/status", "localhost"],
    ["https://LOCALHOST:3000/", "localhost upper-case"],
    ["https://app.localhost/", "localhost subdomain"],
    ["https://intranet/", "single-label host"],
    ["https://printer.local/", ".local"],
    ["https://db.internal/", ".internal"],
    ["https://127.0.0.1/", "loopback"],
    ["https://127.1/", "short loopback"],
    ["https://2130706433/", "decimal loopback"],
    ["https://0x7f.0.0.1/", "hex loopback"],
    ["https://0.0.0.0/", "unspecified"],
    ["https://10.0.0.5/", "10.x"],
    ["https://172.16.0.1/", "172.16"],
    ["https://172.31.255.255/", "172.31"],
    ["https://192.168.1.10/", "192.168.x"],
    ["https://169.254.169.254/latest/meta-data", "link-local metadata"],
    ["https://100.64.0.1/", "carrier-grade NAT"],
    ["https://224.0.0.1/", "multicast"],
    ["https://[::1]/", "IPv6 loopback"],
    ["https://[::]/", "IPv6 unspecified"],
    ["https://[fe80::1]/", "IPv6 link-local"],
    ["https://[fd00::1]/", "IPv6 unique local"],
    ["https://[::ffff:127.0.0.1]/", "IPv4-mapped loopback"],
    ["https://[::ffff:10.0.0.1]/", "IPv4-mapped private"],
    ["https://user:pass@example.com/", "credentials"],
    ["https://example.com:22/", "ssh port"],
    ["https://example.com:8443/feed.json", "non-default port"],
    ["https://[::127.0.0.1]/", "IPv4-compatible loopback"],
    ["https://[::ffff:0:10.0.0.1]/", "IPv4-translated private"],
    ["https://[64:ff9b::a9fe:a9fe]/", "NAT64 link-local metadata"],
    ["https://[64:ff9b::10.0.0.1]/", "NAT64 private"],
    ["https://[2002:7f00:1::]/", "6to4"],
    ["https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/", "Teredo"],
    ["https://198.18.0.1/", "benchmarking range"],
    ["https://198.19.255.255/", "benchmarking range top"],
    ["https://192.0.0.8/", "protocol assignments"],
    [`https://example.com/${"a".repeat(600)}`, "too long"],
  ])("rejects %s (%s)", (url) => {
    const result = validateStatusFeedUrl(url);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason.length).toBeGreaterThan(0);
  });

  it.each([null, undefined, 42, {}, []])("rejects non-string %j", (value) => {
    expect(validateStatusFeedUrl(value).ok).toBe(false);
  });
});

describe("isPrivateAddress", () => {
  it.each(["127.0.0.1", "10.1.2.3", "192.168.0.1", "169.254.1.1", "172.20.0.1", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:192.168.0.1", "garbage"])(
    "treats %s as private or unusable",
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );
  it.each([
    "::127.0.0.1", "::ffff:0:192.168.1.1", "64:ff9b::a9fe:a9fe", "64:ff9b::7f00:1", "2002:c0a8:101::", "2001::1",
    "198.18.0.1", "192.0.0.1", "1::2::3", "1:2:3:4:5:6:7:8:9", "12345::",
  ])("treats %s as private or unusable", (ip) => expect(isPrivateAddress(ip)).toBe(true));
  it.each(["8.8.8.8", "172.32.0.1", "93.184.216.34", "2606:4700:4700::1111", "198.17.0.1", "198.20.0.1", "192.0.1.1", "64:ff9b::808:808", "2001:db8::1", "2001:4860:4860::8888"])("treats %s as public", (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe("time helpers", () => {
  it("formats upstream wall-clock times without shifting them", () => {
    expect(formatStatusTime("2026-11-30 21:29:41")).toBe("30 Nov, 21:29");
    expect(formatStatusTime("2026-11-30T21:17:41", true)).toBe("30 Nov 2026, 21:17");
  });
  it.each([null, "", "yesterday", "2026-13-40 99:99:99"])("returns null for %j", (v) => {
    expect(formatStatusTime(v)).toBeNull();
  });
  it("computes how long an incident lasted", () => {
    expect(incidentMinutes("2026-11-30 21:17:41", "2026-11-30 21:29:41")).toBe(12);
    expect(incidentMinutes("2026-11-30 21:29:41", "2026-11-30 21:17:41")).toBeNull();
    expect(incidentMinutes("2026-11-30 21:17:41", null)).toBeNull();
  });
});

describe("readNavbarStatusSettings", () => {
  it("is off with the tag style by default", () => {
    expect(readNavbarStatusSettings(undefined)).toEqual({ enabled: false, style: "tag" });
    expect(readNavbarStatusSettings({})).toEqual({ enabled: false, style: "tag" });
  });
  it("only turns on for a strict boolean true and a known style", () => {
    expect(readNavbarStatusSettings({ statusEnabled: "true", statusStyle: "banner" })).toEqual({ enabled: false, style: "tag" });
    expect(readNavbarStatusSettings({ statusEnabled: true, statusStyle: "pill" })).toEqual({ enabled: true, style: "pill" });
  });
});
