"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useToast } from "@/components/admin/ToastProvider";
import ConfirmDialog from "@/components/admin/ConfirmDialog";
import ImageFieldWithUpload from "@/components/admin/ImageFieldWithUpload";
import { toEditableFeatureRows, sanitizeFeatureRowsForSave, parsePackageFeatures, featureLimitState, validateFeatureRows, FEATURE_LIMIT_HELP, FEATURE_MULTI_SPECIAL_NOTE, MAX_CARD_FEATURES, type FeatureRow } from "@/lib/packages/features";
import ScheduledChangesManager from "./ScheduledChangesManager";

type Category = "FNO" | "WISP" | "WIRELESS" | "VOICE";

interface Pkg {
  id: string;
  name: string;
  speedDown?: string | null;
  speedUp?: string | null;
  price: string;
  period?: string | null;
  // Raw Package.features JSON — a mix of legacy plain strings and admin-managed
  // {badge, value} objects can coexist across different packages (see
  // lib/packages/features.ts). Left loosely typed here; the edit form normalizes
  // it to FeatureRow[] via toEditableFeatureRows before rendering/saving.
  features: unknown;
  popular: boolean;
  isActive: boolean;
  order: number;
  maxDistanceM?: number | null;
  kind?: "DATA" | "VAS";
  term?: string | null;
  categoryId?: string | null;
  productTypeId?: string | null;
  // Per-package pricing card color override. null/undefined = no override, falls
  // back to this package's network color (Network.color). Takes priority over the
  // network's color for this specific package's card when set.
  color?: string | null;
  // Empty/undefined = unrestricted (available everywhere the network covers, the
  // pre-existing default). Non-empty = only offered in these specific regions of
  // the package's own network — see restrictedRegions on the Package model.
  restrictedRegions?: { id: string }[];
}
interface CoverageRegionRef { id: string; name: string; }
interface ServiceCategory { id: string; name: string; order: number; isActive: boolean; }
interface PackageTerm {
  id: string;
  name: string;
  kind: "DATA" | "VAS";
  billsMonthly: boolean;
  order: number;
  isActive: boolean;
}
interface FeatureBadgeType {
  id: string;
  name: string;
  helpText?: string | null;
  // null = General — offered for every category, same as every badge type created
  // before this field existed. Set to scope a badge to just one category's
  // vocabulary (e.g. "Line Rental" only makes sense for Voice).
  category?: Category | null;
  order: number;
  isActive: boolean;
}
interface ProductType {
  id: string;
  name: string;
  slug: string;
  icon?: string | null;
  color: string;
  order: number;
  isActive: boolean;
  // Optional link to the ServiceCategory this product type is grouped under (e.g.
  // "AirFibre" -> "Wireless"). Unassigned (null) by default — drives the top-level
  // grouping fallback in CardTabsBlock/ProductGridBlock (serviceCategorySlug ?? productTypeSlug).
  serviceCategoryId?: string | null;
  // Optional Media Library image — shown as the pricing section's background while
  // this product type's tab is selected (see /api/packages productTypeBackgroundUrl
  // and the "background-override" postMessage listener in FlexibleSectionRenderer.tsx).
  // Unset (null) = the section keeps its own normally-configured background.
  backgroundImageUrl?: string | null;
}

// The billing-period suffix shown next to price (e.g. "R599/month") is derived
// from Term instead of being a free-text field — Term already IS the contract
// period, so a separate manually-typed value was redundant and error-prone
// (e.g. someone typing "24" instead of "/month" ran the digits straight into
// the price with no separator). Term options themselves are admin-managed
// (PackageTerm, see prisma/schema.prisma) — this looks up the live list by
// name (Package.term stays a plain string, no FK).
//
// ASSUMPTIONS:
// 1. `terms` is the live PackageTerm list for the relevant kind (or the full list —
//    matching is by name only, kind isn't consulted here).
// 2. `term` is the raw Package.term string, which may not match any current
//    PackageTerm row (renamed/deleted term, or legacy data).
//
// FAILURE MODES:
// - No term selected (null/empty) → once-off price, no suffix. Correct: an
//   unspecified term shouldn't imply a recurring bill.
// - Term set but matches no PackageTerm row (stale/renamed/deleted) → falls back to
//   "/month". This direction is deliberate: silently mislabeling a real recurring
//   price as once-off is the more damaging failure (undercuts the displayed price),
//   whereas defaulting to the far-more-common monthly case is a safe assumption.
function termToPeriod(term: string | null | undefined, terms: PackageTerm[]): string {
  if (!term) return "";
  const match = terms.find((t) => t.name === term);
  return !match || match.billsMonthly ? "/month" : "";
}
interface Network {
  id: string;
  name: string;
  slug: string;
  category: Category;
  color: string;
  logoUrl?: string | null;
  description?: string | null;
  isActive: boolean;
  order: number;
  packages: Pkg[];
  regions?: CoverageRegionRef[];
  _count?: { regions: number };
}

const CATEGORY_BADGE: Record<Category, string> = {
  FNO: "text-bg-primary",
  WISP: "text-bg-info",
  WIRELESS: "text-bg-success",
  VOICE: "text-bg-danger",
};

// Page is organized into tabs by Network.category (declutters what used to be one
// long scroll of every network stacked under global admin lists). "OTHER" is a
// defensive catch-all for any network whose category value doesn't match a known
// enum member (legacy/null data) so it's never silently dropped from view — see
// `otherNetworks` below. "GLOBAL" holds the four admin-managed lists (Service
// Categories, Product Types, Package Terms, Feature Badge Types): these are flat
// tables with no per-category relation in the schema, so they get their own tab
// instead of being faked as split per network-category.
type TabKey = Category | "OTHER" | "GLOBAL" | "SCHEDULED";
const CATEGORY_ORDER: Category[] = ["FNO", "WISP", "WIRELESS", "VOICE"];
const CATEGORY_TAB_LABEL: Record<Category, string> = {
  FNO: "FNO (Fibre)",
  WISP: "WISP",
  WIRELESS: "Wireless",
  VOICE: "Voice",
};

const slugify = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

