/**
 * Navbar Configuration
 *
 * Types and server-side utilities for persisting navbar settings.
 * Config is stored in /data/navbar-config.json on the server filesystem.
 *
 * The admin editor at /admin/content/navbar reads/writes via GET|PATCH /api/navbar.
 * The Navbar component can also fetch from /api/navbar to apply live config.
 *
 * ASSUMPTIONS:
 * 1. /data directory is writable by the Next.js server process
 * 2. JSON file is valid UTF-8 (written by this module only)
 * 3. Config fields are optional — defaults fill in missing values
 *
 * FAILURE MODES:
 * - File read fails → return defaultNavbarConfig (graceful degradation)
 * - File write fails → throw so API route returns 500
 * - Corrupt JSON → return defaultNavbarConfig, log error
 */

import type { BlipMinutes } from "@/lib/status-history";

export interface NavbarCtaButton {
  /** Whether the CTA button is shown */
  show: boolean;
  /** Button label text */
  text: string;
  /** Visual style variant */
  style: "solid" | "outlined" | "ghost";
  /**
   * Link target. One of:
   *  - External URL: any URL or path (e.g. "/client-login", "https://...")
   *  - Section anchor: "#<sectionId>"
   *  - Dynamic page slug: "/<slug>"
   */
  href: string;
  /**
   * Explicit link mode for admin editor.
   * Stored so the editor always renders the correct tab on reload.
   */
  linkMode: "external" | "anchor" | "page";
}

export interface NavbarScrolledBackground {
  /** Hex or rgb color for the scrolled navbar background */
  color: string;
  /** Opacity 0–100 */
  opacity: number;
}

export interface NavbarConfig {
  /** Logo image URL (relative or absolute) */
  logoSrc: string;
  /** Logo alt text for accessibility */
  logoAlt: string;
  /** Logo display height in pixels */
  logoHeight: number;
  /** Logo display width in pixels (0 = auto) */
  logoWidth: number;
  /** CTA button configuration */
  cta: NavbarCtaButton;
  /** Background style when user has scrolled */
  scrolledBackground: NavbarScrolledBackground;
  /**
   * Color-matched navbar (opt-in, default false).
   * When true AND the top-most section of the current page has a SOLID color
   * background (no image / gradient / animated bg), the navbar adopts that exact
   * color while it sits over that first section, with auto-contrasting text/icons.
   * When false, or when the top section is not a solid color, navbar behaviour is
   * unchanged (byte-for-byte identical to the pre-feature default).
   */
  colorMatchTopSection?: boolean;
  /**
   * Network status button (opt-in, default false). When false the navbar renders
   * no button and makes no status request. Rules live in lib/network-status.ts.
   */
  statusEnabled?: boolean;
  /** Look of the status button. */
  statusStyle?: "tag" | "pill" | "icon";
  /**
   * JSON feed the server reads the status from. Only a Super Admin can change it.
   * Never sent to visitors: GET /api/navbar omits it for anonymous requests.
   */
  statusFeedUrl?: string;
  /**
   * Services that are not in the monitoring feed (for example a voice service).
   * Shown in the public service filter and offered when staff post an update.
   * At most 8 names, 40 characters each (see normaliseExtraServices).
   */
  statusExtraServices?: string[];
  /**
   * How many days visitors see a resolved notice for on the public status page
   * (1 to 30, default 30; see publicHistoryDays in lib/status-notices.ts).
   * Only what visitors are sent: the admin Update history keeps everything.
   */
  statusPublicHistoryDays?: number;
  /**
   * Whether visitors see past (resolved, completed) incidents on the public
   * status page at all. Default false: the page shows only what is active, and
   * an incident is gone the moment it ends. True = they stay for
   * `statusPublicHistoryDays`. Read through publicHistoryWindow (lib/status-notices.ts).
   */
  statusPublicHistoryEnabled?: boolean;
  /**
   * Roll short automatic incidents into one row per service and day on the
   * public Resolved list (default false: every incident is its own row).
   * Staff updates are never rolled up. Rules in lib/status-history.ts.
   */
  statusBlipRollup?: boolean;
  /** An automatic incident shorter than this many minutes is a short interruption: 2, 5, 10 or 15 (default 5). */
  statusBlipMinutes?: BlipMinutes;
  /**
   * The site timezone (IANA name, default "UTC"): which calendar day a status
   * update is listed under, and what a month covers in Update history.
   * Read through historySettings, which gives UTC for a name that is not known.
   */
  statusTimezone?: string;
  /**
   * Website notices: a site-wide notice on public pages (rules in lib/site-notices.ts).
   * Each kind has its own switch, all off by default. Only ever shown while
   * statusEnabled is also true.
   */
  noticeShowOutages?: boolean;
  noticeShowMaintenanceInProgress?: boolean;
  noticeShowMaintenanceUpcoming?: boolean;
  /** "bar" = slim bar fixed to the top of the screen; "popup" = card in the bottom corner. */
  noticeStyle?: "bar" | "popup";
  /** ISO timestamp of last save */
  updatedAt: string;
}

export const defaultNavbarConfig: NavbarConfig = {
  logoSrc: "/images/logo-placeholder.svg",
  logoAlt: "Your Company",
  logoHeight: 44,
  logoWidth: 0,
  cta: {
    show: true,
    text: "Client Login",
    style: "solid",
    href: "/client-login",
    linkMode: "external",
  },
  scrolledBackground: {
    color: "#ffffff",
    opacity: 100,
  },
  colorMatchTopSection: false,
  statusEnabled: false,
  statusStyle: "tag",
  statusFeedUrl: "",
  statusExtraServices: [],
  statusPublicHistoryDays: 30,
  statusPublicHistoryEnabled: false,
  statusBlipRollup: false,
  statusBlipMinutes: 5,
  statusTimezone: "UTC",
  noticeShowOutages: false,
  noticeShowMaintenanceInProgress: false,
  noticeShowMaintenanceUpcoming: false,
  noticeStyle: "bar",
  updatedAt: new Date().toISOString(),
};
