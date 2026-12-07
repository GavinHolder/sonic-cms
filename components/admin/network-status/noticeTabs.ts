import { THREAD_UPDATES_SHOWN_OPEN, threadRows } from "@/lib/network-status";
import {
  NOTICE_CATEGORIES,
  badgedCardTitle,
  noticeEndedAt,
  noticePlaceNames,
  noticeThread,
  type Notice,
  type NoticeCategory,
  type NoticeEntry,
  type ThreadLabel,
} from "@/lib/status-notices";

/**
 * The rules of Admin → Network Status Updates that do not need a browser: which
 * tab the address asks for, which notices the Active tab lists and in what
 * order, what its search and filters match, and which row is open. Kept apart
 * from the components so each rule is written, and tested, once.
 */

// ── Tabs ────────────────────────────────────────────────────────────────────

export const NOTICE_TABS = ["new", "active", "history"] as const;
export type NoticeTab = (typeof NOTICE_TABS)[number];

/** The tab shown when the address names none (or one that does not exist). */
export const DEFAULT_NOTICE_TAB: NoticeTab = "active";
export const NOTICE_TAB_PARAM = "tab";

const TAB_NAMES: Record<NoticeTab, string> = { new: "New notice", active: "Active", history: "Resolved & history" };

/** The tab an address asks for: "?tab=history" → "history". Anything else is the default tab. */
export function tabFromSearch(search: string): NoticeTab {
  const value = new URLSearchParams(search).get(NOTICE_TAB_PARAM);
  return NOTICE_TABS.find((tab) => tab === value) ?? DEFAULT_NOTICE_TAB;
}

