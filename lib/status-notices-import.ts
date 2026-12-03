/**
 * Status notices — one-off import of the legacy file into the database.
 *
 * Server only. Runs at boot (instrumentation.ts) and before every write; reads
 * wait for it only briefly (lib/status-notices-server.ts). The file is read,
 * never changed (lib/status-notices-legacy.ts).
 *
 * ASSUMPTIONS:
 * 1. The file is small (the old store capped it at 200 notices and 1 MB).
 * 2. A notice id found in both the file and the database is the same notice.
 * 3. The audit log still holds the "create" row of the notices being imported
 *    (it is pruned after 30 days); where it does not, the author stays not recorded.
 *
 * INVARIANTS:
 * 1. ADD ONLY. A notice whose id is already in the database is never updated
 *    from the file, deleted rows included. If the file's version differs it is
 *    kept in status_notice_import_conflicts for a person to look at.
 * 2. The marker row (system_settings "status_notices_import") is written in the
 *    same transaction as the rows, so "marker exists" means "import complete".
 * 3. New notices are inserted in REVERSE file order: the file is newest first
 *    and reads use ORDER BY ord DESC, so the first import reproduces the file's order.
 * 4. One run at a time across all processes: the transaction starts by taking
 *    the store's advisory lock and looks at the marker again inside it.
 *
 * FAILURE MODES:
 * - Database down, tables missing, lock or transaction timeout → the transaction
 *   rolls back, no marker is written, NoticeStoreError is thrown. Reads show the
 *   last good copy saved on disk, or the file when there is none yet (first
 *   cutover); writes answer 500, and the next call after 30 s tries again.
 * - File unreadable for a reason other than "missing" (permissions) → same, while
 *   no marker exists. Once a marker exists it is logged and the finished import
 *   stands: the marker is read BEFORE the file, so the database stays the truth.
 * - File damaged (not JSON, not a list) → nothing is imported, the marker records
 *   `unreadable`, and it is logged. The file is left for a person to repair; a
 *   repaired file has a new hash and is imported on the next boot.
 * - Some notices do not read → the rest are imported, `dropped` counts the others.
 * - The file changes after the import (an old container still running, or a
 *   rollback and roll-forward) → its hash no longer matches the marker, so the
 *   next boot runs the same add-only import again.
 */

import { createHash } from "crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { NoticeStoreError, parseStoredNotices, parseStoredNoticesStrict, isRecord, type Notice } from "@/lib/status-notices";
import type { NoticeActor } from "@/lib/status-notices-ops";
import { entryRowData, noticeRowData, noticesFromRows, type NoticeRow } from "@/lib/status-notices-rows";
import { readLegacyFileBytes } from "@/lib/status-notices-legacy";
import { NOTICE_STORE_LOCK, noticeState, settleWithin } from "@/lib/status-notices-state";

export const IMPORT_MARKER_KEY = "status_notices_import";
const RETRY_AFTER_MS = 30_000;
const MAX_REPORTED = 200;

export interface NormalisedField { noticeId: string; field: string; original: string }

export interface ImportMarker {
  /** sha256 of the file's bytes, or "absent" when there was no file. */
  sha: string;
  at: string;
  /** Notices and entries inserted by the run that wrote this marker. */
  notices: number;
  entries: number;
  /** Items in the file that could not be read, or repeated an id. */
  dropped: number;
  /** The file was not a JSON list at all. */
  unreadable: boolean;
  /** Values stored in a different form than the file had them (times, repeated entry ids). */
  normalised: NormalisedField[];
  /** Notices already in the database whose file version differs (kept in the conflicts table). */
  conflicts: number;
}

export interface ImportPlan {
  sha: string;
  /** In file order (newest first). */
  notices: Notice[];
  /** The file's own JSON for each notice id, where it could be matched one to one. */
  sources: Map<string, unknown>;
  dropped: number;
  unreadable: boolean;
  normalised: NormalisedField[];
}

const isCanonicalTime = (value: string): boolean => new Date(value).toISOString() === value;

/** Give every entry of one notice its own id (the old reader made up "e<index>" ids, which can repeat). */
function withUniqueEntryIds(notice: Notice, report: NormalisedField[]): Notice {
  const used = new Set<string>();
  const entries = notice.entries.map((entry, index) => {
    if (!used.has(entry.id)) {
      used.add(entry.id);
      return entry;
    }
    let id = `${entry.id.slice(0, 52)}~${index}`;
    while (used.has(id)) id = `${id.slice(0, 60)}~`;
    used.add(id);
    report.push({ noticeId: notice.id, field: `entries[${index}].id`, original: entry.id });
    return { ...entry, id };
  });
  return { ...notice, entries };
}

