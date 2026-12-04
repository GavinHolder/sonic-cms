"use client";

import { useCallback, useEffect, useState } from "react";
import { parseResolvedPage, resolvedPageUrl, type PublicResolvedPage } from "@/lib/status-history-public";

export interface ResolvedHistoryQuery {
  /** The page asked for, once it has arrived. Null while it loads or when it failed. */
  data: PublicResolvedPage | null;
  /** The last page that did arrive (any page number): keeps the pager and the count steady while the next one loads. */
  last: PublicResolvedPage | null;
  isLoading: boolean;
  isError: boolean;
  retry: () => void;
}

type Answer = { url: string; data: PublicResolvedPage | null; failed: boolean };

/**
 * One page of the public "Resolved" list (GET /api/public/network-status/resolved).
 *
 * - Asks again when the page or the service filter changes, when `refreshKey`
 *   changes (the status page passes the time of its own 30-second refresh, so
 *   there is no second timer), and on retry().
 * - A refresh that fails keeps the page already on screen; only a page that has
 *   never arrived is an error.
 * - An answer marked `unavailable` counts as a failure.
 * - `enabled` false asks nothing (the answer it already has is kept): for a
 *   caller that only needs this list some of the time.
 *
 * FAILURE MODES: network error, a non-200 answer or a body that is not a page →
 * isError (the caller shows the live answer's resolved incidents instead).
 * A request overtaken by a newer one is dropped.
 */
export function useResolvedHistory(page: number, service: string | null, refreshKey: string, enabled = true): ResolvedHistoryQuery {
  const url = resolvedPageUrl(page, service);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [last, setLast] = useState<PublicResolvedPage | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetch(url, { headers: { Accept: "application/json" }, signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`History request failed: ${res.status}`);
        const parsed = parseResolvedPage(await res.json());
        if (parsed === null || parsed.unavailable) throw new Error("History unavailable");
        return parsed;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setAnswer({ url, data, failed: false });
        setLast(data);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        // A page already on screen is kept when its refresh fails.
        setAnswer((previous) => (previous !== null && previous.url === url && previous.data !== null ? previous : { url, data: null, failed: true }));
      });
    return () => controller.abort();
  }, [url, refreshKey, attempt, enabled]);

  const retry = useCallback(() => {
    setAnswer(null);
    setAttempt((n) => n + 1);
  }, []);

  const current = answer !== null && answer.url === url ? answer : null;
  return {
    data: current?.data ?? null,
    last,
    isLoading: current === null,
    isError: current !== null && current.failed,
    retry,
  };
}
