/**
 * Status notices — the last good copy, kept on disk: data/status-notices.lastgood.json.
 *
 * Server only. The store keeps the last list it knows to be true in memory and
 * serves it while the database cannot be read. Memory is lost on a restart, so
 * the same list is also written here. After a restart with the database down,
 * visitors are shown this file, never the older legacy file (which was frozen at
 * cutover and may still show a long-fixed outage as open).
 *
 * It sits in the same directory as the legacy file (the app's `data` volume), so
 * it survives exactly what the legacy file survives.
 *
 * ASSUMPTIONS:
 * 1. The list is small (at most 200 notices), so writing it whole is cheap.
 * 2. More than one server process may write it; the last one wins, and each
 *    writes a list it read from, or patched after, the same database.
 *
 * INVARIANTS:
 * 1. The file is replaced whole (temporary file in the same directory, then
 *    rename), so a reader never sees half a list.
 * 2. Nothing here throws or rejects: a read gives null, a failed write is logged.
 * 3. It is read through parseStoredNotices, the same lenient reader as the legacy file.
 *
 * FAILURE MODES:
 * - Directory read-only, disk full, rename refused → logged (once a minute at
 *   most), the old file stays, and the next changed list tries again.
 * - File missing, not JSON or not a list → treated as "no snapshot" (null).
 */

import { mkdir, readFile, rename, stat, unlink, writeFile } from "fs/promises";
import path from "path";
import { parseStoredNotices, type Notice } from "@/lib/status-notices";
import { noticeState } from "@/lib/status-notices-state";

const LOG_EVERY_MS = 60_000;

/** Worked out on each call, so the path follows the process's working directory. */
export function lastGoodFile(): string {
  return path.join(process.cwd(), "data", "status-notices.lastgood.json");
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

let cache: { key: string; notices: Notice[] | null } | null = null;

/**
 * The saved list, or null when there is no usable snapshot. Never throws.
 * The parsed list is remembered on the file's path, mtime and size.
 */
export async function readLastGoodFile(): Promise<Notice[] | null> {
  const file = lastGoodFile();
  try {
    const info = await stat(file);
    const key = `${file}:${info.mtimeMs}:${info.size}`;
    if (cache?.key === key) return cache.notices;
    let notices: Notice[] | null = null;
    try {
      const raw: unknown = JSON.parse(await readFile(file, "utf-8"));
      if (!Array.isArray(raw)) throw new Error("not a list of notices");
      notices = parseStoredNotices(raw);
    } catch (error) {
      // Remembered too, so a damaged file is not re-read and re-logged on every request.
      console.error("[status-notices] The saved last good copy is damaged and was ignored:", error);
    }
    cache = { key, notices };
    return notices;
  } catch (error) {
    if (!isMissing(error)) console.error("[status-notices] The saved last good copy could not be read:", error);
    return null;
  }
}

/**
 * Save the list as the last good copy. Runs after any save already under way,
 * skips a list identical to the one this process last saved, and never rejects.
 */
export function saveLastGood(notices: Notice[]): Promise<void> {
  const state = noticeState();
  const file = lastGoodFile();
  const run = state.saving.then(async () => {
    const json = JSON.stringify(notices);
    if (json === state.savedJson) return;
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(tmp, json, "utf-8");
      await rename(tmp, file);
      state.savedJson = json;
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      if (Date.now() - state.saveLogAt < LOG_EVERY_MS) return;
      state.saveLogAt = Date.now();
      console.error("[status-notices] The last good copy could not be saved to disk:", error);
    }
  });
  state.saving = run;
  return run;
}
