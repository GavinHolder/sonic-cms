/**
 * Network status — server-side feed reader.
 *
 * Server only. Reads the feed address from the saved navbar config (never from
 * a request), fetches it with SSRF hardening, and returns the sanitised shape
 * from lib/network-status.ts. Shared by the public proxy route and the status
 * page so both show the same answer from the same short cache.
 */

import { lookup } from "dns/promises";
import { readCappedText } from "@/lib/capped-body";
import { isBlockedIp } from "@/lib/safe-webhook";
import { readNavbarConfig } from "@/lib/navbar-config-server";
import { readStatusNotices } from "@/lib/status-notices-server";
import { persistFeedIncidents, publicFeedIncidents } from "@/lib/status-feed-incidents";
import { publicHistoryWindow, publicNoticesWithin } from "@/lib/status-notices";
import { buildBanner, readSiteNoticeSettings } from "@/lib/site-notices";
import {
  isPrivateAddress,
  knownServiceNames,
  mergeNoticesIntoStatus,
  sanitiseStatusFeed,
  unknownStatus,
  validateStatusFeedUrl,
  type NetworkStatus,
} from "@/lib/network-status";

export const STATUS_CACHE_SECONDS = 30;
const FETCH_TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 64 * 1024;

interface CacheEntry { feedUrl: string; at: number; status: NetworkStatus }

let cache: CacheEntry | null = null;
let inFlight: { feedUrl: string; promise: Promise<NetworkStatus> } | null = null;

/**
 * Fetch and sanitise the upstream feed.
 *
 * ASSUMPTIONS:
 * 1. `feedUrl` came from the saved navbar config, which only a Super Admin can
 *    change; it is still re-validated here because the file could be edited by hand.
 * 2. Upstream answers with a small JSON document within 5 seconds.
 * 3. The server's DNS resolver is trusted to the extent described below.
 *
 * FAILURE MODES (every one returns state "unknown", never a false green):
 * - Address fails validation (not https, private/loopback/link-local IP, localhost).
 * - Host name resolves to a private address (checked before the request, with both
 *   this feature's own check and the webhook guard's; either one blocks).
 *   Known gap: the request resolves the name again, so a hostile DNS server that
 *   changes its answer between the check and the request is not fully prevented.
 *   Mitigated by: Super Admin only setting, https only (the certificate must match
 *   the name), no redirects, and only an allow-listed shape is ever returned.
 * - Upstream redirects (`redirect: "error"`), times out (5s abort covering the name
 *   lookup and the request), answers non-2xx,
 *   sends more than 64KB, or sends something that is not JSON.
 * - Upstream is slow for everyone: at most one request is in flight at a time and
 *   the result (including "unknown") is cached for 30 seconds.
 */
async function fetchUpstreamStatus(feedUrl: string): Promise<NetworkStatus> {
  const checkedAt = new Date().toISOString();
  const checked = validateStatusFeedUrl(feedUrl);
  if (!checked.ok) return unknownStatus(checkedAt);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const host = new URL(checked.url).hostname;
    if (!host.startsWith("[") && !/^[\d.]+$/.test(host)) {
      // The 5s limit covers the name lookup too: whichever settles first wins.
      const timedOut = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("Status feed lookup timed out")), { once: true });
      });
      const addresses = await Promise.race([lookup(host, { all: true }), timedOut]);
      if (addresses.length === 0 || addresses.some((a) => isBlockedIp(a.address) || isPrivateAddress(a.address))) {
        return unknownStatus(checkedAt);
      }
    }

    const response = await fetch(checked.url, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return unknownStatus(checkedAt);

    const text = await readCappedText(response, MAX_BODY_BYTES);
    if (text === null) return unknownStatus(checkedAt);
    return sanitiseStatusFeed(JSON.parse(text), checkedAt);
  } catch {
    // Timeout, DNS failure, TLS failure, redirect, or invalid JSON.
    return unknownStatus(checkedAt);
  } finally {
    clearTimeout(timer);
  }
}

export interface NetworkStatusResult {
  /** False when the feature is switched off in the navbar settings. */
  enabled: boolean;
  status: NetworkStatus;
}

