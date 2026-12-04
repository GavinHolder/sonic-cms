/**
 * Status notices — which photos visitors may be served right now.
 *
 * Server only. The authority for the public photo route: a map of every photo
 * that is on a message visitors can see, kept in this process and brought up to
 * date the moment a change is committed. A request for a photo never needs the
 * database while the photo is in the map.
 *
 * INVARIANTS:
 * 1. (I1) A photo is "live" only when it is attached, not detached, not expired,
 *    its message is neither superseded nor a closing message, and its notice is
 *    not removed. LIVE_WHERE is that rule for the database; liveMediaOf is the
 *    same rule for a notice already read.
 * 2. After a committed change to a notice (patchLiveMedia, called by the store),
 *    the map holds exactly the live photos of that notice: a removed notice, a
 *    corrected message or a detached photo stops being served at once.
 * 3. A "not live" answer is never remembered, so a photo attached a moment later
 *    is found. Only "live" answers are added to the map, and never one that was
 *    read while a change was being committed.
 * 4. An id that is not a UUID is refused before anything is looked up.
 * 5. When the database cannot be read, a photo is served only if the last good
 *    copy of the notices (memory, else disk) lists it. That copy is patched by
 *    the same committed changes, so it never lists a photo that was taken down
 *    through this process.
 *
 * ASSUMPTIONS:
 * 1. ONE server process. The map and the last good copy are patched in the
 *    process that made the change. With more than one process this map would
 *    need shared invalidation (a removed photo could be served by another
 *    process until its own map is rebuilt); that is out of scope and must be
 *    solved before a second app container is ever added.
 * 2. Every write to a notice goes through applyNoticeOp in this process.
 *
 * FAILURE MODES:
 * - Database down or slow (2 s limit) on a photo that is not in the map → the
 *   last good copy decides; a photo it does not list is "not found".
 * - The first full load fails → requests fall back to one lookup per photo, and
 *   the load is tried again at most every 30 seconds.
 * - A flood of made-up ids → each costs one indexed lookup; the route limits
 *   how many "not found" answers one address can cause.
 */

import { prisma } from "@/lib/prisma";
import type { Notice } from "@/lib/status-notices";
import { isNoticeMediaId } from "@/lib/status-notices-media-model";
import { noticeState, settleWithin } from "@/lib/status-notices-state";

export const LIVE_LOOKUP_TIMEOUT_MS = 2_000;
export const LIVE_LOAD_RETRY_MS = 30_000;
/** The first load reads at most this many photos (the newest); older ones are found one by one. */
export const LIVE_LOAD_LIMIT = 5_000;

export interface LiveMedia { noticeId: string; entryId: string }

/** The I1 rule as a database filter. */
export const LIVE_WHERE = {
  state: "ready",
  noticeId: { not: null },
  detachedAt: null,
  expiredAt: null,
  entry: { is: { supersededAt: null, closing: false, notice: { is: { deletedAt: null } } } },
} as const;

interface LiveState {
  map: Map<string, LiveMedia>;
  loaded: boolean;
  loading: Promise<void> | null;
  failedAt: number;
  /** Counts committed changes, so a read that started before one never puts back what the change took out. */
  patches: number;
}

type Holder = { __statusNoticeMediaLive?: LiveState };

function liveState(): LiveState {
  const holder = globalThis as Holder;
  holder.__statusNoticeMediaLive ??= { map: new Map(), loaded: false, loading: null, failedAt: 0, patches: 0 };
  return holder.__statusNoticeMediaLive;
}

/** Forget the map (tests only). */
export function resetLiveMedia(): void {
  delete (globalThis as Holder).__statusNoticeMediaLive;
}

/** The I1 rule for a notice already read through the model: every photo of every message that is not a closing message. */
export function liveMediaOf(notice: Notice): Array<[string, LiveMedia]> {
  return notice.entries.flatMap((entry) =>
    entry.closing ? [] : (entry.media ?? []).map((media): [string, LiveMedia] => [media.id, { noticeId: notice.id, entryId: entry.id }]),
  );
}

/**
 * Bring the map in line with a notice as it was just committed. `removed` = the
 * notice was deleted: none of its photos is live any more. Never throws.
 */
export function patchLiveMedia(notice: Notice, removed: boolean): void {
  const state = liveState();
  const { map } = state;
  state.patches += 1;
  for (const [id, live] of map) if (live.noticeId === notice.id) map.delete(id);
  if (removed) return;
  for (const [id, live] of liveMediaOf(notice)) map.set(id, live);
}

const FAILED = Symbol("lookup failed");

/** Read the newest live photos once. Never rejects; a failure is retried after LIVE_LOAD_RETRY_MS. */
function ensureLoaded(): Promise<void> {
  const state = liveState();
  if (state.loaded) return Promise.resolve();
  if (state.loading) return state.loading;
  if (Date.now() - state.failedAt < LIVE_LOAD_RETRY_MS) return Promise.resolve();
  const patchesAtStart = state.patches;
  const load = prisma.statusNoticeMedia
    .findMany({ where: LIVE_WHERE, select: { id: true, noticeId: true, entryId: true }, orderBy: { createdAt: "desc" }, take: LIVE_LOAD_LIMIT })
    .then((rows) => {
      // A change was committed while this read ran: what was read may be out of date. Read again next time.
      if (state.patches !== patchesAtStart) return;
      for (const row of rows) {
        if (row.noticeId !== null && row.entryId !== null && !state.map.has(row.id)) state.map.set(row.id, { noticeId: row.noticeId, entryId: row.entryId });
      }
      state.loaded = true;
    })
    .catch(() => { state.failedAt = Date.now(); })
    .finally(() => { state.loading = null; });
  state.loading = load;
  return load;
}

/**
 * Whether the last good copy of the notices THIS PROCESS holds lists the photo on
 * a message visitors see. Only the copy in memory, which every commit patches,
 * and never the file on disk: the file can be older than a removal (it is written
 * in the background, and a restart reads whatever was last written), so trusting
 * it could serve a photo that was already taken down. After a restart with the
 * database down, photos are therefore not served until the database answers.
 */
function inLastGood(id: string): boolean {
  return (noticeState().lastGood ?? []).some((notice) => liveMediaOf(notice).some(([mediaId]) => mediaId === id));
}

/** True when the map already says the photo is live (no database, no waiting). */
export function isKnownLiveMedia(id: string): boolean {
  return liveState().map.has(id);
}

/**
 * Whether visitors may be served this photo right now. Never throws.
 *
 * ASSUMPTIONS: `id` is whatever the URL carried (it is checked here).
 * FAILURE MODES: see the module comment.
 */
export async function isLiveNoticeMedia(id: string): Promise<boolean> {
  if (!isNoticeMediaId(id)) return false;
  const state = liveState();
  if (state.map.has(id)) return true;
  await settleWithin(ensureLoaded(), LIVE_LOOKUP_TIMEOUT_MS, null);
  if (state.map.has(id)) return true;

  const patchesAtStart = state.patches;
  const lookup = prisma.statusNoticeMedia.findFirst({ where: { id, ...LIVE_WHERE }, select: { id: true, noticeId: true, entryId: true } });
  const row = await settleWithin(lookup, LIVE_LOOKUP_TIMEOUT_MS, FAILED);
  if (row === FAILED) return inLastGood(id);
  if (row === null || row.noticeId === null || row.entryId === null) return false;
  // Remembered only when nothing was committed meanwhile; otherwise the next request asks again.
  if (state.patches === patchesAtStart) state.map.set(id, { noticeId: row.noticeId, entryId: row.entryId });
  return true;
}
