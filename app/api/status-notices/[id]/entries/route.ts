/**
 * POST /api/status-notices/[id]/entries — add a follow-up entry to a notice (EDITOR and above)
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-middleware";
import { addNoticeEntry } from "@/lib/status-notices";
import { entryTextSchema } from "@/lib/status-notices-schemas";
import { changeStatusNotices } from "@/lib/status-notices-server";
import { noticeChangeResponse, noticeErrorResponse, readValidBody } from "@/lib/status-notices-http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const { id } = await params;
    const body = await readValidBody(request, entryTextSchema);
    if (!body.ok) return body.response;

    const result = await changeStatusNotices((notices, { now, newId }) =>
      addNoticeEntry(notices, id, body.data.text, now, newId),
    );
    return noticeChangeResponse(request, user, "add_entry", result, 201);
  } catch (error) {
    return noticeErrorResponse(error);
  }
}