/** The live feed part only (30s cache). Staff notices are added fresh on every call. */
async function getFeedStatus(feedUrlSetting: unknown): Promise<NetworkStatus> {
  const feedUrl = typeof feedUrlSetting === "string" ? feedUrlSetting.trim() : "";
  if (feedUrl === "") return unknownStatus(new Date().toISOString());

  if (cache && cache.feedUrl === feedUrl && Date.now() - cache.at < STATUS_CACHE_SECONDS * 1000) {
    return cache.status;
  }

  if (!inFlight || inFlight.feedUrl !== feedUrl) {
    const promise = fetchUpstreamStatus(feedUrl)
      .then((status) => {
        cache = { feedUrl, at: Date.now(), status };
        // Kept for a later history view. Not awaited; it can never change or fail this answer.
        persistFeedIncidents(status);
        return status;
      })
      .finally(() => {
        if (inFlight?.promise === promise) inFlight = null;
      });
    inFlight = { feedUrl, promise };
  }
  return inFlight.promise;
}

/**
 * Current status for visitors: the cached feed combined with staff-written
 * notices and the admin-defined extra services (rules in lib/network-status.ts).
 * Never throws. Pass `detail: true` for the status page; the default is the
 * slim answer for the navbar button (state and services only).
 *
 * Only the feed is cached here. Notices come from their own store on every call
 * (lib/status-notices-server.ts: a short in-memory cache that every write updates
 * at once), so a notice that was just posted is never hidden by this cache;
 * visitors see it once the 30s HTTP cache of the proxy response has passed.
 */
export async function getNetworkStatus(options: { detail?: boolean } = {}): Promise<NetworkStatusResult> {
  const config = await readNavbarConfig();
  if (config.statusEnabled !== true) {
    return { enabled: false, status: unknownStatus(new Date().toISOString()) };
  }
  const [feed, notices] = await Promise.all([getFeedStatus(config.statusFeedUrl), readStatusNotices()]);
  rememberFeedNames(config.statusFeedUrl, feed);
  const now = new Date().toISOString();
  const noticeSettings = readSiteNoticeSettings(config);
  // Past incidents: off (nothing that has ended is sent) or the last N days. The one decision.
  const history = publicHistoryWindow(config);
  const full: NetworkStatus = {
    ...mergeNoticesIntoStatus(feed, publicNoticesWithin(notices, now, history), now, config.statusExtraServices ?? []),
    historyEnabled: history.enabled,
    // Site-wide website notices: filtered here by the admin's switches, so a kind
    // that is switched off is never sent. Part of the slim answer too, so the
    // notice shares the navbar button's poll.
    banner: buildBanner(notices, noticeSettings, now),
    bannerStyle: noticeSettings.style,
  };
  // Without `detail` (the navbar button's poll) only the states travel: they are
  // already combined with the notices, so the lists themselves are left out.
  if (!options.detail) {
    return { enabled: true, status: { ...full, notices: [], activeIncidents: [], recentIncidents: [] } };
  }
  // The feed's ended incidents follow the same history setting as the notices (none while it is off).
  return { enabled: true, status: { ...full, recentIncidents: publicFeedIncidents(full.recentIncidents, now, history) } };
}

// The feed's service names from the last time it could be read, kept so staff can
// still pick the right services while the monitoring feed itself is unreachable.
let lastFeedNames: { feedUrl: string; names: string[] } | null = null;

function rememberFeedNames(feedUrlSetting: unknown, feed: NetworkStatus): void {
  if (feed.groups.length === 0 || typeof feedUrlSetting !== "string") return;
  lastFeedNames = { feedUrl: feedUrlSetting.trim(), names: feed.groups.map((g) => g.name) };
}

export interface KnownStatusServices {
  /** Feed services (current, or last known) followed by the admin-defined extras. */
  names: string[];
  /**
   * True when the feed's names are known, so a notice's services must be in `names`.
   * False when they cannot be read at all (feed unreachable since the server started,
   * or no feed address): any well-formed service name is then accepted.
   */
  complete: boolean;
}

/** The service names staff may post about. Never throws. */
export async function getKnownStatusServices(): Promise<KnownStatusServices> {
  const config = await readNavbarConfig();
  const extras = config.statusExtraServices ?? [];
  const feedUrl = typeof config.statusFeedUrl === "string" ? config.statusFeedUrl.trim() : "";
  if (feedUrl === "") return { names: knownServiceNames([], extras), complete: false };

  const feed = await getFeedStatus(feedUrl);
  rememberFeedNames(feedUrl, feed);
  const feedNames = feed.groups.length > 0
    ? feed.groups.map((g) => g.name)
    : lastFeedNames?.feedUrl === feedUrl ? lastFeedNames.names : [];
  return { names: knownServiceNames(feedNames, extras), complete: feedNames.length > 0 };
}
