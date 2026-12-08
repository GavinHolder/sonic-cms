import { describe, it, expect } from "vitest";
import {
  MAX_CARD_FEATURES,
  featureLimitState,
  splitCardFeatures,
  validateFeatureRows,
  validateFeatureRowsUpdate,
  sanitizeFeatureRowsForSave,
  type FeatureRow,
} from "@/lib/packages/features";

const normal = (n: number): FeatureRow[] =>
  Array.from({ length: n }, (_, i) => ({ badge: null, value: `Feature ${i + 1}` }));
const special = (n: number): FeatureRow[] =>
  Array.from({ length: n }, (_, i) => ({ badge: null, value: `Special ${i + 1}`, special: true }));

describe("feature limit constant", () => {
  it("is 3 card features", () => {
    expect(MAX_CARD_FEATURES).toBe(3);
  });
});

describe("splitCardFeatures — mirrors the card template", () => {
  it("no banner when nothing is Special", () => {
    const s = splitCardFeatures(normal(2));
    expect(s.banner).toBeNull();
    expect(s.cardFeatures).toHaveLength(2);
  });
  it("two Special-flagged rows: the first is the banner, the second is a card feature", () => {
    const rows = [...normal(1), ...special(2)];
    const s = splitCardFeatures(rows);
    expect(s.banner).toBe(rows[1]);
    expect(s.cardFeatures).toEqual([rows[0], rows[2]]);
  });
  it("an unflagged 'free install' row is the banner (value, badge+value, legacy string)", () => {
    expect(splitCardFeatures([{ badge: null, value: "a" }, { badge: null, value: "FREE INSTALLATION" }]).banner?.value).toBe("FREE INSTALLATION");
    expect(splitCardFeatures([{ badge: "Free", value: "Install" }]).banner).not.toBeNull();
    expect(splitCardFeatures(["Uncapped", "Free  installation included"]).banner).toBe("Free  installation included");
  });
  it("an earlier 'free install' row wins over a later Special-flagged row", () => {
    const rows: FeatureRow[] = [{ badge: null, value: "Free install" }, ...special(1)];
    const s = splitCardFeatures(rows);
    expect(s.banner).toBe(rows[0]);
    expect(s.cardFeatures).toEqual([rows[1]]);
  });
});

describe("featureLimitState", () => {
  it.each([
    [0, true, true],
    [1, true, true],
    [3, true, true], // full, but no banner yet: one more row may be added to tick as Special
    [4, false, false],
  ])("%i ordinary rows, no banner: canAdd=%s, within limit=%s", (n, canAdd, ok) => {
    const s = featureLimitState(normal(n));
    expect(s.cardFeatureCount).toBe(n);
    expect(s.hasBanner).toBe(false);
    expect(s.canAdd).toBe(canAdd);
    expect(s.overLimitMessage === null).toBe(ok);
  });

  it("3 card features + banner is within the limit and full", () => {
    const s = featureLimitState([...normal(3), ...special(1)]);
    expect(s).toMatchObject({ cardFeatureCount: 3, hasBanner: true, specialFlagCount: 1, canAdd: false, overLimitMessage: null });
  });

  it("2 card features + banner can still add", () => {
    expect(featureLimitState([...normal(2), ...special(1)]).canAdd).toBe(true);
  });

  it("extra Special flags count as card features, with no limit on the flag itself", () => {
    const s = featureLimitState(special(4));
    expect(s).toMatchObject({ cardFeatureCount: 3, hasBanner: true, specialFlagCount: 4, overLimitMessage: null });
    expect(featureLimitState(special(5)).overLimitMessage).not.toBeNull();
  });

  it("counts rows as given, so blank rows count unless sanitized first", () => {
    const rows = [...normal(3), ...special(1), { badge: null, value: "" }];
    expect(featureLimitState(rows).overLimitMessage).not.toBeNull();
    expect(featureLimitState(sanitizeFeatureRowsForSave(rows)).overLimitMessage).toBeNull();
  });

  it("over-limit message says what is shown and how many to remove", () => {
    const msg = featureLimitState(normal(5)).overLimitMessage;
    expect(msg).toContain("first 3 features are shown");
    expect(msg).toContain("has 5");
    expect(msg).toContain("remove 2");
  });
});

