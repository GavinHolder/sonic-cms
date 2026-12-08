/**
 * Package.features (Json) — shared parsing/formatting for the admin-managed
 * "badge + value" feature list (see FeatureBadgeType in prisma/schema.prisma).
 *
 * Two live shapes coexist by design and MUST both keep rendering correctly:
 *  - legacy plain string, e.g. "Uncapped data" — every package created before this
 *    feature shipped stores its features this way, and stays that way until an
 *    admin re-saves it. No forced data migration.
 *  - { badge: string | null; value: string } — `badge` is a FeatureBadgeType.name
 *    (matched by name only, no FK — a renamed/deleted badge type just stops
 *    resolving help text, the value still renders) or `null` for a row the admin
 *    deliberately left as free text (no badge assigned).
 *
 * Every render/format site reads through `parsePackageFeatures`, so a legacy
 * package's card looks exactly as it did before this feature existed.
 */

export interface FeatureRow {
  badge: string | null;
  value: string;
  /** Marks this row as the card's one "Special" callout (e.g. "FREE INSTALLATION",
   * "3 MONTHS FREE") — rendered as a full-width banner instead of a normal
   * badge+checkmark row. Optional/falsy for every ordinary row; omitted from
   * saved JSON entirely when false (see sanitizeFeatureRowsForSave) so existing
   * packages' stored shape is untouched until an admin opts a row in. */
  special?: boolean;
}

export type PackageFeatureEntry = string | FeatureRow;

export function isBadgeFeature(e: unknown): e is FeatureRow {
  if (!e || typeof e !== "object") return false;
  const r = e as Record<string, unknown>;
  return typeof r.value === "string" && (r.badge === null || typeof r.badge === "string");
}

