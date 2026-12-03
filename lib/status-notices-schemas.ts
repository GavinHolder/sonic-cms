/**
 * Status notices — request validation (zod).
 *
 * SERVER ONLY: imported by the /api/status-notices route handlers (and tests).
 * Kept out of lib/status-notices.ts so zod never reaches the public bundle
 * (the navbar status button and the status page import that module).
 */

import { z } from "zod";
import {
  MAX_NOTICE_AREA,
  MAX_NOTICE_TEXT,
  NOTICE_CATEGORIES,
  NOTICE_KINDS,
  checkNoticeServices,
  cleanLine,
  cleanMessage,
  isRecord,
  kindFits,
  scheduleProblem,
  type CreateNoticeInput,
} from "@/lib/status-notices";

// Raw input is bounded before cleaning so an enormous body is refused cheaply;
// the real limits apply to the cleaned text.
function messageField(requiredMessage: string) {
  return z
    .string({ error: requiredMessage })
    .max(MAX_NOTICE_TEXT * 4, `The message can be at most ${MAX_NOTICE_TEXT} characters.`)
    .transform(cleanMessage)
    .pipe(
      z.string()
        .min(1, requiredMessage)
        .max(MAX_NOTICE_TEXT, `The message can be at most ${MAX_NOTICE_TEXT} characters.`),
    );
}

const ISO_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Optional ISO date-time with a zone; stored as ISO UTC. Blank or missing → null. */
const scheduleField = z
  .union([z.string().max(40, "Enter a valid date and time."), z.null()])
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || value === null || value.trim() === "") return null;
    const ms = ISO_SHAPE.test(value.trim()) ? Date.parse(value.trim()) : NaN;
    if (Number.isNaN(ms)) {
      ctx.addIssue({ code: "custom", message: "Enter a valid date and time." });
      return z.NEVER;
    }
    return new Date(ms).toISOString();
  });

const createNoticeFields = z.object({
  category: z.enum(NOTICE_CATEGORIES, { error: "Choose a category." }),
  kind: z.union([z.enum(NOTICE_KINDS, { error: "Choose a type." }), z.null()]).optional(),
  services: z.array(z.unknown(), { error: "Choose at least one service." }),
  area: z
    .string()
    .max(MAX_NOTICE_AREA * 4, `The area can be at most ${MAX_NOTICE_AREA} characters.`)
    .transform(cleanLine)
    .pipe(z.string().max(MAX_NOTICE_AREA, `The area can be at most ${MAX_NOTICE_AREA} characters.`))
    .optional(),
  text: messageField("Enter a message."),
  scheduledStart: scheduleField,
  scheduledEnd: scheduleField,
});


/**
 * Validation for a new notice. `known` = the valid service names (null when they
 * cannot be read; see checkNoticeServices).
 * - The type must match the category (and information has none).
 * - A maintenance window only exists for maintenance: on any other category the
 *   two times are dropped. Planned maintenance needs a start; an end must be
 *   after the start.
 */
export function createNoticeSchema(known: readonly string[] | null) {
  return createNoticeFields.transform((input, ctx): CreateNoticeInput => {
    if (!kindFits(input.category, input.kind)) {
      ctx.addIssue({
        code: "custom",
        path: ["kind"],
        message: input.category === "info" ? "Information has no type." : "Choose a type that matches the category.",
      });
      return z.NEVER;
    }
    const kind = input.kind ?? null;
    const checked = checkNoticeServices(input.services, known);
    if (!checked.ok) {
      ctx.addIssue({ code: "custom", path: ["services"], message: checked.reason });
      return z.NEVER;
    }
    const isMaintenance = input.category === "maintenance";
    const scheduledStart = isMaintenance ? input.scheduledStart : null;
    const scheduledEnd = isMaintenance ? input.scheduledEnd : null;
    const problem = isMaintenance ? scheduleProblem(kind, scheduledStart, scheduledEnd) : null;
    if (problem) {
      ctx.addIssue({ code: "custom", path: [problem.field], message: problem.message });
      return z.NEVER;
    }
    return {
      category: input.category,
      kind,
      services: checked.services,
      area: input.area ?? "",
      text: input.text,
      scheduledStart,
      scheduledEnd,
    };
  });
}

export const entryTextSchema = z.object({ text: messageField("Enter a message.") });

export type NoticePatch =
  | { action: "close"; message: string }
  | { action: "reopen" }
  | { action: "schedule"; scheduledStart: string | null; scheduledEnd: string | null };

const closingMessage = messageField("Enter a closing message.");
const scheduleFields = z.object({ scheduledStart: scheduleField, scheduledEnd: scheduleField });

/**
 * PATCH body for one notice. Exactly one of:
 * - { status: "resolved", message }  close it; the message becomes the final entry
 * - { status: "open" }               reopen it (adds no entry)
 * - { scheduledStart, scheduledEnd } change an open maintenance notice's window
 */
export const noticePatchSchema = z.unknown().transform((raw, ctx): NoticePatch => {
  const fail = (message: string, field: string) => {
    ctx.addIssue({ code: "custom", path: [field], message });
    return z.NEVER;
  };
  if (!isRecord(raw)) return fail("The request could not be read.", "status");

  if (raw.status === "resolved") {
    const message = closingMessage.safeParse(raw.message);
    return message.success
      ? { action: "close", message: message.data }
      : fail(message.error.issues[0]?.message ?? "Enter a closing message.", "message");
  }
  if (raw.status === "open") return { action: "reopen" };
  if (raw.status !== undefined) return fail("Status must be open or resolved.", "status");

  if (!("scheduledStart" in raw) && !("scheduledEnd" in raw)) {
    return fail("Send a status of open or resolved, or new start and end times.", "status");
  }
  const times = scheduleFields.safeParse(raw);
  if (!times.success) {
    const issue = times.error.issues[0];
    return fail(issue?.message ?? "Enter a valid date and time.", String(issue?.path[0] ?? "scheduledStart"));
  }
  return { action: "schedule", scheduledStart: times.data.scheduledStart, scheduledEnd: times.data.scheduledEnd };
});
