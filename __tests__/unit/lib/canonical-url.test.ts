import { describe, it, expect } from "vitest";
import { pageCanonicalUrl } from "@/lib/canonical-url";

describe("pageCanonicalUrl", () => {
  const base = "https://www.example.com";

  it("maps the homepage slug to the bare base", () => {
    expect(pageCanonicalUrl(base, "/")).toBe(base);
    expect(pageCanonicalUrl(base, "")).toBe(base);
    expect(pageCanonicalUrl(`${base}/`, "/")).toBe(base);
  });

  it("builds an ordinary page URL exactly as before", () => {
    expect(pageCanonicalUrl(base, "about")).toBe(`${base}/about`);
    expect(pageCanonicalUrl(base, "policies/privacy")).toBe(`${base}/policies/privacy`);
  });

  it("never produces a double slash from a trailing or leading slash", () => {
    expect(pageCanonicalUrl(`${base}/`, "about")).toBe(`${base}/about`);
    expect(pageCanonicalUrl(base, "/about")).toBe(`${base}/about`);
  });
});
