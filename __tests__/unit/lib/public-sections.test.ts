import { describe, it, expect, vi, beforeEach } from "vitest";

const pageFindUnique = vi.fn();
const sectionFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  default: {
    page: { findUnique: (...a: unknown[]) => pageFindUnique(...a) },
    section: { findMany: (...a: unknown[]) => sectionFindMany(...a) },
  },
}));

import { readSectionsForPage, readPageWithSections } from "@/lib/server/public-sections";

beforeEach(() => {
  pageFindUnique.mockReset();
  sectionFindMany.mockReset();
});

describe("readSectionsForPage (GET /api/sections read path)", () => {
  it("runs the same two queries the route ran inline and returns the raw rows untouched", async () => {
    const rows = [
      { id: "s1", order: 0, enabled: true, content: { a: 1 }, contentDraft: { a: 2 } },
      { id: "s2", order: 1, enabled: false, content: {}, contentDraft: null },
    ];
    pageFindUnique.mockResolvedValue({ id: "p1", slug: "/" });
    sectionFindMany.mockResolvedValue(rows);

    const result = await readSectionsForPage("/");

    expect(pageFindUnique).toHaveBeenCalledWith({ where: { slug: "/" } });
    expect(sectionFindMany).toHaveBeenCalledWith({
      where: { pageId: "p1" },
      orderBy: { order: "asc" },
    });
    // Same object, no filtering, no field stripping: the API body is unchanged.
    expect(result).toBe(rows);
  });

  it("returns null (route answers 404) when the page is missing and nothing can create it", async () => {
    pageFindUnique.mockResolvedValue(null);
    expect(await readSectionsForPage("nope")).toBeNull();
    expect(sectionFindMany).not.toHaveBeenCalled();
  });

  it("never creates a page on its own; uses ensurePage only when the caller passes it", async () => {
    pageFindUnique.mockResolvedValue(null);
    sectionFindMany.mockResolvedValue([]);
    const ensure = vi.fn().mockResolvedValue({ id: "new", slug: "/" });

    expect(await readSectionsForPage("/", ensure)).toEqual([]);
    expect(ensure).toHaveBeenCalledWith("/");
    expect(sectionFindMany).toHaveBeenCalledWith({ where: { pageId: "new" }, orderBy: { order: "asc" } });
  });

  it("does not call ensurePage when the page exists, and returns null when ensurePage finds none", async () => {
    const ensure = vi.fn().mockResolvedValue(null);
    pageFindUnique.mockResolvedValue({ id: "p1" });
    sectionFindMany.mockResolvedValue([]);
    await readSectionsForPage("/", ensure);
    expect(ensure).not.toHaveBeenCalled();

    pageFindUnique.mockResolvedValue(null);
    expect(await readSectionsForPage("about", ensure)).toBeNull();
  });

  it("lets a database error propagate (the route's catch and the server page's catch both rely on it)", async () => {
    pageFindUnique.mockRejectedValue(new Error("db down"));
    await expect(readSectionsForPage("/")).rejects.toThrow("db down");
  });
});

describe("readPageWithSections (GET /api/pages/[slug] read path)", () => {
  const created = new Date("2026-01-02T03:04:05.000Z");
  const updated = new Date("2026-02-03T04:05:06.000Z");
  const row = {
    id: "p1",
    slug: "about",
    title: "About",
    type: "FULL_PAGE",
    enabled: true,
    status: "PUBLISHED",
    formConfig: undefined,
    customHtml: undefined,
    customCss: null,
    customCssUrls: "[]",
    mediaSlots: { hero: "/x.jpg" },
    metaDescription: "d",
    metaTitle: "t",
    metaKeywords: "k",
    ogImage: null,
    ogTitle: null,
    ogDescription: null,
    canonicalUrl: null,
    noindex: false,
    nofollow: false,
    publishedAt: created,
    createdBy: "user-id-1",
    createdAt: created,
    updatedAt: updated,
    seoScore: 55, // not part of the response
    createdByUser: { username: "admin", firstName: "A", lastName: "B" },
    sections: [
      {
        id: "s1",
        type: "NORMAL",
        enabled: true,
        order: 1,
        background: "white",
        content: { secret: "raw content is not in this response" },
        contentDraft: { draft: true },
        elements: [{ id: "e1", order: 0 }],
        createdBy: "user-id-1",
        createdByUser: { username: "editor" },
        createdAt: created,
        updatedAt: updated,
      },
    ],
  };

  it("queries with the same where/include/order the route used inline", async () => {
    pageFindUnique.mockResolvedValue(row);
    await readPageWithSections("about");
    expect(pageFindUnique).toHaveBeenCalledWith({
      where: { slug: "about" },
      include: {
        createdByUser: { select: { username: true, firstName: true, lastName: true } },
        sections: {
          include: {
            createdByUser: { select: { username: true } },
            elements: { orderBy: { order: "asc" } },
          },
          orderBy: { order: "asc" },
        },
      },
    });
  });

  it("serialises to exactly the JSON the route produced before the extraction", async () => {
    pageFindUnique.mockResolvedValue(row);
    const page = await readPageWithSections("about");
    // Key order matters for a byte-identical body, so compare the serialised string.
    expect(JSON.stringify(page)).toBe(
      JSON.stringify({
        id: "p1",
        slug: "about",
        title: "About",
        type: "full",
        enabled: true,
        status: "PUBLISHED",
        formConfig: null,
        customHtml: null,
        customCss: null,
        customCssUrls: "[]",
        mediaSlots: { hero: "/x.jpg" },
        metaDescription: "d",
        metaTitle: "t",
        metaKeywords: "k",
        ogImage: null,
        ogTitle: null,
        ogDescription: null,
        canonicalUrl: null,
        noindex: false,
        nofollow: false,
        publishedAt: "2026-01-02T03:04:05.000Z",
        createdBy: "admin",
        createdAt: "2026-01-02T03:04:05.000Z",
        updatedAt: "2026-02-03T04:05:06.000Z",
        sections: [
          {
            id: "s1",
            type: "NORMAL",
            enabled: true,
            order: 1,
            background: "white",
            elements: [{ id: "e1", order: 0 }],
            createdBy: "editor",
            createdAt: "2026-01-02T03:04:05.000Z",
            updatedAt: "2026-02-03T04:05:06.000Z",
          },
        ],
      }),
    );
  });

  it("maps every page type as before and lower-cases an unmapped one", async () => {
    const cases: Array<[string, string]> = [
      ["FORM", "form"],
      ["PDF", "pdf"],
      ["DESIGNER", "designer"],
      ["FULL_PAGE", "full"],
      ["LANDING", "landing"],
      ["TAB_PAGE", "tab"],
      ["STANDALONE", "standalone"],
      ["SOMETHING_NEW", "something_new"],
    ];
    for (const [prismaType, clientType] of cases) {
      pageFindUnique.mockResolvedValue({ ...row, type: prismaType });
      expect((await readPageWithSections("about"))?.type).toBe(clientType);
    }
  });

  it("returns null (route answers 404) when the slug has no row", async () => {
    pageFindUnique.mockResolvedValue(null);
    expect(await readPageWithSections("nope")).toBeNull();
  });
});
