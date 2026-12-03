/**
 * GET /api/status-notices/areas — the fibre areas and towers on the coverage map
 * that staff can pick when posting a status notice (EDITOR and above).
 *
 * Read only. The list comes from lib/coverage-areas.ts; a database failure is a
 * plain 500 so the form can show "could not be loaded" with a retry.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-middleware";
import { listCoverageAreaOptions } from "@/lib/coverage-areas";
import { noticeErrorResponse } from "@/lib/status-notices-http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const options = await listCoverageAreaOptions();
    return NextResponse.json({ success: true, data: options }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return noticeErrorResponse(error);
  }
}
