/**
 * GET /api/status-notices/media/[id]/[variant] — one stored photo, for staff (EDITOR and above).
 *
 * Also shows photos that are not on a visible message: just uploaded, taken off
 * a message, or on a removed notice. Never cached. All of it is
 * lib/status-notices-media-serve.ts.
 */

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireRole } from "@/lib/api-middleware";
import { prisma } from "@/lib/prisma";
import { isLiveEditor } from "@/lib/status-notices-media";
import { serveAdminNoticeMedia } from "@/lib/status-notices-media-serve";
import { noticeErrorResponse } from "@/lib/status-notices-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string; variant: string }> }) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;
    // The session is good for hours after an account is switched off or lowered: ask again.
    if (!(await isLiveEditor(prisma, `user:${user.userId}`))) return errorResponse("FORBIDDEN", "Your account can no longer view these photos.", 403);

    const { id, variant } = await context.params;
    return await serveAdminNoticeMedia(request, id, variant);
  } catch (error) {
    return noticeErrorResponse(error);
  }
}
