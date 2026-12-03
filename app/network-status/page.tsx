import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { fetchSeoConfig, buildMetadata } from "@/lib/metadata-generator";
import { getNetworkStatus } from "@/lib/network-status-fetch";
import NetworkStatusPageClient from "./NetworkStatusPageClient";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const seoConfig = await fetchSeoConfig();
  return buildMetadata(
    { title: "Network status", metaDescription: "Live status of our services.", slug: "network-status" },
    seoConfig,
  );
}

/**
 * Public status page. Exists only while the network status button is switched
 * on in the navbar settings; otherwise it is a normal 404.
 */
export default async function NetworkStatusPage() {
  const { enabled, status } = await getNetworkStatus({ detail: true });
  if (!enabled) notFound();
  return <NetworkStatusPageClient initialStatus={status} />;
}
