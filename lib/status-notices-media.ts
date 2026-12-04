/**
 * Status notices — photos: who may put which photo on which message.
 *
 * Server only. Called by the store (lib/status-notices-server.ts) inside its
 * write transaction, after the store lock is held. Uploading is
 * lib/status-notices-media-upload.ts; files are lib/status-notices-media-store.ts;
 * serving is lib/status-notices-media-serve.ts and -live.ts; the model is
 * lib/status-notices-media-model.ts.
 *
 * A photo row is PENDING (uploaded, on no message: noticeId NULL), then ATTACHED
 * (noticeId + entryId + position set), then possibly DETACHED (detachedAt set,
 * position NULL; it keeps pointing at the message it was on, as a record).
 *
 * INVARIANTS (I-numbers as in docs/decisions/2026-12-04-notice-media.md):
 * I1. Visitors are served a photo only for the committed state: attached, not
 *     detached, not expired, its message not superseded and not a closing
 *     message, its notice not removed. (Enforced in lib/status-notices-media-live.ts.)
 * I2. A notice carries {id, kind, width, height} of a photo and nothing else.
 * I3. A message without photos is stored and sent exactly as before photos existed.
 * I4. Every stored byte was produced by lib/media/image.ts.
 * I5. File names are server UUIDs plus a fixed suffix; a client name is never a path.
 * I6. Photo rows are never deleted. Only a pending row that was never attached is
 *     expired, after 24 hours, and only then are its files removed.
 * I7. A message has at most MAX_MEDIA_PER_ENTRY photos at positions 0..n-1 with
 *     no gaps (also the unique index on noticeId + entryId + position).
 * I8. A pending photo can be claimed only by the person who uploaded it, once,
 *     inside the store's transaction under NOTICE_STORE_LOCK, by a conditional
 *     UPDATE that must change exactly one row. A detached photo is never claimed again.
 * I9. The legacy export never contains photos.
 * I10. A closing message and a superseded message never carry photos.
 * I11. noticeId and entryId of a photo row are always both set or both NULL
 *      (the foreign key alone would let a half-set row through).
 *
 * ASSUMPTIONS:
 * 1. Everything here runs on the transaction client it is given; it never opens
 *    its own transaction and never touches a file (the transaction has 5 seconds).
 * 2. `actor` comes from the verified session, never from the request body.
 * 3. `now` is the store's time for this change, taken after the lock.
 *
 * FAILURE MODES:
 * - A photo that is someone else's, expired, older than 23 hours, detached or
 *   unknown → the change is refused with one message that does not say which
 *   (no way to probe for ids); nothing is written.
 * - A photo that is on another message, or photos sent for a closing or
 *   superseded message → MEDIA_NOT_ALLOWED; nothing is written.
 * - The person's account was switched off or lowered below editor since they
 *   signed in → refused; nothing is written.
 * - A claim that does not change exactly one row (the clean-up expired the photo
 *   in the same moment) → NoticeStoreError, the whole change rolls back.
 */

import type { Prisma } from "@prisma/client";
import { hasRole } from "@/lib/auth";
import { NoticeStoreError, type NoticeChange } from "@/lib/status-notices";
import { MEDIA_NOT_ALLOWED, opMediaIds, type NoticeActor, type NoticeOp } from "@/lib/status-notices-ops";
import { MEDIA_UNAVAILABLE_MESSAGE, type NoticeMedia } from "@/lib/status-notices-media-model";
import type { NOTICE_INCLUDE } from "@/lib/status-notices-rows";

type Tx = Prisma.TransactionClient;
export type StoredNoticeWithMedia = Prisma.StatusNoticeGetPayload<{ include: typeof NOTICE_INCLUDE }>;

/** A pending photo can be put on a message for this long; the clean-up removes it at 24 hours. */
export const CLAIM_WINDOW_MS = 23 * 60 * 60 * 1000;

const USER_REF = /^user:(.+)$/;
const UNAVAILABLE: NoticeChange = { ok: false, code: "INVALID", message: MEDIA_UNAVAILABLE_MESSAGE, field: "mediaIds" };
const NOT_PERMITTED: NoticeChange = { ok: false, code: "MEDIA_NOT_ALLOWED", message: "Your account can no longer add photos. Sign in again or ask an administrator.", field: "mediaIds" };

/**
 * Whether `ref` ("user:<id>") is a real account that is switched on and is an
 * editor or above RIGHT NOW. The session token alone is good for 8 hours after
 * an account is switched off, so every photo upload and every claim asks again.
 * A Telegram chat, a missing account, or a database error is "no".
 */
export async function isLiveEditor(db: Pick<Tx, "user">, ref: string | null | undefined): Promise<boolean> {
  const id = USER_REF.exec(ref ?? "")?.[1];
  if (!id) return false;
  const user = await db.user.findUnique({ where: { id }, select: { isActive: true, role: true } });
  return user !== null && user.isActive === true && hasRole(user.role, "EDITOR");
}

export type MediaClaim = { ok: true; media: NoticeMedia[] | undefined } | { ok: false; change: NoticeChange };

