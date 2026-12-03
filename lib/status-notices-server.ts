/**
 * Status notices — server-side file store.
 *
 * The one place that reads and writes /data/status-notices.json (same directory
 * and pattern as the navbar config, which is a persisted volume in production).
 * Server only (uses fs). The model and rules live in lib/status-notices.ts.
 *
 * ASSUMPTIONS:
 * 1. /data is writable by the server process and is on one filesystem, so a
 *    rename inside it is atomic.
 * 2. One server process writes the file (single app container). Writes inside
 *    that process are queued so two requests cannot interleave a read-change-write.
 *
 * TWO READERS, ON PURPOSE:
 * - Public reads (readStatusNotices) are LENIENT: a missing, unreadable or damaged
 *   file gives an empty list (or the notices that still read cleanly), so the
 *   status page keeps working. The parsed list is cached on the file's mtime + size.
 * - The write path (changeStatusNotices) is STRICT: only a missing file counts as
 *   empty. Any other read error, a zero-length file, invalid JSON, a top level that
 *   is not a list, or any notice or entry that does not read cleanly throws
 *   NoticeStoreError and NOTHING is written. Saving a list that was read leniently
 *   would make the loss permanent.
 *
 * FAILURE MODES:
 * - Damaged file on write → copied (best effort, once per damaged version) to
 *   data/status-notices.corrupt-<timestamp>.json, then NoticeStoreError → the
 *   route answers 500 and the file is untouched.
 * - The new list would serialise to more than 1 MB → the change is refused
 *   (LIMIT) and nothing is written.
 * - Write fails (disk full, permissions) → the temp file is removed, the old file
 *   is left intact (rename never happened) and the error is thrown (500).
 * - Process stops mid-write → only the temp file is partial; the real file is whole.
 */

import { readFile, writeFile, rename, mkdir, unlink, stat, copyFile } from "fs/promises";
import { randomUUID } from "crypto";
import path from "path";
import {
  NoticeStoreError,
  parseStoredNotices,
  parseStoredNoticesStrict,
  type Notice,
  type NoticeChange,
} from "@/lib/status-notices";

const DATA_DIR = path.join(process.cwd(), "data");
const NOTICES_FILE = path.join(DATA_DIR, "status-notices.json");
export const MAX_STORE_BYTES = 1024 * 1024;

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

// ── Lenient reader (public reads) ───────────────────────────────────────────

let cache: { key: string; notices: Notice[] } | null = null;

/** Every notice that can be read. Never throws; see "two readers" above. */
export async function readStatusNotices(): Promise<Notice[]> {
  try {
    const info = await stat(NOTICES_FILE);
    const key = `${info.mtimeMs}:${info.size}`;
    if (cache?.key === key) return cache.notices;
    let notices: Notice[] = [];
    try {
      notices = parseStoredNotices(JSON.parse(await readFile(NOTICES_FILE, "utf-8")));
    } catch (error) {
      // Remembered too, so a damaged file is not re-read and re-logged on every request.
      console.error("[status-notices] Notices file is damaged, showing none:", error);
    }
    cache = { key, notices };
    return notices;
  } catch (error) {
    if (!isMissing(error)) console.error("[status-notices] Failed to read notices, showing none:", error);
    return [];
  }
}

// ── Strict reader (write path only) ─────────────────────────────────────────

let lastCorruptCopy: string | null = null;

/** Keep a copy of a damaged file before refusing to write. Best effort, once per damaged version. */
async function keepCorruptCopy(): Promise<void> {
  try {
    const info = await stat(NOTICES_FILE);
    const key = `${info.mtimeMs}:${info.size}`;
    if (lastCorruptCopy === key) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    await copyFile(NOTICES_FILE, path.join(DATA_DIR, `status-notices.corrupt-${stamp}.json`));
    lastCorruptCopy = key;
  } catch (error) {
    console.error("[status-notices] Could not copy the damaged notices file:", error);
  }
}

async function readStatusNoticesStrict(): Promise<Notice[]> {
  let text: string;
  try {
    text = await readFile(NOTICES_FILE, "utf-8");
  } catch (error) {
    if (isMissing(error)) return [];
    console.error("[status-notices] Notices file could not be read; refusing to write:", error);
    throw new NoticeStoreError();
  }

  let notices: Notice[] | null = null;
  try {
    // A zero-length file is damage (for example a truncated write), not "no notices".
    notices = text.trim() === "" ? null : parseStoredNoticesStrict(JSON.parse(text));
  } catch {
    notices = null;
  }
  if (notices === null) {
    console.error("[status-notices] Notices file is damaged; refusing to write.");
    await keepCorruptCopy();
    throw new NoticeStoreError();
  }
  return notices;
}

async function writeStatusNotices(serialised: string): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  const tempFile = `${NOTICES_FILE}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempFile, serialised, "utf-8");
    await rename(tempFile, NOTICES_FILE);
  } catch (error) {
    await unlink(tempFile).catch(() => undefined);
    throw error;
  } finally {
    cache = null;
  }
}

let queue: Promise<unknown> = Promise.resolve();

export interface NoticeTools { now: string; newId: () => string }

/**
 * Read the list strictly, apply one change from lib/status-notices.ts, and save it.
 * Changes run one at a time. Nothing is written when the change is refused, when
 * the stored list cannot be read safely (throws NoticeStoreError), or when the
 * result would be larger than 1 MB.
 */
export function changeStatusNotices(
  change: (notices: Notice[], tools: NoticeTools) => NoticeChange,
): Promise<NoticeChange> {
  const run = async (): Promise<NoticeChange> => {
    const current = await readStatusNoticesStrict();
    const result = change(current, { now: new Date().toISOString(), newId: () => randomUUID() });
    if (!result.ok) return result;
    const serialised = JSON.stringify(result.notices, null, 2);
    if (Buffer.byteLength(serialised, "utf-8") > MAX_STORE_BYTES) {
      return { ok: false, code: "LIMIT", message: "The updates store is full. Delete some resolved updates." };
    }
    await writeStatusNotices(serialised);
    return result;
  };
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}
