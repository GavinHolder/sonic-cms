/**
 * GET /api/public/notice-media/[id]/[variant] — one photo of a status message, for visitors.
 *
 * `variant` is `thumb` or `full`. Served only while the photo is on a message
 * visitors can see; everything else is the same 404. All of it is
 * lib/status-notices-media-serve.ts.
 */

import type { NextRequest } from "next/server";
import { noticeMediaNotFound, servePublicNoticeMedia } from "@/lib/status-notices-media-serve";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string; variant: string }> }) {
  try {
    const { id, variant } = await context.params;
    return await servePublicNoticeMedia(request, id, variant);
  } catch {
    return noticeMediaNotFound();
  }
}
