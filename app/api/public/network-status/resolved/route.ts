/**
 * GET /api/public/network-status/resolved?page=&service= — the status page's
 * "Resolved" list, one page at a time.
 *
 * Public, no auth. Staff notices that have ended and incidents the monitoring
 * feed reported, from the last N days only (the admin setting
 * `statusPublicHistoryDays`, 1 to 30, default 30; sent back as `windowDays`),
 * newest first, grouped by day, 10 a page. Older records stay in the database (and in the admin history); they are
 * simply not sent to visitors.
 *
 * Two more admin settings shape the list (read by historySettings, both off /
 * UTC by default): short automatic incidents can be rolled into one row per
 * service and day, and the site timezone decides which day a row is listed under.
 *
 * - Never includes a removed notice, an author, or anything outside the
 *   visitor-safe notice shape (lib/status-history-server.ts).
 * - `page` is a whole number from 1 (clamped to the last page); `service` is an
 *   optional service name. Anything else is a 400.
 * - Cached for 30 seconds like the status answer. An unreadable history, or the
 *   feature being off, gives an empty page that is not cached.
 */

import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-middleware";
import { readNavbarConfig } from "@/lib/navbar-config-server";
import { STATUS_CACHE_SECONDS } from "@/lib/network-status-fetch";
import { historySettings } from "@/lib/status-history";
import { emptyResolvedPage } from "@/lib/status-history-public";
import { publicResolvedQuerySchema, readHistoryQuery } from "@/lib/status-history-schemas";
import { readResolvedPage } from "@/lib/status-history-server";
import { publicHistoryDays } from "@/lib/status-notices";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  const query = readHistoryQuery(request.nextUrl.searchParams, publicResolvedQuerySchema);
  if (!query.ok) return errorResponse("VALIDATION_ERROR", query.message, 400, query.field);
  try {
    const config = await readNavbarConfig();
    const days = publicHistoryDays(config.statusPublicHistoryDays);
    if (config.statusEnabled !== true) {
      return NextResponse.json(emptyResolvedPage(new Date().toISOString(), false, days), { headers: NO_STORE });
    }
    const page = await readResolvedPage({ ...query.data, days, ...historySettings(config) });
    return NextResponse.json(page, {
      headers: page.unavailable ? NO_STORE : { "Cache-Control": `public, max-age=${STATUS_CACHE_SECONDS}` },
    });
  } catch {
    return NextResponse.json(emptyResolvedPage(new Date().toISOString(), true), { headers: NO_STORE });
  }
}
