/**
 * Emailed verification codes: generation, keyed hashing and constant-time comparison.
 * Shared by /api/otp/send (issue) and /api/otp/verify (check) so both use ONE implementation.
 *
 * INVARIANTS:
 * 1. The plain code is only ever held in memory and in the email — the database stores
 *    HMAC-SHA256(code + email + purpose), keyed from the server secret, never the code.
 * 2. Codes come from the CSPRNG (crypto.randomInt), never Math.random.
 * 3. There is no fallback key: with JWT_SECRET unset, hashing throws (no code can be issued
 *    or verified) rather than silently using a guessable key.
 * 4. Comparison is constant-time (crypto.timingSafeEqual).
 *
 * FAILURE MODES:
 * - JWT_SECRET unset -> hashOtpCode throws -> the routes answer 500. JWT_SECRET is already
 *   required for admin sign-in (lib/auth.ts), so a working install always has it.
 * - JWT_SECRET rotated -> codes issued before the rotation stop matching; the visitor requests
 *   a new one (codes only live 10 minutes).
 * - Row written before this change (plain 6-digit `code`) -> never matches; visitor requests a
 *   new code.
 */

import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

/** Wrong tries allowed per issued code; after this the code is dead and a new one must be requested. */
export const OTP_MAX_ATTEMPTS = 5;

/** 6-digit code (100000-999999) from the CSPRNG. */
export function generateOtpCode(): string {
  return String(randomInt(100000, 1000000));
}

/** Purpose-specific key derived from the server secret, so the secret itself is never used directly as the code-hash key. */
function otpHashKey(): Buffer {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET environment variable is not set");
  return createHmac("sha256", secret).update("otp-code-hash-key:v1").digest();
}

/** Hex HMAC-SHA256 of the code bound to the identifier (email) and purpose it was issued for. */
export function hashOtpCode(code: string, email: string, purpose: string): string {
  return createHmac("sha256", otpHashKey())
    .update(JSON.stringify([purpose, email, code]))
    .digest("hex");
}

/** Constant-time check of a submitted code against a stored hash. Never throws on a malformed stored value. */
export function otpCodeMatches(storedHash: string, code: string, email: string, purpose: string): boolean {
  const expected = Buffer.from(hashOtpCode(code, email, purpose), "hex");
  // Shape check on the STORED value only (not secret-dependent): a legacy plain-text row or a
  // corrupt value can never match, and timingSafeEqual needs equal-length buffers.
  if (!/^[0-9a-f]{64}$/.test(storedHash)) return false;
  return timingSafeEqual(Buffer.from(storedHash, "hex"), expected);
}
