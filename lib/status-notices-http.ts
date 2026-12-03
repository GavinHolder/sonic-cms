/**
 * Status notices — shared helpers for the API routes under /api/status-notices.
 * Server only. Keeps body reading, validation errors and "not found / limit"
 * answers identical across the routes.
 */

import { NextRequest, NextResponse } from "next/server";
import type { z } from "zod";
import { errorResponse } from "@/lib/api-middleware";
import type { NoticeChange } from "@/lib/status-notices";

/** Request bodies are small text forms; anything larger is refused before parsing. */
const MAX_BODY_CHARS = 16 * 1024;

export type ParsedBody<T> = { ok: true; data: T } | { ok: false; response: NextResponse };

/** Read and validate a JSON body. Every failure is a 400 with a plain message. */
export async function readValidBody<S extends z.ZodType>(request: NextRequest, schema: S): Promise<ParsedBody<z.infer<S>>> {
  let json: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) {
      return { ok: false, response: errorResponse("VALIDATION_ERROR", "That is too much text.", 400) };
    }
    json = JSON.parse(text);
  } catch {
    return { ok: false, response: errorResponse("VALIDATION_ERROR", "The request could not be read.", 400) };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.length ? String(issue.path[0]) : undefined;
    return { ok: false, response: errorResponse("VALIDATION_ERROR", issue?.message ?? "Check the form and try again.", 400, field) };
  }
  return { ok: true, data: parsed.data };
}

/** Turn the result of a notice change into the API answer. */
export function noticeChangeResponse(result: NoticeChange, successStatus = 200): NextResponse {
  if (!result.ok) {
    return result.code === "NOT_FOUND"
      ? errorResponse("NOT_FOUND", result.message, 404)
      : errorResponse("VALIDATION_ERROR", result.message, 400, result.field);
  }
  return NextResponse.json({ success: true, data: result.notice }, { status: successStatus });
}
