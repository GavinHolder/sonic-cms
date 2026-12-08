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
 * 4. Staff-written notices (lib/status-notices.ts) and the live feed are combined
 *    here and only here: mergeNoticesIntoStatus decides the displayed states,
 *    buildStatusView decides which cards the status page shows.
 */

import {
  GENERAL_SERVICE,
  MAX_SERVICE_NAME,
  PUBLIC_PHASE_LABELS,
  cleanLine,
  isGeneralNotice,
  maintenancePhase,
  noticeEndedAt,
  noticeLevel,
  noticePlaceRows,
  badgedCardTitle,
  noticePlaceTitle,
  noticeThread,
  noticeTypeLabel,
  sanitisePublicNotices,
  serviceKey,
  type NoticeLevel,
  type NoticePlaceRow,
  type PublicNotice,
  type ThreadLabel,
} from "@/lib/status-notices";
import { publicMediaField, type PublicNoticeMedia } from "@/lib/status-notices-media-model";
import { isSiteNoticeStyle, sanitiseBanner, type BannerItem, type SiteNoticeStyle } from "@/lib/site-notices";

export const NETWORK_STATES = ["operational", "degraded", "major", "maintenance", "unknown"] as const;
export type NetworkState = (typeof NETWORK_STATES)[number];

export type StatusTone = "ok" | "warn" | "down" | "neutral";
export type StatusSymbol = "tick" | "exclamation" | "cross" | "wrench" | "question" | "info";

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
  info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5.5M12 7.5h.01",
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
  /**
   * Whether visitors are shown past incidents (the admin switch, see
   * publicHistoryWindow in lib/status-notices.ts). False = active only: the
   * answer then holds nothing that has ended and the page has no Resolved tab.
   */
  historyEnabled: boolean;
  /** ISO time our server last asked upstream. */
  checkedAt: string;
  /** Staff-written notices visitors may see (open, or resolved recently). Never from the feed. */
  notices: PublicNotice[];
  /**
   * ISO time the states were worked out (feed + notices combined). Everything that
   * depends on "now" (a maintenance notice's phase, which tab it is in) uses this
   * one instant, on the server and in the browser.
   */
  generatedAt: string;
  /**
   * Site-wide website notices (lib/site-notices.ts): already filtered by the
   * admin's switches, most important first, at most 5. Empty when switched off.
   */
  banner: BannerItem[];
  /** How the website notice is shown ("bar" or "popup"), so a change reaches visitors on their next poll. */
  bannerStyle: SiteNoticeStyle;
}

export function normaliseState(value: unknown): NetworkState {
  return typeof value === "string" && (NETWORK_STATES as readonly string[]).includes(value)
    ? (value as NetworkState)
    : "unknown";
}

export function unknownStatus(checkedAt: string): NetworkStatus {
  return { state: "unknown", groups: [], activeIncidents: [], recentIncidents: [], historyEnabled: false, checkedAt, notices: [], generatedAt: checkedAt, banner: [], bannerStyle: "bar" };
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

  return { state: normaliseState(raw.state), groups, activeIncidents, recentIncidents, historyEnabled: false, checkedAt, notices: [], generatedAt: checkedAt, banner: [], bannerStyle: "bar" };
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
  // The proxy already combined feed and notices; states are kept as sent (each still
  // has to be one of the five known states) and the notices go through their own allow-list.
  const generatedAt =
    typeof raw.generatedAt === "string" && !Number.isNaN(Date.parse(raw.generatedAt)) ? raw.generatedAt.slice(0, 40) : checkedAt;
  return { ...sanitiseStatusFeed(upstreamShaped, checkedAt), historyEnabled: raw.historyEnabled === true, notices: sanitisePublicNotices(raw.notices), generatedAt, banner: sanitiseBanner(raw.banner), bannerStyle: isSiteNoticeStyle(raw.bannerStyle) ? raw.bannerStyle : "bar" };
}

// ── Time helpers (upstream times are shown as sent, never shifted) ──────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The same month names, for other date wording on the status page (lib/maintenance-window.ts). */
export const STATUS_MONTHS: readonly string[] = MONTHS;