function safeJsonArray(s: string): unknown[] {
  try {
    const a = JSON.parse(s);
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

/**
 * Parse a Package.features JSON value (`unknown` at the Prisma/API boundary) into a
 * typed array, filtering out empty/garbage entries. Non-array or unparseable input
 * collapses to `[]` rather than throwing — a malformed row must never break the
 * whole card.
 */
export function parsePackageFeatures(raw: unknown): PackageFeatureEntry[] {
  const arr = Array.isArray(raw) ? raw : typeof raw === "string" ? safeJsonArray(raw) : [];
  const out: PackageFeatureEntry[] = [];
  for (const e of arr) {
    if (typeof e === "string") {
      if (e.trim()) out.push(e);
    } else if (isBadgeFeature(e)) {
      if (e.value.trim()) out.push({ badge: e.badge, value: e.value, ...(e.special ? { special: true } : {}) });
    }
    // Anything else (number, null, malformed object) is silently dropped.
  }
  return out;
}

/**
 * Flatten one entry to a plain display string — used by text-only contexts that
 * can't render a distinct badge label (e.g. the {{pkg.features}} token, a Volt
 * text-slot). A legacy string passes through unchanged; a badge entry becomes
 * "Badge: Value", or just "Value" when the row is free text (`badge === null`).
 */
export function featureEntryText(e: PackageFeatureEntry): string {
  if (typeof e === "string") return e;
  return e.badge ? `${e.badge}: ${e.value}` : e.value;
}

/**
 * Normalize a raw Package.features value into editable rows for the admin form —
 * every row becomes `{badge, value}` regardless of source shape, so the edit form
 * only ever deals with one internal representation. A legacy string becomes
 * `{badge: null, value: theString}` (shown as "— Free text (no badge) —" in the
 * badge <select>), editable and re-savable exactly as before, but now also
 * assignable to a real badge type.
 *
 * Deliberately does NOT go through parsePackageFeatures — that filters out any
 * entry with an empty `.value`, which is correct for display/formatting (nothing
 * to show for a blank feature) but wrong here: "Add feature" appends a row with
 * `value: ""` for the admin to type into, and running it through the same filter
 * discarded that row on the very next render, before an input field ever existed
 * to type into — "Add feature" silently did nothing. Genuinely malformed entries
 * (wrong shape, not just an empty value) are still dropped.
 */
export function toEditableFeatureRows(raw: unknown): FeatureRow[] {
  const arr = Array.isArray(raw) ? raw : typeof raw === "string" ? safeJsonArray(raw) : [];
  const out: FeatureRow[] = [];
  for (const e of arr) {
    if (typeof e === "string") out.push({ badge: null, value: e });
    else if (isBadgeFeature(e)) out.push({ badge: e.badge, value: e.value, special: e.special === true });
  }
  return out;
}

/**
 * Prepare edited rows for save — trims values, drops empty rows, and normalizes
 * `badge` to `null` for anything blank. Saving always writes the `{badge, value}[]`
 * shape going forward (never plain strings), per the FeatureBadgeType design: a
 * "free text" row saves as `{badge: null, value: "..."}`, not a bare string, so the
 * two live formats don't keep multiplying past the save boundary.
 */
export function sanitizeFeatureRowsForSave(rows: FeatureRow[]): FeatureRow[] {
  return rows
    .map((r) => ({
      badge: r.badge && r.badge.trim() ? r.badge.trim() : null,
      value: r.value.trim(),
      ...(r.special ? { special: true as const } : {}),
    }))
    .filter((r) => r.value !== "");
}

/**
 * Feature limit — the pricing cards have room for MAX_NORMAL_FEATURES ordinary
 * rows plus MAX_SPECIAL_FEATURES "Special" banner. These constants, and the two
 * functions below, are the single source of truth: the admin editor and every
 * API route that writes Package.features call them, nothing else repeats the
 * numbers.
 */
export const MAX_NORMAL_FEATURES = 3;
export const MAX_SPECIAL_FEATURES = 1;

export const FEATURE_LIMIT_HELP = `Cards show up to ${MAX_NORMAL_FEATURES} features, plus one Special.`;

export interface FeatureLimitState {
  normalCount: number;
  specialCount: number;
  /** Another ordinary row may be added. */
  canAddNormal: boolean;
  /** A row may be switched to Special. */
  canAddSpecial: boolean;
  /** Plain-language description of what exceeds the limit, or null when within it. */
  overLimitMessage: string | null;
}

/**
 * Count rows exactly as given (blank rows included — the editor counts what the
 * admin sees). A row is Special when `special === true`; a legacy plain string is
 * always an ordinary row.
 */
export function featureLimitState(rows: readonly PackageFeatureEntry[]): FeatureLimitState {
  let normalCount = 0;
  let specialCount = 0;
  for (const r of rows) {
    if (typeof r !== "string" && r.special === true) specialCount++;
    else normalCount++;
  }
  const problems: string[] = [];
  if (normalCount > MAX_NORMAL_FEATURES) {
    problems.push(`it has ${normalCount} features, and only the first ${MAX_NORMAL_FEATURES} are shown on the cards (remove ${normalCount - MAX_NORMAL_FEATURES})`);
  }
  if (specialCount > MAX_SPECIAL_FEATURES) {
    problems.push(`it has ${specialCount} Special rows, and only ${MAX_SPECIAL_FEATURES} is allowed (remove or untick ${specialCount - MAX_SPECIAL_FEATURES})`);
  }
  return {
    normalCount,
    specialCount,
    canAddNormal: normalCount < MAX_NORMAL_FEATURES,
    canAddSpecial: specialCount < MAX_SPECIAL_FEATURES,
    overLimitMessage: problems.length
      ? `This package is over the limit: ${problems.join("; ")}.`
      : null,
  };
}

/**
 * Why a row's Special switch must not be flipped, or null when it may be.
 * Ticking needs a free Special slot; unticking turns the row into an ordinary
 * one, so it needs a free ordinary slot.
 */
export function specialToggleBlockReason(state: FeatureLimitState, rowIsSpecial: boolean): string | null {
  if (rowIsSpecial) {
    return state.canAddNormal
      ? null
      : `Remove a feature first: unticking Special would make more than ${MAX_NORMAL_FEATURES} features.`;
  }
  return state.canAddSpecial ? null : "Another row is already the Special. Untick that one first.";
}

/**
 * Validate a raw Package.features value at the API boundary. Returns a plain
 * error message, or null when it is within the limit. Checks the list as it
 * would be read back (parsePackageFeatures: blank rows dropped, legacy strings
 * kept as ordinary rows); non-array input is stored as an empty list, so it passes.
 */
export function validateFeatureRows(raw: unknown): string | null {
  const state = featureLimitState(parsePackageFeatures(raw));
  if (!state.overLimitMessage) return null;
  return `A package can have at most ${MAX_NORMAL_FEATURES} features plus ${MAX_SPECIAL_FEATURES} Special. ${state.overLimitMessage}`;
}
