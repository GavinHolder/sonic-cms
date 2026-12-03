/**
 * POST /api/plugins/telegram-status-bot/test — send the test message to every linked person (SUPER_ADMIN).
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole, errorResponse } from "@/lib/api-middleware";
import { checkRateLimit } from "@/lib/rate-limit";
import { sendTestMessage } from "@/lib/telegram/setup";
import { setupFailure, setupResponse } from "@/lib/telegram/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const user = requireRole(request, "SUPER_ADMIN");
    if (user instanceof NextResponse) return user;

    if (!checkRateLimit(`telegram-test:${user.userId}`, "upload").allowed) {
      return errorResponse("RATE_LIMITED", "Too many test messages. Wait a minute and try again.", 429);
    }
    return setupResponse(await sendTestMessage());
  } catch (error) {
    return setupFailure(error);
  }
}
