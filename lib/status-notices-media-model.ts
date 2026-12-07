/**
 * Status notices — photos on a message: the model and its readers.
 *
 * Pure and isomorphic (no fs, no fetch, no DOM, no zod), like lib/status-notices.ts,
 * which reads entries through this module. Uploading, claiming and serving live
 * in the server-only lib/status-notices-media*.ts modules.
 *
 * INVARIANTS:
 * 1. What a notice carries about a photo is exactly {id, kind, width, height}.
 *    File paths, names, sizes, hashes and who uploaded it never enter the model,
 *    so they can never reach a visitor (the public shape is the same four fields).
 * 2. An entry without photos has NO `media` key at all, and when it has photos
 *    `media` is the LAST key: a notice without photos serialises exactly as it
 *    did before photos existed.
 * 3. An entry has at most MAX_MEDIA_PER_ENTRY photos.
 * 4. A closing message never carries photos.
 * 5. Reading is an allow-list: an item that is not well-formed is dropped, never
 *    repaired and never thrown on.
 */

export const MAX_MEDIA_PER_ENTRY = 4;
/** Longest side a stored photo can have (the upload pipeline stores far less). */
export const MAX_MEDIA_DIMENSION = 20_000;

/**
 * What a photo may be when it is uploaded. THE one definition: the upload route,
 * the image converter and the admin composer all read these two from here.
 */
export const NOTICE_PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const NOTICE_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type NoticePhotoType = (typeof NOTICE_PHOTO_TYPES)[number];

export interface NoticeMedia {
  /** Server-made UUID: the only handle on the files. */
  id: string;
  kind: "image";
  /** Pixel size of the full copy, so the page can reserve the space. */
  width: number;
  height: number;
}

/** What visitors are sent. Deliberately the same four fields and nothing else. */
export interface PublicNoticeMedia {
  id: string;
  kind: "image";
  width: number;
  height: number;
}

export const MEDIA_NOT_ALLOWED_MESSAGE = "Photos cannot be added to this message.";
export const MEDIA_UNAVAILABLE_MESSAGE = "One of the photos is no longer available. Remove it and add it again.";
export const MEDIA_TOO_MANY_MESSAGE = `Up to ${MAX_MEDIA_PER_ENTRY} photos per message.`;

/** The two stored sizes of a photo. THE one definition: paths, URLs and routes all read it from here. */
export const NOTICE_MEDIA_VARIANTS = ["full", "thumb"] as const;
export type NoticeMediaVariant = (typeof NOTICE_MEDIA_VARIANTS)[number];

export function isNoticeMediaVariant(value: unknown): value is NoticeMediaVariant {
  return typeof value === "string" && (NOTICE_MEDIA_VARIANTS as readonly string[]).includes(value);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A lower-case UUID, the only form the server makes. Anything else is never looked up. */
export function isNoticeMediaId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isDimension = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_MEDIA_DIMENSION;

function readMediaItem(raw: unknown): NoticeMedia | null {
  if (!isRecord(raw) || !isNoticeMediaId(raw.id) || raw.kind !== "image" || !isDimension(raw.width) || !isDimension(raw.height)) return null;
  return { id: raw.id, kind: "image", width: raw.width, height: raw.height };
}

/**
 * The photos of one stored (or received) entry, leniently: anything that is not
 * a well-formed item is left out, a repeated id is kept once, and at most
 * MAX_MEDIA_PER_ENTRY are kept. Missing or not a list → none.
 */
export function readEntryMedia(raw: unknown): NoticeMedia[] {
  if (!Array.isArray(raw)) return [];
  const media: NoticeMedia[] = [];
  for (const item of raw.slice(0, MAX_MEDIA_PER_ENTRY * 4)) {
    const read = readMediaItem(item);
    if (read === null || media.some((m) => m.id === read.id)) continue;
    media.push(read);
    if (media.length === MAX_MEDIA_PER_ENTRY) break;
  }
  return media;
}

/**
 * For the strict reader (the write path): false when any entry of the raw list
 * names a photo whose id is not a UUID. Such a notice must not be written from,
 * because the photo it points at cannot be identified. An item that is malformed
 * in another way (a bad size) is simply not shown and does not block writes.
 */
export function entryMediaReadsClean(rawEntries: unknown): boolean {
  if (!Array.isArray(rawEntries)) return true;
  return rawEntries.every((entry) => {
    if (!isRecord(entry) || entry.media === undefined) return true;
    return Array.isArray(entry.media) && entry.media.every((item) => isRecord(item) && isNoticeMediaId(item.id));
  });
}

/**
 * `entry` with its photos set to `media`. `undefined` leaves the entry exactly as
 * it is; an empty list removes the key; otherwise `media` becomes the last key.
 */
export function withEntryMedia<E extends object>(entry: E, media: readonly NoticeMedia[] | undefined): E & { media?: NoticeMedia[] } {
  if (media === undefined) return entry;
  const { media: _dropped, ...rest } = entry as E & { media?: unknown };
  void _dropped;
  const copy = media.slice(0, MAX_MEDIA_PER_ENTRY).map((m) => ({ id: m.id, kind: m.kind, width: m.width, height: m.height }));
  return (copy.length === 0 ? rest : { ...rest, media: copy }) as E & { media?: NoticeMedia[] };
}

/** The visitor-safe copy of an entry's photos as a spreadable `{ media }`, or `{}` when it has none. */
export function publicMediaField(media: readonly NoticeMedia[] | undefined): { media?: PublicNoticeMedia[] } {
  if (media === undefined || media.length === 0) return {};
  return { media: media.map((m) => ({ id: m.id, kind: m.kind, width: m.width, height: m.height })) };
}

/** Same photos in the same order. */
export function sameMediaIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}
