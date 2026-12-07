/**
 * Status notices — photos: taking one uploaded photo in.
 *
 * Server only. The route (app/api/media/upload/notice/route.ts) checks the
 * session and the origin and hands the request over; everything else is here.
 *
 * INVARIANTS:
 * 1. (I4) Only what lib/media/image.ts produced is kept. The uploaded file
 *    itself lives under tmp/ with a random, extension-less name for as long as
 *    it is being checked, and is removed on every path out of this module.
 * 2. (I5) The name the browser sent is display text. It is cleaned, stored in
 *    one column and never used as, or in, a path. It is never logged.
 * 3. The file type is decided from the bytes by lib/media/sniff.ts. The
 *    Content-Type header and the name's extension are never looked at.
 * 4. The row is written (state "processing") BEFORE the files get their final
 *    names, and marked "ready" after. A crash in between leaves a row the
 *    clean-up expires, never an untracked file. A row that is not "ready" can
 *    never be put on a message.
 * 5. Nothing is read from the body before: rate limit, a fresh check of the
 *    account, the declared size, a free upload slot, the quotas.
 *
 * ASSUMPTIONS:
 * 1. `user` is the verified session (requireRole) and the request passed
 *    requireSameOrigin.
 * 2. One server process: the slots, the image queue and the rate limit are in memory.
 * 3. The quota checks are read-then-act, so two uploads at the same moment can
 *    overshoot a quota by one file. Accepted (two different people at the same moment).
 */

import { createHash, randomUUID } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { JWTPayload } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { checkRateLimitWith, type RateLimitOptions } from "@/lib/rate-limit";
import { isPhotoType, reencodeImage } from "@/lib/media/image";
import { QueueFullError, createSemaphore, createSlotPool, type Semaphore, type SlotPool } from "@/lib/media/semaphore";
import { SNIFF_BYTES, isQuickTime, sniffMediaType } from "@/lib/media/sniff";
import { streamToFile, type StreamFailure } from "@/lib/media/stream-to-file";
import { isLiveEditor } from "@/lib/status-notices-media";
import { NOTICE_PHOTO_MAX_BYTES } from "@/lib/status-notices-media-model";
import {
  MAX_PENDING_PER_USER,
  MIN_FREE_BYTES,
  USER_DAILY_BYTES,
  freeBytes,
  maxTotalBytes,
  newTmpPath,
  publishMediaFiles,
  readMediaUsage,
  removeMediaFiles,
  unlinkQuiet,
} from "@/lib/status-notices-media-store";

/** The size cap, stated once in lib/status-notices-media-model.ts. */
export const NOTICE_UPLOAD_MAX_BYTES = NOTICE_PHOTO_MAX_BYTES;
export const UPLOAD_DEADLINE_MS = 50_000;
export const UPLOAD_STALL_WINDOW_MS = 15_000;
export const UPLOAD_STALL_MIN_BYTES = 16 * 1024;
export const UPLOAD_NAME_MAX = 255;
/** The encoded header may be this long at most (255 characters of 4 bytes, each as %XX, and room to spare). */
const UPLOAD_NAME_HEADER_MAX = 4096;

export const UPLOAD_MESSAGES = {
  UNSUPPORTED_TYPE: "This file type cannot be shown on the website. Use JPG, PNG or WebP.",
  VIDEO: "Video is not supported yet. Use a photo (JPG, PNG or WebP).",
  INVALID_FILE: "This photo could not be read. Try saving it again, or use another photo.",
  TOO_LARGE_DIMENSIONS: "This photo has too many pixels. Use one of 40 megapixels or less.",
  EMPTY: "The file is empty.",
  BAD_NAME: "The file name could not be read. Rename the file and try again.",
  TOO_LARGE: "This photo is larger than 8 MB. Use a smaller one.",
  RATE_LIMITED: "Too many uploads. Wait a few minutes and try again.",
  QUOTA: "You have reached the upload limit for today. Try again tomorrow.",
  PENDING: "You have too many photos waiting to be posted. Post or wait before adding more.",
  STORAGE_FULL: "The server is out of space for uploads. Tell the site administrator.",
  BUSY: "The server is busy with other uploads. Try again in a moment.",
  UPLOAD_TIMEOUT: "The upload took too long. Check your connection and try again.",
  FORBIDDEN: "Your account can no longer add photos. Sign in again or ask an administrator.",
  FAILED: "The photo could not be saved. Try again.",
} as const;

