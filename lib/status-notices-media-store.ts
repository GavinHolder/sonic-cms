/**
 * Status notices — photos on disk: where the files live, how they get there,
 * how much room there is, and the clean-up.
 *
 * Server only. The ONLY module that builds a path under the photo folder.
 *
 * Layout (the app's `data` volume, never under public/):
 *   <dir>/<first 2 characters of id>/<id>-full.webp
 *   <dir>/<first 2 characters of id>/<id>-thumb.webp
 *   <dir>/tmp/<random uuid>            (no extension: never a servable name)
 *
 * INVARIANTS:
 * 1. (I5) A path is built only from a validated UUID and a fixed variant name.
 *    Nothing a client sent (a file name, a URL segment that is not a UUID or a
 *    known variant) can become part of a path: mediaFilePath throws instead.
 * 2. A file reaches its final name only by rename from tmp/, so a reader never
 *    sees half a file.
 * 3. (I6) Files are removed only for rows the clean-up itself just expired
 *    (the ids its UPDATE returned), and for tmp files older than an hour.
 * 4. Nothing here runs inside the notice store's transaction.
 *
 * ASSUMPTIONS:
 * 1. <dir> is on a persistent volume with room measured by statfs (Node 18.15+).
 * 2. One server process writes here.
 *
 * FAILURE MODES:
 * - Disk full / read-only → the write or rename throws to the uploader, which
 *   removes what it wrote and answers with an error; no row is marked ready.
 * - statfs not available on this file system → the free-space check is skipped
 *   (the total-bytes cap still applies).
 * - A file already gone when the clean-up removes it → ignored.
 * - The database is down when the clean-up runs → nothing is expired or
 *   removed this time; tmp files are still cleaned.
 */

import { randomUUID } from "crypto";
import { chmod, mkdir, readdir, rename, stat, statfs, unlink, writeFile } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/prisma";
import { isNoticeMediaId } from "@/lib/status-notices-media-model";

export const NOTICE_MEDIA_VARIANTS = ["full", "thumb"] as const;
export type NoticeMediaVariant = (typeof NOTICE_MEDIA_VARIANTS)[number];

const GIB = 1024 * 1024 * 1024;
/** Uploads are refused when the volume has less free room than this. */
export const MIN_FREE_BYTES = GIB;
/** All stored photos together may take this much (NOTICE_MEDIA_MAX_TOTAL_BYTES overrides it). */
export const DEFAULT_MAX_TOTAL_BYTES = 5 * GIB;
/** One person may upload this much in any 24 hours, counting photos since removed. */
export const USER_DAILY_BYTES = GIB;
/** One person may have this many uploaded photos not yet on a message. */
export const MAX_PENDING_PER_USER = 12;
export const TMP_MAX_AGE_MS = 60 * 60 * 1000;
export const SWEEP_EVERY_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isNoticeMediaVariant(value: unknown): value is NoticeMediaVariant {
  return typeof value === "string" && (NOTICE_MEDIA_VARIANTS as readonly string[]).includes(value);
}

/** Worked out on each call, so it follows NOTICE_MEDIA_DIR and the working directory. */
export function noticeMediaDir(): string {
  const set = (process.env.NOTICE_MEDIA_DIR ?? "").trim();
  return set !== "" ? path.resolve(set) : path.join(process.cwd(), "data", "notice-media");
}

/** The final path of one stored file. Throws on anything but a UUID and a known variant (I5). */
export function mediaFilePath(id: string, variant: NoticeMediaVariant): string {
  if (!isNoticeMediaId(id) || !isNoticeMediaVariant(variant)) throw new Error("Not a stored photo.");
  return path.join(noticeMediaDir(), id.slice(0, 2), `${id}-${variant}.webp`);
}

const tmpDir = (): string => path.join(noticeMediaDir(), "tmp");

/** A fresh, extension-less path under tmp/ (the folder is made if needed). */
export async function newTmpPath(): Promise<string> {
  await mkdir(tmpDir(), { recursive: true, mode: 0o750 });
  return path.join(tmpDir(), randomUUID());
}

export async function unlinkQuiet(file: string | null | undefined): Promise<void> {
  if (file) await unlink(file).catch(() => undefined);
}

/**
 * Write both files of a photo under tmp/ and move them to their final names.
 * Throws when the disk refuses; whatever was written is removed again.
 *
 * ASSUMPTIONS: `id` is a fresh server UUID whose row already exists in the
 * `processing` state, so a crash at any point here leaves a row the clean-up
 * expires, never an untracked file. `full` and `thumb` came from lib/media/image.ts.
 */
export async function publishMediaFiles(id: string, full: Buffer, thumb: Buffer): Promise<void> {
  const parts: Array<[NoticeMediaVariant, Buffer]> = [["full", full], ["thumb", thumb]];
  const written: string[] = [];
  try {
    await mkdir(path.dirname(mediaFilePath(id, "full")), { recursive: true, mode: 0o750 });
    for (const [variant, bytes] of parts) {
      const tmp = await newTmpPath();
      written.push(tmp);
      await writeFile(tmp, bytes, { mode: 0o640, flag: "wx" });
      await chmod(tmp, 0o640).catch(() => undefined);
      const final = mediaFilePath(id, variant);
      await rename(tmp, final);
      written[written.length - 1] = final;
    }
  } catch (error) {
    await Promise.all(written.map(unlinkQuiet));
    throw error;
  }
}

