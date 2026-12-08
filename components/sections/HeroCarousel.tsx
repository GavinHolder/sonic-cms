"use client";

import { useState, useEffect, useLayoutEffect, useMemo, useRef, Fragment } from "react";
import { motion, AnimatePresence, type Easing } from "motion/react";
import type { HeroSection, AnimationType, HeroEasing, HeadingRow, TextShadowConfig, FreeformPos, OverlayImage } from "@/types/section";
import { defaultFreeformPos, resolveFreeformPos, resolveFreeformSize, freeformStackOrders } from "@/types/section";
import { preconnect, preinit } from "react-dom";
import { HERO_FONT_ORIGINS, heroFontHref, heroFontStack } from "@/lib/hero/hero-fonts";
import { resolveFreeformFontSizeCss } from "@/lib/hero/hero-font-size";
import dynamic from "next/dynamic";
import { resolveSlideAnimBg } from "@/lib/hero/hero-anim-bg";
import {
  HERO_LIGHT_INK, HERO_TONE_ATTR, heroDotsVisible, heroTabsEnabled, resolveFactsColors, resolveHeroControlColors,
  resolveHeroTabsAccent, resolveHeroTabsPalette, resolveSlideFacts, resolveSlideTone, resolveTabLabel,
} from "@/lib/hero/hero-slide-extras";
import HeroSlideTabs, { HERO_TABS_HEIGHT, HERO_TABS_HEIGHT_NARROW } from "./hero/HeroSlideTabs";

// The shared Animated Background renderer (the same one sections mount). Client-only and
// lazy, so a hero whose slides carry no animated background never downloads it.
const AnimBgRenderer = dynamic(() => import("./AnimBgRenderer"), { ssr: false });

/**
 * SSR-safe layout effect: runs synchronously before paint on the client (so we
 * can correct the mobile flag before the first frame, avoiding a visible
 * desktop→mobile image swap), and falls back to useEffect on the server where
 * useLayoutEffect would emit a warning and cannot run anyway.
 */
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

// Warm the font hosts at hydration — BEFORE the client fetches the sections and the hero first renders. The hero's web font
// is a second origin (fonts.gstatic.com), so on a cold phone connection its DNS + TCP + TLS would otherwise start only when the
// hero's text first lays out, keeping the fallback font on screen for those round trips. Client-only, idempotent, a hint.
if (typeof window !== "undefined") {
  try {
    preconnect(HERO_FONT_ORIGINS.css);
    preconnect(HERO_FONT_ORIGINS.files, { crossOrigin: "anonymous" });
  } catch {
    /* a resource hint must never break the page */
  }
}

interface HeroCarouselProps {
  section: HeroSection;
  /** External autoplay override for the admin editor's scaled-down preview thumbnail only —
   * never set on the live page. Halts autoplay without touching the carousel's own internal
   * pause-button state. */
  forcePaused?: boolean;
  /** Admin editor's Live Preview thumbnail only — never set on the live page. Overrides the
   * normal window.innerWidth-based isMobile/isTablet detection so the preview can show the
   * mobile/tablet layout on demand (e.g. to match the freeform position editor's own
   * Desktop/Tablet/Mobile toggle) regardless of the admin's actual browser window size,
   * which is what the preview mirrors otherwise (see the isMobile/isTablet effect below). */
  forceViewport?: "desktop" | "tablet" | "mobile";
}

/** Current baked shadows — used as the back-compat fallback when textShadow is undefined. */
const BAKED_HEADING_SHADOW =
  "0 2px 4px rgba(0, 0, 0, 0.3), 0 4px 8px rgba(0, 0, 0, 0.2), 0 8px 16px rgba(0, 0, 0, 0.1), 2px 2px 0 rgba(0, 0, 0, 0.4)";
const BAKED_SUBHEADING_SHADOW =
  "0 1px 3px rgba(0, 0, 0, 0.3), 0 2px 6px rgba(0, 0, 0, 0.2), 0 4px 12px rgba(0, 0, 0, 0.1), 1px 1px 0 rgba(0, 0, 0, 0.4)";

/** Cubic-bezier control points shared between the Framer Motion and CSS resolvers
 *  below, so "smooth"/"snappy" render identically whether Framer or plain CSS ends
 *  up driving a given transition (the slide crossfade uses CSS; everything else
 *  uses Framer). Named eases (linear/ease*) already exist natively in both, so only
 *  the two custom curves need a shared source of truth. */
const HERO_EASING_BEZIER: Record<"smooth" | "snappy", [number, number, number, number]> = {
  smooth: [0.65, 0, 0.35, 1],
  snappy: [0.34, 1.56, 0.64, 1],
};

/** Resolve a HeroEasing value to what Framer Motion's `transition.ease` accepts.
 *  Undefined/unset returns undefined — Framer then falls back to its own implicit
 *  default, i.e. today's exact look, unchanged. This is deliberate (see HeroEasing's
 *  own doc comment): nothing here should look different until an admin opts in. */
function resolveFramerEasing(e?: HeroEasing): Easing | undefined {
  if (!e || e === "ease") return e === "ease" ? "easeInOut" : undefined;
  if (e === "smooth" || e === "snappy") return HERO_EASING_BEZIER[e];
  return e as Easing; // "linear" | "easeIn" | "easeOut" are valid Framer Motion easing names as-is
}

/** Same mapping as resolveFramerEasing, but as a CSS transition-timing-function
 *  string for the slide background crossfade (a plain CSS transition, not Framer).
 *  Undefined/unset returns "ease-in-out" — the crossfade's existing hardcoded
 *  value — so an unconfigured section renders byte-identical to before this existed. */
function resolveCssEasing(e?: HeroEasing): string {
  if (!e) return "ease-in-out";
  if (e === "ease") return "ease-in-out";
  if (e === "easeIn") return "ease-in";
  if (e === "easeOut") return "ease-out";
  if (e === "smooth" || e === "snappy") return `cubic-bezier(${HERO_EASING_BEZIER[e].join(",")})`;
  return e; // "linear"
}

