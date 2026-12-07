"use client";

import { useState } from "react";
import { maintenanceWindowText } from "@/lib/maintenance-window";
import { updateCountLabel } from "@/lib/network-status";
import {
  MAINTENANCE_PHASE_LABELS,
  NOTICE_CATEGORY_LABELS,
  areaBadges,
  maintenancePhase,
  noticePlaceRows,
  noticeThread,
  type Notice,
} from "@/lib/status-notices";
import { formatLocalTime } from "@/components/network-status/LocalTime";
import CategoryStat from "./CategoryStat";
import NoticeItem, { type NoticeAct } from "./NoticeItem";
import {
  NO_ACTIVE_FILTER,
  activeCountLabel,
  activeFilterChoices,
  activeRowTitle,
  hasActiveFilter,
  lastUpdateAt,
  matchesActiveFilter,
  openRowId,
  toggleCategory,
  toggleRow,
  type ActiveFilter,
} from "./noticeTabs";
import styles from "./NoticeTabs.module.css";

/** Place badges on a row before "+N". The full list is in the opened row. */
const ROW_BADGES_SHOWN = 2;

interface RowProps {
  notice: Notice;
  now: number;
  open: boolean;
  busy: boolean;
  act: NoticeAct;
  onToggle: () => void;
  onClose: (notice: Notice) => void;
  onDelete: (notice: Notice) => void;
}

/** One open notice on one line; pressing it opens its thread and actions underneath. */
function ActiveRow({ notice, now, open, busy, act, onToggle, onClose, onDelete }: RowProps) {
  const panelId = `active-notice-${notice.id}`;
  const badges = areaBadges(noticePlaceRows(notice));
  const more = badges.slice(ROW_BADGES_SHOWN);
  const phase = notice.category === "maintenance" ? maintenancePhase(notice, now) : null;
  const updates = noticeThread(notice)?.items.length ?? 0;
  const last = lastUpdateAt(notice);
  // The planned window, worded as the public status page words it.
  const planned = notice.category === "maintenance" ? maintenanceWindowText(notice.scheduledStart, notice.scheduledEnd, now)?.range ?? null : null;

  return (
    <li className={styles.row}>
      <button type="button" className={styles.rowButton} aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={onToggle}>
        <CategoryStat category={notice.category} />
        <span className={styles.rowMain}>
          <span className={styles.rowTitle}>{activeRowTitle(notice)}</span>
          {badges.slice(0, ROW_BADGES_SHOWN).map((badge) => <span key={`${badge.kind}-${badge.name}`} className={styles.area}>{badge.name}</span>)}
          {more.length > 0 && (
            <span className={`${styles.area} ${styles.areaMore}`}>+{more.length}<span className="visually-hidden"> more places</span></span>
          )}
        </span>
        <span className={styles.rowMeta}>
          {planned !== null && <span><span className="visually-hidden">Planned: </span>{planned}</span>}
          {phase !== null && (
            <span className={phase === "overdue" ? styles.late : undefined}>
              {phase === "overdue" && <i className="bi bi-exclamation-triangle me-1" aria-hidden="true" />}
              {MAINTENANCE_PHASE_LABELS[phase]}
            </span>
          )}
          <span>{updateCountLabel(updates) || "No updates yet"}</span>
          {last !== "" && <span>Last update {formatLocalTime(last, "card")}</span>}
        </span>
        <i className={`bi bi-chevron-down ${styles.chevron}`} aria-hidden="true" />
      </button>
      {open && (
        <div className={styles.expanded} id={panelId}>
          <NoticeItem notice={notice} now={now} busy={busy} act={act} onClose={onClose} onDelete={onDelete} embedded />
        </div>
      )}
    </li>
  );
}

interface ActiveNoticesProps {
  /** The open notices, already in list order (activeNotices). */
  notices: Notice[];
  /** When the list was loaded (ms); decides the maintenance phase shown. */
  now: number;
  busy: boolean;
  act: NoticeAct;
  onClose: (notice: Notice) => void;
  onDelete: (notice: Notice) => void;
  /** Go to the New notice tab. */
  onNew: () => void;
}

