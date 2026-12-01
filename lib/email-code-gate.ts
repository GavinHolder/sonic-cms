/**
 * Site-wide "Require emailed code on all forms" switch — the ONE place that answers
 * "is the emailed code required?" and the ONE place that accepts a proof at submit time.
 * Server-only (uses the database). Callers: /api/forms/submit (enforcement) and
 * /api/features/public (tells the public form clients whether the switch is on).
 *
 * Stored in system_settings under EMAIL_CODE_REQUIRED_KEY as "true" | "false", saved from
 * Settings > Email & SMTP through /api/settings/email like the other keys on that tab.
 *
 * INVARIANTS:
 * 1. DEFAULT OFF: a missing row, any value other than the exact string "true", or an
 *    unreadable settings table all mean OFF. Nothing turns it on except an admin saving it.
 * 2. While OFF, form submission never reads, requires or consumes a proof.
 * 3. While ON, a proof is accepted at most once (atomic claim on the OtpToken row).
 */

import prisma from "@/lib/prisma";
import { FORM_PROOF_PURPOSES, readOtpProof } from "@/lib/otp-code";

/** system_settings key holding the switch ("true" | "false"). */
export const EMAIL_CODE_REQUIRED_KEY = "forms_require_email_code";

/** True only when an admin has switched "Require emailed code on all forms" on. Never throws. */
export async function isEmailCodeRequired(): Promise<boolean> {
  try {
    const row = await prisma.systemSettings.findUnique({ where: { key: EMAIL_CODE_REQUIRED_KEY } });
    return row?.value === "true";
  } catch {
    // Unreadable setting = OFF, so a settings/database problem can never start refusing forms.
    return false;
  }
}

/**
 * Accept (and use up) the proof sent with a form submission. Returns true exactly once per
 * verified code; false for every other case, with no detail — the caller answers generically.
 *
 * ASSUMPTIONS:
 * 1. Called only while the switch is ON; `proof` and `userEmail` are untrusted client input.
 * 2. /api/otp/send stores the trimmed email on the OtpToken row and /api/otp/verify only
 *    issues a proof after marking that row used — so "row is used + proof unclaimed" means
 *    "this email received and entered a code that has not yet paid for a submission".
 * 3. `proofUsedAt` exists on otp_tokens (additive nullable column).
 *
 * FAILURE MODES:
 * 1. Missing / malformed / tampered / expired proof -> readOtpProof returns null -> false.
 * 2. Proof for another email or for a purpose the forms do not use -> false, proof not consumed.
 * 3. Same proof sent twice, including in parallel -> the conditional updateMany lets exactly
 *    one request claim it; the rest get false.
 * 4. OtpToken row already deleted (expired-token cleanup in send) -> nothing to claim -> false;
 *    the visitor verifies again.
 * 5. Database error while claiming -> false (fail closed: the admin asked for the code).
 * 6. The claim happens BEFORE the submission is delivered, so if delivery then fails the
 *    visitor must verify again; a proof can never deliver twice.
 */
export async function consumeEmailCodeProof(proof: unknown, userEmail: unknown): Promise<boolean> {
  if (typeof userEmail !== "string") return false;
  const claims = readOtpProof(proof);
  if (!claims) return false;
  // Same normalisation as /api/otp/send (trim only).
  if (claims.email !== userEmail.trim()) return false;
  if (!FORM_PROOF_PURPOSES.includes(claims.purpose)) return false;
  try {
    const claimed = await prisma.otpToken.updateMany({
      where: {
        id: claims.tokenId,
        email: claims.email,
        purpose: claims.purpose,
        used: true,
        proofUsedAt: null,
      },
      data: { proofUsedAt: new Date() },
    });
    return claimed.count === 1;
  } catch {
    return false;
  }
}
