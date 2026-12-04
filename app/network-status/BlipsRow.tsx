"use client";

import { useId, useState } from "react";
import { blipLine, blipsSummary, blipsTitle, blipsToggleLabel, type PublicBlipsRow } from "@/lib/status-history-public";
import styles from "./network-status.module.css";

/**
 * One row of the "Resolved" list for the short interruptions of one service on
 * one day (the admin's roll-up setting): a quiet card with the count, and a
 * button that shows the individual times. Uses the page's own card styles.
 *
 * An article and a list on purpose, never a <section>: the site styles every
 * <section> as a full-screen snap section.
 */
export default function BlipsRow({ row }: { row: PublicBlipsRow }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <article className={styles.card}>
      <header className={styles.cardHead}>
        <h3 className={styles.cardTitle}>{blipsTitle(row)}</h3>
        <p className={styles.threadMeta}>{blipsSummary(row)}</p>
      </header>
      <div className={styles.cardBody}>
        <button type="button" className={styles.more} aria-expanded={open} aria-controls={listId} onClick={() => setOpen((shown) => !shown)}>
          {blipsToggleLabel(row, open)}
        </button>
        <ul id={listId} className={styles.blipList} hidden={!open}>
          {row.items.map((blip, i) => (
            <li key={`${blip.startedAt}-${i}`}>{blipLine(blip)}</li>
          ))}
        </ul>
      </div>
    </article>
  );
}
