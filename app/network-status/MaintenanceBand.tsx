"use client";

import { maintenanceWindow, maintenanceWindowText } from "@/lib/maintenance-window";
import { useMinuteNow } from "./useMinuteNow";
import styles from "./network-status.module.css";

interface MaintenanceBandProps {
  start: string | null;
  end: string | null;
  /** True once the notice is closed or shown as completed: no countdown, no progress. */
  ended: boolean;
  /** What the server worked out, used for the band's colour until the browser's clock is read. */
  underWay: boolean;
}

/**
 * The band between a maintenance card's header and its messages: the date, the
 * start and end in large type, how long it lasts and a live countdown. All the
 * arithmetic and wording is in lib/maintenance-window.ts.
 *
 * Everything that depends on the viewer's clock or time zone is blank on the
 * server and during hydration, in space that is already reserved, so nothing
 * moves and the two never disagree.
 *
 * A div on purpose: the site styles every <section> as a full-screen snap section.
 */
export default function MaintenanceBand({ start, end, ended, underWay }: MaintenanceBandProps) {
  const now = useMinuteNow();
  const status = ended ? "ended" : "open";
  const live = now === null ? null : maintenanceWindow({ start, end, now, status });
  const text = now === null ? null : maintenanceWindowText(start, end, now);
  const amber = live === null ? underWay : live.phase === "active" || live.phase === "overdue";
  const tone = ended ? styles.winDone : amber ? styles.winActive : styles.winSched;
  return (
    <div className={`${styles.win} ${tone}`}>
      <div className={styles.cal} aria-hidden="true">
        <b className={styles.calMonth}>{text?.month}</b>
        <span className={styles.calDay}>{text?.day}</span>
      </div>
      <p className={styles.when}>
        <strong className={styles.whenRange}>{text?.range}</strong>
        <span className={styles.whenMeta}>{live?.durationLabel}</span>
      </p>
      {!ended && <span className={styles.countdown}>{live?.label}</span>}
      {live !== null && live.percent !== null && (
        <div
          className={styles.prog}
          role="progressbar"
          aria-label="Maintenance window progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={live.percent}
          aria-valuetext={`${live.percent}% of the window has passed`}
        >
          <i className={styles.progFill} style={{ transform: `scaleX(${live.percent / 100})` }} />
        </div>
      )}
    </div>
  );
}
