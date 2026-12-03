/**
 * Coverage areas — the fibre areas and towers on the coverage map, as a plain
 * list other features can offer for picking (first user: network status notices).
 *
 * SERVER ONLY (uses the database). The one place that decides which coverage map
 * entries count as "a fibre area" or "a tower" and how they are grouped and ordered.
 *
 * INVARIANTS:
 * 1. Only active entries on an active map are listed.
 * 2. A fibre area is a region of type FIBRE; GENERAL and WIRELESS regions never are.
 * 3. Names are single-line, control-character free and at most MAX_NOTICE_AREA long.
 * 4. Within one group no name appears twice (the first one is kept).
 */

import { prisma } from "@/lib/prisma";
import { MAX_NOTICE_AREA, cleanLine } from "@/lib/status-notices";

/** Feature slug of the public coverage map page (same slug the page and the admin sidebar use). */
export const COVERAGE_FEATURE_SLUG = "coverage-maps";
export const COVERAGE_PAGE_PATH = "/coverage";
export const COVERAGE_AREAS_CACHE_MS = 30_000;

export interface CoverageFibreArea { id: string; name: string; /** Provider name, or "" when none is set. */ group: string }
export interface CoverageTowerOption { id: string; name: string }

export interface CoverageAreaOptions {
  fibre: CoverageFibreArea[];
  towers: CoverageTowerOption[];
  /** True when the public coverage map page is switched on. */
  coverageEnabled: boolean;
}

export interface FibreRegionRow {
  id: string;
  name: string;
  order: number;
  fnoProvider: string | null;
  network: { name: string } | null;
}

export interface TowerRow { id: string; name: string }

const sameText = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });
const nameKey = (name: string) => name.toLowerCase();

/**
 * Shape database rows into the pick lists (pure).
 *
 * ASSUMPTIONS:
 * 1. The rows are already filtered to active entries on active maps.
 * 2. Names are staff-written free text and may contain anything.
 *
 * FAILURE MODES:
 * - A name that is empty after cleaning → that entry is left out.
 * - The same name twice in one group (or twice among towers) → the first is kept.
 * - No provider and no linked network → group "" (the caller shows a general heading).
 */
export function buildCoverageAreaLists(regions: readonly FibreRegionRow[], towerRows: readonly TowerRow[]): Pick<CoverageAreaOptions, "fibre" | "towers"> {
  const areas = regions
    .map((region) => ({
      id: region.id,
      name: cleanLine(region.name).slice(0, MAX_NOTICE_AREA),
      group: cleanLine(region.fnoProvider ?? "") || cleanLine(region.network?.name ?? ""),
      order: region.order,
    }))
    .filter((area) => area.name !== "")
    .sort((a, b) => sameText(a.group, b.group) || a.order - b.order || sameText(a.name, b.name));

  const seenAreas = new Set<string>();
  const fibre: CoverageFibreArea[] = [];
  for (const area of areas) {
    const key = `${nameKey(area.group)}\n${nameKey(area.name)}`;
    if (seenAreas.has(key)) continue;
    seenAreas.add(key);
    fibre.push({ id: area.id, name: area.name, group: area.group });
  }

  const seenTowers = new Set<string>();
  const towers: CoverageTowerOption[] = [];
  for (const tower of [...towerRows]
    .map((row) => ({ id: row.id, name: cleanLine(row.name).slice(0, MAX_NOTICE_AREA) }))
    .filter((row) => row.name !== "")
    .sort((a, b) => sameText(a.name, b.name))) {
    if (seenTowers.has(nameKey(tower.name))) continue;
    seenTowers.add(nameKey(tower.name));
    towers.push(tower);
  }
  return { fibre, towers };
}

let cache: { at: number; options: CoverageAreaOptions } | null = null;
let lastFailedAt: number | null = null;
const ENABLED_CHECK_TIMEOUT_MS = 2000;

/** For tests: forget the cached list and the last failure. */
export function resetCoverageAreaCache(): void {
  cache = null;
  lastFailedAt = null;
}

/**
 * The fibre areas and towers staff can pick, plus whether the public coverage
 * map is switched on.
 *
 * ASSUMPTIONS:
 * 1. The coverage map tables are small (hundreds of rows), so one unpaged read is fine.
 * 2. A list up to 30 seconds old is acceptable: a place added on the coverage map
 *    shows up here within that time.
 *
 * FAILURE MODES:
 * - Database unreachable → throws (nothing is cached); the caller decides what
 *   to show. Callers that must not fail use `.catch()`.
 * - Empty tables or the feature switched off → the lists are still returned
 *   (possibly empty); `coverageEnabled` says whether the public page exists.
 */
export async function listCoverageAreaOptions(): Promise<CoverageAreaOptions> {
  if (cache && Date.now() - cache.at < COVERAGE_AREAS_CACHE_MS) return cache.options;

  const [regions, towerRows, feature] = await Promise.all([
    prisma.coverageRegion.findMany({
      where: { isActive: true, regionType: "FIBRE", map: { isActive: true } },
      select: { id: true, name: true, order: true, fnoProvider: true, network: { select: { name: true } } },
    }),
    prisma.coverageTower.findMany({
      where: { isActive: true, map: { isActive: true } },
      select: { id: true, name: true },
    }),
    prisma.clientFeature.findUnique({ where: { slug: COVERAGE_FEATURE_SLUG }, select: { enabled: true } }),
  ]);

  const options: CoverageAreaOptions = { ...buildCoverageAreaLists(regions, towerRows), coverageEnabled: feature?.enabled === true };
  cache = { at: Date.now(), options };
  return options;
}

/**
 * Whether the public coverage map page is switched on. Used by the public status
 * page, so it never throws and never waits long: a failure or a slow database
 * reads as "off" and is remembered for 30 seconds, so a database problem cannot
 * slow the status page down on every request.
 */
export async function isCoverageMapEnabled(): Promise<boolean> {
  if (lastFailedAt !== null && Date.now() - lastFailedAt < COVERAGE_AREAS_CACHE_MS) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const slow = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Coverage map check timed out")), ENABLED_CHECK_TIMEOUT_MS);
    });
    const pending = listCoverageAreaOptions();
    // If the timeout wins, the read may still fail later: that must not be an unhandled rejection.
    pending.catch(() => undefined);
    return (await Promise.race([pending, slow])).coverageEnabled;
  } catch {
    lastFailedAt = Date.now();
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
