/**
 * Website notices — the site-wide notice shown on public pages while an outage
 * or maintenance is happening (or coming up). Pure rules shared by the server
 * (which decides what to send), the public notice component and the admin card.
 * No I/O, no React, no zod.
 *
 * INVARIANTS:
 * 1. Nothing is ever sent for a kind whose switch is off, and nothing at all
 *    unless the network status feature itself is on.
 * 2. Only staff-written notices qualify. Information notices and incidents that
 *    exist only in the monitoring feed never show.
 * 3. A banner item is built field by field from an allow-list: no entry ids, no
 *    author, no device counts. The same allow-list re-checks it in the browser.
 * 4. A dismissed notice stays hidden until a newer update is posted on it
 *    (its `updatedAt` changes).
 */

import {
  KINDS_BY_CATEGORY,
  MAX_NOTICE_AREA,
  MAX_NOTICE_SERVICES,
  cleanLine,
  isRecord,
  maintenancePhase,
  type Notice,
  type NoticeKind,
} from "@/lib/status-notices";

// ── Settings (stored with the other status keys in the navbar config) ───────

export const SITE_NOTICE_STYLES = ["bar", "popup"] as const;
export type SiteNoticeStyle = (typeof SITE_NOTICE_STYLES)[number];

export function isSiteNoticeStyle(value: unknown): value is SiteNoticeStyle {
  return typeof value === "string" && (SITE_NOTICE_STYLES as readonly string[]).includes(value);
}

export const SITE_NOTICE_SWITCH_KEYS = ["noticeShowOutages", "noticeShowMaintenanceInProgress", "noticeShowMaintenanceUpcoming"] as const;
export type SiteNoticeSwitchKey = (typeof SITE_NOTICE_SWITCH_KEYS)[number];

export interface SiteNoticeSettings {
  outages: boolean;
  maintenanceInProgress: boolean;
  maintenanceUpcoming: boolean;
  style: SiteNoticeStyle;
  /** True when the status feature is on and at least one switch is on. */
  active: boolean;
}

/** Read the settings from a saved navbar config. Anything missing or malformed is "off" / "bar". */
export function readSiteNoticeSettings(config: unknown): SiteNoticeSettings {
  const c = isRecord(config) ? config : {};
  const statusOn = c.statusEnabled === true;
  const outages = statusOn && c.noticeShowOutages === true;
  const maintenanceInProgress = statusOn && c.noticeShowMaintenanceInProgress === true;
  const maintenanceUpcoming = statusOn && c.noticeShowMaintenanceUpcoming === true;
  return {
    outages,
    maintenanceInProgress,
    maintenanceUpcoming,
    style: isSiteNoticeStyle(c.noticeStyle) ? c.noticeStyle : "bar",
    active: outages || maintenanceInProgress || maintenanceUpcoming,
  };
}

// ── What is sent to visitors ────────────────────────────────────────────────

export const MAX_BANNER_ITEMS = 5;
export const MAX_BANNER_SUMMARY = 140;
/** "Coming up" maintenance shows from this long before its start. */
export const UPCOMING_WINDOW_DAYS = 3;

/** For maintenance: whether it is under way or still to come. Null for an outage. */
export type BannerPhase = "in_progress" | "scheduled";

export interface BannerItem {
  id: string;
  category: "outage" | "maintenance";
  kind: NoticeKind;
  phase: BannerPhase | null;
  services: string[];
  area: string;
  /** Latest update, shortened. */
  summary: string;
  /** Time of that update (ISO). Changes when staff post a newer one. */
  updatedAt: string;
  scheduledStart: string | null;
  scheduledEnd: string | null;
}

/** Shorten to `max` characters on a word boundary, ending with an ellipsis. Line breaks become spaces. */
export function truncateSummary(text: string, max = MAX_BANNER_SUMMARY): string {
  const line = cleanLine(text);
  if (line.length <= max) return line;
  const room = line.slice(0, max - 1);
  const lastSpace = room.lastIndexOf(" ");
  // A single very long word has no boundary to cut on: cut it hard.
  const cut = lastSpace > max / 2 ? room.slice(0, lastSpace) : room;
  return `${cut.replace(/[\s.,;:!?-]+$/, "")}…`;
}

/** 0 full outage, 1 partial outage, 2 maintenance in progress, 3 maintenance coming up. */
export function bannerRank(item: Pick<BannerItem, "category" | "kind" | "phase">): number {
  if (item.category === "outage") return item.kind === "full" ? 0 : 1;
  return item.phase === "in_progress" ? 2 : 3;
}

