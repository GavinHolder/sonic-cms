import { readNavbarConfig } from "@/lib/navbar-config-server";
import { readSiteNoticeSettings } from "@/lib/site-notices";
import SiteNoticeBanner from "./SiteNoticeBanner";

/**
 * Site-wide website notice for public pages (server part).
 * Reads the switches from the saved navbar settings. With the feature off (the
 * default) it renders nothing at all: no client component, no request, no CSS variable.
 */
export default async function SiteNotice() {
  const settings = readSiteNoticeSettings(await readNavbarConfig().catch(() => null));
  if (!settings.active) return null;
  return <SiteNoticeBanner style={settings.style} />;
}
