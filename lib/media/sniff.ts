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

/**
 * How many leading bytes the functions here need to see. Callers may pass more. Large enough
 * for an ftyp box with a long compatible-brand list and for an SVG prolog/doctype.
 */
export const SNIFF_BYTES = 4096;

/** An EBML DocType element sits in the first few dozen bytes; never scan further. */
const EBML_SCAN_BYTES = 64;
/** Upper bound on how much of an ftyp box is read for compatible brands (60 brands). */
const FTYP_SCAN_BYTES = 256;

export const MOV_NOT_SUPPORTED_MESSAGE = "MOV video isn't supported. Export it as MP4.";

/**
 * Hard stop, in seconds, for turning an untrusted SVG into a raster image. A small SVG can
 * describe an enormous amount of drawing work; without a limit one upload could hold a worker
 * for minutes. Applied only to SVG input, never to ordinary raster images.
 */
export const SVG_RASTER_TIMEOUT_SECONDS = 10;
export const SVG_TOO_COMPLEX_MESSAGE = "This SVG is too complex to convert. Simplify it or upload a PNG instead.";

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
 * ISO-BMFF brands accepted as MP4 video. A file is MP4 when its major brand OR any compatible
 * brand listed inside its ftyp box is one of these (phones and cameras often use a vendor or
 * 3GPP major brand and list `isom`/`mp42` as compatible).
 */
const MP4_BRANDS: ReadonlySet<string> = new Set([
  "isom", "iso2", "iso3", "iso4", "iso5", "iso6",
  "mp41", "mp42", "avc1", "M4V ", "dash",
]);

/**
 * Major brands that are never MP4 video, whatever they list as compatible: QuickTime (.mov is
 * a different container browsers do not reliably play as video/mp4), audio-only MPEG-4 and
 * HEIF/HEIC stills.
 */
const NON_VIDEO_MAJOR_BRANDS: ReadonlySet<string> = new Set([
  "qt  ", "M4A ", "M4B ", "M4P ", "heic", "heix", "hevc", "hevx", "mif1", "msf1",
]);

/** ISO-BMFF brands accepted as AVIF (still or image sequence). */
const AVIF_BRANDS: ReadonlySet<string> = new Set(["avif", "avis"]);
/** Generic HEIF majors that AVIF writers sometimes use, listing `avif` as compatible. */
const HEIF_CONTAINER_BRANDS: ReadonlySet<string> = new Set(["mif1", "msf1"]);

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
  const end = Math.min(bytes.length, EBML_SCAN_BYTES) - 7;
  for (let i = 4; i <= end; i++) {
    if (bytes[i] === 0x42 && bytes[i + 1] === 0x82 && bytes[i + 2] === 0x84) {
      return asciiAt(bytes, i + 3, 4) === "webm";
    }
  }
  return false;
}

/**
 * Read the brands of a leading ISO-BMFF `ftyp` box: the major brand and every compatible
 * brand that lies INSIDE the box (bounded by the box's own size field, the bytes supplied and
 * FTYP_SCAN_BYTES). Returns null when the file does not start with an ftyp box.
 */
function ftypBrands(bytes: Uint8Array): { major: string; compatible: string[] } | null {
  if (asciiAt(bytes, 4, 4) !== "ftyp") return null;
  const major = asciiAt(bytes, 8, 4);
  if (major === null) return null;

  const boxSize = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const end = Math.min(boxSize, bytes.length, FTYP_SCAN_BYTES);
  const compatible: string[] = [];
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    const brand = asciiAt(bytes, offset, 4);
    if (brand !== null) compatible.push(brand);
  }
  return { major, compatible };
}

