import { describe, it, expect } from "vitest";
import { ssrSectionsEnabled, toServerSectionProps, noscriptSafeHtml } from "@/lib/ssr-sections";

describe("ssrSectionsEnabled", () => {
  it("is off when SSR_SECTIONS is unset, whatever the host or host list", () => {
    expect(ssrSectionsEnabled({}, "site.test")).toBe(false);
    expect(ssrSectionsEnabled({ SSR_SECTIONS_HOSTS: "site.test" }, "site.test")).toBe(false);
    expect(ssrSectionsEnabled({ SSR_SECTIONS: undefined }, null)).toBe(false);
  });

  it("is off for any value other than exactly 1", () => {
    for (const value of ["", "0", "true", "yes", "on", "11", "1x"]) {
      expect(ssrSectionsEnabled({ SSR_SECTIONS: value }, "site.test")).toBe(false);
    }
  });

  it("is on for every host when SSR_SECTIONS=1 and no host list is set", () => {
    expect(ssrSectionsEnabled({ SSR_SECTIONS: "1" }, "site.test")).toBe(true);
    expect(ssrSectionsEnabled({ SSR_SECTIONS: " 1 " }, "other.test")).toBe(true);
    expect(ssrSectionsEnabled({ SSR_SECTIONS: "1" }, null)).toBe(true);
    expect(ssrSectionsEnabled({ SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: "" }, "site.test")).toBe(true);
    expect(ssrSectionsEnabled({ SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: "   " }, "site.test")).toBe(true);
  });

  it("with a host list, is on only for a listed host", () => {
    const env = { SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: "staging.site.test,preview.site.test" };
    expect(ssrSectionsEnabled(env, "staging.site.test")).toBe(true);
    expect(ssrSectionsEnabled(env, "preview.site.test")).toBe(true);
    expect(ssrSectionsEnabled(env, "www.site.test")).toBe(false);
    expect(ssrSectionsEnabled(env, "site.test")).toBe(false);
    expect(ssrSectionsEnabled(env, "evil-staging.site.test")).toBe(false);
    expect(ssrSectionsEnabled(env, "staging.site.test.evil.test")).toBe(false);
  });

  it("ignores case on both sides", () => {
    const env = { SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: "Staging.Site.TEST" };
    expect(ssrSectionsEnabled(env, "STAGING.site.test")).toBe(true);
  });

  it("ignores a port suffix on the request host and on list entries", () => {
    expect(
      ssrSectionsEnabled({ SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: "staging.site.test" }, "staging.site.test:3000"),
    ).toBe(true);
    expect(
      ssrSectionsEnabled({ SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: "localhost:3000" }, "localhost:8080"),
    ).toBe(true);
    expect(ssrSectionsEnabled({ SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: "[::1]:3000" }, "[::1]:8080")).toBe(true);
    expect(ssrSectionsEnabled({ SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: "[::1]" }, "[::2]:8080")).toBe(false);
  });

  it("ignores empty entries and surrounding spaces in the list", () => {
    const env = { SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: " , staging.site.test ,, " };
    expect(ssrSectionsEnabled(env, "staging.site.test")).toBe(true);
    expect(ssrSectionsEnabled(env, "www.site.test")).toBe(false);
    // An empty request host never matches an empty entry.
    expect(ssrSectionsEnabled(env, "")).toBe(false);
    expect(ssrSectionsEnabled(env, "   ")).toBe(false);
  });

  it("is off when a host list is set but has no usable entry, or the request has no host", () => {
    expect(ssrSectionsEnabled({ SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: ",,," }, "site.test")).toBe(false);
    expect(ssrSectionsEnabled({ SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: "site.test" }, null)).toBe(false);
    expect(ssrSectionsEnabled({ SSR_SECTIONS: "1", SSR_SECTIONS_HOSTS: "site.test" }, undefined)).toBe(false);
  });
});

describe("toServerSectionProps", () => {
  const date = new Date("2026-03-04T05:06:07.000Z");
  const rows = [
    { id: "a", enabled: true, order: 0, content: { h: "Live" }, contentDraft: { h: "Draft" }, createdBy: "u1", updatedAt: date },
    { id: "b", enabled: false, order: 1, content: { h: "Hidden" }, contentDraft: null, createdBy: "u1", updatedAt: date },
    { id: "c", enabled: true, order: 2, content: { h: "Also live" }, contentDraft: null, createdBy: "u2", updatedAt: date },
  ];

  it("drops disabled sections and keeps the given order", () => {
    expect(toServerSectionProps(rows).map((s) => s.id)).toEqual(["a", "c"]);
  });

  it("removes draft content and the author id, and nothing else", () => {
    const out = toServerSectionProps(rows);
    expect(JSON.stringify(out)).not.toContain("Draft");
    expect(JSON.stringify(out)).not.toContain("contentDraft");
    expect(JSON.stringify(out)).not.toContain("createdBy");
    expect(JSON.stringify(out)).not.toContain("Hidden");
    expect(out[0]).toEqual({ id: "a", enabled: true, order: 0, content: { h: "Live" }, updatedAt: "2026-03-04T05:06:07.000Z" });
  });

  it("serialises dates to the same strings the API response carries", () => {
    expect(toServerSectionProps(rows)[0].updatedAt).toBe("2026-03-04T05:06:07.000Z");
  });

  it("does not mutate its input", () => {
    const snapshot = JSON.stringify(rows);
    toServerSectionProps(rows);
    expect(JSON.stringify(rows)).toBe(snapshot);
    expect(rows[0].contentDraft).toEqual({ h: "Draft" });
  });

  it("returns an empty list for no rows or no enabled rows", () => {
    expect(toServerSectionProps([])).toEqual([]);
    expect(toServerSectionProps([{ id: "x", enabled: false }, { id: "y", enabled: null }, { id: "z" }])).toEqual([]);
  });
});

describe("noscriptSafeHtml", () => {
  it("returns ordinary markup unchanged, including other raw HTML and escaped text", () => {
    const html = '<section id="a"><h2>Hi</h2><script>1</script><p>enable noscript mode</p></section>';
    expect(noscriptSafeHtml(html)).toBe(html);
    expect(noscriptSafeHtml("<p>&lt;/noscript&gt;</p>")).toBe("<p>&lt;/noscript&gt;</p>");
    expect(noscriptSafeHtml("")).toBe("");
  });

  it("drops markup that contains a literal noscript end tag anywhere, in any case or spelling", () => {
    expect(noscriptSafeHtml("<div><noscript>x</noscript></div>")).toBe("");
    expect(noscriptSafeHtml("<div>a</NoScript>b</div>")).toBe("");
    expect(noscriptSafeHtml("<div>a</noscript >b</div>")).toBe("");
    expect(noscriptSafeHtml("<div>a</NOSCRIPT/>b</div>")).toBe("");
    expect(noscriptSafeHtml("<div>a</noscript\n>b</div>")).toBe("");
    expect(noscriptSafeHtml("<div>a</noscript")).toBe("");
  });
});
