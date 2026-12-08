import { describe, it, expect } from "vitest";
import { builtInSitemapPaths } from "@/lib/sitemap-routes";

describe("builtInSitemapPaths", () => {
  it("lists only the always-on routes when every switch is off", () => {
    expect(builtInSitemapPaths({ coverage: false, networkStatus: false, policies: false })).toEqual([
      "services",
      "support",
      "equipment",
    ]);
  });

  it("lists every route when every switch is on", () => {
    expect(builtInSitemapPaths({ coverage: true, networkStatus: true, policies: true })).toEqual([
      "coverage",
      "services",
      "support",
      "equipment",
      "network-status",
      "policies",
    ]);
  });

  it.each([
    ["coverage", { coverage: true, networkStatus: false, policies: false }],
    ["network-status", { coverage: false, networkStatus: true, policies: false }],
    ["policies", { coverage: false, networkStatus: false, policies: true }],
  ] as const)("adds %s only for its own switch", (path, gates) => {
    const paths = builtInSitemapPaths(gates);
    expect(paths).toContain(path);
    expect(paths).toHaveLength(4);
  });

  it("never lists a path twice or with a leading slash", () => {
    const paths = builtInSitemapPaths({ coverage: true, networkStatus: true, policies: true });
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.every((p) => !p.startsWith("/"))).toBe(true);
  });
});
