"use client";

import { useCallback, useSyncExternalStore } from "react";
import { searchForTab, tabFromSearch, type NoticeTab } from "./noticeTabs";

// The address is the only place the selected tab is kept, so a reload and a
// shared link land on the same tab. Changing tab replaces the address instead of
// adding to the browser history, so Back leaves the screen in one step.
// replaceState fires no event of its own, so the listeners are told by hand.
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("popstate", onChange);
  };
}

const currentSearch = () => window.location.search;
// The server does not render the tabs' content (the lists load in the browser), so it starts on the default tab.
const serverSearch = () => "";

/** The tab the address selects (?tab=…), and a way to select another one. */
export function useNoticeTab(): [NoticeTab, (tab: NoticeTab) => void] {
  const tab = tabFromSearch(useSyncExternalStore(subscribe, currentSearch, serverSearch));
  const select = useCallback((next: NoticeTab) => {
    if (tabFromSearch(window.location.search) === next) return;
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${searchForTab(window.location.search, next)}${window.location.hash}`);
    listeners.forEach((listener) => listener());
  }, []);
  return [tab, select];
}
