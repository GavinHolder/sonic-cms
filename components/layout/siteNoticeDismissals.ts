"use client";

import { useSyncExternalStore } from "react";
import { DISMISSED_STORAGE_KEY, addDismissed, parseDismissed, type BannerItem } from "@/lib/site-notices";

/**
 * Which website notices this visitor has dismissed. Kept in localStorage (no
 * cookies); when that is unavailable (private mode, blocked storage) the list
 * lives in memory for the rest of the visit instead.
 */
const EMPTY: string[] = [];
let dismissed: string[] | null = null;
const listeners = new Set<() => void>();

function current(): string[] {
  if (dismissed === null) {
    try {
      dismissed = parseDismissed(window.localStorage.getItem(DISMISSED_STORAGE_KEY));
    } catch {
      dismissed = [];
    }
  }
  return dismissed;
}

export function dismissSiteNotices(items: readonly BannerItem[]): void {
  dismissed = addDismissed(current(), items);
  try {
    window.localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(dismissed));
  } catch {
    // Storage unavailable: the in-memory list still hides it for this visit.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The dismissed keys (empty on the server and during hydration). */
export function useDismissedSiteNotices(): string[] {
  return useSyncExternalStore(subscribe, current, () => EMPTY);
}