/** What the person who uploaded a photo is told about it. Staff only. */
export interface AdminNoticeMedia {
  id: string;
  kind: "image";
  width: number;
  height: number;
  /** Bytes kept on the server (both sizes together). */
  bytes: number;
  /** The cleaned name of the file that was uploaded. Display only. */
  originalName: string;
  createdAt: string;
}

export interface UploadDeps {
  /** Own limits and clock for the per-person rate limit (tests). */
  rateLimit?: RateLimitOptions;
  slots?: SlotPool;
  imageQueue?: Semaphore;
  publish?: typeof publishMediaFiles;
  deadlineMs?: number;
  stallWindowMs?: number;
  now?: () => Date;
}

type Gates = { slots: SlotPool; imageQueue: Semaphore };
type GateHolder = { __statusNoticeMediaGates?: Gates };

/** Uploads running at once: one for one person, four in all. */
export const NOTICE_UPLOAD_SLOTS = { total: 4, perUser: 1 } as const;

/** The upload slots, and the line for converting: one photo at a time, 4 waiting. */
function gates(): Gates {
  const holder = globalThis as GateHolder;
  holder.__statusNoticeMediaGates ??= { slots: createSlotPool(NOTICE_UPLOAD_SLOTS.total, NOTICE_UPLOAD_SLOTS.perUser), imageQueue: createSemaphore(1, 4) };
  return holder.__statusNoticeMediaGates;
}

