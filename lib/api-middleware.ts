/**
 * API Middleware Utilities
 *
 * Helper functions for authentication, authorization, and error handling in API routes
 */

import { NextRequest, NextResponse } from "next/server";
import { verifyAccessToken, hasRole, type JWTPayload } from "./auth";
import { UserRole } from "@prisma/client";

export interface AuthenticatedRequest extends NextRequest {
  user?: JWTPayload;
}

/**
 * Verify authentication and attach user to request
 * @param request Next.js request object
 * @returns User payload if authenticated, null otherwise
 */
export function authenticate(request: NextRequest): JWTPayload | null {
  const accessToken = request.cookies.get("access_token")?.value;

  if (!accessToken) {
    return null;
  }

  return verifyAccessToken(accessToken);
}

/**
 * Require authentication for a route
 * Returns 401 response if not authenticated
 */
export function requireAuth(request: NextRequest): JWTPayload | NextResponse {
  const user = authenticate(request);

  if (!user) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required",
        },
      },
      { status: 401 }
    );
  }

  return user;
}

/**
 * Require specific role for a route
 * Returns 403 response if user doesn't have required role
 */
export function requireRole(
  request: NextRequest,
  requiredRole: UserRole
): JWTPayload | NextResponse {
  const user = requireAuth(request);

  if (user instanceof NextResponse) {
    return user; // Already an error response
  }

  if (!hasRole(user.role, requiredRole)) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "FORBIDDEN",
          message: "Insufficient permissions",
        },
      },
      { status: 403 }
    );
  }

  return user;
}

/**
 * Standard error response format
 */
export function errorResponse(
  code: string,
  message: string,
  status: number = 500,
  field?: string
) {
  return NextResponse.json(
    {
      success: false,
      error: {
        code,
        message,
        ...(field && { field }),
      },
    },
    { status }
  );
}

/**
 * Standard success response format
 */
export function successResponse(data: any, status: number = 200, meta?: any) {
  return NextResponse.json(
    {
      success: true,
      data,
      ...(meta && { meta }),
    },
    { status }
  );
}

/**
 * Handle API errors consistently
 */
export function handleApiError(error: any): NextResponse {
  console.error("API Error:", error);

  // Prisma errors
  if (error.code === "P2002") {
    return errorResponse("DUPLICATE_ENTRY", "A record with this value already exists", 409);
  }

  if (error.code === "P2025") {
    return errorResponse("NOT_FOUND", "Record not found", 404);
  }

  // Validation errors (Zod)
  if (error.name === "ZodError") {
    return errorResponse(
      "VALIDATION_ERROR",
      error.errors[0].message,
      400,
      error.errors[0].path[0]
    );
  }

  // Default server error
  return errorResponse(
    "SERVER_ERROR",
    "An unexpected error occurred. Please try again.",
    500
  );
}

// ── Same-origin check for cookie-authenticated uploads ──────────────────────

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const ORIGIN_LOG_EVERY_MS = 60_000;
let originConfigLoggedAt = 0;

/**
 * The origins the admin may be used from, from ADMIN_ALLOWED_ORIGINS (a list
 * separated by commas or spaces, e.g. "https://www.example.com,https://backend.example.com").
 * An entry that is not an http(s) origin is ignored. Null when nothing usable is set.
 */
export function allowedAdminOrigins(raw: string | undefined = process.env.ADMIN_ALLOWED_ORIGINS): URL[] | null {
  const origins: URL[] = [];
  for (const item of (raw ?? "").split(/[\s,]+/)) {
    if (item === "") continue;
    try {
      const url = new URL(item);
      if (url.protocol === "https:" || url.protocol === "http:") origins.push(new URL(url.origin));
    } catch {
      // not an address: ignored, never guessed at
    }
  }
  return origins.length > 0 ? origins : null;
}

/**
 * Refuse a request that did not come from one of this site's own admin pages.
 * Returns `true`, or the 403 response to send. Use straight after requireRole:
 *
 *   const sameOrigin = requireSameOrigin(request);
 *   if (sameOrigin instanceof NextResponse) return sameOrigin;
 *
 * The session cookie is SameSite=Lax, which does not stop another site under the
 * same registrable domain. This does.
 *
 * ASSUMPTIONS:
 * 1. The reverse proxy passes the browser's Host header through unchanged.
 * 2. Browsers always send Origin on a cross-origin or non-GET fetch/XHR.
 * 3. The expected origin is NEVER worked out from request.url (the standalone
 *    server sees its bind address there) and X-Forwarded-Host is never read.
 *
 * RULES (all must hold):
 * - Origin is present and is one of the allowed origins.
 * - Host is the host of that same origin.
 * - Sec-Fetch-Site, when the browser sends it, is "same-origin".
 *
 * FAILURE MODES:
 * - ADMIN_ALLOWED_ORIGINS unset or unusable in production → every request is
 *   refused (fails closed) and a configuration error is logged, at most once a
 *   minute. Nothing else on the site depends on this setting.
 * - Outside production with nothing set → only a loopback origin (localhost,
 *   127.0.0.1, [::1]) is accepted, so local development works without setup.
 */
export function requireSameOrigin(request: NextRequest): true | NextResponse {
  const refused = () => errorResponse("FORBIDDEN_ORIGIN", "This request did not come from the admin site.", 403);
  const origin = request.headers.get("origin");
  const host = (request.headers.get("host") ?? "").toLowerCase();
  const fetchSite = request.headers.get("sec-fetch-site");
  if (origin === null || host === "" || (fetchSite !== null && fetchSite !== "same-origin")) return refused();

  let from: URL;
  try {
    from = new URL(origin);
  } catch {
    return refused();
  }
  if (from.origin !== origin.toLowerCase() || from.host !== host) return refused();

  const allowed = allowedAdminOrigins();
  if (allowed === null) {
    if (process.env.NODE_ENV !== "production") return LOOPBACK_HOSTS.has(from.hostname) ? true : refused();
    if (Date.now() - originConfigLoggedAt >= ORIGIN_LOG_EVERY_MS) {
      originConfigLoggedAt = Date.now();
      console.error("[api] ADMIN_ALLOWED_ORIGINS is not set: requests that need a same-origin check are refused.");
    }
    return refused();
  }
  return allowed.some((url) => url.origin === from.origin) ? true : refused();
}
