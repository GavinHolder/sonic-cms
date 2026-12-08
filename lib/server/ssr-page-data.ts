/**
 * Initial data the server pages hand to their client page components when
 * SSR_SECTIONS is on (see lib/ssr-sections.ts for the on/off rule).
 *
 * Both loaders return null for "do what the page did before": flag off, host not
 * listed, page missing, a page type that is not server-rendered, or ANY error.
 * null means the client component gets no initial data and fetches for itself,
 * so a database failure here can never become an error page.
 */

import type { SectionConfig } from "@/types/section";
import type { PageConfig } from "@/types/page";
import { mapApiPage } from "@/lib/page-manager";
import { ssrSectionsEnabled, toServerSectionProps } from "@/lib/ssr-sections";
import { readPageWithSections, readSectionsForPage } from "@/lib/server/public-sections";

export interface InitialFullPage {
  page: PageConfig;
  sections: SectionConfig[];
}

/** The two env values the on/off rule reads (read per call, never cached). */
function ssrEnv() {
  return {
    SSR_SECTIONS: process.env.SSR_SECTIONS,
    SSR_SECTIONS_HOSTS: process.env.SSR_SECTIONS_HOSTS,
  };
}

/** Enabled sections of the page with this slug, shaped like the /api/sections data. */
export async function loadInitialSections(
  pageSlug: string,
  host: string | null,
): Promise<SectionConfig[] | null> {
  if (!ssrSectionsEnabled(ssrEnv(), host)) return null;
  try {
    // No ensurePage: a server render never creates the landing page row.
    const rows = await readSectionsForPage(pageSlug);
    if (!rows) return null;
    return toServerSectionProps(rows) as unknown as SectionConfig[];
  } catch {
    return null;
  }
}

/**
 * Page + sections for an enabled "full" page, mirroring what PageClient loads
 * through getPage() and getSections().
 *
 * ASSUMPTIONS:
 * 1. `slug` is the route param exactly as PageClient receives it (the client
 *    encodes it and the API decodes it back to this same string).
 * 2. Only "full" pages are server-rendered. Form, PDF, designer and standalone
 *    pages keep the client path (designer data lives in the browser; PDF/form
 *    pages are left exactly as they are).
 *
 * FAILURE MODES:
 * - Database error or unexpected row shape → null → client fetch, as before.
 * - Page disabled or missing → null → client path renders its own not-found.
 * - Sections lookup finds no page → empty list, the same result getSections()
 *   gives the client for a 404.
 */
export async function loadInitialFullPage(
  slug: string,
  host: string | null,
): Promise<InitialFullPage | null> {
  if (!ssrSectionsEnabled(ssrEnv(), host)) return null;
  try {
    const apiPage = await readPageWithSections(slug);
    if (!apiPage) return null;
    // Same mapping the client applies to the API response; JSON round-trip first so
    // Dates are strings, as they are after a fetch. mapApiPage keeps only the public
    // page config (no section drafts, no SEO/admin fields).
    const page = mapApiPage(JSON.parse(JSON.stringify(apiPage)));
    if (!page.enabled || page.type !== "full") return null;

    const rows = await readSectionsForPage(slug);
    const sections = rows ? (toServerSectionProps(rows) as unknown as SectionConfig[]) : [];
    return { page, sections };
  } catch {
    return null;
  }
}
