/**
 * GET /api/public/network-status — sanitised network status for visitors.
 *
 * Public, no auth. Takes no input: the feed address comes from the saved navbar
 * settings only. Returns only { state, groups, activeIncidents, recentIncidents,
 * checkedAt } (see lib/network-status.ts); device counts and the feed address
 * are never included. Any failure, or the feature being off, gives state "unknown".
 */

import { NextResponse } from "next/server";
import { getNetworkStatus, STATUS_CACHE_SECONDS } from "@/lib/network-status-fetch";
import { unknownStatus } from "@/lib/network-status";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { enabled, status } = await getNetworkStatus();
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
