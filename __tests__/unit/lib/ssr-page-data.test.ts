import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const readSectionsForPage = vi.fn();
const readPageWithSectionRows = vi.fn();

vi.mock("@/lib/server/public-sections", () => ({
  readSectionsForPage: (...a: unknown[]) => readSectionsForPage(...a),
  readPageWithSectionRows: (...a: unknown[]) => readPageWithSectionRows(...a),
}));

import { loadInitialSections, loadInitialFullPage } from "@/lib/server/ssr-page-data";

const date = new Date("2026-05-06T07:08:09.000Z");
const sectionRows = [
  { id: "s1", enabled: true, order: 0, content: { h: "Live" }, contentDraft: { h: "Draft" }, createdBy: "u1", updatedAt: date },
  { id: "s2", enabled: false, order: 1, content: { h: "Off" }, contentDraft: null, createdBy: "u1", updatedAt: date },
];
/** What the single page read returns: page fields + raw section rows. */
const found = (over: Record<string, unknown> = {}, rows: unknown[] = sectionRows) => ({
  page: {
    id: "p1",
    slug: "about",
    title: "About",
    type: "full",
    enabled: true,
    // Not part of the client page config; must not reach the props even if present.
    status: "PUBLISHED",
    metaTitle: "seo only",
    createdBy: "admin",
    createdAt: date,
    updatedAt: date,
    ...over,
  },
  sectionRows: rows,
});

beforeEach(() => {
  readSectionsForPage.mockReset();
  readPageWithSectionRows.mockReset();
  delete process.env.SSR_SECTIONS;
  delete process.env.SSR_SECTIONS_HOSTS;
});
afterEach(() => {
  delete process.env.SSR_SECTIONS;
  delete process.env.SSR_SECTIONS_HOSTS;
});

describe("loadInitialSections", () => {
  it("returns null without touching the database when the flag is unset", async () => {
    expect(await loadInitialSections("/", "site.test")).toBeNull();
    expect(readSectionsForPage).not.toHaveBeenCalled();
  });

  it("returns null without touching the database for a host that is not listed", async () => {
    process.env.SSR_SECTIONS = "1";
    process.env.SSR_SECTIONS_HOSTS = "staging.site.test";
    expect(await loadInitialSections("/", "www.site.test")).toBeNull();
    expect(readSectionsForPage).not.toHaveBeenCalled();
  });

  it("returns enabled sections without draft content, and never asks for a page to be created", async () => {
    process.env.SSR_SECTIONS = "1";
    readSectionsForPage.mockResolvedValue(sectionRows);
    const out = await loadInitialSections("/", "site.test");
    expect(readSectionsForPage).toHaveBeenCalledWith("/");
    expect(out).toEqual([
      { id: "s1", enabled: true, order: 0, content: { h: "Live" }, updatedAt: "2026-05-06T07:08:09.000Z" },
    ]);
  });

  it("returns an empty list (not null) for a page with no enabled sections", async () => {
    process.env.SSR_SECTIONS = "1";
    readSectionsForPage.mockResolvedValue([]);
    expect(await loadInitialSections("/", "site.test")).toEqual([]);
  });

  it("returns null when the page does not exist", async () => {
    process.env.SSR_SECTIONS = "1";
    readSectionsForPage.mockResolvedValue(null);
    expect(await loadInitialSections("/", "site.test")).toBeNull();
  });

  it("returns null, not an error, when the database read fails", async () => {
    process.env.SSR_SECTIONS = "1";
    readSectionsForPage.mockRejectedValue(new Error("db down"));
    expect(await loadInitialSections("/", "site.test")).toBeNull();
  });
});

describe("loadInitialFullPage", () => {
  it("returns null without touching the database when the flag is unset", async () => {
    expect(await loadInitialFullPage("about", "site.test")).toBeNull();
    expect(readPageWithSectionRows).not.toHaveBeenCalled();
    expect(readSectionsForPage).not.toHaveBeenCalled();
  });

  it("returns the client page config and enabled sections for an enabled full page, from one read", async () => {
    process.env.SSR_SECTIONS = "1";
    readPageWithSectionRows.mockResolvedValue(found());
    const out = await loadInitialFullPage("about", "site.test");
    expect(readPageWithSectionRows).toHaveBeenCalledTimes(1);
    expect(readPageWithSectionRows).toHaveBeenCalledWith("about");
    // The sections come from that same read: no second lookup.
    expect(readSectionsForPage).not.toHaveBeenCalled();
    // Exactly what mapApiPage gives the client after a fetch: no SEO/admin fields, no drafts.
    expect(out?.page).toEqual({
      id: "p1",
      slug: "about",
      title: "About",
      type: "full",
      enabled: true,
      createdAt: "2026-05-06T07:08:09.000Z",
      updatedAt: "2026-05-06T07:08:09.000Z",
    });
    expect(out?.sections.map((s) => s.id)).toEqual(["s1"]);
    expect(JSON.stringify(out)).not.toMatch(/draft|Draft|createdBy|seo only/);
  });

  it("returns null for page types that keep the client path", async () => {
    process.env.SSR_SECTIONS = "1";
    for (const type of ["form", "pdf", "designer", "standalone", "landing", "tab"]) {
      readPageWithSectionRows.mockResolvedValue(found({ type }));
      expect(await loadInitialFullPage("about", "site.test")).toBeNull();
    }
    expect(readSectionsForPage).not.toHaveBeenCalled();
  });

  it("returns null for a disabled or missing page", async () => {
    process.env.SSR_SECTIONS = "1";
    readPageWithSectionRows.mockResolvedValue(found({ enabled: false }));
    expect(await loadInitialFullPage("about", "site.test")).toBeNull();
    readPageWithSectionRows.mockResolvedValue(null);
    expect(await loadInitialFullPage("about", "site.test")).toBeNull();
  });

  it("gives an empty section list for a full page with no sections or none enabled, as the client fetch does", async () => {
    process.env.SSR_SECTIONS = "1";
    readPageWithSectionRows.mockResolvedValue(found({}, []));
    expect((await loadInitialFullPage("about", "site.test"))?.sections).toEqual([]);
    readPageWithSectionRows.mockResolvedValue(found({}, [sectionRows[1]]));
    expect((await loadInitialFullPage("about", "site.test"))?.sections).toEqual([]);
  });

  it("returns null, not an error, when the read fails or returns an unexpected shape", async () => {
    process.env.SSR_SECTIONS = "1";
    readPageWithSectionRows.mockRejectedValue(new Error("db down"));
    expect(await loadInitialFullPage("about", "site.test")).toBeNull();
    readPageWithSectionRows.mockResolvedValue({ page: found().page, sectionRows: undefined });
    expect(await loadInitialFullPage("about", "site.test")).toBeNull();
  });
});
