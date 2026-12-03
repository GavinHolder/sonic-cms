/**
 * GET  /api/status-notices — list every staff-written status notice (EDITOR and above)
 * POST /api/status-notices — post a new notice (EDITOR and above)
 *
 * Notices are stored in the database (lib/status-notices-server.ts).
 * Visitors never use these routes: they receive the visitor-safe copy through
 * GET /api/public/network-status.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-middleware";
import { createStatusNotice, currentCreateNoticeSchema } from "@/lib/status-notices-actions";
import { readStatusNotices } from "@/lib/status-notices-server";
import { noticeActorOf, noticeChangeResponse, noticeErrorResponse, readValidBody } from "@/lib/status-notices-http";
import { getKnownStatusServices } from "@/lib/network-status-fetch";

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

    // Same validation and the same create function as the Telegram status bot (lib/status-notices-actions.ts):
    // the known service names are read first, and the coverage map list only when places were picked.
    const body = await readValidBody(request, await currentCreateNoticeSchema());
    if (!body.ok) return body.response;

    const result = await createStatusNotice(body.data, noticeActorOf(user));
    return noticeChangeResponse(request, user, "create", result, 201);
  } catch (error) {
    return noticeErrorResponse(error);
  }
}
