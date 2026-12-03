"use client";

import { useEffect, useState } from "react";
import { NETWORK_STATUS_API_PATH, parseNetworkStatus, type NetworkStatus } from "@/lib/network-status";

export interface NetworkStatusQuery {
  /** Last good answer from our own proxy; null until one arrives. */
  status: NetworkStatus | null;
  isLoading: boolean;
  isError: boolean;
}

/**
 * Poll our own proxy for the sanitised network status.
 * Does nothing at all (no request, no timers, no listeners) while `enabled` is false.
 * Refreshes every `intervalSeconds` while the tab is visible, and when the tab regains focus.
 */
export function useNetworkStatus(
  enabled: boolean,
  intervalSeconds: number,
  initial: NetworkStatus | null = null,
  /** True for the status page: also fetch notices and incidents. The navbar button leaves it off. */
  detail = false,
): NetworkStatusQuery {
  const [query, setQuery] = useState<NetworkStatusQuery>({ status: initial, isLoading: initial === null, isError: false });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let lastLoadAt = 0;

    const load = async () => {
      lastLoadAt = Date.now();
      try {
        const res = await fetch(detail ? `${NETWORK_STATUS_API_PATH}?detail=1` : NETWORK_STATUS_API_PATH, { headers: { Accept: "application/json" } });
        if (!res.ok) throw new Error(`Status request failed: ${res.status}`);
        const status = parseNetworkStatus(await res.json());
        if (!cancelled) setQuery({ status, isLoading: false, isError: false });
      } catch {
        // Keep nothing stale on screen: a failed check must not keep showing an old green.
        if (!cancelled) setQuery({ status: null, isLoading: false, isError: true });
      }
    };

    const onVisible = () => {
      // Throttle so focus + visibilitychange firing together make one request.
      if (!document.hidden && Date.now() - lastLoadAt > 5000) void load();
    };

    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, intervalSeconds * 1000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [enabled, intervalSeconds, detail]);

  return query;
}