/** Convert a hex color + 0-100 opacity into an rgba() string. */
function rgbaFromHex(hex: string, opacity: number): string {
  const a = Math.max(0, Math.min(100, opacity)) / 100;
  let h = (hex || "#000000").replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const r = parseInt(h.slice(0, 2), 16) || 0;
  const g = parseInt(h.slice(2, 4), 16) || 0;
  const b = parseInt(h.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/**
 * Resolve the CSS `text-shadow` value for a text element.
 * - cfg undefined      → keep current look (fallback baked shadow, or none)
 * - cfg.enabled false  → "none"
 * - cfg.enabled true   → configured shadow (overrides any baked one)
 */
function buildTextShadow(cfg: TextShadowConfig | undefined, fallback?: string): string | undefined {
  if (!cfg) return fallback;
  if (!cfg.enabled) return "none";
  return `${cfg.offsetX}px ${cfg.offsetY}px ${cfg.blur}px ${rgbaFromHex(cfg.color, cfg.opacity)}`;
}

/**
 * Resolve the CSS `filter: drop-shadow(...)` value for hollow SVG-outlined words
 * (text-shadow does not affect SVG strokes). Only active when the shadow is enabled.
 */
function buildDropShadowFilter(cfg: TextShadowConfig | undefined): string | undefined {
  if (!cfg || !cfg.enabled) return undefined;
  return `drop-shadow(${cfg.offsetX}px ${cfg.offsetY}px ${cfg.blur}px ${rgbaFromHex(cfg.color, cfg.opacity)})`;
}

/**
 * Render a heading row's inner content — either the per-word outline/fill spans
 * or the plain `text`. Shared by the preset and freeform layouts so both paths
 * produce identical markup (no drift). `shadow` drives the SVG-outline drop shadow.
 */
function renderRowInner(row: HeadingRow, shadow: TextShadowConfig | undefined) {
  if (!(row.words && row.words.length > 0)) return row.text;
  return row.words.map((w, wi) => {
    const trailing = wi < row.words!.length - 1 ? " " : "";
    if (!w.outlined) {
      // Solid word — plain colored fill on the same line.
      return (
        <span key={wi} style={{ color: w.color || undefined }}>
          {w.text}
          {trailing}
        </span>
      );
    }
    // Outlined word — clean hollow glyphs via SVG stroke. A transparent copy of the
    // same text sizes the inline-block box (shares font-size + baseline on this row);
    // an absolutely-positioned SVG paints the outline on top using paint-order:stroke
    // + round joins, which — unlike a centered -webkit-text-stroke — never blobs at
    // glyph junctions (R/B/W). The SVG <text> inherits the row's font props.
    //
    // Outline style (admin-chosen, backward compatible when undefined → "standard"):
    // - "standard" → stroke width = outlineWidth ?? 2 (current behaviour).
    // - "thin"     → hairline stroke — greatly reduces the R/B/W junction artifact
    //                caused by Archivo Black's overlapping glyph contours.
    // - "clean"    → render the outline in a single-contour font (Inter, already
    //                loaded) so the contours never cross at glyph junctions. The
    //                sizing span is switched to the same font so the box matches the
    //                rendered outline and the word stays aligned on the row.
    const outlineStyle = w.outlineStyle ?? "standard";
    // Outline thickness = feMorphology erode radius (below). Every style is now
    // artifact-free for ANY font, so no font switching (Inter) is needed.
    const radius = outlineStyle === "thin" ? 1.25 : (w.outlineWidth ?? 2);
    const fid = `hero-outline-erode-r${String(radius).replace(".", "p")}`;
    return (
      <Fragment key={wi}>
        <span
          style={{
            position: "relative",
            display: "inline-block",
            whiteSpace: "pre",
            // Hollow SVG strokes ignore text-shadow, so cast the drop shadow here
            // via a CSS filter (only when shadow is enabled).
            filter: buildDropShadowFilter(shadow),
          }}
        >
          {/* Sizing layer: real text, transparent — sets exact box + baseline.
              For "clean" it uses the same clean font so the box matches the outline. */}
          <span
            style={{
              color: "transparent",
              WebkitTextFillColor: "transparent",
              textShadow: "none",
            }}
          >
            {w.text}
          </span>
          {/* Outline layer: filled glyph MINUS an eroded copy (feMorphology erode +
              feComposite out) = a constant-width hollow band that follows the glyph.
              Unlike a centered stroke it can NEVER blob at self-approaching junctions
              (R leg/bowl, W inner Vs, B bowls), and it works for ANY font — the word
              keeps its own font. Outline color = fill; thickness = erode radius. */}
          <svg
            aria-hidden="true"
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: "100%",
              height: "100%",
              overflow: "visible",
              pointerEvents: "none",
            }}
          >
            <defs>
              <filter id={fid} x="-25%" y="-25%" width="150%" height="150%">
                <feMorphology in="SourceAlpha" operator="erode" radius={radius} result="eroded" />
                <feComposite in="SourceGraphic" in2="eroded" operator="out" />
              </filter>
            </defs>
            <text
              x="50%"
              y="50%"
              textAnchor="middle"
              dominantBaseline="central"
              fill={w.outlineColor || row.color}
              filter={`url(#${fid})`}
              style={{
                fontSize: "inherit",
                fontWeight: "inherit",
                fontFamily: "inherit",
                letterSpacing: "inherit",
              }}
            >
              {w.text}
            </text>
          </svg>
        </span>
        {trailing}
      </Fragment>
    );
  });
}