export interface WallClock { year: number; month: number; day: number; hour: number; minute: number; second: number }

export function parseWallClock(value: string | null | undefined): WallClock | null {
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

/** "09:42 · 03 Dec 2026" for an upstream wall-clock time. Null when unreadable. */
export function formatFeedCardTime(value: string | null | undefined): string | null {
  const t = parseWallClock(value);
  if (!t) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(t.hour)}:${pad(t.minute)} · ${pad(t.day)} ${MONTHS[t.month - 1]} ${t.year}`;
}

/** Same layout for a Date in the viewer's own time zone (used for staff-written entries). */
export function formatLocalCardTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())} · ${pad(date.getDate())} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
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

// ── Combining staff-written notices with the live feed ──────────────────────

/** major > degraded > maintenance > operational > unknown. */
const STATE_RANK: Record<NetworkState, number> = { unknown: 0, operational: 1, maintenance: 2, degraded: 3, major: 4 };

export function worseState(a: NetworkState, b: NetworkState): NetworkState {
  return STATE_RANK[b] > STATE_RANK[a] ? b : a;
}

export const MAX_EXTRA_SERVICES = 8;

/**
 * Admin-defined services that are not in the monitoring feed (for example Voice).
 * Accepts a list or text (one per line or comma separated). Each name is cleaned
 * and capped at 40 characters; blanks, "General" and repeats (ignoring case) are
 * dropped; at most 8 are kept.
 */
export function normaliseExtraServices(value: unknown): string[] {
  const parts: unknown[] = typeof value === "string" ? value.split(/[\n,]/) : Array.isArray(value) ? value : [];
  const seen = new Set<string>([serviceKey(GENERAL_SERVICE)]);
  const names: string[] = [];
  for (const part of parts.slice(0, 100)) {
    if (typeof part !== "string") continue;
    const name = cleanLine(part).slice(0, MAX_SERVICE_NAME).trim();
    if (name === "" || seen.has(serviceKey(name))) continue;
    seen.add(serviceKey(name));
    names.push(name);
    if (names.length === MAX_EXTRA_SERVICES) break;
  }
  return names;
}

/**
 * The service names staff can pick and visitors can filter by: the feed's
 * services first, then the extras that are not already a feed service
 * (compared without regard to case).
 */
export function knownServiceNames(feedNames: readonly string[], extras: readonly string[]): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const name of [...feedNames, ...normaliseExtraServices([...extras])]) {
    if (seen.has(serviceKey(name))) continue;
    seen.add(serviceKey(name));
    names.push(name);
  }
  return names;
}

/**
 * The state an open notice stands for right now, or null when it changes nothing:
 * information never does; maintenance does while it is in progress or overdue
 * (scheduled and completed maintenance never change a state).
 */
export function noticeState(notice: PublicNotice, now: string | number): NetworkState | null {
  if (notice.status !== "open") return null;
  const level = noticeLevel(notice);
  if (level === "major" || level === "degraded") return level;
  if (level === "maintenance") {
    const phase = maintenancePhase(notice, now);
    return phase === "in_progress" || phase === "overdue" ? "maintenance" : null;
  }
  return null;
}

/**
 * Combine the sanitised feed with the public notices into what visitors see.
 *
 * RULES:
 * - Services = the feed's services, then the admin-defined extras not already in
 *   the feed. An extra has no feed state: it is operational unless a notice says otherwise.
 * - Overall state = the worse of the feed state and every open notice that
 *   currently stands for a state (a "General" notice counts here and nowhere else).
 * - Each service's state = the worse of its own state and every such notice that
 *   lists it in `services`.
 * - Feed unavailable ("unknown") + such notices → the state comes from the notices,
 *   and a service named only in a notice is listed so it can still be picked.
 *   Feed unavailable + no such notice → stays "unknown" (never a false green).
 */
export function mergeNoticesIntoStatus(
  feed: NetworkStatus,
  notices: PublicNotice[],
  now: string | number,
  extraServices: readonly string[] = [],
): NetworkStatus {
  let state = feed.state;
  const byService = new Map<string, { name: string; state: NetworkState }>();
  for (const notice of notices) {
    const standsFor = noticeState(notice, now);
    if (standsFor === null) continue;
    state = worseState(state, standsFor);
    if (isGeneralNotice(notice)) continue;
    for (const service of notice.services) {
      const key = serviceKey(service);
      const seen = byService.get(key);
      byService.set(key, { name: seen?.name ?? service, state: worseState(seen?.state ?? "unknown", standsFor) });
    }
  }

  const feedKeys = new Set(feed.groups.map((g) => serviceKey(g.name)));
  const extras: StatusGroup[] = knownServiceNames([], extraServices)
    .filter((name) => !feedKeys.has(serviceKey(name)))
    .map((name) => ({ name, state: "operational", since: null }));
  const listed = [...feed.groups, ...extras];
  const listedKeys = new Set(listed.map((g) => serviceKey(g.name)));

  const groups: StatusGroup[] = listed.map((group) => {
    const fromNotices = byService.get(serviceKey(group.name));
    return fromNotices ? { ...group, state: worseState(group.state, fromNotices.state) } : group;
  });
  const noticeOnly: StatusGroup[] = [...byService.entries()]
    .filter(([key]) => !listedKeys.has(key))
    .map(([, service]) => ({ name: service.name, state: service.state, since: null }));

  const at = typeof now === "number" ? now : Date.parse(now);
  const generatedAt = Number.isNaN(at) ? feed.checkedAt : new Date(at).toISOString();
  return { ...feed, state, groups: [...groups, ...noticeOnly].slice(0, MAX_GROUPS + MAX_EXTRA_SERVICES), notices, generatedAt };
}

// ── What the status page shows ──────────────────────────────────────────────

export const STATUS_TABS = ["outages", "maintenance", "resolved"] as const;
export type StatusTab = (typeof STATUS_TABS)[number];

export const STATUS_TAB_LABELS: Record<StatusTab, string> = {
  outages: "Outages",
  maintenance: "Maintenance",
  resolved: "Resolved",
};

/** The tabs visitors get: no Resolved tab while public history is switched off. */
export function visibleStatusTabs(historyEnabled: boolean): readonly StatusTab[] {
  return historyEnabled ? STATUS_TABS : STATUS_TABS.filter((tab) => tab !== "resolved");
}

/** The tab to show: the picked one, or the first tab when the picked one is not there (Resolved with history off). */
export function shownStatusTab(picked: StatusTab, historyEnabled: boolean): StatusTab {
  return visibleStatusTabs(historyEnabled).includes(picked) ? picked : STATUS_TABS[0];
}

/**
 * Whether the page shows past incidents right now: what the latest answer says,
 * or, while there is no answer (a refresh failed), the last value that did
 * arrive. A failed refresh must never add or remove the Resolved tab.
 */
export function knownHistoryEnabled(live: Pick<NetworkStatus, "historyEnabled"> | null, lastKnown: boolean): boolean {
  return live === null ? lastKnown : live.historyEnabled;
}

export const STATUS_TAB_EMPTY: Record<StatusTab, string> = {
  outages: "No current outages",
  maintenance: "No maintenance planned",
  resolved: "No resolved incidents",
};

export interface StatusCardEntry {
  text: string;
  /** ISO time (staff-written, show in the viewer's time zone) or null. */
  at: string | null;
  /** Ready-made time label (feed incidents, shown as sent) or null. */
  timeLabel: string | null;
  /** Photos on a staff-written message. The key is absent when there are none. */
  media?: PublicNoticeMedia[];
}

export interface StatusCard {
  key: string;
  source: "notice" | "feed";
  /** Services the card is about (used by the service filter). */
  services: string[];
  /** True for a "General" notice: shown under every service filter. */
  general: boolean;
  /** The places affected when given (see noticePlaceTitle), otherwise the service names joined with " • ". */
  title: string;
  /**
   * The heading the status page shows instead of `title` when the places are drawn as badges
   * (see badgedCardTitle): services and type, e.g. "Fibre outage". Only set on a card with places.
   */
  badgeTitle?: string;
  /** "Fibre areas" / "Wireless towers" / "Other" rows shown under the message. Empty when no place was given. */
  where: NoticePlaceRow[];
  /** e.g. "Full outage • Fibre, Voice", "Planned maintenance • Core", "Completed • Core". */
  stateLine: string;
  tone: StatusTone;
  symbol: StatusSymbol;
  /** "Scheduled" / "In progress" for current maintenance; null otherwise. */
  phaseLabel: string | null;
  /** Maintenance window (ISO UTC), shown in the viewer's time zone. Null for other cards. */
  window: { start: string | null; end: string | null } | null;
  /** Newest first. */
  entries: StatusCardEntry[];
  /**
   * A staff-written notice as its first message with its updates underneath
   * (see noticeThread). Null for an incident that only the monitoring feed reported.
   */
  thread: StatusCardThread | null;
}

export interface StatusCardUpdate {
  text: string;
  /** ISO time, shown in the viewer's time zone. */
  at: string;
  /** The word on the badge: "UPDATE", or "RESOLVED" for the closing message. */
  label: ThreadLabel;
  /** Photos on this message. The key is absent when there are none. */
  media?: PublicNoticeMedia[];
}

export interface StatusCardThread {
  /** The message the incident was opened with. */
  opening: { text: string; at: string; media?: PublicNoticeMedia[] };
  /** Every later message, oldest first. The closing message, when there is one, is last. */
  updates: StatusCardUpdate[];
  /** How many of the newest updates show before "Show N earlier updates" is pressed. */
  collapsedCount: number;
}

/**
 * The state line of a maintenance card that shows the window band: the phase and
 * the services ("Scheduled • Fibre", "In progress • Core"), because the card's
 * heading already says which kind of maintenance it is. A card with no phase
 * (ended, or not maintenance) keeps its own state line.
 */
export function bandStateLine(card: Pick<StatusCard, "phaseLabel" | "services" | "stateLine">): string {
  return card.phaseLabel === null ? card.stateLine : `${card.phaseLabel} • ${card.services.join(", ")}`;
}

/** Updates shown before the visitor asks for the rest: on a current incident, and on an ended one. */
export const THREAD_UPDATES_SHOWN_OPEN = 2;
export const THREAD_UPDATES_SHOWN_ENDED = 1;

/** One message of a card's thread, as the public page lists it. */
export interface ThreadRow {
  text: string;
  /** ISO time, shown in the viewer's time zone. */
  at: string;
  /** The word on the badge; null for the first post, which has none. */
  label: ThreadLabel | null;
  /** Place in time order (0 = the first post). Stays the same when earlier messages are shown, so it is the row's key. */
  position: number;
}

/**
 * THE one rule for how the public page lists a card's thread: NEWEST FIRST. The
 * latest update (the RESOLVED one on a closed incident) is on top, older ones
 * are under it, and the first post is last.
 *
 * - Folded, it shows as many messages as before this order was turned round
 *   (the first post + `collapsedCount` updates), but they are the newest ones.
 * - `hidden` is how many older messages are held back (0 = nothing to expand);
 *   the first post is always one of them. It is the same number as before.
 * - `earlier` is those older messages, newest first, and only when expanded:
 *   the page lists them under the "Show N earlier updates" control.
 *
 * ASSUMPTIONS: `thread.updates` is oldest first with the closing message last
 * (cardThread / noticeThread). Messages with the same time keep that stored
 * order, so the one stored later is listed above the other.
 * The order of the public page and of every thread in the admin (NoticeItem).
 * The API answer, Telegram and the notice bar read noticeThread and are not
 * affected.
 */
export function threadRows(thread: StatusCardThread, expanded: boolean): { hidden: number; shown: ThreadRow[]; earlier: ThreadRow[] } {
  const newestFirst: ThreadRow[] = [
    { text: thread.opening.text, at: thread.opening.at, label: null, position: 0 },
    ...thread.updates.map((update, i) => ({ text: update.text, at: update.at, label: update.label, position: i + 1 })),
  ].reverse();
  const hidden = Math.max(0, thread.updates.length - Math.max(1, thread.collapsedCount));
  const visible = newestFirst.length - hidden;
  return { hidden, shown: newestFirst.slice(0, visible), earlier: expanded ? newestFirst.slice(visible) : [] };
}

/** "Show 1 earlier update" / "Show 3 earlier updates". */
export function earlierUpdatesLabel(hidden: number): string {
  return `Show ${hidden} earlier ${hidden === 1 ? "update" : "updates"}`;
}

/** "1 update" / "4 updates"; empty for none (the count is then left out). */
export function updateCountLabel(count: number): string {
  return count <= 0 ? "" : `${count} ${count === 1 ? "update" : "updates"}`;
}

function cardThread(notice: PublicNotice, ended: boolean): StatusCardThread | null {
  const thread = noticeThread(notice);
  if (thread === null) return null;
  return {
    opening: { text: thread.opening.text, at: thread.opening.at, ...publicMediaField(thread.opening.media) },
    updates: thread.items.map((item) => ({ text: item.entry.text, at: item.entry.at, label: item.label, ...publicMediaField(item.entry.media) })),
    collapsedCount: ended ? THREAD_UPDATES_SHOWN_ENDED : THREAD_UPDATES_SHOWN_OPEN,
  };
}

export type StatusView = Record<StatusTab, StatusCard[]>;

/**
 * The numbers on the three tabs. They are always for EVERY service: the service
 * filter narrows the list under the tabs, never these.
 *
 * - Outages, Maintenance: every card of the (unfiltered) view.
 * - Resolved: `total` of the paged list asked for all services; while the next
 *   answer loads, the last such total that arrived (`remembered`); before any
 *   answer, and when that list cannot be read (`failed`), the resolved cards of
 *   the live answer.
 */
export function statusTabCounts(
  view: StatusView,
  resolved: { failed: boolean; total: number | null; remembered: number | null },
): Record<StatusTab, number> {
  return {
    outages: view.outages.length,
    maintenance: view.maintenance.length,
    resolved: resolved.failed ? view.resolved.length : resolved.total ?? resolved.remembered ?? view.resolved.length,
  };
}

const LEVEL_LOOK: Record<NoticeLevel, { tone: StatusTone; symbol: StatusSymbol }> = {
  major: { tone: "down", symbol: "cross" },
  degraded: { tone: "warn", symbol: "exclamation" },
  maintenance: { tone: "neutral", symbol: "wrench" },
  info: { tone: "neutral", symbol: "info" },
};

const RESOLVED_LOOK = { tone: "ok", symbol: "tick" } as const;

function wallClockMs(value: string | null): number {
  const t = parseWallClock(value);
  return t ? Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second) : 0;
}

function isoMs(value: string | null): number {
  const ms = value === null ? NaN : Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Standard wording for an incident the feed reported and nobody has written about. */
export function autoIncidentText(service: string, state: NetworkState): string {
  return state === "major"
    ? `${service} is currently down. Affected clients will have limited or no connectivity. Our engineers are working to restore service as soon as possible. We apologise for the inconvenience.`
    : `Part of the ${service} network is affected. Some clients may see slow or intermittent connectivity. Our engineers are working on it.`;
}

function autoResolvedText(incident: RecentIncident): string {
  const minutes = incidentMinutes(incident.startedAt, incident.endedAt);
  const end = parseWallClock(incident.endedAt);
  if (minutes === null || !end) return "This incident has been resolved.";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `Resolved after ${minutes} ${minutes === 1 ? "minute" : "minutes"}. Service was restored at ${pad(end.hour)}:${pad(end.minute)}.`;
}

/** Which tab a notice belongs to right now, with its state-line word and look. */
function placeNotice(notice: PublicNotice, now: string | number) {
  const level = noticeLevel(notice);
  const phase = notice.category === "maintenance" ? maintenancePhase(notice, now) : null;
  const endedAt = noticeEndedAt(notice, now);
  if (endedAt !== null) {
    // Closed by staff, or maintenance closed for display by the 24-hour safety net.
    return {
      tab: "resolved" as const,
      word: notice.category === "maintenance" ? "Completed" : "Resolved",
      look: RESOLVED_LOOK,
      phaseLabel: null,
      sortAt: isoMs(endedAt),
    };
  }
  if (phase !== null) {
    return {
      tab: "maintenance" as const,
      word: noticeTypeLabel(notice),
      // Under way (or overdue) reads as a warning; merely scheduled stays neutral.
      look: phase === "scheduled" ? LEVEL_LOOK.maintenance : ({ tone: "warn", symbol: "wrench" } as const),
      phaseLabel: PUBLIC_PHASE_LABELS[phase],
      sortAt: isoMs(notice.scheduledStart ?? notice.createdAt),
    };
  }
  return {
    tab: "outages" as const,
    word: noticeTypeLabel(notice),
    look: LEVEL_LOOK[level],
    phaseLabel: null,
    sortAt: isoMs(notice.entries[notice.entries.length - 1]?.at ?? notice.createdAt),
  };
}

/**
 * Build the Outages, Maintenance and Resolved lists for the status page.
 *
 * RULES:
 * - Outages = open outage and information notices + the feed's active incidents,
 *   except that a feed incident is hidden when an open outage notice lists that
 *   incident's service (the staff-written card replaces the generic one). Newest first.
 * - Maintenance = open maintenance that is scheduled, in progress or overdue
 *   (overdue reads "In progress"), soonest first.
 * - Resolved = notices closed by staff, maintenance closed by the 24-hour safety
 *   net, and the feed's recent incidents. Newest first.
 * - Staff times are real instants; feed times are wall-clock text with no zone,
 *   so ordering between the two kinds is approximate.
 * - `now` defaults to status.generatedAt, the instant the states were worked out,
 *   so a card's phase always matches the overall state shown with it.
 */
export function buildStatusView(status: NetworkStatus, now: string | number = status.generatedAt): StatusView {
  type Item = { card: StatusCard; at: number };
  const lists: Record<StatusTab, Item[]> = { outages: [], maintenance: [], resolved: [] };

  for (const notice of status.notices) {
    const place = placeNotice(notice, now);
    const where = noticePlaceRows(notice);
    lists[place.tab].push({
      at: place.sortAt,
      card: {
        key: `notice-${notice.id}`,
        source: "notice",
        services: notice.services,
        general: isGeneralNotice(notice),
        title: where.length > 0 ? noticePlaceTitle(where.flatMap((row) => row.names)) : notice.services.join(" • "),
        ...(where.length > 0 ? { badgeTitle: badgedCardTitle(notice) } : {}),
        where,
        stateLine: `${place.word} • ${notice.services.join(", ")}`,
        tone: place.look.tone,
        symbol: place.look.symbol,
        phaseLabel: place.phaseLabel,
        window:
          notice.category === "maintenance" && (notice.scheduledStart !== null || notice.scheduledEnd !== null)
            ? { start: notice.scheduledStart, end: notice.scheduledEnd }
            : null,
        entries: [...notice.entries].reverse().map((e) => ({ text: e.text, at: e.at, timeLabel: null, ...publicMediaField(e.media) })),
        thread: cardThread(notice, place.tab === "resolved"),
      },
    });
  }

  const replaced = new Set(
    status.notices
      .filter((n) => n.status === "open" && n.category === "outage")
      .flatMap((n) => n.services.map(serviceKey)),
  );
  const groupState = new Map(status.groups.map((g) => [serviceKey(g.name), g.state]));
  const feedCard = (key: string, service: string, stateLine: string, look: { tone: StatusTone; symbol: StatusSymbol }, entry: StatusCardEntry): StatusCard => ({
    key, source: "feed", services: [service], general: false, title: service, where: [], stateLine,
    tone: look.tone, symbol: look.symbol, phaseLabel: null, window: null, entries: [entry], thread: null,
  });

  status.activeIncidents.forEach((incident, i) => {
    if (replaced.has(serviceKey(incident.group))) return;
    const major = groupState.get(serviceKey(incident.group)) === "major";
    lists.outages.push({
      at: wallClockMs(incident.startedAt),
      card: feedCard(
        `feed-active-${i}-${incident.group}`,
        incident.group,
        `${major ? "Full outage" : "Partly affected"} • ${incident.group}`,
        LEVEL_LOOK[major ? "major" : "degraded"],
        { text: autoIncidentText(incident.group, major ? "major" : "degraded"), at: null, timeLabel: formatFeedCardTime(incident.startedAt) },
      ),
    });
  });

  status.recentIncidents.forEach((incident, i) => {
    lists.resolved.push({
      at: wallClockMs(incident.endedAt ?? incident.startedAt),
      card: feedCard(
        `feed-recent-${i}-${incident.group}`,
        incident.group,
        `Resolved • ${incident.group}`,
        RESOLVED_LOOK,
        { text: autoResolvedText(incident), at: null, timeLabel: formatFeedCardTime(incident.startedAt) },
      ),
    });
  });

  const cards = (list: Item[], newestFirst: boolean) =>
    [...list].sort((a, b) => (newestFirst ? b.at - a.at : a.at - b.at)).map((item) => item.card);
  return {
    outages: cards(lists.outages, true),
    maintenance: cards(lists.maintenance, false),
    resolved: cards(lists.resolved, true),
  };
}

/**
 * True when a card shows under the picked service filter: always for "all
 * services" (null), always for a "General" notice, otherwise when the picked
 * service is one of the card's services.
 */
export function cardMatchesService(card: StatusCard, service: string | null): boolean {
  if (service === null || card.general) return true;
  return card.services.some((name) => serviceKey(name) === serviceKey(service));
}

// ── Text colour on the brand-coloured hero ──────────────────────────────────

export const HERO_INK_LIGHT = "#fdfdfe";
export const HERO_INK_DARK = "#131f42";

function channelLuminance(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

function parseColour(value: string): [number, number, number] | null {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split("").map((c) => c + c).join("") : hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/.exec(text);
  if (rgb) {
    const parts = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    return parts.every((n) => n <= 255) ? [parts[0], parts[1], parts[2]] : null;
  }
  return null;
}

export interface HeroInk {
  /** Text colour with the higher contrast on the given background. */
  text: string;
  /** Contrast ratio of that text on the background. */
  contrast: number;
  /** True when the text is the light one (so shading behind it should be dark). */
  light: boolean;
}

/**
 * Pick near-white or dark navy text for a brand background, whichever contrasts
 * more (WCAG relative luminance). An unreadable colour gives null so the caller
 * can keep its safe fallback background instead of guessing.
 */
export function heroInkFor(background: string): HeroInk | null {
  const bg = parseColour(background);
  if (!bg) return null;
  const ratio = (ink: string) => {
    const [r, g, b] = parseColour(ink) as [number, number, number];
    const a = relativeLuminance(r, g, b);
    const z = relativeLuminance(bg[0], bg[1], bg[2]);
    return (Math.max(a, z) + 0.05) / (Math.min(a, z) + 0.05);
  };
  const light = ratio(HERO_INK_LIGHT);
  const dark = ratio(HERO_INK_DARK);
  return light >= dark
    ? { text: HERO_INK_LIGHT, contrast: light, light: true }
    : { text: HERO_INK_DARK, contrast: dark, light: false };
}

/** Used for the hero when the brand colour is unreadable or no text colour reaches 4.5:1 on it. */
export const HERO_FALLBACK_BACKGROUND = "#131f42";
const HERO_MIN_CONTRAST = 4.5;

export interface HeroColours {
  /** Background to force, or null to keep the brand colour that was measured. */
  background: string | null;
  text: string;
  /** True when the text is the light one. */
  light: boolean;
}

/**
 * Colours for the brand-coloured hero, given the brand colour as the browser
 * resolved it. Text is always at least 4.5:1: for the few mid-tone colours where
 * neither text colour gets there, and for anything unreadable, the hero falls
 * back to dark navy with near-white text.
 */
export function heroColoursFor(brandBackground: string): HeroColours {
  const ink = heroInkFor(brandBackground);
  if (!ink || ink.contrast < HERO_MIN_CONTRAST) {
    return { background: HERO_FALLBACK_BACKGROUND, text: HERO_INK_LIGHT, light: true };
  }
  return { background: null, text: ink.text, light: ink.light };
}
