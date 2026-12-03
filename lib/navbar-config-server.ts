/**
 * Navbar configuration — server-side file store.
 *
 * The one place that reads and writes /data/navbar-config.json. Used by
 * /api/navbar and by the network status feature (feed proxy + status page),
 * so they all see the same saved settings.
 *
 * Server only (uses fs). Types and defaults live in lib/navbar-config.ts,
 * which is safe to import from client components.
 */

import { readFile, writeFile, mkdir } from "fs/promises";
import { existsSync } from "fs";
import path from "path";
import { defaultNavbarConfig, type NavbarConfig } from "@/lib/navbar-config";

const DATA_DIR = path.join(process.cwd(), "data");
const CONFIG_FILE = path.join(DATA_DIR, "navbar-config.json");

export async function readNavbarConfig(): Promise<NavbarConfig> {
  try {
    if (!existsSync(CONFIG_FILE)) {
      return defaultNavbarConfig;
    }
    const raw = await readFile(CONFIG_FILE, "utf-8");
    const parsed = JSON.parse(raw);
    // Merge with defaults so new fields added later are always present
    return {
      ...defaultNavbarConfig,
      ...parsed,
      cta: { ...defaultNavbarConfig.cta, ...parsed.cta },
      scrolledBackground: {
        ...defaultNavbarConfig.scrolledBackground,
        ...parsed.scrolledBackground,
      },
    };
  } catch (error) {
    console.error("[navbar] Failed to read config, using defaults:", error);
    return defaultNavbarConfig;
  }
}

export async function writeNavbarConfig(config: NavbarConfig): Promise<void> {
  if (!existsSync(DATA_DIR)) {
    await mkdir(DATA_DIR, { recursive: true });
  }
  await writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
}
