/**
 * POST /api/otp/verify
 * Verify a 6-digit OTP code for a given email and purpose.
 * Marks the token as used on success so it cannot be reused.
 *
 * SECURITY: codes are stored as a keyed hash (lib/otp-code.ts), so the token can no longer be
 * looked up by code — the still-valid tokens for email+purpose are loaded and each compared in
 * constant time. Every check consumes one of a token's 5 attempts BEFORE the comparison, so a
 * 6-digit code cannot be brute-forced; a per-IP ceiling bounds request volume on top of that.
 * All failures return the same response, so nothing reveals whether an identifier exists.
 */

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { checkRateLimit, resolveClientIp } from "@/lib/rate-limit";
import { FORM_RATE_LIMITED_MESSAGE } from "@/lib/form-rate-limit-message";
import { OTP_MAX_ATTEMPTS, createOtpProof, otpCodeMatches } from "@/lib/otp-code";

/** One response for wrong code / unknown identifier / expired / used / locked out (no enumeration). */
function invalidCode() {
  return NextResponse.json(
    { error: "Invalid or expired code. Please request a new one." },
    { status: 400 }
  );
}

/**
 * ASSUMPTIONS:
 * 1. /api/otp/send stored hashOtpCode(code, email, purpose) in `code`, using the email exactly
 *    as stored on the row (the hash is recomputed here from the row's own email + purpose).
 * 2. At most a handful of tokens are live per email+purpose (send allows 3 per 10 minutes).
 * 3. `attempts` exists on otp_tokens (additive column, default 0).
 *
 * FAILURE MODES:
 * 1. Parallel guesses against one token -> the attempt is claimed with an atomic conditional
 *    increment (attempts < 5) before comparing, so concurrency cannot exceed the cap.
 * 2. Two requests with the correct code at once -> "mark used" is conditional on used=false;
 *    only one succeeds, the other gets the generic failure (no replay).
 * 3. Token issued before this change (plain-text `code`) -> never matches -> generic failure;
 *    the visitor requests a new code.
 * 4. Client IP undeterminable -> the per-IP ceiling fails open (same policy as
 *    lib/form-rate-limit.ts); the per-token attempt cap still applies.
 * 5. Non-string body fields (e.g. a query-operator object as `code`) -> rejected before any
 *    database query.
 */
export async function POST(req: Request) {
  const ip = resolveClientIp(req);
  if (ip) {
    const rl = checkRateLimit(`otp-verify:${ip}`, "otpVerify");
    if (!rl.allowed) {
      return NextResponse.json(
        { error: FORM_RATE_LIMITED_MESSAGE, code: "RATE_LIMITED" },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
      );
    }
  }

  try {
    const { email, code, purpose } = await req.json();

    if (!email || !code || !purpose) {
      return NextResponse.json({ error: "Missing fields" }, { status: 400 });
    }
    if (typeof email !== "string" || typeof code !== "string" || typeof purpose !== "string") {
      return invalidCode();
    }

    const live = await prisma.otpToken.findMany({
      where: {
        email,
        purpose,
        used: false,
        attempts: { lt: OTP_MAX_ATTEMPTS },
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
      take: 5,
    });

    let matchedId: string | null = null;
    let matchedEmail = "";
    let matchedPurpose = "";
    for (const token of live) {
      // Claim one attempt atomically BEFORE comparing; skip the token if it just hit the cap.
      const claimed = await prisma.otpToken.updateMany({
        where: { id: token.id, used: false, attempts: { lt: OTP_MAX_ATTEMPTS } },
        data: { attempts: { increment: 1 } },
      });
      if (claimed.count !== 1) continue;
      if (otpCodeMatches(token.code, code, token.email, token.purpose) && matchedId === null) {
        matchedId = token.id;
        matchedEmail = token.email;
        matchedPurpose = token.purpose;
      }
    }

    if (matchedId === null) return invalidCode();

    // Mark as used — prevents replay attacks (conditional, so a concurrent duplicate loses)
    const consumed = await prisma.otpToken.updateMany({
      where: { id: matchedId, used: false },
      data: { used: true },
    });
    if (consumed.count !== 1) return invalidCode();

    // `proof` is additive: /api/forms/submit only looks at it when the site-wide
    // "require emailed code" switch is on (lib/email-code-gate.ts). Bound to this token row.
    const proof = createOtpProof({ tokenId: matchedId, email: matchedEmail, purpose: matchedPurpose });
    return NextResponse.json({ ok: true, proof });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Verification failed";
    console.error("[OTP verify error]", message);
    return NextResponse.json({ error: "Verification failed. Please try again." }, { status: 500 });
  }
}
