"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useToast } from "@/components/admin/ToastProvider";
import { NOTICE_CATEGORIES, NOTICE_CATEGORY_LABELS, type NoticeCategory } from "@/lib/status-notices";
import { MONTH_KEY, dayLabel, monthLabel, pageNumbers, pageRangeLabel } from "@/lib/status-history";
import HistoryRow, { type HistoryActions, type HistoryVariant, type Timeline } from "./HistoryRow";
import {
  NO_FILTERS,
  fetchHistory,
  fetchTimeline,
  hasFilters,
  historyUrl,
  historyVersion,
  resolvedCountLabel,
  shownHistoryLoad,
  type HistoryAnswer,
  type HistoryFilters,
  type HistoryResult,
} from "./historyClient";
import styles from "./UpdateHistory.module.css";
import rowStyles from "./NoticeTabs.module.css";

const SEARCH_DELAY_MS = 300;
/** The standalone page of everything ever posted (open and removed notices included). */
export const FULL_HISTORY_PATH = "/admin/content/network-status/history";

// The words that differ between the full record and the list of ended notices.
const WORDS: Record<HistoryVariant, {
  search: string; region: string; searchHelp: string; loading: string; none: string;
  emptyTitle: string; emptyText: string; noMatch: string; perDay: [string, string]; pager: string;
}> = {
  full: {
    search: "Search",
    region: "Search and filter the update history",
    searchHelp: "Search looks in the area, places, services and every message of an update.",
    loading: "Loading updates…",
    none: "No updates found.",
    emptyTitle: "No updates have been posted yet.",
    emptyText: "Updates appear here as soon as one is posted.",
    noMatch: "No updates match these filters.",
    perDay: ["entry", "entries"],
    pager: "Pages of the update history",
  },
  resolved: {
    search: "Search resolved notices",
    region: "Search and filter resolved notices",
    searchHelp: "Search looks in the area, places, services and every message of a notice.",
    loading: "Loading resolved notices…",
    none: "No resolved notices found.",
    emptyTitle: "Nothing resolved yet.",
    emptyText: "When a notice is marked resolved it moves here and stays for good.",
    noMatch: "No resolved notices match these filters.",
    perDay: ["notice", "notices"],
    pager: "Pages of resolved notices",
  },
};

interface UpdateHistoryProps {
  /** Given on the Network Status Updates screen. Left out, the history is read-only. A removed notice is always read-only. */
  actions?: HistoryActions;
  /** Goes up whenever a notice was changed elsewhere on the screen: the page and the open timelines are read again. */
  version?: number;
  /**
   * "resolved" (the Resolved & history tab): only notices that have ended and are
   * not removed (the server's `ended=1`), one compact line each, with a link to
   * the full record. "full" (the default): everything ever posted.
   */
  variant?: HistoryVariant;
  /** False while the history is on a tab that is not showing: nothing is read again until it shows. */
  visible?: boolean;
}

/**
 * Admin → Update history: every staff-written update ever posted, removed ones
 * included, newest first, one group per day, 20 a page, with search, a month
 * and filters. Read-only unless `actions` is given. Must be rendered inside
 * AdminLayout (for toasts). The same list is the Resolved & history tab
 * (`variant="resolved"`): ended notices only, in compact rows.
 *
 * The list is paged and filtered by the server (GET /api/status-notices/history);
 * days, page buttons and wording come from lib/status-history.ts, the same rules
 * the public status page uses.
 */
