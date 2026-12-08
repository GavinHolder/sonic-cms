import type { Metadata } from "next";
import { fetchSeoConfig, buildMetadata } from "@/lib/metadata-generator";
import { fetchPageSeo } from "@/lib/public-page-lookup";
import { guardHomepageSeo } from "@/lib/homepage-seo-rules";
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
export default function Home() {
  return <HomepageClient />;
}
