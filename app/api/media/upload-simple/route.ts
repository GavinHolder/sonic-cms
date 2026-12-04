import { NextRequest, NextResponse } from "next/server";
import { mkdir, readFile, rename, unlink } from "fs/promises";
import { createWriteStream, existsSync } from "fs";
import { join } from "path";
import sharp from "sharp";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Busboy = require("busboy") as (opts: { headers: Record<string, string> }) => import("stream").Writable & {
  on(event: "file", listener: (fieldname: string, file: import("stream").Readable, info: { filename: string; mimeType: string }) => void): void;
  on(event: "error", listener: (err: Error) => void): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
};
import { Readable } from "stream";
import prisma from "@/lib/prisma";
import { authenticate, requireRole } from "@/lib/api-middleware";
import { auditLog } from "@/lib/audit-log";
import {
  classifyUpload,
  extensionFor,
  looksLikeSvg,
  mediaClassOf,
  SNIFF_BYTES,
  SVG_RASTER_TIMEOUT_SECONDS,
  SVG_TOO_COMPLEX_MESSAGE,
} from "@/lib/media/sniff";

/**
 * Simple Media Upload API
 *
 * Handles image/video uploads with automatic optimization.
 * Uses busboy streaming to bypass Next.js body size limits — supports
 * videos up to 200 MB without buffering the entire request into memory.
 *
 * Saves to public/images/uploads/
 * Also creates a MediaAsset DB record when the request is authenticated,
 * so the gallery picker and other DB-backed features can find the file.
 */

const UPLOAD_DIR = join(process.cwd(), "public", "images", "uploads");
const MAX_IMAGE_WIDTH = 1920;
const MAX_IMAGE_HEIGHT = 1080;
const WEBP_QUALITY = 85;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;   // 10 MB
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;  // 200 MB

/** Content types (decided from the bytes) this route accepts. Images are re-encoded to WebP. */
const ACCEPTED_TYPES = [
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/tiff",
  "video/mp4", "video/webm",
  "application/pdf",
] as const;
const UNSUPPORTED_CONTENT_MESSAGE = "File content is not a supported image, video, or PDF.";

async function ensureUploadDir() {
  if (!existsSync(UPLOAD_DIR)) {
    await mkdir(UPLOAD_DIR, { recursive: true });
  }
}

/**
 * Parse a multipart request with busboy, streaming the first "file" field to disk.
 *
 * ASSUMPTIONS:
 * 1. The part's filename and Content-Type are client-controlled. The filename only
 *    contributes a sanitised BASE name; it never contributes an extension.
 * 2. The stream is written to a holding file ending in `.upload` (served only as a
 *    download), and its first SNIFF_BYTES bytes are returned as `head` so the caller can
 *    type the content before giving the file its final name.
 *
 * 3. Only the FIRST file part is stored; any further file parts are drained and ignored.
 *
 * FAILURE MODES:
 * - Declared type is not image / video / PDF → rejected before anything is written.
 * - Over the size limit → holding file removed, rejected.
 * - Malformed / truncated form, stream or disk error, client abort → holding file removed,
 *   rejected.
 * - Form has no file part → rejected with "No file provided" (never left pending).
 * - Process dies mid-upload → an inert `.upload` file is left behind (never a client-chosen
 *   extension).
 */