export default function HeroCarousel({ section, forcePaused, forceViewport }: HeroCarouselProps) {
  const [currentSlide, setCurrentSlide] = useState(0);
  const [isMobile, setIsMobile] = useState(false);
  const [isTablet, setIsTablet] = useState(false);
  // "Full navbar over hero" (Settings -> Site Config -> Navbar) — same source Navbar.tsx
  // itself reads, fetched independently here since this component doesn't otherwise see
  // site config. Off (default) is byte-for-byte unchanged from before this existed. On:
  // the hero compensates for the navbar switching from transparent-overlay to a full
  // opaque bar by reserving --navbar-height at its own top, the exact same CSS custom
  // property (and clearance amount) every non-hero section already reserves via
  // .section-content-wrapper's padding-top — reusing that, not inventing a new amount.
  const [heroFullNavbar, setHeroFullNavbar] = useState(false);
  useEffect(() => {
    fetch("/api/site-config")
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => { if (typeof json?.data?.heroFullNavbar === "boolean") setHeroFullNavbar(json.data.heroFullNavbar); })
      .catch(() => {});
  }, []);
  // Manual autoplay pause toggle. Combined with autoPlay so EITHER can stop the
  // timer (see auto-play effect below). Additive; defaults to playing.
  const [paused, setPaused] = useState(false);
  // Background <video> elements have their own `autoPlay` attribute, so halting the
  // slide-advance interval (below) doesn't stop them from playing — they need to be
  // paused/played directly. Keyed by slide index since all slides' videos stay mounted.
  const videoRefs = useRef<Map<number, HTMLVideoElement>>(new Map());
  const {
    slides = [], autoPlay, autoPlayInterval, showDots, showArrows, transitionDuration, transitionEasing,
    showSlideCounter, showScrollIndicator, metaLine, controlsPosition = "bottom-left",
    statsStrip, showTabs, tabsAccentColor,
  } = section.content;

  // Overlay font-family values are authored as CSS shorthand (e.g. `'Poppins', sans-serif`)
  // via GoogleFontPicker, but that only injects the <link> into the ADMIN's own document —
  // the live public page never loaded the stylesheet, so custom fonts silently fell back
  // to the browser default here. Same technique FlexibleSectionRenderer uses for its blocks.
  const heroFontFamilies = useMemo(() => {
    const families = new Set<string>();
    const collect = (v?: string) => {
      if (!v || v === "inherit") return;
      const m = v.match(/'([^']+)'/);
      if (m) families.add(m[1]);
    };
    for (const s of slides) {
      collect(s.overlay?.heading?.fontFamily);
      collect(s.overlay?.subheading?.fontFamily);
      for (const row of s.overlay?.headingRows ?? []) collect(row.fontFamily);
    }
    return [...families];
  }, [slides]);

  // Font CSS is requested as soon as the hero RENDERS, not after paint. `preinit`/`preconnect` are react-dom's resource
  // APIs: they hoist a <link> into <head> (into the server HTML when this component renders on the server) WITHOUT
  // suspending the commit — unlike rendering a <link rel="stylesheet" precedence>, which React holds the commit for until
  // the stylesheet loads, so a slow or blocked font CDN would delay the whole hero. Deduped by href, so re-renders are free.
  // Browser only: when the hero is rendered on the server (the SSR_SECTIONS markup copy) the hint is skipped, so no
  // font stylesheet is put in the server HTML's <head>, where it would block first paint for every visitor.
  if (typeof window !== "undefined" && heroFontFamilies.length > 0) {
    preconnect(HERO_FONT_ORIGINS.css);
    preconnect(HERO_FONT_ORIGINS.files, { crossOrigin: "anonymous" });
    for (const family of heroFontFamilies) preinit(heroFontHref(family), { as: "style", precedence: "default" });
  }

  // Fallback: keep the imperative injection (adopts the same href, so no duplicate request) for any path where the
  // render-time hint did not run. heroFontHref always includes weight 400 — a list without it makes Google Fonts answer 400.
  useEffect(() => {
    for (const family of heroFontFamilies) {
      const id = "gf-hero-" + family.replace(/\s+/g, "-");
      const href = heroFontHref(family);
      if (document.getElementById(id) || document.querySelector(`link[rel="stylesheet"][href="${href}"]`)) continue;
      const link = document.createElement("link");
      link.id = id;
      link.rel = "stylesheet";
      link.href = href;
      document.head.appendChild(link);
    }
  }, [heroFontFamilies]);

  // Detect mobile viewport for mobile-specific images/colors.
  // useLayoutEffect (isomorphic) so the correct src is chosen BEFORE the browser
  // paints the first frame — prevents the mount-time desktop→mobile image flash
  // (e.g. the Sonic mobile logo blinking in) that a post-paint useEffect caused.
  useIsomorphicLayoutEffect(() => {
    // forceViewport (admin Live Preview thumbnail only) short-circuits the real-window
    // detection entirely — no resize listener, since the forced value doesn't change
    // with the admin's actual window size and a listener would just fight it.
    if (forceViewport) {
      setIsMobile(forceViewport === "mobile");
      setIsTablet(forceViewport === "tablet");
      return;
    }
    const checkMobile = () => {
      setIsMobile(window.innerWidth < 768);
      // 768-991 — matches FlexibleSectionRenderer's FREE_MODE_REFLOW_BREAKPOINT tablet
      // ceiling, so "tablet" means the same width range across the CMS.
      setIsTablet(window.innerWidth >= 768 && window.innerWidth < 992);
    };
    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, [forceViewport]);

  // Slide tone (additive). "light" only when the ACTIVE slide stores tone: "light"; every
  // existing slide resolves to "dark", for which controlColors are the literal values this
  // file always used. While a light slide is active on a real page, <html> carries
  // data-hero-tone="light" so the transparent-over-hero navbar can switch to dark ink
  // (scoped CSS in app/globals.css). Never set from the admin's canvas / preview mounts
  // (forcePaused / forceViewport are only passed there), and removed on unmount.
  const activeTone = resolveSlideTone(slides[currentSlide]);
  const controlColors = resolveHeroControlColors(activeTone);
  const announceLightTone = activeTone === "light" && forcePaused === undefined && forceViewport === undefined;
  useEffect(() => {
    if (!announceLightTone) return;
    const root = document.documentElement;
    root.setAttribute(HERO_TONE_ATTR, "light");
    return () => root.removeAttribute(HERO_TONE_ATTR);
  }, [announceLightTone]);

  // Slide tabs (additive, section-level, default off). When on they replace the dots, the
  // flow text block and bottom controls keep clear of the bar, and the autoplay timer
  // restarts on every slide change so the active tab's progress line stays in step with it.
  // Off: tabsOn is false and autoPlaySyncKey is a constant 0 — the timer behaves as before.
  const tabsOn = heroTabsEnabled(showTabs, slides.length);
  const tabsReserve = isMobile ? HERO_TABS_HEIGHT_NARROW : HERO_TABS_HEIGHT;
  const autoPlaySyncKey = tabsOn ? currentSlide : 0;

  // If no slides, show placeholder
  if (!slides || slides.length === 0) {
    return (
      <div className="hero-carousel" style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", backgroundColor: "#f8f9fa" }}>
        <div className="text-center">
          <i className="bi bi-images" style={{ fontSize: "4rem", color: "#6c757d" }}></i>
          <p className="text-muted mt-3">No slides configured. Add slides in the admin panel.</p>
        </div>
      </div>
    );
  }

  // Auto-play functionality — halted when autoPlay is off, when the user has
  // manually paused, when the admin preview thumbnail has paused it (forcePaused),
  // or when there is nothing to advance to.
  useEffect(() => {
    if (!autoPlay || paused || forcePaused || slides.length <= 1) return;

    const interval = setInterval(() => {
      setCurrentSlide((prev) => (prev + 1) % slides.length);
    }, autoPlayInterval);

    return () => clearInterval(interval);
  }, [autoPlay, paused, forcePaused, autoPlayInterval, slides.length, autoPlaySyncKey]);

  // Mirror forcePaused onto any mounted background videos — see videoRefs comment above.
  useEffect(() => {
    videoRefs.current.forEach((el) => {
      if (forcePaused) el.pause();
      else el.play().catch(() => {});
    });
  }, [forcePaused]);

  const goToSlide = (index: number) => {
    setCurrentSlide(index);
  };

  const goToPrevious = () => {
    setCurrentSlide((prev) => (prev === 0 ? slides.length - 1 : prev - 1));
  };

  const goToNext = () => {
    setCurrentSlide((prev) => (prev + 1) % slides.length);
  };

  const getAnimationVariants = (animation: AnimationType) => {
    const duration = transitionDuration / 1000; // Convert to seconds

    switch (animation) {
      case "fade":
        return {
          initial: { opacity: 0 },
          animate: { opacity: 1 },
          exit: { opacity: 0 },
          transition: { duration },
        };
      case "slideUp":
        return {
          initial: { opacity: 0, y: 50 },
          animate: { opacity: 1, y: 0 },
          exit: { opacity: 0, y: -50 },
          transition: { duration },
        };
      case "slideDown":
        return {
          initial: { opacity: 0, y: -50 },
          animate: { opacity: 1, y: 0 },
          exit: { opacity: 0, y: 50 },
          transition: { duration },
        };
      case "slideLeft":
        return {
          initial: { opacity: 0, x: 50 },
          animate: { opacity: 1, x: 0 },
          exit: { opacity: 0, x: -50 },
          transition: { duration },
        };
      case "slideRight":
        return {
          initial: { opacity: 0, x: -50 },
          animate: { opacity: 1, x: 0 },
          exit: { opacity: 0, x: 50 },
          transition: { duration },
        };
      case "zoom":
        return {
          initial: { opacity: 0, scale: 0.8 },
          animate: { opacity: 1, scale: 1 },
          exit: { opacity: 0, scale: 1.2 },
          transition: { duration },
        };
      case "none":
      default:
        return {
          initial: { opacity: 1 },
          animate: { opacity: 1 },
          exit: { opacity: 1 },
          transition: { duration: 0.01 },
        };
    }
  };

  const getGradientStyle = (slide: typeof slides[0]) => {
    if (!slide.gradient?.enabled) return {};

    if (slide.gradient.type === "preset" && slide.gradient.preset) {
      const { direction, startOpacity, endOpacity, color } = slide.gradient.preset;

      const directionMap: Record<string, string> = {
        top: "to top",
        bottom: "to bottom",
        left: "to left",
        right: "to right",
        topLeft: "to top left",
        topRight: "to top right",
        bottomLeft: "to bottom left",
        bottomRight: "to bottom right",
      };

      const startColor = `${color}${Math.round((startOpacity / 100) * 255).toString(16).padStart(2, '0')}`;
      const endColor = `${color}${Math.round((endOpacity / 100) * 255).toString(16).padStart(2, '0')}`;

      return {
        background: `linear-gradient(${directionMap[direction]}, ${startColor}, ${endColor})`,
      };
    }

    if (slide.gradient.type === "custom" && slide.gradient.custom?.src) {
      return {
        backgroundImage: `url(${slide.gradient.custom.src})`,
        backgroundSize: "cover",
        backgroundPosition: "center",
      };
    }

    return {};
  };

  const getPositionClasses = (position: string) => {
    const positionMap: Record<string, string> = {
      topLeft: "align-items-start justify-content-start",
      topCenter: "align-items-start justify-content-center",
      topRight: "align-items-start justify-content-end",
      left: "align-items-center justify-content-start",
      center: "align-items-center justify-content-center",
      right: "align-items-center justify-content-end",
      bottomLeft: "align-items-end justify-content-start",
      bottomCenter: "align-items-end justify-content-center",
      bottomRight: "align-items-end justify-content-end",
    };

    return positionMap[position] || positionMap.center;
  };

  // Outer flex container: only the navbar-clearance fallback for top positions
  // (skipped when the author set a manual top offset).
  const getOverlayOuterStyle = (overlay: typeof slides[0]["overlay"]) => {
    const position = (overlay?.position || "").toLowerCase();
    if (position.includes("top") && !overlay?.overlayOffset?.top) {
      return { paddingTop: "100px" };
    }
    return {};
  };

  // Overlay Offset → a direct, predictable translate on the content itself.
  // Top pushes content down (away from top edge), bottom pushes up, left → right, right → left.
  const getOverlayTransform = (overlay: typeof slides[0]["overlay"]) => {
    const o = overlay?.overlayOffset;
    if (!o) return undefined;
    const tx = (o.left || 0) - (o.right || 0);
    const ty = (o.top || 0) - (o.bottom || 0);
    if (!tx && !ty) return undefined;
    return `translate(${tx}px, ${ty}px)`;
  };

  // Breakpoint the freeform text-size resolver (lib/hero/hero-font-size.ts) keys off — the same
  // mobile < 768 / tablet 768-991 / desktop split as every other breakpoint check in this file.
  const fontBreakpoint = isMobile ? "mobile" : isTablet ? "tablet" : "desktop";

  // Freeform: absolute-position wrapper for a single overlay element.
  // Anchor is the element CENTER (translate -50%,-50%); pos falls back to a
  // staggered default so an un-dragged element still renders somewhere sane.
  //
  // Tablet (768-991) always uses absolute % positioning — posTablet if an admin has
  // authored one for this element, else the desktop pos (today's exact behaviour,
  // unchanged for every slide that hasn't been re-authored). Tablet never had the
  // off-edge clipping problem mobile has (percentage coords already scale reasonably
  // at that width), so there's no fallback-stack branch for it.
  //
  // Mobile ONLY switches to absolute positioning when posMobile is explicitly set —
  // that field is the opt-in switch (see its doc comment in types/section.ts). Without
  // it, mobile keeps the original forced centered-stack fallback exactly as before
  // (#72 mobile-first hero reflow) — a slide nobody has re-authored for mobile renders
  // byte-identical to pre-this-feature. Falling back to posTablet before pos (via
  // resolveFreeformPos) only matters once posMobile is set on THIS element; it doesn't
  // change whether the stack fallback triggers.
  const ffStyle = (
    pos: FreeformPos | undefined,
    def: FreeformPos,
    posTablet?: FreeformPos,
    posMobile?: FreeformPos,
    stackKey?: string
  ): React.CSSProperties => {
    if (isMobile && !posMobile) {
      // `order` (from freeformStackOrders): elements the author dragged (explicit `pos`) follow the design's top-to-bottom order,
      // every undragged element keeps its old slot, and the whole thing is absent when nothing would move. Only this stacked branch
      // — posMobile elements are absolute.
      const order = stackKey !== undefined ? stackOrders?.[stackKey] : undefined;
      return { position: "relative", left: "auto", top: "auto", transform: "none", width: "100%", maxWidth: "100%", margin: "9px 0", display: "flex", justifyContent: "center", zIndex: 10, ...(order !== undefined ? { order } : {}) };
    }
    const breakpoint = isMobile ? "mobile" : isTablet ? "tablet" : "desktop";
    const resolved = resolveFreeformPos(breakpoint, pos, posTablet, posMobile);
    return {
      position: "absolute",
      left: `${resolved?.x ?? def.x}%`,
      top: `${resolved?.y ?? def.y}%`,
      transform: "translate(-50%, -50%)",
      maxWidth: "92%",
      zIndex: 10,
    };
  };

  // Background media (mobile bg color / image / video-with-mobile-image / video)
  // + gradient overlay for a given slide. Shared by BOTH the persistent
  // under-layer (which always covers the container so nothing behind the hero
  // bleeds through during a transition) and the animated slide layer (which
  // cross-fades). Keeping the gradient here means it is always keyed to its own
  // slide and never leaks past it.
  const renderSlideBackground = (s: typeof slides[0], slideIndex: number) => (
    <>
      {/* Background Media - Mobile: solid color or mobile image, Desktop: full media */}
      {isMobile && s.mobileBgColor ? (
        // Mobile solid color background (overrides image entirely)
        <div
          className="position-absolute top-0 start-0 w-100 h-100"
          style={{ backgroundColor: s.mobileBgColor }}
        />
      ) : s.type === "image" ? (
        <div
          className="position-absolute top-0 start-0 w-100 h-100"
          style={{
            backgroundImage: `url(${isMobile && s.mobileSrc ? s.mobileSrc : s.src})`,
            backgroundSize: "cover",
            backgroundPosition: "center",
          }}
        />
      ) : s.type === "video" ? (
        isMobile && s.mobileSrc ? (
          // Mobile: honor the slide's mobile image instead of the video (perf + art direction)
          <div
            className="position-absolute top-0 start-0 w-100 h-100"
            style={{
              backgroundImage: `url(${s.mobileSrc})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }}
          />
        ) : (
          <video
            ref={(el) => {
              if (el) videoRefs.current.set(slideIndex, el);
              else videoRefs.current.delete(slideIndex);
            }}
            className="position-absolute top-0 start-0 w-100 h-100"
            style={{ objectFit: "cover", width: "100%", height: "100%" }}
            autoPlay
            loop
            muted
            playsInline
            poster={s.poster}
          >
            <source src={s.src} type="video/mp4" />
          </video>
        )
      ) : null /* type === "color" — gradient overlay provides background */}

      {/* Gradient Overlay */}
      {s.gradient?.enabled && (
        <div
          className="position-absolute top-0 start-0 w-100 h-100"
          style={getGradientStyle(s)}
        />
      )}
    </>
  );

  const slide = slides[currentSlide];

  // Mobile stack reading order for a freeform slide (null = nothing to reorder → no `order` styles at all, i.e. exactly the old
  // render). Read by ffStyle's stacked-mobile branch; computed per render from the overlay so it always matches the JSX below.
  const stackOrders = isMobile && slide?.overlay?.layoutMode === "freeform"
    ? freeformStackOrders(slide.overlay, !!(slide.eyebrow || slide.overlay.eyebrow))
    : null;

  // Eyebrow and overlay images predate configurable entrance animations and shipped with a
  // hardcoded subtle fade-up (`{ opacity: 0, y: 12 }`). Only switch to the standard
  // getAnimationVariants() set (same shapes headings/subheading/buttons use) when the author
  // has actually picked an animation type — otherwise keep the exact legacy motion so existing
  // slides render byte-identical to before this was configurable.
  const eyebrowVariants = slide.overlay?.eyebrowAnimation
    ? getAnimationVariants(slide.overlay.eyebrowAnimation)
    : { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0 } };
  const eyebrowTransition = {
    duration: (slide.overlay?.eyebrowAnimationDuration ?? 500) / 1000,
    delay: (slide.overlay?.eyebrowAnimationDelay ?? 50) / 1000,
    ease: resolveFramerEasing(slide.overlay?.eyebrowAnimationEasing),
  };
  const getImageVariants = (img: OverlayImage) =>
    img.animation
      ? getAnimationVariants(img.animation)
      : { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0 } };
  const getImageTransition = (img: OverlayImage) => ({
    duration: (img.animationDuration ?? 500) / 1000,
    delay: (img.animationDelay ?? 50) / 1000,
    ease: resolveFramerEasing(img.animationEasing),
  });
  // Facts row (additive): flow layout only, [] for every slide that stores none.
  const slideFacts = resolveSlideFacts(slide);
  const factsColors = resolveFactsColors(slide?.overlay);
  if (!slide) {
    return (
      <div className="min-vh-100 d-flex align-items-center justify-content-center bg-light">
        <p className="text-muted">Invalid slide configuration</p>
      </div>
    );
  }

  return (
    <div
      id={section.id}
      className="hero-carousel position-relative w-100"
      style={{
        minHeight: heroFullNavbar ? "calc(100dvh + var(--navbar-height, 100px))" : "100dvh",
        overflow: "hidden",
      }}
    >
      {/*
        Always-mounted background STACK — one layer per slide, cross-faded by
        opacity. This is the fix for transition glitches (stale-video bleed, flash
        of unrelated media, mount stutter):
          • Every slide's <video>/image stays mounted for the life of the carousel,
            so React never reuses a <video> node across slides (which kept playing
            the previous slide's footage because swapping <source src> doesn't
            reload without .load()), and never mounts a cold <video> mid-swap
            (which flashed black/poster until it buffered).
          • The swap is a pure opacity cross-fade driven by currentSlide, fully
            decoupled from the text AnimatePresence timing — so even if autoplay
            fires mid-animation the background just re-targets, it can't stutter.
          • The current slide's layer is always opacity 1 at rest, so nothing
            behind the hero ever shows through.
        zIndex 0 keeps the stack beneath the animated text/overlay content.
      */}
      {slides.map((s, i) => (
        <div
          key={`bg-${i}`}
          className="position-absolute top-0 start-0 w-100 h-100"
          style={{
            // Deliberately NOT shifted down for heroFullNavbar — the background image/
            // video stays full-bleed behind the (now opaque) navbar, same convention
            // every other section already uses (its own background fills the whole
            // section; only the CONTENT respects the navbar-clearance padding). Only
            // the text/overlay content layer below gets pushed down.
            zIndex: 0,
            opacity: i === currentSlide ? 1 : 0,
            transition: `opacity ${transitionDuration / 1000}s ${resolveCssEasing(transitionEasing)}`,
            pointerEvents: "none",
          }}
          aria-hidden={i !== currentSlide}
        >
          {renderSlideBackground(s, i)}
          {/* Optional animated background (shared anim-bg system). Mounted for the ACTIVE
              slide only, after the media + gradient (so above them) and inside this
              zIndex-0 stack (so below the zIndex-1 text/overlay layer). Absolutely
              positioned inside this box — it cannot affect the hero's size or layout.
              Paused while the hero is scrolled out of view (the renderer's own observer,
              pointed at this hero's root by id).
              No animBg / disabled → null → this slide's markup is unchanged. */}
          {(() => {
            const slideAnimBg = resolveSlideAnimBg(s, i === currentSlide);
            return slideAnimBg ? <AnimBgRenderer config={slideAnimBg} respectReducedMotion sectionId={section.id} visibilityThreshold={0} /> : null;
          })()}
        </div>
      ))}

      <motion.div
        key={currentSlide}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: transitionDuration / 1000, ease: resolveFramerEasing(transitionEasing) }}
        className="position-absolute start-0 w-100 h-100"
        style={{
          // top-0 (the plain Bootstrap class) would anchor this to the box's own top
          // edge, ignoring the extra height reserved above for the navbar — an
          // absolutely positioned element doesn't respect its parent's padding, so
          // growing the parent's min-height alone doesn't push an absolute child down.
          // Off (default) is exactly top:0, byte for byte the same as the plain top-0
          // class this replaces.
          top: heroFullNavbar ? "var(--navbar-height, 100px)" : 0,
          height: heroFullNavbar ? "calc(100% - var(--navbar-height, 100px))" : "100%",
          zIndex: 1,
        }}
      >
          {/* Background is handled by the always-mounted stack above; this
              AnimatePresence layer now carries ONLY the text/overlay content so
              the media never mounts/unmounts on a swap. */}

          {/* Text Overlay (PRESET) — hidden when the slide is image/video-only or in freeform mode */}
          {slide.overlay && slide.showTextOverlay !== false && slide.overlay.layoutMode !== "freeform" && (
            <div
              className={`position-absolute top-0 start-0 w-100 h-100 d-flex ${getPositionClasses(slide.overlay.position)}`}
              style={tabsOn ? { ...getOverlayOuterStyle(slide.overlay), paddingBottom: `${tabsReserve}px` } : getOverlayOuterStyle(slide.overlay)}
            >
              <div
                className={
                  (slide.overlay.position || "").toLowerCase().includes("left") ? "text-start" :
                  (slide.overlay.position || "").toLowerCase().includes("right") ? "text-end" :
                  "text-center"
                }
                style={{
                  // Mobile-first: full width + tight side padding so content always fits;
                  // desktop keeps the roomy positioned padding.
                  maxWidth: isMobile ? "100%" : "860px",
                  width: isMobile ? "100%" : undefined,
                  zIndex: 10,
                  // Mobile: the block is already full-width and centered, so skip the desktop
                  // pixel overlay-offset translate (it would shove content off a phone screen). (mobile-gated)
                  transform: isMobile ? undefined : getOverlayTransform(slide.overlay),
                  padding: isMobile
                    ? "0 20px"
                    : (slide.overlay.position || "").toLowerCase().includes("left") ? "0 0 60px 60px"
                    : (slide.overlay.position || "").toLowerCase().includes("right") ? "0 60px 60px 0"
                    : undefined,
                  // Mobile: cap the content block to the space between the fixed navbar and
                  // the bottom controls (~80px reserved each side of the centered block) and
                  // scroll WITHIN the slide when a tall stack (eyebrow + many heading rows +
                  // subheading + buttons) would otherwise overflow the fixed 100dvh hero and
                  // clip at top/bottom. Short content stays centered (block shorter than the
                  // cap, so no scrollbar). Desktop is untouched. (mobile-gated)
                  maxHeight: isMobile ? (tabsOn ? `calc(100dvh - ${160 + tabsReserve}px)` : "calc(100dvh - 160px)") : undefined,
                  overflowY: isMobile ? "auto" : undefined,
                  WebkitOverflowScrolling: isMobile ? "touch" : undefined,
                }}
              >
                {/* Entrance animations always play, independent of the OS-level "reduce
                    motion" setting: the hero's slide-up/fade/etc. transitions are an
                    authored, decorative choice for this marketing site, not the kind of
                    interaction-triggered motion that setting is meant to suppress — and
                    gating AnimatePresence's `initial` prop on it here meant the animation
                    was silently skipped on every single slide (this wrapper remounts per
                    slide via the parent's `key={currentSlide}`), not just on first load. */}
                <AnimatePresence>
                  {/* Eyebrow — slide-level or overlay-level (hideable, alignable) */}
                  {(slide.eyebrow || slide.overlay.eyebrow) && !slide.overlay.eyebrowHidden && (
                    <motion.p
                      key={`eyebrow-${currentSlide}`}
                      {...eyebrowVariants}
                      transition={eyebrowTransition}
                      style={{
                        fontSize: "clamp(11px, 1.4vw, 13px)",
                        fontWeight: 600,
                        letterSpacing: "0.18em",
                        textTransform: "uppercase",
                        color: slide.overlay.eyebrowColor || "var(--bs-success, #22c55e)",
                        marginBottom: "16px",
                        lineHeight: 1,
                        textAlign: slide.overlay.eyebrowAlign || undefined,
                      }}
                    >
                      {slide.eyebrow || slide.overlay.eyebrow}
                    </motion.p>
                  )}

                  {/* Multi-row heading (OVB-style stacked display type) */}
                  {slide.overlay.headingRows && slide.overlay.headingRows.length > 0 ? (
                    <h1
                      key={`headingrows-${currentSlide}`}
                      className="hero-heading"
                      style={{ margin: 0, padding: 0, marginBottom: `${slide.overlay.spacing.betweenHeadingSubheading}px`, lineHeight: 0.95 }}
                    >
                      {slide.overlay.headingRows.map((row: HeadingRow, i: number) => (
                        <motion.span
                          key={`row-${i}-${currentSlide}`}
                          {...getAnimationVariants(row.animation)}
                          transition={{
                            duration: (row.animationDuration ?? 800) / 1000,
                            delay: (row.animationDelay ?? i * 120) / 1000,
                            ease: resolveFramerEasing(row.animationEasing),
                          }}
                          style={{
                            display: "block",
                            // Mobile: lower the floor and cap the ceiling so slide 1's large
                            // display heading fits a phone. The old hard 40px floor won on narrow
                            // viewports (9vw < 40 at ≤430px), rendering the heading oversized. (mobile-gated)
                            fontSize: isMobile
                              ? `clamp(22px, 8vw, ${Math.min(row.fontSize, 48)}px)`
                              : `clamp(40px, 9vw, ${row.fontSize}px)`,
                            fontWeight: row.fontWeight,
                            fontFamily: heroFontStack(row.fontFamily || "inherit"),
                            color: row.color,
                            lineHeight: 0.95,
                            letterSpacing: "-0.02em",
                            // Solid words inherit this text-shadow; outlined words handle it
                            // via a CSS filter on their wrapper (see below). Undefined = current look (none).
                            textShadow: buildTextShadow(slide.overlay?.textShadow),
                            WebkitFontSmoothing: "antialiased",
                            MozOsxFontSmoothing: "grayscale",
                            fontSynthesis: "none",
                            backfaceVisibility: "hidden",
                          } as React.CSSProperties}
                        >
                          {renderRowInner(row, slide.overlay?.textShadow)}
                        </motion.span>
                      ))}
                    </h1>
                  ) : (
                    /* Legacy single heading */
                    <motion.h1
                      key={`heading-${currentSlide}`}
                      {...getAnimationVariants(slide.overlay.heading.animation)}
                      transition={{
                        duration: (slide.overlay.heading.animationDuration ?? 800) / 1000,
                        delay: (slide.overlay.heading.animationDelay ?? 0) / 1000,
                        ease: resolveFramerEasing(slide.overlay.heading.animationEasing),
                      }}
                      className="hero-heading"
                      style={{
                        // Mobile: cap the legacy heading so it fits a phone. (mobile-gated)
                        fontSize: isMobile
                          ? `clamp(22px, 7vw, ${Math.min(slide.overlay.heading.fontSize, 44)}px)`
                          : `clamp(28px, 7vw, ${slide.overlay.heading.fontSize}px)`,
                        fontWeight: slide.overlay.heading.fontWeight,
                        fontFamily: heroFontStack(slide.overlay.heading.fontFamily),
                        color: slide.overlay.heading.color,
                        marginBottom: `${slide.overlay.spacing.betweenHeadingSubheading}px`,
                        textShadow: buildTextShadow(slide.overlay.textShadow, BAKED_HEADING_SHADOW),
                        lineHeight: 1.2,
                        WebkitFontSmoothing: "antialiased",
                        MozOsxFontSmoothing: "grayscale",
                        fontSynthesis: "none",
                        backfaceVisibility: "hidden",
                      } as React.CSSProperties}
                    >
                      {slide.overlay.heading.text}
                    </motion.h1>
                  )}

                  {/* Subheading */}
                  {slide.overlay.subheading && (
                    <motion.p
                      key={`subheading-${currentSlide}`}
                      {...getAnimationVariants(slide.overlay.subheading.animation)}
                      transition={{
                        duration: (slide.overlay.subheading.animationDuration ?? 800) / 1000,
                        delay: (slide.overlay.subheading.animationDelay ?? 0) / 1000,
                        ease: resolveFramerEasing(slide.overlay.subheading.animationEasing),
                      }}
                      className="hero-subheading"
                      style={{
                        fontSize: `clamp(16px, 4vw, ${slide.overlay.subheading.fontSize}px)`,
                        fontWeight: slide.overlay.subheading.fontWeight,
                        fontFamily: heroFontStack(slide.overlay.subheading.fontFamily),
                        color: slide.overlay.subheading.color,
                        marginBottom: `${slide.overlay.spacing.betweenSubheadingButtons}px`,
                        textShadow: buildTextShadow(slide.overlay.textShadow, BAKED_SUBHEADING_SHADOW),
                        lineHeight: 1.4,
                      }}
                    >
                      {slide.overlay.subheading.text}
                    </motion.p>
                  )}

                  {/* Buttons */}
                  {slide.overlay.buttons.length > 0 && (
                    <div className={`d-flex gap-2 gap-md-3 flex-wrap ${
                      (slide.overlay.position || "").toLowerCase().includes("left") ? "justify-content-start" :
                      (slide.overlay.position || "").toLowerCase().includes("right") ? "justify-content-end" :
                      "justify-content-center"
                    }`} style={{ marginTop: `${slide.overlay.spacing.betweenSubheadingButtons}px` }}>
                      {slide.overlay.buttons.map((button, index) => {
                        // Preset layout has no mobile width forcing at any breakpoint today —
                        // buttons always shrink-to-fit. An explicit width (resolveFreeformSize's
                        // mobile->tablet->desktop fallback, same as OverlayImage) is new: it
                        // fixes the width and wraps the label instead of letting it overflow.
                        const presetBreakpoint = isMobile ? "mobile" : isTablet ? "tablet" : "desktop";
                        const presetButtonWidth = resolveFreeformSize(presetBreakpoint, button.width, button.widthTablet, button.widthMobile);
                        return (
                          <motion.a
                            key={index}
                            href={button.href}
                            {...getAnimationVariants(button.animation)}
                            transition={{
                              duration: (button.animationDuration ?? 800) / 1000,
                              delay: (button.animationDelay ?? 0) / 1000,
                              ease: resolveFramerEasing(button.animationEasing),
                            }}
                            className={`btn ${
                              button.variant === "filled"
                                ? ""
                                : button.variant === "outline"
                                ? "btn-outline"
                                : "btn-ghost"
                            }`}
                            style={{
                              backgroundColor: button.variant === "filled" ? button.backgroundColor : "transparent",
                              color: button.textColor,
                              borderColor: button.variant === "outline" ? button.backgroundColor : "transparent",
                              padding: "10px 24px",
                              fontSize: `clamp(14px, 3.5vw, ${button.fontSize ?? 18}px)`,
                              fontFamily: heroFontStack(button.fontFamily || "inherit"),
                              fontWeight: 600,
                              textDecoration: "none",
                              borderRadius: "8px",
                              border: button.variant === "outline" ? `2px solid ${button.backgroundColor}` : "none",
                              marginRight: index < (slide.overlay?.buttons?.length ?? 0) - 1 ? `${slide.overlay?.spacing?.betweenButtons ?? 0}px` : "0",
                              ...(presetButtonWidth != null
                                ? { width: `${presetButtonWidth}px`, maxWidth: "92%", whiteSpace: "normal" as const }
                                : {}),
                              boxShadow: `
                                0 2px 8px rgba(0, 0, 0, 0.2),
                                0 4px 16px rgba(0, 0, 0, 0.15),
                                0 1px 0 rgba(255, 255, 255, 0.1) inset
                              `,
                              textShadow: `0 1px 2px rgba(0, 0, 0, 0.3)`,
                            }}
                          >
                            {button.text}
                          </motion.a>
                        );
                      })}
                    </div>
                  )}

                  {/* Facts row (optional, flow layout only) — top hairline, bold title over
                      smaller text, wraps. Colours follow the slide's own heading / subheading
                      colours. Not rendered on mobile and hidden by CSS at <= 860px, so it never
                      adds height where the block is height-capped. */}
                  {slideFacts.length > 0 && !isMobile && (
                    <motion.div
                      key={`facts-${currentSlide}`}
                      className="hero-facts"
                      {...getAnimationVariants(slide.overlay.factsAnimation ?? "fade")}
                      transition={{
                        duration: (slide.overlay.factsAnimationDuration ?? 800) / 1000,
                        delay: (slide.overlay.factsAnimationDelay ?? 0) / 1000,
                        ease: resolveFramerEasing(slide.overlay.factsAnimationEasing),
                      }}
                      style={{
                        position: "relative",
                        maxWidth: "760px",
                        marginTop: "40px",
                        marginLeft: (slide.overlay.position || "").toLowerCase().includes("left") ? undefined : "auto",
                        marginRight: (slide.overlay.position || "").toLowerCase().includes("right") ? undefined : "auto",
                        paddingTop: "20px",
                        color: factsColors.title,
                        textShadow: buildTextShadow(slide.overlay.textShadow, BAKED_SUBHEADING_SHADOW),
                      }}
                    >
                      <style>{`@media (max-width: 860px) { .hero-facts { display: none; } }`}</style>
                      <div aria-hidden="true" style={{ position: "absolute", top: 0, left: 0, right: 0, height: "1px", background: "currentColor", opacity: 0.14 }} />
                      <ul
                        className={`d-flex flex-wrap ${
                          (slide.overlay.position || "").toLowerCase().includes("left") ? "justify-content-start" :
                          (slide.overlay.position || "").toLowerCase().includes("right") ? "justify-content-end" :
                          "justify-content-center"
                        }`}
                        style={{ gap: "8px 28px", listStyle: "none", margin: 0, padding: 0 }}
                      >
                        {slideFacts.map((fact, i) => (
                          <li key={i} style={{ fontSize: "14px", lineHeight: 1.4, color: factsColors.text }}>
                            {fact.title && (
                              <b style={{ display: "block", fontSize: "17px", fontWeight: 600, color: factsColors.title, fontVariantNumeric: "tabular-nums" }}>
                                {fact.title}
                              </b>
                            )}
                            {fact.text}
                          </li>
                        ))}
                      </ul>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          )}

          {/* Text Overlay (FREEFORM) — each element absolutely placed via its own pos% */}
          {slide.overlay && slide.showTextOverlay !== false && slide.overlay.layoutMode === "freeform" && (
            <div className="position-absolute top-0 start-0 w-100 h-100" data-ff-layer="" style={{
              overflow: "hidden",
              // Mobile: stack the freeform elements in a centered column that clears the fixed nav,
              // instead of honouring their desktop absolute coords (which clip off-edge). (#72)
              // Short content stays vertically centered; a tall stack top-aligns and scrolls
              // WITHIN the slide instead of clipping — `safe center` falls back to start on
              // overflow, and overflowY:auto makes the extra content reachable. The top/bottom
              // padding keeps content clear of the fixed navbar and the bottom controls.
              // (overflow-y overrides the base `overflow: hidden` on mobile; x stays hidden.) (mobile-gated)
              ...(isMobile ? { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "safe center", overflowY: "auto", WebkitOverflowScrolling: "touch", padding: "104px 20px 64px" } : {}),
            }}>
              {/* See the comment on the preset AnimatePresence above — same reasoning: entrance
                  animations here are an authored design choice, always played regardless of the
                  OS "reduce motion" setting. */}
              <AnimatePresence>
                {/* Eyebrow — honors eyebrowAlign by shifting which edge of the (shrink-wrapped,
                    nowrap) box anchors to the stored x% position, since text-align alone is
                    invisible on a box that's exactly as wide as its single line of text. */}
                {(slide.eyebrow || slide.overlay.eyebrow) && !slide.overlay.eyebrowHidden && (() => {
                  const eyebrowAlign = slide.overlay.eyebrowAlign || "center";
                  const eyebrowAnchorX = eyebrowAlign === "left" ? "-100%" : eyebrowAlign === "right" ? "0%" : "-50%";
                  return (
                    <div
                      key={`ff-eyebrow-${currentSlide}`}
                      data-ff-id="eyebrow"
                      style={{
                        ...ffStyle(slide.overlay.eyebrowPos, defaultFreeformPos("eyebrow"), slide.overlay.eyebrowPosTablet, slide.overlay.eyebrowPosMobile, "eyebrow"),
                        // eyebrowAlign's edge-anchor shift is a desktop-only refinement — on
                        // mobile (stacked OR posMobile-positioned) it stays centered, matching
                        // the centered text-align already applied below on mobile.
                        ...(isMobile ? {} : { transform: `translate(${eyebrowAnchorX}, -50%)` }),
                      }}
                    >
                      <motion.p
                        {...eyebrowVariants}
                        transition={eyebrowTransition}
                        style={{
                          fontSize: "clamp(11px, 1.4vw, 13px)",
                          fontWeight: 600,
                          letterSpacing: "0.18em",
                          textTransform: "uppercase",
                          color: slide.overlay.eyebrowColor || "var(--bs-success, #22c55e)",
                          margin: 0,
                          lineHeight: 1,
                          whiteSpace: isMobile ? "normal" : "nowrap",
                          textAlign: isMobile ? "center" : eyebrowAlign,
                        }}
                      >
                        {slide.eyebrow || slide.overlay.eyebrow}
                      </motion.p>
                    </div>
                  );
                })()}

                {/* Headings — stacked rows (each independently placed) or legacy single heading */}
                {slide.overlay.headingRows && slide.overlay.headingRows.length > 0
                  ? slide.overlay.headingRows.map((row: HeadingRow, i: number) => (
                      <div key={`ff-row-${i}-${currentSlide}`} data-ff-id={`row-${i}`} style={ffStyle(row.pos, defaultFreeformPos("heading", i), row.posTablet, row.posMobile, `row-${i}`)}>
                        <motion.h1
                          className="hero-heading"
                          {...getAnimationVariants(row.animation)}
                          transition={{
                            duration: (row.animationDuration ?? 800) / 1000,
                            delay: (row.animationDelay ?? i * 120) / 1000,
                            ease: resolveFramerEasing(row.animationEasing),
                          }}
                          style={{
                            margin: 0,
                            padding: 0,
                            // Size comes from the shared resolver (lib/hero/hero-font-size.ts): a breakpoint with
                            // its own fontSizeDesktop/Tablet/Mobile renders that exact size; a breakpoint without
                            // one gets the old clamp() computed from `fontSize`, byte-for-byte as before.
                            fontSize: resolveFreeformFontSizeCss({ kind: "heading", breakpoint: fontBreakpoint, size: row.fontSize, sizeDesktop: row.fontSizeDesktop, sizeTablet: row.fontSizeTablet, sizeMobile: row.fontSizeMobile }),
                            fontWeight: row.fontWeight,
                            fontFamily: heroFontStack(row.fontFamily || "inherit"),
                            color: row.color,
                            lineHeight: 0.95,
                            letterSpacing: "-0.02em",
                            whiteSpace: isMobile ? "normal" : "nowrap",
                            textAlign: "center",
                            textShadow: buildTextShadow(slide.overlay?.textShadow),
                            WebkitFontSmoothing: "antialiased",
                            MozOsxFontSmoothing: "grayscale",
                            fontSynthesis: "none",
                            backfaceVisibility: "hidden",
                          } as React.CSSProperties}
                        >
                          {renderRowInner(row, slide.overlay?.textShadow)}
                        </motion.h1>
                      </div>
                    ))
                  : (
                      <div key={`ff-heading-${currentSlide}`} data-ff-id="heading" style={ffStyle(slide.overlay.headingPos, defaultFreeformPos("heading"), slide.overlay.headingPosTablet, slide.overlay.headingPosMobile, "heading")}>
                        <motion.h1
                          {...getAnimationVariants(slide.overlay.heading.animation)}
                          transition={{
                            duration: (slide.overlay.heading.animationDuration ?? 800) / 1000,
                            delay: (slide.overlay.heading.animationDelay ?? 0) / 1000,
                            ease: resolveFramerEasing(slide.overlay.heading.animationEasing),
                          }}
                          className="hero-heading"
                          style={{
                            margin: 0,
                            // Shared resolver — see the heading-rows comment above.
                            fontSize: resolveFreeformFontSizeCss({ kind: "legacyHeading", breakpoint: fontBreakpoint, size: slide.overlay.heading.fontSize, sizeDesktop: slide.overlay.heading.fontSizeDesktop, sizeTablet: slide.overlay.heading.fontSizeTablet, sizeMobile: slide.overlay.heading.fontSizeMobile }),
                            fontWeight: slide.overlay.heading.fontWeight,
                            fontFamily: heroFontStack(slide.overlay.heading.fontFamily),
                            color: slide.overlay.heading.color,
                            textShadow: buildTextShadow(slide.overlay.textShadow, BAKED_HEADING_SHADOW),
                            lineHeight: 1.2,
                            whiteSpace: isMobile ? "normal" : "nowrap",
                            textAlign: "center",
                            WebkitFontSmoothing: "antialiased",
                            MozOsxFontSmoothing: "grayscale",
                            fontSynthesis: "none",
                            backfaceVisibility: "hidden",
                          } as React.CSSProperties}
                        >
                          {slide.overlay.heading.text}
                        </motion.h1>
                      </div>
                    )}

                {/* Subheading */}
                {slide.overlay.subheading && (
                  <div key={`ff-sub-${currentSlide}`} data-ff-id="subheading" style={ffStyle(slide.overlay.subheadingPos, defaultFreeformPos("subheading"), slide.overlay.subheadingPosTablet, slide.overlay.subheadingPosMobile, "subheading")}>
                    <motion.p
                      {...getAnimationVariants(slide.overlay.subheading.animation)}
                      transition={{
                        duration: (slide.overlay.subheading.animationDuration ?? 800) / 1000,
                        delay: (slide.overlay.subheading.animationDelay ?? 0) / 1000,
                        ease: resolveFramerEasing(slide.overlay.subheading.animationEasing),
                      }}
                      className="hero-subheading"
                      style={{
                        margin: 0,
                        fontSize: resolveFreeformFontSizeCss({ kind: "subheading", breakpoint: fontBreakpoint, size: slide.overlay.subheading.fontSize, sizeDesktop: slide.overlay.subheading.fontSizeDesktop, sizeTablet: slide.overlay.subheading.fontSizeTablet, sizeMobile: slide.overlay.subheading.fontSizeMobile }),
                        fontWeight: slide.overlay.subheading.fontWeight,
                        fontFamily: heroFontStack(slide.overlay.subheading.fontFamily),
                        color: slide.overlay.subheading.color,
                        textShadow: buildTextShadow(slide.overlay.textShadow, BAKED_SUBHEADING_SHADOW),
                        lineHeight: 1.4,
                        textAlign: "center",
                      }}
                    >
                      {slide.overlay.subheading.text}
                    </motion.p>
                  </div>
                )}

                {/* Buttons — each placed independently */}
                {slide.overlay.buttons.map((button, index) => {
                  // An explicit width/widthTablet/widthMobile (admin-set, via resolveFreeformSize's
                  // same mobile->tablet->desktop fallback chain as OverlayImage) always wins over
                  // the mobile "full-width tap target" default below (#72) — that default exists
                  // only so a button authored with no sizing opinion stays tappable on a phone; an
                  // admin who has explicitly picked a width already solved that themselves.
                  const btnBreakpoint = isMobile ? "mobile" : isTablet ? "tablet" : "desktop";
                  const effectiveButtonWidth = resolveFreeformSize(btnBreakpoint, button.width, button.widthTablet, button.widthMobile);
                  return (
                  <div key={`ff-btn-${index}-${currentSlide}`} data-ff-id={`btn-${index}`} style={ffStyle(button.pos, defaultFreeformPos("button", index), button.posTablet, button.posMobile, `btn-${index}`)}>
                    <motion.a
                      href={button.href}
                      {...getAnimationVariants(button.animation)}
                      transition={{
                        duration: (button.animationDuration ?? 800) / 1000,
                        delay: (button.animationDelay ?? 0) / 1000,
                        ease: resolveFramerEasing(button.animationEasing),
                      }}
                      className={`btn ${
                        button.variant === "filled" ? "" : button.variant === "outline" ? "btn-outline" : "btn-ghost"
                      }`}
                      style={{
                        backgroundColor: button.variant === "filled" ? button.backgroundColor : "transparent",
                        color: button.textColor,
                        borderColor: button.variant === "outline" ? button.backgroundColor : "transparent",
                        padding: "10px 24px",
                        fontSize: resolveFreeformFontSizeCss({ kind: "button", breakpoint: fontBreakpoint, size: button.fontSize, sizeDesktop: button.fontSizeDesktop, sizeTablet: button.fontSizeTablet, sizeMobile: button.fontSizeMobile }),
                        fontFamily: heroFontStack(button.fontFamily || "inherit"),
                        fontWeight: 600,
                        textDecoration: "none",
                        borderRadius: "8px",
                        border: button.variant === "outline" ? `2px solid ${button.backgroundColor}` : "none",
                        // Explicit width (any breakpoint) wins over the mobile full-width default;
                        // with neither set, behavior is byte-identical to before this change.
                        ...(effectiveButtonWidth != null
                          ? { width: `${effectiveButtonWidth}px`, maxWidth: "92%", textAlign: "center" as const, justifyContent: "center" }
                          : isMobile
                          ? { width: "100%", maxWidth: 360, textAlign: "center" as const, justifyContent: "center" } // Mobile: full-width tap target (capped), centred. (#72)
                          : {}),
                        whiteSpace: (effectiveButtonWidth != null || isMobile) ? "normal" : "nowrap",
                        boxShadow: `
                          0 2px 8px rgba(0, 0, 0, 0.2),
                          0 4px 16px rgba(0, 0, 0, 0.15),
                          0 1px 0 rgba(255, 255, 255, 0.1) inset
                        `,
                        textShadow: `0 1px 2px rgba(0, 0, 0, 0.3)`,
                      }}
                    >
                      {button.text}
                    </motion.a>
                  </div>
                  );
                })}

                {/* Secondary images — each placed independently, like text elements (#68) */}
                {(slide.overlay.images ?? []).map((img, index) => {
                  // An explicit widthTablet/widthMobile (admin-set, via resolveFreeformSize's
                  // same mobile->tablet->desktop fallback chain as position) always wins over
                  // the generic mobile safety cap below — that cap exists only so an element
                  // authored solely for desktop doesn't blow out a phone screen by default; an
                  // admin who has explicitly picked a mobile/tablet size already solved that.
                  const breakpoint = isMobile ? "mobile" : isTablet ? "tablet" : "desktop";
                  const hasWidthOverride = img.widthTablet != null || img.widthMobile != null;
                  const effectiveWidth = isMobile && !hasWidthOverride
                    ? Math.min(img.width, 160)
                    : resolveFreeformSize(breakpoint, img.width, img.widthTablet, img.widthMobile) ?? img.width;
                  return (
                    <div
                      key={`ff-img-${index}-${currentSlide}`}
                      data-ff-id={`img-${index}`}
                      style={{
                        ...ffStyle(img.pos, defaultFreeformPos("image", index), img.posTablet, img.posMobile, `img-${index}`),
                        // Desktop's freeform wrapper is `position:absolute; left:X%` with no
                        // `right`, so with no explicit width it shrink-fits to the space between
                        // `left` and the container's right edge — the image visibly shrank the
                        // further right it was dragged, down to a few px near the edge. An
                        // explicit width (still capped by maxWidth:92%) removes that auto-shrink.
                        // Mobile keeps ffStyle's own flex/100%-width flow layout untouched.
                        ...(isMobile ? {} : { width: `${effectiveWidth}px`, maxWidth: "92%" }),
                      }}
                    >
                      <motion.img
                        src={img.src}
                        alt={img.alt || ""}
                        className="hero-freeform-img"
                        {...getImageVariants(img)}
                        transition={getImageTransition(img)}
                        style={{
                          display: "block",
                          width: isMobile ? effectiveWidth : "100%",
                          height: "auto",
                          maxWidth: "100%",
                          // Non-destructive recolor to solid white — preserves alpha shape,
                          // never touches the uploaded source file.
                          filter: img.forceWhite ? "brightness(0) invert(1)" : undefined,
                        }}
                      />
                    </div>
                  );
                })}
              </AnimatePresence>
            </div>
          )}
      </motion.div>

      {/* Bottom controls — dots, slide counter, meta lines */}
      <div
        className="position-absolute bottom-0 w-100 d-flex align-items-end justify-content-between"
        style={{ zIndex: 20, padding: `0 32px ${tabsOn ? `${tabsReserve + 16}px` : statsStrip?.enabled && statsStrip.items.length > 0 ? "68px" : "28px"}` }}
      >
        {/* Left side: dots + slide counter */}
        <div className="d-flex flex-column align-items-start gap-2">
          {metaLine && metaLine.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "2px", marginBottom: "6px" }}>
              {metaLine.map((line, i) => (
                <span key={i} style={{ fontSize: "10px", fontWeight: 600, letterSpacing: "0.14em", textTransform: "uppercase", color: controlColors.meta, lineHeight: 1.3 }}>
                  {line}
                </span>
              ))}
            </div>
          )}
          <div className="d-flex align-items-center gap-3">
            {showSlideCounter && slides.length > 1 && (
              <span style={{ fontSize: "12px", fontWeight: 600, letterSpacing: "0.08em", color: controlColors.counter, fontVariantNumeric: "tabular-nums", minWidth: "40px" }}>
                {String(currentSlide + 1).padStart(2, "0")} / {String(slides.length).padStart(2, "0")}
              </span>
            )}
            {heroDotsVisible(showDots, slides.length, tabsOn) && (
              <div className="d-flex gap-2 align-items-center">
                {slides.map((_, index) => (
                  <button
                    key={index}
                    className={activeTone === "light" ? "border-0 p-0 hero-ctl-ink" : "border-0 p-0"}
                    style={{
                      width: index === currentSlide ? "28px" : "6px",
                      height: "2px",
                      borderRadius: "2px",
                      background: index === currentSlide ? controlColors.dotActive : controlColors.dotIdle,
                      transition: "all 0.3s ease",
                      cursor: "pointer",
                    }}
                    onClick={() => goToSlide(index)}
                    aria-label={`Go to slide ${index + 1}`}
                  />
                ))}
              </div>
            )}
            {/* Autoplay pause/play toggle — same subtle white treatment as the dots/
                arrows, visible on mobile too. Only shown when there is an autoplay
                loop to control. */}
            {autoPlay && slides.length > 1 && (
              <button
                type="button"
                className={activeTone === "light" ? "border-0 p-0 d-flex align-items-center justify-content-center hero-ctl-ink" : "border-0 p-0 d-flex align-items-center justify-content-center"}
                style={{
                  width: "20px",
                  height: "20px",
                  background: "transparent",
                  color: controlColors.control,
                  cursor: "pointer",
                  lineHeight: 1,
                  transition: "color 0.3s ease",
                }}
                onClick={() => setPaused((p) => !p)}
                aria-label={paused ? "Play slideshow" : "Pause slideshow"}
                aria-pressed={paused}
              >
                <i
                  className={`bi ${paused ? "bi-play-fill" : "bi-pause-fill"}`}
                  style={{ fontSize: "14px" }}
                />
              </button>
            )}
          </div>
        </div>

        {/* Right side: scroll indicator */}
        {showScrollIndicator && (
          <div className="d-flex flex-column align-items-end gap-1" style={{ paddingBottom: "2px" }}>
            <span style={{ fontSize: "10px", fontWeight: 600, letterSpacing: "0.2em", textTransform: "uppercase", color: controlColors.scrollLabel }}>
              Scroll
            </span>
            <div style={{ width: "60px", height: "2px", background: controlColors.scrollTrack, overflow: "hidden", borderRadius: "2px" }}>
              <div style={{
                width: "40%",
                height: "100%",
                background: "var(--bs-success, #22c55e)",
                animation: "hero-scroll-pulse 2.6s ease-in-out infinite",
              }} />
            </div>
          </div>
        )}
      </div>

      {/* Light slide only: a visible ink focus ring for the dots / pause button. */}
      {activeTone === "light" && (
        <style>{`.hero-ctl-ink:focus-visible { outline: 2px solid ${HERO_LIGHT_INK.strong}; outline-offset: 4px; }`}</style>
      )}

      {/* Scroll indicator keyframes — injected once */}
      {showScrollIndicator && (
        <style>{`
          @keyframes hero-scroll-pulse {
            0%   { transform: translateX(-100%); }
            100% { transform: translateX(350%); }
          }
        `}</style>
      )}

      {/* Stats strip — frosted bar at bottom of every slide */}
      {statsStrip?.enabled && statsStrip.items.length > 0 && (
        <div
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 25,
            background: "rgba(0,0,0,0.55)",
            backdropFilter: "blur(8px)",
            WebkitBackdropFilter: "blur(8px)",
            borderTop: "1px solid rgba(255,255,255,0.15)",
            padding: "8px 24px",
            display: "flex",
            justifyContent: "space-around",
            alignItems: "center",
          }}
        >
          {statsStrip.items.map((item, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <i className={item.icon} style={{ color: "var(--bs-success, #22c55e)", fontSize: "14px" }} />
              <span style={{ fontSize: "12px", color: "rgba(255,255,255,0.85)", fontWeight: 500, whiteSpace: "nowrap" }}>
                {item.text}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Slide tabs (optional, default off) — full-width bar along the bottom, in place of the dots. */}
      {tabsOn && (
        <HeroSlideTabs
          labels={slides.map((s, i) => resolveTabLabel(s, i))}
          current={currentSlide}
          onSelect={goToSlide}
          palette={resolveHeroTabsPalette(activeTone)}
          accent={resolveHeroTabsAccent(tabsAccentColor)}
          running={!!autoPlay && !paused && !forcePaused}
          durationMs={autoPlayInterval}
          narrow={isMobile}
        />
      )}
    </div>
  );
}
