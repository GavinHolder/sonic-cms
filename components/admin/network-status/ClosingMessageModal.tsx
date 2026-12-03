"use client";

import { useEffect, useId, useState } from "react";
import { CLOSING_MESSAGES, MAX_NOTICE_TEXT, type NoticeCategory } from "@/lib/status-notices";

interface ClosingMessageModalProps {
  category: NoticeCategory;
  busy: boolean;
  onConfirm: (message: string) => void;
  onCancel: () => void;
}

/**
 * In-app dialog asking for the closing message before a notice is marked
 * resolved (or maintenance marked completed). The message is prefilled and
 * editable; it becomes the final update visitors see.
 */
export default function ClosingMessageModal({ category, busy, onConfirm, onCancel }: ClosingMessageModalProps) {
  const [message, setMessage] = useState(CLOSING_MESSAGES[category]);
  const titleId = useId();
  const fieldId = useId();
  const maintenance = category === "maintenance";
  const empty = message.trim() === "";

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onCancel(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  return (
    <>
      <div className="modal-backdrop fade show" style={{ zIndex: 5000 }} onClick={busy ? undefined : onCancel} />
      <div className="modal fade show d-block" tabIndex={-1} style={{ zIndex: 5005 }} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-dialog modal-dialog-centered">
          <form
            className="modal-content"
            onSubmit={(event) => { event.preventDefault(); if (!empty && !busy) onConfirm(message); }}
          >
            <div className="modal-header">
              <h2 className="modal-title fs-5" id={titleId}>
                {maintenance ? "Mark maintenance completed" : "Mark resolved"}
              </h2>
              <button type="button" className="btn-close" aria-label="Close" onClick={onCancel} disabled={busy} />
            </div>
            <div className="modal-body">
              <label className="form-label fw-semibold" htmlFor={fieldId}>Closing message</label>
              <textarea
                id={fieldId}
                className="form-control"
                rows={4}
                maxLength={MAX_NOTICE_TEXT}
                value={message}
                autoFocus
                aria-describedby={`${fieldId}-help`}
                onChange={(event) => setMessage(event.target.value)}
              />
              <div className="form-text" id={`${fieldId}-help`}>
                Added as the final update with the current time, then the notice moves to Resolved on the status page.
              </div>
              {empty && <div className="text-danger small mt-1" role="alert">Enter a closing message.</div>}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-outline-secondary" onClick={onCancel} disabled={busy}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={empty || busy}>
                {busy ? "Saving…" : maintenance ? "Mark completed" : "Mark resolved"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </>
  );
}
