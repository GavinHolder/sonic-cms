/**
 * POST /api/media/upload/notice — upload one photo for a status message (EDITOR and above).
 *
 * The body is the file itself (no form), one file per request. The answer names
 * the stored photo; it is put on a message by sending its id as `mediaIds` to
 * the status-notice routes. Everything past the two guards is
 * lib/status-notices-media-upload.ts.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole, requireSameOrigin } from "@/lib/api-middleware";
import { handleNoticeUpload } from "@/lib/status-notices-media-upload";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const user = requireRole(request, "EDITOR");
  if (user instanceof NextResponse) return user;
  const sameOrigin = requireSameOrigin(request);
  if (sameOrigin instanceof NextResponse) return sameOrigin;

  return handleNoticeUpload(request, user);
}
