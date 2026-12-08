/**
 * Network status — keeping the monitoring feed's ended incidents.
 *
 * The feed only lists its most recent incidents, so each one is stored the first
 * time it is seen (table status_feed_incidents). Nothing reads the table yet; it
 * exists so a later history view has data from this release onward.
 * Server only.
 *
 * ASSUMPTIONS:
 * 1. Feed times are zone-less wall-clock text. They are stored exactly as sent;
 *    `endedUtc` and `seconds` read the same text as if it were UTC, which is only
 *    used for ordering and for the length of the incident.
 * 2. One incident is identified by its service (case-insensitive) and start time.
 *
 * INVARIANT: this can never change, delay or fail the status answer. It is
 * called without being awaited and every error ends here.
 *
 * FAILURE MODES:
 * - Database down or table missing → the incidents are not stored this time and
 *   are tried again on the next feed read; logged at most once every 10 minutes.
 * - An incident with an unreadable start or end, or an end before its start → skipped.
 */

import { prisma } from "@/lib/prisma";
import { parseWallClock, type NetworkStatus, type RecentIncident } from "@/lib/network-status";
import { MAX_PUBLIC_RESOLVED_DAYS, publicHistoryDays, serviceKey, type PublicHistoryWindow } from "@/lib/status-notices";

export interface FeedIncidentRow {
  service: string;
  serviceKey: string;
  startedAt: string;
  endedAt: string;
  endedUtc: Date;
  seconds: number;
  /** The start date as sent, YYYY-MM-DD. */
  dayKey: string;
}

/** The ended incidents of one feed answer as rows. Pure; incidents that cannot be read are left out. */
export function feedIncidentRows(incidents: readonly RecentIncident[]): FeedIncidentRow[] {
  const rows = new Map<string, FeedIncidentRow>();
  for (const incident of incidents) {
    const start = parseWallClock(incident.startedAt);
    const end = parseWallClock(incident.endedAt);
    if (!start || !end || incident.startedAt === null || incident.endedAt === null) continue;
    const startMs = Date.UTC(start.year, start.month - 1, start.day, start.hour, start.minute, start.second);
    const endMs = Date.UTC(end.year, end.month - 1, end.day, end.hour, end.minute, end.second);
    if (endMs < startMs) continue;
    const key = serviceKey(incident.group);
    const pad = (n: number) => String(n).padStart(2, "0");
    rows.set(`${key}|${incident.startedAt}`, {
      service: incident.group,
      serviceKey: key,
      startedAt: incident.startedAt,
      endedAt: incident.endedAt,
      endedUtc: new Date(endMs),
      seconds: Math.round((endMs - startMs) / 1000),
      dayKey: `${start.year}-${pad(start.month)}-${pad(start.day)}`,
    });
  }
  return [...rows.values()];
}

/**
 * The feed's ended incidents visitors may see in the live status answer: those
 * that ended in the last `days` days (the admin setting), by the same cut-off as
 * the staff notices (toPublicNotices) and the paged list. Pure; the list given
 * is never changed.
 *
 * At the longest setting the list is returned as it is: the answer is then
 * exactly what the feed sent, as before the setting existed. An incident whose
 * end cannot be read is kept (it was always shown, and it cannot be dated).
 */
export function feedIncidentsWithin(incidents: RecentIncident[], now: string, days: number): RecentIncident[] {
  const window = publicHistoryDays(days);
  if (window >= MAX_PUBLIC_RESOLVED_DAYS) return incidents;
  const cutoff = Date.parse(now) - window * 24 * 60 * 60 * 1000;
  return incidents.filter((incident) => {
    const end = parseWallClock(incident.endedAt);
    return !end || Date.UTC(end.year, end.month - 1, end.day, end.hour, end.minute, end.second) >= cutoff;
  });
}

/**
 * The feed's ended incidents for the admin's history window (publicHistoryWindow):
 * none at all while history is off, otherwise feedIncidentsWithin for the saved days.
 */
export function publicFeedIncidents(incidents: RecentIncident[], now: string, window: PublicHistoryWindow): RecentIncident[] {
  return window.enabled ? feedIncidentsWithin(incidents, now, window.days) : [];
}

const MAX_REMEMBERED = 500;
const LOG_EVERY_MS = 10 * 60 * 1000;

// On globalThis for the same reason as lib/status-notices-state.ts: the module may be loaded twice.
type Holder = { __statusFeedIncidents?: { stored: Set<string>; lastLogAt: number } };

function memory(): { stored: Set<string>; lastLogAt: number } {
  const holder = globalThis as Holder;
  holder.__statusFeedIncidents ??= { stored: new Set(), lastLogAt: 0 };
  return holder.__statusFeedIncidents;
}

function logFailure(error: unknown): void {
  const state = memory();
  if (Date.now() - state.lastLogAt < LOG_EVERY_MS) return;
  state.lastLogAt = Date.now();
  console.error("[status-feed-incidents] Feed incidents could not be stored:", error instanceof Error ? error.message : error);
}

/**
 * Store the feed's ended incidents that this process has not stored yet.
 * Fire and forget: returns at once, never throws, never rejects.
 */
export function persistFeedIncidents(status: Pick<NetworkStatus, "recentIncidents">): void {
  try {
    const state = memory();
    const fresh = feedIncidentRows(status.recentIncidents).filter((row) => !state.stored.has(`${row.serviceKey}|${row.startedAt}`));
    if (fresh.length === 0) return;
    prisma.statusFeedIncident
      .createMany({ data: fresh, skipDuplicates: true })
      .then(() => {
        if (state.stored.size + fresh.length > MAX_REMEMBERED) state.stored.clear();
        for (const row of fresh) state.stored.add(`${row.serviceKey}|${row.startedAt}`);
      })
      .catch(logFailure);
  } catch (error) {
    logFailure(error);
  }
}
