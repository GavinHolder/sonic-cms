"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CLOSING_MESSAGES, MAX_NOTICE_TEXT, type NoticeCategory } from "@/lib/status-notices";

interface ClosingMessageModalProps {
  category: NoticeCategory;
  busy: boolean;
  onConfirm: (message: string) => void;
  onCancel: () => void;
}

const FOCUSABLE = 'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * In-app dialog asking for the closing message before a notice is marked
 * resolved (or maintenance marked completed). The message is prefilled and
 * editable; it becomes the final update visitors see.
 *
 * Keyboard: focus starts in the message, Tab and Shift+Tab stay inside the
 * dialog, Escape cancels, and focus goes back to the button that opened it.
 */
export default function ClosingMessageModal({ category, busy, onConfirm, onCancel }: ClosingMessageModalProps) {
  const [message, setMessage] = useState(CLOSING_MESSAGES[category]);
  const titleId = useId();
  const fieldId = useId();
  const maintenance = category === "maintenance";
  const empty = message.trim() === "";
  const dialogRef = useRef<HTMLDivElement>(null);

  // Give focus back to whatever opened the dialog (if it is still on the page).
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => { if (opener && document.contains(opener)) opener.focus(); };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (!busy) onCancel();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      // Wrap at both ends, and pull focus back in if it somehow left the dialog.
      if (!dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  return (
    <>
      <div className="modal-backdrop fade show" style={{ zIndex: 5000 }} onClick={busy ? undefined : onCancel} />
      <div ref={dialogRef} className="modal fade show d-block" style={{ zIndex: 5005 }} role="dialog" aria-modal="true" aria-labelledby={titleId}>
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
