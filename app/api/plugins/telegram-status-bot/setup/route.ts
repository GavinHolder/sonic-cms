/**
 * Telegram status bot — setup (SUPER_ADMIN only).
 *
 * POST   { action: "check", token }                         who does this token belong to? (nothing stored)
 * POST   { action: "connect", token, timezone, webhookUrl } store the token encrypted and register the webhook
 * PATCH  { timezone }                                       change the timezone used for times in Telegram
 * DELETE                                                    disconnect: remove the webhook, token, secret and links
 *
 * The token is only ever received here; no route returns it.
 */

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireRole } from "@/lib/api-middleware";
import { auditLog } from "@/lib/audit-log";
import { checkRateLimit } from "@/lib/rate-limit";
import { PLUGIN_SLUG } from "@/lib/telegram/bot";
import { checkBotToken, connectBot, disconnectBot, setBotTimezone } from "@/lib/telegram/setup";
import { readAdminBody, setupFailure, setupResponse, unreadableBody } from "@/lib/telegram/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const user = requireRole(request, "SUPER_ADMIN");
    if (user instanceof NextResponse) return user;

    // Each check or connect calls Telegram: bounded per administrator.
    if (!checkRateLimit(`telegram-setup:${user.userId}`, "api").allowed) {
      return errorResponse("RATE_LIMITED", "Too many attempts. Wait a minute and try again.", 429);
    }
    const body = await readAdminBody(request);
    if (!body) return unreadableBody();

    if (body.action === "check") return setupResponse(await checkBotToken(body.token));
    if (body.action !== "connect") return unreadableBody();

    const result = await connectBot(request, { token: body.token, timezone: body.timezone, webhookUrl: body.webhookUrl });
    if (result.ok) {
      await auditLog(request, user, { action: "connect", resource: PLUGIN_SLUG, details: { role: user.role, bot: result.data.username } });
    }
    return setupResponse(result);
  } catch (error) {
    return setupFailure(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const user = requireRole(request, "SUPER_ADMIN");
    if (user instanceof NextResponse) return user;

    const body = await readAdminBody(request);
    if (!body) return unreadableBody();
    const result = await setBotTimezone(body.timezone);
    if (result.ok) await auditLog(request, user, { action: "set_timezone", resource: PLUGIN_SLUG, details: { role: user.role, timezone: result.data.timezone } });
    return setupResponse(result);
  } catch (error) {
    return setupFailure(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = requireRole(request, "SUPER_ADMIN");
    if (user instanceof NextResponse) return user;

    const result = await disconnectBot();
    await auditLog(request, user, { action: "disconnect", resource: PLUGIN_SLUG, details: { role: user.role } });
    return setupResponse(result);
  } catch (error) {
    return setupFailure(error);
  }
}
