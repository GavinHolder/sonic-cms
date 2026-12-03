/**
 * Telegram status bot — linked people (SUPER_ADMIN only).
 *
 * POST   new one-time link code (shown once; only its keyed hash is stored)
 * DELETE { chatId }  remove a linked person
 */

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-middleware";
import { auditLog } from "@/lib/audit-log";
import { PLUGIN_SLUG } from "@/lib/telegram/bot";
import { createLinkCode, removeLink } from "@/lib/telegram/setup";
import { readAdminBody, setupFailure, setupResponse, unreadableBody } from "@/lib/telegram/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const user = requireRole(request, "SUPER_ADMIN");
    if (user instanceof NextResponse) return user;

    const result = await createLinkCode(user.username);
    if (result.ok) await auditLog(request, user, { action: "create_link_code", resource: PLUGIN_SLUG, details: { role: user.role } });
    return setupResponse(result);
  } catch (error) {
    return setupFailure(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = requireRole(request, "SUPER_ADMIN");
    if (user instanceof NextResponse) return user;

    const body = await readAdminBody(request);
    if (!body) return unreadableBody();
    const result = await removeLink(body.chatId);
    if (result.ok) await auditLog(request, user, { action: "remove_link", resource: PLUGIN_SLUG, resourceId: String(body.chatId), details: { role: user.role } });
    return setupResponse(result);
  } catch (error) {
    return setupFailure(error);
  }
}
