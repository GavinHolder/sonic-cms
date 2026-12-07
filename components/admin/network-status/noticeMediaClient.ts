/**
 * Photos on a status message, admin side: sending one photo to
 * POST /api/media/upload/notice. Browser only (XMLHttpRequest, for progress).
 *
 * The body is the file itself; its name travels in X-Upload-Name (display text
 * for staff). The answer is read by readUploadOutcome (noticeMediaRules.ts).
 *
 * ASSUMPTIONS:
 * 1. The upload route checks the session before it reads the body, so after a
 *    401 nothing was stored and sending the same file again cannot store it twice.
 * 2. The caller sends one photo at a time (the server allows one per person).
 *
 * FAILURE MODES:
 * - Session expired (401) → the session is refreshed once and the photo is sent
 *   once more; if that is refused too, the person is told to sign in again.
 * - Server busy (503 BUSY: the upload slot of a cancelled upload is not free
 *   yet, or others are uploading) → one more try after 2 seconds.
 * - No answer (connection lost, timed out) → a retryable error; "offline" when
 *   the browser says so.
 * - Cancelled by the caller (the row was removed, the form closed) →
 *   `{ ok: false, aborted: true }`, which is not shown to anyone.
 */

import { refreshSession } from "@/lib/fetch-with-refresh";
import { networkError, readUploadOutcome, type UploadError, type UploadSource } from "./noticeMediaRules";

export const NOTICE_UPLOAD_PATH = "/api/media/upload/notice";
/** A little above the server's own 50-second deadline, so its clear answer arrives first. */
const SEND_TIMEOUT_MS = 70_000;
const BUSY_RETRY_MS = 2000;
/** Well inside what the server accepts for the name header once encoded. */
const NAME_MAX_CHARS = 200;

export type SendResult = { kind: "response"; status: number; body: unknown } | { kind: "network" } | { kind: "aborted" };
export type SendPhoto<F extends UploadSource = File> = (file: F, onProgress: (percent: number) => void, signal: AbortSignal) => Promise<SendResult>;

export type PhotoUploadResult = { ok: true; mediaId: string } | ({ ok: false; aborted?: false } & UploadError) | { ok: false; aborted: true };

export interface UploadDeps<F extends UploadSource = File> {
  send: SendPhoto<F>;
  refresh: () => Promise<boolean>;
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
  online: () => boolean;
}

/** One request with the file as its body. Resolves, never rejects. */
export const sendPhotoXhr: SendPhoto<File> = (file, onProgress, signal) =>
  new Promise<SendResult>((resolve) => {
    if (signal.aborted) {
      resolve({ kind: "aborted" });
      return;
    }
    const xhr = new XMLHttpRequest();
    const cancel = () => xhr.abort();
    const done = (result: SendResult) => {
      signal.removeEventListener("abort", cancel);
      resolve(result);
    };
    xhr.open("POST", NOTICE_UPLOAD_PATH);
    xhr.timeout = SEND_TIMEOUT_MS;
    xhr.setRequestHeader("Content-Type", file.type !== "" ? file.type : "application/octet-stream");
    xhr.setRequestHeader("X-Upload-Name", encodeURIComponent(Array.from(file.name).slice(0, NAME_MAX_CHARS).join("")));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress((event.loaded / event.total) * 100);
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = null;
      }
      done({ kind: "response", status: xhr.status, body });
    };
    xhr.onerror = () => done({ kind: "network" });
    xhr.ontimeout = () => done({ kind: "network" });
    xhr.onabort = () => done({ kind: "aborted" });
    signal.addEventListener("abort", cancel, { once: true });
    xhr.send(file);
  });

/** Resolves after `ms`, or at once when cancelled. */
function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

const browserDeps: UploadDeps<File> = {
  send: sendPhotoXhr,
  refresh: refreshSession,
  wait: waitFor,
  online: () => typeof navigator === "undefined" || navigator.onLine,
};

const isBusy = (result: SendResult): boolean => {
  if (result.kind !== "response" || result.status !== 503) return false;
  const error = typeof result.body === "object" && result.body !== null ? (result.body as { error?: { code?: unknown } }).error : undefined;
  return error?.code === "BUSY";
};

/** Upload one photo. Resolves with its id, an error to show, or `aborted`. Never throws. */
export async function uploadNoticePhoto<F extends UploadSource>(
  file: F,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
  deps: UploadDeps<F>,
): Promise<PhotoUploadResult> {
  let result = await deps.send(file, onProgress, signal);

  if (result.kind === "response" && result.status === 401 && (await deps.refresh()) && !signal.aborted) {
    result = await deps.send(file, onProgress, signal);
  }
  if (isBusy(result)) {
    await deps.wait(BUSY_RETRY_MS, signal);
    if (signal.aborted) return { ok: false, aborted: true };
    result = await deps.send(file, onProgress, signal);
  }

  if (result.kind === "aborted" || signal.aborted) return { ok: false, aborted: true };
  if (result.kind === "network") return { ok: false, ...networkError(deps.online()) };
  return readUploadOutcome(result.status, result.body);
}

/** Upload one photo from the browser. */
export function uploadNoticeMedia(file: File, onProgress: (percent: number) => void, signal: AbortSignal): Promise<PhotoUploadResult> {
  return uploadNoticePhoto(file, onProgress, signal, browserDeps);
}
