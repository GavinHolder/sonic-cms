/**
 * Content-based media typing for uploads.
 *
 * INVARIANTS:
 * 1. An uploaded file's type is decided ONLY by its leading bytes — never by the client's
 *    declared MIME type and never by the client's filename.
 * 2. A stored file's extension comes ONLY from extensionFor(<sniffed type>), so the extension
 *    on disk always agrees with the bytes and is always one of a fixed, inert set.
 * 3. No text format (SVG, XML, HTML, script) can ever be sniffed: every signature below is a
 *    binary magic number anchored at a fixed offset.
 */

/** Every type sniffMediaType can return. */
export type SniffedMediaType =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "image/gif"
  | "image/avif"
  | "image/tiff"
  | "video/mp4"
  | "video/webm"
  | "application/pdf";

export type MediaClass = "image" | "video" | "pdf";

/** How many leading bytes sniffMediaType needs to see. Callers may pass more. */
export const SNIFF_BYTES = 64;

const EXTENSIONS: Readonly<Record<SniffedMediaType, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/tiff": "tiff",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "application/pdf": "pdf",
};

/**
 * ISO-BMFF major brands accepted as MP4 video. Deliberately excluded: `qt  ` (QuickTime .mov is
 * a different container that browsers do not reliably play as video/mp4), `M4A ` (audio only),
 * `heic`/`heix` (HEIF stills) and 3GPP brands.
 */
const MP4_BRANDS: ReadonlySet<string> = new Set([
  "isom", "iso2", "iso3", "iso4", "iso5", "iso6",
  "mp41", "mp42", "avc1", "M4V ", "dash",
]);

/** ISO-BMFF major brands accepted as AVIF (still or image sequence). */
const AVIF_BRANDS: ReadonlySet<string> = new Set(["avif", "avis"]);

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((value, i) => bytes[offset + i] === value);
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string | null {
  if (bytes.length < offset + length) return null;
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i]);
  return out;
}

/**
 * True when an EBML header declares DocType "webm": element ID 0x42 0x82, a one-byte length
 * of 4, then the ASCII bytes `webm`. Matroska (.mkv) shares the EBML magic but declares
 * `matroska`, so it does not match.
 */
function hasWebmDocType(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, SNIFF_BYTES) - 7;
  for (let i = 4; i <= end; i++) {
    if (bytes[i] === 0x42 && bytes[i + 1] === 0x82 && bytes[i + 2] === 0x84) {
      return asciiAt(bytes, i + 3, 4) === "webm";
    }
  }
  return false;
}

/**
 * Decide what a file is from its leading bytes.
 *
 * ASSUMPTIONS:
 * 1. `bytes` starts at offset 0 of the file (the first SNIFF_BYTES bytes are enough).
 * 2. Matching is exact and case-sensitive; a signature must sit at its fixed offset, with no
 *    leading whitespace, BOM or comment.
 * 3. This only establishes the container/format family. It does NOT prove the rest of the
 *    file is well-formed — a PNG signature followed by junk is still "image/png". That is
 *    safe because the result only ever (a) picks an inert extension via extensionFor and
 *    (b) gates which decoder/serving type is used; the bytes are never served as markup.
 *
 * FAILURE MODES:
 * - Empty / truncated input            → null (caller must reject the upload).
 * - SVG, XML, HTML, script, plain text → null (no text signature exists here by design).
 * - ftyp box with an unlisted brand (QuickTime, HEIC, audio) → null.
 * - EBML that is not WebM (Matroska)   → null.
 * - Valid-looking header, corrupt body → typed by header; the image pipeline (sharp) then
 *   fails on decode and the caller reports the error. Nothing active is ever stored.
 * - A legitimate file with bytes before its signature (e.g. a PDF with a leading BOM) → null;
 *   accepted trade-off for an unambiguous rule.
 */
export function sniffMediaType(bytes: Uint8Array): SniffedMediaType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";

  const head6 = asciiAt(bytes, 0, 6);
  if (head6 === "GIF87a" || head6 === "GIF89a") return "image/gif";

  if (asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WEBP") return "image/webp";

  if (asciiAt(bytes, 4, 4) === "ftyp") {
    const brand = asciiAt(bytes, 8, 4);
    if (brand !== null && MP4_BRANDS.has(brand)) return "video/mp4";
    if (brand !== null && AVIF_BRANDS.has(brand)) return "image/avif";
    return null;
  }

  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return hasWebmDocType(bytes) ? "video/webm" : null;

  if (asciiAt(bytes, 0, 5) === "%PDF-") return "application/pdf";

  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) {
    return "image/tiff";
  }

  return null;
}

/** The only extension (no dot) a file of this sniffed type may be stored under. */
export function extensionFor(type: SniffedMediaType): string {
  return EXTENSIONS[type];
}

/**
 * Coarse class of a MIME type (declared or sniffed): image/* → "image", video/* → "video",
 * exactly application/pdf → "pdf", anything else → null. Used to reject an upload whose
 * content contradicts what the client declared (e.g. declared video, sniffed image).
 */
export function mediaClassOf(type: string): MediaClass | null {
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type === "application/pdf") return "pdf";
  return null;
}
