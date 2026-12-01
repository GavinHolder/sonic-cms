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

/** Key derived from the server secret for one labelled use, so the secret itself is never used directly as an HMAC key. */
function derivedKey(label: string): Buffer {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET environment variable is not set");
  return createHmac("sha256", secret).update(label).digest();
}

/** Purpose-specific key derived from the server secret, so the secret itself is never used directly as the code-hash key. */
function otpHashKey(): Buffer {
  return derivedKey("otp-code-hash-key:v1");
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

/* ── Proof that an emailed code was verified ────────────────────────────────────────────────
 * /api/otp/verify hands this to the browser on success; /api/forms/submit checks it when the
 * site-wide "require emailed code" switch is on (lib/email-code-gate.ts).
 *
 * Format: base64url(JSON payload) + "." + base64url(HMAC-SHA256(payload part)).
 * The payload binds the OtpToken id, the email and purpose the code was issued for, and an
 * expiry. Signed with its OWN derived key (label "otp-proof-key:v1") from the same secret —
 * same scheme as the code hash, so no fallback key and a code hash can never pass as a proof.
 * Single use is enforced at submit against the OtpToken row (proofUsedAt), not here.
 */

/** How long a proof is accepted after the code was verified. */
export const OTP_PROOF_TTL_MS = 10 * 60 * 1000;

/** Purposes the form clients send (CTA section, form pages, embedded forms) — the only ones a form submission accepts. */
export const FORM_PROOF_PURPOSES: readonly string[] = ["cta-form", "form-page"];

/** Upper bound on an accepted proof string; a real one is ~200 characters. */
const OTP_PROOF_MAX_LENGTH = 1024;

export interface OtpProofClaims {
  tokenId: string;
  email: string;
  purpose: string;
}

export interface OtpProof extends OtpProofClaims {
  /** Epoch milliseconds after which the proof is no longer accepted. */
  expiresAt: number;
}

function signOtpProofPayload(payloadPart: string): Buffer {
  return createHmac("sha256", derivedKey("otp-proof-key:v1")).update(payloadPart).digest();
}

/** Signed proof for a just-verified code. Throws when the server secret is unset (same as hashing). */
export function createOtpProof(claims: OtpProofClaims, now: number = Date.now()): string {
  const payload = { v: 1, t: claims.tokenId, e: claims.email, p: claims.purpose, x: now + OTP_PROOF_TTL_MS };
  const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${payloadPart}.${signOtpProofPayload(payloadPart).toString("base64url")}`;
}

/**
 * Check a proof's signature (constant time) and expiry and return its claims, or null.
 *
 * ASSUMPTIONS:
 * 1. `proof` is untrusted client input of any JSON type.
 * 2. The caller still checks the claims against the submission (email, purpose) and claims
 *    single use on the OtpToken row — a non-null result only means "we issued this, not expired".
 *
 * FAILURE MODES:
 * 1. Non-string / oversized / wrong shape / bad base64 / bad JSON -> null (never throws).
 * 2. Payload edited or signature edited -> signature mismatch -> null.
 * 3. Server secret unset or rotated -> null (nothing validates; the visitor verifies again).
 * 4. Expired -> null. The caller must not tell the visitor which of these happened.
 */
export function readOtpProof(proof: unknown, now: number = Date.now()): OtpProof | null {
  if (typeof proof !== "string" || proof.length === 0 || proof.length > OTP_PROOF_MAX_LENGTH) return null;
  const parts = proof.split(".");
  if (parts.length !== 2) return null;
  const [payloadPart, signaturePart] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(payloadPart) || !/^[A-Za-z0-9_-]{43}$/.test(signaturePart)) return null;
  try {
    const expected = signOtpProofPayload(payloadPart);
    const given = Buffer.from(signaturePart, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const payload: unknown = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    if (payload === null || typeof payload !== "object") return null;
    const { v, t, e, p, x } = payload as Record<string, unknown>;
    if (v !== 1 || typeof t !== "string" || typeof e !== "string" || typeof p !== "string") return null;
    if (typeof x !== "number" || !Number.isFinite(x) || now >= x) return null;
    return { tokenId: t, email: e, purpose: p, expiresAt: x };
  } catch {
    return null;
  }
}
