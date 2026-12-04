/**
 * Status notices — server-side store (PostgreSQL).
 *
 * The one place that reads and writes the status_notices / status_notice_entries
 * tables. Server only. The model and rules live in lib/status-notices.ts; the
 * row mapping in lib/status-notices-rows.ts; the one-off import of the old file
 * in lib/status-notices-import.ts.
 *
 * ASSUMPTIONS:
 * 1. Writes are rare (staff and the Telegram bot), so one global lock per write
 *    costs nothing. It also makes the store safe for more than one server process.
 * 2. Every writer in this process goes through applyNoticeOp, so the in-memory
 *    copies it patches after a commit stay true between database reads.
 *
 * INVARIANTS:
 * 1. Nothing is ever hard-deleted. Delete sets deletedAt/deletedBy; a replaced
 *    closing message is kept with supersededAt; an edited entry keeps its prior
 *    texts in `revisions`.
 * 2. A write stores ONLY the notice the operation names, by the operation's kind.
 *    The list a pure function returns is never compared or saved, so the 200 cap
 *    (capNotices) can hide an old notice from the list but never removes its row.
 * 3. Every write runs in one transaction whose first statement takes
 *    pg_advisory_xact_lock(NOTICE_STORE_LOCK): changes happen one at a time.
 * 4. A soft-deleted notice does not exist for readers or writers (NOT_FOUND).
 * 5. Display order is `ord` descending (newest first), never a timestamp.
 * 6. Photos named by a change are checked and claimed inside the same transaction,
 *    after the lock (lib/status-notices-media.ts); a refused photo refuses the
 *    whole change. No file is touched inside the transaction.
 * 7. A correction is recorded in `revisions` only when the text or the photos
 *    really changed; a photos-only correction never records an empty text.
 *
 * READS (readStatusNotices) never throw:
 * - Before the import marker has been seen (the import has not answered yet, or
 *   the database is down at start) → the last good copy saved on disk
 *   (lib/status-notices-lastgood.ts); only when there is none — the first
 *   cutover — the legacy file, read-only; then nothing.
 * - Otherwise every open notice plus the newest 200 resolved ones, read as ONE
 *   snapshot (a repeatable-read transaction), through the same lenient reader
 *   the file store used; cached for 15 s; one query at a time.
 *
 * WAITING ON THE IMPORT (only before the marker has been seen):
 * - A read with a saved last good copy waits 250 ms: it already has a true list
 *   to show, so there is nothing to gain from holding the visitor.
 * - A read with none waits the full 2 s. That is the first boot and the first
 *   cutover, where the only other answers are the legacy file or an empty list,
 *   and the import is normally a moment from finishing. Once the import has
 *   failed it rejects at once for 30 s, so this is not paid on every request.
 * - A write waits 5 s, then throws NoticeStoreError.
 *
 * FAILURE MODES:
 * - Database down, hung (2 s limit) or tables missing on a read → the last good
 *   copy is served, with no time limit: no write can succeed meanwhile, so it is
 *   still the truth. It is then served from memory for the 15 s cache time, so
 *   the following requests do not each wait 2 s. After a restart the copy comes
 *   from disk. An empty list only when neither exists.
 * - Database fails after a write → the last good copy already holds that write
 *   (it is patched on commit, in memory and on disk), so a resolved outage is
 *   not shown as open.
 * - Any failure inside a write → the transaction rolls back and NoticeStoreError
 *   is thrown (the routes answer 500); nothing is half-saved.
 * - The legacy import has not finished within 5 s → writes throw NoticeStoreError.
 */

import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { MAX_NOTICES, NoticeStoreError, capNotices, type Notice, type NoticeChange } from "@/lib/status-notices";
import { runNoticeOp, type NoticeActor, type NoticeOp } from "@/lib/status-notices-ops";
import { NOTICE_INCLUDE, entryRowData, noticeFromRowStrict, noticeRowData, noticeSearchText, noticesFromRows } from "@/lib/status-notices-rows";
import { attachMedia, replaceEntryMedia, resolveClaimableMedia, storedMediaIds, type StoredNoticeWithMedia } from "@/lib/status-notices-media";
import { patchLiveMedia } from "@/lib/status-notices-media-live";
import { sameMediaIds } from "@/lib/status-notices-media-model";
import { ensureLegacyImport } from "@/lib/status-notices-import";
import { readLegacyFileLenient } from "@/lib/status-notices-legacy";
import { readLastGoodFile, saveLastGood } from "@/lib/status-notices-lastgood";
import { NOTICE_STORE_LOCK, noticeState, settleWithin } from "@/lib/status-notices-state";

