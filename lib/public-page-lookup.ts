/**
 * Server-side page lookups shared by the public page routes (app/page.tsx and
 * app/[slug]/page.tsx), so both read a page's SEO fields through one query shape.
 */

import { cache } from "react";
import prisma from "@/lib/prisma";
import { isCertainNotFound, slugLookupCandidates } from "@/lib/page-not-found-rules";

const PAGE_SEO_SELECT = {
  title: true,
  metaTitle: true,
  metaDescription: true,
  metaKeywords: true,
  ogTitle: true,
  ogDescription: true,
  ogImage: true,
  canonicalUrl: true,
  noindex: true,
  nofollow: true,
} as const;

/** SEO fields of the page row with this slug, or null when there is no such row. */
export function fetchPageSeo(slug: string) {
  return prisma.page.findUnique({ where: { slug }, select: PAGE_SEO_SELECT });
}

/**
 * True only when the slug certainly has no enabled page row (the case the client
 * renderer already shows as not-found). A database error returns false so a real
 * page is never turned into a 404.
 *
 * Wrapped in React cache(): generateMetadata and the page share one query per
 * request. Outside a request scope it simply calls through.
 */
export const isPublicSlugNotFound = cache(async (slug: string): Promise<boolean> => {
  try {
    const rows = await prisma.page.findMany({
      where: { slug: { in: slugLookupCandidates(slug) } },
      select: { enabled: true },
    });
    return isCertainNotFound(rows);
  } catch {
    return isCertainNotFound(null);
  }
});
