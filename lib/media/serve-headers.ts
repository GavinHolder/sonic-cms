/**
 * Response headers for publicly served upload files — the single source of truth for BOTH
 * ways an upload can be served:
 *
 * 1. By Next's static file handler. Next indexes public/ once, at SERVER START. Every file
 *    under public/uploads and public/images/uploads that exists at that moment (i.e. nearly
 *    all of them after each deploy/restart) is served statically, and the route handlers
 *    below are never reached for it. Those responses get their headers from
 *    staticUploadHeaderRules(), which next.config.ts returns from headers().
 * 2. By the route handlers /uploads/[...path] and /images/uploads/[...path], which only see
 *    files added AFTER the server started. Those use mediaServeHeaders().
 *
 * INVARIANTS:
 * 1. Every response carries `X-Content-Type-Options: nosniff`.
 * 2. ALLOW-LIST, never a block-list: only a file whose LAST extension is in SAFE_TYPES is
 *    served as content. Everything else — SVG, HTML, XML and every other present or future
 *    renderable type, unknown extensions, no extension — is a sandboxed download
 *    (`application/octet-stream` + `Content-Disposition: attachment` + sandbox CSP), on both
 *    serving paths.
 * 3. Images and videos served by the route handlers carry a sandboxing CSP, so a file
 *    navigated to directly gets an opaque origin and cannot run script even if a browser
 *    were to mis-handle it. (The static path adds only nosniff to safe types, so existing
 *    files are otherwise served exactly as before.)
 * 4. The safe list exists exactly once (SAFE_TYPES → SAFE_UPLOAD_EXTENSIONS). The route
 *    handlers, the next.config rules and backup restore all derive from it.
 */

/** Headers that turn a response into an inert, sandboxed download. */
export const DOWNLOAD_ONLY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "application/octet-stream",
  "Content-Disposition": "attachment",
  "Content-Security-Policy": "default-src 'none'; sandbox",
};

export const NOSNIFF_HEADER = { key: "X-Content-Type-Options", value: "nosniff" } as const;

type SafeKind = "image" | "video" | "pdf" | "binary";

/**
 * THE safe list. What may live in the upload folders and be served as content:
 * - what the upload routes and template import store (webp, jpg, png, gif, mp4, webm, pdf),
 * - legacy files already on disk (jpeg, ico), AVIF images,
 * - `.glb` 3D models written by lib/volt-3d-upload.ts (loaded with fetch; an inert binary).
 * Deliberately NOT here: `.blend` (3D source, only ever downloaded), SVG, and anything else.
 */
const SAFE_TYPES: ReadonlyMap<string, { type: string; kind: SafeKind }> = new Map([
  [".webp", { type: "image/webp", kind: "image" }],
  [".jpg", { type: "image/jpeg", kind: "image" }],
  [".jpeg", { type: "image/jpeg", kind: "image" }],
  [".png", { type: "image/png", kind: "image" }],
  [".gif", { type: "image/gif", kind: "image" }],
  [".ico", { type: "image/x-icon", kind: "image" }],
  [".avif", { type: "image/avif", kind: "image" }],
  [".mp4", { type: "video/mp4", kind: "video" }],
  [".webm", { type: "video/webm", kind: "video" }],
  [".pdf", { type: "application/pdf", kind: "pdf" }],
  [".glb", { type: "model/gltf-binary", kind: "binary" }],
]);

/** The safe extensions, lower-case, without the dot. Derived from SAFE_TYPES — never retyped. */
export const SAFE_UPLOAD_EXTENSIONS: readonly string[] = Array.from(SAFE_TYPES.keys(), (ext) => ext.slice(1));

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
 * - Extension not in SAFE_TYPES (or none), e.g. a legacy `.svg` / `.html` file on disk →
 *   served as a sandboxed download with nosniff; never rendered inline.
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

  if (!safe) return { ...headers, ...DOWNLOAD_ONLY_HEADERS };
  if (safe.kind === "image") return { ...headers, "Content-Security-Policy": IMAGE_CSP };
  if (safe.kind === "video") return { ...headers, "Content-Security-Policy": VIDEO_CSP };
  return headers;
}

/**
 * `img-src 'self'` on top of IMAGE_CSP: a status-notice photo opened directly is shown by the
 * browser's own image page, which loads the same URL as an image.
 */
const NOTICE_PHOTO_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";

/**
 * The response headers for one status-notice photo (lib/status-notices-media-serve.ts is the
 * only caller). The content is always the WebP this server made, so the type is fixed here.
 *
 * ASSUMPTIONS: `fileName` was built by the server from a validated id and a fixed variant
 * name (it is put in a quoted header value); `size` is the file's byte length, or null for an
 * answer without a body (304).
 *
 * - Visitors: `private, max-age=300` and never `immutable`: a removed photo must stop being
 *   shown within minutes, and no shared cache may keep it.
 * - Staff preview (`admin`): `private, no-store`.
 * - `Cross-Origin-Resource-Policy: same-origin`: no other site can embed the photo.
 */
