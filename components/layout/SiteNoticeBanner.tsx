"use client";

import { useEffect, useRef, useSyncExternalStore, type CSSProperties } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { NETWORK_STATUS_PAGE_PATH } from "@/lib/network-status";
import {
  BANNER_ICON_PATHS,
  BANNER_TONE_COLOURS,
  bannerBreakdown,
  bannerHeadline,
  bannerLook,
  visibleBannerItems,
  type BannerItem,
  type SiteNoticeStyle,
} from "@/lib/site-notices";
import { formatLocalTime } from "@/components/network-status/LocalTime";
import { useNetworkStatus } from "./useNetworkStatus";
import { dismissSiteNotices, useDismissedSiteNotices } from "./siteNoticeDismissals";
import styles from "./SiteNoticeBanner.module.css";

/** The one CSS variable the fixed navbar reads so it sits below the bar. Set only while the bar is on screen. */
const OFFSET_VARIABLE = "--site-notice-offset";

/**
 * True while the navbar's mobile menu is open. The navbar locks page scroll for
 * exactly that time (body overflow: hidden), which is the signal watched here; no
 * navbar code is involved. Any other overlay that locks page scroll counts too.
 */
function subscribeToScrollLock(onChange: () => void): () => void {
  if (typeof MutationObserver === "undefined") return () => undefined;
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { attributes: true, attributeFilter: ["style"] });
  return () => observer.disconnect();
}
const isScrollLocked = () => document.body.style.overflow === "hidden";
const notScrollLocked = () => false;

/** The line under the headline. Times are the visitor's own (this only ever renders in the browser). */
function bodyText(item: BannerItem): string {
  if (item.category === "outage") return `${item.summary} Updated ${formatLocalTime(item.updatedAt, "time")}.`;
  const start = item.scheduledStart === null ? "" : formatLocalTime(item.scheduledStart, "short");
  const end = item.scheduledEnd === null ? "" : formatLocalTime(item.scheduledEnd, "short");
  if (item.phase === "in_progress") return end === "" ? item.summary : `Until ${end}. ${item.summary}`;
  const when = start === "" ? "" : end === "" ? `From ${start}. ` : `${start} to ${end}. `;
  return `${when}${item.summary}`;
}

function Icon({ path, className }: { path: string; className?: string }) {
  return (
    <svg className={`${styles.icon} ${className ?? ""}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
}

/**
 * Site-wide website notice (bar across the top, or popup in the corner).
 * Mounted once for public pages, only while the feature is switched on.
 *
 * LAYOUT CONTRACT: both styles are position: fixed overlays. Nothing here takes
 * part in document flow, so no section, scroll-snap point or existing element
 * changes size. The bar publishes its measured height in --site-notice-offset on
 * <html> while it is on screen; the fixed navbar's `top` reads that variable
 * (0px when unset) and so sits just below the bar. While the navbar's mobile menu
 * is open the bar is taken off screen and the variable removed, so the menu is
 * not pushed down; both come back when the menu closes.
 *
 * `style` is the saved style at page load; each poll's answer carries the current one.
 */
export default function SiteNoticeBanner({ style: initialStyle }: { style: SiteNoticeStyle }) {
  const pathname = usePathname();
  // The status page already shows all of this in full.
  const active = pathname !== NETWORK_STATUS_PAGE_PATH;
  const { status } = useNetworkStatus(active);
  const menuOpen = useSyncExternalStore(subscribeToScrollLock, isScrollLocked, notScrollLocked);
  const style = status?.bannerStyle ?? initialStyle;
  const dismissed = useDismissedSiteNotices();
  const barRef = useRef<HTMLDivElement>(null);

  const items = active && status ? visibleBannerItems(status.banner, dismissed) : [];
  const showBar = style === "bar" && items.length > 0 && !menuOpen;

  useEffect(() => {
    const bar = barRef.current;
    if (!showBar || !bar) return;
    const root = document.documentElement;
    // The bar's height is not animated (only its opacity), so this is its final size.
    const publish = () => root.style.setProperty(OFFSET_VARIABLE, `${Math.round(bar.getBoundingClientRect().height)}px`);
    publish();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    observer?.observe(bar);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(OFFSET_VARIABLE);
    };
  }, [showBar]);

  if (items.length === 0 || (style === "bar" && !showBar)) return null;

  const first = items[0];
  const look = bannerLook(first);
  const combined = items.length > 1;
  const headline = combined ? `${items.length} network notices` : bannerHeadline(first);
  const body = combined ? `${bannerBreakdown(items)}.` : bodyText(first);
  const tone = { "--sn-tone": BANNER_TONE_COLOURS[look.tone] } as CSSProperties;
  const dismiss = (
    <button type="button" className={styles.dismiss} aria-label="Dismiss this notice" onClick={() => dismissSiteNotices(items)}>
      <Icon path="M6 6l12 12M18 6L6 18" />
    </button>
  );

  if (style === "bar") {
    return (
      <div ref={barRef} className={styles.bar} style={tone} role="status" data-site-notice="bar">
        <Icon path={BANNER_ICON_PATHS[look.icon]} />
        <p className={styles.barText}><strong>{headline}.</strong> {body}</p>
        <Link href={NETWORK_STATUS_PAGE_PATH} className={styles.barLink}>View details</Link>
        {dismiss}
      </div>
    );
  }

  return (
    <div className={styles.popup} style={tone} role="status" data-site-notice="popup">
      <Icon path={BANNER_ICON_PATHS[look.icon]} className={styles.popupIcon} />
      <div className={styles.popupText}>
        <strong className={styles.popupTitle}>{headline}</strong>
        <p className={styles.popupBody}>{body}</p>
        <Link href={NETWORK_STATUS_PAGE_PATH} className={styles.popupLink}>View details</Link>
      </div>
      {dismiss}
    </div>
  );
}
