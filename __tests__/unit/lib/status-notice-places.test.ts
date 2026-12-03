import { describe, it, expect } from "vitest";
import {
  MAX_NOTICE_AREA,
  MAX_NOTICE_PLACES,
  createNotice,
  hasService,
  noticePlaceNames,
  noticePlaceRows,
  noticePlaceTitle,
  parseStoredNotices,
  parseStoredNoticesStrict,
  toPublicNotices,
  type NoticePlaces,
} from "@/lib/status-notices";
import { createNoticeSchema, resolveNoticePlaces } from "@/lib/status-notices-schemas";
import { buildBanner, bannerHeadline } from "@/lib/site-notices";
import { buildStatusView, unknownStatus } from "@/lib/network-status";
import type { CoverageAreaOptions } from "@/lib/coverage-areas";

const NOW = "2026-12-03T10:00:00.000Z";
const NUL = String.fromCharCode(0);
const KNOWN = ["Core", "Fibre", "Wireless", "Voice"];

const AREAS: CoverageAreaOptions = {
  fibre: [
    { id: "r1", name: "Northfield", group: "Provider A" },
    { id: "r2", name: "Southgate", group: "Provider A" },
    { id: "r3", name: `East${NUL}side\n`, group: "" },
  ],
  towers: [{ id: "t1", name: "Hilltop tower" }, { id: "t2", name: "Ridge tower" }],
  coverageEnabled: true,
};

const BASE = { category: "outage", kind: "full", services: ["Fibre", "Wireless"], text: "Down." };
const place = (id: string, name: string) => ({ id, name });
const withPlaces = (places: Partial<NoticePlaces>, area = "") => ({ area, places: { fibre: [], towers: [], ...places } });

describe("noticePlaceRows / noticePlaceNames / noticePlaceTitle", () => {
  it("no places and no area: nothing", () => {
    expect(noticePlaceRows(withPlaces({}))).toEqual([]);
    expect(noticePlaceNames(withPlaces({}))).toEqual([]);
    expect(noticePlaceTitle([])).toBe("");
  });

  it("a notice without a `places` key (stored before places existed) is its area only", () => {
    expect(noticePlaceNames({ area: "Riverside" })).toEqual(["Riverside"]);
    expect(noticePlaceRows({ area: "Riverside" })).toEqual([{ label: "Other", names: ["Riverside"] }]);
    expect(noticePlaceTitle(noticePlaceNames({ area: "Riverside" }))).toBe("Riverside");
  });

  it("orders fibre areas, then towers, then the other area, and leaves out empty rows", () => {
    const notice = withPlaces({ fibre: [place("r1", "Northfield")], towers: [place("t1", "Hilltop tower")] }, "Riverside");
    expect(noticePlaceRows(notice)).toEqual([
      { label: "Fibre areas", names: ["Northfield"] },
      { label: "Wireless towers", names: ["Hilltop tower"] },
      { label: "Other", names: ["Riverside"] },
    ]);
    expect(noticePlaceNames(notice)).toEqual(["Northfield", "Hilltop tower", "Riverside"]);
    expect(noticePlaceRows(withPlaces({ towers: [place("t1", "Hilltop tower")] }))).toEqual([{ label: "Wireless towers", names: ["Hilltop tower"] }]);
  });

  it.each([
    [["A"], "A"],
    [["A", "B"], "A, B"],
    [["A", "B", "C"], "A, B, C"],
    [["A", "B", "C", "D"], "A, B and 2 more"],
    [["A", "B", "C", "D", "E", "F"], "A, B and 4 more"],
  ])("title of %j is %j", (names, title) => {
    expect(noticePlaceTitle(names)).toBe(title);
  });
});

describe("hasService", () => {
  it("matches the service name whatever its case or outer spaces", () => {
    expect(hasService(["Core", " FIBRE "], "fibre")).toBe(true);
    expect(hasService(["Fibre"], "wireless")).toBe(false);
    expect(hasService(["Fibre to the home"], "fibre")).toBe(false);
    expect(hasService([], "fibre")).toBe(false);
  });
});