export function noticePhotoHeaders(fileName: string, size: number | null, options: { admin: boolean; etag: string }): Record<string, string> {
  return {
    "Content-Type": "image/webp",
    ...(size === null ? {} : { "Content-Length": String(size) }),
    "Cache-Control": options.admin ? "private, no-store" : "private, max-age=300",
    [NOSNIFF_HEADER.key]: NOSNIFF_HEADER.value,
    "Content-Disposition": `inline; filename="${fileName}"`,
    "Content-Security-Policy": NOTICE_PHOTO_CSP,
    "Cross-Origin-Resource-Policy": "same-origin",
    ETag: options.etag,
  };
}

// ───────────────────────── static path (next.config.ts headers()) ─────────────────────────

const hex = (code: number) => code.toString(16).padStart(2, "0");

/**
 * Regex source matching `text` (letters, digits and "." only) whether each character arrives
 * literally or percent-encoded.
 * Next matches header rules against the RAW request path but finds the static file by the
 * DECODED path, so `/uploads/a%2Esvg` and `/%75ploads/a.svg` must match too. Letters cover
 * both cases (the rule is compiled case-insensitively; `%73` is "s", `%53` is "S").
 */
function encodedOrLiteral(text: string): string {
  return Array.from(text)
    .map((ch) => {
      // `[.]`, not `\.`: Next's path-to-regexp drops a backslash inside a lookahead.
      const literal = ch === "." ? "[.]" : ch;
      const codes = new Set([ch.toLowerCase().charCodeAt(0), ch.toUpperCase().charCodeAt(0)]);
      return `(?:${[literal, ...Array.from(codes, (c) => `%${hex(c)}`)].join("|")})`;
    })
    .join("");
}

const SLASH = "(?:/|%2f)";
/** `uploads/…` or `images/uploads/…` (the leading "/" is part of the route source). */
const UPLOADS_PREFIX = `(?:${encodedOrLiteral("images")}${SLASH})?${encodedOrLiteral("uploads")}${SLASH}`;

export interface HeaderRule {
  source: string;
  headers: Array<{ key: string; value: string }>;
}

/**
 * Header rules for uploads served by Next's static file handler, for next.config.ts.
 *
 * Rule 1 — everything under /uploads/ and /images/uploads/: nosniff, nothing else. Files with
 *          a safe extension get ONLY this, so they keep the type, caching and range
 *          behaviour the static handler already gives them.
 * Rule 2 — the same prefixes, when the path does NOT end in "." + a safe extension (any
 *          letter case, literal or percent-encoded): DOWNLOAD_ONLY_HEADERS. That covers
 *          every other extension, no extension, a trailing dot and the folder itself. The
 *          static sender keeps a Content-Type that is already set, so the file is delivered
 *          as an inert download.
 *
 * ASSUMPTIONS:
 * 1. Next compiles `source` with path-to-regexp, case-insensitively (the default; it would
 *    only be case-sensitive with experimental.caseSensitiveRoutes, which this app does not set).
 * 2. No basePath / i18n prefix is configured.
 * 3. Next applies every matching header rule before it looks the file up, for static files
 *    and route handlers alike.
 * 4. Both patterns are linear-time: one anchored prefix, one `.*`, and a negative lookahead
 *    containing a single `.*` followed by a fixed alternation and `$` — no nested quantifiers.
 *
 * FAILURE MODES:
 * - A legitimate new file type is stored in these folders without being added to SAFE_TYPES
 *   → it downloads instead of displaying (fails safe; add it to SAFE_TYPES deliberately).
 * - Case-sensitive routing switched on later → an upper-case safe extension would download
 *   instead of displaying (fails safe).
 * - A percent-encoded form this pattern does not recognise as safe → download (fails safe).
 */
export function staticUploadHeaderRules(): HeaderRule[] {
  const safeEnding = `${encodedOrLiteral(".")}(?:${SAFE_UPLOAD_EXTENSIONS.map(encodedOrLiteral).join("|")})`;
  return [
    {
      source: `/:uploadPath(${UPLOADS_PREFIX}.*)`,
      headers: [{ ...NOSNIFF_HEADER }],
    },
    {
      source: `/:uploadPath(${UPLOADS_PREFIX}(?!.*${safeEnding}$).*)`,
      headers: [
        { ...NOSNIFF_HEADER },
        ...Object.entries(DOWNLOAD_ONLY_HEADERS).map(([key, value]) => ({ key, value })),
      ],
    },
  ];
}
