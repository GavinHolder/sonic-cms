/**
 * PATCH /api/status-notices/[id]/entries/[entryId] — correct the text of one entry (EDITOR and above)
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-middleware";
import { editStatusNoticeEntry } from "@/lib/status-notices-actions";
import { entryWriteSchema } from "@/lib/status-notices-schemas";
import { noticeActorOf, noticeChangeResponse, noticeErrorResponse, readValidBody } from "@/lib/status-notices-http";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; entryId: string }> },
) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const { id, entryId } = await params;
    // `mediaIds` left out keeps the entry's photos; a list (even an empty one) replaces them.
    const body = await readValidBody(request, entryWriteSchema);
    if (!body.ok) return body.response;

    const result = await editStatusNoticeEntry(id, entryId, body.data.text, noticeActorOf(user), body.data.mediaIds);
    return noticeChangeResponse(request, user, "edit_entry", result);
  } catch (error) {
    return noticeErrorResponse(error);
  }
}
