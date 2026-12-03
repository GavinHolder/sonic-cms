/**
 * Status notices — the legacy file, data/status-notices.json. READ ONLY.
 *
 * Notices used to live in this file. They now live in the database; this module
 * only reads the file, for two purposes:
 * 1. the one-off import into the database (lib/status-notices-import.ts), and
 * 2. the cutover fallback: until the import marker exists AND while no last good
 *    copy has been saved yet (lib/status-notices-lastgood.ts), public reads show
 *    the file, so a failed or missing migration can never make the status page say
 *    "no outages" while one is open. Once a last good copy exists the file is never
 *    shown again: it is frozen at cutover and would be stale.
 *    TRANSITIONAL: removed once the cutover is settled.
 *
 * INVARIANT: nothing here (or anywhere else) writes, renames or deletes the file.
 * It stays as it was at cutover, as a frozen copy.
 */

import { readFile, stat } from "fs/promises";
import path from "path";
import { parseStoredNotices, type Notice } from "@/lib/status-notices";

/** Worked out on each call, so the path follows the process's working directory. */
export function legacyNoticesFile(): string {
  return path.join(process.cwd(), "data", "status-notices.json");
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

/** The file's exact bytes, or null when there is no file. Any other read error is thrown. */
export async function readLegacyFileBytes(): Promise<Buffer | null> {
  try {
    return await readFile(legacyNoticesFile());
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

let cache: { key: string; notices: Notice[] } | null = null;

/**
 * Every notice in the file that can be read. Never throws: a missing, unreadable
 * or damaged file gives an empty list (or the notices that still read cleanly).
 * The parsed list is remembered on the file's path, mtime and size.
 */
export async function readLegacyFileLenient(): Promise<Notice[]> {
  const file = legacyNoticesFile();
  try {
    const info = await stat(file);
    const key = `${file}:${info.mtimeMs}:${info.size}`;
    if (cache?.key === key) return cache.notices;
    let notices: Notice[] = [];
    try {
      notices = parseStoredNotices(JSON.parse(await readFile(file, "utf-8")));
    } catch (error) {
      // Remembered too, so a damaged file is not re-read and re-logged on every request.
      console.error("[status-notices] Legacy notices file is damaged, showing none:", error);
    }
    cache = { key, notices };
    return notices;
  } catch (error) {
    if (!isMissing(error)) console.error("[status-notices] Failed to read the legacy notices file, showing none:", error);
    return [];
  }
}
