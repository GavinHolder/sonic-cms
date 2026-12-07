"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";
import { MAX_MEDIA_PER_ENTRY } from "@/lib/status-notices-media-model";
import { adminNoticeMediaUrl } from "@/lib/status-notices-media-urls";
import type { PhotoItem } from "./noticeMediaQueue";
import { LIMITS_TEXT, NOTICE_PHOTO_ACCEPT, OFFLINE_MESSAGE, PRIVACY_HINT, formatBytes, waitingReason } from "./noticeMediaRules";
import type { NoticeMediaUploads } from "./useNoticeMediaUploads";
import styles from "./NoticeMedia.module.css";

interface MediaPickerProps {
  /** The photos of the message being written (useNoticeMediaUploads). */
  uploads: NoticeMediaUploads;
  /** Unique on the page: ids of the input and its texts are built from it. */
  idBase: string;
  /** True while the message is being sent: nothing can be added or removed. */
  disabled?: boolean;
}

const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes("Files");

/** What a row is called: its file name, or its place among the photos the message already had. */
function rowTitle(item: PhotoItem, items: ReadonlyArray<PhotoItem>): string {
  if (!item.existing) return item.name !== "" ? item.name : "Photo";
  return `Photo ${items.filter((other) => other.existing).indexOf(item) + 1} on this message`;
}

function rowStatus(item: PhotoItem, online: boolean): { text: string; icon: string | null; className: string } {
  if (item.status === "failed") return { text: `Not added. ${item.error ?? ""}`.trim(), icon: "bi-exclamation-triangle", className: `${styles.status} ${styles.statusFailed}` };
  if (item.status === "queued") return { text: online ? "Waiting to upload" : "Waiting for a connection", icon: null, className: styles.status };
  if (item.status === "uploading") return { text: item.progress >= 100 ? "Finishing…" : `Uploading… ${item.progress}%`, icon: null, className: styles.status };
  if (item.existing) return { text: "Already posted", icon: null, className: styles.status };
  return { text: `${item.size !== null ? `${formatBytes(item.size)} · ` : ""}Ready to post`, icon: "bi-check-circle", className: `${styles.status} ${styles.statusReady}` };
}

/** One sentence for screen readers when something changes. Progress is on the progress bar, not here. */
function announcement(uploads: NoticeMediaUploads): string {
  const failed = uploads.items.filter((item) => item.status === "failed");
  const last = failed[failed.length - 1];
  const ready = uploads.items.filter((item) => item.status === "ready" && !item.existing).length;
  return [
    uploads.notice,
    waitingReason(uploads.pending),
    ready > 0 ? `${ready} photo${ready === 1 ? "" : "s"} ready to post.` : null,
    last !== undefined ? `${last.name} was not added. ${last.error ?? ""}` : null,
  ].filter((part): part is string => part !== null && part !== "").join(" ");
}

/**
 * "Photos (optional)" for one status message: choose or drop files, see each
 * one upload, retry or remove it. Used by the new-notice form, the Add update
 * box and Edit entry. It owns no data: everything comes from `uploads`.
 */
