/**
 * PATCH  /api/status-notices/[id] — close a notice with a closing message, reopen it,
 *                                   or change an open maintenance notice's times (EDITOR and above)
 * DELETE /api/status-notices/[id] — delete a notice (EDITOR and above)
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-middleware";
import { closeNotice, deleteNotice, reopenNotice, setNoticeSchedule } from "@/lib/status-notices";
import { noticePatchSchema } from "@/lib/status-notices-schemas";
import { changeStatusNotices } from "@/lib/status-notices-server";
import { noticeChangeResponse, noticeErrorResponse, readValidBody } from "@/lib/status-notices-http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const { id } = await params;
    const body = await readValidBody(request, noticePatchSchema);
    if (!body.ok) return body.response;
    const patch = body.data;

    const result = await changeStatusNotices((notices, { now, newId }) => {
      if (patch.action === "close") return closeNotice(notices, id, patch.message, now, newId);
      if (patch.action === "reopen") return reopenNotice(notices, id);
      return setNoticeSchedule(notices, id, patch.scheduledStart, patch.scheduledEnd);
    });
    const action = patch.action === "schedule" ? "edit_times" : patch.action;
    return noticeChangeResponse(request, user, action, result);
  } catch (error) {
    return noticeErrorResponse(error);
  }
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const { id } = await params;
    const result = await changeStatusNotices((notices) => deleteNotice(notices, id));
    return noticeChangeResponse(request, user, "delete", result);
  } catch (error) {
    return noticeErrorResponse(error);
  }
}