/** The query string that selects a tab, keeping every other parameter. The default tab is left out of the address. */
export function searchForTab(search: string, tab: NoticeTab): string {
  const params = new URLSearchParams(search);
  if (tab === DEFAULT_NOTICE_TAB) params.delete(NOTICE_TAB_PARAM);
  else params.set(NOTICE_TAB_PARAM, tab);
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

/** The tab a key moves to from `current` (arrows wrap round; Home and End jump), or null when the key is not a tab key. */
export function tabAfterKey(current: NoticeTab, key: string): NoticeTab | null {
  const index = NOTICE_TABS.indexOf(current);
  const last = NOTICE_TABS.length - 1;
  if (key === "Home") return NOTICE_TABS[0];
  if (key === "End") return NOTICE_TABS[last];
  if (key === "ArrowRight") return NOTICE_TABS[index === last ? 0 : index + 1];
  if (key === "ArrowLeft") return NOTICE_TABS[index === 0 ? last : index - 1];
  return null;
}

/** The words on a tab. Only Active carries a number, and only once the list has loaded (`activeCount` null = not yet). */
export function tabLabel(tab: NoticeTab, activeCount: number | null): { name: string; count: number | null } {
  return { name: TAB_NAMES[tab], count: tab === "active" ? activeCount : null };
}

// ── The Active list ─────────────────────────────────────────────────────────

/**
 * True while a notice is still running for visitors. THE one rule is noticeEndedAt
 * (lib/status-notices.ts): not resolved, and not maintenance the 24-hour safety
 * net already shows as completed. The history's "ended" filter is its opposite.
 */
export function isCurrentNotice(notice: Notice, now: number): boolean {
  return noticeEndedAt(notice, now) === null;
}

/** When the newest message of a notice was written (ISO), by the one thread rule; "" when it has no messages. */
export function lastUpdateAt(notice: Notice): string {
  const thread = noticeThread(notice);
  if (thread === null) return "";
  return (thread.items[thread.items.length - 1]?.entry ?? thread.opening).at;
}

/**
 * The notices of the Active tab: the current ones, latest update first. Equal
 * times keep their stored order; a notice whose time cannot be read (or that has
 * no message) goes last, in stored order.
 */
export function activeNotices(notices: readonly Notice[], now: number): Notice[] {
  return notices
    .filter((notice) => isCurrentNotice(notice, now))
    .map((notice, index) => {
      const ms = Date.parse(lastUpdateAt(notice));
      return { notice, index, ms: Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms };
    })
    .sort((a, b) => (a.ms === b.ms ? 0 : b.ms - a.ms) || a.index - b.index)
    .map((item) => item.notice);
}

/** The heading of a row of the Active tab, and of everything that names that row (its places show as badges beside it). */
export const activeRowTitle = badgedCardTitle;

// ── A notice's thread ───────────────────────────────────────────────────────

export interface NoticeMessageRow {
  entry: NoticeEntry;
  /** The word on the badge; null for the first post, which has none. */
  label: ThreadLabel | null;
  /** The dot on the timeline: the closing message, the newest update, or a plain one. */
  marker: "resolved" | "latest" | null;
}

/**
 * The messages of a notice as every admin thread lists them: NEWEST FIRST, the
 * first post last. Which message is an update and which closes the notice is
 * noticeThread's rule; the order and what folds away is threadRows', the public
 * status page's rule. Nothing about either is decided here.
 *
 * `fold` (a row of the Active tab) holds older messages back as the public page
 * does for a current incident; otherwise every message is in `shown`.
 * `earlier` is filled only when `expanded`. Null when there are no messages.
 */
export function noticeMessageRows(
  notice: Pick<Notice, "status" | "entries">,
  fold: boolean,
  expanded: boolean,
): { hidden: number; shown: NoticeMessageRow[]; earlier: NoticeMessageRow[] } | null {
  const thread = noticeThread(notice);
  if (thread === null) return null;
  // Time order (0 = the first post): threadRows names each row by this position.
  const messages = [thread.opening, ...thread.items.map((item) => item.entry)];
  const rows = threadRows(
    {
      opening: { text: thread.opening.text, at: thread.opening.at },
      updates: thread.items.map(({ entry, label }) => ({ text: entry.text, at: entry.at, label })),
      collapsedCount: fold ? THREAD_UPDATES_SHOWN_OPEN : Math.max(1, thread.items.length),
    },
    expanded,
  );
  const toRow = (row: { label: ThreadLabel | null; position: number }): NoticeMessageRow => ({
    entry: messages[row.position],
    label: row.label,
    marker: row.label === "RESOLVED" ? "resolved" : row.label !== null && row.position === thread.items.length ? "latest" : null,
  });
  return { hidden: rows.hidden, shown: rows.shown.map(toRow), earlier: rows.earlier.map(toRow) };
}

export interface ActiveFilter {
  q: string;
  /** One service name, or "" for all. */
  service: string;
  /** Categories ticked; none ticked means all. */
  categories: NoticeCategory[];
}

export const NO_ACTIVE_FILTER: ActiveFilter = { q: "", service: "", categories: [] };

export function hasActiveFilter(filter: ActiveFilter): boolean {
  return filter.q.trim() !== "" || filter.service !== "" || filter.categories.length > 0;
}

/** Search looks in the heading, the services, the places and every message, ignoring case. */
export function matchesActiveFilter(notice: Notice, filter: ActiveFilter): boolean {
  if (filter.service !== "" && !notice.services.includes(filter.service)) return false;
  if (filter.categories.length > 0 && !filter.categories.includes(notice.category)) return false;
  const q = filter.q.trim().toLowerCase();
  if (q === "") return true;
  const haystack = [activeRowTitle(notice), ...notice.services, ...noticePlaceNames(notice), ...notice.entries.map((entry) => entry.text)];
  return haystack.join("\n").toLowerCase().includes(q);
}

export interface ActiveFilterChoices {
  /** "" (all) first, then every service on a listed notice, in the order first met. `count` = notices shown if picked. */
  services: Array<{ service: string; count: number }>;
  categories: Array<{ category: NoticeCategory; count: number }>;
}

/** The filter buttons and the number each would show, given the search and the other filter already chosen. */
export function activeFilterChoices(notices: readonly Notice[], filter: ActiveFilter): ActiveFilterChoices {
  const count = (patch: Partial<ActiveFilter>) => notices.filter((notice) => matchesActiveFilter(notice, { ...filter, ...patch })).length;
  const names = notices.flatMap((notice) => notice.services).filter((name, i, all) => all.indexOf(name) === i);
  return {
    services: ["", ...names].map((service) => ({ service, count: count({ service }) })),
    categories: NOTICE_CATEGORIES.map((category) => ({ category, count: count({ categories: [category] }) })),
  };
}

/** A category ticked or unticked; the list stays in the fixed category order. */
export function toggleCategory(categories: readonly NoticeCategory[], category: NoticeCategory): NoticeCategory[] {
  const next = categories.includes(category) ? categories.filter((c) => c !== category) : [...categories, category];
  return NOTICE_CATEGORIES.filter((c) => next.includes(c));
}

/** "3 open notices, latest update first" / "Showing 1 of 3 open notices". */
export function activeCountLabel(shown: number, total: number, filtered: boolean): string {
  const noun = total === 1 ? "open notice" : "open notices";
  return filtered ? `Showing ${shown} of ${total} ${noun}` : `${total} ${noun}, latest update first`;
}

/**
 * One row open at a time: pressing the open row closes it, pressing another opens
 * that one. A row that is no longer listed (resolved, deleted, filtered out) is
 * not open, so `listed` decides what the stored id still means.
 */
export function toggleRow(openId: string | null, id: string): string | null {
  return openId === id ? null : id;
}

export function openRowId(openId: string | null, listed: readonly Notice[]): string | null {
  return openId !== null && listed.some((notice) => notice.id === openId) ? openId : null;
}