function ms(value: string | null): number {
  const at = value === null ? NaN : Date.parse(value);
  return Number.isNaN(at) ? 0 : at;
}

/**
 * The notices to show site-wide right now, most important first, at most 5.
 *
 * RULES:
 * - Open outage notices, when `outages` is on.
 * - Open maintenance that is in progress or overdue, when `maintenanceInProgress`
 *   is on (overdue reads as in progress, as on the status page).
 * - Open maintenance that is scheduled and starts within the next 3 days
 *   (exactly 3 days counts), when `maintenanceUpcoming` is on.
 * - Never: information notices, resolved notices, maintenance closed by the
 *   24-hour safety net, or anything from the monitoring feed.
 * - Order: full outages, partial outages, maintenance in progress, then coming
 *   up. Within outages and in-progress the most recently updated is first;
 *   coming up is soonest first.
 * - The summary is the latest update that is not a closing message.
 */
export function buildBanner(notices: readonly Notice[], settings: SiteNoticeSettings, now: string | number): BannerItem[] {
  if (!settings.active) return [];
  const at = typeof now === "number" ? now : Date.parse(now);
  const items: BannerItem[] = [];

  for (const notice of notices) {
    if (notice.status !== "open" || notice.kind === null) continue;
    let phase: BannerPhase | null = null;
    if (notice.category === "outage") {
      if (!settings.outages) continue;
    } else if (notice.category === "maintenance") {
      const current = maintenancePhase(notice, at);
      if (current === "in_progress" || current === "overdue") {
        if (!settings.maintenanceInProgress) continue;
        phase = "in_progress";
      } else if (current === "scheduled") {
        const start = ms(notice.scheduledStart);
        if (!settings.maintenanceUpcoming || start - at > UPCOMING_WINDOW_DAYS * 24 * 60 * 60 * 1000) continue;
        phase = "scheduled";
      } else {
        continue;
      }
    } else {
      continue;
    }
    const latest = [...notice.entries].reverse().find((entry) => !entry.closing);
    if (!latest) continue;
    items.push({
      id: notice.id,
      category: notice.category,
      kind: notice.kind,
      phase,
      services: [...notice.services],
      area: notice.area,
      summary: truncateSummary(latest.text),
      updatedAt: latest.at,
      scheduledStart: notice.scheduledStart,
      scheduledEnd: notice.scheduledEnd,
    });
  }

  return items
    .sort((a, b) => {
      const rank = bannerRank(a) - bannerRank(b);
      if (rank !== 0) return rank;
      return a.phase === "scheduled" ? ms(a.scheduledStart) - ms(b.scheduledStart) : ms(b.updatedAt) - ms(a.updatedAt);
    })
    .slice(0, MAX_BANNER_ITEMS);
}

function isoOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value)) ? value : null;
}

/** Re-check banner items received over HTTP with the same allow-list. Anything malformed is dropped. */
export function sanitiseBanner(raw: unknown): BannerItem[] {
  if (!Array.isArray(raw)) return [];
  const items: BannerItem[] = [];
  for (const entry of raw.slice(0, MAX_BANNER_ITEMS * 4)) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === "string" ? cleanLine(entry.id).slice(0, 64) : "";
    const category = entry.category === "outage" || entry.category === "maintenance" ? entry.category : null;
    const updatedAt = isoOrNull(entry.updatedAt);
    if (id === "" || category === null || updatedAt === null) continue;
    if (typeof entry.kind !== "string" || !(KINDS_BY_CATEGORY[category] as readonly string[]).includes(entry.kind)) continue;
    const phase: BannerPhase | null =
      category === "outage" ? null : entry.phase === "in_progress" || entry.phase === "scheduled" ? entry.phase : null;
    if (category === "maintenance" && phase === null) continue;
    const services = (Array.isArray(entry.services) ? entry.services : [])
      .filter((s): s is string => typeof s === "string")
      .map((s) => cleanLine(s).slice(0, 40))
      .filter((s) => s !== "")
      .slice(0, MAX_NOTICE_SERVICES);
    const summary = typeof entry.summary === "string" ? truncateSummary(entry.summary.slice(0, MAX_BANNER_SUMMARY * 4)) : "";
    if (services.length === 0 || summary === "") continue;
    items.push({
      id,
      category,
      kind: entry.kind as NoticeKind,
      phase,
      services,
      area: typeof entry.area === "string" ? cleanLine(entry.area).slice(0, MAX_NOTICE_AREA) : "",
      summary,
      updatedAt,
      scheduledStart: category === "maintenance" ? isoOrNull(entry.scheduledStart) : null,
      scheduledEnd: category === "maintenance" ? isoOrNull(entry.scheduledEnd) : null,
    });
    if (items.length === MAX_BANNER_ITEMS) break;
  }
  return items;
}

