import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { fetchSeoConfig, buildMetadata } from "@/lib/metadata-generator";
import { fetchPageSeo, isPublicSlugNotFound } from "@/lib/public-page-lookup";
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
  return <PageClient params={params} />;
}
