"use client";

import { useSyncExternalStore } from "react";
import { minuteNow, subscribeMinute } from "@/lib/minute-clock";

const serverSnapshot = () => null;

/**
 * The current time, refreshed on every minute (lib/minute-clock.ts), for the
 * countdowns on the status page. Null on the server and during hydration, so
 * the server and the browser never disagree; the real time arrives right after.
 */
export function useMinuteNow(): number | null {
  return useSyncExternalStore<number | null>(subscribeMinute, minuteNow, serverSnapshot);
}
