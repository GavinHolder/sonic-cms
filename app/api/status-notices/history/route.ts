/**
 * GET /api/status-notices/history?page=&month=&q=&category=&service=&ended= — every
 * staff-written update ever posted, newest first, grouped by day, 20 a page
 * (EDITOR and above).
 *
 * Removed updates are listed too, marked `deleted`: nothing is ever taken out of
 * the record. `month` is "YYYY-MM" (none = all time); `q` searches the area,
 * places, services and message texts; `category` and `service` narrow the list.
 * `ended=1` lists only the notices that have ended (resolved, or maintenance
 * closed by the 24-hour safety net) and leaves removed ones out; it only reads.
 * A value that is present but wrong is a 400.
 *
 * Days, "today" and what a month covers follow the site timezone (the admin
 * setting `statusTimezone`, UTC by default). Staff updates are never rolled up.
 */

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireRole } from "@/lib/api-middleware";
import { getKnownStatusServices } from "@/lib/network-status-fetch";
import { readNavbarConfig } from "@/lib/navbar-config-server";
import { ADMIN_HISTORY_PAGE_SIZE, dayKeyOf, historySettings } from "@/lib/status-history";
import { adminHistoryQuerySchema, readHistoryQuery } from "@/lib/status-history-schemas";
import { HistoryUnavailableError, listNoticeHistory } from "@/lib/status-history-server";
import { noticeErrorResponse } from "@/lib/status-notices-http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const query = readHistoryQuery(request.nextUrl.searchParams, adminHistoryQuerySchema);
    if (!query.ok) return errorResponse("VALIDATION_ERROR", query.message, 400, query.field);

    const now = new Date();
    const { timezone } = historySettings(await readNavbarConfig());
    const [history, services] = await Promise.all([
      listNoticeHistory({ ...query.data, pageSize: ADMIN_HISTORY_PAGE_SIZE, includeDeleted: true, timezone }, now),
      getKnownStatusServices(),
    ]);
    return NextResponse.json(
      // `services` = the names offered in the service filter; `today` = the day "Today" is measured from.
      { success: true, data: history, services: services.names, today: dayKeyOf(now, timezone) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof HistoryUnavailableError) return errorResponse("STORE_UNREADABLE", error.message, 500);
    return noticeErrorResponse(error);
  }
}
