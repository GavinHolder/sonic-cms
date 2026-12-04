/**
 * GET    /api/status-notices/[id] — one notice with its full timeline, for the update
 *                                   history (EDITOR and above). A removed notice is
 *                                   still answered, marked `deleted`.
 * PATCH  /api/status-notices/[id] — close a notice with a closing message, reopen it,
 *                                   or change an open maintenance notice's times (EDITOR and above)
 * DELETE /api/status-notices/[id] — delete a notice (EDITOR and above). The row is kept
 *                                   in the database (soft delete); it is gone from every list.
 */

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireRole } from "@/lib/api-middleware";
import { MAX_PLACE_ID } from "@/lib/status-notices";
import { HistoryUnavailableError, readNoticeTimeline } from "@/lib/status-history-server";
import { deleteStatusNotice, noticePatchAuditAction, patchStatusNotice } from "@/lib/status-notices-actions";
import { noticePatchSchema } from "@/lib/status-notices-schemas";
import { noticeActorOf, noticeChangeResponse, noticeErrorResponse, readValidBody } from "@/lib/status-notices-http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: RouteContext) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const { id } = await params;
    // Ids are short (a UUID, or a legacy id); anything longer cannot be one.
    const timeline = id.length > 0 && id.length <= MAX_PLACE_ID ? await readNoticeTimeline(id) : null;
    if (timeline === null) return errorResponse("NOT_FOUND", "That update no longer exists.", 404);
    return NextResponse.json({ success: true, data: timeline }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof HistoryUnavailableError) return errorResponse("STORE_UNREADABLE", error.message, 500);
    return noticeErrorResponse(error);
  }
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const { id } = await params;
    const body = await readValidBody(request, noticePatchSchema);
    if (!body.ok) return body.response;
    const patch = body.data;

    const result = await patchStatusNotice(id, patch, noticeActorOf(user));
    return noticeChangeResponse(request, user, noticePatchAuditAction(patch), result);
  } catch (error) {
    return noticeErrorResponse(error);
  }
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const { id } = await params;
    const result = await deleteStatusNotice(id, noticeActorOf(user));
    return noticeChangeResponse(request, user, "delete", result);
  } catch (error) {
    return noticeErrorResponse(error);
  }
}
