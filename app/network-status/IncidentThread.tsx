"use client";

import { useId } from "react";
import { earlierUpdatesLabel, threadRows, type StatusCardThread, type ThreadRow } from "@/lib/network-status";
import LocalTime from "@/components/network-status/LocalTime";
import { threadRowMedia } from "@/lib/notice-media-view";
import NoticeMediaStrip from "./NoticeMediaStrip";
import styles from "./network-status.module.css";

interface IncidentThreadProps {
  thread: StatusCardThread;
  /** Whether the visitor asked to see every update. Kept by the page, per incident, so a refresh never resets it. */
  expanded: boolean;
  onToggle: () => void;
}

/**
 * One stretch of the thread, newest first: its updates on a timeline, and the
 * first post (which has no badge) under them when it is part of the stretch.
 */
function Rows({ thread, rows, latest, label }: { thread: StatusCardThread; rows: ThreadRow[]; latest: number | null; label: string }) {
  const updates = rows.filter((row) => row.label !== null);
  const opening = rows.find((row) => row.label === null);
  return (
    <>
      {updates.length > 0 && (
        <ol className={styles.thread} aria-label={label}>
          {updates.map((update) => {
            const resolved = update.label === "RESOLVED";
            const marker = resolved ? styles.updateResolved : update.position === latest ? styles.updateLatest : "";
            return (
              <li className={`${styles.update} ${marker}`} key={update.position}>
                <div className={styles.updateRow}>
                  <span className={`${styles.updateBadge} ${resolved ? styles.updateBadgeResolved : ""}`}>{update.label}</span>
                  <span className={styles.updateTime}><LocalTime iso={update.at} /></span>
                </div>
                <p className={styles.entryText}>{update.text}</p>
                {/* Renders nothing at all for a message without photos. */}
                <NoticeMediaStrip media={threadRowMedia(thread, update.position)} />
              </li>
            );
          })}
        </ol>
      )}
      {opening !== undefined && (
        <div className={styles.entry}>
          <span className={styles.entryTime}><LocalTime iso={opening.at} /></span>
          <p className={styles.entryText}>{opening.text}</p>
          <NoticeMediaStrip media={threadRowMedia(thread, opening.position)} />
        </div>
      )}
    </>
  );
}

/**
 * A staff-written incident, newest first: its latest updates on a timeline at
 * the top, older ones underneath, and its first message last. The order and what
 * shows before "Show N earlier updates" is pressed are decided by threadRows
 * (lib/network-status.ts); which message is an update and which closes the
 * incident by noticeThread (lib/status-notices.ts). Neither is decided here.
 *
 * Only divs and lists on purpose: the site styles every <section> as a
 * full-screen snap section.
 */
export default function IncidentThread({ thread, expanded, onToggle }: IncidentThreadProps) {
  const earlierId = useId();
  const { hidden, shown, earlier } = threadRows(thread, expanded);
  // The newest update carries the "latest" marker (a closing message has its own).
  const latest = thread.updates.length > 0 ? thread.updates.length : null;

  return (
    <>
      <Rows thread={thread} rows={shown} latest={latest} label="Updates on this incident, newest first" />

      {/* Stays in place as a toggle, under the newest updates, so keyboard focus is never lost when the list grows below it. */}
      {hidden > 0 && (
        <>
          <button type="button" className={styles.more} aria-expanded={expanded} aria-controls={earlierId} onClick={onToggle}>
            {expanded ? "Hide earlier updates" : earlierUpdatesLabel(hidden)}
          </button>
          <div id={earlierId} className={styles.earlier} hidden={!expanded}>
            <Rows thread={thread} rows={earlier} latest={null} label="Earlier updates on this incident, newest first" />
          </div>
        </>
      )}
    </>
  );
}
