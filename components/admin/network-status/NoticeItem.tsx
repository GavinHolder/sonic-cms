"use client";

import { useState } from "react";
import {
  MAINTENANCE_PHASE_LABELS,
  MAX_NOTICE_TEXT,
  maintenancePhase,
  noticePlaceRows,
  noticeTitle,
  noticeTypeLabel,
  scheduleProblem,
  type Notice,
  type NoticeEntry,
  type ThreadLabel,
} from "@/lib/status-notices";
import { earlierUpdatesLabel } from "@/lib/network-status";
import { formatLocalTime } from "@/components/network-status/LocalTime";
import { isoToLocalInput, localInputToIso, type NoticeSendResult } from "./noticeClient";
import { activeRowTitle, isCurrentNotice, noticeMessageRows } from "./noticeTabs";
import MediaPicker from "./MediaPicker";
import NoticeMediaStrip from "./NoticeMediaStrip";
import { useToast } from "@/components/admin/ToastProvider";
import { waitingReason } from "./noticeMediaRules";
import { useNoticeMediaUploads } from "./useNoticeMediaUploads";
import styles from "./NoticeItem.module.css";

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
  /** True in the update history: the same thread, with nothing to edit or press. */
  readOnly?: boolean;
  /**
   * True inside a row of the Active tab: the row already shows the heading and the
   * state, so the card frame and the heading are left out and older messages fold
   * away behind "Show N earlier updates".
   */
  embedded?: boolean;
}

type Mode = { kind: "none" } | { kind: "follow" } | { kind: "times" } | { kind: "entry"; entryId: string };

const PHASE_BADGE = { scheduled: "text-bg-secondary", in_progress: "text-bg-warning", overdue: "text-bg-danger", completed: "text-bg-success" } as const;

/**
 * One staff-written notice (an incident) in the admin: its messages newest first
 * (the first post last) and its actions. The thread comes from noticeMessageRows
 * (noticeTabs.ts): which message is an update and which closes the incident is
 * noticeThread's rule, the order and what folds away is threadRows', the public
 * status page's. Whether it is still running is isCurrentNotice.
 */
