"use client";

import type { CSSProperties } from "react";
import Link from "next/link";
import {
  NETWORK_STATUS_PAGE_PATH,
  STATUS_META,
  STATUS_SYMBOL_PATHS,
  STATUS_TONE_COLOURS,
  type StatusButtonStyle,
} from "@/lib/network-status";
import { useNetworkStatus } from "./useNetworkStatus";
import styles from "./NetworkStatusButton.module.css";

const REFRESH_SECONDS = 60;

const STYLE_CLASS: Record<StatusButtonStyle, string> = {
  tag: styles.tag,
  pill: styles.pill,
  icon: styles.round,
};

const LOGO_DOCK_CLASS: Record<StatusButtonStyle, string> = {
  tag: styles.logoDockTag,
  pill: styles.logoDockPill,
  icon: styles.logoDockIcon,
};

/**
 * Class for the navbar's logo wrapper while the status button is shown. On phones
 * it keeps the logo at the left (instead of centred over the hero) and leaves room
 * for the button; it does nothing on wider screens. See the .logoDock rules.
 */
export function statusLogoDockClass(style: StatusButtonStyle): string {
  return `${styles.logoDock} ${LOGO_DOCK_CLASS[style]}`;
}

interface NetworkStatusButtonProps {
  style: StatusButtonStyle;
  /**
   * Tone of the bar behind the button when the navbar knows it for certain
   * (colour-matched navbar). Omit to follow the site theme via CSS.
   */
  barTone?: "light" | "dark";
}

/**
 * Navbar network status button. Mount it only when the feature is enabled:
 * it starts polling our own proxy on mount. While loading, or if the check
 * fails, it shows the neutral "Status unavailable" look at the same size, so
 * there is no layout shift and never a false green. Always opens our own status page.
 */
export default function NetworkStatusButton({ style, barTone }: NetworkStatusButtonProps) {
  const { status, isLoading, isError } = useNetworkStatus(true, REFRESH_SECONDS);

  const state = isLoading || isError || !status ? "unknown" : status.state;
  const meta = STATUS_META[state];
  const colours = STATUS_TONE_COLOURS[meta.tone];
  const description = isLoading ? "Checking network status" : `Network status: ${meta.label}`;

  const colourVars = {
    "--ns-on-light": colours.onLight,
    "--ns-on-dark": colours.onDark,
  } as CSSProperties;

  return (
    <Link
      href={NETWORK_STATUS_PAGE_PATH}
      className={`${styles.btn} ${STYLE_CLASS[style]}`}
      style={colourVars}
      data-bar-tone={barTone}
      data-state={state}
      aria-label={description}
      title={isLoading ? "Checking network status" : meta.label}
    >
      <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d={STATUS_SYMBOL_PATHS[meta.symbol]} />
      </svg>
      {style === "tag" && <span className={styles.label}>Status</span>}
      {style === "pill" && <span className={styles.label}>{meta.shortLabel}</span>}
    </Link>
  );
}
