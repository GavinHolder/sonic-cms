import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { fetchSeoConfig, buildMetadata } from "@/lib/metadata-generator";
import { fetchPageSeo, isPublicSlugNotFound } from "@/lib/public-page-lookup";
import { loadInitialFullPage } from "@/lib/server/ssr-page-data";
import PageClient from "./PageClient";

interface Props {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const [seoConfig, page, isNotFound] = await Promise.all([
    fetchSeoConfig(),
    fetchPageSeo(slug),
    isPublicSlugNotFound(slug),
  ]);

  // A slug that renders the 404 page (same rule as the page below) must not also
  // say "index": Next adds its own noindex, and the two would contradict.
  if (isNotFound) return buildMetadata({ noindex: true }, seoConfig);
  if (!page) return buildMetadata(null, seoConfig);
  return buildMetadata({ ...page, slug }, seoConfig);
}

export default async function DynamicPage({ params }: Props) {
  // Real HTTP 404 only when the slug certainly has no enabled page row, which is the
  // case PageClient already renders as not-found. A lookup error falls through.
  const { slug } = await params;
  if (await isPublicSlugNotFound(slug)) notFound();
  // With SSR_SECTIONS on, an enabled "full" page's sections are loaded here so their
  // content is in the HTML the server sends. null (flag off, other page type, failed
  // read) passes no prop and renders exactly what this page rendered before.
  const initialData = await loadInitialFullPage(slug, (await headers()).get("host"));
  return initialData ? <PageClient params={params} initialData={initialData} /> : <PageClient params={params} />;
}