function parseMultipart(request: NextRequest): Promise<{
  base: string;
  timestamp: number;
  originalName: string;
  mimeType: string;
  filePath: string;
  size: number;
  head: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const contentType = request.headers.get("content-type") ?? "";
    const bb = Busboy({ headers: { "content-type": contentType } });

    let settled = false;
    let sawFile = false;
    // Removes the holding file (if one was started). Replaced once a file part begins.
    let discardHolding: () => void = () => {};
    const finish = (val: Parameters<typeof resolve>[0] | Error) => {
      if (settled) return;
      settled = true;
      val instanceof Error ? reject(val) : resolve(val);
    };
    const fail = (err: Error) => {
      if (settled) return;
      discardHolding();
      finish(err);
    };

    bb.on("file", (_fieldname: string, fileStream: import("stream").Readable, info: { filename: string; mimeType: string }) => {
      if (sawFile) {
        fileStream.resume(); // only the first file part is stored
        return;
      }
      sawFile = true;

      const { filename, mimeType } = info;
      const isImage = mimeType.startsWith("image/");
      const isVideo = mimeType.startsWith("video/");
      const isPdf   = mimeType === "application/pdf";

      if (!isImage && !isVideo && !isPdf) {
        fileStream.resume(); // drain
        finish(new Error("Only images, videos, and PDFs are allowed."));
        return;
      }

      const timestamp  = Date.now();
      const sanitized  = (filename ?? "").replace(/[^a-zA-Z0-9.-]/g, "_");
      const base       = sanitized.split(".").slice(0, -1).join(".") || "upload";
      // Holding name only — the final extension is derived from the file's content in POST.
      const filePath   = join(UPLOAD_DIR, `${base}-${timestamp}.upload`);
      const writer     = createWriteStream(filePath);

      // Unlink only once the writer has closed: unlinking earlier could race the pending
      // open() and leave the file behind.
      discardHolding = () => {
        const remove = () => { unlink(filePath).catch(() => {}); };
        if (writer.closed) remove();
        else {
          writer.once("close", remove);
          writer.destroy();
        }
      };

      let size = 0;
      let head: Buffer = Buffer.alloc(0);
      const maxBytes = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;

      fileStream.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (head.length < SNIFF_BYTES) {
          head = Buffer.concat([head, chunk.subarray(0, SNIFF_BYTES - head.length)]);
        }
        if (!settled && size > maxBytes) {
          fileStream.destroy();
          const limitMB = maxBytes / 1024 / 1024;
          fail(new Error(
            `File too large: ${(size / 1024 / 1024).toFixed(1)} MB. ` +
            `${isVideo ? "Videos" : "Images"} must be under ${limitMB} MB.`
          ));
        }
      });

      fileStream.pipe(writer);

      writer.on("finish", () => {
        finish({ base, timestamp, originalName: filename, mimeType, filePath, size, head });
      });

      writer.on("error", (err: Error) => fail(err));
      fileStream.on("error", (err: Error) => fail(err));
    });

    bb.on("error", (err: Error) => fail(err));
    // The whole form was parsed without a file part: answer instead of waiting forever.
    bb.on("close", () => {
      if (!sawFile) fail(new Error("No file provided"));
    });

    // Feed the request body into busboy using Node.js 17+ Readable.fromWeb()
    const body = request.body;
    if (!body) {
      finish(new Error("No request body"));
      return;
    }

    // Readable.fromWeb is available in Node.js 17+ (project uses Node 22)
    const nodeStream = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);
    // pipe() does not forward errors: a client abort must still settle and clean up.
    nodeStream.on("error", (err: Error) => fail(err));
    nodeStream.pipe(bb);
  });
}

/**
 * ASSUMPTIONS:
 * 1. The caller is an authenticated EDITOR — but is NOT trusted to describe the file.
 * 2. The file's type is whatever classifyUpload reads from its first bytes; the stored
 *    extension and recorded mimeType come from that alone (images are re-encoded to WebP).
 * 3. SVG is accepted on the IMAGE path only, and only as INPUT to the image pipeline: it is
 *    rasterised to WebP like every other image. It is never stored or served as SVG.
 *
 * FAILURE MODES:
 * - Content is not a recognised media type (HTML, text, empty), or contradicts the declared
 *   class (declared video, sniffed image; SVG declared as video/PDF) → holding file removed, 400.
 * - QuickTime (.mov) → holding file removed, 400 with export-as-MP4 guidance.
 * - Image fails to decode → holding file and any partial output removed, 400.
 * - SVG takes longer than SVG_RASTER_TIMEOUT_SECONDS to draw → aborted, 400 with guidance.
 * - Any other throw before the file gets its final name → holding file removed, 400.
 * - DB insert fails → non-fatal, the file URL is still returned (unchanged).
 */
