/**
 * GET  /api/navbar  — Return current navbar configuration
 * PATCH /api/navbar  — Save navbar configuration
 *
 * Config is persisted to /data/navbar-config.json on the server filesystem.
 * No authentication required for GET (Navbar reads on every page load).
 * PATCH requires EDITOR role.
 */

import { NextRequest, NextResponse } from "next/server";
import { authenticate, requireRole, handleApiError, errorResponse } from "@/lib/api-middleware";
import { hasRole } from "@/lib/auth";
import { type NavbarConfig } from "@/lib/navbar-config";
import { readNavbarConfig as readConfig, writeNavbarConfig as writeConfig } from "@/lib/navbar-config-server";
import { isStatusButtonStyle, normaliseExtraServices, validateStatusFeedUrl } from "@/lib/network-status";
import { publicHistoryDays } from "@/lib/status-notices";
import { DEFAULT_BLIP_MINUTES, HISTORY_DAY_ZONE, isBlipMinutes } from "@/lib/status-history";
import { isSupportedTimezone } from "@/lib/timezone";
import { SITE_NOTICE_SWITCH_KEYS, isSiteNoticeStyle } from "@/lib/site-notices";

/**
 * GET /api/navbar
 * Returns the current navbar configuration. No auth required.
 * The network status feed address is only included for a signed-in EDITOR or
 * above (the editor screen shows it); everyone else receives it blank.
 */
