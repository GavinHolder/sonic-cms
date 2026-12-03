/**
 * GET /api/public/network-status — sanitised network status for visitors.
 *
 * Public, no auth. The feed address comes from the saved navbar settings only.
 * The only input is `?detail=1`:
 * - default (the navbar button's poll): state and services only; the notices
 *   and incident lists are empty.
 * - `?detail=1` (the status page): the full shape with notices and incidents.
 * Both are cached for 30 seconds and, having different URLs, separately.
 * Device counts and the feed address are never included (see lib/network-status.ts).
 * Any failure, or the feature being off, gives state "unknown".
 */

import { NextRequest, NextResponse } from "next/server";
import { getNetworkStatus, STATUS_CACHE_SECONDS } from "@/lib/network-status-fetch";
import { unknownStatus } from "@/lib/network-status";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const { enabled, status } = await getNetworkStatus({ detail: request.nextUrl.searchParams.get("detail") === "1" });
    return NextResponse.json(status, {
      headers: {
        "Cache-Control": enabled ? `public, max-age=${STATUS_CACHE_SECONDS}` : "no-store",
      },
    });
  } catch {
    return NextResponse.json(unknownStatus(new Date().toISOString()), {
      headers: { "Cache-Control": "no-store" },
    });
  }
}
