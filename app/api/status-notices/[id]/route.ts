/**
 * PATCH  /api/status-notices/[id] — close a notice with a closing message, reopen it,
 *                                   or change an open maintenance notice's times (EDITOR and above)
 * DELETE /api/status-notices/[id] — delete a notice (EDITOR and above). The row is kept
 *                                   in the database (soft delete); it is gone from every list.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-middleware";
import { deleteStatusNotice, noticePatchAuditAction, patchStatusNotice } from "@/lib/status-notices-actions";
import { noticePatchSchema } from "@/lib/status-notices-schemas";
import { noticeActorOf, noticeChangeResponse, noticeErrorResponse, readValidBody } from "@/lib/status-notices-http";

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
