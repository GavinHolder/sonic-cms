import { describe, it, expect } from "vitest";
import {
  LINK_CODE_TTL_MS,
  MAX_ACTIVE_CODES,
  MAX_LINKS,
  activeCodes,
  addLink,
  generateLinkCode,
  hashLinkCode,
  isLinkCodeShape,
  isLinked,
  issueLinkCode,
  redeemLinkCode,
  type BotLink,
  type PendingCode,
} from "@/lib/telegram/link-codes";
import { hashOtpCode } from "@/lib/otp-code";

const NOW = Date.parse("2026-12-03T10:00:00.000Z");
const link = (chatId: number): BotLink => ({ chatId, name: `Person ${chatId}`, username: null, linkedAt: "2026-12-03T10:00:00.000Z", linkedBy: "admin" });

describe("link codes: generation", () => {
  it("is always 8 digits, including codes with leading zeros", () => {
    for (let i = 0; i < 200; i++) expect(generateLinkCode()).toMatch(/^\d{8}$/);
    expect(isLinkCodeShape("00000042")).toBe(true);
    for (const bad of ["1234567", "123456789", "1234 5678", "abcdefgh", "", "12345678\n1"]) expect(isLinkCodeShape(bad)).toBe(false);
  });

  it("stores a keyed hash, never the code, bound to this use only", () => {
    const issued = issueLinkCode([], "admin", NOW, () => "12345678");
    if (!issued.ok) throw new Error("expected a code");
    expect(issued.code).toBe("12345678");
    expect(JSON.stringify(issued.codes)).not.toContain("12345678");
    expect(issued.codes[0].hash).toMatch(/^[0-9a-f]{64}$/);
    expect(issued.codes[0].hash).toBe(hashLinkCode("12345678"));
    // An emailed code with the same digits hashes differently.
    expect(hashLinkCode("12345678")).not.toBe(hashOtpCode("12345678", "someone@example.com", "cta-form"));
    expect(issued.expiresAt).toBe(new Date(NOW + LINK_CODE_TTL_MS).toISOString());
  });

  it("refuses a sixth unused code, and counts only codes that have not expired", () => {
    let codes: PendingCode[] = [];
    for (let i = 0; i < MAX_ACTIVE_CODES; i++) {
      const issued = issueLinkCode(codes, "admin", NOW + i, () => `0000000${i}`);
      if (!issued.ok) throw new Error("expected a code");
      codes = issued.codes;
    }
    expect(issueLinkCode(codes, "admin", NOW + 10)).toEqual({ ok: false, reason: "too_many" });
    const later = issueLinkCode(codes, "admin", NOW + LINK_CODE_TTL_MS + 100, () => "99999999");
    expect(later.ok && later.codes).toHaveLength(1);
  });
});

describe("link codes: verification", () => {
  const issued = issueLinkCode([], "alice", NOW, () => "11112222");
  const second = issueLinkCode(issued.ok ? issued.codes : [], "bob", NOW, () => "33334444");
  const codes = second.ok ? second.codes : [];

  it("accepts the right code once and says who created it", () => {
    const first = redeemLinkCode(codes, "33334444", NOW + 1000);
    expect(first).toMatchObject({ ok: true, createdBy: "bob" });
    expect(first.codes).toHaveLength(1);
    // Single use: the same code against what is left no longer matches.
    expect(redeemLinkCode(first.codes, "33334444", NOW + 2000).ok).toBe(false);
    // The other code is untouched.
    expect(redeemLinkCode(first.codes, "11112222", NOW + 2000)).toMatchObject({ ok: true, createdBy: "alice" });
  });

  it("rejects wrong codes, wrong shapes and expired codes", () => {
    expect(redeemLinkCode(codes, "00000000", NOW).ok).toBe(false);
    expect(redeemLinkCode(codes, "1111222", NOW).ok).toBe(false);
    expect(redeemLinkCode(codes, "11112222 ", NOW).ok).toBe(false);
    expect(redeemLinkCode(codes, "11112222", NOW + LINK_CODE_TTL_MS - 1).ok).toBe(true);
    const expired = redeemLinkCode(codes, "11112222", NOW + LINK_CODE_TTL_MS);
    expect(expired.ok).toBe(false);
    expect(expired.codes).toEqual([]); // expired codes are dropped
    expect(activeCodes(codes, NOW + LINK_CODE_TTL_MS)).toEqual([]);
  });

  it("never matches a damaged stored hash", () => {
    expect(redeemLinkCode([{ hash: "11112222", expiresAt: new Date(NOW + 1000).toISOString(), createdBy: "x" }], "11112222", NOW).ok).toBe(false);
  });
});

describe("linked accounts", () => {
  it("holds at most 10 and replaces an account that links again", () => {
    let links: BotLink[] = [];
    for (let i = 1; i <= MAX_LINKS; i++) {
      const added = addLink(links, link(i));
      if (!added.ok) throw new Error("expected room");
      links = added.links;
    }
    expect(addLink(links, link(99))).toEqual({ ok: false, reason: "full" });
    const again = addLink(links, { ...link(3), name: "Renamed" });
    expect(again.ok && again.links).toHaveLength(MAX_LINKS);
    expect(again.ok && again.links.find((l) => l.chatId === 3)?.name).toBe("Renamed");
    expect(isLinked(links, 5)).toBe(true);
    expect(isLinked(links, 99)).toBe(false);
  });
});
