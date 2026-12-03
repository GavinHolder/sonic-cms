/**
 * Telegram status bot — one-time link codes and the list of linked accounts. Pure.
 *
 * A link code is what proves that the person messaging the bot was sent there by
 * an administrator. Rules:
 * - 8 digits from the CSPRNG. Only its HMAC is stored (the same keyed hash the
 *   emailed codes use, lib/otp-code.ts), never the code.
 * - Single use, 10 minutes, at most 5 unused codes at a time.
 * - Checking a code compares against every unused code in constant time.
 */

import { randomInt } from "node:crypto";
import { hashOtpCode, otpCodeMatches } from "@/lib/otp-code";

export const LINK_CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_ACTIVE_CODES = 5;
export const MAX_LINKS = 10;

/** What the keyed hash is bound to, so a link code can never match an emailed code or the reverse. */
const CODE_SUBJECT = "telegram-status-bot";
const CODE_PURPOSE = "telegram-link";

export interface PendingCode {
  hash: string;
  /** ISO time after which the code no longer works. */
  expiresAt: string;
  /** Username of the administrator who generated it. */
  createdBy: string;
}

export interface BotLink {
  chatId: number;
  /** Telegram display name at the time of linking. */
  name: string;
  username: string | null;
  linkedAt: string;
  /** Username of the administrator whose code was used. */
  linkedBy: string;
}

export function generateLinkCode(): string {
  return String(randomInt(0, 100_000_000)).padStart(8, "0");
}

export function isLinkCodeShape(text: string): boolean {
  return /^\d{8}$/.test(text);
}

export function hashLinkCode(code: string): string {
  return hashOtpCode(code, CODE_SUBJECT, CODE_PURPOSE);
}

/** The codes that can still be used at `now`. */
export function activeCodes(codes: readonly PendingCode[], now: number): PendingCode[] {
  return codes.filter((code) => Date.parse(code.expiresAt) > now);
}

export type IssuedCode =
  | { ok: true; code: string; expiresAt: string; codes: PendingCode[] }
  | { ok: false; reason: "too_many" };

/** A new code for `createdBy`. Expired codes are dropped; refused while 5 are still unused. */
export function issueLinkCode(codes: readonly PendingCode[], createdBy: string, now: number, generate: () => string = generateLinkCode): IssuedCode {
  const active = activeCodes(codes, now);
  if (active.length >= MAX_ACTIVE_CODES) return { ok: false, reason: "too_many" };
  const code = generate();
  const expiresAt = new Date(now + LINK_CODE_TTL_MS).toISOString();
  return { ok: true, code, expiresAt, codes: [...active, { hash: hashLinkCode(code), expiresAt, createdBy }] };
}

export type RedeemedCode =
  | { ok: true; createdBy: string; codes: PendingCode[] }
  | { ok: false; codes: PendingCode[] };

/**
 * Use up a code. On a match the code is removed (single use). Every unused code
 * is compared, with no early exit, so the time taken does not show which matched.
 * Expired codes never match and are dropped either way.
 */
export function redeemLinkCode(codes: readonly PendingCode[], submitted: string, now: number): RedeemedCode {
  const active = activeCodes(codes, now);
  if (!isLinkCodeShape(submitted)) return { ok: false, codes: active };
  let matched: PendingCode | null = null;
  for (const code of active) {
    if (otpCodeMatches(code.hash, submitted, CODE_SUBJECT, CODE_PURPOSE) && matched === null) matched = code;
  }
  if (matched === null) return { ok: false, codes: active };
  return { ok: true, createdBy: matched.createdBy, codes: active.filter((code) => code !== matched) };
}

export type AddedLink = { ok: true; links: BotLink[] } | { ok: false; reason: "full" };

/** Add (or refresh) a linked account. At most 10; linking the same chat again replaces its entry. */
export function addLink(links: readonly BotLink[], link: BotLink): AddedLink {
  const others = links.filter((existing) => existing.chatId !== link.chatId);
  if (others.length >= MAX_LINKS) return { ok: false, reason: "full" };
  return { ok: true, links: [...others, link] };
}

export function isLinked(links: readonly BotLink[], chatId: number): boolean {
  return links.some((link) => link.chatId === chatId);
}