export type { NoticeActor, NoticeOp } from "@/lib/status-notices-ops";

export const READ_CACHE_MS = 15_000;
export const READ_TIMEOUT_MS = 2_000;
/** How long a read that already has a saved last good copy waits on the import. */
export const IMPORT_WAIT_READ_MS = 250;
/** How long a write waits on the import before it fails. */
export const IMPORT_WAIT_WRITE_MS = 5_000;
const LOG_EVERY_MS = 60_000;
const LIVE = { deletedAt: null } as const;
const TIMED_OUT = Symbol("timed out");
const NOT_READY = Symbol("import not ready");

// ── Reads ───────────────────────────────────────────────────────────────────

/** Every open notice plus the newest MAX_NOTICES resolved ones, newest first. */
async function queryNotices(): Promise<Notice[]> {
  // One snapshot for both queries, so a notice closed in between is in exactly one of them.
  const [open, resolved] = await prisma.$transaction(
    [
      prisma.statusNotice.findMany({ where: { ...LIVE, status: { not: "resolved" } }, include: NOTICE_INCLUDE, orderBy: { ord: "desc" } }),
      prisma.statusNotice.findMany({ where: { ...LIVE, status: "resolved" }, include: NOTICE_INCLUDE, orderBy: { ord: "desc" }, take: MAX_NOTICES }),
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  const rows = [...open, ...resolved].sort((a, b) => (a.ord < b.ord ? 1 : a.ord > b.ord ? -1 : 0));
  return noticesFromRows(rows);
}

/** One database read shared by everyone who asks while it runs. Its result is kept unless a write landed meanwhile. */
function sharedQuery(): Promise<Notice[]> {
  const state = noticeState();
  if (state.inFlight) return state.inFlight;
  const writesAtStart = state.writes;
  const query = queryNotices()
    .then((notices) => {
      if (state.writes === writesAtStart) {
        state.cache = { at: Date.now(), notices };
        state.lastGood = notices;
        void saveLastGood(notices);
      }
      return notices;
    })
    .finally(() => {
      if (state.inFlight === query) state.inFlight = null;
    });
  state.inFlight = query;
  return query;
}

function logReadFailure(reason: unknown): void {
  const state = noticeState();
  if (Date.now() - state.lastLogAt < LOG_EVERY_MS) return;
  state.lastLogAt = Date.now();
  console.error("[status-notices] Notices could not be read from the database; showing the last good copy:", reason);
}

/** Every notice staff and visitors may be shown. Never throws; see READS and FAILURE MODES above. */
export async function readStatusNotices(): Promise<Notice[]> {
  const state = noticeState();
  if (!state.markerSeen) {
    // Normally settled at boot. Otherwise give the import a moment (see WAITING ON THE IMPORT).
    const saved = await readLastGoodFile();
    await settleWithin(ensureLegacyImport(), saved ? IMPORT_WAIT_READ_MS : READ_TIMEOUT_MS, null);
    // The legacy file only when nothing newer was ever saved: it is frozen at cutover.
    if (!state.markerSeen) return saved ?? readLegacyFileLenient();
  }
  const fresh = () => (state.cache && Date.now() - state.cache.at < READ_CACHE_MS ? state.cache.notices : null);
  const cached = fresh();
  if (cached) return cached;

  let failure: unknown = TIMED_OUT;
  const query = sharedQuery().catch((error: unknown) => {
    failure = error;
    return TIMED_OUT;
  });
  const result = await settleWithin(query, READ_TIMEOUT_MS, TIMED_OUT);
  if (result !== TIMED_OUT) return result as Notice[];
  logReadFailure(failure === TIMED_OUT ? "no answer within 2 seconds" : failure);
  // After a restart nothing is in memory yet: the copy saved on disk is the last truth known.
  state.lastGood ??= await readLastGoodFile();
  if (state.lastGood === null) return [];
  // Serve it from memory for the cache time, so each request does not wait on the database again.
  // (The read still running replaces this if it answers; a write patches it.)
  const answered = fresh();
  if (answered) return answered;
  state.cache = { at: Date.now(), notices: state.lastGood };
  return state.lastGood;
}

// ── Writes ──────────────────────────────────────────────────────────────────

type Tx = Prisma.TransactionClient;
type StoredNotice = StoredNoticeWithMedia;

const LIMIT: NoticeChange = { ok: false, code: "LIMIT", message: "Too many open updates. Resolve some first." };

function opNoticeId(op: NoticeOp): string | null {
  return op.kind === "create" ? null : op.noticeId;
}

/**
 * Store one accepted change. `after` is the notice the pure function returned;
 * `before` is the stored row it was worked out from (null only for create).
 *
 * ASSUMPTIONS: called inside the write transaction, after the lock; `after` came
 * from runNoticeOp on exactly `before`; any `mediaIds` on the op passed
 * resolveClaimableMedia in this transaction. FAILURE MODES: any database error,
 * and a photo that could not be claimed, is thrown to the caller, which rolls the
 * transaction back.
 */
async function persistNoticeOp(tx: Tx, op: NoticeOp, before: StoredNotice | null, after: Notice, actor: NoticeActor, now: Date): Promise<void> {
  if (op.kind === "create") {
    await tx.statusNotice.create({ data: noticeRowData(after, actor) });
    await tx.statusNoticeEntry.create({ data: entryRowData(after.id, after.entries[0], 0, actor) });
    await attachMedia(tx, after.id, after.entries[0].id, op.mediaIds ?? [], actor, now);
    return;
  }
  if (before === null) throw new NoticeStoreError();
  const where = { id: before.id };
  // Superseded rows keep their seq, so the next one is above every row ever stored.
  const nextSeq = before.entries.reduce((max, entry) => Math.max(max, entry.seq), -1) + 1;
  const newest = after.entries[after.entries.length - 1];

  switch (op.kind) {
    case "add_entry":
      await tx.statusNoticeEntry.create({ data: entryRowData(before.id, newest, nextSeq, actor) });
      await attachMedia(tx, before.id, newest.id, op.mediaIds ?? [], actor, now);
      return;
    case "edit_entry": {
      const stored = before.entries.find((entry) => entry.id === op.entryId && entry.supersededAt === null);
      const edited = after.entries.find((entry) => entry.id === op.entryId);
      if (!stored || !edited) throw new NoticeStoreError();
      // Text and photos are saved independently: either may change without the other.
      const priorMediaIds = storedMediaIds(stored);
      const textChanged = stored.text !== edited.text;
      const mediaChanged = op.mediaIds !== undefined && !sameMediaIds(priorMediaIds, op.mediaIds);
      if (!textChanged && !mediaChanged) return;
      const prior = Array.isArray(stored.revisions) ? stored.revisions : [];
      // `text` only when the text changed, `priorMediaIds` only when the photos did.
      const revision = {
        ...(textChanged ? { text: stored.text } : {}),
        at: now.toISOString(),
        authorRef: actor?.ref ?? null,
        authorName: actor?.name ?? null,
        ...(mediaChanged ? { priorMediaIds } : {}),
      };
      await tx.statusNoticeEntry.update({
        where: { noticeId_id: { noticeId: before.id, id: op.entryId } },
        data: { ...(textChanged ? { text: edited.text } : {}), revisions: [...prior, revision] as Prisma.InputJsonValue },
      });
      if (mediaChanged) await replaceEntryMedia(tx, before.id, op.entryId, op.mediaIds ?? [], priorMediaIds, actor, now);
      return;
    }
    case "close":
      await tx.statusNotice.update({ where, data: { status: after.status, resolvedAt: new Date(after.resolvedAt ?? now) } });
      // The closing message of an earlier close is replaced for readers, and kept as a record.
      await tx.statusNoticeEntry.updateMany({ where: { noticeId: before.id, closing: true, supersededAt: null }, data: { supersededAt: now } });
      await tx.statusNoticeEntry.create({ data: entryRowData(before.id, newest, nextSeq, actor) });
      return;
    case "reopen":
      await tx.statusNotice.update({ where, data: { status: after.status, resolvedAt: null } });
      return;
    case "schedule":
      await tx.statusNotice.update({
        where,
        data: {
          scheduledStart: after.scheduledStart === null ? null : new Date(after.scheduledStart),
          scheduledEnd: after.scheduledEnd === null ? null : new Date(after.scheduledEnd),
        },
      });
      return;
    case "delete":
      await tx.statusNotice.update({ where, data: { deletedAt: now, deletedBy: actor?.ref ?? null } });
      return;
  }
}

/** Bring the in-memory copies in line with a committed change (see FAILURE MODES: database fails after a write). */
function rememberChange(op: NoticeOp, notice: Notice): void {
  const state = noticeState();
  state.writes += 1;
  state.inFlight = null;
  const apply = (list: Notice[]): Notice[] | null => {
    if (op.kind === "create") {
      const next = [notice, ...list];
      return capNotices(next) ?? next;
    }
    // A notice outside the list that is shown (an old resolved one): only the database knows where it goes.
    if (!list.some((n) => n.id === notice.id)) return null;
    return op.kind === "delete" ? list.filter((n) => n.id !== notice.id) : list.map((n) => (n.id === notice.id ? notice : n));
  };
  if (state.cache) {
    const next = apply(state.cache.notices);
    state.cache = next ? { at: state.cache.at, notices: next } : null;
  }
  if (state.lastGood) {
    state.lastGood = apply(state.lastGood) ?? state.lastGood;
    void saveLastGood(state.lastGood);
  }
  // Which photos visitors may be served follows the committed notice at once (a removed notice: none).
  patchLiveMedia(notice, op.kind === "delete");
}

/**
 * Apply one change and save it. The rules are the unchanged pure functions in
 * lib/status-notices.ts, run on the one stored notice the change names (or on
 * nothing, for create). Changes run one at a time, across every server process.
 * A refused change (`ok: false`) writes nothing. Throws NoticeStoreError when
 * the store cannot be used; nothing is written then either.
 *
 * ASSUMPTIONS: `op` has passed the schemas in lib/status-notices-schemas.ts;
 * `actor` is who is signed in (or the linked Telegram chat), never request data.
 */
export async function applyNoticeOp(op: NoticeOp, actor: NoticeActor): Promise<NoticeChange> {
  // An import that hangs must not hold a write (and the person waiting on it) for ever.
  if ((await settleWithin(ensureLegacyImport(), IMPORT_WAIT_WRITE_MS, NOT_READY)) === NOT_READY) throw new NoticeStoreError();
  let result: NoticeChange;
  try {
    result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${NOTICE_STORE_LOCK}::bigint)`;
      // Taken once the lock is held: a change that waited for another writer is timed after it, not before.
      const now = new Date();
      const id = opNoticeId(op);
      const before = id === null ? null : await tx.statusNotice.findFirst({ where: { id, ...LIVE }, include: NOTICE_INCLUDE });
      if (op.kind === "create" && (await tx.statusNotice.count({ where: { ...LIVE, status: { not: "resolved" } } })) >= MAX_NOTICES) {
        return LIMIT;
      }
      // Photos are checked here, under the lock, and claimed in persistNoticeOp: a refusal writes nothing.
      const claim = await resolveClaimableMedia(tx, op, before, actor, now);
      if (!claim.ok) return claim.change;
      const change = runNoticeOp(before ? [noticeFromRowStrict(before)] : [], op, { now: now.toISOString(), newId: () => randomUUID() }, claim.media);
      if (change.ok) {
        await persistNoticeOp(tx, op, before, change.notice, actor, now);
        // The messages changed, so what the history search looks through changes with them (create sets its own).
        if (op.kind === "add_entry" || op.kind === "edit_entry" || op.kind === "close") {
          await tx.statusNotice.update({ where: { id: change.notice.id }, data: { searchText: noticeSearchText(change.notice) } });
        }
      }
      return change;
    }, { maxWait: 2000, timeout: 5000 });
  } catch (error) {
    console.error("[status-notices] A notice change could not be saved:", error);
    throw new NoticeStoreError();
  }
  if (result.ok) rememberChange(op, result.notice);
  return result;
}
