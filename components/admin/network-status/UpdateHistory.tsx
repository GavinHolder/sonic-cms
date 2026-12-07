"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useToast } from "@/components/admin/ToastProvider";
import { updateCountLabel } from "@/lib/network-status";
import { NOTICE_CATEGORIES, NOTICE_CATEGORY_LABELS, type NoticeCategory } from "@/lib/status-notices";
import { MONTH_KEY, dayLabel, durationLabel, monthLabel, pageNumbers, pageRangeLabel } from "@/lib/status-history";
import type { HistoryNoticeRow } from "@/lib/status-history-server";
import { formatLocalTime } from "@/components/network-status/LocalTime";
import type { Notice } from "@/lib/status-notices";
import NoticeItem, { type NoticeAct } from "./NoticeItem";
import { NO_FILTERS, fetchHistory, fetchTimeline, hasFilters, historyUrl, type HistoryAnswer, type HistoryFilters, type TimelineAnswer } from "./historyClient";
import styles from "./UpdateHistory.module.css";

const SEARCH_DELAY_MS = 300;
const TAG_CLASS: Record<NoticeCategory, string> = { outage: styles.tagOutage, maintenance: styles.tagMaintenance, info: styles.tagInfo };

type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; answer: HistoryAnswer; now: number };
/** What came back for one request; "loading" is simply "the current request has no result yet". */
type Result = { key: string; load: Exclude<Load, { state: "loading" }> };
type Timeline = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; timeline: TimelineAnswer };

// Without `actions` the history only reads: the thread is drawn read-only, so nothing can call these.
const noAct: NoticeAct = async () => ({ ok: false, message: "" });
const nothing = () => undefined;

/** What makes the opened timelines editable: the same handlers the Active tab gives its notices. */
export interface HistoryActions {
  busy: boolean;
  act: NoticeAct;
  onClose: (notice: Notice) => void;
  onDelete: (notice: Notice) => void;
}

interface UpdateHistoryProps {
  /** Given on the Network Status Updates screen. Left out, the history is read-only. A removed notice is always read-only. */
  actions?: HistoryActions;
  /** Goes up whenever a notice was changed elsewhere on the screen: the page and the open timelines are read again. */
  version?: number;
}

interface RowProps {
  row: HistoryNoticeRow;
  now: number;
  timeline: Timeline | undefined;
  actions: HistoryActions | undefined;
  onToggle: () => void;
}

/** One update in the list: when, what, how it ended, who posted it; its full timeline opens underneath. */
function HistoryRow({ row, now, timeline, actions, onToggle }: RowProps) {
  const panelId = useId();
  const open = timeline !== undefined;
  return (
    <li className={styles.item}>
      <span className={styles.time}>{formatLocalTime(row.createdAt, "time")}</span>
      <div>
        <h3 className={styles.title}>{row.title}</h3>
        <p className={styles.text}>{row.text}</p>
        <div className={styles.meta}>
          {row.typeLabel} · {updateCountLabel(row.updateCount) || "No later updates"} ·{" "}
          {row.ended && row.resolvedAfterMinutes !== null
            ? `${row.category === "maintenance" ? "Completed" : "Resolved"} after ${durationLabel(row.resolvedAfterMinutes)}`
            : <span className={styles.open}>Still open</span>}
          {" "}· Posted by {row.postedBy}
        </div>
        <button type="button" className={styles.link} aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
          {open ? "Hide timeline" : "View full timeline"}
          <span className="visually-hidden"> of {row.title}, posted {formatLocalTime(row.createdAt, "full")}</span>
        </button>
      </div>
      <div className={styles.tags}>
        <span className={`${styles.tag} ${TAG_CLASS[row.category] ?? ""}`}>{NOTICE_CATEGORY_LABELS[row.category] ?? row.category}</span>
        {row.deleted && <span className={`${styles.tag} ${styles.tagRemoved}`}>Removed</span>}
      </div>
      <div className={styles.timeline} id={panelId}>
        {timeline?.state === "loading" && (
          <div className="d-flex align-items-center gap-2 text-muted small py-2" role="status">
            <span className="spinner-border spinner-border-sm" aria-hidden="true" />
            Loading the timeline…
          </div>
        )}
        {timeline?.state === "error" && <div className="text-danger small py-2" role="alert">{timeline.message}</div>}
        {timeline?.state === "ready" && (
          <>
            {timeline.timeline.deleted && (
              <p className="small text-muted mb-2">
                Removed{timeline.timeline.deletedAt !== null ? ` on ${formatLocalTime(timeline.timeline.deletedAt, "full")}` : ""}. Visitors no longer see
                this update; it is kept here as a record.
              </p>
            )}
            {/* The same thread the Active tab shows (NoticeItem); its actions only when given, and never on a removed notice. */}
            <ul className="list-unstyled mb-0">
              <NoticeItem
                notice={timeline.timeline.notice}
                now={now}
                busy={actions?.busy ?? false}
                act={actions?.act ?? noAct}
                onClose={actions?.onClose ?? nothing}
                onDelete={actions?.onDelete ?? nothing}
                readOnly={actions === undefined || timeline.timeline.deleted}
              />
            </ul>
          </>
        )}
      </div>
    </li>
  );
}

