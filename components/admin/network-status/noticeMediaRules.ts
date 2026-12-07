/**
 * Photos on a status message, admin side: the rules the composer follows.
 * Pure (no DOM, no fetch), so every rule here is unit-tested.
 *
 * INVARIANTS:
 * 1. A message whose photos were not touched sends NO `mediaIds` key
 *    (mediaIdsField), so its request body is exactly what it was before photos.
 * 2. The checks here only save the person a wasted upload. The server decides:
 *    it reads the file's bytes and applies its own limits again.
 * 3. Text from the server is shown only for the two codes that carry two
 *    meanings, and only when it is a short sentence. Everything else is the
 *    copy written here.
 * 4. The size cap, the accepted types and the photos-per-message limit are not
 *    stated here: they come from lib/status-notices-media-model.ts, the same
 *    place the server reads them.
 */

import { MAX_MEDIA_PER_ENTRY, NOTICE_PHOTO_MAX_BYTES, NOTICE_PHOTO_TYPES, isNoticeMediaId, sameMediaIds } from "@/lib/status-notices-media-model";

/** The `accept` of the file input. */
export const NOTICE_PHOTO_ACCEPT = NOTICE_PHOTO_TYPES.join(",");
const PHOTO_EXTENSIONS = ["jpg", "jpeg", "png", "webp"] as const;

const MAX_MB = NOTICE_PHOTO_MAX_BYTES / (1024 * 1024);

export const LIMITS_TEXT = `Up to ${MAX_MEDIA_PER_ENTRY} per message. Photos: JPG, PNG or WebP, up to ${MAX_MB} MB each.`;
export const PRIVACY_HINT = "Photos are resized and location data is removed before they go on the website.";
export const LIMIT_REACHED_MESSAGE = `Up to ${MAX_MEDIA_PER_ENTRY} per message. Remove one to add another.`;
export const OFFLINE_MESSAGE = "You are offline. Photos will upload when you are connected again.";

const COPY = {
  wrongType: "This file type cannot be shown on the website. Use JPG, PNG or WebP.",
  video: "Video is not supported yet. Use a photo (JPG, PNG or WebP).",
  empty: "The file is empty. Choose another photo.",
  tooLarge: `This photo is larger than ${MAX_MB} MB. Use a smaller one.`,
  unreadable: "This photo could not be read. Save it again, or use another photo.",
  tooManyPixels: "This photo has too many pixels. Use one of 40 megapixels or less.",
  badName: "The file name could not be read. Rename the file and add it again.",
  rateLimited: "Too many uploads just now. Wait a few minutes, then press Retry.",
  quota: "You have reached the upload limit for today. Try again tomorrow.",
  storageFull: "The server is out of space for uploads. Tell the site administrator.",
  busy: "The server is busy with other uploads. Wait a moment, then press Retry.",
  timeout: "The upload took too long. Check your connection, then press Retry.",
  account: "Your account cannot add photos. Sign in again or ask an administrator.",
  origin: "This site address is not set up for photo uploads. Tell the site administrator.",
  session: "Your session has expired. Sign in again in another tab, then press Retry.",
  failed: "The photo could not be saved. Press Retry.",
  interrupted: "The upload was interrupted. Check your connection, then press Retry.",
  offline: "You are offline. Reconnect, then press Retry.",
} as const;

/** What a file must say about itself to be checked. A browser `File` fits. */
export interface UploadSource {
  name: string;
  size: number;
  type: string;
}

export interface UploadError {
  message: string;
  /** False when sending the same file again cannot work. */
  retryable: boolean;
}

export type UploadOutcome = { ok: true; mediaId: string } | ({ ok: false } & UploadError);

/**
 * Why this file will not be uploaded, or null when it can be tried.
 * The type comes from the browser; with none given, from the name's ending.
 */
export function precheckFile(file: UploadSource): string | null {
  const type = file.type.toLowerCase();
  if (type.startsWith("video/")) return COPY.video;
  if (type !== "") {
    if (!(NOTICE_PHOTO_TYPES as readonly string[]).includes(type)) return COPY.wrongType;
  } else {
    const dot = file.name.lastIndexOf(".");
    const extension = dot === -1 ? "" : file.name.slice(dot + 1).toLowerCase();
    if (!(PHOTO_EXTENSIONS as readonly string[]).includes(extension)) return COPY.wrongType;
  }
  if (!Number.isFinite(file.size) || file.size <= 0) return COPY.empty;
  if (file.size > NOTICE_PHOTO_MAX_BYTES) return COPY.tooLarge;
  return null;
}

