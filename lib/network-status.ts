/**
 * Network status — shared rules (ONE SYSTEM PER CONCERN).
 *
 * The single place that decides what a network state looks like and what the
 * public is allowed to see. Used by the feed proxy route, the navbar button and
 * the public status page. Pure and isomorphic: no fs, no fetch, no DOM.
 *
 * INVARIANTS:
 * 1. A state is "operational" only when upstream said exactly "operational".
 *    Anything unrecognised, missing or malformed is "unknown" (never a false green).
 * 2. The sanitised status is built field by field from an allow-list. Device
 *    counts (down, total, partial, maintenance, peak_down, peak_total, show_counts)
 *    and the feed address are never copied, so they cannot leak by omission.
 * 3. Every string is length-capped and every array is count-capped.
 */

export const NETWORK_STATES = ["operational", "degraded", "major", "maintenance", "unknown"] as const;
export type NetworkState = (typeof NETWORK_STATES)[number];

export type StatusTone = "ok" | "warn" | "down" | "neutral";
export type StatusSymbol = "tick" | "exclamation" | "cross" | "wrench" | "question";

export interface StatusMeta {
  /** Overall wording, e.g. the status page banner and the accessible name. */
  label: string;
  /** Short wording for the navbar pill. */
  shortLabel: string;
  /** Wording for one service on the status page. */
  serviceLabel: string;
  tone: StatusTone;
  symbol: StatusSymbol;
}

export const STATUS_META: Record<NetworkState, StatusMeta> = {
  operational: { label: "All systems online", shortLabel: "Network online", serviceLabel: "Online", tone: "ok", symbol: "tick" },
  degraded: { label: "Some systems affected", shortLabel: "Some systems affected", serviceLabel: "Partly affected", tone: "warn", symbol: "exclamation" },
  major: { label: "Major outage", shortLabel: "Major outage", serviceLabel: "Down", tone: "down", symbol: "cross" },
  maintenance: { label: "Planned maintenance", shortLabel: "Maintenance", serviceLabel: "Maintenance", tone: "neutral", symbol: "wrench" },
  unknown: { label: "Status unavailable", shortLabel: "Status unavailable", serviceLabel: "Unavailable", tone: "neutral", symbol: "question" },
};

/**
 * Colour per tone. `onLight` is used for text/outlines on light surfaces and as
 * the fill behind near-white text (all at least 4.5:1 against #ffffff).
 * `onDark` is used for text/outlines on dark surfaces.
 */
export const STATUS_TONE_COLOURS: Record<StatusTone, { onLight: string; onDark: string }> = {
  ok: { onLight: "#15803d", onDark: "#4ade80" },
  warn: { onLight: "#b45309", onDark: "#fbbf24" },
  down: { onLight: "#b91c1c", onDark: "#f87171" },
  neutral: { onLight: "#4a5578", onDark: "#a3aecb" },
};

/** 24x24 stroke path per symbol (the shape changes with state; colour is never the only signal). */
export const STATUS_SYMBOL_PATHS: Record<StatusSymbol, string> = {
  tick: "M5 12.5l4.5 4.5L19 7.5",
  exclamation: "M12 6v7M12 17.5h.01",
  cross: "M7 7l10 10M17 7L7 17",
  wrench: "M14.5 6.5a4 4 0 0 0-5 5L4.5 16.5v3h3l5-5a4 4 0 0 0 5-5l-2.5 2.5-2.5-.5-.5-2.5z",
  question: "M9.2 9a2.9 2.9 0 1 1 4.6 2.3c-1 .7-1.8 1.3-1.8 2.7M12 17.5h.01",
};

export const NETWORK_STATUS_API_PATH = "/api/public/network-status";
export const NETWORK_STATUS_PAGE_PATH = "/network-status";

export const MAX_GROUPS = 20;
export const MAX_INCIDENTS = 10;
const MAX_NAME_LENGTH = 60;
const MAX_URL_LENGTH = 500;

// ── Sanitised shape ─────────────────────────────────────────────────────────

export interface StatusGroup { name: string; state: NetworkState; since: string | null }
export interface ActiveIncident { group: string; startedAt: string | null }
export interface RecentIncident { group: string; startedAt: string | null; endedAt: string | null }

export interface NetworkStatus {
  state: NetworkState;
  groups: StatusGroup[];
  activeIncidents: ActiveIncident[];
  recentIncidents: RecentIncident[];
  /** ISO time our server last asked upstream. */
  checkedAt: string;
}

export function normaliseState(value: unknown): NetworkState {
  return typeof value === "string" && (NETWORK_STATES as readonly string[]).includes(value)
    ? (value as NetworkState)
    : "unknown";
}

