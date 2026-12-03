/**
 * PATCH /api/status-notices/[id]/entries/[entryId] — correct the text of one entry (EDITOR and above)
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole, handleApiError } from "@/lib/api-middleware";
import { editNoticeEntry, entryTextSchema } from "@/lib/status-notices";
import { changeStatusNotices } from "@/lib/status-notices-server";
import { noticeChangeResponse, readValidBody } from "@/lib/status-notices-http";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; entryId: string }> },
) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const { id, entryId } = await params;
    const body = await readValidBody(request, entryTextSchema);
    if (!body.ok) return body.response;

    const result = await changeStatusNotices((notices) => editNoticeEntry(notices, id, entryId, body.data.text));
    return noticeChangeResponse(result);
  } catch (error) {
    return handleApiError(error);
  }
}
