"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/admin/ToastProvider";
import { useConfirm } from "@/components/admin/ConfirmProvider";
import { fetchWithRefresh } from "@/lib/fetch-with-refresh";
import { parseStoredNotices, type Notice } from "@/lib/status-notices";
import ActiveNotices from "./ActiveNotices";
import ClosingMessageModal from "./ClosingMessageModal";
import NoticeForm from "./NoticeForm";
import type { NoticeAct } from "./NoticeItem";
import NoticeTabList, { noticePanelId, noticeTabId } from "./NoticeTabList";
import UpdateHistory from "./UpdateHistory";
import { sendNotice } from "./noticeClient";
import { activeNotices, type NoticeTab } from "./noticeTabs";
import { useNoticeTab } from "./useNoticeTab";
import styles from "./NoticeTabs.module.css";

type Load =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; notices: Notice[]; services: string[]; now: number; stale: "saved" | "background" | null };

const REFRESH_MS = 60_000;
const FOCUS_THROTTLE_MS = 5_000;

async function fetchNotices(): Promise<Load> {
  try {
    const res = await fetchWithRefresh("/api/status-notices");
    if (!res.ok) return { state: "error" };
    const json: unknown = await res.json();
    const body = typeof json === "object" && json !== null ? (json as { data?: unknown; services?: unknown }) : {};
    const services = Array.isArray(body.services) ? body.services.filter((s): s is string => typeof s === "string") : [];
    return { state: "ready", notices: parseStoredNotices(body.data), services, now: Date.now(), stale: null };
  } catch {
    return { state: "error" };
  }
}

/**
 * Admin → Network Status Updates: post, add updates to, close, reopen and delete the
 * staff-written notices shown on the public status page, on three tabs that never
 * mix: New notice (the form), Active (the open notices, one line each) and
 * Resolved & history (everything ever posted; closed notices are reopened or
 * deleted from there). The tab is kept in the address (?tab=…). Must be rendered
 * inside AdminLayout (for toasts).
 */
