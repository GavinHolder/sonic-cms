/**
 * Re-encode an untrusted photo into the two files that may be stored and served.
 *
 * Server only. THE one image re-encoder for files that must never be served as
 * they were uploaded (network status photos). Type detection is not done here:
 * the caller passes what lib/media/sniff.ts decided.
 *
 * INVARIANTS:
 * 1. Every output byte is produced by the WebP encoder from decoded pixels.
 *    Nothing of the input file is copied: appended payloads, polyglots and every
 *    metadata block (EXIF, GPS, XMP, ICC, comments) are gone.
 *    Never call withMetadata / keepMetadata / keepExif here.
 * 2. The decoder's own idea of the format must equal the sniffed type BEFORE any
 *    pixel is decoded.
 * 3. Input is bounded: at most NOTICE_IMAGE_MAX_PIXELS pixels, and every sharp
 *    pipeline has a time limit.
 * 4. Decoder error text never leaves this module (it can echo file content).
 * 5. The output is upright (EXIF orientation applied) and static (first frame of
 *    an animation).
 */

import sharp from "sharp";
import type { NoticePhotoType } from "@/lib/status-notices-media-model";

export const NOTICE_IMAGE_MAX_PIXELS = 40_000_000;
export const NOTICE_IMAGE_FULL_PX = 2048;
export const NOTICE_IMAGE_THUMB_PX = 480;
export const IMAGE_TIMEOUT_SECONDS = 30;

/** The accepted types are listed once, in lib/status-notices-media-model.ts (NOTICE_PHOTO_TYPES). */
export type PhotoType = NoticePhotoType;

/** What sharp's metadata() calls each accepted type. */
export const DECODER_FORMAT: Readonly<Record<PhotoType, string>> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
};

export function isPhotoType(type: string | null): type is PhotoType {
  return type !== null && Object.prototype.hasOwnProperty.call(DECODER_FORMAT, type);
}

export interface ReencodedImage {
  /** WebP, longest side at most NOTICE_IMAGE_FULL_PX. */
  full: Buffer;
  /** WebP, longest side at most NOTICE_IMAGE_THUMB_PX. */
  thumb: Buffer;
  /** Pixel size of `full`. */
  width: number;
  height: number;
}

export type ReencodeResult = { ok: true; image: ReencodedImage } | { ok: false; reason: "INVALID_FILE" | "TOO_LARGE_DIMENSIONS" };

const tooManyPixels = (error: unknown): boolean => error instanceof Error && /pixel limit/i.test(error.message);

/**
 * ASSUMPTIONS:
 * 1. `source` is the uploaded file (a server-made path, or its bytes) and
 *    `sniffed` is what sniffMediaType said its leading bytes are.
 * 2. The caller limits how many of these run at once (lib/media/semaphore.ts).
 *
 * FAILURE MODES (nothing is written by this function in any of them):
 * - Not decodable, truncated, or the decoder disagrees with `sniffed` → INVALID_FILE.
 * - More than NOTICE_IMAGE_MAX_PIXELS pixels (a decompression bomb) → TOO_LARGE_DIMENSIONS,
 *   decided from the header before pixels are decoded, and again by the decoder's own limit.
 * - Takes longer than IMAGE_TIMEOUT_SECONDS → INVALID_FILE.
 */
export async function reencodeImage(source: string | Buffer, sniffed: PhotoType): Promise<ReencodeResult> {
  const open = () => sharp(source, { limitInputPixels: NOTICE_IMAGE_MAX_PIXELS, failOn: "error", animated: false });
  try {
    const meta = await open().metadata();
    if (meta.format !== DECODER_FORMAT[sniffed]) return { ok: false, reason: "INVALID_FILE" };
    const [width, height] = [meta.width ?? 0, meta.height ?? 0];
    if (width < 1 || height < 1) return { ok: false, reason: "INVALID_FILE" };
    if (width * height > NOTICE_IMAGE_MAX_PIXELS) return { ok: false, reason: "TOO_LARGE_DIMENSIONS" };

    const full = await open()
      .rotate()
      .resize({ width: NOTICE_IMAGE_FULL_PX, height: NOTICE_IMAGE_FULL_PX, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .timeout({ seconds: IMAGE_TIMEOUT_SECONDS })
      .toBuffer({ resolveWithObject: true });
    // From the clean copy, never from the upload again.
    const thumb = await sharp(full.data, { limitInputPixels: NOTICE_IMAGE_MAX_PIXELS, failOn: "error" })
      .resize({ width: NOTICE_IMAGE_THUMB_PX, height: NOTICE_IMAGE_THUMB_PX, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 76 })
      .timeout({ seconds: IMAGE_TIMEOUT_SECONDS })
      .toBuffer();
    return { ok: true, image: { full: full.data, thumb, width: full.info.width, height: full.info.height } };
  } catch (error) {
    return { ok: false, reason: tooManyPixels(error) ? "TOO_LARGE_DIMENSIONS" : "INVALID_FILE" };
  }
}
