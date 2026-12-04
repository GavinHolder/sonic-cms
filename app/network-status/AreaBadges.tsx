"use client";

import { useId, useState } from "react";
import { AREA_BADGES_SHOWN, type AreaBadge } from "@/lib/status-notices";
import page from "./network-status.module.css";
import styles from "./notice-card-header.module.css";

/** A map pin for an area, a mast for a wireless tower: the shape differs, so colour is never the only cue. */
function BadgeIcon({ kind }: { kind: AreaBadge["kind"] }) {
  return (
    <svg className={`${page.icon} ${styles.areaIcon}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {kind === "tower" ? (
        <path d="M12 9v12M8 21l4-12 4 12M7 5a7 7 0 0 1 10 0M9.500 7.500a3.500 3.500 0 0 1 5 0" />
      ) : (
        <>
          <path d="M12 21s7-6.200 7-11a7 7 0 0 0-14 0c0 4.800 7 11 7 11z" />
          <circle cx="12" cy="10" r="2.500" />
        </>
      )}
    </svg>
  );
}

const KIND_CLASS: Record<AreaBadge["kind"], string> = {
  area: "",
  tower: styles.areaTower,
  other: styles.areaOther,
};

/**
 * The places an incident is about, as badges at the top right of its card:
 * filled for an area, outlined for a wireless tower. The first three show;
 * "+N more" opens the rest in place. A name from the coverage map is cut to one
 * line (its title holds all of it); free text written by staff wraps and shows
 * in full. Nothing is drawn when there are no places.
 */
export default function AreaBadges({ badges }: { badges: AreaBadge[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (badges.length === 0) return null;
  const hidden = Math.max(0, badges.length - AREA_BADGES_SHOWN);
  const shown = open ? badges : badges.slice(0, AREA_BADGES_SHOWN);
  return (
    // role="list": a list with list-style none is not announced as a list by every screen reader.
    <ul className={styles.areas} id={listId} role="list" aria-label="Areas affected">
      {shown.map((badge, i) => (
        <li
          className={`${styles.area} ${KIND_CLASS[badge.kind]}`}
          key={`${i}-${badge.kind}-${badge.name}`}
          title={badge.kind === "other" ? undefined : badge.name}
        >
          <BadgeIcon kind={badge.kind} />
          <span className={styles.areaName}>
            {badge.kind === "tower" && <span className={styles.srOnly}>Tower: </span>}
            {badge.name}
          </span>
        </li>
      ))}
      {hidden > 0 && (
        <li className={styles.areaMoreItem}>
          <button
            type="button"
            className={styles.areaMore}
            aria-expanded={open}
            aria-controls={listId}
            aria-label={open ? "Show fewer areas" : `Show ${hidden} more ${hidden === 1 ? "area" : "areas"}`}
            onClick={() => setOpen((was) => !was)}
          >
            {open ? "Show fewer" : `+${hidden} more`}
          </button>
        </li>
      )}
    </ul>
  );
}
