/**
 * Homepage-only guards for SEO fields read from the landing page row (slug "/").
 * Pure functions, used by app/page.tsx only — no other page goes through these.
 *
 * Why: the row may hold values auto-filled by lib/seo-engine.ts, which for slug
 * "/" writes a canonical of `${canonicalBase}//` (or a redirect target) and a
 * metaTitle of "<row title> | <site name>". buildMetadata appends the site name
 * again, so both would make the homepage worse than having no row at all.
 *
 * ASSUMPTIONS:
 * 1. buildMetadata treats a null/empty canonicalUrl or metaTitle as "not set"
 *    and falls back to its own defaults (canonical base, page title).
 * 2. The homepage's only valid canonical is a site root: pathname exactly "/".
 */

/** The canonical if it is an absolute URL to a site root (no query, no hash), else null. */
export function homepageCanonicalOrNull(canonicalUrl: string | null | undefined): string | null {
  if (!canonicalUrl) return null;
  const raw = canonicalUrl.trim();
  if (!raw || raw.includes("?") || raw.includes("#")) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.pathname === "/" ? raw : null;
  } catch {
    return null;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Removes ONE trailing "<separator> <siteName>" from a meta title (site name
 * matched case-insensitively; "|" always counts as a separator because the SEO
 * engine hardcodes it). Returns the title unchanged when the suffix is absent,
 * and null when nothing is left.
 */
export function stripSiteNameSuffix(
  metaTitle: string | null | undefined,
  siteName: string,
  separator = "|",
): string | null {
  if (!metaTitle) return null;
  const name = siteName.trim();
  if (!name) return metaTitle;
  const seps = Array.from(new Set(["|", separator.trim()].filter(Boolean))).map(escapeRegExp);
  const suffix = new RegExp(`\\s*(?:${seps.join("|")})\\s*${escapeRegExp(name)}\\s*$`, "i");
  if (!suffix.test(metaTitle)) return metaTitle;
  const stripped = metaTitle.replace(suffix, "").trim();
  return stripped || null;
}

/** Applies both homepage guards to the landing page row's SEO fields. */
export function guardHomepageSeo<T extends { canonicalUrl?: string | null; metaTitle?: string | null }>(
  page: T | null | undefined,
  siteName: string,
  separator = "|",
): T | null {
  if (!page) return null;
  return {
    ...page,
    canonicalUrl: homepageCanonicalOrNull(page.canonicalUrl),
    metaTitle: stripSiteNameSuffix(page.metaTitle, siteName, separator),
  };
}
