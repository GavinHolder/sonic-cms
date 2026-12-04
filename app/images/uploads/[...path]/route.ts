import { NextRequest, NextResponse } from "next/server";
import { createReadStream, existsSync, statSync } from "fs";
import { join, resolve, sep } from "path";
import { Readable } from "stream";
import { mediaServeHeaders } from "@/lib/media/serve-headers";

const UPLOAD_DIR = resolve(process.cwd(), "public", "images", "uploads");

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path: segments } = await params;

  // Resolve to absolute path and verify it stays within UPLOAD_DIR
  const filePath = resolve(join(UPLOAD_DIR, ...segments));
  if (!filePath.startsWith(UPLOAD_DIR + sep) && filePath !== UPLOAD_DIR) {
    return new NextResponse(null, { status: 404 });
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
