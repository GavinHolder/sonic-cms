/**
 * Status history — what the public "Resolved" list sends and how it is drawn.
 *
 * Pure, shared by the server (GET /api/public/network-status/resolved) and the
 * status page. A row is turned into a card by the SAME function that builds
 * every other card on the page (buildStatusView), so a resolved incident looks
 * identical whether it came from the live answer or from a history page.
 *
 * INVARIANTS:
 * 1. A staff notice travels only in the visitor-safe shape (PublicNotice): never
 *    its author, never a removed notice, never an internal entry id.
 * 2. Everything received over HTTP is read again here before it is drawn; a row
 *    that does not read, or whose type is not known yet, is left out.
 */

import {
  buildStatusView,
  parseWallClock,
  unknownStatus,
  type StatusCard,
} from "@/lib/network-status";
import { PUBLIC_RESOLVED_DAYS, publicHistoryDays, sanitisePublicNotices, type PublicNotice } from "@/lib/status-notices";
import { PUBLIC_HISTORY_PAGE_SIZE, pageInfo, type DayGroup, type PageInfo } from "@/lib/status-history";

export const RESOLVED_API_PATH = "/api/public/network-status/resolved";

export type PublicResolvedRow =
  | { type: "notice"; notice: PublicNotice }
  | { type: "incident"; id: string; service: string; startedAt: string; endedAt: string };

export interface PublicResolvedPage extends PageInfo {
  /** How many days back the list goes (the admin setting, 1 to 365). */
  windowDays: number;
  /** ISO time the page was worked out: the "now" every card on it is built with. */
  generatedAt: string;
  /** True when the history could not be read; the page is then empty. */
  unavailable?: true;
  days: DayGroup<PublicResolvedRow>[];
}

/** A page with nothing on it (history switched off, nothing resolved, or unreadable). */
export function emptyResolvedPage(generatedAt: string, unavailable = false, windowDays: number = PUBLIC_RESOLVED_DAYS): PublicResolvedPage {
  return {
    ...pageInfo(0, 1, PUBLIC_HISTORY_PAGE_SIZE),
    windowDays: publicHistoryDays(windowDays),
    generatedAt,
    ...(unavailable ? { unavailable: true as const } : {}),
    days: [],
  };
}

/** The address of one page of the list. `service` is the picked service filter, or null for all. */
export function resolvedPageUrl(page: number, service: string | null): string {
  const params = new URLSearchParams({ page: String(page) });
  if (service !== null && service !== "") params.set("service", service);
  return `${RESOLVED_API_PATH}?${params.toString()}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const MAX_TEXT = 80;
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" && value.length <= MAX_TEXT ? value : null);

function parseRow(raw: unknown): PublicResolvedRow | null {
  if (!isRecord(raw)) return null;
  if (raw.type === "notice") {
    const notice = sanitisePublicNotices([raw.notice])[0];
    return notice ? { type: "notice", notice } : null;
  }
  if (raw.type === "incident") {
    const [id, service, startedAt, endedAt] = [text(raw.id), text(raw.service), text(raw.startedAt), text(raw.endedAt)];
    if (id === null || service === null || startedAt === null || endedAt === null) return null;
    if (!parseWallClock(startedAt) || !parseWallClock(endedAt)) return null;
    return { type: "incident", id, service, startedAt, endedAt };
  }
  // A row type from a newer server: skipped rather than drawn wrongly.
  return null;
}

/** Read the answer of the resolved route. Null when it is not a page at all. */
export function parseResolvedPage(raw: unknown): PublicResolvedPage | null {
  if (!isRecord(raw) || !Array.isArray(raw.days)) return null;
  const numbers = [raw.page, raw.pages, raw.total, raw.perPage];
  if (!numbers.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0)) return null;
  const generatedAt = typeof raw.generatedAt === "string" && !Number.isNaN(Date.parse(raw.generatedAt)) ? raw.generatedAt : null;
  if (generatedAt === null) return null;
  const days: DayGroup<PublicResolvedRow>[] = [];
  for (const group of raw.days) {
    if (!isRecord(group) || typeof group.day !== "string" || !Array.isArray(group.rows)) continue;
    const rows = group.rows.map(parseRow).filter((row): row is PublicResolvedRow => row !== null);
    if (rows.length > 0) days.push({ day: group.day.slice(0, 10), rows });
  }
  const info = pageInfo(raw.total as number, raw.page as number, (raw.perPage as number) || PUBLIC_HISTORY_PAGE_SIZE);
  return {
    ...info,
    // The server has already clamped the page; keep its page count even when rows were left out here.
    pages: Math.max(info.pages, raw.pages as number, 1),
    windowDays: publicHistoryDays(raw.windowDays),
    generatedAt,
    ...(raw.unavailable === true ? { unavailable: true as const } : {}),
    days,
  };
}

/**
 * The card for one row, built by buildStatusView (the one place cards are made).
 * Null when the row does not give a resolved card, for example a notice that was
 * reopened between the server's answer and now.
 */
export function resolvedRowCard(row: PublicResolvedRow, generatedAt: string): StatusCard | null {
  const base = unknownStatus(generatedAt);
  if (row.type === "notice") {
    return buildStatusView({ ...base, notices: [row.notice] }, generatedAt).resolved[0] ?? null;
  }
  const card = buildStatusView(
    { ...base, recentIncidents: [{ group: row.service, startedAt: row.startedAt, endedAt: row.endedAt }] },
    generatedAt,
  ).resolved[0];
  // buildStatusView keys a feed card by its position in one answer; here the stored id is the stable key.
  return card ? { ...card, key: `incident-${row.id}` } : null;
}