// Reusable Networks & Packages manager. Rendered inside AdminLayout (standalone
// page) OR inside the coverage-maps plugin admin as a tab — both provide the
// ToastProvider that useToast() needs.
export default function NetworksManager() {
  const toast = useToast();
  const [networks, setNetworks] = useState<Network[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [activeTab, setActiveTab] = useState<TabKey>("FNO");

  // Packages sub-panel (per-network, keyed by network id): active Product-Type tab
  // ("ALL" default, or a productTypeId, or "__general__" for untyped packages),
  // the search filter text, and the set of currently bulk-selected package ids.
  const [pkgTab, setPkgTab] = useState<Record<string, string>>({});
  const [pkgSearch, setPkgSearch] = useState<Record<string, string>>({});
  const [selectedPkgIds, setSelectedPkgIds] = useState<Record<string, Set<string>>>({});

  const [netModal, setNetModal] = useState<Partial<Network> | null>(null);
  // termVariants: "Term Variants" quick-add (see savePackage) — a list of extra
  // (term, price) pairs that each become their own *sibling* Package row on save,
  // sharing every other field with the main form. Available in both Add and Edit:
  // in Add, the variants are created alongside the package being created; in Edit,
  // they're created alongside the package being edited (which keeps its own single
  // term/price, edited normally via the Term/Price fields above — a variant row
  // never rewrites the package being edited itself).
  // `features`: optional per-variant override — undefined means "inherit the shared
  // Features list from the main form" (the common case, e.g. Prepaid vs 24-Month
  // often differ in inclusions/caps); set means "use this variant's own list".
  const [pkgModal, setPkgModal] = useState<{ networkId: string; pkg: Partial<Pkg>; termVariants?: { term: string; price: string; features?: FeatureRow[] }[] } | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; message: string; onConfirm: () => void } | null>(null);

  // Package modal — which of the less-common sections (Term Variants, Rules &
  // Visibility) start collapsed. Computed ONCE per modal open (not on every keystroke —
  // see the pkgModal===null dependency below) so a package that already has variants
  // or a distance limit/Popular set opens with that section visibly expanded, while a
  // fresh Add Package starts with both tucked away.
  const [pkgCollapsed, setPkgCollapsed] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!pkgModal) return;
    const hasVariants = (pkgModal.termVariants?.length ?? 0) > 0;
    const hasRules = pkgModal.pkg.maxDistanceM != null || pkgModal.pkg.popular === true || (pkgModal.pkg.restrictedRegions?.length ?? 0) > 0;
    setPkgCollapsed(new Set<string>([...(hasVariants ? [] : ["variants"]), ...(hasRules ? [] : ["rules"])]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pkgModal === null]);
  const togglePkgSection = (key: string) =>
    setPkgCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });

  const [categories, setCategories] = useState<ServiceCategory[]>([]);
  const [newCategory, setNewCategory] = useState("");
  const [vasEnabled, setVasEnabled] = useState(false);

  const [productTypes, setProductTypes] = useState<ProductType[]>([]);
  const [ptModal, setPtModal] = useState<Partial<ProductType> | null>(null);

  const [packageTerms, setPackageTerms] = useState<PackageTerm[]>([]);
  const [termModal, setTermModal] = useState<Partial<PackageTerm> | null>(null);

  const [featureBadgeTypes, setFeatureBadgeTypes] = useState<FeatureBadgeType[]>([]);
  const [fbtModal, setFbtModal] = useState<Partial<FeatureBadgeType> | null>(null);

  // The currently-selected network's category, used to scope the Feature Badge
  // Type options offered in the Package form to just General + this category's own
  // badges — e.g. editing a package on a Voice network only offers Voice badges
  // (plus General ones), not Fibre/Wireless-specific ones that don't apply here.
  const pkgNetworkCategory: Category | undefined = pkgModal ? networks.find((n) => n.id === pkgModal.networkId)?.category : undefined;
  const badgeTypesForCurrentPkg = featureBadgeTypes.filter(
    (t) => t.isActive && (t.category == null || t.category === pkgNetworkCategory)
  );

  // Tracks whether mousedown started directly on each modal's backdrop — a click event
  // resolves to the nearest common ancestor of mousedown/mouseup targets, so a
  // text-selection drag that starts inside a dialog and ends on the backdrop would
  // otherwise register as a backdrop click and close the modal mid-selection. Each modal
  // gets its own ref (they're never open simultaneously, but kept independent for clarity).
  const netModalBackdropMouseDownOnSelf = useRef(false);
  const ptModalBackdropMouseDownOnSelf = useRef(false);
  const termModalBackdropMouseDownOnSelf = useRef(false);
  const fbtModalBackdropMouseDownOnSelf = useRef(false);
  const pkgModalBackdropMouseDownOnSelf = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/networks");
      if (r.ok) setNetworks(await r.json());
      else toast.error("Failed to load networks");
    } catch { toast.error("Failed to load networks"); }
    finally { setLoading(false); }
  }, [toast]);

  const loadCategories = useCallback(async () => {
    try { const r = await fetch("/api/service-categories"); if (r.ok) setCategories(await r.json()); } catch { /* ignore */ }
  }, []);

  const loadProductTypes = useCallback(async () => {
    try { const r = await fetch("/api/product-types"); if (r.ok) setProductTypes(await r.json()); } catch { /* ignore */ }
  }, []);

  const loadPackageTerms = useCallback(async () => {
    try { const r = await fetch("/api/package-terms"); if (r.ok) setPackageTerms(await r.json()); } catch { /* ignore */ }
  }, []);

  const loadFeatureBadgeTypes = useCallback(async () => {
    try { const r = await fetch("/api/feature-badge-types"); if (r.ok) setFeatureBadgeTypes(await r.json()); } catch { /* ignore */ }
  }, []);

  useEffect(() => { load(); loadCategories(); loadProductTypes(); loadPackageTerms(); loadFeatureBadgeTypes(); }, [load, loadCategories, loadProductTypes, loadPackageTerms, loadFeatureBadgeTypes]);
  useEffect(() => {
    fetch("/api/features/coverage-maps")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { const cfg = d?.config ?? d?.data?.config ?? {}; setVasEnabled(!!cfg.showValueAddedServices); })
      .catch(() => {});
  }, []);

  // ── Categories ─────────────────────────────────────────────────────────────
  const addCategory = async () => {
    const name = newCategory.trim();
    if (!name) return;
    const res = await fetch("/api/service-categories", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, order: categories.length }) });
    if (res.ok) { setNewCategory(""); loadCategories(); toast.success("Category added"); } else toast.error("Failed to add category");
  };
  const deleteCategory = (c: ServiceCategory) =>
    setConfirm({ title: "Delete category", message: `Delete "${c.name}"? Packages using it become uncategorised.`, onConfirm: async () => {
      const res = await fetch(`/api/service-categories/${c.id}`, { method: "DELETE" });
      if (res.ok) { loadCategories(); toast.success("Category deleted"); } else toast.error("Delete failed");
      setConfirm(null);
    } });

  // ── Product Types (Product Card Grid Layer 1 scope) ──────────────────────────
  const saveProductType = async () => {
    if (!ptModal) return;
    const isNew = !ptModal.id;
    const payload = {
      name: ptModal.name?.trim(),
      slug: ptModal.slug,
      icon: ptModal.icon || "",
      color: ptModal.color || "#22c55e",
      order: ptModal.order ?? 0,
      isActive: ptModal.isActive ?? true,
      serviceCategoryId: ptModal.serviceCategoryId || "",
      backgroundImageUrl: ptModal.backgroundImageUrl || "",
    };
    if (!payload.name) { toast.error("Name required"); return; }
    const res = await fetch(isNew ? "/api/product-types" : `/api/product-types/${ptModal.id}`, {
      method: isNew ? "POST" : "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) { toast.success(`Product type ${isNew ? "created" : "updated"}`); setPtModal(null); loadProductTypes(); }
    else toast.error("Save failed");
  };

  const deleteProductType = (pt: ProductType) =>
    setConfirm({ title: "Delete product type", message: `Delete "${pt.name}"? Packages using it become unassigned.`, onConfirm: async () => {
      const res = await fetch(`/api/product-types/${pt.id}`, { method: "DELETE" });
      if (res.ok) { loadProductTypes(); toast.success("Product type deleted"); } else toast.error("Delete failed");
      setConfirm(null);
    } });

  // ── Package Terms (admin-managed, replaces the old hardcoded TERMS constant) ─
  const saveTerm = async () => {
    if (!termModal) return;
    const isNew = !termModal.id;
    const payload = {
      name: termModal.name?.trim(),
      kind: termModal.kind ?? "DATA",
      billsMonthly: termModal.billsMonthly ?? true,
      order: termModal.order ?? 0,
      isActive: termModal.isActive ?? true,
    };
    if (!payload.name) { toast.error("Name required"); return; }
    const res = await fetch(isNew ? "/api/package-terms" : `/api/package-terms/${termModal.id}`, {
      method: isNew ? "POST" : "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) { toast.success(`Term ${isNew ? "created" : "updated"}`); setTermModal(null); loadPackageTerms(); }
    else toast.error("Save failed");
  };

  const deleteTerm = (t: PackageTerm) =>
    setConfirm({ title: "Delete term", message: `Delete "${t.name}"? Packages using it keep their term text but it stops matching this option.`, onConfirm: async () => {
      const res = await fetch(`/api/package-terms/${t.id}`, { method: "DELETE" });
      if (res.ok) { loadPackageTerms(); toast.success("Term deleted"); } else toast.error("Delete failed");
      setConfirm(null);
    } });

  // ── Feature Badge Types (admin-managed labels for Package features rows) ────
  const saveFeatureBadgeType = async () => {
    if (!fbtModal) return;
    const isNew = !fbtModal.id;
    const payload = {
      name: fbtModal.name?.trim(),
      helpText: fbtModal.helpText?.trim() || "",
      category: fbtModal.category ?? null,
      order: fbtModal.order ?? 0,
      isActive: fbtModal.isActive ?? true,
    };
    if (!payload.name) { toast.error("Name required"); return; }
    const res = await fetch(isNew ? "/api/feature-badge-types" : `/api/feature-badge-types/${fbtModal.id}`, {
      method: isNew ? "POST" : "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) { toast.success(`Feature badge type ${isNew ? "created" : "updated"}`); setFbtModal(null); loadFeatureBadgeTypes(); }
    else toast.error("Save failed");
  };

  const deleteFeatureBadgeType = (t: FeatureBadgeType) =>
    setConfirm({ title: "Delete feature badge type", message: `Delete "${t.name}"? Packages using it keep their stored badge name but it stops matching this option (no help text shown, value still renders).`, onConfirm: async () => {
      const res = await fetch(`/api/feature-badge-types/${t.id}`, { method: "DELETE" });
      if (res.ok) { loadFeatureBadgeTypes(); toast.success("Feature badge type deleted"); } else toast.error("Delete failed");
      setConfirm(null);
    } });

  // ── Global value-added-services visibility ───────────────────────────────────
  const toggleVas = async (on: boolean) => {
    setVasEnabled(on);
    try {
      const cur = await fetch("/api/features/coverage-maps").then((r) => (r.ok ? r.json() : null));
      const cfg = cur?.config ?? cur?.data?.config ?? {};
      await fetch("/api/features/coverage-maps", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: { ...cfg, showValueAddedServices: on } }) });
    } catch { /* ignore */ }
  };

  const toggle = (id: string) =>
    setExpanded((p) => {
      const s = new Set(p);
      if (s.has(id)) {
        s.delete(id);
        // Collapsing hides the bulk-select checkboxes — clear the selection so it
        // can't be silently bulk-deleted later after being re-expanded stale.
        clearPkgSelection(id);
      } else {
        s.add(id);
      }
      return s;
    });

  // ── Network save ───────────────────────────────────────────────
  const saveNetwork = async () => {
    if (!netModal) return;
    const isNew = !netModal.id;
    const payload = {
      name: netModal.name?.trim(),
      slug: (netModal.slug || slugify(netModal.name || "")).trim(),
      category: netModal.category || "FNO",
      color: netModal.color || "#22c55e",
      logoUrl: netModal.logoUrl || "",
      description: netModal.description || "",
      isActive: netModal.isActive ?? true,
      order: netModal.order ?? 0,
    };
    if (!payload.name || !payload.slug) { toast.error("Name and slug required"); return; }
    const res = await fetch(isNew ? "/api/networks" : `/api/networks/${netModal.id}`, {
      method: isNew ? "POST" : "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) { toast.success(`Network ${isNew ? "created" : "updated"}`); setNetModal(null); load(); }
    else toast.error("Save failed (slug may be taken)");
  };

  const deleteNetwork = (n: Network) =>
    setConfirm({
      title: "Delete network",
      message: `Delete "${n.name}" and its ${n.packages.length} package(s)? Regions keep their data but unlink.`,
      onConfirm: async () => {
        const res = await fetch(`/api/networks/${n.id}`, { method: "DELETE" });
        if (res.ok) { toast.success("Network deleted"); load(); } else toast.error("Delete failed");
        setConfirm(null);
      },
    });

  // ── Package save ───────────────────────────────────────────────
  const savePackage = async () => {
    if (!pkgModal) return;
    const { networkId, pkg, termVariants } = pkgModal;
    const isNew = !pkg.id;
    const payload = {
      name: pkg.name?.trim(),
      price: (pkg.price || "").trim(),
      speedDown: pkg.speedDown || "",
      speedUp: pkg.speedUp || "",
      period: pkg.period ?? "/month",
      // Always saved as {badge, value}[] going forward — a row left on "— Free text —"
      // saves as {badge: null, value: "..."}, not a bare string, so the two live
      // shapes (see lib/packages/features.ts) don't keep multiplying past this point.
      features: sanitizeFeatureRowsForSave(toEditableFeatureRows(pkg.features)),
      maxDistanceM: pkg.maxDistanceM ?? null,
      kind: pkg.kind ?? "DATA",
      term: pkg.term ?? null,
      categoryId: pkg.categoryId ?? null,
      productTypeId: pkg.productTypeId ?? null,
      color: pkg.color || null,
      restrictedRegionIds: (pkg.restrictedRegions || []).map((r) => r.id),
      popular: pkg.popular ?? false,
      isActive: pkg.isActive ?? true,
      order: pkg.order ?? 0,
      // Moving an existing package to a different network. Ignored by the POST (add)
      // route — the target network there is already fixed by the URL — but the PUT
      // (edit) route applies it, letting the admin re-parent a package (e.g. a Voice
      // package created under a WISP network by mistake) without deleting/recreating it.
      networkId,
    };
    if (!payload.name || !payload.price) { toast.error("Name and price required"); return; }

    // Term Variants quick-add (Add and Edit — see modal JSX below): each completed
    // extra (term, price) row becomes its own separate sibling Package row, sharing
    // every other field with the main form via `payload` (never rewrites the package
    // being edited itself — that one is saved normally above via `payload`/`url`).
    // Validate up front so a half-filled row (term picked but no price, or vice
    // versa) doesn't silently vanish instead of erroring.
    const variants = termVariants || [];
    for (const v of variants) {
      if (!!v.term !== !!v.price.trim()) {
        toast.error("Complete or remove the incomplete term variant row (needs both a term and a price)");
        return;
      }
    }
    const completeVariants = variants.filter((v) => v.term && v.price.trim());
    // Variants are saved after the main package, so an over-limit variant must be
    // caught before anything is written. Every variant is created as a NEW package
    // (strict rule in the API, nothing stored to grandfather against) — including one
    // that inherits the shared list, which the main package may only be allowed to
    // keep because it was stored that way before the limit existed.
    for (const v of completeVariants) {
      const variantError = validateFeatureRows(v.features !== undefined ? sanitizeFeatureRowsForSave(v.features) : payload.features);
      if (variantError) { toast.error(`${v.term}: ${variantError}`); return; }
    }

    const url = isNew
      ? `/api/networks/${networkId}/packages`
      : `/api/networks/${networkId}/packages/${pkg.id}`;
    const res = await fetch(url, {
      method: isNew ? "POST" : "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err: { error?: string } | null = await res.json().catch(() => null);
      toast.error(err?.error || "Save failed");
      return;
    }
    // The API authoritatively enforces "at most one Popular package per
    // networkId+productTypeId+term scope" (see lib/packages/popular.ts) and
    // reports back which sibling(s), if any, it had to unmark — surface that
    // instead of clearing another package's flag silently.
    const savedPkg: { clearedPopularNames?: string[] } = await res.json();
    const clearedPopularNames = [...(savedPkg.clearedPopularNames || [])];

    let variantFailures = 0;
    if (completeVariants.length > 0) {
      const results = await Promise.all(
        completeVariants.map((v) =>
          fetch(`/api/networks/${networkId}/packages`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...payload,
              term: v.term,
              price: v.price.trim(),
              period: termToPeriod(v.term, packageTerms),
              // Shared unless overridden — same pattern as term/price per row. A
              // variant only carries its own `features` once the admin has touched
              // that row's "Customize features" toggle in the modal.
              features: v.features !== undefined ? sanitizeFeatureRowsForSave(v.features) : payload.features,
            }),
          })
        )
      );
      variantFailures = results.filter((r) => !r.ok).length;
      const variantBodies: { clearedPopularNames?: string[] }[] = await Promise.all(
        results.filter((r) => r.ok).map((r) => r.json())
      );
      for (const b of variantBodies) clearedPopularNames.push(...(b.clearedPopularNames || []));
    }

    if (variantFailures > 0) {
      toast.error(`Package ${isNew ? "added" : "updated"}, but ${variantFailures} term variant(s) failed to save`);
    } else {
      const variantNote = completeVariants.length > 0 ? ` + ${completeVariants.length} term variant(s)` : "";
      toast.success(`Package ${isNew ? "added" : "updated"}${variantNote}`);
    }
    const uniqueCleared = Array.from(new Set(clearedPopularNames));
    if (uniqueCleared.length > 0) {
      toast.info(`Unmarked "${uniqueCleared.join('", "')}" as Popular — only one package per group can be Popular.`);
    }
    setPkgModal(null);
    load();
  };

  const deletePackage = (networkId: string, p: Pkg) =>
    setConfirm({
      title: "Delete package",
      message: `Delete "${p.name}"?`,
      onConfirm: async () => {
        const res = await fetch(`/api/networks/${networkId}/packages/${p.id}`, { method: "DELETE" });
        if (res.ok) { toast.success("Package deleted"); load(); } else toast.error("Delete failed");
        setConfirm(null);
      },
    });

  const clearPkgSelection = (networkId: string) =>
    setSelectedPkgIds((prev) => {
      if (!prev[networkId] || prev[networkId].size === 0) return prev;
      const next = { ...prev };
      delete next[networkId];
      return next;
    });

  const bulkDeletePackages = (networkId: string) => {
    const ids = Array.from(selectedPkgIds[networkId] ?? []);
    if (ids.length === 0) return;
    setConfirm({
      title: "Delete packages",
      message: `Delete ${ids.length} package${ids.length === 1 ? "" : "s"}?`,
      onConfirm: async () => {
        const results = await Promise.all(
          ids.map((id) => fetch(`/api/networks/${networkId}/packages/${id}`, { method: "DELETE" }))
        );
        const failed = results.filter((r) => !r.ok).length;
        if (failed === 0) toast.success(`${ids.length} package${ids.length === 1 ? "" : "s"} deleted`);
        else toast.error(`${failed} of ${ids.length} package(s) failed to delete`);
        clearPkgSelection(networkId);
        load();
        setConfirm(null);
      },
    });
  };

  // Defensive catch-all: networks whose category doesn't match a known enum member
  // (legacy/null data) still surface under the "Other" tab instead of vanishing.
  const otherNetworks = networks.filter((n) => !CATEGORY_ORDER.includes(n.category));
  const visibleNetworks =
    activeTab === "GLOBAL" ? [] : activeTab === "OTHER" ? otherNetworks : networks.filter((n) => n.category === activeTab);

  return (
    <>
      <div className="d-flex justify-content-end gap-2 mb-3">
        <a href="/admin/features/coverage-maps" className="btn btn-outline-secondary btn-sm">
          <i className="bi bi-map me-1" />Coverage Maps
        </a>
        <button
          className="btn btn-primary btn-sm"
          onClick={() => setNetModal({ category: activeTab === "OTHER" || activeTab === "GLOBAL" || activeTab === "SCHEDULED" ? "FNO" : activeTab, color: "#22c55e", isActive: true })}
        >
          <i className="bi bi-plus-lg me-1" />Add Network
        </button>
      </div>

      {/* Tabs — one per Network.category (declutters the old single long scroll),
          plus a defensive "Other" tab for any network with an unrecognized category
          value, plus a "Categories & Types" tab for the four flat admin-managed
          lists below (Service Categories / Product Types / Package Terms / Feature
          Badge Types) — these have no per-category relation in the schema, so they
          live in one shared tab rather than being faked as split per network-category. */}
      <ul className="nav nav-pills mb-3 flex-wrap">
        {CATEGORY_ORDER.map((cat) => {
          const count = networks.filter((n) => n.category === cat).length;
          return (
            <li className="nav-item" key={cat}>
              <button type="button" className={`nav-link ${activeTab === cat ? "active" : ""}`} onClick={() => setActiveTab(cat)}>
                {CATEGORY_TAB_LABEL[cat]} <span className="badge text-bg-light text-dark ms-1">{count}</span>
              </button>
            </li>
          );
        })}
        {otherNetworks.length > 0 && (
          <li className="nav-item">
            <button type="button" className={`nav-link ${activeTab === "OTHER" ? "active" : ""}`} onClick={() => setActiveTab("OTHER")}>
              Other <span className="badge text-bg-warning ms-1">{otherNetworks.length}</span>
            </button>
          </li>
        )}
        <li className="nav-item">
          <button type="button" className={`nav-link ${activeTab === "GLOBAL" ? "active" : ""}`} onClick={() => setActiveTab("GLOBAL")}>
            <i className="bi bi-tags me-1" />Categories &amp; Types
          </button>
        </li>
        <li className="nav-item">
          <button type="button" className={`nav-link ${activeTab === "SCHEDULED" ? "active" : ""}`} onClick={() => setActiveTab("SCHEDULED")}>
            <i className="bi bi-calendar-event me-1" />Scheduled Changes
          </button>
        </li>
      </ul>

      {activeTab === "SCHEDULED" && <ScheduledChangesManager networks={networks} />}

      {activeTab === "GLOBAL" && (
      <>
      {/* Service categories + value-added services control */}
      <div className="card shadow-sm mb-3"><div className="card-body">
        <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
          <strong className="small"><i className="bi bi-tags me-1" />Service Categories</strong>
          <div className="form-check form-switch mb-0">
            <input className="form-check-input" type="checkbox" id="vas-toggle" checked={vasEnabled} onChange={(e) => toggleVas(e.target.checked)} />
            <label className="form-check-label small" htmlFor="vas-toggle">Show value-added services on the coverage map</label>
          </div>
        </div>
        <div className="d-flex flex-wrap align-items-center gap-2">
          {categories.map((c) => (
            <span key={c.id} className="badge text-bg-light border d-inline-flex align-items-center gap-1" style={{ fontSize: 12 }}>
              {c.name}
              <button type="button" className="btn-close" style={{ fontSize: 8 }} aria-label="Delete" onClick={() => deleteCategory(c)} />
            </span>
          ))}
          <div className="input-group input-group-sm" style={{ width: 220 }}>
            <input className="form-control" placeholder="New category (e.g. Voice)" value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addCategory(); }} />
            <button className="btn btn-outline-primary" onClick={addCategory}><i className="bi bi-plus-lg" /></button>
          </div>
        </div>
      </div></div>

      {/* Product types (Product Card Grid Layer 1 scope) */}
      <div className="card shadow-sm mb-3"><div className="card-body">
        <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
          <strong className="small"><i className="bi bi-grid-3x3-gap me-1" />Product Types</strong>
          <button className="btn btn-outline-primary btn-sm" onClick={() => setPtModal({ color: "#22c55e", isActive: true, order: productTypes.length })}>
            <i className="bi bi-plus-lg me-1" />Add Product Type
          </button>
        </div>
        {productTypes.length === 0 ? (
          <p className="text-muted small mb-0">No product types yet — add one to enable the Product Card Grid block in the Designer.</p>
        ) : (
          <div className="d-flex flex-wrap align-items-center gap-2">
            {productTypes.map((pt) => (
              <span key={pt.id} className="badge text-bg-light border d-inline-flex align-items-center gap-1" style={{ fontSize: 12 }}>
                <span style={{ width: 10, height: 10, borderRadius: 3, background: pt.color, display: "inline-block" }} />
                {pt.icon ? <i className={pt.icon} /> : null}
                {pt.name}
                {pt.serviceCategoryId && (
                  <span className="text-muted">→ {categories.find((c) => c.id === pt.serviceCategoryId)?.name ?? "…"}</span>
                )}
                {!pt.isActive && <span className="text-muted">(hidden)</span>}
                <button type="button" className="btn btn-sm btn-link p-0 ms-1" style={{ fontSize: 11, lineHeight: 1 }} aria-label="Edit" onClick={() => setPtModal(pt)}><i className="bi bi-pencil" /></button>
                <button type="button" className="btn-close" style={{ fontSize: 8 }} aria-label="Delete" onClick={() => deleteProductType(pt)} />
              </span>
            ))}
          </div>
        )}
      </div></div>

      {/* Package Terms (admin-managed, drives the Term dropdown + billing-period suffix) */}
      <div className="card shadow-sm mb-3"><div className="card-body">
        <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
          <strong className="small"><i className="bi bi-calendar3 me-1" />Package Terms</strong>
          <button className="btn btn-outline-primary btn-sm" onClick={() => setTermModal({ kind: "DATA", billsMonthly: true, isActive: true, order: packageTerms.length })}>
            <i className="bi bi-plus-lg me-1" />Add Term
          </button>
        </div>
        {packageTerms.length === 0 ? (
          <p className="text-muted small mb-0">No terms yet — add the contract-term options packages can be set to (e.g. 24-Month, Prepaid).</p>
        ) : (
          <div className="d-flex flex-wrap align-items-center gap-2">
            {packageTerms.map((t) => (
              <span key={t.id} className="badge text-bg-light border d-inline-flex align-items-center gap-1" style={{ fontSize: 12 }}>
                <span className="text-muted">{t.kind}</span>
                {t.name}
                <span className="text-muted">{t.billsMonthly ? "/month" : "once-off"}</span>
                {!t.isActive && <span className="text-muted">(hidden)</span>}
                <button type="button" className="btn btn-sm btn-link p-0 ms-1" style={{ fontSize: 11, lineHeight: 1 }} aria-label="Edit" onClick={() => setTermModal(t)}><i className="bi bi-pencil" /></button>
                <button type="button" className="btn-close" style={{ fontSize: 8 }} aria-label="Delete" onClick={() => deleteTerm(t)} />
              </span>
            ))}
          </div>
        )}
      </div></div>

      {/* Feature Badge Types (admin-managed labels for the Features rows on a package) */}
      <div className="card shadow-sm mb-3"><div className="card-body">
        <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
          <strong className="small"><i className="bi bi-patch-check me-1" />Feature Badge Types</strong>
          <button className="btn btn-outline-primary btn-sm" onClick={() => setFbtModal({ isActive: true, order: featureBadgeTypes.length })}>
            <i className="bi bi-plus-lg me-1" />Add Badge Type
          </button>
        </div>
        {featureBadgeTypes.length === 0 ? (
          <p className="text-muted small mb-0">No badge types yet — add the labels a package&apos;s Features can be assigned (e.g. Device, Line Rental, Monthly Minutes).</p>
        ) : (
          <div className="d-flex flex-column gap-2">
            {/* General first, then each category in the same fixed order used everywhere
                else in this file — a category group with 0 badges is skipped entirely
                rather than shown empty. */}
            {([null, ...CATEGORY_ORDER] as (Category | null)[]).map((cat) => {
              const inGroup = featureBadgeTypes.filter((t) => (t.category ?? null) === cat);
              if (inGroup.length === 0) return null;
              return (
                <div key={cat ?? "general"}>
                  <div className="text-muted text-uppercase mb-1" style={{ fontSize: 10.5, letterSpacing: "0.06em", fontWeight: 700 }}>
                    {cat ? CATEGORY_TAB_LABEL[cat] : "General — all categories"}
                  </div>
                  <div className="d-flex flex-wrap align-items-center gap-2">
                    {inGroup.map((t) => (
                      <span key={t.id} className="badge text-bg-light border d-inline-flex align-items-center gap-1" style={{ fontSize: 12 }} title={t.helpText || undefined}>
                        {t.name}
                        {!t.isActive && <span className="text-muted">(hidden)</span>}
                        <button type="button" className="btn btn-sm btn-link p-0 ms-1" style={{ fontSize: 11, lineHeight: 1 }} aria-label="Edit" onClick={() => setFbtModal(t)}><i className="bi bi-pencil" /></button>
                        <button type="button" className="btn-close" style={{ fontSize: 8 }} aria-label="Delete" onClick={() => deleteFeatureBadgeType(t)} />
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div></div>
      </>
      )}

      {activeTab !== "GLOBAL" && activeTab !== "SCHEDULED" && (loading ? (
        <div className="text-center py-5"><div className="spinner-border text-primary" /></div>
      ) : visibleNetworks.length === 0 ? (
        <div className="card shadow-sm"><div className="card-body text-center py-5">
          <i className="bi bi-diagram-3 display-4 text-muted" style={{ opacity: 0.3 }} />
          <h6 className="mt-3">No {activeTab === "OTHER" ? "" : `${CATEGORY_TAB_LABEL[activeTab]} `}networks yet</h6>
          <p className="text-muted small">
            {networks.length === 0
              ? "Add your provider networks (e.g. Sonic Fibre, Openserve, Sonic Wireless), then attach packages and link them to coverage polygons."
              : `No networks in this category yet — click "Add Network" above to add one.`}
          </p>
        </div></div>
      ) : (
        <div className="d-flex flex-column gap-3">
          {visibleNetworks.map((n) => (
            <div key={n.id} className="card shadow-sm">
              <div className="card-body d-flex align-items-center gap-3 flex-wrap">
                <span style={{ width: 18, height: 18, borderRadius: 4, background: n.color, flexShrink: 0 }} />
                <div className="flex-grow-1" style={{ minWidth: 0 }}>
                  <div className="d-flex align-items-center gap-2">
                    <strong>{n.name}</strong>
                    <span className={`badge ${CATEGORY_BADGE[n.category]}`}>{n.category}</span>
                    {!n.isActive && <span className="badge text-bg-warning">Hidden</span>}
                  </div>
                  <small className="text-muted font-monospace">{n.slug}</small>
                </div>
                <div className="text-muted small text-nowrap">
                  {n.packages.length} pkg · {n._count?.regions ?? 0} polygon{(n._count?.regions ?? 0) !== 1 ? "s" : ""}
                </div>
                <div className="d-flex gap-1">
                  <button className="btn btn-sm btn-outline-secondary" onClick={() => toggle(n.id)}>
                    <i className={`bi bi-chevron-${expanded.has(n.id) ? "up" : "down"}`} /> Packages
                  </button>
                  <button className="btn btn-sm btn-outline-primary" onClick={() => setNetModal(n)} title="Edit"><i className="bi bi-pencil" /></button>
                  <button className="btn btn-sm btn-outline-danger" onClick={() => deleteNetwork(n)} title="Delete"><i className="bi bi-trash" /></button>
                </div>
              </div>

              {expanded.has(n.id) && (
                <div className="card-body border-top bg-light">
                  <div className="d-flex justify-content-between align-items-center mb-2 flex-wrap gap-2">
                    <div className="d-flex align-items-center gap-2 flex-wrap">
                      <h6 className="mb-0">Packages</h6>
                      {(selectedPkgIds[n.id]?.size ?? 0) > 0 && (
                        <span className="d-flex align-items-center gap-2">
                          <span className="badge text-bg-secondary">{selectedPkgIds[n.id]!.size} selected</span>
                          <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => bulkDeletePackages(n.id)}>
                            <i className="bi bi-trash me-1" />Delete selected
                          </button>
                          <button type="button" className="btn btn-sm btn-link p-0" onClick={() => clearPkgSelection(n.id)}>Clear</button>
                        </span>
                      )}
                    </div>
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => {
                        const activeTabKey = pkgTab[n.id] ?? "ALL";
                        const productTypeId = activeTabKey !== "ALL" && activeTabKey !== "__general__" ? activeTabKey : null;
                        setPkgModal({
                          networkId: n.id,
                          pkg: { period: termToPeriod(null, packageTerms), features: [], isActive: true, kind: "DATA", productTypeId },
                          termVariants: [],
                        });
                      }}
                    >
                      <i className="bi bi-plus-lg me-1" />Add Package
                    </button>
                  </div>
                  {n.packages.length === 0 ? (
                    <p className="text-muted small mb-0">No packages yet.</p>
                  ) : (() => {
                    const isVoicePkg = (p: Pkg) => categories.find((c) => c.id === p.categoryId)?.name?.trim().toLowerCase() === "voice";
                    const hasVoicePkg = n.packages.some(isVoicePkg);

                    // Group packages by Product Type to decide whether tabs are worth
                    // showing at all — a network with only one group (all typed the
                    // same, or all untyped) keeps today's flat table untouched.
                    const groupKeys = Array.from(new Set(n.packages.map((p) => p.productTypeId ?? "__general__")));
                    const showTabs = groupKeys.length >= 2;
                    const hasGeneralGroup = groupKeys.includes("__general__");
                    const hasTypedGroup = groupKeys.some((k) => k !== "__general__");
                    const tabProductTypes = productTypes
                      .filter((pt) => pt.isActive && groupKeys.includes(pt.id))
                      .sort((a, b) => a.order - b.order);

                    const activeTabKey = pkgTab[n.id] ?? "ALL";
                    const tabFiltered = !showTabs || activeTabKey === "ALL"
                      ? n.packages
                      : n.packages.filter((p) => (p.productTypeId ?? "__general__") === activeTabKey);

                    const searchQuery = (pkgSearch[n.id] ?? "").trim().toLowerCase();
                    const visiblePackages = searchQuery
                      ? tabFiltered.filter((p) =>
                          [p.name, p.term, p.price, p.speedDown, p.speedUp].some((v) => (v ?? "").toLowerCase().includes(searchQuery))
                        )
                      : tabFiltered;

                    const visibleIds = visiblePackages.map((p) => p.id);
                    const selected = selectedPkgIds[n.id] ?? new Set<string>();
                    const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));

                    const setTab = (key: string) => {
                      setPkgTab((prev) => ({ ...prev, [n.id]: key }));
                      // Switching tabs can hide previously-selected rows — drop the
                      // selection so a bulk delete can't silently reach hidden packages.
                      clearPkgSelection(n.id);
                    };

                    const toggleRow = (id: string) =>
                      setSelectedPkgIds((prev) => {
                        const next = { ...prev };
                        const s = new Set(next[n.id] ?? []);
                        if (s.has(id)) s.delete(id); else s.add(id);
                        next[n.id] = s;
                        return next;
                      });

                    const toggleAllVisible = () =>
                      setSelectedPkgIds((prev) => {
                        const next = { ...prev };
                        const s = new Set(next[n.id] ?? []);
                        if (allVisibleSelected) visibleIds.forEach((id) => s.delete(id));
                        else visibleIds.forEach((id) => s.add(id));
                        next[n.id] = s;
                        return next;
                      });

                    return (
                    <>
                      {showTabs && (
                        <div className="d-flex flex-wrap gap-1 mb-2">
                          <button type="button" className={`btn btn-sm ${activeTabKey === "ALL" ? "btn-secondary" : "btn-outline-secondary"}`} onClick={() => setTab("ALL")}>
                            All
                          </button>
                          {tabProductTypes.map((pt) => (
                            <button
                              key={pt.id}
                              type="button"
                              className={`btn btn-sm ${activeTabKey === pt.id ? "text-white border-0" : "btn-outline-secondary"}`}
                              style={activeTabKey === pt.id ? { background: pt.color } : undefined}
                              onClick={() => setTab(pt.id)}
                            >
                              {pt.name}
                            </button>
                          ))}
                          {hasGeneralGroup && hasTypedGroup && (
                            <button type="button" className={`btn btn-sm ${activeTabKey === "__general__" ? "btn-secondary" : "btn-outline-secondary"}`} onClick={() => setTab("__general__")}>
                              General
                            </button>
                          )}
                        </div>
                      )}
                      <div className="mb-2" style={{ maxWidth: 260 }}>
                        <div className="input-group input-group-sm">
                          <span className="input-group-text"><i className="bi bi-search" /></span>
                          <input
                            type="text"
                            className="form-control"
                            placeholder="Search packages..."
                            value={pkgSearch[n.id] ?? ""}
                            onChange={(e) => setPkgSearch((prev) => ({ ...prev, [n.id]: e.target.value }))}
                          />
                        </div>
                      </div>
                      {visiblePackages.length === 0 ? (
                        <p className="text-muted small mb-0">No packages match.</p>
                      ) : (
                        <div className="table-responsive">
                          <table className="table table-sm align-middle mb-0">
                            <thead>
                              <tr>
                                <th style={{ width: 32 }}>
                                  <input type="checkbox" className="form-check-input" checked={allVisibleSelected} onChange={toggleAllVisible} aria-label="Select all visible packages" />
                                </th>
                                <th>Name</th><th>Speed</th>{hasVoicePkg && <th>Bundle</th>}<th>Term</th><th>Price</th><th>Features</th><th></th>
                              </tr>
                            </thead>
                            <tbody>
                              {visiblePackages.map((p) => (
                                <tr key={p.id}>
                                  <td>
                                    <input type="checkbox" className="form-check-input" checked={selected.has(p.id)} onChange={() => toggleRow(p.id)} aria-label={`Select ${p.name}`} />
                                  </td>
                                  <td>{p.name} {p.popular && <span className="badge text-bg-warning ms-1">Popular</span>} {!p.isActive && <span className="badge text-bg-secondary ms-1">Hidden</span>}</td>
                                  <td className="small text-muted">{isVoicePkg(p) ? "—" : ([p.speedDown, p.speedUp].filter(Boolean).join(" / ") || "—")}</td>
                                  {hasVoicePkg && <td className="small text-muted">{isVoicePkg(p) ? (p.speedDown || "—") : "—"}</td>}
                                  <td>{p.term ? <span className="badge text-bg-light border">{p.term}</span> : <span className="text-muted small">—</span>}</td>
                                  <td className="text-nowrap">{p.price}{p.period && <span className="text-muted small"> {p.period}</span>}</td>
                                  <td className="small text-muted">{parsePackageFeatures(p.features).length} feature(s)</td>
                                  <td className="text-end text-nowrap">
                                    <button className="btn btn-sm btn-outline-primary me-1" onClick={() => setPkgModal({ networkId: n.id, pkg: p })} title="Edit"><i className="bi bi-pencil" /></button>
                                    <button className="btn btn-sm btn-outline-secondary me-1" onClick={() => { const { id: _id, ...rest } = p; setPkgModal({ networkId: n.id, pkg: { ...rest, name: `${p.name} (copy)`, popular: false } }); }} title="Duplicate"><i className="bi bi-copy" /></button>
                                    <button className="btn btn-sm btn-outline-danger" onClick={() => deletePackage(n.id, p)} title="Delete"><i className="bi bi-trash" /></button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                    );
                  })()}
                </div>
              )}
            </div>
          ))}
        </div>
      ))}

      {/* Network modal */}
      {netModal && (
        <div
          className="modal d-block"
          style={{ background: "rgba(0,0,0,0.5)" }}
          onMouseDown={(e) => { netModalBackdropMouseDownOnSelf.current = e.target === e.currentTarget; }}
          onClick={(e) => { if (e.target === e.currentTarget && netModalBackdropMouseDownOnSelf.current) setNetModal(null); }}
        >
          <div className="modal-dialog modal-dialog-centered" onClick={(e) => e.stopPropagation()}>
            <div className="modal-content">
              <div className="modal-header"><h5 className="modal-title">{netModal.id ? "Edit" : "Add"} Network</h5>
                <button className="btn-close" onClick={() => setNetModal(null)} /></div>
              <div className="modal-body d-flex flex-column gap-3">
                <div><label className="form-label">Name</label>
                  <input className="form-control" value={netModal.name || ""} onChange={(e) => setNetModal({ ...netModal, name: e.target.value, slug: netModal.id ? netModal.slug : slugify(e.target.value) })} placeholder="e.g. Sonic Fibre" /></div>
                <div className="row">
                  <div className="col"><label className="form-label">Category</label>
                    <select className="form-select" value={netModal.category || "FNO"} onChange={(e) => setNetModal({ ...netModal, category: e.target.value as Category })}>
                      <option value="FNO">FNO (Fibre)</option><option value="WISP">WISP</option><option value="WIRELESS">Wireless</option><option value="VOICE">Voice</option>
                    </select></div>
                  <div className="col-auto"><label className="form-label">Colour</label>
                    <input type="color" className="form-control form-control-color" value={netModal.color || "#22c55e"} onChange={(e) => setNetModal({ ...netModal, color: e.target.value })} /></div>
                </div>
                <ImageFieldWithUpload
                  label="Logo (optional)"
                  value={netModal.logoUrl || ""}
                  onChange={(url) => setNetModal({ ...netModal, logoUrl: url })}
                  helpText="Browse the Media Library or upload — shown on the coverage result cards."
                  previewMaxHeight="60px"
                />
                <div><label className="form-label">Description <span className="text-muted">(optional)</span></label>
                  <textarea className="form-control" rows={2} value={netModal.description || ""} onChange={(e) => setNetModal({ ...netModal, description: e.target.value })} /></div>
                <div className="form-check form-switch"><input className="form-check-input" type="checkbox" id="net-active" checked={netModal.isActive ?? true} onChange={(e) => setNetModal({ ...netModal, isActive: e.target.checked })} />
                  <label className="form-check-label" htmlFor="net-active">Active</label></div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setNetModal(null)}>Cancel</button>
                <button className="btn btn-primary" onClick={saveNetwork}>Save</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Product type modal */}
      {ptModal && (
        <div
          className="modal d-block"
          style={{ background: "rgba(0,0,0,0.5)" }}
          onMouseDown={(e) => { ptModalBackdropMouseDownOnSelf.current = e.target === e.currentTarget; }}
          onClick={(e) => { if (e.target === e.currentTarget && ptModalBackdropMouseDownOnSelf.current) setPtModal(null); }}
        >
          <div className="modal-dialog modal-dialog-centered" onClick={(e) => e.stopPropagation()}>
            <div className="modal-content">
              <div className="modal-header"><h5 className="modal-title">{ptModal.id ? "Edit" : "Add"} Product Type</h5>
                <button className="btn-close" onClick={() => setPtModal(null)} /></div>
              <div className="modal-body d-flex flex-column gap-3">
                <div><label className="form-label">Name</label>
                  <input className="form-control" value={ptModal.name || ""} onChange={(e) => setPtModal({ ...ptModal, name: e.target.value })} placeholder="e.g. Fibre" /></div>
                <div><label className="form-label">Service Category <span className="text-muted">(optional — groups this product type under a top-level tab, e.g. &quot;AirFibre&quot; under &quot;Wireless&quot;)</span></label>
                  <select className="form-select" value={ptModal.serviceCategoryId || ""} onChange={(e) => setPtModal({ ...ptModal, serviceCategoryId: e.target.value || null })}>
                    <option value="">— Unassigned (its own top-level tab) —</option>
                    {categories.filter((c) => c.isActive).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select></div>
                <div className="row">
                  <div className="col"><label className="form-label">Icon <span className="text-muted">(optional Bootstrap Icons class)</span></label>
                    <input className="form-control" value={ptModal.icon || ""} onChange={(e) => setPtModal({ ...ptModal, icon: e.target.value })} placeholder="bi bi-wifi" /></div>
                  <div className="col-auto"><label className="form-label">Colour</label>
                    <input type="color" className="form-control form-control-color" value={ptModal.color || "#22c55e"} onChange={(e) => setPtModal({ ...ptModal, color: e.target.value })} /></div>
                  <div className="col-auto" style={{ width: 90 }}><label className="form-label">Order</label>
                    <input className="form-control" type="number" value={ptModal.order ?? 0} onChange={(e) => setPtModal({ ...ptModal, order: parseInt(e.target.value, 10) || 0 })} /></div>
                </div>
                <ImageFieldWithUpload
                  label="Background Image (optional)"
                  value={ptModal.backgroundImageUrl || ""}
                  onChange={(url) => setPtModal({ ...ptModal, backgroundImageUrl: url })}
                  helpText="Browse the Media Library or upload — when set, the pricing section's background swaps to this image while this product type's tab is selected."
                  previewMaxHeight="60px"
                />
                <div className="form-check form-switch"><input className="form-check-input" type="checkbox" id="pt-active" checked={ptModal.isActive ?? true} onChange={(e) => setPtModal({ ...ptModal, isActive: e.target.checked })} />
                  <label className="form-check-label" htmlFor="pt-active">Active</label></div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setPtModal(null)}>Cancel</button>
                <button className="btn btn-primary" onClick={saveProductType}>Save</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Package Term modal */}
      {termModal && (
        <div
          className="modal d-block"
          style={{ background: "rgba(0,0,0,0.5)" }}
          onMouseDown={(e) => { termModalBackdropMouseDownOnSelf.current = e.target === e.currentTarget; }}
          onClick={(e) => { if (e.target === e.currentTarget && termModalBackdropMouseDownOnSelf.current) setTermModal(null); }}
        >
          <div className="modal-dialog modal-dialog-centered" onClick={(e) => e.stopPropagation()}>
            <div className="modal-content">
              <div className="modal-header"><h5 className="modal-title">{termModal.id ? "Edit" : "Add"} Term</h5>
                <button className="btn-close" onClick={() => setTermModal(null)} /></div>
              <div className="modal-body d-flex flex-column gap-3">
                <div><label className="form-label">Name</label>
                  <input className="form-control" value={termModal.name || ""} onChange={(e) => setTermModal({ ...termModal, name: e.target.value })} placeholder="e.g. 24-Month" /></div>
                <div className="row">
                  <div className="col"><label className="form-label">Kind <span className="text-muted">(which package Kind this term applies to)</span></label>
                    <select className="form-select" value={termModal.kind ?? "DATA"} onChange={(e) => setTermModal({ ...termModal, kind: e.target.value as "DATA" | "VAS" })}>
                      <option value="DATA">Data package (primary)</option>
                      <option value="VAS">Value-added service (add-on)</option>
                    </select></div>
                  <div className="col-auto" style={{ width: 90 }}><label className="form-label">Order</label>
                    <input className="form-control" type="number" value={termModal.order ?? 0} onChange={(e) => setTermModal({ ...termModal, order: parseInt(e.target.value, 10) || 0 })} /></div>
                </div>
                <div className="form-check form-switch"><input className="form-check-input" type="checkbox" id="term-bills-monthly" checked={termModal.billsMonthly ?? true} onChange={(e) => setTermModal({ ...termModal, billsMonthly: e.target.checked })} />
                  <label className="form-check-label" htmlFor="term-bills-monthly">Bills monthly <span className="text-muted">(off = once-off price, no &quot;/month&quot; suffix — e.g. Prepaid)</span></label></div>
                <div className="form-check form-switch"><input className="form-check-input" type="checkbox" id="term-active" checked={termModal.isActive ?? true} onChange={(e) => setTermModal({ ...termModal, isActive: e.target.checked })} />
                  <label className="form-check-label" htmlFor="term-active">Active</label></div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setTermModal(null)}>Cancel</button>
                <button className="btn btn-primary" onClick={saveTerm}>Save</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Feature Badge Type modal */}
      {fbtModal && (
        <div
          className="modal d-block"
          style={{ background: "rgba(0,0,0,0.5)" }}
          onMouseDown={(e) => { fbtModalBackdropMouseDownOnSelf.current = e.target === e.currentTarget; }}
          onClick={(e) => { if (e.target === e.currentTarget && fbtModalBackdropMouseDownOnSelf.current) setFbtModal(null); }}
        >
          <div className="modal-dialog modal-dialog-centered" onClick={(e) => e.stopPropagation()}>
            <div className="modal-content">
              <div className="modal-header"><h5 className="modal-title">{fbtModal.id ? "Edit" : "Add"} Feature Badge Type</h5>
                <button className="btn-close" onClick={() => setFbtModal(null)} /></div>
              <div className="modal-body d-flex flex-column gap-3">
                <div><label className="form-label">Name</label>
                  <input className="form-control" value={fbtModal.name || ""} onChange={(e) => setFbtModal({ ...fbtModal, name: e.target.value })} placeholder="e.g. Device" /></div>
                <div><label className="form-label">Category <span className="text-muted">(which package type this badge applies to)</span></label>
                  <select className="form-select" value={fbtModal.category ?? ""} onChange={(e) => setFbtModal({ ...fbtModal, category: (e.target.value || null) as Category | null })}>
                    <option value="">General — offered for every category</option>
                    {CATEGORY_ORDER.map((c) => <option key={c} value={c}>{CATEGORY_TAB_LABEL[c]}</option>)}
                  </select></div>
                <div><label className="form-label">Help text <span className="text-muted">(optional — shown as a tooltip on the badge, publicly visible)</span></label>
                  <textarea className="form-control" rows={2} value={fbtModal.helpText || ""} onChange={(e) => setFbtModal({ ...fbtModal, helpText: e.target.value })} placeholder="Explain what this badge means" /></div>
                <div className="row">
                  <div className="col-auto" style={{ width: 90 }}><label className="form-label">Order</label>
                    <input className="form-control" type="number" value={fbtModal.order ?? 0} onChange={(e) => setFbtModal({ ...fbtModal, order: parseInt(e.target.value, 10) || 0 })} /></div>
                </div>
                <div className="form-check form-switch"><input className="form-check-input" type="checkbox" id="fbt-active" checked={fbtModal.isActive ?? true} onChange={(e) => setFbtModal({ ...fbtModal, isActive: e.target.checked })} />
                  <label className="form-check-label" htmlFor="fbt-active">Active</label></div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setFbtModal(null)}>Cancel</button>
                <button className="btn btn-primary" onClick={saveFeatureBadgeType}>Save</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Package modal */}
      {pkgModal && (
        <div
          className="modal d-block"
          style={{ background: "rgba(0,0,0,0.5)" }}
          onMouseDown={(e) => { pkgModalBackdropMouseDownOnSelf.current = e.target === e.currentTarget; }}
          onClick={(e) => { if (e.target === e.currentTarget && pkgModalBackdropMouseDownOnSelf.current) setPkgModal(null); }}
        >
          <div className="modal-dialog modal-dialog-centered modal-lg" onClick={(e) => e.stopPropagation()}>
            <div className="modal-content">
              <div className="modal-header"><h5 className="modal-title">{pkgModal.pkg.id ? "Edit" : "Add"} Package</h5>
                <button className="btn-close" onClick={() => setPkgModal(null)} /></div>
              <div className="modal-body d-flex flex-column gap-3">

                {/* ── Identity ─────────────────────────────────────────────── */}
                <div className="card">
                  <div className="card-header bg-light d-flex align-items-center gap-2 py-2">
                    <i className="bi bi-tag text-danger" />
                    <span className="fw-semibold small">Identity</span>
                  </div>
                  <div className="card-body">
                    <div className="row">
                      <div className="col-8"><label className="form-label">Name</label>
                        <input className="form-control" value={pkgModal.pkg.name || ""} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, name: e.target.value } })} placeholder="e.g. Home 50/50" /></div>
                      <div className="col-4"><label className="form-label">Network</label>
                        <select className="form-select" value={pkgModal.networkId} onChange={(e) => setPkgModal({ ...pkgModal, networkId: e.target.value })}>
                          {networks.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                        </select>
                        {pkgModal.pkg.id && <div className="form-text">Changing this moves the package to the selected network.</div>}</div>
                    </div>
                    <div className="row">
                      <div className="col-3"><label className="form-label">Kind</label>
                        <select className="form-select" value={pkgModal.pkg.kind ?? "DATA"} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, kind: e.target.value as "DATA" | "VAS", term: null, period: termToPeriod(null, packageTerms) }, termVariants: [] })}>
                          <option value="DATA">Data package (primary)</option>
                          <option value="VAS">Value-added service (add-on)</option>
                        </select></div>
                      <div className="col-3"><label className="form-label">Category</label>
                        <select className="form-select" value={pkgModal.pkg.categoryId ?? ""} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, categoryId: e.target.value || null } })}>
                          <option value="">— None —</option>
                          {categories.filter((c) => c.isActive).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select></div>
                      <div className="col-6"><label className="form-label">Term <span className="text-muted" style={{ fontSize: 11 }}>(also sets the billing period shown next to price)</span></label>
                        <select className="form-select" value={pkgModal.pkg.term ?? ""} onChange={(e) => { const term = e.target.value || null; setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, term, period: termToPeriod(term, packageTerms) } }); }}>
                          <option value="">— None —</option>
                          {packageTerms.filter((t) => t.isActive && t.kind === (pkgModal.pkg.kind ?? "DATA")).map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
                        </select></div>
                    </div>
                    <div className="row mb-0">
                      <div className="col"><label className="form-label">Product Type <span className="text-muted">(optional — for the Product Card Grid block)</span></label>
                        <select className="form-select" value={pkgModal.pkg.productTypeId ?? ""} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, productTypeId: e.target.value || null } })}>
                          <option value="">— None —</option>
                          {productTypes.filter((pt) => pt.isActive).map((pt) => <option key={pt.id} value={pt.id}>{pt.name}</option>)}
                        </select>
                        <div className="form-text">If set AND at least one of this network&apos;s towers has been tagged with a Product Type (Coverage Maps → Towers tab), this package only shows where a tower carrying <em>this</em> type exists — automatically, with or without a distance limit below.</div></div>
                    </div>
                  </div>
                </div>

                {/* ── Speed & Pricing ──────────────────────────────────────── */}
                <div className="card">
                  <div className="card-header bg-light d-flex align-items-center gap-2 py-2">
                    <i className="bi bi-lightning-charge text-danger" />
                    <span className="fw-semibold small">Speed &amp; Pricing</span>
                  </div>
                  <div className="card-body">
                    {categories.find((c) => c.id === pkgModal.pkg.categoryId)?.name?.trim().toLowerCase() === "voice" ? (
                      <div className="row">
                        <div className="col"><label className="form-label">Minutes Bundle</label>
                          {/* Number only — "Minutes" is a fixed label baked into the card
                              design, not part of this value (see Down/Up below). "Unlimited"
                              is still accepted as a non-numeric override. */}
                          <input className="form-control" value={pkgModal.pkg.speedDown || ""} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, speedDown: e.target.value, speedUp: "" } })} placeholder="e.g. 100, or Unlimited" /></div>
                      </div>
                    ) : (
                      <div className="row">
                        <div className="col"><label className="form-label">Down (Mbps)</label>
                          {/* Number only — "Mbps" is a fixed label baked into the card design,
                              not part of this value. Typing the unit here reintroduces the
                              card-layout bug it used to cause (see VoltSlotRenderer.tsx). */}
                          <input className="form-control" value={pkgModal.pkg.speedDown || ""} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, speedDown: e.target.value } })} placeholder="50" /></div>
                        <div className="col"><label className="form-label">Up (Mbps)</label>
                          <input className="form-control" value={pkgModal.pkg.speedUp || ""} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, speedUp: e.target.value } })} placeholder="50" /></div>
                      </div>
                    )}
                    <div className="row mb-0">
                      <div className="col"><label className="form-label">Price</label>
                        <input className="form-control" value={pkgModal.pkg.price || ""} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, price: e.target.value } })} placeholder="R599" />
                        <div className="form-text">Billing period shown next to price: <strong>{termToPeriod(pkgModal.pkg.term, packageTerms) || "none (once-off)"}</strong> — set by Term above.</div></div>
                    </div>
                  </div>
                </div>

                {/* ── Term Variants (collapsible — see pkgCollapsed) ──────────
                    Quick-add, available in both Add and Edit. Lets the admin fill in every
                    shared field once (name, speed, network, product type, category, and
                    the Features list below unless overridden per-row) and add multiple
                    (term, price) pairs; each is saved as its own separate *sibling*
                    Package row on submit (same total rows as doing it manually N times).
                    This never rewrites the package being edited itself — that one keeps
                    its own single Term/Price/Features, edited normally in the section
                    above — it only adds more term coverage for the same product. */}
                <div className="card">
                  <div className="card-header bg-light d-flex align-items-center gap-2 py-2" style={{ cursor: "pointer" }} onClick={() => togglePkgSection("variants")}>
                    <i className="bi bi-list-ol text-danger" />
                    <span className="fw-semibold small">Term Variants</span>
                    {(pkgModal.termVariants?.length ?? 0) > 0 && <span className="badge bg-secondary-subtle text-secondary-emphasis rounded-pill">{pkgModal.termVariants!.length}</span>}
                    <i className={`bi bi-chevron-${pkgCollapsed.has("variants") ? "down" : "up"} ms-auto text-muted small`} />
                  </div>
                  {!pkgCollapsed.has("variants") && (
                  <div className="card-body">
                  <div className="text-muted small mb-2">Optional: add more (term, price) pairs for this same product; each is saved as its own package.</div>
                  {(pkgModal.termVariants || []).map((v, i) => {
                    const customized = v.features !== undefined;
                    const variantFeatures = toEditableFeatureRows(v.features ?? pkgModal.pkg.features ?? []);
                    const variantLimit = featureLimitState(sanitizeFeatureRowsForSave(variantFeatures));
                    const variantCanAdd = featureLimitState(variantFeatures).canAdd;
                    const updateVariant = (patch: Partial<{ term: string; price: string; features?: FeatureRow[] }>) => {
                      const next = [...(pkgModal.termVariants || [])];
                      next[i] = { ...next[i], ...patch };
                      setPkgModal({ ...pkgModal, termVariants: next });
                    };
                    return (
                      <div key={i} className="mb-2">
                        <div className="row g-2 align-items-center">
                          <div className="col-5">
                            <select className="form-select form-select-sm" value={v.term}
                              onChange={(e) => updateVariant({ term: e.target.value })}>
                              <option value="">— Term —</option>
                              {packageTerms.filter((t) => t.isActive && t.kind === (pkgModal.pkg.kind ?? "DATA")).map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
                            </select>
                          </div>
                          <div className="col-5">
                            <input className="form-control form-control-sm" placeholder="Price, e.g. R699" value={v.price}
                              onChange={(e) => updateVariant({ price: e.target.value })} />
                          </div>
                          <div className="col-2 text-end">
                            <button type="button" className="btn btn-sm btn-outline-danger" title="Remove"
                              onClick={() => setPkgModal({ ...pkgModal, termVariants: (pkgModal.termVariants || []).filter((_, j) => j !== i) })}>
                              <i className="bi bi-x-lg" />
                            </button>
                          </div>
                        </div>
                        {!customized ? (
                          <button type="button" className="btn btn-sm btn-link p-0 mt-1"
                            onClick={() => updateVariant({ features: toEditableFeatureRows(pkgModal.pkg.features) })}>
                            Customize features for this term <span className="text-muted">(currently using the shared list above)</span>
                          </button>
                        ) : (
                          <div className="ps-2 border-start mt-2">
                            <div className="d-flex justify-content-between align-items-center mb-1">
                              <span className="small text-muted">Features for this term</span>
                              <button type="button" className="btn btn-sm btn-link p-0" onClick={() => updateVariant({ features: undefined })}>
                                Use shared features instead
                              </button>
                            </div>
                            {variantFeatures.map((f, fi) => (
                              <div key={fi} className="d-flex gap-2 mb-2 align-items-center">
                                <select className="form-select form-select-sm" style={{ maxWidth: 200 }} value={f.badge ?? ""}
                                  onChange={(e) => { const next = [...variantFeatures]; next[fi] = { ...next[fi], badge: e.target.value || null }; updateVariant({ features: next }); }}>
                                  <option value="">— Free text (no badge) —</option>
                                  {badgeTypesForCurrentPkg.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
                                </select>
                                <input className="form-control form-control-sm" value={f.value} placeholder="e.g. Uncapped"
                                  onChange={(e) => { const next = [...variantFeatures]; next[fi] = { ...next[fi], value: e.target.value }; updateVariant({ features: next }); }} />
                                <div className="form-check form-switch text-nowrap flex-shrink-0" title="Render as a full-width callout banner (like &quot;Free Installation&quot;) instead of a normal feature row">
                                  <input className="form-check-input" type="checkbox" id={`vfeat-special-${fi}`} checked={f.special === true}
                                    aria-describedby={`vfeat-limit-help-${i}`}
                                    onChange={(e) => { const next = [...variantFeatures]; next[fi] = { ...next[fi], special: e.target.checked }; updateVariant({ features: next }); }} />
                                  <label className="form-check-label small text-muted" htmlFor={`vfeat-special-${fi}`}>Special</label>
                                </div>
                                <button type="button" className="btn btn-sm btn-outline-danger" title="Remove"
                                  onClick={() => updateVariant({ features: variantFeatures.filter((_, j) => j !== fi) })}>
                                  <i className="bi bi-x-lg" />
                                </button>
                              </div>
                            ))}
                            <button type="button" className="btn btn-sm btn-outline-secondary"
                              disabled={!variantCanAdd} aria-describedby={`vfeat-limit-help-${i}`}
                              onClick={() => updateVariant({ features: [...variantFeatures, { badge: null, value: "" }] })}>
                              <i className="bi bi-plus-lg me-1" />Add feature
                            </button>
                            <div id={`vfeat-limit-help-${i}`} className="form-text">
                              {FEATURE_LIMIT_HELP} {variantLimit.cardFeatureCount} of {MAX_CARD_FEATURES} features used.
                              {variantLimit.specialFlagCount > 1 && <> {FEATURE_MULTI_SPECIAL_NOTE}</>}
                              {!variantCanAdd && <> Remove a row to add another.</>}
                            </div>
                            <div className="small text-danger mt-1" aria-live="polite">
                              {variantLimit.overLimitMessage && (
                                <><i className="bi bi-exclamation-triangle-fill me-1" aria-hidden="true" />Warning: {variantLimit.overLimitMessage}</>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <button type="button" className="btn btn-sm btn-outline-secondary"
                    onClick={() => setPkgModal({ ...pkgModal, termVariants: [...(pkgModal.termVariants || []), { term: "", price: "" }] })}>
                    <i className="bi bi-plus-lg me-1" />Add another term
                  </button>
                  </div>
                  )}
                </div>

                {/* ── Features ─────────────────────────────────────────────── */}
                <div className="card">
                  <div className="card-header bg-light d-flex align-items-center gap-2 py-2">
                    <i className="bi bi-check-circle text-danger" />
                    <span className="fw-semibold small">Features</span>
                  </div>
                  <div className="card-body">
                {(() => {
                  // Legacy plain-string rows show with badge "— Free text (no badge) —"
                  // and the string as the value — editable/re-savable exactly as before,
                  // now also assignable to a real badge type. See lib/packages/features.ts.
                  const rows = toEditableFeatureRows(pkgModal.pkg.features);
                  const setRows = (next: FeatureRow[]) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, features: next } });
                  const limit = featureLimitState(sanitizeFeatureRowsForSave(rows));
                  const canAdd = featureLimitState(rows).canAdd;
                  return (
                    <div>
                      {rows.map((f, i) => (
                        <div key={i} className="d-flex gap-2 mb-2 align-items-center">
                          <select className="form-select" style={{ maxWidth: 220 }} value={f.badge ?? ""}
                            onChange={(e) => { const next = [...rows]; next[i] = { ...next[i], badge: e.target.value || null }; setRows(next); }}>
                            <option value="">— Free text (no badge) —</option>
                            {badgeTypesForCurrentPkg.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
                          </select>
                          <input className="form-control" value={f.value} placeholder="e.g. Uncapped"
                            onChange={(e) => { const next = [...rows]; next[i] = { ...next[i], value: e.target.value }; setRows(next); }} />
                          <div className="form-check form-switch text-nowrap flex-shrink-0" title="Render as a full-width callout banner (like &quot;Free Installation&quot;) instead of a normal feature row">
                            <input className="form-check-input" type="checkbox" id={`feat-special-${i}`} checked={f.special === true}
                              aria-describedby="feat-limit-help"
                              onChange={(e) => { const next = [...rows]; next[i] = { ...next[i], special: e.target.checked }; setRows(next); }} />
                            <label className="form-check-label small text-muted" htmlFor={`feat-special-${i}`}>Special</label>
                          </div>
                          <button type="button" className="btn btn-outline-danger" title="Remove"
                            onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                            <i className="bi bi-x-lg" />
                          </button>
                        </div>
                      ))}
                      <button type="button" className="btn btn-sm btn-outline-secondary"
                        disabled={!canAdd} aria-describedby="feat-limit-help"
                        onClick={() => setRows([...rows, { badge: null, value: "" }])}>
                        <i className="bi bi-plus-lg me-1" />Add feature
                      </button>
                      <div id="feat-limit-help" className="form-text">
                        {FEATURE_LIMIT_HELP} {limit.cardFeatureCount} of {MAX_CARD_FEATURES} features used.
                        {limit.specialFlagCount > 1 && <> {FEATURE_MULTI_SPECIAL_NOTE}</>}
                        {!canAdd && <> Remove a row to add another.</>}
                      </div>
                      <div className="small text-danger mt-1" aria-live="polite">
                        {limit.overLimitMessage && (
                          <><i className="bi bi-exclamation-triangle-fill me-1" aria-hidden="true" />Warning: {limit.overLimitMessage}</>
                        )}
                      </div></div>
                  );
                })()}
                  </div>
                </div>

                {/* ── Rules & Visibility (collapsible — see pkgCollapsed) ─────
                    Max distance from tower (only for tower-based delivery categories),
                    Popular, Active. */}
                <div className="card">
                  <div className="card-header bg-light d-flex align-items-center gap-2 py-2" style={{ cursor: "pointer" }} onClick={() => togglePkgSection("rules")}>
                    <i className="bi bi-shield-check text-danger" />
                    <span className="fw-semibold small">Rules &amp; Visibility</span>
                    <span className="text-muted small">Distance limit, Regions, Popular, Active</span>
                    <i className={`bi bi-chevron-${pkgCollapsed.has("rules") ? "down" : "up"} ms-auto text-muted small`} />
                  </div>
                  {!pkgCollapsed.has("rules") && (
                  <div className="card-body">
                {(() => {
                  const netCat = networks.find((n) => n.id === pkgModal.networkId)?.category;
                  // Tower-distance gating only makes sense for the tower-based delivery
                  // categories (WISP/WIRELESS). FNO (fibre) and VOICE aren't tower-proximity
                  // services, so neither should show this field — previously this was
                  // `!== "FNO"`, which (before VOICE existed) happened to be equivalent to
                  // "WISP or WIRELESS", but adding VOICE as a third non-tower category broke
                  // that shortcut.
                  return netCat === "WISP" || netCat === "WIRELESS";
                })() && (
                  <div className="mb-3"><label className="form-label">Max distance from tower <span className="text-muted">(metres — leave blank for no limit)</span></label>
                    <input className="form-control" type="number" min={0} value={pkgModal.pkg.maxDistanceM ?? ""} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, maxDistanceM: e.target.value === "" ? null : parseInt(e.target.value, 10) } })} placeholder="e.g. 100 — only offered within 100m of a tower" style={{ maxWidth: 260 }} />
                    <div className="form-text">Only show this package when the address is within this distance of one of the network&apos;s (qualifying) towers. Draws a ring around each tower on the map. Leave blank if you only need the Product Type tower-tagging above — that works without a distance limit too.</div></div>
                )}
                {(() => {
                  const net = networks.find((n) => n.id === pkgModal.networkId);
                  const regions = net?.regions || [];
                  if (regions.length === 0) return null;
                  const selectedIds = new Set((pkgModal.pkg.restrictedRegions || []).map((r) => r.id));
                  const toggleRegion = (id: string) => {
                    const next = new Set(selectedIds);
                    if (next.has(id)) next.delete(id); else next.add(id);
                    setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, restrictedRegions: [...next].map((rid) => ({ id: rid })) } });
                  };
                  return (
                    <div className="mb-3">
                      <label className="form-label">Restrict to regions <span className="text-muted">(leave all unchecked for no restriction)</span></label>
                      <div className="d-flex flex-wrap gap-2">
                        {regions.map((r) => (
                          <div key={r.id} className="form-check">
                            <input className="form-check-input" type="checkbox" id={`pkg-region-${r.id}`} checked={selectedIds.has(r.id)} onChange={() => toggleRegion(r.id)} />
                            <label className="form-check-label small" htmlFor={`pkg-region-${r.id}`}>{r.name}</label>
                          </div>
                        ))}
                      </div>
                      <div className="form-text">By default this package is offered anywhere in the network&apos;s coverage area. Check one or more regions to limit it to just those (e.g. a promo only available in a few suburbs).</div>
                    </div>
                  );
                })()}
                <div className="mb-3">
                  <label className="form-label">Card Color Override</label>
                  <div className="d-flex align-items-center gap-2">
                    <input type="color" className="form-control form-control-color" value={pkgModal.pkg.color || "#22c55e"} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, color: e.target.value } })} />
                    {pkgModal.pkg.color && (
                      <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, color: null } })}>Clear</button>
                    )}
                  </div>
                  <div className="form-text">Overrides this package&apos;s network color for its pricing card. Leave blank to use the network&apos;s color.</div>
                </div>
                <div className="d-flex gap-4">
                  <div className="form-check form-switch"><input className="form-check-input" type="checkbox" id="pkg-popular" checked={pkgModal.pkg.popular ?? false} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, popular: e.target.checked } })} /><label className="form-check-label" htmlFor="pkg-popular">Popular</label></div>
                  <div className="form-check form-switch"><input className="form-check-input" type="checkbox" id="pkg-active" checked={pkgModal.pkg.isActive ?? true} onChange={(e) => setPkgModal({ ...pkgModal, pkg: { ...pkgModal.pkg, isActive: e.target.checked } })} /><label className="form-check-label" htmlFor="pkg-active">Active</label></div>
                </div>
                  </div>
                  )}
                </div>

              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setPkgModal(null)}>Cancel</button>
                <button className="btn btn-primary" onClick={savePackage}>Save</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {confirm && (
        <ConfirmDialog isOpen title={confirm.title} message={confirm.message} variant="danger" confirmText="Delete"
          onConfirm={confirm.onConfirm} onCancel={() => setConfirm(null)} />
      )}
    </>
  );
}