describe("createNoticeSchema — placeIds become snapshots from the coverage map", () => {
  const schema = createNoticeSchema(KNOWN, AREAS);

  it("no placeIds: two empty lists, with or without the coverage map list", () => {
    expect(schema.parse(BASE).places).toEqual({ fibre: [], towers: [] });
    expect(createNoticeSchema(KNOWN).parse(BASE).places).toEqual({ fibre: [], towers: [] });
    expect(createNoticeSchema(KNOWN, null).parse({ ...BASE, placeIds: { fibre: [], towers: [] } }).places).toEqual({ fibre: [], towers: [] });
  });

  it("stores {id, name} with the server's own, cleaned name, in the order picked", () => {
    const out = schema.parse({ ...BASE, placeIds: { fibre: ["r3", "r1"], towers: ["t2"] } });
    expect(out.places).toEqual({
      fibre: [{ id: "r3", name: "East side" }, { id: "r1", name: "Northfield" }],
      towers: [{ id: "t2", name: "Ridge tower" }],
    });
  });

  it("never trusts names sent by the client", () => {
    const out = schema.parse({
      ...BASE,
      placeIds: { fibre: ["r1"], towers: [], names: ["Injected"] },
      places: { fibre: [{ id: "r1", name: "Injected" }], towers: [{ id: "x", name: "Injected" }] },
    });
    expect(out.places).toEqual({ fibre: [{ id: "r1", name: "Northfield" }], towers: [] });
    expect(JSON.stringify(out)).not.toContain("Injected");
  });

  it("caps a snapshot name at the area limit", () => {
    const long: CoverageAreaOptions = { ...AREAS, fibre: [{ id: "long", name: "n".repeat(300), group: "" }] };
    const out = createNoticeSchema(KNOWN, long).parse({ ...BASE, placeIds: { fibre: ["long"] } });
    expect(out.places.fibre[0].name).toHaveLength(MAX_NOTICE_AREA);
  });

  it.each([
    ["an unknown fibre area", { fibre: ["nope"] }, "One of the fibre areas is no longer on the coverage map. Choose again."],
    ["an unknown tower", { towers: ["nope"] }, "One of the towers is no longer on the coverage map. Choose again."],
    ["a tower id sent as a fibre area", { fibre: ["t1"] }, "One of the fibre areas is no longer on the coverage map. Choose again."],
    ["more than 20 fibre areas", { fibre: Array.from({ length: MAX_NOTICE_PLACES + 1 }, (_, i) => `r${i}`) }, "Choose at most 20 fibre areas."],
    ["more than 20 towers", { towers: Array.from({ length: MAX_NOTICE_PLACES + 1 }, (_, i) => `t${i}`) }, "Choose at most 20 towers."],
    ["the same id twice", { fibre: ["r1", "r1"] }, "A place was chosen twice."],
    ["an empty id", { fibre: [""] }, "That place is not recognised."],
    ["an oversize id", { towers: ["x".repeat(65)] }, "That place is not recognised."],
    ["a non-string id", { fibre: [42] }, null],
    ["ids that are not a list", { fibre: "r1" }, "The chosen places could not be read."],
    ["placeIds that is not an object", "r1", "The chosen places could not be read."],
  ])("rejects %s", (_name, placeIds, message) => {
    const out = schema.safeParse({ ...BASE, placeIds });
    expect(out.success).toBe(false);
    if (!out.success) {
      expect(out.error.issues[0].path[0]).toBe("placeIds");
      if (message !== null) expect(out.error.issues[0].message).toBe(message);
    }
  });

  it("accepts exactly 20 of each", () => {
    const many: CoverageAreaOptions = {
      fibre: Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, name: `Area ${i}`, group: "" })),
      towers: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: `Tower ${i}` })),
      coverageEnabled: false,
    };
    const out = createNoticeSchema(KNOWN, many).parse({ ...BASE, placeIds: { fibre: many.fibre.map((f) => f.id), towers: many.towers.map((t) => t.id) } });
    expect(out.places.fibre).toHaveLength(20);
    expect(out.places.towers).toHaveLength(20);
  });

  it("drops fibre ids silently when Fibre is not ticked, and tower ids when Wireless is not", () => {
    const onlyFibre = schema.parse({ ...BASE, services: ["fibre"], placeIds: { fibre: ["r1"], towers: ["t1"] } });
    expect(onlyFibre.places).toEqual({ fibre: [{ id: "r1", name: "Northfield" }], towers: [] });
    const onlyWireless = schema.parse({ ...BASE, services: ["Wireless"], placeIds: { fibre: ["r1"], towers: ["t1"] } });
    expect(onlyWireless.places).toEqual({ fibre: [], towers: [{ id: "t1", name: "Hilltop tower" }] });
    // Even ids that are not on the map are dropped, not refused, when their service is not ticked.
    const neither = schema.parse({ ...BASE, services: ["Core"], placeIds: { fibre: ["nope"], towers: ["nope"] } });
    expect(neither.places).toEqual({ fibre: [], towers: [] });
    expect(schema.parse({ category: "info", services: ["General"], text: "Hi", placeIds: { fibre: ["r1"] } }).places).toEqual({ fibre: [], towers: [] });
  });

  it("refuses picked places when the coverage map could not be read", () => {
    const out = createNoticeSchema(KNOWN, null).safeParse({ ...BASE, placeIds: { fibre: ["r1"] } });
    expect(out.success).toBe(false);
    if (!out.success) expect(out.error.issues[0].message).toBe("The coverage map could not be read. Remove the chosen areas and towers, or try again.");
    // ...but a notice with only the free-text area still posts.
    expect(createNoticeSchema(KNOWN, null).parse({ ...BASE, area: "Riverside" }).area).toBe("Riverside");
  });

  it("resolveNoticePlaces is the same rule on its own", () => {
    expect(resolveNoticePlaces(undefined, ["Fibre"], null)).toEqual({ ok: true, places: { fibre: [], towers: [] } });
    expect(resolveNoticePlaces({ towers: ["t1"] }, ["Wireless"], AREAS)).toEqual({ ok: true, places: { fibre: [], towers: [{ id: "t1", name: "Hilltop tower" }] } });
  });
});