export default function NoticeItem({ notice, now, busy, act, onClose, onDelete, readOnly = false, embedded = false }: NoticeItemProps) {
  const [mode, setMode] = useState<Mode>({ kind: "none" });
  const [text, setText] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);
  // The photos of the one message box that is open (Add update, or Edit of one message).
  const uploads = useNoticeMediaUploads();
  const toast = useToast();
  const photosWaiting = waitingReason(uploads.pending);

  const base = `/api/status-notices/${encodeURIComponent(notice.id)}`;
  const isMaintenance = notice.category === "maintenance";
  const phase = isMaintenance ? maintenancePhase(notice, now) : null;
  const closedByStaff = notice.status === "resolved";
  const open = isCurrentNotice(notice, now);
  // Open in storage, but past the 24-hour safety net: visitors already see it as completed.
  const autoClosed = !closedByStaff && !open;
  const uid = `notice-${notice.id}`;
  const where = noticePlaceRows(notice);
  // Inside a row of the Active tab, the notice is called what its row calls it.
  const title = embedded ? activeRowTitle(notice) : noticeTitle(notice);
  // Only a row of the Active tab folds older messages away; everywhere else the whole thread shows.
  const rows = noticeMessageRows(notice, embedded, showEarlier);
  const earlierId = `${uid}-earlier`;

  const mediaIdsOf = (entry: NoticeEntry) => (entry.media ?? []).map((m) => m.id);
  // `photoIds` = the photos the message has now. The box remembers them from this moment
  // (uploads.reset), so a later reload of the list cannot change what a save sends.
  const openMode = (next: Mode, prefill = "", photoIds: readonly string[] = []) => {
    // Switching boxes is never blocked, but photos added to the box being left are not posted: say so.
    if (mode.kind !== "none" && uploads.unposted > 0) toast.info("The photos you added were not posted and have been removed.");
    uploads.reset(photoIds);
    setText(prefill);
    setStart(isoToLocalInput(notice.scheduledStart));
    setEnd(isoToLocalInput(notice.scheduledEnd));
    setPostError(null);
    setMode(next);
  };
  // Leaving a box also stops its uploads; photos that were not posted are cleaned up by the server.
  const closeMode = () => {
    uploads.reset();
    setMode({ kind: "none" });
  };
  const finish = async (result: Promise<NoticeSendResult>) => {
    if ((await result).ok) closeMode();
  };

  // "Post update": the same add-entry call as before. A refusal is also shown in the box itself.
  const postUpdate = async () => {
    if (uploads.pending > 0) return;
    setPosting(true);
    setPostError(null);
    const result = await act("POST", `${base}/entries`, { text, ...uploads.mediaField }, "Update posted.");
    setPosting(false);
    if (result.ok) closeMode();
    else setPostError(result.message);
  };

  // One message of the thread: its badge (none for the first message), time, Edit, and the text or its correction form.
  const message = (entry: NoticeEntry, label: ThreadLabel | null) => {
    const editing = mode.kind === "entry" && mode.entryId === entry.id;
    return (
      <>
        <div className={styles.head}>
          {label !== null && <span className={`${styles.badge} ${label === "RESOLVED" ? styles.badgeResolved : ""}`}>{label}</span>}
          <span className={styles.time}>{formatLocalTime(entry.at, "card")}</span>
          {!editing && !readOnly && (
            <button type="button" className={`btn btn-sm btn-link text-nowrap ms-auto ${styles.touch}`} disabled={busy} onClick={() => openMode({ kind: "entry", entryId: entry.id }, entry.text, mediaIdsOf(entry))}>
              Edit<span className="visually-hidden"> {label === null ? "first message" : "update"} from {formatLocalTime(entry.at, "card")}</span>
            </button>
          )}
        </div>
        {editing ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (uploads.pending > 0) return;
              // Photos not touched in this box = no `mediaIds` key, and the server keeps what the message has now.
              void finish(act("PATCH", `${base}/entries/${encodeURIComponent(entry.id)}`, { text, ...uploads.mediaField }, "Update corrected."));
            }}
          >
            <label className="form-label small fw-semibold mt-1" htmlFor={`${uid}-edit`}>Correct this {label === null ? "message" : "update"}</label>
            <textarea id={`${uid}-edit`} className="form-control" rows={3} maxLength={MAX_NOTICE_TEXT} value={text} autoFocus onChange={(e) => setText(e.target.value)} />
            {/* A closing message never carries photos (the server refuses them). */}
            {entry.closing !== true && (
              <div className="mt-2"><MediaPicker uploads={uploads} idBase={`${uid}-edit`} disabled={busy} /></div>
            )}
            <div className="d-flex flex-wrap align-items-center gap-2 mt-2">
              <button type="submit" className={`btn btn-sm btn-primary ${styles.touch}`} disabled={busy || text.trim() === "" || photosWaiting !== null}>Save</button>
              <button type="button" className={`btn btn-sm btn-outline-secondary ${styles.touch}`} onClick={closeMode}>Cancel</button>
              {photosWaiting !== null && <span className={styles.composeHint}>{photosWaiting}</span>}
            </div>
          </form>
        ) : (
          <>
            <p className={styles.text}>{entry.text}</p>
            {entry.media !== undefined && <NoticeMediaStrip media={entry.media} />}
          </>
        )}
      </>
    );
  };

  const startIso = localInputToIso(start);
  const endIso = localInputToIso(end);
  const timesProblem = scheduleProblem(notice.kind, startIso, endIso)?.message ?? null;

  const windowText =
    notice.scheduledStart === null && notice.scheduledEnd === null ? null
    : notice.scheduledStart === null ? `Until ${formatLocalTime(notice.scheduledEnd ?? "", "full")}`
    : `From ${formatLocalTime(notice.scheduledStart, "full")}${notice.scheduledEnd !== null ? ` to ${formatLocalTime(notice.scheduledEnd, "full")}` : ""}`;

  const Frame = embedded ? "div" : "li";

  return (
    <Frame className={embedded ? undefined : "card shadow-sm mb-3"}>
      <div className={embedded ? styles.embeddedHead : "card-header py-2"}>
        {!embedded && (
          <div className="d-flex flex-wrap align-items-center gap-2">
            <h3 className="h6 mb-0 me-auto" style={{ overflowWrap: "anywhere" }}>
              {title}
            </h3>
            {phase !== null && !closedByStaff && <span className={`badge ${PHASE_BADGE[phase]}`}>{MAINTENANCE_PHASE_LABELS[phase]}</span>}
            {closedByStaff && <span className="badge text-bg-success">{isMaintenance ? "Completed" : "Resolved"}</span>}
          </div>
        )}
        <div className="small text-muted">{noticeTypeLabel(notice)} • {notice.services.join(", ")}</div>
        {where.map((row) => (
          <div className="small" key={row.label} style={{ overflowWrap: "anywhere" }}>
            <span className="fw-semibold">{row.label}:</span> {row.names.join(", ")}
          </div>
        ))}
        {isMaintenance && windowText !== null && <div className="small" style={{ fontVariantNumeric: "tabular-nums" }}>{windowText}</div>}
        {phase === "overdue" && !readOnly && (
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

      <div className={embedded ? undefined : "card-body py-3"}>
        {rows !== null && (
          <>
            <ol className={`${styles.thread} ${embedded ? styles.embeddedThread : ""}`} aria-label="Messages on this incident, newest first">
              {[...rows.shown, ...rows.earlier].map((row) => (
                <li
                  key={row.entry.id}
                  id={row === rows.earlier[0] ? earlierId : undefined}
                  className={`${styles.update} ${row.marker === "resolved" ? styles.resolved : row.marker === "latest" ? styles.latest : ""}`}
                >
                  {message(row.entry, row.label)}
                </li>
              ))}
            </ol>
            {/* Stays in place as a toggle, so keyboard focus is never lost when the earlier messages appear. */}
            {rows.hidden > 0 && (
              <button
                type="button"
                className={`btn btn-sm btn-link ${styles.touch} ${styles.earlier}`}
                aria-expanded={showEarlier}
                aria-controls={showEarlier ? earlierId : undefined}
                onClick={() => setShowEarlier((shown) => !shown)}
              >
                {showEarlier ? "Hide earlier updates" : earlierUpdatesLabel(rows.hidden)}
              </button>
            )}
          </>
        )}

        {mode.kind === "follow" && (
          <form className={styles.compose} onSubmit={(event) => { event.preventDefault(); void postUpdate(); }}>
            <label className={styles.composeLabel} htmlFor={`${uid}-follow`}>Add an update to this incident</label>
            <textarea
              id={`${uid}-follow`}
              className="form-control"
              rows={3}
              maxLength={MAX_NOTICE_TEXT}
              value={text}
              autoFocus
              disabled={posting}
              aria-describedby={`${uid}-follow-hint ${uid}-follow-count`}
              aria-invalid={postError !== null}
              onChange={(e) => setText(e.target.value)}
            />
            <p className={styles.composeHint} id={`${uid}-follow-hint`}>
              This is added under &quot;{title}&quot;. It does not create a new post. The time is added automatically.
            </p>
            <MediaPicker uploads={uploads} idBase={`${uid}-follow`} disabled={busy || posting} />
            {postError !== null && <div className="text-danger small" role="alert">{postError}</div>}
            {photosWaiting !== null && <p className={styles.composeHint}>{photosWaiting}</p>}
            <div className="d-flex flex-wrap align-items-center gap-2">
              <button type="submit" className={`btn btn-primary ${styles.composeButton}`} disabled={busy || posting || text.trim() === "" || photosWaiting !== null}>
                {posting && <span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />}
                {posting ? "Posting…" : "Post update"}
              </button>
              <button type="button" className={`btn btn-outline-secondary ${styles.composeButton}`} disabled={posting} onClick={closeMode}>Cancel</button>
              <span className={styles.composeCount} id={`${uid}-follow-count`}>{text.length} / {MAX_NOTICE_TEXT}</span>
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
              <button type="submit" className={`btn btn-sm btn-primary ${styles.touch}`} disabled={busy || timesProblem !== null}>Save times</button>
              <button type="button" className={`btn btn-sm btn-outline-secondary ${styles.touch}`} onClick={() => setMode({ kind: "none" })}>Cancel</button>
            </div>
          </form>
        )}
      </div>

      {!readOnly && (
      <div className={embedded ? `d-flex flex-wrap gap-2 ${styles.embeddedActions}` : `card-footer d-flex flex-wrap gap-2 py-2 ${styles.actions}`}>
        {open && (
          <>
            <button type="button" className="btn btn-sm btn-outline-primary" disabled={busy} onClick={() => openMode({ kind: "follow" })}>Add update</button>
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
      )}
    </Frame>
  );
}