export default function MediaPicker({ uploads, idBase, disabled = false }: MediaPickerProps) {
  const { items, online } = uploads;
  const full = uploads.slotsLeft === 0;
  const inputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const focusInput = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);
  const retried = useRef<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());

  // After a row is removed its button is gone: put the keyboard back on the file input.
  useEffect(() => {
    if (!focusInput.current) return;
    focusInput.current = false;
    inputRef.current?.focus();
  }, [items.length]);

  // Retry takes its own button away once the row is back in line: move the keyboard to that row's Remove button.
  useEffect(() => {
    const key = retried.current;
    if (key === null) return;
    retried.current = null;
    if (items.find((item) => item.key === key)?.status === "failed") return;
    const remove = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-remove-key]") ?? []).find((button) => button.dataset.removeKey === key);
    (remove ?? inputRef.current)?.focus();
  }, [items]);

  const labelId = `${idBase}-photos-label`;
  const inputId = `${idBase}-photos-input`;
  const limitsId = `${idBase}-photos-limits`;

  const endDrag = () => {
    dragDepth.current = 0;
    setDragging(false);
  };
  const onDrop = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    endDrag();
    if (!disabled) uploads.addFiles(Array.from(event.dataTransfer.files));
  };

  const limits = dragging ? "Drop the photos here to add them."
    : full ? `${MAX_MEDIA_PER_ENTRY} of ${MAX_MEDIA_PER_ENTRY} photos added. Remove one to add another.`
    : `Or drag them here. ${LIMITS_TEXT}`;

  return (
    <div className={styles.picker} role="group" aria-labelledby={labelId}>
      <span className={styles.label} id={labelId}>Photos (optional)</span>
      <div
        className={`${styles.drop} ${dragging && !disabled ? styles.dropActive : ""}`}
        onDragEnter={(event) => { if (hasFiles(event)) { dragDepth.current += 1; setDragging(true); } }}
        onDragOver={(event) => { if (hasFiles(event)) event.preventDefault(); }}
        onDragLeave={(event) => { if (hasFiles(event)) { dragDepth.current -= 1; if (dragDepth.current <= 0) endDrag(); } }}
        onDrop={onDrop}
      >
        <input
          ref={inputRef}
          className={styles.input}
          type="file"
          id={inputId}
          multiple
          accept={NOTICE_PHOTO_ACCEPT}
          disabled={disabled || full}
          aria-describedby={limitsId}
          onChange={(event) => {
            uploads.addFiles(Array.from(event.target.files ?? []));
            // So choosing the same file again (after removing it) is noticed.
            event.target.value = "";
          }}
        />
        <label className={`btn btn-outline-secondary ${styles.choose}`} htmlFor={inputId}>
          <i className="bi bi-image me-2" aria-hidden="true" />Choose files
        </label>
        <span className={styles.limits} id={limitsId}>{limits}</span>
      </div>

      {!online && (
        <p className={styles.note} role="status"><i className="bi bi-wifi-off me-1" aria-hidden="true" />{OFFLINE_MESSAGE}</p>
      )}
      {uploads.notice !== null && (
        <p className={styles.note}><i className="bi bi-info-circle me-1" aria-hidden="true" />{uploads.notice}</p>
      )}

      {items.length > 0 && (
        <ul className={styles.files} ref={listRef} aria-label="Photos for this message">
          {items.map((item) => {
            const title = rowTitle(item, items);
            const status = rowStatus(item, online);
            const src = item.mediaId !== null ? adminNoticeMediaUrl(item.mediaId, "thumb") : item.preview;
            return (
              <li className={styles.file} key={item.key}>
                <span className={styles.mini}>
                  {src !== null && !broken.has(item.key) ? (
                    // A plain <img>: a local preview or a staff photo address, neither may go through the image optimizer.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={src} alt="" width={64} height={48} onError={() => setBroken((before) => new Set(before).add(item.key))} />
                  ) : (
                    <i className="bi bi-image" aria-hidden="true" />
                  )}
                </span>
                <div className={styles.meta}>
                  <span className={styles.name}>{title}</span>
                  <span className={status.className}>
                    {status.icon !== null && <i className={`bi ${status.icon} me-1`} aria-hidden="true" />}
                    {status.text}
                  </span>
                  {item.status === "uploading" && (
                    <div className={styles.bar} role="progressbar" aria-label={`Uploading ${title}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={item.progress}>
                      <span style={{ width: `${item.progress}%` }} />
                    </div>
                  )}
                  {item.status === "failed" && item.retryable && (
                    <button type="button" className={`btn btn-sm btn-outline-secondary ${styles.retry}`} disabled={disabled} onClick={() => { retried.current = item.key; uploads.retry(item.key); }}>
                      Retry<span className="visually-hidden"> {title}</span>
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className={styles.remove}
                  disabled={disabled}
                  aria-label={`Remove ${title}`}
                  data-remove-key={item.key}
                  onClick={() => {
                    focusInput.current = true;
                    uploads.remove(item.key);
                  }}
                >
                  <i className="bi bi-x-lg" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <p className={styles.hint}>{PRIVACY_HINT}</p>
      <span className="visually-hidden" aria-live="polite">{announcement(uploads)}</span>
    </div>
  );
}