describe("stored notices and places", () => {
  const ids = () => { let n = 0; return () => `id-${++n}`; };
  const OLD = {
    id: "old", category: "outage", kind: "full", services: ["Fibre"], area: "Riverside", status: "open",
    createdAt: NOW, resolvedAt: null, scheduledStart: null, scheduledEnd: null,
    entries: [{ id: "e1", text: "Fibre is down.", at: NOW }],
  };

  it("createNotice stores the snapshots", () => {
    const input = createNoticeSchema(KNOWN, AREAS).parse({ ...BASE, area: "Riverside", placeIds: { fibre: ["r1"], towers: ["t1"] } });
    const result = createNotice([], input, NOW, ids());
    if (!result.ok) throw new Error("expected ok");
    expect(result.notice.places).toEqual({ fibre: [{ id: "r1", name: "Northfield" }], towers: [{ id: "t1", name: "Hilltop tower" }] });
    expect(result.notice.area).toBe("Riverside");
    // Survives a save and a strict re-read unchanged.
    expect(parseStoredNoticesStrict(JSON.parse(JSON.stringify(result.notices)))).toEqual(result.notices);
  });

  it("a notice stored before places existed reads fine, lenient and strict, with every other field unchanged", () => {
    const [lenient] = parseStoredNotices([OLD]);
    expect(lenient).toEqual({ ...OLD, places: { fibre: [], towers: [] } });
    expect(parseStoredNoticesStrict([OLD])).toEqual([{ ...OLD, places: { fibre: [], towers: [] } }]);
  });

  it("stored places are cleaned, capped and malformed ones dropped", () => {
    const stored = {
      ...OLD,
      places: {
        fibre: [
          { id: " r1 ", name: `North${NUL}field  East` },
          { id: "r1", name: "Duplicate id" },
          { id: "", name: "No id" },
          { id: "r2", name: "   " },
          { id: 7, name: "Bad id" },
          "junk",
          { id: "r3", name: "n".repeat(300), extra: "dropped" },
        ],
        towers: Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, name: `Tower ${i}` })),
      },
    };
    const [out] = parseStoredNotices([stored]);
    expect(out.places.fibre).toEqual([{ id: "r1", name: "North field East" }, { id: "r3", name: "n".repeat(MAX_NOTICE_AREA) }]);
    expect(out.places.towers).toHaveLength(MAX_NOTICE_PLACES);
    for (const bad of ["nope", 5, null, [], { fibre: "x", towers: 3 }]) {
      expect(parseStoredNotices([{ ...OLD, places: bad }])[0].places).toEqual({ fibre: [], towers: [] });
    }
  });

  it("visitors get the places; a notice object with no places has two empty lists", () => {
    const [stored] = parseStoredNotices([{ ...OLD, places: { fibre: [{ id: "r1", name: "Northfield" }], towers: [] } }]);
    expect(toPublicNotices([stored], NOW)[0].places).toEqual({ fibre: [{ id: "r1", name: "Northfield" }], towers: [] });
    const legacy = { ...stored, places: undefined } as unknown as typeof stored;
    expect(toPublicNotices([legacy], NOW)[0].places).toEqual({ fibre: [], towers: [] });
  });
});

