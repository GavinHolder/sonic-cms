"use client";

import { useSyncExternalStore } from "react";

/**
 * The current time, refreshed once a minute, for countdowns on the status page.
 *
 * Null on the server and during hydration, so the server and the browser never
 * disagree about a countdown; the real time arrives right after. One timer is
 * shared by every countdown on the page and is cleared when the last one goes.
 */

const TICK_MS = 60_000;

const listeners = new Set<() => void>();
let current: number | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    // Nothing was watching, so the last reading may be old.
    current = Date.now();
    timer = setInterval(() => {
      current = Date.now();
      listeners.forEach((notify) => notify());
    }, TICK_MS);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

function snapshot(): number {
  if (current === null) current = Date.now();
  return current;
}

const serverSnapshot = () => null;

export function useMinuteNow(): number | null {
  return useSyncExternalStore<number | null>(subscribe, snapshot, serverSnapshot);
}