export async function POST(request: NextRequest) {
  // Set while an inert `.upload` holding file exists that has not been given its final name.
  let holdingPath: string | null = null;
  try {
    const authUser = requireRole(request, "EDITOR");
    if (authUser instanceof Response) return authUser;

    await ensureUploadDir();

    const { base, timestamp, originalName, mimeType, filePath, size, head } = await parseMultipart(request);
    holdingPath = filePath;

    // Decide the real type from the bytes. The declared type and the filename are not trusted.
    const verdict = classifyUpload(head, mimeType, ACCEPTED_TYPES);
    // SVG is not a sniffable (storable) type; on the image path it is rasterised like any image.
    const isSvgImage =
      !verdict.ok && verdict.reason === "unrecognised" &&
      mediaClassOf(mimeType) === "image" && looksLikeSvg(head);
    if (!verdict.ok && !isSvgImage) {
      throw new Error(verdict.message ?? UNSUPPORTED_CONTENT_MESSAGE);
    }

    const isImage = isSvgImage || (verdict.ok && verdict.kind === "image");
    const isPdf   = verdict.ok && verdict.kind === "pdf";

    let finalFilename: string;
    let finalUrl: string;
    let finalMimeType: string;
    let width: number | null = null;
    let height: number | null = null;

    if (isImage) {
      const webpFilename = `${base}-${timestamp}.webp`;
      const webpPath = join(UPLOAD_DIR, webpFilename);

      try {
        // Decode from memory (images are capped at MAX_IMAGE_BYTES) so no handle is left open
        // on the holding file and it can always be removed below.
        let pipeline = sharp(await readFile(filePath))
          .resize(MAX_IMAGE_WIDTH, MAX_IMAGE_HEIGHT, { fit: "inside", withoutEnlargement: true })
          .webp({ quality: WEBP_QUALITY });
        // An SVG can describe unbounded drawing work; raster images are not limited here.
        if (isSvgImage) pipeline = pipeline.timeout({ seconds: SVG_RASTER_TIMEOUT_SECONDS });
        const info = await pipeline.toFile(webpPath);

        width  = info.width  ?? null;
        height = info.height ?? null;
      } catch (err) {
        // Nothing half-written may stay behind under a served name.
        await unlink(webpPath).catch(() => {});
        if (isSvgImage && err instanceof Error && /timeout/i.test(err.message)) {
          throw new Error(SVG_TOO_COMPLEX_MESSAGE);
        }
        throw err;
      } finally {
        // Always remove the holding file, including when the image fails to decode.
        await unlink(filePath).catch(() => {});
      }

      finalFilename = webpFilename;
      finalUrl      = `/images/uploads/${webpFilename}`;
      finalMimeType = "image/webp";
    } else {
      if (!verdict.ok) throw new Error(UNSUPPORTED_CONTENT_MESSAGE); // unreachable; fails closed
      finalFilename = `${base}-${timestamp}.${extensionFor(verdict.type)}`;
      await rename(filePath, join(UPLOAD_DIR, finalFilename));
      holdingPath   = null;
      finalUrl      = `/images/uploads/${finalFilename}`;
      finalMimeType = verdict.type;
    }

    // Create a MediaAsset DB record when the request is authenticated so
    // DB-backed features (gallery picker, media library, etc.) can find the file.
    const user = authenticate(request);
    const folderId = request.nextUrl.searchParams.get("folderId") || null;
    let mediaId: string | null = null;
    let responseUrl = finalUrl;
    if (user) {
      try {
        // Idempotency guard: a duplicate POST for the same upload (observed live as
        // two identical-looking cards in the Media Library) creates a second row with
        // a near-identical converted file — same originalName/size/folder, a filename
        // that only differs by its millisecond timestamp. Rather than a second insert,
        // treat a same-user/name/size/folder upload within a few seconds of the last
        // one as the same upload and hand back the existing record instead.
        const recentDuplicate = await prisma.mediaAsset.findFirst({
          where: {
            uploadedBy:   user.userId,
            originalName: originalName || finalFilename,
            fileSize:     size,
            folderId,
            createdAt:    { gte: new Date(Date.now() - 10_000) },
          },
          orderBy: { createdAt: "desc" },
        });

        if (recentDuplicate) {
          mediaId = recentDuplicate.id;
          responseUrl = recentDuplicate.url;
          // The image conversion above already wrote finalFilename to disk before we
          // knew this was a duplicate — remove it so it doesn't linger as an orphan.
          await unlink(join(UPLOAD_DIR, finalFilename)).catch(() => {});
        } else {
          const record = await prisma.mediaAsset.create({
            data: {
              filename:     finalFilename,
              originalName: originalName || finalFilename,
              mimeType:     finalMimeType,
              fileSize:     size,
              width,
              height,
              url:          finalUrl,
              uploadedBy:   user.userId,
              folderId,
            },
          });
          mediaId = record.id;
          await auditLog(request, user, {
            action: "upload",
            resource: "media",
            resourceId: record.id,
            details: { filename: finalFilename, mimeType: finalMimeType, size, folderId },
          });
        }
      } catch { /* non-fatal */ }
    }

    return NextResponse.json({
      success: true,
      mediaId,
      url:  responseUrl,
      type: isImage ? "image" : isPdf ? "pdf" : "video",
      ...(isImage ? {} : { size }),
    });

  } catch (error) {
    if (holdingPath) await unlink(holdingPath).catch(() => {});
    const msg = error instanceof Error ? error.message : "Upload failed";
    console.error("upload-simple error:", msg);
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