/** Remove both files of a photo. Missing files are fine. */
export async function removeMediaFiles(id: string): Promise<void> {
  await Promise.all(NOTICE_MEDIA_VARIANTS.map((variant) => unlinkQuiet(mediaFilePath(id, variant))));
}

/** Free bytes on the photo volume, or null when the file system cannot say. */
export async function freeBytes(): Promise<number | null> {
  try {
    await mkdir(noticeMediaDir(), { recursive: true, mode: 0o750 });
    const info = await statfs(noticeMediaDir());
    return Number(info.bavail) * Number(info.bsize);
  } catch {
    return null;
  }
}

export function maxTotalBytes(): number {
  const set = Number.parseInt(process.env.NOTICE_MEDIA_MAX_TOTAL_BYTES ?? "", 10);
  return Number.isFinite(set) && set > 0 ? set : DEFAULT_MAX_TOTAL_BYTES;
}

export interface MediaUsage {
  /** Bytes this person uploaded in the last 24 hours, photos since detached or expired included. */
  userBytes: number;
  /** Photos this person uploaded that are on no message yet. */
  userPending: number;
  /** Bytes of every photo whose files still exist. */
  totalBytes: number;
}

/** What the quotas are measured against. Throws when the database cannot be read (the upload is then refused). */
export async function readMediaUsage(uploaderRef: string, now: Date = new Date()): Promise<MediaUsage> {
  const [user, pending, total] = await Promise.all([
    prisma.statusNoticeMedia.aggregate({ _sum: { bytes: true }, where: { uploadedByRef: uploaderRef, createdAt: { gt: new Date(now.getTime() - DAY_MS) } } }),
    prisma.statusNoticeMedia.count({ where: { uploadedByRef: uploaderRef, noticeId: null, expiredAt: null } }),
    prisma.statusNoticeMedia.aggregate({ _sum: { bytes: true }, where: { expiredAt: null } }),
  ]);
  return { userBytes: user._sum.bytes ?? 0, userPending: pending, totalBytes: total._sum.bytes ?? 0 };
}

/** Remove tmp files older than `maxAgeMs` (uploads that were cut off, or a crash). Never throws. Returns how many went. */
export async function cleanTmpFiles(now: number = Date.now(), maxAgeMs: number = TMP_MAX_AGE_MS): Promise<number> {
  let removed = 0;
  const names = await readdir(tmpDir()).catch(() => [] as string[]);
  for (const name of names) {
    const file = path.join(tmpDir(), name);
    const info = await stat(file).catch(() => null);
    if (info === null || !info.isFile() || now - info.mtimeMs < maxAgeMs) continue;
    await unlinkQuiet(file);
    removed += 1;
  }
  return removed;
}

/**
 * The hourly clean-up: expire every photo that was uploaded more than 24 hours
 * ago and never put on a message, remove the files of exactly those rows, and
 * clear old tmp files. Never throws.
 *
 * ASSUMPTIONS: safe to run at any time and in more than one process: the UPDATE
 * decides, row by row, what is expired, and a claim that committed first (the
 * row has a noticeId) is not matched; a claim that comes second finds
 * "expiredAt" set and changes nothing.
 *
 * FAILURE MODES: database unreachable → nothing expired, tmp still cleaned; a
 * file that cannot be removed stays on disk with its row already expired (it is
 * never served: an expired row is not live and is not shown to staff).
 */
export async function sweepNoticeMedia(): Promise<{ expired: number; tmpRemoved: number }> {
  const tmpRemoved = await cleanTmpFiles();
  let expired: Array<{ id: string }> = [];
  try {
    expired = await prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "status_notice_media" SET "expiredAt" = now()
       WHERE "noticeId" IS NULL AND "expiredAt" IS NULL AND "createdAt" < now() - interval '24 hours'
      RETURNING "id"`;
  } catch (error) {
    console.error("[status-notices] The photo clean-up could not read the database:", error);
    return { expired: 0, tmpRemoved };
  }
  for (const row of expired) {
    if (isNoticeMediaId(row.id)) await removeMediaFiles(row.id);
  }
  return { expired: expired.length, tmpRemoved };
}

type SweepHolder = { __statusNoticeMediaSweptAt?: number };

/**
 * Run the clean-up when an hour has passed since the last run in this process
 * (the first call after a start always runs). Called from the server's
 * once-a-minute tick (instrumentation.ts). Never throws.
 */
export async function sweepNoticeMediaIfDue(now: number = Date.now()): Promise<boolean> {
  const holder = globalThis as SweepHolder;
  if (holder.__statusNoticeMediaSweptAt !== undefined && now - holder.__statusNoticeMediaSweptAt < SWEEP_EVERY_MS) return false;
  holder.__statusNoticeMediaSweptAt = now;
  try {
    await sweepNoticeMedia();
  } catch (error) {
    console.error("[status-notices] The photo clean-up failed:", error);
  }
  return true;
}