export default function StatusNoticesManager() {
  const toast = useToast();
  const confirm = useConfirm();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState<Notice | null>(null);
  const [tab, selectTab] = useNoticeTab();
  // Counts the changes saved from this screen, so the history reads again after each one.
  const [version, setVersion] = useState(0);
  // The history loads when its tab is first opened, then keeps its page and filters while other tabs are used.
  const [historyOpened, setHistoryOpened] = useState(false);
  if (tab === "history" && !historyOpened) setHistoryOpened(true);

  // When what had focus is about to leave the page (the form after posting, a row
  // after it is resolved or deleted), focus goes to the tab it now belongs under.
  // Done after the page has redrawn and the dialog has closed, so nothing takes it back.
  const focusTabNext = useRef<NoticeTab | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const focusTab = (next: NoticeTab) => {
    focusTabNext.current = next;
    setFocusTick((n) => n + 1);
  };
  useEffect(() => {
    if (focusTabNext.current === null || closing !== null) return;
    document.getElementById(noticeTabId(focusTabNext.current))?.focus();
    focusTabNext.current = null;
  }, [focusTick, closing, tab]);

  // A list already on screen is never thrown away by a failed refresh: it is kept
  // and marked stale ("saved" = a change went through but could not be re-read).
  const reload = useCallback(async (reason: "saved" | "background") => {
    const next = await fetchNotices();
    setLoad((previous) =>
      next.state === "ready" || previous.state !== "ready" ? next
      : { ...previous, stale: previous.stale === "saved" ? "saved" : reason },
    );
  }, []);

  // Load now, then again every minute and when the window gets focus, so the list
  // and the phase badges ("Overdue") do not go out of date on a screen left open.
  useEffect(() => {
    let cancelled = false;
    let lastAt = Date.now();
    const refresh = () => {
      lastAt = Date.now();
      void fetchNotices().then((next) => {
        if (cancelled) return;
        setLoad((previous) =>
          next.state === "ready" || previous.state !== "ready" ? next
          : { ...previous, stale: previous.stale ?? "background" },
        );
      });
    };
    const onFocus = () => { if (!document.hidden && Date.now() - lastAt > FOCUS_THROTTLE_MS) refresh(); };
    refresh();
    const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, []);

  const act: NoticeAct = useCallback(async (method, path, body, done) => {
    setBusy(true);
    const result = await sendNotice(method, path, body);
    if (result.ok) {
      toast.success(done);
      setVersion((n) => n + 1);
      await reload("saved");
    } else {
      toast.error(result.message);
    }
    setBusy(false);
    return result;
  }, [reload, toast]);

  const remove = async (notice: Notice) => {
    const yes = await confirm({
      title: "Delete this update?",
      message: "Visitors will no longer see it, including its updates. This cannot be undone.",
      confirmText: "Delete",
      variant: "danger",
    });
    if (!yes) return;
    const result = await act("DELETE", `/api/status-notices/${encodeURIComponent(notice.id)}`, undefined, "Update deleted.");
    // On the Active tab the row is gone. The history looks after its own focus.
    if (result.ok && tab === "active") focusTab("active");
  };

  const ready = load.state === "ready" ? load : null;
  const current = ready === null ? [] : activeNotices(ready.notices, ready.now);

  // The form and the Active list come from one request, so they share its loading and failed states.
  const listState =
    load.state === "loading" ? (
      <div className="d-flex align-items-center gap-2 text-muted py-4" role="status">
        <span className="spinner-border spinner-border-sm" aria-hidden="true" />
        Loading updates…
      </div>
    ) : load.state === "error" ? (
      <div className="alert alert-danger d-flex flex-wrap align-items-center gap-3" role="alert">
        <span>The updates could not be loaded.</span>
        <button type="button" className={`btn btn-sm btn-outline-danger ${styles.button}`} onClick={() => { setLoad({ state: "loading" }); void reload("background"); }}>Try again</button>
      </div>
    ) : null;

  const stale = ready !== null && ready.stale !== null && (
    <div className="alert alert-warning d-flex flex-wrap align-items-center gap-3" role="alert">
      <span>
        {ready.stale === "saved"
          ? "Saved, but the list could not be refreshed. Reload the page."
          : "The list could not be refreshed, so it may be out of date."}
      </span>
      <button type="button" className={`btn btn-sm btn-outline-secondary ${styles.button}`} disabled={busy} onClick={() => void reload("background")}>Try again</button>
    </div>
  );

  const panel = (name: NoticeTab) => ({ role: "tabpanel", id: noticePanelId(name), "aria-labelledby": noticeTabId(name), hidden: tab !== name, tabIndex: 0, className: styles.panel }) as const;

  return (
    <div>
      <NoticeTabList selected={tab} activeCount={ready === null ? null : current.length} onSelect={selectTab} />

      {/* Kept in the page while another tab shows, so a half-written notice is never lost. */}
      <div {...panel("new")}>
        {listState}
        {ready !== null && (
          <div className={styles.panelNarrow}>
            {stale}
            <NoticeForm
              services={ready.services}
              busy={busy}
              onPost={async (body) => {
                const posted = (await act("POST", "/api/status-notices", body, "Update posted.")).ok;
                if (posted) {
                  selectTab("active");
                  focusTab("active");
                }
                return posted;
              }}
            />
            {ready.services.length === 0 && (
              <p className="small text-muted mt-2 mb-0">
                No services are listed yet. They come from the status feed, plus any extra services set under Content → Navbar → Network Status Indicator.
              </p>
            )}
          </div>
        )}
      </div>

      <div {...panel("active")}>
        {listState}
        {ready !== null && (
          <>
            {stale}
            <ActiveNotices
              notices={current}
              now={ready.now}
              busy={busy}
              act={act}
              onClose={setClosing}
              onDelete={(n) => void remove(n)}
              onNew={() => selectTab("new")}
            />
          </>
        )}
      </div>

      <div {...panel("history")}>
        {historyOpened && (
          <>
            <p className={styles.note}>
              Visitors see a resolved notice for a set number of days (Content → Navbar → Network Status Indicator). Every resolved notice
              stays listed here. Open one to read its timeline, reopen it or delete it.
            </p>
            <UpdateHistory
              variant="resolved"
              visible={tab === "history"}
              version={version}
              actions={{ busy, act, onClose: setClosing, onDelete: (n) => void remove(n) }}
            />
          </>
        )}
      </div>

      {closing !== null && (
        <ClosingMessageModal
          category={closing.category}
          busy={busy}
          onCancel={() => setClosing(null)}
          onConfirm={async (message) => {
            const result = await act(
              "PATCH",
              `/api/status-notices/${encodeURIComponent(closing.id)}`,
              { status: "resolved", message },
              closing.category === "maintenance" ? "Maintenance marked completed." : "Marked resolved.",
            );
            if (!result.ok) return;
            setClosing(null);
            if (tab === "active") focusTab("active");
          }}
        />
      )}
    </div>
  );
}
