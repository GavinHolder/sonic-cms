import { describe, it, expect } from "vitest";
import {
  guardHomepageSeo,
  homepageCanonicalOrNull,
  stripSiteNameSuffix,
} from "@/lib/homepage-seo-rules";
import { buildMetadata } from "@/lib/metadata-generator";
import { defaultSeoConfig } from "@/lib/seo-config";

describe("homepageCanonicalOrNull", () => {
  it("keeps a site-root canonical, with or without the trailing slash", () => {
    expect(homepageCanonicalOrNull("https://www.example.com")).toBe("https://www.example.com");
    expect(homepageCanonicalOrNull("https://www.example.com/")).toBe("https://www.example.com/");
  });

  it("rejects the engine's double-slash canonical", () => {
    expect(homepageCanonicalOrNull("https://www.example.com//")).toBeNull();
  });

  it("rejects a canonical pointing at another path", () => {
    expect(homepageCanonicalOrNull("https://www.example.com/coming-soon")).toBeNull();
  });

  it("rejects a query or hash, even an empty one", () => {
    expect(homepageCanonicalOrNull("https://www.example.com/?a=1")).toBeNull();
    expect(homepageCanonicalOrNull("https://www.example.com/#top")).toBeNull();
    expect(homepageCanonicalOrNull("https://www.example.com/?")).toBeNull();
    expect(homepageCanonicalOrNull("https://www.example.com/#")).toBeNull();
  });

  it("rejects empty, relative, unparseable and non-http values", () => {
    expect(homepageCanonicalOrNull(null)).toBeNull();
    expect(homepageCanonicalOrNull(undefined)).toBeNull();
    expect(homepageCanonicalOrNull("")).toBeNull();
    expect(homepageCanonicalOrNull("   ")).toBeNull();
    expect(homepageCanonicalOrNull("/")).toBeNull();
    expect(homepageCanonicalOrNull("not a url")).toBeNull();
    expect(homepageCanonicalOrNull("javascript:alert(1)")).toBeNull();
  });
});

describe("stripSiteNameSuffix", () => {
  it("strips one trailing ' | <siteName>'", () => {
    expect(stripSiteNameSuffix("Home | Acme", "Acme")).toBe("Home");
  });

  it("matches the site name case-insensitively", () => {
    expect(stripSiteNameSuffix("Home | ACME", "acme")).toBe("Home");
  });

  it("strips only one suffix", () => {
    expect(stripSiteNameSuffix("Home | Acme | Acme", "Acme")).toBe("Home | Acme");
  });

  it("leaves a title without the suffix untouched", () => {
    expect(stripSiteNameSuffix("Fast fibre internet", "Acme")).toBe("Fast fibre internet");
    expect(stripSiteNameSuffix("Acme | Home", "Acme")).toBe("Acme | Home");
    expect(stripSiteNameSuffix("Home | Acme Fibre", "Acme")).toBe("Home | Acme Fibre");
  });

  it("also strips the configured separator", () => {
    expect(stripSiteNameSuffix("Home - Acme", "Acme", "-")).toBe("Home");
    expect(stripSiteNameSuffix("Home | Acme", "Acme", "-")).toBe("Home");
  });

  it("handles regex characters in the site name", () => {
    expect(stripSiteNameSuffix("Home | A.C.M.E (Pty)", "A.C.M.E (Pty)")).toBe("Home");
    expect(stripSiteNameSuffix("Home | AxCxMxE (Pty)", "A.C.M.E (Pty)")).toBe("Home | AxCxMxE (Pty)");
  });

  it("returns null for empty input or when nothing is left", () => {
    expect(stripSiteNameSuffix(null, "Acme")).toBeNull();
    expect(stripSiteNameSuffix("", "Acme")).toBeNull();
    expect(stripSiteNameSuffix("| Acme", "Acme")).toBeNull();
  });

  it("does nothing when the site name is empty", () => {
    expect(stripSiteNameSuffix("Home | Acme", "")).toBe("Home | Acme");
  });
});

describe("guardHomepageSeo", () => {
  it("returns null for a missing row", () => {
    expect(guardHomepageSeo(null, "Acme")).toBeNull();
    expect(guardHomepageSeo(undefined, "Acme")).toBeNull();
  });

  it("guards canonical and title, keeps every other field, does not mutate", () => {
    const row = {
      metaTitle: "Landing | Acme",
      canonicalUrl: "https://www.example.com//",
      metaDescription: "Desc",
      noindex: false,
    };
    const out = guardHomepageSeo(row, "Acme");
    expect(out).toEqual({
      metaTitle: "Landing",
      canonicalUrl: null,
      metaDescription: "Desc",
      noindex: false,
    });
    expect(row.canonicalUrl).toBe("https://www.example.com//");
  });
});

describe("homepage metadata through buildMetadata", () => {
  const seoConfig = { ...defaultSeoConfig, siteName: "Acme", canonicalBase: "https://www.example.com" };
  const build = (row: Parameters<typeof guardHomepageSeo>[0]) =>
    buildMetadata({ ...guardHomepageSeo(row, "Acme"), title: "Home", slug: "" }, seoConfig);

  it("an engine-auto-filled row gives the same canonical and a single site name", () => {
    const withRow = build({ metaTitle: "Home | Acme", canonicalUrl: "https://www.example.com//" });
    const noRow = build(null);
    expect(withRow.title).toBe("Home | Acme");
    expect(withRow.title).toBe(noRow.title);
    expect(withRow.alternates).toEqual(noRow.alternates);
    expect(withRow.alternates?.canonical).toBe("https://www.example.com");
  });

  it("a hand-written title and a root canonical still come through", () => {
    const meta = build({ metaTitle: "Fast fibre", canonicalUrl: "https://example.com/" });
    expect(meta.title).toBe("Fast fibre | Acme");
    expect(meta.alternates?.canonical).toBe("https://example.com/");
  });
});