function reportTimes(notice: Notice, report: NormalisedField[]): void {
  const check = (field: string, value: string | null) => {
    if (value !== null && !isCanonicalTime(value)) report.push({ noticeId: notice.id, field, original: value });
  };
  check("createdAt", notice.createdAt);
  check("resolvedAt", notice.resolvedAt);
  check("scheduledStart", notice.scheduledStart);
  check("scheduledEnd", notice.scheduledEnd);
  notice.entries.forEach((entry, index) => check(`entries[${index}].at`, entry.at));
}

/**
 * Read the file's bytes into what the import will store. Pure.
 * A file where everything reads cleanly is taken whole; otherwise every notice
 * that still reads is taken and the rest are counted in `dropped`.
 */
export function planLegacyImport(bytes: Buffer | null): ImportPlan {
  const plan: ImportPlan = { sha: "absent", notices: [], sources: new Map(), dropped: 0, unreadable: false, normalised: [] };
  if (bytes === null) return plan;
  plan.sha = createHash("sha256").update(bytes).digest("hex");

  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf-8"));
  } catch {
    raw = undefined;
  }
  if (!Array.isArray(raw)) {
    plan.unreadable = true;
    return plan;
  }

  const strict = parseStoredNoticesStrict(raw);
  const read = strict ?? parseStoredNotices(raw);
  plan.dropped = raw.length - read.length;
  const seen = new Set<string>();
  read.forEach((notice, index) => {
    if (seen.has(notice.id)) {
      plan.dropped += 1;
      return;
    }
    seen.add(notice.id);
    reportTimes(notice, plan.normalised);
    plan.notices.push(withUniqueEntryIds(notice, plan.normalised));
    // Only a clean read lines up one to one with the file's items.
    plan.sources.set(notice.id, strict ? raw[index] : notice);
  });
  return plan;
}

function readMarker(value: string | undefined): ImportMarker | null {
  if (value === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) && typeof parsed.sha === "string" ? (parsed as unknown as ImportMarker) : null;
  } catch {
    return null;
  }
}

/** The row the import would store for a notice from the file (no author, nothing superseded). */
function fileRow(notice: Notice): NoticeRow {
  return {
    ...noticeRowData(notice, null),
    entries: notice.entries.map((entry, seq) => ({ ...entryRowData(notice.id, entry, seq, null), supersededAt: null })),
  };
}

const shown = (row: NoticeRow): string => JSON.stringify(noticesFromRows([row])[0] ?? null);

/** Who posted each notice, from its oldest surviving "create" audit row. */
async function creatorsOf(tx: Prisma.TransactionClient, ids: string[]): Promise<Map<string, NoticeActor>> {
  const creators = new Map<string, NoticeActor>();
  if (ids.length === 0) return creators;
  const rows = await tx.auditLog.findMany({
    where: { resource: "status-notice", action: "create", resourceId: { in: ids } },
    orderBy: { createdAt: "asc" },
    select: { resourceId: true, userId: true, username: true, details: true },
  });
  for (const row of rows) {
    if (row.resourceId === null || creators.has(row.resourceId)) continue;
    const details = isRecord(row.details) ? row.details : {};
    if (row.userId) {
      creators.set(row.resourceId, { ref: `user:${row.userId}`, name: row.username ?? "" });
    } else if (typeof details.actor === "string" && details.actor !== "") {
      creators.set(row.resourceId, { ref: details.actor.slice(0, 80), name: typeof details.name === "string" ? details.name.slice(0, 120) : "" });
    }
  }
  return creators;
}

/**
 * The transaction body: lock, look at the marker again, insert what is new,
 * record what differs, write the marker.
 *
 * ASSUMPTIONS: `plan` came from planLegacyImport (unique notice ids, unique entry
 * ids per notice). FAILURE MODES: any error rolls the whole run back (see the
 * module comment); nothing here catches.
 */
