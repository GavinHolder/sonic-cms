/**
 * Response headers for publicly served upload files. Shared by /uploads/[...path] and
 * /images/uploads/[...path] so both routes type and protect files identically.
 *
 * INVARIANTS:
 * 1. Every response carries `X-Content-Type-Options: nosniff`.
 * 2. Content-Type comes only from the fixed SAFE_TYPES map. Nothing is ever served as SVG,
 *    HTML, XML or script: any extension outside the map is a download
 *    (`application/octet-stream` + `Content-Disposition: attachment`).
 * 3. Images and videos carry a sandboxing CSP, so a file navigated to directly gets an
 *    opaque origin and cannot run script even if a browser were to mis-handle it.
 */

type SafeKind = "image" | "video" | "pdf";

const SAFE_TYPES: ReadonlyMap<string, { type: string; kind: SafeKind }> = new Map([
  [".webp", { type: "image/webp", kind: "image" }],
  [".jpg", { type: "image/jpeg", kind: "image" }],
  [".jpeg", { type: "image/jpeg", kind: "image" }],
  [".png", { type: "image/png", kind: "image" }],
  [".gif", { type: "image/gif", kind: "image" }],
  [".ico", { type: "image/x-icon", kind: "image" }],
  [".mp4", { type: "video/mp4", kind: "video" }],
  [".webm", { type: "video/webm", kind: "video" }],
  [".pdf", { type: "application/pdf", kind: "pdf" }],
]);

const CACHE_CONTROL = "public, max-age=31536000, immutable";

/**
 * A CSP on an image/video response is only applied when the browser turns that response into
 * a document (direct navigation). It is ignored when the file is a subresource of a page
 * (<img>, next/image, <video>, CSS background, favicon), so embedding is unaffected.
 */
const IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
/** `media-src 'self'` lets the browser's own video viewer play the file when opened directly. */
const VIDEO_CSP = "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; sandbox";

/**
 * Build the response headers for one served upload.
 *
 * ASSUMPTIONS:
 * 1. `fileName` is the last path segment of a file the caller has already confined to its
 *    uploads root (path-traversal checks stay in the routes).
 * 2. `size` is the file's byte length from stat().
 * 3. Only the LAST extension counts, case-insensitively (`a.svg.png` is a PNG, `a.png.svg`
 *    is a download).
 *
 * FAILURE MODES:
 * - Unknown / missing extension, or a legacy `.svg` / `.html` file on disk → served as a
 *   download with nosniff; never rendered inline.
 * - File content does not match its extension → nosniff makes the browser honour the
 *   declared (inert) type; images/videos additionally sandboxed by CSP.
 * - PDFs get NO sandbox CSP on purpose: browsers refuse to render a sandboxed PDF, which
 *   would break existing inline PDF links. They are served inline with nosniff only.
 */
export function mediaServeHeaders(fileName: string, size: number): Record<string, string> {
  const dot = fileName.lastIndexOf(".");
  const ext = dot >= 0 ? fileName.slice(dot).toLowerCase() : "";
  const safe = SAFE_TYPES.get(ext);

  const headers: Record<string, string> = {
    "Content-Type": safe ? safe.type : "application/octet-stream",
    "Content-Length": String(size),
    "Cache-Control": CACHE_CONTROL,
    "X-Content-Type-Options": "nosniff",
  };

  if (!safe) return { ...headers, "Content-Disposition": "attachment" };
  if (safe.kind === "image") return { ...headers, "Content-Security-Policy": IMAGE_CSP };
  if (safe.kind === "video") return { ...headers, "Content-Security-Policy": VIDEO_CSP };
  return headers;
}