function refuse(status: number, code: string, message: string, headers?: Record<string, string>): NextResponse {
  return NextResponse.json({ success: false, error: { code, message } }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

// Written as \u escapes on purpose: none of these can be seen in an editor.
// - control characters (U+0000-001F, U+007F-009F), line and paragraph separators (U+2028/2029);
// - characters that reorder text on screen, which can make a name read as another
//   (U+061C, U+200E/F, U+202A-202E, U+2066-2069);
// - characters that take no room (U+200B-200D, U+FEFF, U+180E).
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;

/**
 * The display name from the X-Upload-Name header: decoded, cleaned, NFC, at
 * most UPLOAD_NAME_MAX characters. No header = "". null = it cannot be decoded
 * (or is absurdly long), which the caller answers with BAD_NAME.
 */
export function readUploadName(raw: string | null): string | null {
  if (raw === null || raw === "") return "";
  if (raw.length > UPLOAD_NAME_HEADER_MAX) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const clean = decoded.replace(UNSAFE_NAME_CHARS, "").normalize("NFC").trim();
  return Array.from(clean).slice(0, UPLOAD_NAME_MAX).join("");
}

/** The declared size of the body: a whole number of bytes, or null when the header is missing or not one. */
function declaredLength(request: NextRequest): number | null {
  const raw = request.headers.get("content-length");
  if (raw === null || !/^\d{1,15}$/.test(raw.trim())) return null;
  return Number(raw.trim());
}

const STREAM_REFUSALS: Record<StreamFailure, () => NextResponse> = {
  EMPTY: () => refuse(400, "EMPTY", UPLOAD_MESSAGES.EMPTY),
  TOO_LARGE: () => refuse(413, "TOO_LARGE", UPLOAD_MESSAGES.TOO_LARGE),
  TIMEOUT: () => refuse(408, "UPLOAD_TIMEOUT", UPLOAD_MESSAGES.UPLOAD_TIMEOUT),
  STALLED: () => refuse(408, "UPLOAD_TIMEOUT", UPLOAD_MESSAGES.UPLOAD_TIMEOUT),
  FAILED: () => refuse(500, "UPLOAD_FAILED", UPLOAD_MESSAGES.FAILED),
};

const isOutOfSpace = (error: unknown): boolean =>
  typeof error === "object" && error !== null && ["ENOSPC", "EDQUOT"].includes(String((error as { code?: unknown }).code));

/** The quota answer for this person and this size, or null when there is room. */
async function quotaRefusal(ref: string, declared: number, now: Date): Promise<NextResponse | null> {
  const usage = await readMediaUsage(ref, now);
  if (usage.userBytes + declared > USER_DAILY_BYTES) return refuse(429, "QUOTA", UPLOAD_MESSAGES.QUOTA);
  if (usage.userPending >= MAX_PENDING_PER_USER) return refuse(429, "QUOTA", UPLOAD_MESSAGES.PENDING);
  if (usage.totalBytes + declared > maxTotalBytes()) return refuse(507, "STORAGE_FULL", UPLOAD_MESSAGES.STORAGE_FULL);
  const free = await freeBytes();
  if (free !== null && free < MIN_FREE_BYTES) return refuse(507, "STORAGE_FULL", UPLOAD_MESSAGES.STORAGE_FULL);
  return null;
}

/**
 * Read the body into tmp/, check it, convert it and store it. Holds an upload slot.
 *
 * ASSUMPTIONS: every check that needs no body has passed. `tmp` is removed by the caller.
 *
 * FAILURE MODES:
 * - The body is empty, too long, too slow, or the sender left → the matching answer; nothing kept.
 * - Not a JPG, PNG or WebP by its bytes (a video, an SVG, HTML, a renamed text file) → UNSUPPORTED_TYPE.
 * - Not decodable, or the decoder disagrees with the bytes' type → INVALID_FILE. Too many pixels → TOO_LARGE_DIMENSIONS.
 * - Five photos already being converted or waiting → BUSY.
 * - The disk refuses the files → the row is expired at once and both files removed; STORAGE_FULL or UPLOAD_FAILED.
 */
async function storeUpload(request: NextRequest, user: JWTPayload, ref: string, name: string, declared: number, tmp: string, deps: UploadDeps): Promise<NextResponse> {
  const now = deps.now ?? (() => new Date());
  const received = await streamToFile(request.body, tmp, {
    maxBytes: NOTICE_UPLOAD_MAX_BYTES,
    declaredBytes: declared,
    deadlineMs: deps.deadlineMs ?? UPLOAD_DEADLINE_MS,
    stallWindowMs: deps.stallWindowMs ?? UPLOAD_STALL_WINDOW_MS,
    stallMinBytes: UPLOAD_STALL_MIN_BYTES,
    headBytes: SNIFF_BYTES,
  });
  if (!received.ok) return STREAM_REFUSALS[received.reason]();

  const sniffed = sniffMediaType(received.head);
  if (!isPhotoType(sniffed)) {
    const video = sniffed?.startsWith("video/") === true || isQuickTime(received.head);
    return refuse(400, "UNSUPPORTED_TYPE", video ? UPLOAD_MESSAGES.VIDEO : UPLOAD_MESSAGES.UNSUPPORTED_TYPE);
  }

  let converted: Awaited<ReturnType<typeof reencodeImage>>;
  try {
    converted = await (deps.imageQueue ?? gates().imageQueue).run(() => reencodeImage(tmp, sniffed));
  } catch (error) {
    if (error instanceof QueueFullError) return refuse(503, "BUSY", UPLOAD_MESSAGES.BUSY, { "Retry-After": "2" });
    throw error;
  }
  await unlinkQuiet(tmp);
  if (!converted.ok) return refuse(400, converted.reason, UPLOAD_MESSAGES[converted.reason]);

  const { full, thumb, width, height } = converted.image;
  const id = randomUUID();
  const row = await prisma.statusNoticeMedia.create({
    data: {
      id,
      kind: "image",
      state: "processing",
      bytes: full.byteLength + thumb.byteLength,
      width,
      height,
      sha256: createHash("sha256").update(full).digest("hex"),
      originalName: name,
      uploadedByRef: ref,
      uploadedByName: user.username,
      createdAt: now(),
    },
  });
  try {
    await (deps.publish ?? publishMediaFiles)(id, full, thumb);
    await prisma.statusNoticeMedia.update({ where: { id }, data: { state: "ready" } });
  } catch (error) {
    // The row stays (it counts towards the quota) but can never be used; its files go now.
    await prisma.statusNoticeMedia.update({ where: { id }, data: { expiredAt: now() } }).catch(() => undefined);
    await removeMediaFiles(id);
    if (isOutOfSpace(error)) return refuse(507, "STORAGE_FULL", UPLOAD_MESSAGES.STORAGE_FULL);
    throw error;
  }

  const media: AdminNoticeMedia = { id, kind: "image", width, height, bytes: row.bytes, originalName: name, createdAt: row.createdAt.toISOString() };
  return NextResponse.json({ success: true, data: { media } }, { status: 201, headers: { "Cache-Control": "no-store" } });
}

/**
 * Take in one photo for a status message. Always answers; never throws.
 *
 * ASSUMPTIONS: see the module comment. The order of the checks is part of the
 * contract (invariant 5): a refused request costs no disk and no image work.
 *
 * FAILURE MODES:
 * - More than 40 uploads in 10 minutes by this person → 429 RATE_LIMITED.
 * - The account was switched off, removed or lowered below editor → 403 FORBIDDEN.
 * - No usable Content-Length, or 0 → 400 EMPTY. Over 8 MB → 413 TOO_LARGE.
 * - A name that cannot be decoded → 400 BAD_NAME.
 * - 1 upload by this person, or 4 in all, already running → 503 BUSY.
 * - Over a quota → 429 QUOTA; no room on the server → 507 STORAGE_FULL.
 * - The database or the disk fails → 500 UPLOAD_FAILED; only the error's name and code are logged.
 */
export async function handleNoticeUpload(request: NextRequest, user: JWTPayload, deps: UploadDeps = {}): Promise<NextResponse> {
  const ref = `user:${user.userId}`;
  let release: (() => void) | null = null;
  let tmp: string | null = null;
  try {
    const limit = checkRateLimitWith(ref, "noticeMedia", deps.rateLimit);
    if (!limit.allowed) return refuse(429, "RATE_LIMITED", UPLOAD_MESSAGES.RATE_LIMITED, { "Retry-After": String(limit.retryAfterSec) });
    if (!(await isLiveEditor(prisma, ref))) return refuse(403, "FORBIDDEN", UPLOAD_MESSAGES.FORBIDDEN);

    const declared = declaredLength(request);
    if (declared === null || declared === 0) return refuse(400, "EMPTY", UPLOAD_MESSAGES.EMPTY);
    if (declared > NOTICE_UPLOAD_MAX_BYTES) return refuse(413, "TOO_LARGE", UPLOAD_MESSAGES.TOO_LARGE);
    const name = readUploadName(request.headers.get("x-upload-name"));
    if (name === null) return refuse(400, "BAD_NAME", UPLOAD_MESSAGES.BAD_NAME);

    release = (deps.slots ?? gates().slots).acquire(ref);
    if (release === null) return refuse(503, "BUSY", UPLOAD_MESSAGES.BUSY, { "Retry-After": "2" });

    const overQuota = await quotaRefusal(ref, declared, (deps.now ?? (() => new Date()))());
    if (overQuota) return overQuota;

    tmp = await newTmpPath();
    return await storeUpload(request, user, ref, name, declared, tmp, deps);
  } catch (error) {
    // Only the kind of error. Its message can carry a path, a file name or database text.
    const name = error instanceof Error ? error.name : "unknown";
    const code = typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : "none";
    console.error(`[status-notices] A photo upload failed (${name}, code ${code}).`);
    return refuse(500, "UPLOAD_FAILED", UPLOAD_MESSAGES.FAILED);
  } finally {
    release?.();
    await unlinkQuiet(tmp);
  }
}
