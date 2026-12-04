/**
 * Status notices — request validation (zod).
 *
 * SERVER ONLY: imported by the /api/status-notices route handlers (and tests).
 * Kept out of lib/status-notices.ts so zod never reaches the public bundle
 * (the navbar status button and the status page import that module).
 */

import { z } from "zod";
import {
  FIBRE_SERVICE_KEY,
  MAX_NOTICE_AREA,
  MAX_NOTICE_PLACES,
  MAX_NOTICE_TEXT,
  MAX_PLACE_ID,
  WIRELESS_SERVICE_KEY,
  NOTICE_CATEGORIES,
  NOTICE_KINDS,
  checkNoticeServices,
  cleanLine,
  cleanMessage,
  hasService,
  isRecord,
  kindFits,
  scheduleProblem,
  type CreateNoticeInput,
  type NoticePlace,
  type NoticePlaces,
} from "@/lib/status-notices";
import { MAX_MEDIA_PER_ENTRY, MEDIA_TOO_MANY_MESSAGE, isNoticeMediaId } from "@/lib/status-notices-media-model";
import type { CoverageAreaOptions } from "@/lib/coverage-areas";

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

/** Ids picked from the coverage map: at most MAX_NOTICE_PLACES, no repeats. Names are never accepted from the client. */
function placeIdList(tooMany: string) {
  return z
    .array(z.string().min(1, "That place is not recognised.").max(MAX_PLACE_ID, "That place is not recognised."), {
      error: "The chosen places could not be read.",
    })
    .max(MAX_NOTICE_PLACES, tooMany)
    .refine((ids) => new Set(ids).size === ids.length, "A place was chosen twice.")
    .optional();
}

const placeIdFields = z.object(
  {
    fibre: placeIdList(`Choose at most ${MAX_NOTICE_PLACES} fibre areas.`),
    towers: placeIdList(`Choose at most ${MAX_NOTICE_PLACES} towers.`),
  },
  { error: "The chosen places could not be read." },
);

/** Whether a raw request body asks for at least one fibre area or tower (so the coverage map list is needed). */
export function bodyHasPlaceIds(raw: unknown): boolean {
  if (!isRecord(raw) || !isRecord(raw.placeIds)) return false;
  const { fibre, towers } = raw.placeIds;
  return (Array.isArray(fibre) && fibre.length > 0) || (Array.isArray(towers) && towers.length > 0);
}

export type PlacesCheck = { ok: true; places: NoticePlaces } | { ok: false; reason: string };

/**
 * Turn the ids staff picked into {id, name} snapshots from the coverage map.
 *
 * ASSUMPTIONS:
 * 1. `ids` are already shape-checked (strings, at most MAX_NOTICE_PLACES, unique).
 * 2. `options` is the server's own list (lib/coverage-areas.ts), or null when the
 *    coverage map could not be read.
 * 3. `services` are the checked service names of the same notice.
 *
 * FAILURE MODES:
 * - Fibre ids sent without the Fibre service (or tower ids without Wireless) →
 *   dropped silently: the form hides that picker, so they are leftovers, not intent.
 * - An id that is not on the coverage map (deleted, switched off, or made up) →
 *   refused with a plain message; nothing is stored.
 * - The coverage map cannot be read while ids are still wanted → refused, so a
 *   notice is never stored with places that were not checked.
 */
export function resolveNoticePlaces(
  ids: { fibre?: string[]; towers?: string[] } | undefined,
  services: readonly string[],
  options: CoverageAreaOptions | null,
): PlacesCheck {
  const fibreIds = hasService(services, FIBRE_SERVICE_KEY) ? ids?.fibre ?? [] : [];
  const towerIds = hasService(services, WIRELESS_SERVICE_KEY) ? ids?.towers ?? [] : [];
  if (fibreIds.length === 0 && towerIds.length === 0) return { ok: true, places: { fibre: [], towers: [] } };
  if (options === null) {
    return { ok: false, reason: "The coverage map could not be read. Remove the chosen areas and towers, or try again." };
  }
  const pick = (wanted: string[], known: readonly { id: string; name: string }[]): NoticePlace[] | null => {
    const byId = new Map(known.map((item) => [item.id, item.name]));
    const picked: NoticePlace[] = [];
    for (const id of wanted) {
      const name = cleanLine(byId.get(id) ?? "").slice(0, MAX_NOTICE_AREA);
      if (name === "") return null;
      picked.push({ id, name });
    }
    return picked;
  };
  const fibre = pick(fibreIds, options.fibre);
  if (fibre === null) return { ok: false, reason: "One of the fibre areas is no longer on the coverage map. Choose again." };
  const towers = pick(towerIds, options.towers);
  if (towers === null) return { ok: false, reason: "One of the towers is no longer on the coverage map. Choose again." };
  return { ok: true, places: { fibre, towers } };
}

/**
 * Ids of photos uploaded beforehand (POST /api/media/upload/notice): at most
 * MAX_MEDIA_PER_ENTRY, each a server-made UUID, no repeats. Only the shape is
 * checked here; whether each one may be used is decided by the store, under its
 * lock (lib/status-notices-media.ts). Always optional, so a client that knows
 * nothing about photos keeps working.
 */
const mediaIdsField = z
  .array(z.string().refine(isNoticeMediaId, "That photo is not recognised."), { error: "The photos could not be read." })
  .max(MAX_MEDIA_PER_ENTRY, MEDIA_TOO_MANY_MESSAGE)
  .refine((ids) => new Set(ids).size === ids.length, "A photo was added twice.")
  .optional();

/** A new notice as the routes receive it: the notice itself plus the photos for its first message. */
export type CreateNoticeRequest = CreateNoticeInput & { mediaIds?: string[] };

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
  placeIds: placeIdFields.optional(),
  text: messageField("Enter a message."),
  scheduledStart: scheduleField,
  scheduledEnd: scheduleField,
  mediaIds: mediaIdsField,
});


/**
 * Validation for a new notice. `known` = the valid service names (null when they
 * cannot be read; see checkNoticeServices).
 * - The type must match the category (and information has none).
 * - A maintenance window only exists for maintenance: on any other category the
 *   two times are dropped. Planned maintenance needs a start; an end must be
 *   after the start.
 * - `placeIds` are looked up in `areas` (the coverage map list, null when it could
 *   not be read) and stored as snapshots; see resolveNoticePlaces.
 */
export function createNoticeSchema(known: readonly string[] | null, areas: CoverageAreaOptions | null = null) {
  return createNoticeFields.transform((input, ctx): CreateNoticeRequest => {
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
    const places = resolveNoticePlaces(input.placeIds, checked.services, areas);
    if (!places.ok) {
      ctx.addIssue({ code: "custom", path: ["placeIds"], message: places.reason });
      return z.NEVER;
    }
    return {
      category: input.category,
      kind,
      services: checked.services,
      area: input.area ?? "",
      places: places.places,
      text: input.text,
      scheduledStart,
      scheduledEnd,
      // Only present when photos were sent, so a notice without photos is the object it always was.
      ...(input.mediaIds && input.mediaIds.length > 0 ? { mediaIds: input.mediaIds } : {}),
    };
  });
}

export const entryTextSchema = z.object({ text: messageField("Enter a message.") });

/**
 * Body of "add an update" and "correct a message": the text, and optionally the
 * photos. On a correction, leaving `mediaIds` out keeps the photos as they are;
 * sending a list (even an empty one) replaces them.
 */
export const entryWriteSchema = z.object({ text: messageField("Enter a message."), mediaIds: mediaIdsField });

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
