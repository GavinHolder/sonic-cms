"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/components/admin/ToastProvider";
import { useConfirm } from "@/components/admin/ConfirmProvider";
import { fetchWithRefresh } from "@/lib/fetch-with-refresh";
import { maintenancePhase, parseStoredNotices, type Notice } from "@/lib/status-notices";
import ClosingMessageModal from "./ClosingMessageModal";
import NoticeForm from "./NoticeForm";
import NoticeItem, { type NoticeAct } from "./NoticeItem";
import { sendNotice } from "./noticeClient";

type Load =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; notices: Notice[]; services: string[]; now: number };

async function fetchNotices(): Promise<Load> {
  try {
    const res = await fetchWithRefresh("/api/status-notices");
    if (!res.ok) return { state: "error" };
    const json: unknown = await res.json();
    const body = typeof json === "object" && json !== null ? (json as { data?: unknown; services?: unknown }) : {};
    const services = Array.isArray(body.services) ? body.services.filter((s): s is string => typeof s === "string") : [];
    return { state: "ready", notices: parseStoredNotices(body.data), services, now: Date.now() };
  } catch {
    return { state: "error" };
  }
}

/**
 * Admin → Network Status Updates: post, follow up, close, reopen and delete the
 * staff-written notices shown on the public status page. Must be rendered inside
 * AdminLayout (for toasts).
 */
export default function StatusNoticesManager() {
  const toast = useToast();
  const confirm = useConfirm();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState<Notice | null>(null);

  const reload = useCallback(async () => { setLoad(await fetchNotices()); }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchNotices().then((next) => { if (!cancelled) setLoad(next); });
    return () => { cancelled = true; };
  }, []);

  const act: NoticeAct = useCallback(async (method, path, body, done) => {
    setBusy(true);
    const result = await sendNotice(method, path, body);
    if (result.ok) {
      toast.success(done);
      await reload();
    } else {
      toast.error(result.message);
    }
    setBusy(false);
    return result;
  }, [reload, toast]);

  const remove = async (notice: Notice) => {
    const yes = await confirm({
      title: "Delete this update?",
      message: "Visitors will no longer see it, including its follow-ups. This cannot be undone.",
      confirmText: "Delete",
      variant: "danger",
    });
    if (yes) await act("DELETE", `/api/status-notices/${encodeURIComponent(notice.id)}`, undefined, "Update deleted.");
  };

  if (load.state === "loading") {
    return (
      <div className="d-flex align-items-center gap-2 text-muted py-4" role="status">
        <span className="spinner-border spinner-border-sm" aria-hidden="true" />
        Loading updates…
      </div>
    );
  }

  if (load.state === "error") {
    return (
      <div className="alert alert-danger d-flex flex-wrap align-items-center gap-3" role="alert">
        <span>The updates could not be loaded. Nothing has been changed.</span>
        <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => { setLoad({ state: "loading" }); void reload(); }}>Try again</button>
      </div>
    );
  }

  const { notices, services, now } = load;
  const isCurrent = (n: Notice) => n.status === "open" && !(n.category === "maintenance" && maintenancePhase(n, now) === "completed");
  const current = notices.filter(isCurrent);
  const past = notices.filter((n) => !isCurrent(n));
  const item = (notice: Notice) => (
    <NoticeItem key={notice.id} notice={notice} now={now} busy={busy} act={act} onClose={setClosing} onDelete={(n) => void remove(n)} />
  );

  return (
    <div className="row g-4">
      <div className="col-12 col-xl-5">
        <NoticeForm
          services={services}
          busy={busy}
          onPost={async (body) => (await act("POST", "/api/status-notices", body, "Update posted.")).ok}
        />
        {services.length === 0 && (
          <p className="small text-muted mt-2 mb-0">
            No services are listed yet. They come from the status feed, plus any extra services set under Content → Navbar → Network Status Indicator.
          </p>
        )}
      </div>

      <div className="col-12 col-xl-7">
        <h2 className="h6">Open ({current.length})</h2>
        {current.length === 0 ? (
          <p className="text-muted">{notices.length === 0 ? "No updates posted yet." : "No open updates."}</p>
        ) : (
          <ul className="list-unstyled mb-4">{current.map(item)}</ul>
        )}

        {past.length > 0 && (
          <>
            <h2 className="h6 mt-4">Resolved ({past.length})</h2>
            <p className="small text-muted">Visitors see resolved updates for 30 days.</p>
            <ul className="list-unstyled mb-0">{past.map(item)}</ul>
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
            if (result.ok) setClosing(null);
          }}
        />
      )}
    </div>
  );
}
