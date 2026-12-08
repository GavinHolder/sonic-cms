import type { Metadata } from "next";
import { headers } from "next/headers";
import { fetchSeoConfig, buildMetadata } from "@/lib/metadata-generator";
import { fetchPageSeo } from "@/lib/public-page-lookup";
import { guardHomepageSeo } from "@/lib/homepage-seo-rules";
import { loadInitialSections } from "@/lib/server/ssr-page-data";
import HomepageClient from "@/app/HomepageClient";

export async function generateMetadata(): Promise<Metadata> {
  // SEO fields come from the landing page row (slug "/"), read the same way as
  // app/[slug]/page.tsx. No row or a failed lookup keeps the previous output.
  const [seoConfig, page] = await Promise.all([
    fetchSeoConfig(),
    fetchPageSeo("/").catch(() => null),
  ]);
  // Homepage-only: drop an auto-filled non-root canonical and a doubled site-name suffix.
  const guarded = guardHomepageSeo(
    page,
    seoConfig.siteName || "Your Company",
    seoConfig.titleSeparator || "|",
  );
  return buildMetadata({ ...guarded, title: "Home", slug: "" }, seoConfig);
}

// The homepage renders the CMS section system (sections authored on slug "/"
// in the admin "Landing Page"). The WISP look is authored as those sections —
// not the old hardcoded components/landing/WispLandingPage.
//
// With SSR_SECTIONS on (optionally only for the hosts in SSR_SECTIONS_HOSTS) the
// sections are loaded here so their content is in the HTML the server sends.
// loadInitialSections returns null when the flag is off or the read fails, and
// null renders exactly what this page rendered before: the client-side fetch.
export default async function Home() {
  const host = (await headers()).get("host");
  const initialSections = await loadInitialSections("/", host);
  // No prop at all when there is no server data, so the output is the same as before.
  return initialSections ? <HomepageClient initialSections={initialSections} /> : <HomepageClient />;
}
