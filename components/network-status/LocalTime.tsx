"use client";

import { useSyncExternalStore } from "react";
import { formatLocalCardTime } from "@/lib/network-status";

const subscribe = () => () => undefined;

/**
 * False on the server and during hydration, true afterwards. Times in the
 * viewer's own time zone are only rendered once this is true, so the server
 * (which does not know the viewer's zone) and the browser never disagree.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}

export type LocalTimeFormat = "card" | "short" | "full" | "time";

/** "card": 09:42 · 03 Dec 2026 — "short": 4 Dec, 22:00 — "full": 4 Dec 2026, 22:00 — "time": 22:00. Empty when unreadable. */
export function formatLocalTime(iso: string, format: LocalTimeFormat): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  if (format === "card") return formatLocalCardTime(date);
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  if (format === "time") return time;
  const day = date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(format === "full" ? { year: "numeric" as const } : {}),
  });
  return `${day}, ${time}`;
}

/** An ISO time shown in the viewer's own time zone (blank until the page has hydrated). */
export default function LocalTime({ iso, format = "card" }: { iso: string; format?: LocalTimeFormat }) {
  const hydrated = useHydrated();
  return <time dateTime={iso}>{hydrated ? formatLocalTime(iso, format) : ""}</time>;
}
