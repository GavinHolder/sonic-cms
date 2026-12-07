"use client";

import { useId } from "react";
import { updateCountLabel } from "@/lib/network-status";
import { NOTICE_CATEGORY_LABELS, type Notice, type NoticeCategory } from "@/lib/status-notices";
import { durationLabel } from "@/lib/status-history";
import type { HistoryNoticeRow } from "@/lib/status-history-server";
import { formatLocalTime } from "@/components/network-status/LocalTime";
import CategoryStat from "./CategoryStat";
import NoticeItem, { type NoticeAct } from "./NoticeItem";
import type { TimelineAnswer } from "./historyClient";
import styles from "./UpdateHistory.module.css";
import rowStyles from "./NoticeTabs.module.css";

const TAG_CLASS: Record<NoticeCategory, string> = { outage: styles.tagOutage, maintenance: styles.tagMaintenance, info: styles.tagInfo };

export type Timeline = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; timeline: TimelineAnswer };

/** "full": the update history, everything ever posted. "resolved": the Resolved & history tab, one compact line per ended notice. */
export type HistoryVariant = "full" | "resolved";

/** What makes the opened timelines editable: the same handlers the Active tab gives its notices. */
export interface HistoryActions {
  busy: boolean;
  act: NoticeAct;
  onClose: (notice: Notice) => void;
  onDelete: (notice: Notice) => void;
}

// Without `actions` the history only reads: the thread is drawn read-only, so nothing can call these.
const noAct: NoticeAct = async () => ({ ok: false, message: "" });
const nothing = () => undefined;

interface RowProps {
  row: HistoryNoticeRow;
  now: number;
  timeline: Timeline | undefined;
  actions: HistoryActions | undefined;
  variant: HistoryVariant;
  onToggle: () => void;
}

/** "Resolved after 2 h 5 min" / "Completed after 45 min"; null while the notice is still current. */
function endedLabel(row: HistoryNoticeRow): string | null {
  if (!row.ended || row.resolvedAfterMinutes === null) return null;
  return `${row.category === "maintenance" ? "Completed" : "Resolved"} after ${durationLabel(row.resolvedAfterMinutes)}`;
}

/** The opened timeline of a row: the same thread and actions in both variants. */
function TimelineBody({ timeline, now, actions }: Pick<RowProps, "timeline" | "now" | "actions">) {
  if (timeline === undefined) return null;
  if (timeline.state === "loading") {
    return (
      <div className="d-flex align-items-center gap-2 text-muted small py-2" role="status">
        <span className="spinner-border spinner-border-sm" aria-hidden="true" />
        Loading the timeline…
      </div>
    );
  }
  if (timeline.state === "error") return <div className="text-danger small py-2" role="alert">{timeline.message}</div>;
  const { notice, deleted, deletedAt } = timeline.timeline;
  return (
    <>
      {deleted && (
        <p className="small text-muted mb-2">
          Removed{deletedAt !== null ? ` on ${formatLocalTime(deletedAt, "full")}` : ""}. Visitors no longer see
          this update; it is kept here as a record.
        </p>
      )}
      {/* The same thread the Active tab shows (NoticeItem); its actions only when given, and never on a removed notice. */}
      <ul className="list-unstyled mb-0">
        <NoticeItem
          notice={notice}
          now={now}
          busy={actions?.busy ?? false}
          act={actions?.act ?? noAct}
          onClose={actions?.onClose ?? nothing}
          onDelete={actions?.onDelete ?? nothing}
          readOnly={actions === undefined || deleted}
        />
      </ul>
    </>
  );
}

/**
 * One notice in the history: when, what, how it ended, who posted it; its full
 * timeline opens underneath. "resolved" draws it as one compact line that is
 * itself the button (the rows of the Active tab); "full" keeps the record layout.
 */
export default function HistoryRow({ row, now, timeline, actions, variant, onToggle }: RowProps) {
  const panelId = useId();
  const open = timeline !== undefined;
  const ended = endedLabel(row);
  const updates = updateCountLabel(row.updateCount);

  if (variant === "resolved") {
    return (
      <li className={rowStyles.row}>
        <button type="button" className={`${rowStyles.rowButton} ${rowStyles.historyButton}`} aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={onToggle}>
          <span className={rowStyles.rowTime}>
            <span className="visually-hidden">Posted </span>
            {formatLocalTime(row.createdAt, "time")}
          </span>
          <CategoryStat category={row.category} />
          <span className={rowStyles.rowMain}>
            <span className={rowStyles.rowTitle}>{row.title}</span>
            <span className={rowStyles.rowType}>{row.typeLabel}</span>
          </span>
          <span className={rowStyles.rowMeta}>
            <span>{updates || "No later updates"}</span>
            <span>{ended ?? "Still open"}</span>
            <span>Posted by {row.postedBy}</span>
          </span>
          <i className={`bi bi-chevron-down ${rowStyles.chevron}`} aria-hidden="true" />
        </button>
        {open && (
          <div className={rowStyles.expanded} id={panelId}>
            <TimelineBody timeline={timeline} now={now} actions={actions} />
          </div>
        )}
      </li>
    );
  }

  return (
    <li className={styles.item}>
      <span className={styles.time}>{formatLocalTime(row.createdAt, "time")}</span>
      <div>
        <h3 className={styles.title}>{row.title}</h3>
        <p className={styles.text}>{row.text}</p>
        <div className={styles.meta}>
          {row.typeLabel} · {updates || "No later updates"} ·{" "}
          {ended ?? <span className={styles.open}>Still open</span>}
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
        <TimelineBody timeline={timeline} now={now} actions={actions} />
      </div>
    </li>
  );
}
