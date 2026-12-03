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
 * FAILURE MODES:
 * - File missing → empty list.
 * - File unreadable or corrupt → empty list for readers (logged); a later write
 *   replaces it. Malformed entries inside a readable file are dropped.
 * - Write fails (disk full, permissions) → the temp file is removed, the old file
 *   is left intact (rename never happened) and the error is thrown so the API
 *   route answers 500.
 * - Process stops mid-write → only the temp file is partial; the real file is whole.
 */

import { readFile, writeFile, rename, mkdir, unlink } from "fs/promises";
import { existsSync } from "fs";
import { randomUUID } from "crypto";
import path from "path";
import { parseStoredNotices, type Notice, type NoticeChange } from "@/lib/status-notices";

const DATA_DIR = path.join(process.cwd(), "data");
const NOTICES_FILE = path.join(DATA_DIR, "status-notices.json");

export async function readStatusNotices(): Promise<Notice[]> {
  try {
    if (!existsSync(NOTICES_FILE)) return [];
    return parseStoredNotices(JSON.parse(await readFile(NOTICES_FILE, "utf-8")));
  } catch (error) {
    console.error("[status-notices] Failed to read notices, treating as empty:", error);
    return [];
  }
}

async function writeStatusNotices(notices: Notice[]): Promise<void> {
  if (!existsSync(DATA_DIR)) {
    await mkdir(DATA_DIR, { recursive: true });
  }
  const tempFile = `${NOTICES_FILE}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempFile, JSON.stringify(notices, null, 2), "utf-8");
    await rename(tempFile, NOTICES_FILE);
  } catch (error) {
    await unlink(tempFile).catch(() => undefined);
    throw error;
  }
}

let queue: Promise<unknown> = Promise.resolve();

export interface NoticeTools { now: string; newId: () => string }

/**
 * Read the list, apply one change from lib/status-notices.ts, and save it.
 * Changes run one at a time. Nothing is written when the change is refused.
 */
export function changeStatusNotices(
  change: (notices: Notice[], tools: NoticeTools) => NoticeChange,
): Promise<NoticeChange> {
  const run = async (): Promise<NoticeChange> => {
    const result = change(await readStatusNotices(), { now: new Date().toISOString(), newId: () => randomUUID() });
    if (result.ok) await writeStatusNotices(result.notices);
    return result;
  };
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}