export async function GET(request: NextRequest) {
  try {
    const saved = await readConfig();
    const viewer = authenticate(request);
    const maySeeFeedUrl = viewer !== null && hasRole(viewer.role, "EDITOR");
    const config: NavbarConfig = maySeeFeedUrl ? saved : { ...saved, statusFeedUrl: "" };
    // No Cache-Control here previously meant browsers were free to apply their own
    // heuristic caching to this response — confirmed live: an admin saving a new
    // logoHeight showed correctly on a fresh fetch, but a browser tab that had
    // already loaded this endpoint once kept serving its stale cached copy
    // indefinitely, reading as "the save did nothing" even though it worked.
    // This config changes on every admin save, so it must never be cached.
    return NextResponse.json(
      { success: true, data: config },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * PATCH /api/navbar
 * Saves navbar configuration. Requires EDITOR role.
 */
export async function PATCH(request: NextRequest) {
  try {
    const user = requireRole(request, "EDITOR");
    if (user instanceof NextResponse) return user;

    const body = await request.json();
    const current = await readConfig();

    // Network status feed address: the server fetches this address, so only a
    // Super Admin may change it, and it must pass the same check used before
    // every fetch. It is applied ONLY when the editor says the field was edited
    // (statusFeedUrlTouched): the editor posts the whole config back, and the
    // value it loaded may have been blanked by GET (expired session / lower role),
    // so an untouched value must never overwrite the stored one or block the save.
    // statusFeedUrlTouched itself is never written to the config file.
    let statusFeedUrl = current.statusFeedUrl ?? "";
    if (body.statusFeedUrlTouched === true) {
      if (!hasRole(user.role, "SUPER_ADMIN")) {
        return errorResponse("FORBIDDEN", "Only a Super Admin can change the status feed address.", 403, "statusFeedUrl");
      }
      const requested = typeof body.statusFeedUrl === "string" ? body.statusFeedUrl.trim() : "";
      if (requested !== "") {
        const checked = validateStatusFeedUrl(requested);
        if (!checked.ok) return errorResponse("VALIDATION_ERROR", checked.reason, 400, "statusFeedUrl");
      }
      statusFeedUrl = requested;
    }

    // Website notices: each switch must be true/false and the style one of the known ones.
    for (const key of SITE_NOTICE_SWITCH_KEYS) {
      if (body[key] !== undefined && typeof body[key] !== "boolean") {
        return errorResponse("VALIDATION_ERROR", "Website notice switches must be on or off.", 400, key);
      }
    }
    if (body.noticeStyle !== undefined && !isSiteNoticeStyle(body.noticeStyle)) {
      return errorResponse("VALIDATION_ERROR", "Choose a notice style: bar or popup.", 400, "noticeStyle");
    }

    // Status history: the roll-up switch, its limit and the site timezone. A value
    // that is sent must be a real one; nothing is guessed or rounded to the nearest.
    // The editor posts the whole config back, so a value that is simply the stored
    // one again is not a change: a wrong value already in the file (read as off /
    // UTC everywhere) must not block every other save.
    const sent = (key: "statusBlipRollup" | "statusBlipMinutes" | "statusTimezone" | "statusPublicHistoryEnabled") => body[key] !== undefined && body[key] !== current[key];
    if (sent("statusBlipRollup") && typeof body.statusBlipRollup !== "boolean") {
      return errorResponse("VALIDATION_ERROR", "Grouping short interruptions must be on or off.", 400, "statusBlipRollup");
    }
    // Public history switch (same rule): only a real true/false is ever accepted or saved.
    if (sent("statusPublicHistoryEnabled") && typeof body.statusPublicHistoryEnabled !== "boolean") {
      return errorResponse("VALIDATION_ERROR", "Showing past incidents must be on or off.", 400, "statusPublicHistoryEnabled");
    }
    if (sent("statusBlipMinutes") && !isBlipMinutes(body.statusBlipMinutes)) {
      return errorResponse("VALIDATION_ERROR", "Choose 2, 5, 10 or 15 minutes.", 400, "statusBlipMinutes");
    }
    if (sent("statusTimezone") && !isSupportedTimezone(body.statusTimezone)) {
      return errorResponse("VALIDATION_ERROR", "Choose a timezone from the list.", 400, "statusTimezone");
    }
    // A wrong value in the file that comes back unchanged is put right on this save:
    // the default is written in its place (off / 5 minutes / UTC, which is how it was read anyway).
    const resent = (key: "statusBlipRollup" | "statusBlipMinutes" | "statusTimezone" | "statusPublicHistoryEnabled") => body[key] !== undefined && body[key] === current[key];
    const repaired: Partial<NavbarConfig> = {
      ...(resent("statusBlipRollup") && typeof current.statusBlipRollup !== "boolean" && { statusBlipRollup: false }),
      ...(resent("statusBlipMinutes") && !isBlipMinutes(current.statusBlipMinutes) && { statusBlipMinutes: DEFAULT_BLIP_MINUTES }),
      ...(resent("statusTimezone") && !isSupportedTimezone(current.statusTimezone) && { statusTimezone: HISTORY_DAY_ZONE }),
      ...(resent("statusPublicHistoryEnabled") && typeof current.statusPublicHistoryEnabled !== "boolean" && { statusPublicHistoryEnabled: false }),
    };

    const updated: NavbarConfig = {
      ...current,
      ...(body.logoSrc !== undefined && { logoSrc: String(body.logoSrc) }),
      ...(body.logoAlt !== undefined && { logoAlt: String(body.logoAlt) }),
      ...(body.logoHeight !== undefined && { logoHeight: Number(body.logoHeight) }),
      ...(body.logoWidth !== undefined && { logoWidth: Number(body.logoWidth) }),
      ...(body.cta !== undefined && {
        cta: {
          ...current.cta,
          ...(body.cta.show !== undefined && { show: Boolean(body.cta.show) }),
          ...(body.cta.text !== undefined && { text: String(body.cta.text) }),
          ...(body.cta.style !== undefined && { style: body.cta.style }),
          ...(body.cta.href !== undefined && { href: String(body.cta.href) }),
          ...(body.cta.linkMode !== undefined && { linkMode: body.cta.linkMode }),
        },
      }),
      ...(body.scrolledBackground !== undefined && {
        scrolledBackground: {
          ...current.scrolledBackground,
          ...(body.scrolledBackground.color !== undefined && {
            color: String(body.scrolledBackground.color),
          }),
          ...(body.scrolledBackground.opacity !== undefined && {
            opacity: Math.min(100, Math.max(0, Number(body.scrolledBackground.opacity))),
          }),
        },
      }),
      ...(body.colorMatchTopSection !== undefined && {
        colorMatchTopSection: Boolean(body.colorMatchTopSection),
      }),
      ...(body.statusEnabled !== undefined && { statusEnabled: body.statusEnabled === true }),
      ...(isStatusButtonStyle(body.statusStyle) && { statusStyle: body.statusStyle }),
      ...(body.statusExtraServices !== undefined && {
        statusExtraServices: normaliseExtraServices(body.statusExtraServices),
      }),
      ...(body.statusPublicHistoryDays !== undefined && {
        statusPublicHistoryDays: publicHistoryDays(body.statusPublicHistoryDays),
      }),
      ...(typeof body.statusPublicHistoryEnabled === "boolean" && { statusPublicHistoryEnabled: body.statusPublicHistoryEnabled }),
      ...(typeof body.statusBlipRollup === "boolean" && { statusBlipRollup: body.statusBlipRollup }),
      ...(isBlipMinutes(body.statusBlipMinutes) && { statusBlipMinutes: body.statusBlipMinutes }),
      ...(isSupportedTimezone(body.statusTimezone) && { statusTimezone: body.statusTimezone }),
      ...repaired,
      ...Object.fromEntries(SITE_NOTICE_SWITCH_KEYS.filter((key) => body[key] !== undefined).map((key) => [key, body[key] === true])),
      ...(isSiteNoticeStyle(body.noticeStyle) && { noticeStyle: body.noticeStyle }),
      statusFeedUrl,
      updatedAt: new Date().toISOString(),
    };

    await writeConfig(updated);

    return NextResponse.json({ success: true, data: updated });
  } catch (error) {
    return handleApiError(error);
  }
}
