import { describe, it, expect } from "vitest";
import { isCertainNotFound, slugLookupCandidates } from "@/lib/page-not-found-rules";

describe("slugLookupCandidates", () => {
  it("returns only the slug when decoding changes nothing", () => {
    expect(slugLookupCandidates("about-us")).toEqual(["about-us"]);
  });

  it("adds the decoded form when it differs", () => {
    expect(slugLookupCandidates("caf%C3%A9")).toEqual(["caf%C3%A9", "café"]);
  });

  it("keeps the raw slug when it cannot be decoded", () => {
    expect(slugLookupCandidates("bad%E0%A4%A")).toEqual(["bad%E0%A4%A"]);
  });

  it("handles an empty slug", () => {
    expect(slugLookupCandidates("")).toEqual([""]);
  });
});

describe("isCertainNotFound", () => {
  it("is not-found when no row matches", () => {
    expect(isCertainNotFound([])).toBe(true);
  });

  it("is not-found when every matching row is disabled", () => {
    expect(isCertainNotFound([{ enabled: false }])).toBe(true);
  });

  it("renders when a matching row is enabled", () => {
    expect(isCertainNotFound([{ enabled: true }])).toBe(false);
    expect(isCertainNotFound([{ enabled: false }, { enabled: true }])).toBe(false);
  });

  it("never 404s when the lookup failed", () => {
    expect(isCertainNotFound(null)).toBe(false);
  });
});
