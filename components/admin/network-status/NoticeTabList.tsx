"use client";

import { useRef, type KeyboardEvent } from "react";
import { NOTICE_TABS, tabAfterKey, tabLabel, type NoticeTab } from "./noticeTabs";
import styles from "./NoticeTabs.module.css";

export const noticeTabId = (tab: NoticeTab) => `notice-tab-${tab}`;
export const noticePanelId = (tab: NoticeTab) => `notice-panel-${tab}`;

interface NoticeTabListProps {
  selected: NoticeTab;
  /** Open notices, or null while the list has not loaded. */
  activeCount: number | null;
  onSelect: (tab: NoticeTab) => void;
}

/**
 * The three tabs of Admin → Network Status Updates. Left/Right move between
 * them (wrapping), Home/End jump to the first/last, and the tab moved to is
 * selected straight away; only the selected tab is in the Tab order.
 */
export default function NoticeTabList({ selected, activeCount, onSelect }: NoticeTabListProps) {
  const buttons = useRef<Partial<Record<NoticeTab, HTMLButtonElement | null>>>({});

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = tabAfterKey(selected, event.key);
    if (next === null) return;
    event.preventDefault();
    onSelect(next);
    buttons.current[next]?.focus();
  };

  return (
    <div className={styles.tabs} role="tablist" aria-label="Network status sections">
      {NOTICE_TABS.map((tab) => {
        const { name, count } = tabLabel(tab, activeCount);
        return (
          <button
            key={tab}
            ref={(element) => { buttons.current[tab] = element; }}
            type="button"
            role="tab"
            id={noticeTabId(tab)}
            className={styles.tab}
            aria-selected={tab === selected}
            aria-controls={noticePanelId(tab)}
            tabIndex={tab === selected ? 0 : -1}
            onClick={() => onSelect(tab)}
            onKeyDown={onKeyDown}
          >
            {name}
            {count !== null && <span className={styles.tabCount}> ({count})<span className="visually-hidden"> open</span></span>}
          </button>
        );
      })}
    </div>
  );
}