async function importInTransaction(tx: Prisma.TransactionClient, plan: ImportPlan): Promise<ImportMarker> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${NOTICE_STORE_LOCK}::bigint)`;
  // Another process may have finished the same import while this one waited for the lock.
  const current = readMarker((await tx.systemSettings.findUnique({ where: { key: IMPORT_MARKER_KEY } }))?.value);
  if (current?.sha === plan.sha) return current;

  const ids = plan.notices.map((n) => n.id);
  const existing = ids.length === 0 ? [] : await tx.statusNotice.findMany({ where: { id: { in: ids } }, include: { entries: true } });
  const stored = new Map(existing.map((row) => [row.id, row]));
  const fresh = plan.notices.filter((n) => !stored.has(n.id));
  const creators = await creatorsOf(tx, fresh.map((n) => n.id));

  // Oldest first, one at a time, so `ord` follows the file's order exactly.
  for (const notice of [...fresh].reverse()) {
    await tx.statusNotice.create({ data: noticeRowData(notice, creators.get(notice.id) ?? null) });
  }
  const entries = fresh.flatMap((notice) =>
    // The creator wrote the first entry; later entries have no author on record.
    notice.entries.map((entry, seq) => entryRowData(notice.id, entry, seq, seq === 0 ? creators.get(notice.id) ?? null : null)),
  );
  if (entries.length > 0) await tx.statusNoticeEntry.createMany({ data: entries });

  const conflicts = plan.notices
    .filter((notice) => { const row = stored.get(notice.id); return row !== undefined && shown(row) !== shown(fileRow(notice)); })
    .map((notice) => ({
      noticeId: notice.id,
      fileSha: plan.sha,
      fileJson: JSON.parse(JSON.stringify(plan.sources.get(notice.id) ?? notice)) as Prisma.InputJsonValue,
    }));
  if (conflicts.length > 0) await tx.statusNoticeImportConflict.createMany({ data: conflicts });

  const marker: ImportMarker = {
    sha: plan.sha,
    at: new Date().toISOString(),
    notices: fresh.length,
    entries: entries.length,
    dropped: plan.dropped,
    unreadable: plan.unreadable,
    normalised: plan.normalised.slice(0, MAX_REPORTED),
    conflicts: conflicts.length,
  };
  const value = JSON.stringify(marker);
  await tx.systemSettings.upsert({ where: { key: IMPORT_MARKER_KEY }, update: { value }, create: { key: IMPORT_MARKER_KEY, value } });
  return marker;
}

async function runLegacyImport(): Promise<ImportMarker> {
  const state = noticeState();
  // The marker first: once it has been seen the database is the truth, whatever happens to the file.
  const seen = readMarker((await prisma.systemSettings.findUnique({ where: { key: IMPORT_MARKER_KEY } }))?.value);
  if (seen) state.markerSeen = true;

  let bytes: Buffer | null;
  try {
    bytes = await readLegacyFileBytes();
  } catch (error) {
    if (!seen) throw error;
    console.error("[status-notices] The legacy notices file could not be read; the import already made stands:", error);
    return seen;
  }
  const plan = planLegacyImport(bytes);
  if (seen?.sha === plan.sha) return seen;

  if (plan.unreadable) console.error("[status-notices] The legacy notices file is not a list of notices; nothing was imported from it.");
  if (plan.dropped > 0) console.error(`[status-notices] ${plan.dropped} item(s) in the legacy notices file could not be imported.`);

  const marker = await prisma.$transaction((tx) => importInTransaction(tx, plan), { maxWait: 5000, timeout: 30000 });
  state.markerSeen = true;
  // What was read before the import may be the file's list or an older database read.
  state.cache = null;
  state.inFlight = null;
  state.writes += 1;
  if (marker.notices > 0 || marker.conflicts > 0 || marker.normalised.length > 0) {
    console.warn(
      `[status-notices] Legacy import: ${marker.notices} notice(s) and ${marker.entries} entr(ies) added, ` +
      `${marker.conflicts} conflict(s) recorded, ${marker.normalised.length} value(s) normalised.`,
    );
  }
  if (marker.conflicts > 0) {
    console.warn(
      `[status-notices] ${marker.conflicts} notice(s) changed in the legacy file were NOT applied — ` +
      "review status_notice_import_conflicts",
    );
  }
  return marker;
}

/**
 * Make sure the legacy file has been imported. Resolves with the marker; rejects
 * with NoticeStoreError when the import cannot run (see FAILURE MODES above).
 * One run at a time in this process; once it has succeeded it is not repeated
 * until the next boot. A failure is not retried for 30 seconds.
 */
export function ensureLegacyImport(): Promise<ImportMarker> {
  const state = noticeState();
  if (state.importResult !== null) return Promise.resolve(state.importResult as ImportMarker);
  if (state.importPromise !== null) return state.importPromise as Promise<ImportMarker>;
  if (state.importFailedAt !== null && Date.now() - state.importFailedAt < RETRY_AFTER_MS) {
    return Promise.reject(new NoticeStoreError());
  }
  const run = runLegacyImport()
    .then(
      (marker) => {
        state.importResult = marker;
        state.importFailedAt = null;
        return marker;
      },
      (error: unknown) => {
        state.importFailedAt = Date.now();
        console.error("[status-notices] The legacy notices import did not run; it will be tried again:", error);
        throw new NoticeStoreError();
      },
    )
    .finally(() => {
      if (state.importPromise === run) state.importPromise = null;
    });
  state.importPromise = run;
  return run;
}

/**
 * For server start: run the import but wait for it no longer than `capMs`, so a
 * database that is slow or down never holds up the boot. Never throws. An import
 * still running at the cap carries on; a failed one is retried by the next read or write.
 */
export async function bootLegacyImport(capMs = 10_000): Promise<void> {
  await settleWithin(ensureLegacyImport(), capMs, null);
}