// ── Wording and look ────────────────────────────────────────────────────────

export type BannerTone = "down" | "warn" | "sched";
export type BannerIcon = "alert" | "tool" | "calendar";

/** White text is at least 4.5:1 on each (6.5:1, 5.0:1 and 10.4:1). */
export const BANNER_TONE_COLOURS: Record<BannerTone, string> = { down: "#b91c1c", warn: "#b45309", sched: "#1e3a8a" };

export const BANNER_ICON_PATHS: Record<BannerIcon, string> = {
  alert: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 7v6M12 16.5h.01",
  tool: "M14.5 6.5a4 4 0 0 0-5.2 5.2L4 17v3h3l5.3-5.3a4 4 0 0 0 5.2-5.2l-2.6 2.6-2.4-.6-.6-2.4z",
  calendar: "M6 5h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 10h16M9 3v4M15 3v4",
};

export function bannerLook(item: Pick<BannerItem, "category" | "kind" | "phase">): { tone: BannerTone; icon: BannerIcon } {
  if (item.category === "outage") return { tone: "down", icon: "alert" };
  return item.phase === "in_progress" ? { tone: "warn", icon: "tool" } : { tone: "sched", icon: "calendar" };
}

/** "Outage: Fibre in …" style headline: the kind of notice, then the area when given, otherwise the services. */
export function bannerHeadline(item: BannerItem): string {
  const lead =
    item.category === "outage" ? (item.kind === "full" ? "Outage" : "Partly affected")
    : item.phase === "in_progress" ? "Maintenance in progress"
    : "Planned maintenance";
  return `${lead}: ${item.area !== "" ? item.area : item.services.join(", ")}`;
}

function joinList(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** "1 outage and 1 maintenance in progress" for the combined form. */
export function bannerBreakdown(items: readonly BannerItem[]): string {
  const outages = items.filter((i) => i.category === "outage").length;
  const inProgress = items.filter((i) => i.phase === "in_progress").length;
  const upcoming = items.filter((i) => i.phase === "scheduled").length;
  const parts = [
    outages > 0 ? `${outages} ${outages === 1 ? "outage" : "outages"}` : null,
    inProgress > 0 ? `${inProgress} maintenance in progress` : null,
    upcoming > 0 ? `${upcoming} planned maintenance` : null,
  ].filter((part): part is string => part !== null);
  return joinList(parts);
}

// ── Dismissal (pure parts; storage lives in the component) ──────────────────

export const DISMISSED_STORAGE_KEY = "site-notices-dismissed";
const MAX_DISMISSED = 50;

/** Identifies one notice at one update: a newer update gives a new key, so the notice shows again. */
export function dismissKey(item: Pick<BannerItem, "id" | "updatedAt">): string {
  return `${item.id}@${item.updatedAt}`;
}

/** Key of the combined form: its members' keys, sorted, so the order they arrive in does not matter. */
export function combinedDismissKey(items: readonly Pick<BannerItem, "id" | "updatedAt">[]): string {
  return items.map(dismissKey).sort().join("|");
}

/** The notices still to show: those the visitor has not dismissed at their current update. */
export function visibleBannerItems(items: readonly BannerItem[], dismissed: readonly string[]): BannerItem[] {
  const hidden = new Set(dismissed);
  return items.filter((item) => !hidden.has(dismissKey(item)));
}

/** Add the keys of everything being dismissed (the single notice, or every member of the combined form). */
export function addDismissed(dismissed: readonly string[], items: readonly Pick<BannerItem, "id" | "updatedAt">[]): string[] {
  const keys = items.map(dismissKey);
  const kept = dismissed.filter((key) => !keys.includes(key));
  return [...kept, ...keys].slice(-MAX_DISMISSED);
}

/** Read the stored list. Anything unreadable is an empty list. */
export function parseDismissed(raw: string | null): string[] {
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((key): key is string => typeof key === "string" && key.length <= 120).slice(-MAX_DISMISSED);
  } catch {
    return [];
  }
}
