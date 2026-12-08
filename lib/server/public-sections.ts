/**
 * Shared readers for "what a page's sections / page data look like to the public".
 *
 * ONE implementation, called by BOTH the API routes (GET /api/sections,
 * GET /api/pages/[slug]) and the server pages (app/page.tsx, app/[slug]/page.tsx),
 * so the HTML the server sends can never drift from what the browser fetches.
 *
 * INVARIANTS:
 * 1. The API routes' JSON is unchanged by this extraction: same query, same
 *    ordering, same field shape (pinned in __tests__/unit/lib/public-sections.test.ts).
 * 2. Server props never carry more than the API already exposes, and never carry
 *    draft-only content (contentDraft) or disabled sections.
 * 3. These readers never write. The landing-page auto-create stays in the API
 *    route and is passed in as `ensurePage`; a server render never creates rows.
 */

import prisma from "@/lib/prisma";
import { PageType } from "@prisma/client";
import type { Page } from "@prisma/client";

export const PRISMA_TO_CLIENT: Partial<Record<PageType, string>> = {
  [PageType.FORM]: "form",
  [PageType.PDF]: "pdf",
  [PageType.DESIGNER]: "designer",
  [PageType.FULL_PAGE]: "full",
  [PageType.LANDING]: "landing",
  [PageType.TAB_PAGE]: "tab",
  [PageType.STANDALONE]: "standalone",
};

/** The page type name the public API and the client use ("FULL_PAGE" → "full"). */
function toClientPageType(type: PageType): string {
  return PRISMA_TO_CLIENT[type] ?? type.toLowerCase();
}

/**
 * All section rows of the page with this slug, in display order, or null when
 * there is no such page. `ensurePage` lets the API route keep its "auto-create the
 * landing page" behaviour without this reader ever writing on its own.
 */
export async function readSectionsForPage(
  pageSlug: string,
  ensurePage?: (slug: string) => Promise<Page | null>,
) {
  let page = await prisma.page.findUnique({
    where: { slug: pageSlug },
  });

  if (!page && ensurePage) {
    page = await ensurePage(pageSlug);
  }

  if (!page) return null;

  return prisma.section.findMany({
    where: { pageId: page.id },
    orderBy: { order: "asc" },
  });
}

/**
 * The `page` object GET /api/pages/[slug] returns, or null when the slug has no row.
 *
 * ASSUMPTIONS:
 * 1. `slug` is already URL-decoded by the caller (the route decodes it).
 * 2. Every page row has a createdByUser (required relation in the schema).
 *
 * FAILURE MODES:
 * - Database error → throws; the API route maps it to its error response, the
 *   server page catches it and falls back to the client-side fetch.
 * - Field added to the response here → it becomes public on the API; the shape
 *   test must be updated deliberately.
 */
export async function readPageWithSections(slug: string) {
  const page = await prisma.page.findUnique({
    where: { slug },
    include: {
      createdByUser: { select: { username: true, firstName: true, lastName: true } },
      sections: {
        include: {
          createdByUser: { select: { username: true } },
          elements: { orderBy: { order: "asc" } },
        },
        orderBy: { order: "asc" },
      },
    },
  });

  if (!page) return null;

  return {
    id: page.id,
    slug: page.slug,
    title: page.title,
    type: toClientPageType(page.type as PageType),
    enabled: page.enabled,
    status: page.status,
    formConfig: page.formConfig ?? null,
    customHtml: page.customHtml ?? null,
    customCss: page.customCss ?? null,
    customCssUrls: page.customCssUrls ?? null,
    mediaSlots: page.mediaSlots ?? null,
    metaDescription: page.metaDescription,
    metaTitle: page.metaTitle,
    metaKeywords: page.metaKeywords,
    ogImage: page.ogImage,
    ogTitle: page.ogTitle,
    ogDescription: page.ogDescription,
    canonicalUrl: page.canonicalUrl,
    noindex: page.noindex,
    nofollow: page.nofollow,
    publishedAt: page.publishedAt,
    createdBy: page.createdByUser.username,
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
    sections: page.sections.map((section) => ({
      id: section.id,
      type: section.type,
      enabled: section.enabled,
      order: section.order,
      config: (section as any).config,
      configDraft: (section as any).configDraft,
      isCustom: (section as any).isCustom,
      spacing: (section as any).spacing,
      background: section.background,
      elements: section.elements,
      createdBy: section.createdByUser.username,
      createdAt: section.createdAt,
      updatedAt: section.updatedAt,
    })),
  };
}

/**
 * ONE read for a server-rendered page: the fields the client page config is built
 * from, plus the page's raw section rows in display order (the same rows
 * readSectionsForPage returns), or null when the slug has no row.
 *
 * For the server pages only; the API routes keep their own readers above, so their
 * JSON is untouched. Loads no draft-only relations, authors or elements.
 */
export async function readPageWithSectionRows(slug: string) {
  const page = await prisma.page.findUnique({
    where: { slug },
    include: { sections: { orderBy: { order: "asc" } } },
  });

  if (!page) return null;

  return {
    page: {
      id: page.id,
      slug: page.slug,
      title: page.title,
      type: toClientPageType(page.type as PageType),
      enabled: page.enabled,
      createdAt: page.createdAt,
      updatedAt: page.updatedAt,
    },
    sectionRows: page.sections,
  };
}
