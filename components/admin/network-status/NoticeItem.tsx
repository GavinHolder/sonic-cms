"use client";

import { useState } from "react";
import {
  MAINTENANCE_PHASE_LABELS,
  MAX_NOTICE_TEXT,
  maintenancePhase,
  noticePlaceRows,
  noticePlaceTitle,
  noticeTypeLabel,
  scheduleProblem,
  type Notice,
} from "@/lib/status-notices";
import { formatLocalTime } from "@/components/network-status/LocalTime";
import { isoToLocalInput, localInputToIso, type NoticeSendResult } from "./noticeClient";

export type NoticeAct = (
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body: unknown,
  done: string,
) => Promise<NoticeSendResult>;

interface NoticeItemProps {
  notice: Notice;
  /** When the list was loaded (ms); decides the maintenance phase shown. */
  now: number;
  busy: boolean;
  act: NoticeAct;
  onClose: (notice: Notice) => void;
  onDelete: (notice: Notice) => void;
}

type Mode = { kind: "none" } | { kind: "follow" } | { kind: "times" } | { kind: "entry"; entryId: string };

const PHASE_BADGE = { scheduled: "text-bg-secondary", in_progress: "text-bg-warning", overdue: "text-bg-danger", completed: "text-bg-success" } as const;

/** One staff-written notice in the admin list, with its follow-ups and actions. */
export default function NoticeItem({ notice, now, busy, act, onClose, onDelete }: NoticeItemProps) {
  const [mode, setMode] = useState<Mode>({ kind: "none" });
  const [text, setText] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");

  const base = `/api/status-notices/${encodeURIComponent(notice.id)}`;
  const isMaintenance = notice.category === "maintenance";
  const phase = isMaintenance ? maintenancePhase(notice, now) : null;
  const closedByStaff = notice.status === "resolved";
  // Open in storage, but past the 24-hour safety net: visitors already see it as completed.
  const autoClosed = !closedByStaff && phase === "completed";
  const open = !closedByStaff && !autoClosed;
  const uid = `notice-${notice.id}`;
  const where = noticePlaceRows(notice);

  const openMode = (next: Mode, prefill = "") => {
    setText(prefill);
    setStart(isoToLocalInput(notice.scheduledStart));
    setEnd(isoToLocalInput(notice.scheduledEnd));
    setMode(next);
  };
  const finish = async (result: Promise<NoticeSendResult>) => {
    if ((await result).ok) setMode({ kind: "none" });
  };

  const startIso = localInputToIso(start);
  const endIso = localInputToIso(end);
  const timesProblem = scheduleProblem(notice.kind, startIso, endIso)?.message ?? null;

  const windowText =
    notice.scheduledStart === null && notice.scheduledEnd === null ? null
    : notice.scheduledStart === null ? `Until ${formatLocalTime(notice.scheduledEnd ?? "", "full")}`
    : `From ${formatLocalTime(notice.scheduledStart, "full")}${notice.scheduledEnd !== null ? ` to ${formatLocalTime(notice.scheduledEnd, "full")}` : ""}`;

  return (
    <li className="card shadow-sm mb-3">
      <div className="card-header py-2">
        <div className="d-flex flex-wrap align-items-center gap-2">
          <h3 className="h6 mb-0 me-auto" style={{ overflowWrap: "anywhere" }}>
            {where.length > 0 ? noticePlaceTitle(where.flatMap((row) => row.names)) : notice.services.join(" • ")}
          </h3>
          {phase !== null && !closedByStaff && <span className={`badge ${PHASE_BADGE[phase]}`}>{MAINTENANCE_PHASE_LABELS[phase]}</span>}
          {closedByStaff && <span className="badge text-bg-success">{isMaintenance ? "Completed" : "Resolved"}</span>}
        </div>
        <div className="small text-muted">{noticeTypeLabel(notice)} • {notice.services.join(", ")}</div>
        {where.map((row) => (
          <div className="small" key={row.label} style={{ overflowWrap: "anywhere" }}>
            <span className="fw-semibold">{row.label}:</span> {row.names.join(", ")}
          </div>
        ))}
        {isMaintenance && windowText !== null && <div className="small" style={{ fontVariantNumeric: "tabular-nums" }}>{windowText}</div>}
        {phase === "overdue" && (
          <div className="small text-danger fw-semibold mt-1">
            <i className="bi bi-exclamation-triangle me-1" aria-hidden="true" />
            Past its planned end time. Mark it completed or change the end time.
          </div>
        )}
        {autoClosed && (
          <div className="small text-muted mt-1">
            Shown to visitors as completed: it is more than 24 hours past its planned end and was never marked completed.
          </div>
        )}
      </div>

      <div className="card-body py-3">
        <ol className="list-unstyled mb-0">
          {[...notice.entries].reverse().map((entry) => (
            <li key={entry.id} className="mb-3">
              <div className="small text-muted fw-semibold" style={{ fontVariantNumeric: "tabular-nums" }}>
                {formatLocalTime(entry.at, "card")}
              </div>
              {mode.kind === "entry" && mode.entryId === entry.id ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void finish(act("PATCH", `${base}/entries/${encodeURIComponent(entry.id)}`, { text }, "Update corrected."));
                  }}
                >
                  <label className="form-label small fw-semibold mt-1" htmlFor={`${uid}-edit`}>Correct this update</label>
                  <textarea id={`${uid}-edit`} className="form-control" rows={3} maxLength={MAX_NOTICE_TEXT} value={text} autoFocus onChange={(e) => setText(e.target.value)} />
                  <div className="d-flex gap-2 mt-2">
                    <button type="submit" className="btn btn-sm btn-primary" disabled={busy || text.trim() === ""}>Save</button>
                    <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setMode({ kind: "none" })}>Cancel</button>
                  </div>
                </form>
              ) : (
                <div className="d-flex align-items-start gap-2">
                  <p className="mb-0 flex-grow-1" style={{ whiteSpace: "pre-line", overflowWrap: "anywhere", maxWidth: "70ch" }}>{entry.text}</p>
                  <button type="button" className="btn btn-sm btn-link text-nowrap" disabled={busy} onClick={() => openMode({ kind: "entry", entryId: entry.id }, entry.text)}>
                    Edit<span className="visually-hidden"> update from {formatLocalTime(entry.at, "card")}</span>
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>

        {mode.kind === "follow" && (
          <form
            className="border-top pt-3"
            onSubmit={(event) => { event.preventDefault(); void finish(act("POST", `${base}/entries`, { text }, "Follow-up posted.")); }}
          >
            <label className="form-label small fw-semibold" htmlFor={`${uid}-follow`}>Follow-up message</label>
            <textarea id={`${uid}-follow`} className="form-control" rows={3} maxLength={MAX_NOTICE_TEXT} value={text} autoFocus onChange={(e) => setText(e.target.value)} />
            <div className="d-flex gap-2 mt-2">
              <button type="submit" className="btn btn-sm btn-primary" disabled={busy || text.trim() === ""}>Post follow-up</button>
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setMode({ kind: "none" })}>Cancel</button>
            </div>
          </form>
        )}

        {mode.kind === "times" && (
          <form
            className="border-top pt-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (timesProblem !== null) return;
              void finish(act("PATCH", base, { scheduledStart: startIso, scheduledEnd: endIso }, "Times changed."));
            }}
          >
            <div className="row g-3">
              <div className="col-sm-6">
                <label className="form-label small fw-semibold" htmlFor={`${uid}-start`}>Starts{notice.kind === "emergency" ? " (optional)" : ""}</label>
                <input id={`${uid}-start`} type="datetime-local" className="form-control" value={start} onChange={(e) => setStart(e.target.value)} />
              </div>
              <div className="col-sm-6">
                <label className="form-label small fw-semibold" htmlFor={`${uid}-end`}>Ends (optional)</label>
                <input id={`${uid}-end`} type="datetime-local" className="form-control" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} />
              </div>
            </div>
            {timesProblem !== null && <div className="text-danger small mt-2" role="alert">{timesProblem}</div>}
            <div className="d-flex gap-2 mt-2">
              <button type="submit" className="btn btn-sm btn-primary" disabled={busy || timesProblem !== null}>Save times</button>
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setMode({ kind: "none" })}>Cancel</button>
            </div>
          </form>
        )}
      </div>

      <div className="card-footer d-flex flex-wrap gap-2 py-2">
        {open && (
          <>
            <button type="button" className="btn btn-sm btn-outline-primary" disabled={busy} onClick={() => openMode({ kind: "follow" })}>Add follow-up</button>
            {isMaintenance && (
              <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => openMode({ kind: "times" })}>Change times</button>
            )}
            <button type="button" className="btn btn-sm btn-outline-success" disabled={busy} onClick={() => onClose(notice)}>
              {isMaintenance ? "Mark maintenance completed" : "Mark resolved"}
            </button>
          </>
        )}
        {closedByStaff && (
          <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => void act("PATCH", base, { status: "open" }, "Reopened.")}>
            Reopen
          </button>
        )}
        <button type="button" className="btn btn-sm btn-outline-danger ms-auto" disabled={busy} onClick={() => onDelete(notice)}>Delete</button>
      </div>
    </li>
  );
}
