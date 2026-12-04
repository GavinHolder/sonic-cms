import { fetchWithRefresh } from "@/lib/fetch-with-refresh";
import { parseStoredNotices, type Notice, type NoticeCategory } from "@/lib/status-notices";
import { MONTH_KEY, pageInfo, ADMIN_HISTORY_PAGE_SIZE } from "@/lib/status-history";
import type { HistoryNoticeRow, HistoryPage } from "@/lib/status-history-server";

export interface HistoryFilters {
  page: number;
  /** "YYYY-MM", or "" for all time. */
  month: string;
  q: string;
  category: NoticeCategory | "";
  service: string;
}

export const NO_FILTERS: HistoryFilters = { page: 1, month: "", q: "", category: "", service: "" };

/** True when anything narrows the list (the page number does not). */
export function hasFilters(filters: HistoryFilters): boolean {
  return filters.month !== "" || filters.q.trim() !== "" || filters.category !== "" || filters.service !== "";
}

/** The address of one page of the history. Empty filters are left out; a month that is not "YYYY-MM" is not sent. */
export function historyUrl(filters: HistoryFilters): string {
  const params = new URLSearchParams({ page: String(Math.max(1, Math.floor(filters.page) || 1)) });
  if (MONTH_KEY.test(filters.month)) params.set("month", filters.month);
  if (filters.q.trim() !== "") params.set("q", filters.q.trim());
  if (filters.category !== "") params.set("category", filters.category);
  if (filters.service !== "") params.set("service", filters.service);
  return `/api/status-notices/history?${params.toString()}`;
}

export interface HistoryAnswer {
  history: HistoryPage;
  /** The service names offered in the filter. */
  services: string[];
  /** The day "Today" is measured from (the server's day key for now). */
  today: string;
}

export type HistoryLoad = { ok: true; answer: HistoryAnswer } | { ok: false; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

async function errorMessage(res: Response, fallback: string): Promise<string> {
  const json: unknown = await res.json().catch(() => null);
  const message = isRecord(json) && isRecord(json.error) ? json.error.message : null;
  if (typeof message === "string" && message !== "") return message;
  return res.status === 403 ? "You do not have permission to see this." : fallback;
}

const isRow = (value: unknown): value is HistoryNoticeRow =>
  isRecord(value) && typeof value.id === "string" && typeof value.createdAt === "string" && typeof value.title === "string" &&
  typeof value.text === "string" && typeof value.typeLabel === "string" && typeof value.postedBy === "string" &&
  typeof value.updateCount === "number" && Array.isArray(value.services);

/** One page of GET /api/status-notices/history. Never throws. */
export async function fetchHistory(filters: HistoryFilters, signal?: AbortSignal): Promise<HistoryLoad> {
  const failed = "The history could not be loaded. Try again.";
  try {
    const res = await fetchWithRefresh(historyUrl(filters), { signal });
    if (!res.ok) return { ok: false, message: await errorMessage(res, failed) };
    const json: unknown = await res.json();
    const data = isRecord(json) ? json.data : null;
    if (!isRecord(data) || !Array.isArray(data.days)) return { ok: false, message: failed };
    const days = data.days.flatMap((group) => {
      if (!isRecord(group) || typeof group.day !== "string" || !Array.isArray(group.rows)) return [];
      const rows = group.rows.filter(isRow);
      return rows.length > 0 ? [{ day: group.day, rows }] : [];
    });
    const info = pageInfo(Number(data.total), Number(data.page), Number(data.perPage) || ADMIN_HISTORY_PAGE_SIZE);
    const body = json as { services?: unknown; today?: unknown };
    return {
      ok: true,
      answer: {
        history: { ...info, days },
        services: Array.isArray(body.services) ? body.services.filter((s): s is string => typeof s === "string") : [],
        today: typeof body.today === "string" ? body.today : "",
      },
    };
  } catch {
    return { ok: false, message: signal?.aborted ? "" : "The server could not be reached. Check your connection and try again." };
  }
}

export interface TimelineAnswer { notice: Notice; postedBy: string; deleted: boolean; deletedAt: string | null }
export type TimelineLoad = { ok: true; timeline: TimelineAnswer } | { ok: false; message: string };

/** One update with its full timeline (GET /api/status-notices/[id]). Never throws. */
export async function fetchTimeline(id: string): Promise<TimelineLoad> {
  const failed = "The timeline could not be loaded. Try again.";
  try {
    const res = await fetchWithRefresh(`/api/status-notices/${encodeURIComponent(id)}`);
    if (!res.ok) return { ok: false, message: await errorMessage(res, failed) };
    const json: unknown = await res.json();
    const data = isRecord(json) ? json.data : null;
    // The same reader the updates list uses, so the thread is built from the same shape.
    const notice = isRecord(data) ? parseStoredNotices([data.notice])[0] : undefined;
    if (!isRecord(data) || !notice) return { ok: false, message: failed };
    return {
      ok: true,
      timeline: {
        notice,
        postedBy: typeof data.postedBy === "string" ? data.postedBy : "Not recorded",
        deleted: data.deleted === true,
        deletedAt: typeof data.deletedAt === "string" ? data.deletedAt : null,
      },
    };
  } catch {
    return { ok: false, message: "The server could not be reached. Check your connection and try again." };
  }
}