/** The ids of the photos now on one stored entry, in order. */
export function storedMediaIds(entry: { media?: Array<{ id: string; position: number | null }> }): string[] {
  return [...(entry.media ?? [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((m) => m.id);
}

/**
 * Check the photos an op names and turn them into what the pure rules need.
 * `media: undefined` = the op does not touch photos. Writes nothing.
 *
 * ASSUMPTIONS: called after the store lock is taken; `before` is the stored
 * notice the op names (null for create, or when it does not exist); the ids have
 * the shape checked by lib/status-notices-schemas.ts (UUIDs, unique, at most 4).
 *
 * FAILURE MODES: see the module comment. Every refusal is `ok: false` with the
 * answer to give; none of them throws.
 */
export async function resolveClaimableMedia(tx: Tx, op: NoticeOp, before: StoredNoticeWithMedia | null, actor: NoticeActor, now: Date): Promise<MediaClaim> {
  const ids = opMediaIds(op);
  if (ids === undefined) return { ok: true, media: undefined };
  // A notice that does not exist is the pure rules' NOT_FOUND to give, and nothing is claimed.
  if (op.kind !== "create" && before === null) return { ok: true, media: undefined };

  const target = op.kind === "edit_entry" ? before?.entries.find((entry) => entry.id === op.entryId) : undefined;
  // "No photos" for a message that has none changes nothing about photos: it is the same as
  // not mentioning them. Decided before every other check, so a client that always sends
  // `mediaIds: []` can still correct the text of a closing message, and a change without
  // photos never asks the database about the account.
  if (ids.length === 0 && (target === undefined || storedMediaIds(target).length === 0)) return { ok: true, media: undefined };
  if (target && (target.closing || target.supersededAt !== null)) return { ok: false, change: MEDIA_NOT_ALLOWED };
  if (!(await isLiveEditor(tx, actor?.ref))) return { ok: false, change: NOT_PERMITTED };
  if (ids.length === 0) return { ok: true, media: [] };
  if (new Set(ids).size !== ids.length) return { ok: false, change: UNAVAILABLE };

  const rows = await tx.statusNoticeMedia.findMany({ where: { id: { in: ids } } });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const oldest = now.getTime() - CLAIM_WINDOW_MS;
  const media: NoticeMedia[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row || row.state !== "ready" || row.kind !== "image" || row.expiredAt !== null || row.detachedAt !== null) return { ok: false, change: UNAVAILABLE };
    const onThisEntry = target !== undefined && before !== null && row.noticeId === before.id && row.entryId === target.id;
    if (row.noticeId !== null || row.entryId !== null) {
      // On a message already: fine only when it is the very message being corrected.
      if (!onThisEntry) return { ok: false, change: MEDIA_NOT_ALLOWED };
    } else if (row.uploadedByRef !== actor?.ref || row.createdAt.getTime() <= oldest) {
      return { ok: false, change: UNAVAILABLE };
    }
    media.push({ id: row.id, kind: "image", width: row.width, height: row.height });
  }
  return { ok: true, media };
}

/**
 * Claim one pending photo for a message at `position` (I8). Throws
 * NoticeStoreError unless exactly one row changed, which rolls the whole change back.
 */
async function claimMedia(tx: Tx, noticeId: string, entryId: string, id: string, position: number, actor: NoticeActor, now: Date): Promise<void> {
  if (!actor) throw new NoticeStoreError();
  const claimed = await tx.statusNoticeMedia.updateMany({
    where: {
      id,
      noticeId: null,
      entryId: null,
      expiredAt: null,
      detachedAt: null,
      state: "ready",
      uploadedByRef: actor.ref,
      createdAt: { gt: new Date(now.getTime() - CLAIM_WINDOW_MS) },
    },
    // Both set in the one statement, never one without the other (I11).
    data: { noticeId, entryId, position, attachedAt: now, attachedByRef: actor.ref },
  });
  if (claimed.count !== 1) throw new NoticeStoreError();
}

/** Put pending photos on a new message, in the order given (positions 0..n-1). */
export async function attachMedia(tx: Tx, noticeId: string, entryId: string, ids: readonly string[], actor: NoticeActor, now: Date): Promise<void> {
  for (const [position, id] of ids.entries()) await claimMedia(tx, noticeId, entryId, id, position, actor, now);
}

/** Take every photo off a message except `keepIds`. The rows and files are kept; visitors stop being served them. */
export async function detachMedia(tx: Tx, noticeId: string, entryId: string, keepIds: readonly string[], actor: NoticeActor, now: Date): Promise<void> {
  await tx.statusNoticeMedia.updateMany({
    where: { noticeId, entryId, detachedAt: null, id: { notIn: [...keepIds] } },
    data: { detachedAt: now, detachedByRef: actor?.ref ?? null, position: null },
  });
}

/**
 * Make `ids` (in this order) the photos of an existing message: detach the ones
 * left out, keep the ones already there, claim the new ones.
 *
 * ASSUMPTIONS: `ids` passed resolveClaimableMedia for this same message in this
 * same transaction; `current` = the ids on the message now.
 * Positions are cleared first and then set one by one: the unique index is
 * checked row by row, so a straight swap of two positions would collide.
 */
export async function replaceEntryMedia(tx: Tx, noticeId: string, entryId: string, ids: readonly string[], current: readonly string[], actor: NoticeActor, now: Date): Promise<void> {
  await detachMedia(tx, noticeId, entryId, ids, actor, now);
  await tx.statusNoticeMedia.updateMany({ where: { noticeId, entryId, detachedAt: null }, data: { position: null } });
  for (const [position, id] of ids.entries()) {
    if (!current.includes(id)) {
      await claimMedia(tx, noticeId, entryId, id, position, actor, now);
      continue;
    }
    const moved = await tx.statusNoticeMedia.updateMany({ where: { id, noticeId, entryId, detachedAt: null, expiredAt: null }, data: { position } });
    if (moved.count !== 1) throw new NoticeStoreError();
  }
}
