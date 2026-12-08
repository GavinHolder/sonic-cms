/**
 * Sitemap — the built-in public routes (pages that exist as code, not as Page rows).
 *
 * Pure: the caller (app/sitemap.ts) resolves each switch with the same check the
 * route itself uses, so a route that would answer 404 is never listed.
 */

/** Whether each switchable built-in route currently exists for visitors. */
export interface BuiltInRouteGates {
  /** /coverage — the coverage map feature is switched on. */
  coverage: boolean;
  /** /network-status — the network status button is switched on. */
  networkStatus: boolean;
  /** /policies — the policies plugin is enabled. */
  policies: boolean;
}

/** Built-in routes that always exist and are indexable. */
const ALWAYS_ON_PATHS = ["services", "support", "equipment"] as const;

/** Paths (no leading slash) of the built-in public routes to list in the sitemap. */
export function builtInSitemapPaths(gates: BuiltInRouteGates): string[] {
  return [
    ...(gates.coverage ? ["coverage"] : []),
    ...ALWAYS_ON_PATHS,
    ...(gates.networkStatus ? ["network-status"] : []),
    ...(gates.policies ? ["policies"] : []),
  ];
}