/** True when the file is a QuickTime movie (.mov): an ftyp box whose major brand is `qt  `. */
export function isQuickTime(bytes: Uint8Array): boolean {
  return ftypBrands(bytes)?.major === "qt  ";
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
 * - ftyp box with no allow-listed major/compatible brand, or a QuickTime / audio-only / HEIC
 *   major brand → null.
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
    const brands = ftypBrands(bytes);
    if (brands === null) return null;
    const { major, compatible } = brands;
    if (AVIF_BRANDS.has(major)) return "image/avif";
    if (HEIF_CONTAINER_BRANDS.has(major) && compatible.some((b) => AVIF_BRANDS.has(b))) return "image/avif";
    if (NON_VIDEO_MAJOR_BRANDS.has(major)) return null;
    if (MP4_BRANDS.has(major) || compatible.some((b) => MP4_BRANDS.has(b))) return "video/mp4";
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

/**
 * SVG detection — SEPARATE from sniffMediaType on purpose, and used ONLY by the image path of
 * /api/media/upload-simple, where the bytes are handed to the image pipeline and re-encoded
 * to WebP. It must never be used to decide a stored extension or a served type: an SVG is
 * never stored or served as SVG.
 *
 * True when the text starts (after an optional UTF-8 BOM, whitespace, XML prolog, comments
 * and DOCTYPE) with an `<svg` root element.
 *
 * ASSUMPTIONS:
 * 1. `bytes` starts at offset 0 and the root element begins within SNIFF_BYTES.
 * 2. UTF-8 (or ASCII) text; other encodings are not recognised.
 *
 * FAILURE MODES:
 * - HTML, or any document whose root is not `<svg` → false.
 * - Root element beyond SNIFF_BYTES, or UTF-16 text → false (upload rejected).
 * - A file that passes but is not valid SVG → the image pipeline fails to decode it and the
 *   caller reports the error; nothing is stored.
 */
export function looksLikeSvg(bytes: Uint8Array): boolean {
  // Hand-written forward-only scanner: every step moves `i` forward (or returns), so the work
  // is linear in the at most SNIFF_BYTES examined. Do NOT replace this with a regex — nested
  // optional groups over comments/doctypes backtrack exponentially on hostile input.
  const text = new TextDecoder("utf-8").decode(bytes.subarray(0, SNIFF_BYTES));
  const end = text.length;
  let i = 0;

  const isSpace = (code: number) => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
  const skipSpace = () => {
    while (i < end && isSpace(text.charCodeAt(i))) i++;
  };
  /** Move past the next `terminator` found at or after `from`; false when there is none. */
  const skipPast = (terminator: string, from: number): boolean => {
    const at = text.indexOf(terminator, from);
    if (at < 0) return false;
    i = at + terminator.length;
    return true;
  };

  if (text.charCodeAt(0) === 0xfeff) i = 1; // BOM (TextDecoder normally strips it already)
  skipSpace();

  if (text.startsWith("<?xml", i)) {
    if (!skipPast("?>", i + 5)) return false;
    skipSpace();
  }

  let sawDoctype = false;
  for (;;) {
    if (text.startsWith("<!--", i)) {
      if (!skipPast("-->", i + 4)) return false;
    } else if (!sawDoctype && text.startsWith("<!DOCTYPE", i)) {
      sawDoctype = true;
      const close = text.indexOf(">", i + 9);
      if (close < 0) return false;
      const subset = text.indexOf("[", i + 9);
      if (subset >= 0 && subset < close) {
        // internal subset: `[ … ]` then the closing `>`
        if (!skipPast("]", subset + 1)) return false;
        skipSpace();
        if (text.charAt(i) !== ">") return false;
        i += 1;
      } else {
        i = close + 1;
      }
    } else {
      break;
    }
    skipSpace();
  }

  if (!text.startsWith("<svg", i)) return false;
  const next = text.charCodeAt(i + 4);
  return next === 0x3e /* > */ || next === 0x2f /* / */ || isSpace(next);
}

export type UploadVerdict =
  | { ok: true; type: SniffedMediaType; kind: MediaClass }
  | {
      ok: false;
      reason: "quicktime" | "unrecognised" | "not-allowed" | "class-mismatch";
      /** A specific user-facing message when there is one; otherwise the caller uses its own. */
      message: string | null;
    };

/**
 * The single accept/reject decision for an uploaded file, shared by both upload routes.
 *
 * ASSUMPTIONS:
 * 1. `bytes` are the leading bytes of the file (at least SNIFF_BYTES when the file is that long).
 * 2. `declaredType` is the client's claim and is used ONLY to reject contradictions — it never
 *    widens what is accepted and never names the stored file.
 * 3. `allowed` is the calling route's own list of acceptable sniffed types.
 *
 * FAILURE MODES (all → ok:false, caller stores nothing):
 * - QuickTime movie                     → "quicktime", with MOV_NOT_SUPPORTED_MESSAGE.
 * - Not a recognised media type         → "unrecognised".
 * - Recognised but not in `allowed`     → "not-allowed".
 * - Class differs from the declared one → "class-mismatch".
 */
export function classifyUpload(
  bytes: Uint8Array,
  declaredType: string,
  allowed: readonly string[]
): UploadVerdict {
  if (isQuickTime(bytes)) return { ok: false, reason: "quicktime", message: MOV_NOT_SUPPORTED_MESSAGE };

  const type = sniffMediaType(bytes);
  if (type === null) return { ok: false, reason: "unrecognised", message: null };
  if (!allowed.includes(type)) return { ok: false, reason: "not-allowed", message: null };

  const kind = mediaClassOf(type);
  if (kind === null || kind !== mediaClassOf(declaredType)) {
    return { ok: false, reason: "class-mismatch", message: null };
  }
  return { ok: true, type, kind };
}
