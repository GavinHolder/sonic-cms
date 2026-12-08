/**
 * Canonical URL of a page from the site's canonical base and the page's slug.
 * Pure. The homepage (slug "/" or "") is the bare base, never "base//".
 */
export function pageCanonicalUrl(canonicalBase: string, slug: string): string {
  const base = canonicalBase.replace(/\/+$/, "");
  const path = slug.replace(/^\/+/, "");
  return path ? `${base}/${path}` : base;
}
