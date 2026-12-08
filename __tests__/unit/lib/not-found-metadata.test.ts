import { describe, it, expect } from "vitest";
import { buildMetadata } from "@/lib/metadata-generator";
import { defaultSeoConfig } from "@/lib/seo-config";

// The metadata the slug routes return for a slug that renders the 404 page.
describe("not-found metadata", () => {
  const seoConfig = { ...defaultSeoConfig, siteName: "Acme", canonicalBase: "https://www.example.com" };
  const notFoundMeta = buildMetadata({ noindex: true }, seoConfig);

  it("never says index", () => {
    expect(notFoundMeta.robots).toBe("noindex, follow");
  });

  it("carries no canonical", () => {
    expect(notFoundMeta.alternates).toBeUndefined();
  });

  it("keeps the plain site title", () => {
    expect(notFoundMeta.title).toBe("Acme");
  });

  it("a real page is unaffected: still index, follow with its canonical", () => {
    const real = buildMetadata({ title: "About", slug: "about" }, seoConfig);
    expect(real.robots).toBe("index, follow");
    expect(real.alternates).toEqual({ canonical: "https://www.example.com/about" });
  });
});
