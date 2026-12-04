/**
 * Status notices — shared helpers for the API routes under /api/status-notices.
 * Server only. Keeps body reading, validation errors, "not found / limit"
 * answers, store failures and the audit line identical across the routes.
 */

import { NextRequest, NextResponse } from "next/server";
import type { z } from "zod";
import { errorResponse, handleApiError } from "@/lib/api-middleware";
import { auditLog } from "@/lib/audit-log";
import type { JWTPayload } from "@/lib/auth";
import { readCappedText } from "@/lib/capped-body";
import { NoticeStoreError, type NoticeChange } from "@/lib/status-notices";
import type { NoticeActor } from "@/lib/status-notices-ops";

/** Request bodies are small text forms; anything larger is refused before it is read. */
export const MAX_BODY_BYTES = 16 * 1024;

export type ParsedBody<T> = { ok: true; data: T } | { ok: false; response: NextResponse };

/**
 * Read and validate a JSON body. Every failure is a 400 with a plain message.
 * `schema` may be a function of the parsed JSON, for a schema that depends on
 * what was sent (it must not throw).
 */
export async function readValidBody<S extends z.ZodType>(
  request: NextRequest,
  schema: S | ((json: unknown) => Promise<S>),
): Promise<ParsedBody<z.infer<S>>> {
  // Refused on the declared Content-Length first, then by a capped streamed read.
  const text = await readCappedText(request, MAX_BODY_BYTES, true).catch(() => null);
  if (text === null) {
    return { ok: false, response: errorResponse("VALIDATION_ERROR", "That is too much text.", 400) };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, response: errorResponse("VALIDATION_ERROR", "The request could not be read.", 400) };
  }
  const parsed = (typeof schema === "function" ? await schema(json) : schema).safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.length ? String(issue.path[0]) : undefined;
    return { ok: false, response: errorResponse("VALIDATION_ERROR", issue?.message ?? "Check the form and try again.", 400, field) };
  }
  return { ok: true, data: parsed.data };
}

/** The signed-in user as the store records them. Only ever built from the verified token. */
export function noticeActorOf(user: JWTPayload): NoticeActor {
  return { ref: `user:${user.userId}`, name: user.username };
}

export type NoticeAuditAction = "create" | "add_entry" | "edit_entry" | "edit_times" | "close" | "reopen" | "delete";

/**
 * Answer for a notice change. A successful change is recorded in the audit log
 * (who, role, action, notice id; never the message text). The user is never
 * part of the response.
 */
export async function noticeChangeResponse(
  request: NextRequest,
  user: JWTPayload,
  action: NoticeAuditAction,
  result: NoticeChange,
  successStatus = 200,
): Promise<NextResponse> {
  if (!result.ok) {
    if (result.code === "NOT_FOUND") return errorResponse("NOT_FOUND", result.message, 404);
    // Photos that may not go on this message: its own code, so the form can say which part was refused.
    return errorResponse(result.code === "MEDIA_NOT_ALLOWED" ? "MEDIA_NOT_ALLOWED" : "VALIDATION_ERROR", result.message, 400, result.field);
  }
  await auditLog(request, user, {
    action,
    resource: "status-notice",
    resourceId: result.notice.id,
    details: { role: user.role },
  });
  return NextResponse.json({ success: true, data: result.notice }, { status: successStatus });
}

/** Catch-all for the routes: a store that cannot save safely is a plain 500; the rest as usual. */
export function noticeErrorResponse(error: unknown): NextResponse {
  if (error instanceof NoticeStoreError) return errorResponse("STORE_UNREADABLE", error.message, 500);
  return handleApiError(error);
}