/**
 * Admin → Update history: every staff-written update ever posted, removed ones
 * included, newest first, one group per day, 20 a page, with search, a month
 * and filters. Read-only unless `actions` is given. Must be rendered inside
 * AdminLayout (for toasts).
 *
 * The list is paged and filtered by the server (GET /api/status-notices/history);
 * days, page buttons and wording come from lib/status-history.ts, the same rules
 * the public status page uses.
 */
export default function UpdateHistory({ actions, version = 0 }: UpdateHistoryProps = {}) {
  const toast = useToast();
  const [filters, setFilters] = useState<HistoryFilters>(NO_FILTERS);
  const [search, setSearch] = useState("");
  const [monthText, setMonthText] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [last, setLast] = useState<HistoryAnswer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [timelines, setTimelines] = useState<Record<string, Timeline>>({});
  const topRef = useRef<HTMLDivElement>(null);
  const countRef = useRef<HTMLParagraphElement>(null);
  const focusWhenLoaded = useRef(false);

  const monthProblem = monthText !== "" && !MONTH_KEY.test(monthText);

  // Typing searches after a short pause, from the first page.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilters((previous) => (previous.q === search ? previous : { ...previous, q: search, page: 1 }));
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  const requestKey = `${historyUrl(filters)}#${attempt}#${version}`;
  useEffect(() => {
    const controller = new AbortController();
    void fetchHistory(filters, controller.signal).then((fetched) => {
      if (controller.signal.aborted) return;
      if (fetched.ok) {
        setResult({ key: requestKey, load: { state: "ready", answer: fetched.answer, now: Date.now() } });
        setLast(fetched.answer);
      } else {
        setResult({ key: requestKey, load: { state: "error", message: fetched.message } });
      }
    });
    return () => controller.abort();
  }, [filters, requestKey]);
  const load: Load = result !== null && result.key === requestKey ? result.load : { state: "loading" };

  // After a change saved elsewhere on the screen, every open timeline is read again
  // (a timeline closed meanwhile stays closed; one that cannot be re-read keeps what it shows).
  const openIds = useRef<string[]>([]);
  useEffect(() => { openIds.current = Object.keys(timelines); }, [timelines]);
  useEffect(() => {
    if (version === 0) return;
    let cancelled = false;
    for (const id of openIds.current) {
      void fetchTimeline(id).then((fetched) => {
        if (cancelled || !fetched.ok) return;
        setTimelines((previous) => (previous[id] === undefined ? previous : { ...previous, [id]: { state: "ready", timeline: fetched.timeline } }));
      });
    }
    return () => { cancelled = true; };
  }, [version]);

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

  return (
    <div ref={topRef}>
      <form className={styles.bar} role="search" aria-label="Search and filter the update history" onSubmit={(event) => event.preventDefault()}>
        <label className={`${styles.field} ${styles.grow}`}>
          Search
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
      <p className="form-text mt-0 mb-0" id="history-search-help">Search looks in the area, places, services and every message of an update.</p>
      <p className={`form-text mt-0 mb-0 ${monthProblem ? "text-danger" : ""}`} id="history-month-help">
        {monthProblem ? "Enter the month as year and month, for example 2026-12." : "Leave the month empty to see all time."}
      </p>

      <p className={styles.count} role="status" aria-live="polite" ref={countRef} tabIndex={-1}>
        {isLoading ? "Loading updates…"
          : answer === null ? ""
          : answer.history.total === 0 ? "No updates found."
          : `${pageRangeLabel(answer.history)}${filters.month !== "" ? ` · ${monthLabel(filters.month)}` : ""}`}
      </p>

      {isError && (
        <div className="alert alert-danger d-flex flex-wrap align-items-center gap-3 mt-3" role="alert">
          <span>{load.message || "The history could not be loaded. Try again."}</span>
          <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </div>
      )}

      {answer !== null && answer.history.total === 0 && (
        <div className={styles.empty}>
          <strong>{filtered ? "No updates match these filters." : "No updates have been posted yet."}</strong>
          <br />
          {filtered ? "Clear a filter to see more." : "Updates appear here as soon as one is posted."}
        </div>
      )}

      <div aria-busy={isLoading}>
        {answer !== null && load.state === "ready" && answer.history.days.map((day) => (
          <div key={day.day}>
            <h2 className={styles.day}>
              {dayLabel(day.day, answer.today)}
              <span className={styles.dayCount}>{day.rows.length} {day.rows.length === 1 ? "entry" : "entries"}</span>
            </h2>
            <ul className={styles.list}>
              {day.rows.map((row) => (
                <HistoryRow key={row.id} row={row} now={load.now} timeline={timelines[row.id]} actions={actions} onToggle={() => toggleTimeline(row.id)} />
              ))}
            </ul>
          </div>
        ))}
      </div>

      {shown !== null && shown.history.pages > 1 && !isError && (
        <nav className={styles.pager} aria-label="Pages of the update history">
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