export function unknownStatus(checkedAt: string): NetworkStatus {
  return { state: "unknown", groups: [], activeIncidents: [], recentIncidents: [], checkedAt };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Control characters are dropped; React escapes the rest when rendering.
  const text = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_NAME_LENGTH);
  return text.length > 0 ? text : null;
}

const TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/;

function cleanTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim().slice(0, 32);
  return parseWallClock(text) === null ? null : text;
}

function list(value: unknown, cap: number): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord).slice(0, cap * 5) : [];
}

/**
 * Turn whatever upstream sent into the public shape.
 *
 * ASSUMPTIONS:
 * 1. `raw` is untrusted (already JSON-parsed, any type).
 * 2. Upstream times are wall-clock strings like "2026-11-30 21:29:41".
 *
 * FAILURE MODES:
 * - Root is not an object, or upstream reports itself disabled → unknown, empty lists.
 * - A list entry has no usable name → that entry is dropped.
 * - A state or time cannot be recognised → "unknown" / null for that field only.
 */
export function sanitiseStatusFeed(raw: unknown, checkedAt: string): NetworkStatus {
  if (!isRecord(raw) || raw.enabled === false) return unknownStatus(checkedAt);

  const groups: StatusGroup[] = [];
  for (const entry of list(raw.groups, MAX_GROUPS)) {
    const name = cleanName(entry.name);
    if (name === null) continue;
    groups.push({ name, state: normaliseState(entry.state), since: cleanTime(entry.since) });
    if (groups.length === MAX_GROUPS) break;
  }

  const activeIncidents: ActiveIncident[] = [];
  for (const entry of list(raw.active_incidents, MAX_INCIDENTS)) {
    const group = cleanName(entry.group);
    if (group === null) continue;
    activeIncidents.push({ group, startedAt: cleanTime(entry.started_at) });
    if (activeIncidents.length === MAX_INCIDENTS) break;
  }

  const recentIncidents: RecentIncident[] = [];
  for (const entry of list(raw.recent_incidents, MAX_INCIDENTS)) {
    const group = cleanName(entry.group);
    if (group === null) continue;
    recentIncidents.push({ group, startedAt: cleanTime(entry.started_at), endedAt: cleanTime(entry.ended_at) });
    if (recentIncidents.length === MAX_INCIDENTS) break;
  }

  return { state: normaliseState(raw.state), groups, activeIncidents, recentIncidents, checkedAt };
}

/**
 * Re-check a response from our own proxy before a client component trusts it
 * (same allow-list, so a proxy/CDN error page can never render as a status).
 */
export function parseNetworkStatus(raw: unknown): NetworkStatus {
  const now = new Date().toISOString();
  if (!isRecord(raw)) return unknownStatus(now);
  const checkedAt =
    typeof raw.checkedAt === "string" && !Number.isNaN(Date.parse(raw.checkedAt)) ? raw.checkedAt.slice(0, 40) : now;
  const upstreamShaped = {
    state: raw.state,
    groups: raw.groups,
    active_incidents: list(raw.activeIncidents, MAX_INCIDENTS).map((i) => ({ group: i.group, started_at: i.startedAt })),
    recent_incidents: list(raw.recentIncidents, MAX_INCIDENTS).map((i) => ({
      group: i.group, started_at: i.startedAt, ended_at: i.endedAt,
    })),
  };
  return sanitiseStatusFeed(upstreamShaped, checkedAt);
}

// ── Time helpers (upstream times are shown as sent, never shifted) ──────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface WallClock { year: number; month: number; day: number; hour: number; minute: number; second: number }

function parseWallClock(value: string | null | undefined): WallClock | null {
  if (typeof value !== "string") return null;
  const m = TIME_PATTERN.exec(value);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  return { year, month, day, hour, minute, second };
}

