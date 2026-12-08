import { describe, it, expect } from "vitest";
import {
  MAX_NORMAL_FEATURES,
  MAX_SPECIAL_FEATURES,
  featureLimitState,
  specialToggleBlockReason,
  validateFeatureRows,
  sanitizeFeatureRowsForSave,
  type FeatureRow,
} from "@/lib/packages/features";

const normal = (n: number): FeatureRow[] =>
  Array.from({ length: n }, (_, i) => ({ badge: null, value: `Feature ${i + 1}` }));
const special = (n: number): FeatureRow[] =>
  Array.from({ length: n }, (_, i) => ({ badge: null, value: `Special ${i + 1}`, special: true }));

describe("feature limit constants", () => {
  it("is 3 ordinary rows plus 1 Special", () => {
    expect(MAX_NORMAL_FEATURES).toBe(3);
    expect(MAX_SPECIAL_FEATURES).toBe(1);
  });
});

describe("featureLimitState", () => {
  it.each([
    [0, true],
    [1, true],
    [2, true],
    [3, false],
    [4, false],
  ])("%i ordinary rows: canAddNormal=%s", (n, canAdd) => {
    const s = featureLimitState(normal(n));
    expect(s.normalCount).toBe(n);
    expect(s.specialCount).toBe(0);
    expect(s.canAddNormal).toBe(canAdd);
    expect(s.overLimitMessage === null).toBe(n <= 3);
  });

  it.each([
    [0, true, true],
    [1, false, true],
    [2, false, false],
  ])("%i Special rows: canAddSpecial=%s, within limit=%s", (n, canAdd, ok) => {
    const s = featureLimitState(special(n));
    expect(s.specialCount).toBe(n);
    expect(s.normalCount).toBe(0);
    expect(s.canAddSpecial).toBe(canAdd);
    expect(s.overLimitMessage === null).toBe(ok);
  });

  it("3 ordinary + 1 Special is within the limit and full", () => {
    const s = featureLimitState([...normal(3), ...special(1)]);
    expect(s).toMatchObject({ normalCount: 3, specialCount: 1, canAddNormal: false, canAddSpecial: false, overLimitMessage: null });
  });

  it("counts blank rows (the editor counts what the admin sees)", () => {
    const s = featureLimitState([...normal(2), { badge: null, value: "" }]);
    expect(s.normalCount).toBe(3);
    expect(s.canAddNormal).toBe(false);
  });

  it("counts legacy plain strings as ordinary rows", () => {
    const s = featureLimitState(["Uncapped", "Free router", { badge: null, value: "x", special: true }]);
    expect(s).toMatchObject({ normalCount: 2, specialCount: 1 });
  });

  it("special:false is an ordinary row", () => {
    expect(featureLimitState([{ badge: null, value: "x", special: false }]).normalCount).toBe(1);
  });

  it("names both problems when both limits are exceeded", () => {
    const msg = featureLimitState([...normal(5), ...special(2)]).overLimitMessage;
    expect(msg).toContain("5 features");
    expect(msg).toContain("remove 2");
    expect(msg).toContain("2 Special rows");
  });
});

describe("specialToggleBlockReason", () => {
  it("allows ticking when no row is Special", () => {
    expect(specialToggleBlockReason(featureLimitState(normal(3)), false)).toBeNull();
  });
  it("blocks ticking a second Special", () => {
    expect(specialToggleBlockReason(featureLimitState([...normal(2), ...special(1)]), false)).toMatch(/already the Special/);
  });
  it("allows unticking when there is room for another ordinary row", () => {
    expect(specialToggleBlockReason(featureLimitState([...normal(2), ...special(1)]), true)).toBeNull();
  });
  it("blocks unticking when 3 ordinary rows already exist", () => {
    expect(specialToggleBlockReason(featureLimitState([...normal(3), ...special(1)]), true)).toMatch(/Remove a feature first/);
  });
});

describe("validateFeatureRows", () => {
  it.each([0, 1, 3])("accepts %i ordinary rows", (n) => {
    expect(validateFeatureRows(normal(n))).toBeNull();
  });
  it("rejects 4 ordinary rows with a plain message", () => {
    const msg = validateFeatureRows(normal(4));
    expect(msg).toContain("at most 3 features plus 1 Special");
    expect(msg).toContain("4 features");
  });
  it("accepts 1 Special, rejects 2", () => {
    expect(validateFeatureRows(special(1))).toBeNull();
    expect(validateFeatureRows(special(2))).toContain("2 Special rows");
  });
  it("accepts 3 ordinary + 1 Special, rejects 4 + 1 and 3 + 2", () => {
    expect(validateFeatureRows([...normal(3), ...special(1)])).toBeNull();
    expect(validateFeatureRows([...normal(4), ...special(1)])).not.toBeNull();
    expect(validateFeatureRows([...normal(3), ...special(2)])).not.toBeNull();
  });
  it("counts legacy plain-string rows", () => {
    expect(validateFeatureRows(["a", "b", "c"])).toBeNull();
    expect(validateFeatureRows(["a", "b", "c", "d"])).not.toBeNull();
    expect(validateFeatureRows(["a", "b", { badge: "Device", value: "Router" }, "d"])).not.toBeNull();
  });
  it.each([undefined, null, 42, {}, "not json", ""])("non-array input %j passes (stored as an empty list)", (raw) => {
    expect(validateFeatureRows(raw)).toBeNull();
  });
  it("ignores blank and malformed rows", () => {
    expect(validateFeatureRows([...normal(3), { badge: null, value: "   " }, "", "  ", 7, null, { value: 1 }])).toBeNull();
  });
  it("accepts what the editor sends for a full list with trailing blank rows", () => {
    const edited = [...normal(3), ...special(1), { badge: null, value: "" }];
    expect(validateFeatureRows(sanitizeFeatureRowsForSave(edited))).toBeNull();
  });
});
