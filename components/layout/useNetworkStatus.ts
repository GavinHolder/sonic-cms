"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { NETWORK_STATUS_API_PATH, parseNetworkStatus, type NetworkStatus } from "@/lib/network-status";

export interface NetworkStatusQuery {
  /** Last good answer from our own proxy; null until one arrives. */
  status: NetworkStatus | null;
  isLoading: boolean;
  isError: boolean;
}

/**
 * One poller per kind of answer ("slim" for the navbar button and the website
 * notice, "detail" for the status page), shared by every component that asks for
 * it: two components on one page make ONE request every interval, not two.
 * It runs only while at least one component is subscribed, always at the same
 * fixed interval, whichever component subscribed first.
 */
interface Poller {
  url: string;
  query: NetworkStatusQuery | null;
  listeners: Set<() => void>;
  lastLoadAt: number;
  stop: (() => void) | null;
  /** Goes up every time the poller stops, so a request still in flight then is ignored when it lands. */
  generation: number;
}

const pollers: Record<"slim" | "detail", Poller> = {
  slim: { url: NETWORK_STATUS_API_PATH, query: null, listeners: new Set(), lastLoadAt: 0, stop: null, generation: 0 },
  detail: { url: `${NETWORK_STATUS_API_PATH}?detail=1`, query: null, listeners: new Set(), lastLoadAt: 0, stop: null, generation: 0 },
};

/** How often each poller asks, in seconds. One value for every subscriber. */
export const NETWORK_STATUS_POLL_SECONDS = 30;
const FOCUS_THROTTLE_MS = 5000;

function publish(poller: Poller, query: NetworkStatusQuery): void {
  poller.query = query;
  poller.listeners.forEach((listener) => listener());
}

async function load(poller: Poller): Promise<void> {
  poller.lastLoadAt = Date.now();
  const generation = poller.generation;
  let query: NetworkStatusQuery;
  try {
    const res = await fetch(poller.url, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`Status request failed: ${res.status}`);
    query = { status: parseNetworkStatus(await res.json()), isLoading: false, isError: false };
  } catch {
    // Keep nothing stale on screen: a failed check must not keep showing an old green.
    query = { status: null, isLoading: false, isError: true };
  }
  // The poller stopped while this request was in flight: its answer belongs to nobody.
  if (generation !== poller.generation) return;
  publish(poller, query);
}

function start(poller: Poller): void {
  const onVisible = () => {
    // Throttle so focus + visibilitychange firing together make one request.
    if (!document.hidden && Date.now() - poller.lastLoadAt > FOCUS_THROTTLE_MS) void load(poller);
  };
  // A component that mounts just after another one's request reuses that answer.
  if (Date.now() - poller.lastLoadAt > FOCUS_THROTTLE_MS) void load(poller);
  const timer = window.setInterval(() => { if (!document.hidden) void load(poller); }, NETWORK_STATUS_POLL_SECONDS * 1000);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  poller.stop = () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
    poller.stop = null;
    poller.generation += 1;
    // Nothing is watching any more: the next component to ask starts from "loading", not an old answer.
    poller.query = null;
  };
}

/**
 * Poll our own proxy for the sanitised network status.
 * Does nothing at all (no request, no timers, no listeners) while `enabled` is false.
 * Refreshes every NETWORK_STATUS_POLL_SECONDS while the tab is visible, and when the tab regains focus.
 */
export function useNetworkStatus(
  enabled: boolean,
  /** @deprecated Ignored: every poller uses NETWORK_STATUS_POLL_SECONDS. Kept so existing callers still compile. */
  _intervalSeconds?: number,
  initial: NetworkStatus | null = null,
  /** True for the status page: also fetch notices and incidents. The navbar button leaves it off. */
  detail = false,
): NetworkStatusQuery {
  // What to show before the first answer (and all the time while not enabled).
  const [fallback] = useState<NetworkStatusQuery>(() => ({ status: initial, isLoading: initial === null, isError: false }));
  const poller = pollers[detail ? "detail" : "slim"];

  const subscribe = useCallback((onChange: () => void) => {
    if (!enabled) return () => undefined;
    poller.listeners.add(onChange);
    if (poller.stop === null) start(poller);
    return () => {
      poller.listeners.delete(onChange);
      if (poller.listeners.size === 0) poller.stop?.();
    };
  }, [enabled, poller]);

  return useSyncExternalStore(
    subscribe,
    () => (enabled ? poller.query ?? fallback : fallback),
    () => fallback,
  );
}