describe("validateFeatureRows (strict: new packages)", () => {
  it.each([0, 1, 3])("accepts %i ordinary rows", (n) => {
    expect(validateFeatureRows(normal(n))).toBeNull();
  });
  it("accepts 3 card features + banner", () => {
    expect(validateFeatureRows([...normal(3), ...special(1)])).toBeNull();
    expect(validateFeatureRows([...special(1), ...normal(3)])).toBeNull();
  });
  it("rejects 4 card features, with or without a banner", () => {
    expect(validateFeatureRows(normal(4))).toContain("at most 3 features plus one Special banner");
    expect(validateFeatureRows([...normal(4), ...special(1)])).not.toBeNull();
  });
  it("two Special-flagged rows are fine while the card features fit", () => {
    expect(validateFeatureRows([...normal(2), ...special(2)])).toBeNull();
    expect(validateFeatureRows([...normal(3), ...special(2)])).not.toBeNull();
  });
  it("an unflagged 'free install' row is the banner, not a card feature", () => {
    expect(validateFeatureRows([...normal(3), { badge: null, value: "Free Installation" }])).toBeNull();
    expect(validateFeatureRows(["a", "b", "c", "FREE INSTALL"])).toBeNull();
  });
  it.each(["yes", 1, true])("special given as %j counts as Special", (flag) => {
    expect(validateFeatureRows([...normal(3), { badge: null, value: "Promo", special: flag }])).toBeNull();
  });
  it.each([false, 0, "", null])("special given as %j does not", (flag) => {
    expect(validateFeatureRows([...normal(3), { badge: null, value: "Promo", special: flag }])).not.toBeNull();
  });
  it("counts legacy plain-string rows", () => {
    expect(validateFeatureRows(["a", "b", "c"])).toBeNull();
    expect(validateFeatureRows(["a", "b", "c", "d"])).not.toBeNull();
    expect(validateFeatureRows(["a", "b", { badge: "Device", value: "Router" }, "d"])).not.toBeNull();
  });
  it.each([undefined, null, 42, {}, "not json", ""])("non-array input %j passes (stored as an empty list)", (raw) => {
    expect(validateFeatureRows(raw)).toBeNull();
  });
  it("a JSON string is read as the list it encodes", () => {
    expect(validateFeatureRows(JSON.stringify(normal(3)))).toBeNull();
    expect(validateFeatureRows(JSON.stringify(normal(4)))).not.toBeNull();
  });
  it("ignores blank and malformed rows", () => {
    expect(validateFeatureRows([...normal(3), { badge: null, value: "   " }, "", "  ", 7, null, { value: 1 }])).toBeNull();
  });
});

describe("validateFeatureRowsUpdate (existing packages are grandfathered)", () => {
  const twoSpecials = [...normal(3), ...special(2)]; // 4 card features: over the limit
  it("a valid list is always accepted, whatever was stored", () => {
    expect(validateFeatureRowsUpdate(normal(3), [])).toBeNull();
    expect(validateFeatureRowsUpdate([...normal(3), ...special(1)], normal(6))).toBeNull();
    expect(validateFeatureRowsUpdate(normal(1), "garbage")).toBeNull();
  });
  it("an over-limit list re-saved unchanged is accepted", () => {
    expect(validateFeatureRowsUpdate(twoSpecials, twoSpecials)).toBeNull();
    expect(validateFeatureRowsUpdate(sanitizeFeatureRowsForSave(twoSpecials), twoSpecials)).toBeNull();
  });
  it("an over-limit list that is reduced but still over is accepted", () => {
    expect(validateFeatureRowsUpdate(normal(5), normal(6))).toBeNull();
  });
  it("an over-limit list that grows is rejected", () => {
    expect(validateFeatureRowsUpdate(normal(6), normal(5))).toContain("has 6");
    expect(validateFeatureRowsUpdate([...twoSpecials, ...normal(1)], twoSpecials)).not.toBeNull();
  });
  it("going over the limit from a valid or missing stored list is rejected", () => {
    expect(validateFeatureRowsUpdate(normal(4), normal(3))).not.toBeNull();
    expect(validateFeatureRowsUpdate(normal(4), null)).not.toBeNull();
  });
  it("unticking the banner on a full list is rejected (it adds a card feature)", () => {
    expect(validateFeatureRowsUpdate(normal(4), [...normal(3), ...special(1)])).not.toBeNull();
  });
});
