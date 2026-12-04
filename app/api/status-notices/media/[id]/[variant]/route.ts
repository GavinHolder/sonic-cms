/**
 * GET /api/status-notices/media/[id]/[variant] — one stored photo, for staff (EDITOR and above).
 *
 * Also shows photos that are not on a visible message: just uploaded, taken off
 * a message, or on a removed notice. Never cached. All of it is
 * lib/status-notices-media-serve.ts.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-middleware";
import { serveAdminNoticeMedia } from "@/lib/status-notices-media-serve";
import { noticeErrorResponse } from "@/lib/status-notices-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string; variant: string }> }) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const { id, variant } = await context.params;
    return await serveAdminNoticeMedia(request, id, variant);
  } catch (error) {
    return noticeErrorResponse(error);
  }
}
