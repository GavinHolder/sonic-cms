export const dynamic = "force-dynamic";

import type { MetadataRoute } from "next";
import prisma from "@/lib/prisma";
import { fetchSeoConfig } from "@/lib/metadata-generator";
import { builtInSitemapPaths } from "@/lib/sitemap-routes";
import { listCoverageAreaOptions } from "@/lib/coverage-areas";
import { readNavbarConfig } from "@/lib/navbar-config-server";
import { getPlugin } from "@/lib/plugins/registry";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const seoConfig = await fetchSeoConfig();

  // Sitemaps require absolute URLs — prefer canonical base, fall back to env
  const base = (
    seoConfig.canonicalBase ||
    process.env.NEXT_PUBLIC_API_URL ||
    ""
  ).replace(/\/$/, "");

  // Without an absolute base we can't produce a valid sitemap
  if (!base) return [];

  // All published, indexable pages — including homepage slug "/"
  // Each built-in route is asked with the same check the route itself uses to
  // decide between rendering and 404. A failed feature check only leaves that
  // route out; a failed pages query fails the sitemap rather than emptying it.
  const [pages, siteConfig, coverage, networkStatus, policies] = await Promise.all([
    prisma.page.findMany({
      where: { status: "PUBLISHED", noindex: false },
      select: { slug: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.siteConfig.findUnique({
      where: { id: "singleton" },
      select: { homePage: true },
    }).catch(() => null),
    listCoverageAreaOptions().then((o) => o.coverageEnabled).catch(() => false),
    // The setting getNetworkStatus() gates on, read directly: no feed fetch, no writes.
    readNavbarConfig().then((c) => c.statusEnabled === true).catch(() => false),
    getPlugin("policies").then((p) => p?.enabled === true).catch(() => false),
  ]);

  // The page configured as homepage is served at "/" (middleware rewrite).
  // Emit it as the base URL only — listing both "/" and "/{slug}" would give
  // Google two URLs with identical content and no canonical hint.
  const homeSlug = siteConfig?.homePage?.trim() || "";

  const dbEntries: MetadataRoute.Sitemap = pages.map((p) => {
    const isHome = p.slug === "/" || p.slug === "" || (homeSlug !== "" && p.slug === homeSlug);
    return {
      url: isHome ? base : `${base}/${p.slug.replace(/^\//, "")}`,
      lastModified: p.updatedAt,
      changeFrequency: (isHome ? "weekly" : "monthly") as MetadataRoute.Sitemap[0]["changeFrequency"],
      priority: isHome ? 1.0 : 0.7,
    };
  });

  const builtInEntries: MetadataRoute.Sitemap = builtInSitemapPaths({ coverage, networkStatus, policies }).map((p) => ({
    url: `${base}/${p}`,
    changeFrequency: "monthly",
    priority: 0.6,
  }));

  // Defensive dedupe — keeps the first (highest-priority) entry per URL
  const seen = new Set<string>();
  return [...dbEntries, ...builtInEntries].filter((e) => {
    if (seen.has(e.url)) return false;
    seen.add(e.url);
    return true;
  });
}
