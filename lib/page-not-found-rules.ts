/**
 * Pure rules for deciding, on the server, that a public /{slug} request is a real 404.
 *
 * The client renderer (app/[slug]/PageClient.tsx) shows not-found when the page row is
 * missing or disabled. These rules reproduce only that certain case so the server can
 * send a real HTTP 404 instead of a 200 "soft 404". Anything uncertain is NOT a 404.
 */

/** The slug as routed plus its URL-decoded form (the page API decodes before lookup). */
export function slugLookupCandidates(slug: string): string[] {
  try {
    const decoded = decodeURIComponent(slug);
    return decoded === slug ? [slug] : [slug, decoded];
  } catch {
    return [slug];
  }
}

/**
 * rows = page rows matching the slug candidates, or null when the lookup failed.
 * A failed lookup is never a 404: the caller falls through to the client renderer.
 */
export function isCertainNotFound(rows: ReadonlyArray<{ enabled: boolean }> | null): boolean {
  if (rows === null) return false;
  return !rows.some((row) => row.enabled);
}
