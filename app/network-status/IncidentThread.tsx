"use client";

import { useId } from "react";
import { earlierUpdatesLabel, visibleThreadUpdates, type StatusCardThread } from "@/lib/network-status";
import LocalTime from "@/components/network-status/LocalTime";
import styles from "./network-status.module.css";

interface IncidentThreadProps {
  thread: StatusCardThread;
  /** Whether the visitor asked to see every update. Kept by the page, per incident, so a refresh never resets it. */
  expanded: boolean;
  onToggle: () => void;
}

/**
 * A staff-written incident: its first message, then its updates underneath on a
 * timeline (oldest to newest). Which message is an update and which closes the
 * incident is decided by noticeThread (lib/status-notices.ts), not here.
 *
 * Only divs and lists on purpose: the site styles every <section> as a
 * full-screen snap section.
 */
export default function IncidentThread({ thread, expanded, onToggle }: IncidentThreadProps) {
  const listId = useId();
  const { hidden, shown } = visibleThreadUpdates(thread, expanded);
  // Position in the whole list, so a row keeps its identity when earlier ones are shown.
  const offset = thread.updates.length - shown.length;

  return (
    <>
      <div className={styles.entry}>
        <span className={styles.entryTime}><LocalTime iso={thread.opening.at} /></span>
        <p className={styles.entryText}>{thread.opening.text}</p>
      </div>

      {/* Stays in place as a toggle, so keyboard focus is never lost when the list grows. */}
      {hidden > 0 && (
        <button type="button" className={styles.more} aria-expanded={expanded} aria-controls={listId} onClick={onToggle}>
          {expanded ? "Hide earlier updates" : earlierUpdatesLabel(hidden)}
        </button>
      )}

      {shown.length > 0 && (
        <ol id={listId} className={styles.thread} aria-label="Updates on this incident">
          {shown.map((update, i) => {
            const resolved = update.label === "RESOLVED";
            const marker = resolved ? styles.updateResolved : i === shown.length - 1 ? styles.updateLatest : "";
            return (
              <li className={`${styles.update} ${marker}`} key={offset + i}>
                <div className={styles.updateRow}>
                  <span className={`${styles.updateBadge} ${resolved ? styles.updateBadgeResolved : ""}`}>{update.label}</span>
                  <span className={styles.updateTime}><LocalTime iso={update.at} /></span>
                </div>
                <p className={styles.entryText}>{update.text}</p>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}