describe("the one rule is used everywhere the place is shown", () => {
  const stored = (places: unknown, area = "") => parseStoredNotices([{
    id: "n1", category: "outage", kind: "full", services: ["Fibre", "Wireless"], area, places, status: "open",
    createdAt: NOW, resolvedAt: null, scheduledStart: null, scheduledEnd: null,
    entries: [{ id: "e1", text: "Down.", at: NOW }],
  }]);
  const FOUR = { fibre: [place("r1", "Northfield"), place("r2", "Southgate")], towers: [place("t1", "Hilltop tower")] };
  const card = (notices: ReturnType<typeof stored>) =>
    buildStatusView({ ...unknownStatus(NOW), notices: toPublicNotices(notices, NOW) }).outages[0];
  const banner = (notices: ReturnType<typeof stored>) =>
    buildBanner(notices, { outages: true, maintenanceInProgress: true, maintenanceUpcoming: true, style: "bar", active: true }, NOW)[0];

  it("status page card: title from the places, full list in the rows", () => {
    const c = card(stored(FOUR, "Riverside"));
    expect(c.title).toBe("Northfield, Southgate and 2 more");
    expect(c.where).toEqual([
      { label: "Fibre areas", names: ["Northfield", "Southgate"] },
      { label: "Wireless towers", names: ["Hilltop tower"] },
      { label: "Other", names: ["Riverside"] },
    ]);
  });

  it("status page card without places is exactly as before: area as the title, or the services", () => {
    expect(card(stored(undefined, "Riverside"))).toMatchObject({ title: "Riverside", where: [{ label: "Other", names: ["Riverside"] }] });
    expect(card(stored(undefined))).toMatchObject({ title: "Fibre • Wireless", where: [] });
  });

  it("website notice: the same title, capped at the area limit; without places the area or the services as before", () => {
    expect(banner(stored(FOUR, "Riverside")).area).toBe("Northfield, Southgate and 2 more");
    expect(bannerHeadline(banner(stored(FOUR)))).toBe("Outage: Northfield, Southgate, Hilltop tower");
    expect(banner(stored(undefined, "Riverside")).area).toBe("Riverside");
    expect(bannerHeadline(banner(stored(undefined)))).toBe("Outage: Fibre, Wireless");
    const long = { fibre: [place("a", "a".repeat(100)), place("b", "b".repeat(100))], towers: [] };
    expect(banner(stored(long)).area).toHaveLength(MAX_NOTICE_AREA);
  });
});
