"use client";

import { maintenanceWindow, maintenanceWindowText } from "@/lib/maintenance-window";
import { useMinuteNow } from "./useMinuteNow";
import styles from "./notice-card-header.module.css";

interface MaintenanceBandProps {
  start: string | null;
  end: string | null;
  /** True once the notice is closed or shown as completed: no countdown, no progress. */
  ended: boolean;
  /** What the server worked out (under way or late), used until the browser's clock is read. */
  underWay: boolean;
}

/**
 * The band between a maintenance card's header and its messages: the date, the
 * start and end in large type, how long it lasts and a live countdown. All the
 * arithmetic and wording is in lib/maintenance-window.ts.
 *
 * Everything that depends on the viewer's clock or time zone is blank on the
 * server and during hydration, so the two never disagree. Its space is
 * reserved: the date block, one line of times, the duration line, the pill's
 * height, and the progress track of work the server says is under way. What can
 * still move once the clock is read: the pill takes its width, a long range may
 * wrap on a narrow card, and the track goes away if the work is past its end.
 *
 * A div on purpose: the site styles every <section> as a full-screen snap section.
 */
export default function MaintenanceBand({ start, end, ended, underWay }: MaintenanceBandProps) {
  const now = useMinuteNow();
  const live = now === null ? null : maintenanceWindow({ start, end, now, status: ended ? "ended" : "open" });
  const text = now === null ? null : maintenanceWindowText(start, end, now);
  const amber = live === null ? underWay : live.phase === "active" || live.phase === "overdue";
  const tone = ended ? styles.winDone : amber ? styles.winActive : styles.winSched;
  // Before the clock is read: the track of work the server says is under way, empty and with no value yet.
  const percent = live === null ? null : live.percent;
  const track = live === null ? !ended && underWay && start !== null && end !== null : percent !== null;
  return (
    <div className={`${styles.win} ${tone}`}>
      <div className={styles.cal} aria-hidden="true">
        <b className={styles.calMonth}>{text?.month}</b>
        <span className={styles.calDay}>{text?.day}</span>
      </div>
      <p className={styles.when}>
        <strong className={styles.whenRange}>
          {text !== null && (
            <>
              {text.lead}
              {text.start !== null && start !== null && <time dateTime={start}>{text.start}</time>}
              {text.start !== null && text.end !== null && " to "}
              {text.end !== null && end !== null && <time dateTime={end}>{text.end}</time>}
            </>
          )}
        </strong>
        <span className={styles.whenMeta}>{live?.durationLabel}</span>
      </p>
      {!ended && <span className={styles.countdown}>{live?.label}</span>}
      {track && (
        <div
          className={styles.prog}
          role="progressbar"
          aria-label="Maintenance window progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
          aria-valuetext={percent !== null ? `${percent}% of the window has passed` : undefined}
        >
          <i className={styles.progFill} style={{ transform: `scaleX(${(percent ?? 0) / 100})` }} />
        </div>
      )}
    </div>
  );
}
