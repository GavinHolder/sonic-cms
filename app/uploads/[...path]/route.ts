import { NextRequest, NextResponse } from "next/server";
import { createReadStream, existsSync, statSync } from "fs";
import { join, resolve, isAbsolute, sep, win32 } from "path";
import { Readable } from "stream";
import { mediaServeHeaders } from "@/lib/media/serve-headers";

/**
 * Serve user-uploaded files from public/uploads/.
 * Next.js standalone mode does not serve runtime-added files from public/ —
 * only files present at build time are available as static assets.
 * This route handler reads the file from disk at request time.
 */

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path: segments } = await params;

  // Path traversal guard: never serve anything outside public/uploads. Segments arrive
  // URL-decoded, so "%2e%2e", "%2f", "%5c" and "%00" show up here as "..", "/", "\" and NUL.
  if (
    segments.some(
      (s) =>
        typeof s !== "string" ||
        s.includes("\0") ||
        s.includes("\\") ||
        isAbsolute(s) ||
        win32.isAbsolute(s)
    )
  ) {
    return new NextResponse(null, { status: 400 });
  }

  const filePath = join(process.cwd(), "public", "uploads", ...segments);

  const uploadsRoot = resolve(process.cwd(), "public", "uploads");
  if (!resolve(filePath).startsWith(uploadsRoot + sep)) {
    return new NextResponse(null, { status: 400 });
  }

  if (!existsSync(filePath)) {
    return new NextResponse(null, { status: 404 });
  }

  const stat = statSync(filePath);
  if (!stat.isFile()) {
    return new NextResponse(null, { status: 404 });
  }

  const readable = Readable.toWeb(createReadStream(filePath)) as ReadableStream;

  return new NextResponse(readable, {
    status: 200,
    // Typed from a fixed extension map, nosniff always, unknown extensions as downloads.
    headers: mediaServeHeaders(segments[segments.length - 1], stat.size),
  });
}
