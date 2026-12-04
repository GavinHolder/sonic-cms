"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { StatusCard } from "@/lib/network-status";
import { daysLabel } from "@/lib/status-notices";
import { dayKeyOf, dayLabel, pageNumbers, pageRangeLabel } from "@/lib/status-history";
import { blipsRowKey, resolvedRowCard } from "@/lib/status-history-public";
import BlipsRow from "./BlipsRow";
import type { ResolvedHistoryQuery } from "./useResolvedHistory";
import styles from "./network-status.module.css";

interface ResolvedHistoryProps {
  query: ResolvedHistoryQuery;
  /** The picked service filter, for the wording of the empty state. */
  service: string | null;
  onPage: (page: number) => void;
  /** Draws one incident card: the page's own card, so every tab looks the same. */
  renderCard: (card: StatusCard) => ReactNode;
  /** The resolved incidents of the live status answer, shown when the history cannot be loaded. */
  fallbackCards: StatusCard[];
}

/**
 * The status page's "Resolved" list: one page at a time, grouped by day, newest
 * first, with page buttons. The cards themselves come from buildStatusView
 * through resolvedRowCard, exactly like the other tabs.
 *
 * Only divs, headings and a nav on purpose: the site styles every <section> as
 * a full-screen snap section.
 */
export default function ResolvedHistory({ query, service, onPage, renderCard, fallbackCards }: ResolvedHistoryProps) {
  const { data, last, isLoading, isError, retry } = query;

  // After a page button is used, focus moves to the summary line once that page
  // has arrived: the button that was clicked may be disabled by then. Never on
  // first load or on a filter change (a failed load drops the request, so a
  // later filter change cannot pick it up). The page's own scrolling is left alone.
  const summaryRef = useRef<HTMLParagraphElement>(null);
  const focusWhenLoaded = useRef(false);
  useEffect(() => {
    if (!focusWhenLoaded.current || isLoading) return;
    focusWhenLoaded.current = false;
    if (!isError && data !== null) summaryRef.current?.focus({ preventScroll: true });
  }, [data, isLoading, isError]);
  const goToPage = (page: number) => {
    if (page !== (data ?? last)?.page) focusWhenLoaded.current = true;
    onPage(page);
  };

  if (isError) {
    return (
      <>
        <div className={styles.historyNotice} role="alert">
          <span>
            {fallbackCards.length > 0
              ? "The full history could not be loaded. These are the most recent resolved incidents."
              : "The resolved incidents could not be loaded."}
          </span>
          <button type="button" className={styles.pageButton} onClick={retry}>Try again</button>
        </div>
        {fallbackCards.map(renderCard)}
      </>
    );
  }

  // While the next page loads, the pager of the page before stays where it was.
  const shown = data ?? last;
  const windowText = shown !== null ? `Resolved in the last ${daysLabel(shown.windowDays)}.` : null;

  let body: ReactNode;
  if (isLoading || data === null) {
    body = (
      <div className={styles.empty} role="status">
        <strong className={styles.emptyTitle}>Loading resolved incidents…</strong>
        <span className={styles.emptyText}>One moment.</span>
      </div>
    );
  } else if (data.total === 0) {
    body = (
      <div className={styles.empty}>
        <strong className={styles.emptyTitle}>No resolved incidents{service !== null ? ` on ${service}` : ""}</strong>
        <span className={styles.emptyText}>Incidents resolved in the last {daysLabel(data.windowDays)} are listed here.</span>
      </div>
    );
  } else {
    // "Today" in the site timezone when the server says which day that is; otherwise the UTC day, as before.
    const today = data.today ?? dayKeyOf(data.generatedAt);
    const groups = data.days.flatMap((day) => {
      const cards = day.rows.flatMap((row): ReactNode[] => {
        // A group of short interruptions is one quiet row, not an incident card.
        if (row.type === "blips") return [<BlipsRow key={blipsRowKey(day.day, row)} row={row} />];
        const card = resolvedRowCard(row, data.generatedAt);
        return card === null ? [] : [renderCard(card)];
      });
      if (cards.length === 0) return [];
      return [
        <div key={day.day}>
          <h3 className={styles.day}>
            {dayLabel(day.day, today)}
            <span className={styles.dayCount}>{cards.length} {cards.length === 1 ? "entry" : "entries"}</span>
          </h3>
          {cards}
        </div>,
      ];
    });
    // Everything on this page was removed or reopened since the list was put
    // together. The total is not zero, so this is not "no resolved incidents".
    body = groups.length > 0 ? groups : (
      <div className={styles.empty}>
        <span className={styles.emptyText}>{data.pages > 1 ? "Nothing on this page. Try another page." : "Nothing to show here just now."}</span>
      </div>
    );
  }

  return (
    <>
      {windowText !== null && (
        <p className={styles.historyLine} ref={summaryRef} tabIndex={-1}>
          {windowText}
          {data !== null && data.total > 0 && <> {pageRangeLabel(data)}.</>}
        </p>
      )}
      <div aria-busy={isLoading}>{body}</div>
      {shown !== null && shown.pages > 1 && (
        <nav className={styles.pager} aria-label="Pages of resolved incidents">
          <button type="button" className={styles.pageButton} disabled={shown.page <= 1} onClick={() => goToPage(shown.page - 1)}>
            Newer
          </button>
          <ol className={styles.pageList}>
            {pageNumbers(shown.page, shown.pages).map((item, i) =>
              item === "gap" ? (
                <li key={`gap-${i}`} className={styles.pageGap} aria-hidden="true">…</li>
              ) : (
                <li key={item} className={item === shown.page ? styles.pageCurrentItem : styles.pageItem}>
                  <button
                    type="button"
                    className={styles.pageButton}
                    aria-current={item === shown.page ? "page" : undefined}
                    aria-label={`Page ${item} of ${shown.pages}`}
                    onClick={() => goToPage(item)}
                  >
                    {item}
                  </button>
                </li>
              ),
            )}
          </ol>
          <button type="button" className={styles.pageButton} disabled={shown.page >= shown.pages} onClick={() => goToPage(shown.page + 1)}>
            Older
          </button>
        </nav>
      )}
    </>
  );
}
