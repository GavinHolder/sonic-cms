/**
 * GET /api/plugins/telegram-status-bot/status — what the admin page shows (SUPER_ADMIN).
 * `?health=1` also asks Telegram about the webhook. Never returns the token or the secret.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-middleware";
import { getBotStatus } from "@/lib/telegram/setup";
import { setupFailure } from "@/lib/telegram/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const user = requireRole(request, "SUPER_ADMIN");
    if (user instanceof NextResponse) return user;

    const status = await getBotStatus(request, request.nextUrl.searchParams.get("health") === "1");
    return NextResponse.json({ success: true, data: status }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return setupFailure(error);
  }
}
