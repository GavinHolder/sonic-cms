/**
 * GET  /api/status-notices — list every staff-written status notice (EDITOR and above)
 * POST /api/status-notices — post a new notice (EDITOR and above)
 *
 * Notices are stored in /data/status-notices.json (lib/status-notices-server.ts).
 * Visitors never use these routes: they receive the visitor-safe copy through
 * GET /api/public/network-status.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-middleware";
import { createNotice } from "@/lib/status-notices";
import { bodyHasPlaceIds, createNoticeSchema } from "@/lib/status-notices-schemas";
import { changeStatusNotices, readStatusNotices } from "@/lib/status-notices-server";
import { noticeChangeResponse, noticeErrorResponse, readValidBody } from "@/lib/status-notices-http";
import { getKnownStatusServices } from "@/lib/network-status-fetch";
import { listCoverageAreaOptions } from "@/lib/coverage-areas";
import { withinCoverageTimeout } from "@/lib/coverage-timeout";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const [notices, services] = await Promise.all([readStatusNotices(), getKnownStatusServices()]);
    return NextResponse.json(
      // `services` = the names offered in the "Services affected" list (feed + extras).
      { success: true, data: notices, services: services.names },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return noticeErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    // Services must be known names, unless the feed's names cannot be read at all
    // (monitoring unreachable): staff must still be able to post during that outage.
    const known = await getKnownStatusServices();
    // The coverage map list is read only when places were picked, and never for long:
    // a notice without places (free-text "other area" only) posts without the database,
    // and one with places is refused if the list cannot be read in time.
    const body = await readValidBody(request, async (json) => {
      const areas = bodyHasPlaceIds(json) ? await withinCoverageTimeout(listCoverageAreaOptions()).catch(() => null) : null;
      return createNoticeSchema(known.complete ? known.names : null, areas);
    });
    if (!body.ok) return body.response;

    const result = await changeStatusNotices((notices, { now, newId }) => createNotice(notices, body.data, now, newId));
    return noticeChangeResponse(request, user, "create", result, 201);
  } catch (error) {
    return noticeErrorResponse(error);
  }
}