/**
 * The Active tab: every open notice on one line, latest update first, with a
 * search and filters. One row is open at a time; it holds the thread and every
 * action (the same NoticeItem the history uses). What is listed, matched and
 * open is decided in noticeTabs.ts.
 */
export default function ActiveNotices({ notices, now, busy, act, onClose, onDelete, onNew }: ActiveNoticesProps) {
  const [filter, setFilter] = useState<ActiveFilter>(NO_ACTIVE_FILTER);
  const [openId, setOpenId] = useState<string | null>(null);

  if (notices.length === 0) {
    return (
      <div className={styles.empty}>
        <strong>No open notices.</strong>
        Nothing is posted on the status page right now. Resolved notices are under Resolved &amp; history.
        <div><button type="button" className={`btn btn-primary ${styles.button}`} onClick={onNew}>New notice</button></div>
      </div>
    );
  }

  const listed = notices.filter((notice) => matchesActiveFilter(notice, filter));
  const filtered = hasActiveFilter(filter);
  const choices = activeFilterChoices(notices, filter);
  const open = openRowId(openId, listed);

  return (
    <>
      <div className={styles.filters}>
        <label className={styles.search}>
          Search open notices
          <input
            type="search"
            className={`form-control ${styles.control}`}
            value={filter.q}
            maxLength={100}
            autoComplete="off"
            onChange={(event) => setFilter({ ...filter, q: event.target.value })}
          />
        </label>
        <div className={styles.chips} role="group" aria-label="Filter by service">
          <span className={styles.chipsLabel}>Service</span>
          {choices.services.map(({ service, count }) => (
            <button key={service} type="button" className={styles.chip} aria-pressed={filter.service === service} onClick={() => setFilter({ ...filter, service })}>
              {filter.service === service && <span aria-hidden="true">✓ </span>}
              {service === "" ? "All" : service} <span className={styles.chipCount}>{count}</span>
            </button>
          ))}
        </div>
        <div className={styles.chips} role="group" aria-label="Filter by category">
          <span className={styles.chipsLabel}>Category</span>
          {choices.categories.map(({ category, count }) => (
            <button
              key={category}
              type="button"
              className={styles.chip}
              aria-pressed={filter.categories.includes(category)}
              onClick={() => setFilter({ ...filter, categories: toggleCategory(filter.categories, category) })}
            >
              {filter.categories.includes(category) && <span aria-hidden="true">✓ </span>}
              {NOTICE_CATEGORY_LABELS[category]} <span className={styles.chipCount}>{count}</span>
            </button>
          ))}
        </div>
      </div>

      <div className={styles.countLine}>
        <span role="status" aria-live="polite">{activeCountLabel(listed.length, notices.length, filtered)}</span>
        {filtered && <button type="button" className={`btn btn-sm btn-link ${styles.button}`} onClick={() => setFilter(NO_ACTIVE_FILTER)}>Clear filters</button>}
        <button type="button" className={`btn btn-sm btn-link ms-auto ${styles.button}`} onClick={onNew}>New notice</button>
      </div>

      {listed.length === 0 ? (
        <div className={styles.empty}>
          <strong>No open notices match these filters.</strong>
          {notices.length === 1 ? "1 open notice is" : `${notices.length} open notices are`} hidden by the search or filters.
          <div><button type="button" className={`btn btn-outline-secondary ${styles.button}`} onClick={() => setFilter(NO_ACTIVE_FILTER)}>Clear filters</button></div>
        </div>
      ) : (
        <ul className={styles.rows}>
          {listed.map((notice) => (
            <ActiveRow
              key={notice.id}
              notice={notice}
              now={now}
              open={open === notice.id}
              busy={busy}
              act={act}
              onToggle={() => setOpenId(toggleRow(open, notice.id))}
              onClose={onClose}
              onDelete={onDelete}
            />
          ))}
        </ul>
      )}
    </>
  );
}