export default function UpdateHistory({ actions, version = 0, variant = "full", visible = true }: UpdateHistoryProps = {}) {
  const words = WORDS[variant];
  const endedOnly = variant === "resolved";
  // Changes made while this list is not showing are caught up with when it next shows, in one request.
  const [seenVersion, setSeenVersion] = useState(version);
  const caughtUp = historyVersion(seenVersion, version, visible);
  if (caughtUp !== seenVersion) setSeenVersion(caughtUp);
  const toast = useToast();
  const [filters, setFilters] = useState<HistoryFilters>(NO_FILTERS);
  const [search, setSearch] = useState("");
  const [monthText, setMonthText] = useState("");
  const [result, setResult] = useState<HistoryResult | null>(null);
  const [last, setLast] = useState<HistoryAnswer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [timelines, setTimelines] = useState<Record<string, Timeline>>({});
  const topRef = useRef<HTMLDivElement>(null);
  const countRef = useRef<HTMLParagraphElement>(null);
  const focusWhenLoaded = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const focusWasInList = useRef(false);

  const monthProblem = monthText !== "" && !MONTH_KEY.test(monthText);

  // Typing searches after a short pause, from the first page.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilters((previous) => (previous.q === search ? previous : { ...previous, q: search, page: 1 }));
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  const url = historyUrl(filters, endedOnly);
  const requestKey = `${url}#${attempt}#${seenVersion}`;
  useEffect(() => {
    const controller = new AbortController();
    void fetchHistory(filters, controller.signal, endedOnly).then((fetched) => {
      if (controller.signal.aborted) return;
      if (fetched.ok) {
        setResult({ key: requestKey, url, load: { state: "ready", answer: fetched.answer, now: Date.now() } });
        setLast(fetched.answer);
      } else {
        setResult({ key: requestKey, url, load: { state: "error", message: fetched.message } });
      }
    });
    return () => controller.abort();
  }, [filters, endedOnly, requestKey, url]);
  // Read again after a change elsewhere: the rows on screen stay until the new answer replaces them (shownHistoryLoad).
  const { load, refreshing } = shownHistoryLoad(result, requestKey, url);

  // After a change saved elsewhere on the screen, every open timeline is read again
  // (a timeline closed meanwhile stays closed; one that cannot be re-read keeps what it shows).
  const openIds = useRef<string[]>([]);
  useEffect(() => { openIds.current = Object.keys(timelines); }, [timelines]);
  const firstVersion = useRef(seenVersion);
  useEffect(() => {
    if (seenVersion === firstVersion.current) return;
    firstVersion.current = seenVersion;
    let cancelled = false;
    for (const id of openIds.current) {
      void fetchTimeline(id).then((fetched) => {
        if (cancelled || !fetched.ok) return;
        setTimelines((previous) => (previous[id] === undefined ? previous : { ...previous, [id]: { state: "ready", timeline: fetched.timeline } }));
      });
    }
    return () => { cancelled = true; };
  }, [seenVersion]);

  const change = (patch: Partial<HistoryFilters>) => setFilters((previous) => ({ ...previous, ...patch, page: patch.page ?? 1 }));
  const goToPage = (page: number) => {
    if (page !== filters.page) focusWhenLoaded.current = true;
    change({ page });
    topRef.current?.scrollIntoView({ block: "start" });
  };
  const clear = () => {
    setSearch("");
    setMonthText("");
    setFilters(NO_FILTERS);
  };

  const toggleTimeline = (id: string) => {
    if (timelines[id] !== undefined) {
      setTimelines((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id)));
      return;
    }
    setTimelines((previous) => ({ ...previous, [id]: { state: "loading" } }));
    void fetchTimeline(id).then((fetched) => {
      if (!fetched.ok) toast.error(fetched.message);
      setTimelines((previous) =>
        // Closed again while it was loading: leave it closed.
        previous[id] === undefined ? previous : { ...previous, [id]: fetched.ok ? { state: "ready", timeline: fetched.timeline } : { state: "error", message: fetched.message } },
      );
    });
  };

  const isLoading = load.state === "loading";
  const isError = load.state === "error";
  const answer = load.state === "ready" ? load.answer : null;
  // While the next page loads, the filter choices and page buttons of the last answer stay put.
  const shown = answer ?? last;
  const services = shown?.services ?? [];
  // A service picked earlier stays in the list even when it is no longer a known service.
  const serviceOptions = filters.service !== "" && !services.includes(filters.service) ? [...services, filters.service] : services;
  const filtered = hasFilters(filters) || search.trim() !== "";

  // After a page button is used, focus moves to the count line once that page has
  // arrived: the button that was clicked may be disabled by then. Never on first
  // load, on typing or on a filter change (a failed load drops the request, so a
  // later filter change cannot pick it up).
  useEffect(() => {
    if (!focusWhenLoaded.current || isLoading) return;
    focusWhenLoaded.current = false;
    if (answer !== null) countRef.current?.focus({ preventScroll: true });
  }, [answer, isLoading]);

  // A change can take the focused control away (a reopened notice leaves the
  // resolved list; a removed one loses its buttons). Focus then goes to the count
  // line instead of being dropped at the top of the page.
  useEffect(() => {
    if (!focusWasInList.current || document.activeElement !== document.body) return;
    focusWasInList.current = false;
    countRef.current?.focus({ preventScroll: true });
  }, [answer, timelines]);

  return (
    <div ref={topRef}>
      <form className={styles.bar} role="search" aria-label={words.region} onSubmit={(event) => event.preventDefault()}>
        <label className={`${styles.field} ${styles.grow}`}>
          {words.search}
          <input
            type="search"
            className={`form-control ${styles.control}`}
            value={search}
            maxLength={100}
            aria-describedby="history-search-help"
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label className={styles.field}>
          Month
          <input
            type="month"
            className={`form-control ${styles.control} ${monthProblem ? "is-invalid" : ""}`}
            value={monthText}
            aria-invalid={monthProblem}
            aria-describedby="history-month-help"
            onChange={(event) => {
              const value = event.target.value;
              setMonthText(value);
              // Sent only once it is a whole month (browsers without a month picker give free text).
              if (value === "" || MONTH_KEY.test(value)) change({ month: value });
            }}
          />
        </label>
        <label className={styles.field}>
          Category
          <select className={`form-select ${styles.control}`} value={filters.category} onChange={(event) => change({ category: event.target.value as NoticeCategory | "" })}>
            <option value="">All</option>
            {NOTICE_CATEGORIES.map((category) => <option key={category} value={category}>{NOTICE_CATEGORY_LABELS[category]}</option>)}
          </select>
        </label>
        <label className={styles.field}>
          Service
          <select className={`form-select ${styles.control}`} value={filters.service} onChange={(event) => change({ service: event.target.value })}>
            <option value="">All</option>
            {serviceOptions.map((service) => <option key={service} value={service}>{service}</option>)}
          </select>
        </label>
        {filtered && <button type="button" className={`btn btn-outline-secondary ${styles.clear}`} onClick={clear}>Clear filters</button>}
      </form>
      <p className="form-text mt-0 mb-0" id="history-search-help">{words.searchHelp}</p>
      <p className={`form-text mt-0 mb-0 ${monthProblem ? "text-danger" : ""}`} id="history-month-help">
        {monthProblem ? "Enter the month as year and month, for example 2026-12." : "Leave the month empty to see all time."}
      </p>

      <p className={styles.count} role="status" aria-live="polite" ref={countRef} tabIndex={-1}>
        {isLoading ? words.loading
          : answer === null ? ""
          : answer.history.total === 0 ? words.none
          : `${endedOnly ? resolvedCountLabel(answer.history) : pageRangeLabel(answer.history)}${filters.month !== "" ? ` · ${monthLabel(filters.month)}` : ""}`}
      </p>
      {endedOnly && (
        <p className="small mb-0">
          <Link className={rowStyles.textLink} href={FULL_HISTORY_PATH}>Full update history</Link>
          <span className="text-muted"> lists everything ever posted, open and removed notices included.</span>
        </p>
      )}

      {isError && (
        <div className="alert alert-danger d-flex flex-wrap align-items-center gap-3 mt-3" role="alert">
          <span>{load.message || "The history could not be loaded. Try again."}</span>
          <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </div>
      )}

      {answer !== null && answer.history.total === 0 && (
        <div className={styles.empty}>
          <strong>{filtered ? words.noMatch : words.emptyTitle}</strong>
          <br />
          {filtered ? "Clear a filter to see more." : words.emptyText}
        </div>
      )}

      <div
        ref={listRef}
        aria-busy={isLoading || refreshing}
        onFocus={() => { focusWasInList.current = true; }}
        onBlur={(event) => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) focusWasInList.current = false; }}
      >
        {answer !== null && load.state === "ready" && answer.history.days.map((day) => (
          <div key={day.day}>
            <h2 className={styles.day}>
              {dayLabel(day.day, answer.today)}
              <span className={styles.dayCount}>{day.rows.length} {words.perDay[day.rows.length === 1 ? 0 : 1]}</span>
            </h2>
            <ul className={endedOnly ? rowStyles.rows : styles.list}>
              {day.rows.map((row) => (
                <HistoryRow key={row.id} row={row} now={load.now} timeline={timelines[row.id]} actions={actions} variant={variant} onToggle={() => toggleTimeline(row.id)} />
              ))}
            </ul>
          </div>
        ))}
      </div>

      {shown !== null && shown.history.pages > 1 && !isError && (
        <nav className={styles.pager} aria-label={words.pager}>
          <button type="button" className={styles.pageButton} disabled={shown.history.page <= 1} onClick={() => goToPage(shown.history.page - 1)}>
            Newer
          </button>
          <ol className={styles.pages}>
            {pageNumbers(shown.history.page, shown.history.pages).map((item, i) =>
              item === "gap" ? (
                <li key={`gap-${i}`} className={styles.pageGap} aria-hidden="true">…</li>
              ) : (
                <li key={item} className={`${styles.pageNumber} ${item === shown.history.page ? styles.pageCurrent : ""}`}>
                  <button
                    type="button"
                    className={styles.pageButton}
                    aria-current={item === shown.history.page ? "page" : undefined}
                    aria-label={`Page ${item} of ${shown.history.pages}`}
                    onClick={() => goToPage(item)}
                  >
                    {item}
                  </button>
                </li>
              ),
            )}
          </ol>
          <button type="button" className={styles.pageButton} disabled={shown.history.page >= shown.history.pages} onClick={() => goToPage(shown.history.page + 1)}>
            Older
          </button>
        </nav>
      )}
    </div>
  );
}