const BY_CODE: Readonly<Record<string, UploadError>> = {
  UNSUPPORTED_TYPE: { message: COPY.wrongType, retryable: false },
  INVALID_FILE: { message: COPY.unreadable, retryable: false },
  TOO_LARGE_DIMENSIONS: { message: COPY.tooManyPixels, retryable: false },
  EMPTY: { message: COPY.empty, retryable: false },
  BAD_NAME: { message: COPY.badName, retryable: false },
  TOO_LARGE: { message: COPY.tooLarge, retryable: false },
  RATE_LIMITED: { message: COPY.rateLimited, retryable: true },
  // Neither the daily limit nor "too many photos waiting to be posted" clears by sending the file again.
  QUOTA: { message: COPY.quota, retryable: false },
  STORAGE_FULL: { message: COPY.storageFull, retryable: true },
  BUSY: { message: COPY.busy, retryable: true },
  UPLOAD_TIMEOUT: { message: COPY.timeout, retryable: true },
  FORBIDDEN: { message: COPY.account, retryable: false },
  FORBIDDEN_ORIGIN: { message: COPY.origin, retryable: false },
  UPLOAD_FAILED: { message: COPY.failed, retryable: true },
};

/** For an answer with no code we know (a proxy's own error page, for one). */
const BY_STATUS: Readonly<Record<number, UploadError>> = {
  403: BY_CODE.FORBIDDEN,
  408: BY_CODE.UPLOAD_TIMEOUT,
  413: BY_CODE.TOO_LARGE,
  429: BY_CODE.RATE_LIMITED,
  503: BY_CODE.BUSY,
  507: BY_CODE.STORAGE_FULL,
};

/** The server uses one code for two different situations here, and says which in its message. */
const SERVER_WORDING_CODES = new Set(["UNSUPPORTED_TYPE", "QUOTA"]);
const isShortSentence = (text: string | null): text is string => text !== null && text.trim().length >= 10 && text.length <= 200;

/** What to tell the person about a refused upload. A 401 always means the session. */
export function uploadErrorFor(status: number, code: string | null, serverMessage: string | null): UploadError {
  if (status === 401) return { message: COPY.session, retryable: true };
  const known = (code !== null && Object.prototype.hasOwnProperty.call(BY_CODE, code) ? BY_CODE[code] : undefined) ?? BY_STATUS[status];
  if (known === undefined) return { message: COPY.failed, retryable: true };
  if (code !== null && SERVER_WORDING_CODES.has(code) && isShortSentence(serverMessage)) return { ...known, message: serverMessage.trim() };
  return known;
}

/** The upload could not reach the server at all. */
export function networkError(online: boolean): UploadError {
  return { message: online ? COPY.interrupted : COPY.offline, retryable: true };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Read the upload route's answer (its status and parsed JSON, or null when it was not JSON). */
export function readUploadOutcome(status: number, body: unknown): UploadOutcome {
  const json = isRecord(body) ? body : {};
  if (status === 201) {
    const data = isRecord(json.data) ? json.data : {};
    const media = isRecord(data.media) ? data.media : {};
    if (json.success === true && isNoticeMediaId(media.id)) return { ok: true, mediaId: media.id };
    return { ok: false, message: COPY.failed, retryable: true };
  }
  const error = isRecord(json.error) ? json.error : {};
  const code = typeof error.code === "string" ? error.code : null;
  const message = typeof error.message === "string" ? error.message : null;
  return { ok: false, ...uploadErrorFor(status, code, message) };
}

/**
 * The `mediaIds` part of a write request, to spread into its body.
 * `before` = the photos the message had ([] for a new message), `now` = the
 * photos chosen, in order. Unchanged → nothing at all (the server keeps what is
 * there); changed → the full new list, which may be empty (remove all).
 */
export function mediaIdsField(before: readonly string[], now: readonly string[]): { mediaIds?: string[] } {
  return sameMediaIds(before, now) ? {} : { mediaIds: [...now] };
}

/** Longest name sent with a photo, in characters. Well inside what the server accepts once encoded. */
const UPLOAD_NAME_MAX_CHARS = 200;
// A whole pair first, so only a half on its own is left for the second alternative. (No lookbehind: older Safari cannot parse one.)
const PAIR_OR_HALF = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;

/**
 * The value of the X-Upload-Name header for this file name. Never throws: half
 * a character in a name (which encodeURIComponent refuses) becomes U+FFFD, and
 * a name that still cannot be encoded is sent as "photo".
 */
export function uploadNameHeader(name: string): string {
  const short = Array.from(name.replace(PAIR_OR_HALF, (match) => (match.length === 2 ? match : "�"))).slice(0, UPLOAD_NAME_MAX_CHARS).join("");
  try {
    return encodeURIComponent(short);
  } catch {
    return "photo";
  }
}

/** "340 KB", "2.1 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** There is no caption field, so a photo is described by its place in the message. */
export function photoAlt(index: number, total: number): string {
  return total <= 1 ? "Photo attached to this update" : `Photo ${index + 1} of ${total} attached to this update`;
}

/** Why the message cannot be sent yet because of its photos, or null. */
export function waitingReason(pending: number): string | null {
  if (pending <= 0) return null;
  return `Waiting for ${pending} upload${pending === 1 ? "" : "s"} to finish.`;
}
