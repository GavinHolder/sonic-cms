"use client";

import type { ReactNode } from "react";
import type { StatusCard } from "@/lib/network-status";
import { daysLabel } from "@/lib/status-notices";
import { dayKeyOf, dayLabel, pageNumbers, pageRangeLabel } from "@/lib/status-history";
import { resolvedRowCard } from "@/lib/status-history-public";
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
  } else if (data.total === 0 || data.days.length === 0) {
    body = (
      <div className={styles.empty}>
        <strong className={styles.emptyTitle}>No resolved incidents{service !== null ? ` on ${service}` : ""}</strong>
        <span className={styles.emptyText}>Incidents resolved in the last {daysLabel(data.windowDays)} are listed here.</span>
      </div>
    );
  } else {
    const today = dayKeyOf(data.generatedAt);
    body = data.days.map((day) => {
      const cards = day.rows.flatMap((row) => {
        const card = resolvedRowCard(row, data.generatedAt);
        return card === null ? [] : [card];
      });
      if (cards.length === 0) return null;
      return (
        <div key={day.day}>
          <h3 className={styles.day}>
            {dayLabel(day.day, today)}
            <span className={styles.dayCount}>{cards.length} {cards.length === 1 ? "entry" : "entries"}</span>
          </h3>
          {cards.map(renderCard)}
        </div>
      );
    });
  }

  return (
    <>
      {windowText !== null && (
        <p className={styles.historyLine}>
          {windowText}
          {data !== null && data.total > 0 && <> {pageRangeLabel(data)}.</>}
        </p>
      )}
      <div aria-busy={isLoading}>{body}</div>
      {shown !== null && shown.pages > 1 && (
        <nav className={styles.pager} aria-label="Pages of resolved incidents">
          <button type="button" className={styles.pageButton} disabled={shown.page <= 1} onClick={() => onPage(shown.page - 1)}>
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
                    onClick={() => onPage(item)}
                  >
                    {item}
                  </button>
                </li>
              ),
            )}
          </ol>
          <button type="button" className={styles.pageButton} disabled={shown.page >= shown.pages} onClick={() => onPage(shown.page + 1)}>
            Older
          </button>
        </nav>
      )}
    </>
  );
}