/** "30 Nov, 21:29" (or "30 Nov 2026, 21:29" with the year). Null when unreadable. */
export function formatStatusTime(value: string | null | undefined, withYear = false): string | null {
  const t = parseWallClock(value);
  if (!t) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${t.day} ${MONTHS[t.month - 1]}${withYear ? ` ${t.year}` : ""}, ${pad(t.hour)}:${pad(t.minute)}`;
}

/** Whole minutes between two upstream times; null when unreadable or negative. */
export function incidentMinutes(startedAt: string | null, endedAt: string | null): number | null {
  const a = parseWallClock(startedAt);
  const b = parseWallClock(endedAt);
  if (!a || !b) return null;
  const ms = (t: WallClock) => Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  const minutes = Math.round((ms(b) - ms(a)) / 60000);
  return minutes >= 0 ? minutes : null;
}

// ── Feed address validation (server-side fetch target: SSRF-sensitive) ──────

export type UrlValidation = { ok: true; url: string } | { ok: false; reason: string };

function parseIpv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  return octets.every((o) => o <= 255) ? octets : null;
}

function isPrivateIpv4([a, b, c]: number[]): boolean {
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24 protocol assignments
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmarking
    (a === 100 && b >= 64 && b <= 127)
  );
}

/** Parse IPv6 text (with optional trailing dotted IPv4) into its 8 groups; null when unreadable. */
function parseIpv6(ip: string): number[] | null {
  let text = ip;
  const dotted = /^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(text);
  if (dotted) {
    const v4 = parseIpv4(dotted[2]);
    if (!v4) return null;
    text = `${dotted[1]}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  if (!/^[0-9a-f:]+$/.test(text)) return null;
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string) => (part === "" ? [] : part.split(":"));
  const head = toGroups(halves[0]);
  const tail = halves.length === 2 ? toGroups(halves[1]) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

/**
 * True for loopback, private, link-local, carrier-NAT, multicast/reserved and
 * unspecified addresses, for IPv6 forms that carry or tunnel an IPv4 address
 * that is itself private, and for anything that is not a readable IP address
 * (fail closed). Accepts IPv4 or IPv6 text, with or without [brackets].
 */
export function isPrivateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "").toLowerCase().split("%")[0];
  const v4 = parseIpv4(ip);
  if (v4) return isPrivateIpv4(v4);

  const g = parseIpv6(ip);
  if (!g) return true;
  const embeddedV4 = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
  const zero = (from: number, to: number) => g.slice(from, to).every((n) => n === 0);

  // ::/96 IPv4-compatible (also covers "::" and "::1"), ::ffff:0:0/96 IPv4-mapped,
  // ::ffff:0:0:0/96 IPv4-translated, 64:ff9b::/96 NAT64: judge the IPv4 inside.
  if (zero(0, 6)) return isPrivateIpv4(embeddedV4);
  if (zero(0, 5) && g[5] === 0xffff) return isPrivateIpv4(embeddedV4);
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return isPrivateIpv4(embeddedV4);
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return isPrivateIpv4(embeddedV4);

  if (g[0] === 0x2002) return true; // 2002::/16 6to4 (tunnels to an IPv4 address)
  if (g[0] === 0x2001 && g[1] === 0) return true; // 2001::/32 Teredo
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

/**
 * Validate the admin-entered feed address. Used when the setting is saved and
 * again immediately before every server-side fetch.
 */
export function validateStatusFeedUrl(value: unknown): UrlValidation {
  if (typeof value !== "string" || value.trim() === "") return { ok: false, reason: "Enter the feed address." };
  const text = value.trim();
  if (text.length > MAX_URL_LENGTH) return { ok: false, reason: "The feed address is too long." };

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: "The feed address is not a valid web address." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "The feed address must start with https://" };
  if (url.username !== "" || url.password !== "") {
    return { ok: false, reason: "The feed address must not contain a username or password." };
  }

  // Default https port only (":443" is normalised away by the URL parser).
  if (url.port !== "") return { ok: false, reason: "The feed address must use the standard https port." };

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const isIpLiteral = host.startsWith("[") || parseIpv4(host) !== null;
  if (isIpLiteral) {
    return isPrivateAddress(host)
      ? { ok: false, reason: "The feed address must not point to a private or local network address." }
      : { ok: true, url: url.toString() };
  }
  const privateName =
    host === "localhost" || !host.includes(".") ||
    [".localhost", ".local", ".internal", ".lan", ".home", ".intranet"].some((suffix) => host.endsWith(suffix));
  if (privateName) {
    return { ok: false, reason: "The feed address must be a public internet address, not a local one." };
  }
  return { ok: true, url: url.toString() };
}

// ── Navbar settings (stored with the rest of the navbar config) ─────────────

export const STATUS_BUTTON_STYLES = ["tag", "pill", "icon"] as const;
export type StatusButtonStyle = (typeof STATUS_BUTTON_STYLES)[number];

export function isStatusButtonStyle(value: unknown): value is StatusButtonStyle {
  return typeof value === "string" && (STATUS_BUTTON_STYLES as readonly string[]).includes(value);
}

export interface NavbarStatusSettings { enabled: boolean; style: StatusButtonStyle }

/** Read the public part of the settings from a navbar config object. Off unless strictly enabled. */
export function readNavbarStatusSettings(config: unknown): NavbarStatusSettings {
  const source = isRecord(config) ? config : {};
  return {
    enabled: source.statusEnabled === true,
    style: isStatusButtonStyle(source.statusStyle) ? source.statusStyle : "tag",
  };
}
