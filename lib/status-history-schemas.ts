/**
 * Status history — the query strings the history routes accept.
 *
 * Every value is optional; a missing one means "first page" or "no filter".
 * A value that is present but wrong is refused (400), never guessed at.
 */

import { z } from "zod";
import { MAX_SERVICE_NAME, NOTICE_CATEGORIES, cleanLine } from "@/lib/status-notices";
import { MAX_HISTORY_PAGE, MONTH_KEY } from "@/lib/status-history";

export const MAX_HISTORY_SEARCH_INPUT = 100;

/** "" and a missing value both mean "not given". */
const blankToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

const page = z.preprocess(
  blankToUndefined,
  z.string().regex(/^[0-9]{1,7}$/, "That page number is not valid.").transform(Number)
    .refine((n) => n >= 1 && n <= MAX_HISTORY_PAGE, "That page number is not valid.")
    .default(1),
);

const service = z.preprocess(
  blankToUndefined,
  z.string().max(MAX_SERVICE_NAME * 2, "That service name is too long.").transform(cleanLine)
    .refine((name) => name !== "" && name.length <= MAX_SERVICE_NAME, "That service name is not valid.")
    .nullable().default(null),
);

/** GET /api/public/network-status/resolved */
export const publicResolvedQuerySchema = z.object({ page, service });

/** GET /api/status-notices/history */
export const adminHistoryQuerySchema = z.object({
  page,
  service,
  month: z.preprocess(blankToUndefined, z.string().regex(MONTH_KEY, "Choose a month.").nullable().default(null)),
  category: z.preprocess(blankToUndefined, z.enum(NOTICE_CATEGORIES, { message: "Choose a category from the list." }).nullable().default(null)),
  q: z.preprocess(
    blankToUndefined,
    z.string().max(MAX_HISTORY_SEARCH_INPUT, `Search for ${MAX_HISTORY_SEARCH_INPUT} characters or fewer.`).transform((text) => cleanLine(text).toLowerCase())
      .nullable().default(null),
  ),
  /** "1" = only notices that have ended (and are not removed). Any other value that is present is refused. */
  ended: z.preprocess(blankToUndefined, z.literal("1", { message: "That filter is not valid." }).transform(() => true).or(z.undefined().transform(() => false))),
});

export type QueryCheck<T> = { ok: true; data: T } | { ok: false; message: string; field?: string };

/** Check a URL's query string against one of the schemas above. Only the first value of a repeated name is read. */
export function readHistoryQuery<S extends z.ZodType>(params: URLSearchParams, schema: S): QueryCheck<z.infer<S>> {
  const raw: Record<string, string> = {};
  for (const [name, value] of params) if (!(name in raw)) raw[name] = value;
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, message: issue?.message ?? "That request is not valid.", field: issue?.path.length ? String(issue.path[0]) : undefined };
}
