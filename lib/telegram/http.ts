/**
 * Telegram status bot — shared helpers for its SUPER_ADMIN API routes. Server only.
 */

import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-middleware";
import { readCappedText } from "@/lib/capped-body";
import type { SetupResult } from "./setup";

const MAX_ADMIN_BODY_BYTES = 4 * 1024;
const NO_STORE = { "Cache-Control": "no-store" };

/** The JSON object in a small admin request body, or null when it is too large, not JSON or not an object. */
export async function readAdminBody(request: NextRequest): Promise<Record<string, unknown> | null> {
  const text = await readCappedText(request, MAX_ADMIN_BODY_BYTES, true).catch(() => null);
  if (text === null) return null;
  try {
    const json: unknown = JSON.parse(text === "" ? "{}" : text);
    return typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function setupResponse<T>(result: SetupResult<T>): NextResponse {
  if (!result.ok) return errorResponse(result.status === 404 ? "NOT_FOUND" : "VALIDATION_ERROR", result.message, result.status, result.field);
  return NextResponse.json({ success: true, data: result.data }, { headers: NO_STORE });
}

/** Anything unexpected: a plain 500 with no detail (details could include what Telegram or the database said). */
export function setupFailure(error: unknown): NextResponse {
  console.error("[telegram-bot] An admin request failed:", error instanceof Error ? error.name : "error");
  return errorResponse("SERVER_ERROR", "That did not work. Try again in a moment.", 500);
}

export const unreadableBody = () => errorResponse("VALIDATION_ERROR", "The request could not be read.", 400);
