"use client";

import * as React from "react";
import { useEffect, useLayoutEffect, useRef, useState, useCallback, useId, useMemo } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import type { FlexibleSection, FlexibleElement, FlexibleAnimationType } from "@/types/section";
import type { AnimBgConfig } from "@/lib/anim-bg/types";
import { DEFAULT_ANIM_BG_CONFIG } from "@/lib/anim-bg/defaults";
import { designerBlockToElement } from "@/lib/flexible/legacy-to-designer";
import { partitionReflowBlocks } from "@/lib/flexible/reflow-backdrop";
import { VOLT_SLOT_KEYS, slotPropKey } from "../../public/volt-slots-rules.js";
import { resolvePackageTokens, type PackageLike } from "@/lib/packages/tokens";
import { animate } from "animejs";
import { createEntranceObserver, isEntranceVisible } from "@/lib/entrance-observer";
import { sumPxLengths } from "@/lib/css-px";
// Shared heading/paragraph/button style + free-canvas position formula — the single
// source of truth also consumed by public/flexible-designer.html (see that file's
// <script src="/flexible-render-rules.js"> and this module's own doc comment for why
// it exists). Plain JS + hand-written flexible-render-rules.d.ts alongside it.
import { computeSubElementStyle, computeSubElementPosition, resolveBlockZIndex, computeMultiBgLayers, resolveBgPositionCss, resolveBackgroundPosForBreakpoint, resolveBgOverrideForBreakpoint, resolveBgZoomLayer, buildGradientCss, resolveLiveBackgroundBundle, computeStageFit, collectFontRequests, ensureGoogleFontLinks, FRAME_GUIDE_NAV, resolveVoltFullBleed } from "../../public/flexible-render-rules.js";
import type { BgBundle, BackgroundByBreakpoint, GradientConfig } from "../../public/flexible-render-rules.js";
// Per-breakpoint independent layouts (2026-09-11) — shared shape-normalization/variant-
// selection module (Task 1 of this feature). Companion to flexible-render-rules.js above;
// see that file's own doc comment for the full designerData shape contract.
import { resolveVariants, pickBreakpointForWidth, pickLiveVariant, isVariantAuthored, usesReflowLayout } from "../../public/flexible-breakpoint-rules.js";
import type { UndesignedBreakpointMode } from "../../public/flexible-breakpoint-rules.js";

const AnimBgRenderer    = dynamic(() => import("./AnimBgRenderer"), { ssr: false });
const ScrollStageWrapper = dynamic(() => import("./scroll-stage/ScrollStageWrapper"), { ssr: false });
const CoverageMapEmbed   = dynamic(() => import("@/components/coverage/CoverageMapEmbed"), { ssr: false });
const ProjectsGallery    = dynamic(() => import("@/components/sections/ProjectsGallery"), { ssr: false });
const VoltBlock                = dynamic(() => import("@/components/sections/VoltBlock"), { ssr: false });
const InteractiveProductCard   = dynamic(() => import("@/components/sections/blocks/InteractiveProductCard"), { ssr: false });
const ScrollStoryBlock         = dynamic(() => import("@/components/sections/blocks/ScrollStoryBlock"), { ssr: false });
const EditorialBlock           = dynamic(() => import("@/components/sections/blocks/EditorialBlock"), { ssr: false });
const PricingTabsBlock         = dynamic(() => import("@/components/sections/blocks/PricingTabsBlock"), { ssr: false });
const GalleryCtaBlock          = dynamic(() => import("@/components/sections/blocks/GalleryCtaBlock"), { ssr: false });
const PackagesBlock            = dynamic(() => import("@/components/sections/blocks/PackagesBlock"), { ssr: false });
const CardTabsBlock             = dynamic(() => import("@/components/sections/blocks/CardTabsBlock"), { ssr: false });
const ProductGridBlock         = dynamic(() => import("@/components/sections/blocks/ProductGridBlock"), { ssr: false });
const TemplateBlock            = dynamic(() => import("@/components/sections/blocks/TemplateBlock"), { ssr: false });

/** Shape returned by GET /api/templates/[id]/content — see that route's own
 *  doc comment for why it's a separate public surface from the admin-only
 *  GET /api/templates. */
interface TemplateLibContent {
  customHtml: string;
  customCss: string;
  mediaSlots: Record<string, string>;
}
/** Module-level, not per-component-instance — multiple "template" blocks
 *  (even across different sections on the same page) commonly link the same
 *  library template, so this avoids a redundant fetch per instance. Cleared
 *  only by a full page reload, which is fine: picking up a library edit made
 *  DURING the current page view isn't a requirement this is solving, only
 *  "don't render a stale snapshot from whenever this section was last saved." */
const templateContentCache = new Map<string, TemplateLibContent>();

interface FlexibleSectionRendererProps {
  section: FlexibleSection;
}

/** Sanitize a URL for use inside CSS url() — only allows safe patterns */
const safeUrl = (url: string) => /^(https?:\/\/|\/)[^"')]*$/.test(url) ? url : "";

// The two <html> inline custom properties that move the navbar's bottom edge. The
// MutationObservers watching <html style> compare this key so unrelated style writes are ignored.
const htmlNavStyleKey = () => {
  const s = document.documentElement.style;
  return s.getPropertyValue("--navbar-height") + "|" + s.getPropertyValue("--site-notice-offset");
};

/** Convert hex color + opacity (0-100) to rgba string — used for block/sub-element transparent backgrounds */
function applyBgOpacity(hex: string, opacity: number): string {
  if (!hex || hex === "transparent" || opacity >= 100) return hex || "transparent";
  const full = hex.replace("#", "").replace(/^(.)(.)(.)$/, "$1$1$2$2$3$3");
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${opacity / 100})`;
}

/** Inline styles injected once for hover/animation effects */
const FLEXIBLE_CSS = `
  .flexible-card {
    transition: transform 0.3s cubic-bezier(0.4,0,0.2,1), box-shadow 0.3s cubic-bezier(0.4,0,0.2,1);
    will-change: transform;
  }
  .flexible-card:hover {
    transform: translateY(-6px);
    box-shadow: 0 20px 50px rgba(0,0,0,0.25) !important;
  }
  .flexible-card.card-glass {
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
  }
  .flexible-card.card-glow:hover {
    box-shadow: 0 0 30px var(--card-glow-color, rgba(9,105,218,0.5)) !important;
  }
  .flexible-stats {
    transition: transform 0.3s ease;
  }
  .flexible-stats:hover { transform: scale(1.05); }
  .flexible-element-button a {
    transition: transform 0.2s ease, box-shadow 0.2s ease;
  }
  .flexible-element-button a:hover {
    transform: translateY(-2px);
    box-shadow: 0 8px 20px rgba(0,0,0,0.2);
  }
  @keyframes flex-pulse-glow {
    0%, 100% { box-shadow: 0 0 12px var(--glow-color, #0969da); }
    50%       { box-shadow: 0 0 32px var(--glow-color, #0969da), 0 0 60px var(--glow-color, #0969da); }
  }
  .flexible-card.card-pulse-glow { animation: flex-pulse-glow 2.5s ease-in-out infinite; }
  @keyframes flex-rgb-glow {
    0%   { box-shadow: 0 0 16px #ff0000, 0 0 32px #ff000066; }
    16%  { box-shadow: 0 0 16px #ff8800, 0 0 32px #ff880066; }
    33%  { box-shadow: 0 0 16px #ffff00, 0 0 32px #ffff0066; }
    50%  { box-shadow: 0 0 16px #00ff00, 0 0 32px #00ff0066; }
    66%  { box-shadow: 0 0 16px #0088ff, 0 0 32px #0088ff66; }
    83%  { box-shadow: 0 0 16px #8800ff, 0 0 32px #8800ff66; }
    100% { box-shadow: 0 0 16px #ff0000, 0 0 32px #ff000066; }
  }
  .flexible-card.card-rgb { animation: flex-rgb-glow 3s linear infinite; }
  @keyframes flex-shimmer {
    0%   { background-position: -200% center; }
    100% { background-position:  200% center; }
  }
  .flexible-card.card-shimmer::before {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.18) 50%, transparent 100%);
    background-size: 200% 100%;
    animation: flex-shimmer 2.5s linear infinite;
    border-radius: inherit;
    pointer-events: none;
  }
  .flex-banner-float-left  { float: left;  margin-right: 24px; margin-bottom: 16px; }
  .flex-banner-float-right { float: right; margin-left:  24px; margin-bottom: 16px; }

  /* ── Designer block scroll animations ───────────────────────────────── */
  .flex-block-hidden { opacity: 0 !important; }
  @keyframes flex-ba-fadeIn    { from{opacity:0}                                           to{opacity:1} }
  @keyframes flex-ba-slideUp   { from{opacity:0;transform:translateY(48px)}                to{opacity:1;transform:none} }
  @keyframes flex-ba-slideDown { from{opacity:0;transform:translateY(-48px)}               to{opacity:1;transform:none} }
  @keyframes flex-ba-slideInLeft  { from{opacity:0;transform:translateX(-60px)}            to{opacity:1;transform:none} }
  @keyframes flex-ba-slideInRight { from{opacity:0;transform:translateX(60px)}             to{opacity:1;transform:none} }
  @keyframes flex-ba-scaleIn   { from{opacity:0;transform:scale(0.75)}                     to{opacity:1;transform:none} }
  @keyframes flex-ba-zoomIn    { from{opacity:0;transform:scale(1.18)}                     to{opacity:1;transform:none} }
  @keyframes flex-ba-flipInX   { from{opacity:0;transform:perspective(800px) rotateX(-80deg)} to{opacity:1;transform:perspective(800px) rotateX(0)} }
  @keyframes flex-ba-flipInY   { from{opacity:0;transform:perspective(800px) rotateY(-80deg)} to{opacity:1;transform:perspective(800px) rotateY(0)} }
  @keyframes flex-ba-bounceIn  { 0%{opacity:0;transform:scale(0.3)} 55%{opacity:1;transform:scale(1.08)} 80%{transform:scale(0.96)} 100%{transform:scale(1)} }
  @keyframes flex-ba-rotateIn  { from{opacity:0;transform:rotate(-180deg) scale(0.5)}      to{opacity:1;transform:none} }
  .flex-ba-fadeIn     { animation: flex-ba-fadeIn     0.65s cubic-bezier(0.16,1,0.3,1) both; }
  .flex-ba-slideUp    { animation: flex-ba-slideUp    0.65s cubic-bezier(0.16,1,0.3,1) both; }
  .flex-ba-slideDown  { animation: flex-ba-slideDown  0.65s cubic-bezier(0.16,1,0.3,1) both; }
  .flex-ba-slideInLeft    { animation: flex-ba-slideInLeft  0.65s cubic-bezier(0.16,1,0.3,1) both; }
  .flex-ba-slideInRight   { animation: flex-ba-slideInRight 0.65s cubic-bezier(0.16,1,0.3,1) both; }
  .flex-ba-scaleIn    { animation: flex-ba-scaleIn    0.55s cubic-bezier(0.34,1.56,0.64,1) both; }
  .flex-ba-zoomIn     { animation: flex-ba-zoomIn     0.55s cubic-bezier(0.16,1,0.3,1) both; }
  .flex-ba-flipInX    { animation: flex-ba-flipInX    0.7s  cubic-bezier(0.16,1,0.3,1) both; }
  .flex-ba-flipInY    { animation: flex-ba-flipInY    0.7s  cubic-bezier(0.16,1,0.3,1) both; }
  .flex-ba-bounceIn   { animation: flex-ba-bounceIn   0.8s  cubic-bezier(0.36,0.07,0.19,0.97) both; }
  .flex-ba-rotateIn   { animation: flex-ba-rotateIn   0.7s  cubic-bezier(0.16,1,0.3,1) both; }

  /* ── Designer block visual effects ──────────────────────────────────── */
  .db-effect-glow       { box-shadow: 0 0 20px var(--db-glow-color, rgba(9,105,218,0.5)); transition: box-shadow 0.3s ease, transform 0.3s ease; }
  .db-effect-glow:hover { box-shadow: 0 0 40px var(--db-glow-color, rgba(9,105,218,0.75)), 0 8px 32px rgba(0,0,0,0.15) !important; }
  @keyframes db-pulse-glow { 0%,100%{ box-shadow:0 0 14px var(--db-glow-color,#0969da); } 50%{ box-shadow:0 0 36px var(--db-glow-color,#0969da),0 0 64px var(--db-glow-color,#0969da); } }
  .db-effect-pulse-glow { animation: db-pulse-glow 2.5s ease-in-out infinite; }
  @keyframes db-rgb { 0%{box-shadow:0 0 18px #ff0000} 16%{box-shadow:0 0 18px #ff8800} 33%{box-shadow:0 0 18px #ffff00} 50%{box-shadow:0 0 18px #00ff00} 66%{box-shadow:0 0 18px #0088ff} 83%{box-shadow:0 0 18px #8800ff} 100%{box-shadow:0 0 18px #ff0000} }
  .db-effect-rgb { animation: db-rgb 3s linear infinite; }
  .db-effect-shimmer::after { content:''; position:absolute; inset:0; pointer-events:none; border-radius:inherit; background:linear-gradient(90deg,transparent 0%,rgba(255,255,255,0.22) 50%,transparent 100%); background-size:200% 100%; animation:flex-shimmer 2.5s linear infinite; }

  /* ── Box shadow presets ──────────────────────────────────────────────── */
  .db-shadow-sm   { box-shadow: 0 2px 8px rgba(0,0,0,0.1); }
  .db-shadow-md   { box-shadow: 0 4px 18px rgba(0,0,0,0.14); }
  .db-shadow-lg   { box-shadow: 0 8px 32px rgba(0,0,0,0.2); }
  .db-shadow-xl   { box-shadow: 0 16px 60px rgba(0,0,0,0.28); }
  .db-shadow-glow { box-shadow: 0 0 32px var(--db-glow-color, rgba(9,105,218,0.45)); }

  /* ── Mosaic grid layout ─────────────────────────────────────────────── */
  .flex-mosaic-grid {
    display: grid;
    grid-template-columns: repeat(12, 1fr);
    width: 100%;
  }
  @media (max-width: 767px) {
    .flex-mosaic-grid > * { grid-column: 1 / -1 !important; grid-row: auto !important; }
  }

  /* ── Section header variants ────────────────────────────────────────── */
  .flex-section-header-split {
    display: flex;
    align-items: flex-end;
    gap: 40px;
  }
  .flex-section-header-split .fsh-heading { flex: 0 0 60%; }
  .flex-section-header-split .fsh-lead    { flex: 1 1 40%; padding-bottom: 4px; }
  @media (max-width: 767px) {
    .flex-section-header-split { flex-direction: column; gap: 16px; }
    .flex-section-header-split .fsh-heading,
    .flex-section-header-split .fsh-lead { flex: 1 1 auto; width: 100%; }
  }

  /* ── Section footer row ─────────────────────────────────────────────── */
  .flex-section-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding-top: 20px;
    border-top: 1px solid var(--cms-line, rgba(255,255,255,0.1));
    margin-top: 20px;
    font-size: 13px;
    opacity: 0.65;
  }
  .flex-section-footer em { font-style: normal; color: var(--bs-success, #22c55e); }
  .flex-section-footer-btn {
    white-space: nowrap;
    background: none;
    border: 1px solid currentColor;
    border-radius: 4px;
    padding: 6px 14px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-decoration: none;
    color: inherit;
    transition: opacity 0.2s;
  }
  .flex-section-footer-btn:hover { opacity: 0.7; }

  /* ── Numbered steps block ───────────────────────────────────────────── */
  .flex-steps-block { display: flex; flex-direction: column; }
  .flex-step-row {
    display: grid;
    align-items: start;
    padding: 20px 0;
  }
  .flex-step-number {
    font-size: clamp(48px, 6vw, 64px);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.04em;
    line-height: 1;
    color: var(--bs-success, #22c55e);
  }

  /* ── Sonic "service row" variant (steps with tag + chips) ───────────────── */
  .flex-step-row--rich {
    grid-template-columns: 96px minmax(0, 1.05fr) minmax(0, 1.25fr);
    gap: 32px;
    padding: 36px 0;
    position: relative;
  }
  .flex-step-row--rich .flex-step-number {
    font-family: var(--theme-font-display, 'Archivo Black'), sans-serif;
    font-size: clamp(38px, 4.4vw, 64px);
    color: transparent;
    -webkit-text-stroke: 1.4px rgba(255,255,255,0.22);
    transition: -webkit-text-stroke-color 0.45s ease, color 0.45s ease;
  }
  .flex-step-row--rich:hover .flex-step-number {
    -webkit-text-stroke-color: var(--theme-red, #E31E24);
    color: rgba(227,30,36,0.10);
  }
  .flex-step-row--rich .flex-step-heading {
    margin: 0 0 10px;
    font-family: var(--theme-font-display, 'Archivo Black'), sans-serif;
    font-size: clamp(20px, 2.4vw, 32px);
    line-height: 1.04;
    letter-spacing: -0.01em;
  }
  .flex-step-tag {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 9px;
    font-family: var(--theme-font-mono, 'JetBrains Mono'), monospace;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--theme-red, #E31E24);
  }
  .flex-step-tag::before {
    content: "";
    width: 18px; height: 2px;
    background: var(--theme-red, #E31E24);
    display: inline-block;
  }
  .flex-step-desc { margin: 0 0 16px; opacity: 0.72; font-size: 15px; line-height: 1.6; }
  .flex-step-chips { display: flex; flex-wrap: wrap; gap: 8px; }
  .flex-step-chip {
    font-size: 12px;
    padding: 7px 13px;
    border-radius: 999px;
    border: 1px solid var(--theme-card-border, rgba(255,255,255,0.12));
    background: var(--theme-card-bg, rgba(255,255,255,0.03));
    opacity: 0.9;
  }
  .flex-step-row--rich::after {
    content: "";
    position: absolute;
    left: 0; bottom: -1px;
    height: 2px; width: 0;
    background: linear-gradient(90deg, var(--theme-red, #E31E24), transparent);
    transition: width 0.55s ease;
  }
  .flex-step-row--rich:hover::after { width: 62%; }
  @media (max-width: 768px) {
    .flex-step-row--rich { grid-template-columns: 56px 1fr; gap: 18px; padding: 26px 0; }
    .flex-step-row--rich .flex-step-side { grid-column: 1 / -1; }
  }

  /* ── Numbered card (ghost outline number + hover) ───────────────────────── */
  .flex-card-default { transition: background 0.3s ease; height: 100%; }
  .flex-card-number {
    font-family: var(--theme-font-display, 'Archivo Black'), sans-serif;
    font-size: clamp(38px, 4vw, 58px);
    line-height: 1;
    color: transparent;
    -webkit-text-stroke: 1.3px rgba(255,255,255,0.18);
    margin-bottom: 20px;
    transition: -webkit-text-stroke-color 0.4s ease, color 0.4s ease;
  }
  .flex-card-numbered:hover .flex-card-number {
    -webkit-text-stroke-color: var(--theme-red, #E31E24);
    color: rgba(227,30,36,0.09);
  }
  .flex-card-heading {
    font-family: var(--theme-font-display, 'Archivo Black'), sans-serif;
    letter-spacing: -0.01em;
  }

  /* ── Photo strip block ──────────────────────────────────────────────── */
  .flex-photo-strip {
    display: grid;
    width: 100%;
    overflow: hidden;
  }
  .flex-photo-strip-cell {
    background-size: cover;
    background-position: center;
    transition: filter 0.3s ease;
  }
  .flex-photo-strip-cell.hover-brightness:hover { filter: brightness(1); }

  /* ── Photo-card block — full-bleed image card with slide-up hover panel ─ */
  .photo-card-block { cursor: pointer; }
  .photo-card-bg {
    position: absolute; inset: 0;
    width: 100%; height: 100%; object-fit: cover; object-position: center;
    filter: brightness(0.7);
    transition: filter 0.45s ease, transform 0.5s ease;
    will-change: transform, filter;
  }
  .photo-card-block:hover .photo-card-bg {
    filter: brightness(1.05);
    transform: scale(1.04);
  }
  .photo-card-static {
    position: absolute; bottom: 0; left: 0; right: 0;
    padding: 20px 22px; z-index: 1;
    transition: opacity 0.3s ease;
  }
  .photo-card-block:hover .photo-card-static { opacity: 0; }
  .photo-card-hover {
    position: absolute; bottom: 0; left: 0; right: 0;
    padding: 24px 22px; z-index: 2;
    transform: translateY(100%);
    transition: transform 0.45s cubic-bezier(0.33, 1, 0.68, 1);
  }
  .photo-card-block:hover .photo-card-hover { transform: translateY(0); }

  /* ── Marquee / animated stat strip ──────────────────────────────────────── */
  .flex-marquee {
    position: relative; overflow: hidden; width: 100%;
    border-top: 1px solid var(--cms-line, rgba(255,255,255,0.10));
    border-bottom: 1px solid var(--cms-line, rgba(255,255,255,0.10));
    padding: 18px 0;
  }
  .flex-marquee-track {
    display: flex; width: max-content; white-space: nowrap;
    animation-name: flex-marquee-scroll;
    animation-timing-function: linear;
    animation-iteration-count: infinite;
    will-change: transform;
  }
  .flex-marquee:hover .flex-marquee-track.pause { animation-play-state: paused; }
  @keyframes flex-marquee-scroll { from { transform: translateX(0); } to { transform: translateX(-50%); } }
  @media (prefers-reduced-motion: reduce) { .flex-marquee-track { animation: none; } }
  .flex-marquee-item {
    display: inline-flex; align-items: center; gap: 28px; padding: 0 28px;
    font-family: var(--theme-font-display, 'Archivo Black'), sans-serif;
    text-transform: uppercase; font-size: 15px; letter-spacing: 0.05em;
    color: var(--section-muted, rgba(255,255,255,0.6));
  }
  .flex-marquee-item--stat {
    flex-direction: row; align-items: baseline; gap: 10px; text-transform: none;
  }
  .flex-marquee-item--stat .mq-v {
    font-family: var(--theme-font-display, 'Archivo Black'), sans-serif;
    font-size: clamp(22px, 2.4vw, 34px); line-height: 1; color: var(--section-text, #fff);
  }
  .flex-marquee-item--stat .mq-l {
    font-family: var(--theme-font-mono, 'JetBrains Mono'), monospace;
    font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase;
  }
  .flex-marquee-sep { color: var(--theme-red, #E31E24); font-size: 11px; }
`;

/** Mosaic size preset → [colSpan, rowSpan] */
const MOSAIC_PRESETS: Record<string, [number, number]> = {
  "s-lg":   [6, 2],
  "s-md":   [4, 2],
  "s-sm":   [4, 1],
  "s-tall": [4, 2],
  "s-wide": [8, 1],
  "s-mid":  [6, 1],
};

/** Module-level flag so FLEXIBLE_CSS is only injected into <head> once per page load. */
let styleInjected = false;

/**
 * Fixed design-box height (px) for NEW free-mode sections — the vertical half of the
 * 1440×DESIGN_H cover plate (mirrors flexible-designer.html's DESKTOP_CANVAS_W / DESIGN_H).
 * EXISTING sections keep their own saved `designerCanvasH`; this is only the fallback.
 */
const DESIGN_H = 900;

/**
 * Floor (px) for a resolved free-mode designer canvas dimension (designerCanvasW/H).
 * Guards against corrupted stored data — e.g. a stray `5` instead of `1440` — producing a
 * runaway scale() factor (containerWidth / cw) that stretches the background/content by
 * hundreds of times. 200 is far below any realistic authored canvas size (mobile designs
 * are ~320px+) but comfortably above corruption-scale garbage values. Does NOT change the
 * `|| fallback` behavior for a legitimately absent field — only clamps a present-but-absurd one.
 */
const MIN_FREE_CANVAS_DIM = 200;

/** Resolves a stored free-mode canvas dimension: absent/NaN/0 falls back, present values are floored. */
function resolveCanvasDim(raw: unknown, fallback: number): number {
  return Math.max(Number(raw) || fallback, MIN_FREE_CANVAS_DIM);
}

/*
 * Free-mode plate vs reflow: which one a section renders is decided by ONE shared function,
 * usesReflowLayout (public/flexible-breakpoint-rules.js) — an UNDESIGNED Tablet or Mobile (Desktop's
 * design shown as a fallback) is a single-column FreeReflowStack up to 991px; Desktop and every AUTHORED
 * variant render the scaled-stage plate. (History: reflow used to be < 992, was narrowed to < 768 on
 * 2026-09-11 when Tablet became an independently authored layout, and on 2026-09-25 the owner asked for the
 * undesigned tablet range to reflow again because the whole canvas shrunk to 0.53-0.69x read as unusable —
 * a pricing grid squeezed into a thumbnail. Authored Tablet layouts keep their own plate.)
 */

/**
 * Upper clamp on the free-mode MOBILE scaled-stage plate's scale factor (2026-09-23).
 *
 * pickBreakpointForWidth buckets every real width from 0 up to 767px as "mobile"
 * (flexible-breakpoint-rules.js), but the mobile plate is authored at a single fixed
 * canvas width (cw, conventionally 375 — see emptyVariantBlob()/resolveCanvasDim's
 * fallback). The reflow branch above only catches an UN-customized mobile (still
 * showing Desktop's fallback blob); a mobile breakpoint an admin HAS customized always
 * renders through this scaled-stage plate instead, same as desktop/tablet. Without a
 * clamp, `scale = sw / cw` at the top of a large phone/small-tablet width (e.g. 700-
 * 767px) computes ~1.87-2.05x — nearly double life-size — even though the two editor-
 * facing baselines an operator actually compares against never exceed true 100% for
 * mobile: the Designer canvas's getCanvasScale() hard-caps `fit` at 1
 * (flexible-designer.html), and the Preview modal's mobile iframe scale is
 * `Math.min(1, panelWidth / 375)` = 1 exactly (SectionLivePreview.tsx). 1.15 permits a
 * small amount of intentional "fill the extra width" growth (unlike the editor
 * previews, the live plate is expected to grow past 100% to fill wider real viewports —
 * that behavior is correct and unchanged for desktop/tablet, whose reference widths
 * only reach this ratio at genuinely ultra-wide screens) while preventing the
 * near-2x stretch a bucket spanning 0-767px against a 375px design otherwise produces.
 * Desktop/tablet plates are deliberately NOT clamped here — filling wider real
 * viewports beyond their own authored width is the intended "TRUE 1:1 PLATE" behavior
 * for those breakpoints, not a bug.
 */
const MOBILE_PLATE_MAX_SCALE = 1.15;

/**
 * Per-breakpoint independent layouts (2026-09-11) — resolves a raw `designerData` value
 * (string or object, legacy flat shape OR the new {variant:"per-breakpoint", desktop,
 * tablet, mobile} wrapper written by the Designer for free-mode sections — see
 * flexible-breakpoint-rules.js's own doc comment for the full shape contract) down to its
 * canonical DESKTOP blob.
 *
 * ASSUMPTIONS:
 * 1. `positionMode`/`layoutType`/`designerCanvasW`/`designerCanvasH`/top-level `blocks`-
 *    existence are section-level characteristics, identical across all 3 breakpoint
 *    variants by construction — buildJson() (flexible-designer.html) always snapshots the
 *    SAME `state.positionMode` into whichever variant is currently active, and grid/
 *    mosaic sections are NEVER wrapped in the per-breakpoint shape at all (Task 5 gates
 *    the wrapper to `positionMode === "free"` only). So "desktop" is always the correct
 *    stand-in for what every read below treated as "the whole designerData" before this
 *    feature existed.
 * 2. A legacy flat blob (no "variant" key — every section saved before this feature, and
 *    every grid/mosaic section forever) round-trips through resolveVariants() byte-
 *    identically: its own `.desktop` IS the object itself (see resolveVariants'
 *    Assumption 1). This function is therefore a provably safe no-op for every section
 *    that hasn't adopted per-breakpoint free-mode editing.
 *
 * FAILURE MODES:
 * - Without this normalization, every raw top-level read below (`d.positionMode`,
 *   `d.blocks`, `d.designerCanvasW`, etc.) silently sees `undefined` for a genuinely
 *   wrapped per-breakpoint payload (the wrapper's own top level has none of those keys —
 *   they live under `d.desktop.*`) — which is NOT a parse error (nothing throws), so nothing
 *   here would have caught it: `isFreeDesigner` computes false, the free-mode cover-plate
 *   never mounts, full-bleed volts silently vanish, and the outer section's 1:1 aspect-
 *   ratio height override silently falls back to the 1440×900 defaults. Confirmed directly
 *   against buildJson()'s actual serializeVariants() output shape while implementing Task 6
 *   of this feature — this is the reason this helper (and its call sites) exist.
 *
 * The per-BREAKPOINT selection (which variant's OWN blob actually renders for the current
 * viewport width) is a SEPARATE, later concern — handled inside DesignerBlocksRenderer's
 * own isFreeMode branch via a direct resolveVariants()/pickLiveVariant() call (only when the caller passes no resolved variant), not here.
 */
function resolveTopLevelDesignerData(raw: string | Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    return (resolveVariants(raw).desktop || null) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

/**
 * FlexibleSectionRenderer — top-level section component for the FLEXIBLE section type.
 *
 * Responsibilities:
 * - Inject shared CSS animations and card effects once into <head>
 * - Render an optional background image layer and optional animated background
 * - Render optional header/footer graphic overlays
 * - Delegate block rendering to DesignerBlocksRenderer (designer mockup format)
 *   or to GridLayout / AbsoluteLayout / PresetLayout (classic FlexibleElement format)
 */
export default function FlexibleSectionRenderer({ section }: FlexibleSectionRendererProps) {
  const { content, background, paddingTop, paddingBottom, paddingTopMobile, paddingBottomMobile } = section;
  // contentMode: "single" = 100vh snap section; "multi" = free-growing height
  const contentMode = section.contentMode || (content as any).contentMode || "single";
  const {
    layout = { type: "preset" as const, preset: "2-col-split" as const },
    elements = [],
    headerGraphic,
    footerGraphic,
    sectionHeading,
    sectionSubheading,
    sectionEyebrow,
    sectionLead,
    sectionHeaderVariant = "centered",
    sectionFooter,
  } = content as typeof content & {
    sectionHeading?: string;
    sectionSubheading?: string;
    sectionEyebrow?: string;
    sectionLead?: string;
    sectionHeaderVariant?: "centered" | "split";
    sectionFooter?: { leftText?: string; rightButton?: { label: string; href: string } };
  };
  const mosaicMode = (layout as any).layoutMode === "mosaic";
  // Designer data (mockup format) — used when elements array is empty
  const designerData = (content as any).designerData as string | Record<string, unknown> | null | undefined;

  // ── Free-mode section-height scoping (desktop only) ────────────────────────
  // The 1:1 free-mode section height override (below) must apply ONLY on desktop.
  // On mobile the FLEXIBLE section keeps its own CSS height model (height:auto +
  // min-height:100vh via !important, section reflows to a reading stack) untouched.
  // These mirror DesignerBlocksRenderer's own screenW/mounted so both agree on the
  // desktop/mobile boundary. Pre-mount is treated as desktop so SSR and the first
  // client paint render the same section style (no hydration mismatch).
  const [screenW, setScreenW] = useState(typeof window !== "undefined" ? window.innerWidth : 1440);
  useEffect(() => {
    const onResize = () => setScreenW(window.innerWidth);
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  // ── Free-mode cover-plate detection (Option C) ─────────────────────────────
  // A free-mode designer section is rendered as ONE cover plate: the bg image + all
  // blocks live inside a single fixed-px stage that is scaled to COVER the section box
  // (max(sectionW/1440, sectionH/ch)) — so the live crop equals the designer crop and text
  // stays registered over the image. Detected here so the parent can (a) skip the separate
  // section-level bg-image layer and (b) mount the plate as a section-level absolute layer.
  // Mirrors DesignerBlocksRenderer's own isFreeMode test; mosaic/empty are excluded.
  const isFreeDesigner = useMemo(() => {
    if (!designerData) return false;
    try {
      // Per-breakpoint independent layouts (2026-09-11): resolve to the canonical desktop
      // blob first — see resolveTopLevelDesignerData's own doc comment. Without this, a
      // genuinely per-breakpoint-wrapped free-mode section's top level has NO positionMode/
      // blocks at all (they live under d.desktop.*), so this would silently compute false
      // and the free-mode cover-plate below would never mount.
      const d = resolveTopLevelDesignerData(designerData);
      const free    = d?.positionMode === "free" || d?.layoutType === "free";
      const mosaic  = (d?.layout as { layoutMode?: string } | undefined)?.layoutMode === "mosaic" || d?.layoutType === "mosaic";
      const hasBlk  = Array.isArray(d?.blocks) && (d?.blocks as unknown[]).length > 0;
      return !!(free && !mosaic && hasBlk);
    } catch { return false; }
  }, [designerData]);

  // ── Per-breakpoint independent layouts (2026-09-11) — resolve ONCE, here ───────────────
  // Every parent-level decision below that depends on "which breakpoint's designerData
  // variant is actually live right now" — freePlateDesktop (section-height override +
  // bg-image-skip gate), freeCanvas's multiLimit, fullBleedVolts, and the lower-third
  // promotion split — reads off this SAME activeBreakpointKey/effectiveDesignerData/
  // isBreakpointFallback, computed once and passed down to the free-mode plate instance
  // of DesignerBlocksRenderer as props (see that component's own doc comment on them).
  //
  // FAILURE MODE THIS FIXES: an earlier version of this feature had the parent compute
  // freePlateDesktop from screenW alone, while DesignerBlocksRenderer's own isFreeMode
  // branch independently called resolveVariants()/pickActiveVariant() a SECOND time. For
  // a CUSTOMIZED Mobile variant (isFallback === false) at a mobile screenW, the parent's
  // screenW-only check said "not desktop, skip the plate" while the child's isFallback-
  // aware check said "customized variant, render the plate anyway" — two independently-
  // derived decisions reaching opposite conclusions about the SAME render. Symptoms: the
  // parent's own background-image layer rendered ALONGSIDE the plate's internal
  // background (doubled/overlapping), and the multi-mode aspect-ratio height override
  // never applied (parent thought the plate was inactive), clipping a multi-band Mobile
  // layout to a single 100vh screen. Root-caused and fixed 2026-09-11 — see
  // task-6-report.md's fix-up entry for the full trace.
  const activeBreakpointKey = pickBreakpointForWidth(mounted ? screenW : 1920);
  const resolvedDesignerVariants = useMemo(() => resolveVariants(designerData), [designerData]);
  // 2026-09-25: LIVE variant selection — pickLiveVariant, not the Designer's pickActiveVariant. A Tablet/
  // Mobile breakpoint counts as designed only if its variant has >= 1 block (isVariantAuthored): a variant
  // that merely EXISTS (the Designer persists an EMPTY one when the Tablet tab is clicked and saved) used to
  // render a blank plate. Undesigned breakpoints show the Desktop layout (scaled at 768-991, reflowed below
  // 768) unless the section opts into "show nothing" via content.undesignedBreakpoint === "none". This is a
  // read-time decision only: stored data and the Designer canvas stay fully isolated per breakpoint.
  // The live fallback (borrow Desktop's layout AND background, or show nothing) exists for FREE-mode Designer sections
  // only: grid / mosaic / element-based sections ("off") render exactly what they always did at every breakpoint,
  // and content.undesignedBreakpoint is ignored for them (the editor only offers the choice for free sections).
  const undesignedFallback: UndesignedBreakpointMode = !isFreeDesigner
    ? "off"
    : (content as { undesignedBreakpoint?: string }).undesignedBreakpoint === "none" ? "none" : "desktop";
  const { data: pickedDesignerData, isFallback: isBreakpointFallback, blank: isBreakpointBlank } =
    pickLiveVariant(resolvedDesignerVariants, activeBreakpointKey, undesignedFallback);
  const breakpointAuthored =
    activeBreakpointKey === "desktop" || isVariantAuthored(resolvedDesignerVariants[activeBreakpointKey]);
  // 2026-09-21 (SUPERSEDED — see docs/main-cms-sync-prompt.md): this used to be a
  // useMemo that additively self-healed a Tablet/Mobile variant by appending/unioning
  // in any block/sub-element present on Desktop but missing here. Removed per explicit
  // user decision — the live page now renders exactly what is stored for the resolved
  // breakpoint variant, no injection. A breakpoint that is missing content shows
  // exactly that; the admin syncs it manually in the Designer (per-block "Reset
  // Size/Position to Match Desktop") rather than relying on ambient healing here.
  const effectiveDesignerData = pickedDesignerData;

  // Dynamic Content Height Mode (contentMode === "dynamic") — how many 100vh "screens" this
  // section currently needs, computed live by DesignerBlocksRenderer from reported block
  // content heights and reported back up here so it can be applied to the actual <section>
  // DOM node (see the --dynamic-screens custom property below + globals.css
  // [data-content-mode="dynamic"]). Starts at 1 so SSR/first paint is never NaN/0vh.
  const [dynamicScreens, setDynamicScreens] = useState(1);

  // Full-bleed volt blocks (props.fullBleed) are lifted out of the in-grid flow and
  // drawn as section-level background layers BELOW the content wrapper (see the render
  // below + FullBleedVoltLayer). Parsed once here (guarded) so the layer can be a direct
  // child of <section> and cover it edge-to-edge; DesignerBlocksRenderer skips the same
  // blocks in-grid (isFullBleedVolt) so they render exactly once, behind the other blocks.
  const fullBleedVolts = useMemo<Array<{ id: number | string; props: Record<string, unknown> }>>(() => {
    if (!designerData) return [];
    // Per-breakpoint independent layouts (2026-09-11): reads the shared, already-resolved
    // effectiveDesignerData (whichever breakpoint variant is actually live right now — see
    // the resolution block above), NOT desktop-only. A full-bleed volt present only on a
    // Tablet/Mobile variant must still render as this section-level background layer once
    // that breakpoint is active; one present only on Desktop must stop rendering once a
    // DIFFERENT, customized breakpoint's own block list no longer includes it — matching
    // what DesignerBlocksRenderer's own in-grid isFullBleedVolt filter now excludes.
    return ((effectiveDesignerData?.blocks as Array<{ id: number | string; type?: string; props?: Record<string, unknown> }>) || [])
      .filter((b) => isFullBleedVolt(b))
      .map((b) => ({ id: b.id, props: (b.props || {}) as Record<string, unknown> }));
  }, [designerData, effectiveDesignerData]);

  // Scroll Stage config — only active when contentMode === "multi" and enabled
  const scrollStage = (content as any).scrollStage as import("./scroll-stage/types").ScrollStageConfig | undefined;
  const scrollStageActive = contentMode === "multi" && scrollStage?.enabled === true && (scrollStage.zones?.length ?? 0) > 0;
  // Free cover-plate is active only outside scroll-stage (scroll-stage owns its own layout).
  const freePlateActive = isFreeDesigner && !scrollStageActive;
  // The saved designer canvas dimensions for a free section — the EXACT cw×ch box the
  // designer authored at (designerCanvasW/H, same fallbacks as DesignerBlocksRenderer).
  // Used to drive the section's true-1:1 height via aspect-ratio (height = width·ch/cw).
  const freeCanvas = useMemo(() => {
    if (!freePlateActive || !designerData) return null;
    try {
      // cw/ch (2026-09-14 fix): must come from the ACTIVE breakpoint's OWN resolved
      // blob (effectiveDesignerData), not desktop's. The reasoning this comment used
      // to rely on — "every variant resolves to 1440 either way, because the Designer
      // canvas's real CSS width stayed pinned to DESKTOP_CANVAS_W even while previewing
      // Tablet/Mobile (shrunk via CSS transform, never actually resized)" — described a
      // real bug in flexible-designer.html's setDevicePreview()/getCanvasScale(): free-
      // mode Tablet/Mobile was a scaled-stage PREVIEW of Desktop's 1440px canvas, never
      // an independently-sized one, so every variant's saved designerCanvasW was in fact
      // always 1440 regardless of breakpoint. That is now fixed at the source (Designer
      // gives a freshly-customized Tablet/Mobile variant its own real canvas width —
      // 768/375 by default, not a clone of Desktop's 1440 — the moment it's first
      // customized), so a customized variant's designerCanvasW/H can now genuinely
      // diverge from Desktop's. Reading desktop's here instead of the active variant's
      // would size the section's true-1:1 aspect-ratio height off the WRONG box (e.g.
      // Desktop's 1440-wide ratio applied to a Tablet layout actually authored at
      // 768 wide) — exactly the multiLimit reasoning immediately below already
      // correctly avoids for the same reason.
      return {
        cw: resolveCanvasDim((effectiveDesignerData as any)?.designerCanvasW, 1440),
        ch: resolveCanvasDim((effectiveDesignerData as any)?.designerCanvasH, DESIGN_H),
        // multiLimit is a live, per-variant-editable slider (Task 3/4's
        // snapshotFlatStateAsVariant captures it independently per breakpoint), so it
        // genuinely CAN diverge between Desktop/Tablet/Mobile. Read it from the shared,
        // already-resolved effectiveDesignerData (whichever breakpoint variant is
        // actually live right now — see the resolution block above), NOT desktop's copy —
        // otherwise a Tablet/Mobile variant with its own multiLimit would get an
        // aspect-ratio override sized for Desktop's band count instead of its own.
        multiLimit: Number((effectiveDesignerData as any)?.multiLimit) || 1,
      };
    } catch { return null; }
  }, [freePlateActive, designerData, effectiveDesignerData]);
  // True only when the free-mode 1:1 section-height override should apply: free plate is
  // active, has valid canvas dimensions, AND is actually rendering the scaled-stage plate
  // right now (as opposed to FreeReflowStack). The third condition is NOT simply "desktop
  // width" any more — a CUSTOMIZED Mobile variant (isBreakpointFallback === false) also
  // renders via the plate at mobile widths (see DesignerBlocksRenderer's own reflow gate,
  // which this expression mirrors BY CONSTRUCTION: both read the same mounted/
  // activeBreakpointKey/isBreakpointFallback/screenW, computed once above, so they cannot
  // disagree the way two independent computations previously could — see this file's
  // "resolve ONCE, here" comment above for the bug this fixes). Pre-mount counts as
  // desktop (SSR-safe, no hydration flip) via activeBreakpointKey's own pre-mount default.
  const plateIsReflowedNotRendered = mounted && usesReflowLayout(activeBreakpointKey, isBreakpointFallback);
  const freePlateDesktop = freePlateActive && !plateIsReflowedNotRendered && !!freeCanvas;
  // Tracks the current scroll stage zone so content column shows only the active zone's blocks
  const [scrollStageZone, setScrollStageZone] = useState(0);

  // Animated background config from content.animBg
  const animBg: AnimBgConfig = (content as any).animBg || DEFAULT_ANIM_BG_CONFIG;

  // Decorative watermark (oversized faded number/word, top-right) — content.watermark
  const watermarkText = ((content as any).watermark as string | undefined)?.trim() || "";
  // Diagonal slab — clip the section at an angle top & bottom — content.diagonalSlab
  const diagonalSlab = (content as any).diagonalSlab === true;

  // Section ref passed to AnimBgRenderer for IntersectionObserver
  const sectionRef = useRef<HTMLElement>(null);

  // Background image fields stored directly on section (not inside content).
  // 2026-09-22: these are now ONLY the pre-per-breakpoint LEGACY flat values —
  // used exclusively to assemble legacyBgBundle below (Desktop's migration
  // fallback). Every actual consumer further down this component reads the
  // per-breakpoint-RESOLVED bgImageUrl/bgImageSize/bgImageRepeat/bgImageOpacity
  // (same identifiers, deliberately shadowed once resolvedBg is computed —
  // see that block's own comment) so no downstream render site needed to
  // change. bgImagePosition is NOT part of the per-breakpoint background
  // bundle (crop position is already its own independent per-breakpoint
  // concern — resolvedBackgroundPos/effectiveBgImagePosition below), so it
  // keeps its original name and is read directly throughout.
  const legacyBgImageUrl      = (section as any).bgImageUrl      as string | undefined;
  const legacyBgImageSize     = (section as any).bgImageSize     as string | undefined;
  const bgImagePosition = (section as any).bgImagePosition as string | undefined;
  const legacyBgImageRepeat   = (section as any).bgImageRepeat   as string | undefined;
  const legacyBgImageOpacity  = (section as any).bgImageOpacity  as number | undefined;
  // Drag-to-reposition anchor for the section's OWN background image (2026-09-21,
  // made independent per breakpoint later the same day — see
  // resolveBackgroundPosForBreakpoint's doc comment in flexible-render-rules.js and
  // docs/main-cms-sync-prompt.md for the full history) — 0-100 percentages, content
  // JSONB (see FlexibleSectionEditorModal.tsx's matching backgroundPos state
  // declaration for why not a schema column). Extends the block-level "Reposition
  // Background" feature's convention (bgImageX/Y on a 'hero' block, imagePosX/Y on an
  // 'image' block, both already resolved via resolveBgPositionCss elsewhere in this
  // file) to the section's own background.
  //
  // content.backgroundPos = { desktop, tablet, mobile } — each entry an explicit
  // {x,y} override or null ("not customized for this breakpoint yet"). Resolved for
  // the ACTUAL rendering breakpoint via the shared resolveBackgroundPosForBreakpoint()
  // picker (never hand-rolled here — ONE SYSTEM PER CONCERN, CLAUDE.md), using
  // activeBreakpointKey — the SAME already-resolved breakpoint (pickBreakpointForWidth
  // over screenW, computed once above) every other per-breakpoint decision in this
  // component reads, so this can never disagree with them about which breakpoint is
  // "active" right now. legacyX/legacyY (the pre-per-breakpoint flat fields) are kept
  // as the final fallback layer so a section saved before this feature existed (no
  // backgroundPos key at all) renders BYTE-IDENTICAL at every breakpoint — computed
  // ONCE here and fed into every section-bg render site below (the non-plate div, and
  // the free-mode cover-plate's bgImage.position) so they can never disagree.
  const backgroundPos = (content as any).backgroundPos as
    | { desktop: { x: number; y: number } | null; tablet: { x: number; y: number } | null; mobile: { x: number; y: number } | null }
    | undefined;
  const legacyBackgroundPosX = (content as any).backgroundPosX as number | undefined;
  const legacyBackgroundPosY = (content as any).backgroundPosY as number | undefined;
  const resolvedBackgroundPos = resolveBackgroundPosForBreakpoint(
    backgroundPos ?? null,
    activeBreakpointKey,
    legacyBackgroundPosX ?? null,
    legacyBackgroundPosY ?? null
  );
  const effectiveBgImagePosition =
    resolvedBackgroundPos.x != null && resolvedBackgroundPos.y != null
      ? resolveBgPositionCss(resolvedBackgroundPos.x, resolvedBackgroundPos.y)
      : bgImagePosition;
  // Phase 2 (2026-10-01) of this feature — manufactured pan-zoom child layer,
  // independent of the image's native aspect ratio. null (zoom absent/<=100,
  // i.e. every section saved before this phase) means "render the plain
  // single-layer background above exactly as before" — see
  // resolveBgZoomLayer's own doc comment in flexible-render-rules.js for the
  // full geometry + backward-compat contract. Resolved ONCE here (same
  // pattern as effectiveBgImagePosition above) and fed into every section-bg
  // render site below so they can never disagree.
  const effectiveBgZoomLayer = resolveBgZoomLayer(
    resolvedBackgroundPos.x,
    resolvedBackgroundPos.y,
    resolvedBackgroundPos.zoom
  );
  // "Repeat per section" (opt-in, default false — free+multi/dynamic sections only).
  // Unlike its bgImage* siblings above (real Section columns), this one is NOT a
  // schema column — it round-trips inside `content` JSONB, the same pattern already
  // established for bgMaskEnabled/backgroundVoltId just below (no migration for a
  // first-cut, deliberately scoped feature — see FlexibleSectionEditorModal.tsx's
  // matching content.bgMultiRepeat read/write for the editable Background-tab toggle).
  const bgMultiRepeat  = (content as any).bgMultiRepeat === true;

  // ── Per-breakpoint background bundle (2026-09-22) ───────────────────────────
  // Full background CONFIGURATION — type, solid colour, gradient (Linear or
  // Radial), and image sizing/repeat/opacity — is independently set per
  // Desktop/Tablet/Mobile with NO inheritance between breakpoints. Setting
  // Desktop's background never populates Tablet's/Mobile's; an unconfigured
  // Tablet/Mobile deliberately does NOT show Desktop's background (see
  // feedback_breakpoint-canvases-fully-isolated memory — this supersedes the
  // inherit-from-Desktop design backgroundPos above still uses, which stays
  // as-is: crop POSITION and background CONFIGURATION are two different
  // features with two different, deliberately different, resolution rules).
  // (The ONE exception, live page only and never written back: a breakpoint that
  // was never designed is showing the Desktop layout, so it shows Desktop's
  // background too — see resolveLiveBackgroundBundle below.)
  // Resolved through the SAME shared resolver FlexibleSectionEditorModal.tsx's
  // own live preview uses (ONE SYSTEM PER CONCERN, CLAUDE.md), keyed off the
  // SAME activeBreakpointKey every other per-breakpoint decision in this
  // component already reads (resolved once, above).
  const backgroundByBreakpoint = (content as any).backgroundByBreakpoint as
    | Partial<BackgroundByBreakpoint>
    | undefined;
  const legacyGradientCfg = (content as any).gradient as GradientConfig | undefined;
  // legacyBgBundle mirrors this section's pre-feature FLAT fields — used ONLY
  // as Desktop's fallback when backgroundByBreakpoint.desktop is absent (a
  // section saved before this feature exists), so Desktop renders BYTE-
  // IDENTICAL to before. Never used for tablet/mobile (see
  // resolveBackgroundBundleForBreakpoint's own contract).
  const legacyBgBundle: BgBundle = {
    backgroundType: legacyGradientCfg?.enabled ? "gradient" : "solid",
    background: background || "white",
    gradient: legacyGradientCfg?.enabled ? legacyGradientCfg : undefined,
    bgImageUrl: legacyBgImageUrl || "",
    bgImageSize: legacyBgImageSize || "cover",
    bgImageRepeat: legacyBgImageRepeat || "no-repeat",
    bgImageOpacity: legacyBgImageOpacity ?? 100,
  };
  // 2026-09-25: resolveLiveBackgroundBundle wraps that same isolation resolver with the ONE thing only the live
  // page may do — when the visitor is shown the DESKTOP layout because this breakpoint was never designed
  // (breakpointAuthored false, default fallback), also show the background that layout was designed against.
  // Without it, commit 45f0880 rendered every legacy desktop-only section with NO background below 992px
  // (white section, white text). An AUTHORED breakpoint keeps strict isolation (never inherits Desktop's).
  const resolvedBg = resolveLiveBackgroundBundle(
    backgroundByBreakpoint ?? null,
    activeBreakpointKey,
    legacyBgBundle,
    breakpointAuthored,
    undesignedFallback
  );
  // Shadow the flat per-image field names with THIS breakpoint's resolved
  // values — every existing consumer below (the direct bg-image layer, the
  // free-mode plate's `bgImage` prop, and therefore computeMultiBgLayers,
  // which only ever sees them via that prop) already reads these exact
  // identifiers, so resolving them once here is enough; no call site further
  // down needed its own breakpoint-awareness added.
  const bgImageUrl     = resolvedBg.bgImageUrl || undefined;
  const bgImageSize    = resolvedBg.bgImageSize;
  const bgImageRepeat  = resolvedBg.bgImageRepeat;
  const bgImageOpacity = resolvedBg.bgImageOpacity;

  // ── Background Override (generic renderer capability) ──────────────────────────
  // Lets a TemplateBlock's own sandboxed-iframe content swap THIS section's background
  // image live — e.g. a pricing template with Service Category / Product Type tabs,
  // where each Product Type can have its own admin-set background (Product Types admin
  // → Background Image, see /api/packages' productTypeBackgroundUrl). Mirrors the
  // existing "content-height" channel in TemplateBlock.tsx: same source tag, same '*'
  // targetOrigin rationale (opaque sandboxed-iframe origin, non-sensitive payload), same
  // defensive validation style. Reusable by ANY TemplateBlock content, not just the
  // pricing card — nothing here is pricing-specific.
  //
  // MESSAGE CONTRACT — a template author's own <script> sends, whenever the active
  // tab/selection's background should change:
  //   window.parent.postMessage(
  //     { source: 'sonic-cms-template', type: 'background-override', imageUrl: '<url>' | null },
  //     '*'
  //   )
  // imageUrl: a string swaps this section's rendered background image to that URL.
  // null reverts to the section's own normally-configured bgImageUrl (below). There is
  // no separate "clear" signal — null IS clear, since "no override in effect" and
  // "explicitly clear the override" are the same state here.
  //
  // Scoped per-section: a page can hold multiple sections, each with their own
  // TemplateBlock (and a TemplateBlock could in principle hold more than one nested
  // iframe context in future), so the listener only accepts a message whose event.source
  // matches an <iframe> that is an actual DOM descendant of THIS section's own root
  // (sectionRef) — never a message that happens to bubble up from an unrelated section's
  // block elsewhere on the page.
  const [bgOverrideUrl, setBgOverrideUrl] = useState<string | null>(null);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as unknown;
      if (!data || typeof data !== "object") return;
      const msg = data as { source?: unknown; type?: unknown; imageUrl?: unknown };
      if (msg.source !== "sonic-cms-template" || msg.type !== "background-override") return;
      if (msg.imageUrl !== null && typeof msg.imageUrl !== "string") return;
      const sectionEl = sectionRef.current;
      if (!sectionEl) return;
      const iframes = Array.from(sectionEl.querySelectorAll("iframe"));
      const fromThisSection = iframes.some((f) => event.source === f.contentWindow);
      if (!fromThisSection) return;
      setBgOverrideUrl(msg.imageUrl || null);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  // Effective background image URL — an active override wins over the section's own
  // configured bgImageUrl; null override (the default/reverted state) falls through to it.
  // DESKTOP ONLY: override images are composed for the Desktop layout and scale badly /
  // collide with content on smaller screens, so on tablet and mobile the override is
  // ignored (resolveBgOverrideForBreakpoint returns null) and the section renders its own
  // background exactly as if no message had been sent. The message is still recorded, so
  // widening the window back to Desktop shows the override again.
  const effectiveBgImageUrl = resolveBgOverrideForBreakpoint(bgOverrideUrl, activeBreakpointKey) ?? bgImageUrl;

  // Background VOLT (Volt Type = Background, Phase 1 data at content.backgroundVoltId) —
  // a volt chosen in the Background tab, drawn as a section-level background layer below.
  // Distinct from voltElementId/SectionVolt (whole-section volt) and from the per-block
  // props.fullBleed volt — this is purely the section's background surface.
  const backgroundVoltId = (content as any).backgroundVoltId as string | undefined;

  // Inject shared card/animation CSS once — avoids duplicate <style> tags on re-renders
  useEffect(() => {
    if (styleInjected) return;
    const el = document.createElement("style");
    el.textContent = FLEXIBLE_CSS;
    document.head.appendChild(el);
    styleInjected = true;
  }, []);

  // ── "In front of the Lower Third" per-element promotion (free-mode) ──────────
  // A section's Lower Third band is drawn by wrapSection() in DynamicSection as a z-index-10
  // SIBLING of this section's z-index-10 content wrapper — so it ALWAYS paints on top of the
  // whole flexible subtree (a plain z-index bump on a block cannot escape that content-wrapper
  // stacking context). To let a block opt IN FRONT of the lower third, its blocks are split out
  // and re-drawn in a SECOND cover-plate that is PORTALED to the wrapSection root (the lower
  // third's own sibling) at z-index 14 — above the lower third (z-10), below motion element
  // layers (z-15 / z-25), mirroring how MotionElementRenderer sits above the lower third.
  // Opt-in: with no promoted block the split never activates and the section renders
  // byte-identically (and it stays inactive pre-hydration + on SSR, so no hydration mismatch).
  const hasLowerThird = (section as { lowerThird?: { enabled?: boolean } }).lowerThird?.enabled === true;
  // Per-breakpoint independent layouts (2026-09-11): this split now operates on the
  // shared, already-resolved `effectiveDesignerData` (whichever breakpoint variant is
  // actually live right now — see the resolution block above), NOT on a flattened,
  // reconstructed copy of the raw designerData. Two DIFFERENT outputs are produced:
  //  - baseEffectiveData / promotedEffectiveData: the EFFECTIVE variant's own blocks,
  //    split into "stays in the main plate" vs. "promoted to the portaled overlay" — fed
  //    to DesignerBlocksRenderer via its new `effectiveDesignerData` prop (see that
  //    component's own doc comment), NOT via the `designerData` prop.
  //  - The raw `designerData` prop passed to BOTH plate call sites below is left
  //    COMPLETELY UNTOUCHED (still the original, possibly per-breakpoint-wrapped value) —
  //    it now only feeds DesignerBlocksRenderer's entry-gate (blocks-existence/isFreeMode
  //    check, both desktop-canonical, unaffected by promotion) and grid/mosaic paths.
  // FIXES a real bug found in review: the previous version rebuilt `baseDesignerData` as
  // `{ ...desktopBlob, blocks: base }` — a FLAT object with no "variant" key — and fed
  // THAT to the main plate as its `designerData` prop. Fed back through resolveVariants()
  // inside the child, a flat object with no variant key is classified as legacy/desktop-
  // only, which silently DESTROYED every Tablet/Mobile variant for any section that has
  // BOTH lowerThird.enabled AND at least one block with aboveLowerThird:true (a real,
  // shipped checkbox) — not just "promotion doesn't work", but "the entire per-breakpoint
  // feature silently turns off for this section". Never touching the raw `designerData`
  // prop at all removes this failure mode by construction: there is nothing left to
  // reconstruct or misclassify.
  const { baseEffectiveData, promotedEffectiveData, hasPromotedAlt } = useMemo(() => {
    if (!freePlateActive || !effectiveDesignerData) {
      return { baseEffectiveData: effectiveDesignerData, promotedEffectiveData: null as Record<string, unknown> | null, hasPromotedAlt: false };
    }
    const blocks = Array.isArray(effectiveDesignerData.blocks)
      ? (effectiveDesignerData.blocks as Array<{ aboveLowerThird?: boolean }>)
      : [];
    const promoted = blocks.filter((b) => b?.aboveLowerThird === true);
    if (promoted.length === 0) {
      return { baseEffectiveData: effectiveDesignerData, promotedEffectiveData: null as Record<string, unknown> | null, hasPromotedAlt: false };
    }
    const base = blocks.filter((b) => b?.aboveLowerThird !== true);
    return {
      baseEffectiveData: { ...effectiveDesignerData, blocks: base } as Record<string, unknown>,
      promotedEffectiveData: { ...effectiveDesignerData, blocks: promoted } as Record<string, unknown>,
      hasPromotedAlt: true,
    };
  }, [freePlateActive, effectiveDesignerData]);
  // Portal host = the wrapSection root (section → z-10 content wrapper → root), which is the
  // Lower Third's sibling. Resolved once after mount (ref is populated by then); null in
  // contexts without that structure → the split simply never activates.
  const [altEscapeHost, setAltEscapeHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setAltEscapeHost(sectionRef.current?.parentElement?.parentElement ?? null);
  }, []);
  const altLayerActive = mounted && freePlateActive && hasLowerThird && hasPromotedAlt && !!altEscapeHost;

  // ── Section Header vs. free-mode plate collision guard ─────────────────────
  // The free-mode cover plate (below) is a SECTION-LEVEL layer painted at z-index 12,
  // ABOVE .section-content-wrapper's z-index 11 — and it is always top-anchored at the
  // section's own y:0, with zero knowledge of the separate CMS "Section Header" (this
  // section's sectionHeading/eyebrow/subheading fields, rendered inside the z-11 wrapper
  // below). When both are configured on the same section, the plate's own content (often
  // an opaque block background) paints directly over the header text — worse the more the
  // heading wraps, since a taller heading reaches further down into the plate's territory
  // while the plate's own top-anchored position never moves to compensate (#zindex-compositing).
  // Fix: measure the header's REAL rendered height (ResizeObserver — mirrors the stageRef
  // pattern already used for the plate's own scale math below) and inset the plate's top by
  // that amount so the free canvas starts where the header actually ends, not at y:0.
  // Scoped to SINGLE content mode only — MULTI mode's plate height is separately grown via
  // aspect-ratio to fit the whole design with no crop, and offsetting its top without also
  // growing that height would clip the design's bottom by the same amount, a regression this
  // fix must not introduce. Single mode's plate already crops any overflow at the bottom
  // (documented "background-size:cover"-style behaviour), so shrinking it from the top is
  // consistent with its existing crop semantics. Zero-cost / no-op for the (majority) case of
  // no sectionHeading or non-free-mode sections — headerH stays 0.
  const headerElRef = useRef<HTMLDivElement>(null);
  const [headerH, setHeaderH] = useState(0);
  useEffect(() => {
    const el = headerElRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // Measured as the header's bottom edge minus the SECTION's own top edge (not just the
    // header's own offsetHeight) — the header sits inside .section-content-wrapper's padded
    // box (padding-top: max(--section-pt, --navbar-height), typically ~100px of navbar
    // clearance), while the plate is a section-level layer with no such padding. Using only
    // offsetHeight silently dropped that padding from the offset, leaving a partial overlap
    // (the plate's top still landed above the header's real bottom edge).
    const measure = () => {
      const sectionEl = sectionRef.current;
      if (!sectionEl) { setHeaderH(el.offsetHeight); return; }
      setHeaderH(Math.max(0, el.getBoundingClientRect().bottom - sectionEl.getBoundingClientRect().top));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // The website notice bar showing/hiding changes --navbar-height on <html>, which moves
    // the header down/up (wrapper padding-top) without resizing it — re-measure on that too.
    // Only when one of those two properties actually changed — <html>'s style mutates for
    // unrelated reasons too, and measure() forces layout.
    let lastKey = htmlNavStyleKey();
    const mo = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
      const key = htmlNavStyleKey();
      if (key === lastKey) return;
      lastKey = key;
      measure();
    });
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    measure();
    return () => { ro.disconnect(); mo?.disconnect(); };
  }, [sectionHeading, sectionSubheading, sectionEyebrow]);
  const freePlateHeaderOffset = freePlateActive && contentMode !== "multi" && !!sectionHeading ? headerH : 0;

  // Resolve the background to a CSS color/gradient string and determine text contrast.
  // 2026-09-22: reads resolvedBg (THIS breakpoint's own resolved bundle) instead of the
  // raw flat `background`/content.gradient — see the "Per-breakpoint background bundle"
  // block above for the full contract. A legacy section (no backgroundByBreakpoint at
  // all) resolves Desktop to exactly `background`/content.gradient still, so this is
  // byte-identical for every section that predates this feature.
  // resolvedBg.background already carries the same convention the modal has always
  // saved into the (now legacy) flat `background` field: "transparent" whenever this
  // bundle's backgroundType is "gradient", the real colour/token when "solid" — so no
  // extra backgroundType branch is needed here, matching the original unconditional
  // `resolveBgColor(background)` call this replaces.
  const bgColor  = resolveBgColor(resolvedBg.background);
  const darkBg   = isDarkBackground(resolvedBg.background);
  // Gradient backgrounds require the `background` shorthand instead of `background-color`
  const isBgGrad = isGradient(bgColor);
  // When the section background is a theme token, default text follows the theme
  // (so it flips with light/dark). Otherwise keep the contrast-based hex defaults.
  const themedBg     = isThemeToken(resolvedBg.background);
  const sectionText  = themedBg ? "var(--theme-text)"  : (darkBg ? "#fff" : "#212529");
  const sectionMuted = themedBg ? "var(--theme-muted)" : (darkBg ? "rgba(255,255,255,0.7)" : "#6c757d");
  // Section gradient OVERLAY (this breakpoint's resolvedBg.gradient, set in the
  // Background tab). Built via the shared buildGradientCss() (flexible-render-rules.js)
  // so this renderer and the admin's own live preview (the SAME renderer, fed live
  // in-progress state — see SectionLivePreview) can never disagree about Linear vs
  // Radial CSS output (ONE SYSTEM PER CONCERN, CLAUDE.md).
  const gradCss: string | null = resolvedBg.backgroundType === "gradient" ? buildGradientCss(resolvedBg.gradient) : null;

  // Background-image fade/MASK (#60). Fades the bg IMAGE to transparent along an
  // alpha gradient so it blends into the section/page colour behind it (distinct from
  // the gradient OVERLAY above, which tints with colour). Applied to the image layer
  // ONLY. Default-off: unset/false → no mask (back-compat, unchanged behaviour).
  const bgMaskEnabled   = (content as any).bgMaskEnabled === true;
  const bgMaskCss: string | null = (() => {
    if (!bgMaskEnabled) return null;
    const DIR: Record<string, string> = { top: "to top", bottom: "to bottom", left: "to left", right: "to right" };
    const dir   = DIR[((content as any).bgMaskDirection as string) || "bottom"] || "to bottom";
    const start = Math.max(0, Math.min(100, (content as any).bgMaskStart ?? 0));
    const end   = Math.max(0, Math.min(100, (content as any).bgMaskEnd   ?? 100));
    return `linear-gradient(${dir}, black ${start}%, transparent ${end}%)`;
  })();

  return (
    <section
      ref={sectionRef}
      id={section.id}
      className="cms-section flexible-section"
      data-content-mode={contentMode || "single"}
      {...(isBreakpointBlank ? { "data-fx-blank": "" } : {})}
      // Free section shown as the single-column reflow (undesigned Tablet/Mobile): globals.css releases the fixed
      // 100vh box for it on tablets (the phone media query already does for every section).
      {...(freePlateActive && plateIsReflowedNotRendered ? { "data-fx-reflow": "" } : {})}
      style={{
        "--section-bg":  isBgGrad ? "#0f0c29" : bgColor,
        "--section-text":  sectionText,
        "--section-muted": sectionMuted,
        "--section-pt":  `${paddingTop  ?? 80}px`,
        "--section-pb":  `${paddingBottom ?? 80}px`,
        ...(paddingTopMobile != null && { "--section-pt-mobile": `${paddingTopMobile}px` }),
        ...(paddingBottomMobile != null && { "--section-pb-mobile": `${paddingBottomMobile}px` }),
        position: "relative",
        // "Show nothing where Tablet/Mobile isn't designed" (content.undesignedBreakpoint === "none", 2026-09-25):
        // the section is left out entirely on that screen size rather than leaving a blank 100vh screen in the
        // scroll flow. Inline display beats the #snap-container `display:flex` rule (no !important there).
        ...(isBreakpointBlank ? { display: "none" } : {}),
        ...(isBgGrad ? { background: bgColor } : {}),
        ...(diagonalSlab ? { clipPath: "polygon(0 4%, 100% 0, 100% 96%, 0 100%)", overflow: "hidden" } : {}),
        ...(freePlateDesktop && freeCanvas && contentMode === "multi" ? {
          // MULTI free-mode height — the section is exactly as tall as the design scaled
          // to the viewport WIDTH (height = width · ch/cw), so the WHOLE design shows with
          // NO cover-zoom and NO crop. aspect-ratio derives that height in pure CSS
          // (SSR/no-JS safe — no measurement, no zero-height flash); height:auto + min/max
          // release the 100vh + min/max-height pins from globals.css (the desktop
          // `#snap-container section:not(.hero-carousel)` rule has NO !important, so this
          // inline style wins). Scoped to freePlateDesktop → applied whenever the plate is
          // actually rendering (desktop, tablet, or a CUSTOMIZED mobile variant — see
          // freePlateDesktop's own updated doc comment); on an un-customized mobile width
          // (genuinely reflowed via FreeReflowStack) no inline height is emitted, so that
          // CSS height model stays byte-identical to before this feature.
          //
          // SINGLE mode intentionally emits NONE of these overrides — the section keeps its
          // globals.css 100vh pin so a single free section is exactly one screen and NEVER
          // scrolls, a hard CMS-wide rule (single section = exactly 100vh; multi = N×100vh
          // via multiLimit). A 2026-09-04 attempt (`736e864`) let single sections grow past
          // 100vh to avoid cropping bottom-anchored content — that broke the hard rule (the
          // page needed extra scroll before the next section's snap point) and was reverted
          // the same day once the violation was reported. Single mode's plate instead fits this
          // fixed 100vh box (see that branch in DesignerBlocksRenderer and computeStageFit): the
          // content is contain-fit UNIFORMLY, and the background plate fills the whole box with no
          // letterbox gutters — on desktop as the canvas-sized plate the Designer shows, on
          // tablet/mobile (since 2026-09-25) as a uniform cover so a photo is never stretched.
          aspectRatio: `${freeCanvas.cw} / ${freeCanvas.ch * (freeCanvas.multiLimit || 1)}`,
          height: "auto",
          minHeight: 0,
          maxHeight: "none",
        } : {}),
        // Dynamic Content Height Mode — the live-computed screen count, read by globals.css's
        // [data-content-mode="dynamic"] rule (height/max-height: calc(var(--dynamic-screens) *
        // 100vh)). A plain custom property (not a regular longhand) so it isn't fighting that
        // rule's own !important — see the comment there for why. Single/Multi sections don't
        // emit this at all (contentMode !== "dynamic"), so they are completely unaffected.
        ...(contentMode === "dynamic" ? { "--dynamic-screens": dynamicScreens } : {}),
      } as React.CSSProperties}
    >
      {/* Decorative watermark — oversized faded number/word, top-right */}
      {watermarkText && (
        <span aria-hidden="true" className="cms-section-watermark">{watermarkText}</span>
      )}

      {/* Background image layer — absolute fill, z-index 0, below everything.
          In free cover-plate mode the bg image is drawn INSIDE the plate instead (so
          image + text share one scaled box and crop identically), so it is skipped here —
          but ONLY when the plate is actually rendering. `freePlateDesktop` (despite its
          name — kept for minimal diff, see its own updated doc comment) encodes "the
          plate is actually rendering right now": true for desktop/tablet widths, AND for
          a mobile width whose Mobile variant has been independently CUSTOMIZED (renders
          via the plate too, not FreeReflowStack) — false only for an un-customized mobile
          width, which is genuinely reflowed via FreeReflowStack (no background of its
          own), so THIS layer must show there. Using freePlateDesktop here instead of the
          plain data-driven freePlateActive is the fix: skipped exactly when — and only
          when — the plate itself is the thing drawing the background. */}
      {effectiveBgImageUrl && !freePlateDesktop && (
        effectiveBgZoomLayer ? (
          // Zoom > 100 (see resolveBgZoomLayer's doc comment) — the box below becomes a
          // CLIP container (overflow:hidden) for an oversized CHILD layer that manufactures
          // real pan slack on both axes. opacity/mask stay on this outer wrapper (they
          // describe how the whole image block appears, not the internal pan/zoom
          // mechanics) so they still apply to the composited result exactly as before.
          <div
            aria-hidden="true"
            style={{
              position: "absolute",
              inset: 0,
              zIndex: 0,
              overflow: "hidden",
              opacity: (bgImageOpacity ?? 100) / 100,
              ...(bgMaskCss ? { maskImage: bgMaskCss, WebkitMaskImage: bgMaskCss } : {}),
              pointerEvents: "none",
            }}
          >
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                width: `${effectiveBgZoomLayer.widthPct}%`,
                height: `${effectiveBgZoomLayer.heightPct}%`,
                left: `${effectiveBgZoomLayer.leftPct}%`,
                top: `${effectiveBgZoomLayer.topPct}%`,
                backgroundImage: `url(${effectiveBgImageUrl})`,
                backgroundSize: "cover",
                backgroundPosition: "center",
                backgroundRepeat: bgImageRepeat || "no-repeat",
                pointerEvents: "none",
              }}
            />
          </div>
        ) : (
          <div
            aria-hidden="true"
            style={{
              position: "absolute",
              inset: 0,
              zIndex: 0,
              backgroundImage: `url(${effectiveBgImageUrl})`,
              backgroundSize: bgImageSize || "cover",
              backgroundPosition: effectiveBgImagePosition || "center",
              backgroundRepeat: bgImageRepeat || "no-repeat",
              opacity: (bgImageOpacity ?? 100) / 100,
              ...(bgMaskCss ? { maskImage: bgMaskCss, WebkitMaskImage: bgMaskCss } : {}),
              pointerEvents: "none",
            }}
          />
        )
      )}

      {/* Free-mode COVER PLATE (Option C) — section-level layer holding the bg image +
          every block in one fixed-px stage, scaled to COVER the section box. Mounted here
          (a direct child of the position:relative <section>) so it fills the true 100vh —
          NOT inside the padded .section-content-wrapper — which is what makes the live crop
          equal the designer canvas crop. Desktop only; on mobile this instance renders null
          and the in-wrapper instance below owns the mobile reading-stack reflow (untouched).
          pointerEvents are re-enabled on the inner stage so links/buttons stay clickable. */}
      {freePlateActive && (
        <DesignerBlocksRenderer
          // designerData: the RAW, untouched value — used only for this component's own
          // entry-gate (blocks-existence/isFreeMode, both desktop-canonical) and grid/
          // mosaic paths. The actual per-breakpoint, promotion-aware CONTENT to render
          // comes from effectiveDesignerData below instead (see that prop's own doc
          // comment on DesignerBlocksRenderer, and this file's lower-third-split comment
          // above for why splitting via this prop — never by reconstructing designerData
          // itself — is what keeps Tablet/Mobile variants intact).
          designerData={designerData!}
          effectiveDesignerData={altLayerActive ? baseEffectiveData : effectiveDesignerData}
          isBreakpointFallback={isBreakpointFallback}
          activeBreakpointKey={activeBreakpointKey}
          darkBg={darkBg}
          plateMode
          headerOffset={freePlateHeaderOffset}
          // Dynamic Content Height Mode on a free-mode section — this plate instance is
          // the ONLY one that actually renders the blocks (the non-plate call below always
          // returns null in free mode, see its own onDynamicScreensChange gating), so it's
          // the only instance that ever receives real reportBlockHeight() calls from a
          // self-sizing block (TemplateBlock/CardTabsBlock/ProductGridBlock). Without these
          // two props, dynamicMeta.isDynamic falls back to designerData.contentMode (often
          // stale) and this instance's live-measured dynamicScreens was never reported
          // anywhere — the section silently stayed pinned to 1 screen no matter how tall
          // the content actually rendered (see the null instance's matching comment below).
          resolvedContentMode={contentMode}
          onDynamicScreensChange={contentMode === "dynamic" ? setDynamicScreens : undefined}
          bgImage={{
            url: effectiveBgImageUrl,
            size: bgImageSize,
            position: effectiveBgImagePosition,
            repeat: bgImageRepeat,
            opacity: bgImageOpacity,
            maskCss: bgMaskCss,
            multiRepeat: bgMultiRepeat,
            zoomLayer: effectiveBgZoomLayer,
          }}
        />
      )}

      {/* "In front of the Lower Third" overlay — promoted free-mode blocks re-drawn in a
          second cover-plate PORTALED to the wrapSection root (sibling of the Lower Third) at
          z-index 14: above the lower third (z-10), below motion layers (z-15 / z-25). No bg
          image (transparent overlay); the base plate above owns the background. Mounts only
          after hydration and only when ≥1 block opted in AND the section has a lower third,
          so the default render (and SSR) is byte-identical. Section colour vars are copied
          onto the wrapper so promoted blocks keep their contrast text outside the <section>. */}
      {altLayerActive && altEscapeHost && promotedEffectiveData
        ? createPortal(
            <div
              style={{
                position: "absolute",
                inset: 0,
                zIndex: 14,
                pointerEvents: "none",
                "--section-text": sectionText,
                "--section-muted": sectionMuted,
                "--section-bg": isBgGrad ? "#0f0c29" : bgColor,
              } as React.CSSProperties}
            >
              <DesignerBlocksRenderer
                // designerData: the RAW, untouched value (same reasoning as the main plate
                // above) — the promoted CONTENT itself comes from effectiveDesignerData.
                designerData={designerData!}
                effectiveDesignerData={promotedEffectiveData}
                isBreakpointFallback={isBreakpointFallback}
                activeBreakpointKey={activeBreakpointKey}
                darkBg={darkBg}
                plateMode
                headerOffset={freePlateHeaderOffset}
                // Must match the main plate's own resolvedContentMode exactly (both are
                // the SAME section, just two overlaid layers). Without this, the isMulti
                // fallback below (resolvedContentMode ?? effectiveData?.contentMode) falls
                // through to effectiveData?.contentMode. Every variant DOES carry
                // contentMode as of the 2026-09-11 fix wave (snapshotFlatStateAsVariant now
                // delegates to buildFlatPayload), but it is still section-wide in the
                // Designer's model, so passing the parent's resolved value stays the
                // authoritative path. Before that fix, any variant that ISN'T the one
                // active when Save last fired (including one seeded via duplicateVariant)
                // carried no contentMode at all and would resolve
                // isMulti to false here while the main plate (which DOES get
                // resolvedContentMode) resolves it true — different contentTransform scale
                // math and a centering offset the main plate doesn't have, so the promoted
                // block (meant to sit exactly on top of the main plate) would render at the
                // wrong scale/position relative to it.
                resolvedContentMode={contentMode}
              />
            </div>,
            altEscapeHost
          )
        : null}

      {/* Gradient layer (content.gradient) — colour/direction/opacity from the Background tab.
          WITH a bg image it's a scrim OVER the image (z-index 1, #59). With NO image it renders
          as a standalone full-section background layer (z-index 0) so a gradient-only background
          is visible on the live page — not just when an image is present. The #60 image mask
          stays on the image layer above, untouched. */}
      {gradCss && (
        <div aria-hidden="true" style={{ position: "absolute", inset: 0, zIndex: effectiveBgImageUrl ? 1 : 0, background: gradCss, pointerEvents: "none" }} />
      )}

      {/* Background VOLT layer (Volt Type = Background) — the volt selected in the Background
          tab (content.backgroundVoltId) drawn as a SECTION-LEVEL background: absolute inset:0
          over the whole section at z-index 2 — ABOVE the section bg colour/gradient/image (0/1),
          BELOW the z-11 content wrapper — so content blocks automatically sit on top. VoltBlock
          fitMode "cover" fills it edge-to-edge (mirrors FullBleedVoltLayer). Same code path for
          the live page, the /admin/section-preview (DynamicSection) preview, and the designer,
          so all three match. Default-off: sections without content.backgroundVoltId are unchanged.
          Distinct from the per-block props.fullBleed volt layer below and from voltElementId. */}
      {backgroundVoltId && (
        <div aria-hidden="true" style={{ position: "absolute", inset: 0, overflow: "hidden", zIndex: 2, pointerEvents: "none" }}>
          <VoltBlock voltId={backgroundVoltId} fitMode="cover" />
        </div>
      )}

      {/* Full-bleed volt background layer(s) — a volt block flagged props.fullBleed is
          hoisted out of the in-grid flow (DesignerBlocksRenderer skips it) and drawn here
          as a SECTION-LEVEL background: absolute inset:0 over the whole section at
          z-index 2 — ABOVE the section bg (0/1), BELOW the z-11 content wrapper — so the
          other blocks automatically render on top. Multiple full-bleed volts stack in
          block order. Default-off: sections without a full-bleed volt render unchanged. */}
      {fullBleedVolts.map((fb) => (
        <FullBleedVoltLayer key={fb.id} props={fb.props} />
      ))}

      {/* Animated background layers — rendered below content (z-index 0–10).
          Disabled when a background image is set (bgImageUrl takes priority) — also
          disabled while a background-override is active, for the same reason. */}
      {animBg?.enabled && !effectiveBgImageUrl && (
        <AnimBgRenderer
          config={animBg}
          colorPalette={section.colorPalette}
          sectionRef={sectionRef}
          sectionBackground={resolvedBg.background}
        />
      )}

      {headerGraphic?.enabled && (
        <div className="section-header-graphic" style={{ position: "absolute", top: 0, left: 0, right: 0, zIndex: 1 }}>
          <GraphicRenderer config={headerGraphic} />
        </div>
      )}

      <div
        className="section-content-wrapper"
        style={{
          position: "relative",
          zIndex: 11,
          // Scroll stage: remove padding and overflow so sticky columns work against #snap-container
          ...(scrollStageActive ? { paddingTop: 0, paddingBottom: 0, overflow: "visible", height: "auto" } : {}),
        }}
      >
        {/* Section header — above content when sectionHeading is configured */}
        {sectionHeading && !scrollStageActive && (
          <div className="container-fluid" ref={headerElRef}>
            <SectionHeader
              heading={sectionHeading}
              subheading={sectionSubheading}
              eyebrow={sectionEyebrow}
              lead={sectionLead}
              variant={sectionHeaderVariant}
              darkBg={darkBg}
            />
          </div>
        )}

        {scrollStageActive ? (
          <ScrollStageWrapper
            config={scrollStage!}
            multiLimit={scrollStage!.zones.length}
            contentPaddingTop={paddingTop ?? 100}
            contentPaddingBottom={paddingBottom ?? 100}
            onActiveZoneChange={setScrollStageZone}
          >
            <div className="container-fluid px-0" style={{ overflow: 'hidden', height: '100%' }}>
              {designerData
                ? <DesignerBlocksRenderer designerData={designerData} darkBg={darkBg} scrollStageZone={scrollStageZone}
                    // Same already-resolved live variant the other free-mode call sites get (free sections only), so
                    // this instance never re-derives "which variant is live" with a different rule.
                    {...(isFreeDesigner ? { effectiveDesignerData, isBreakpointFallback, activeBreakpointKey } : {})} />
                : <>
                    {layout.type === "grid"     && <GridLayout    layout={layout} elements={elements} darkBg={darkBg} />}
                    {layout.type === "absolute" && <AbsoluteLayout elements={elements} darkBg={darkBg} />}
                    {layout.type === "preset"   && <PresetLayout  preset={layout.preset!} elements={elements} darkBg={darkBg} />}
                  </>
              }
            </div>
          </ScrollStageWrapper>
        ) : (
          <div className="container-fluid">
            {/* If we have designer data (mockup block format), render that first */}
            {designerData
              ? <DesignerBlocksRenderer designerData={designerData} darkBg={darkBg} resolvedContentMode={contentMode}
                  // Free mode only: hand this instance the parent's ALREADY-RESOLVED live variant
                  // (2026-09-25) so its FreeReflowStack gate (un-designed Mobile under 768) can never
                  // disagree with the plate's — it used to re-derive the variant itself via
                  // pickActiveVariant, which knows nothing about the live "not designed" rule.
                  // Grid/mosaic/legacy sections pass nothing extra: byte-identical to before.
                  {...(isFreeDesigner ? { effectiveDesignerData, isBreakpointFallback, activeBreakpointKey } : {})}
                  // In free mode THIS instance always renders null on desktop (see
                  // isFreeMode's own "if (!plateMode) return null" branch) — it never mounts
                  // a single block, so its own dynamicScreens is permanently stuck at 1. The
                  // free-mode plate instance above is the one that actually renders blocks
                  // and owns onDynamicScreensChange for that case; wiring it here too would
                  // have this always-1 instance race the plate's real value and stomp it
                  // back to 1 on every render (exactly the bug that kept a free-mode Dynamic
                  // section pinned to a single 100vh screen no matter how tall its content
                  // actually was).
                  onDynamicScreensChange={(contentMode === "dynamic" && !isFreeDesigner) ? setDynamicScreens : undefined} />
              : <>
                  {mosaicMode
                    ? <MosaicLayout elements={elements} layout={layout as any} darkBg={darkBg} />
                    : <>
                        {layout.type === "grid"     && <GridLayout    layout={layout} elements={elements} darkBg={darkBg} />}
                        {layout.type === "absolute" && <AbsoluteLayout elements={elements} darkBg={darkBg} />}
                        {layout.type === "preset"   && <PresetLayout  preset={layout.preset!} elements={elements} darkBg={darkBg} />}
                      </>
                  }
                </>
            }
          </div>
        )}

        {/* Section footer row */}
        {sectionFooter && !scrollStageActive && (
          <div className="container-fluid">
            <div className="flex-section-footer">
              {sectionFooter.leftText && (
                <SectionFooterText text={sectionFooter.leftText} />
              )}
              {sectionFooter.rightButton && (
                <a href={sectionFooter.rightButton.href} className="flex-section-footer-btn">
                  {sectionFooter.rightButton.label} →
                </a>
              )}
            </div>
          </div>
        )}
      </div>

      {footerGraphic?.enabled && (
        <div className="section-footer-graphic" style={{ position: "absolute", bottom: 0, left: 0, right: 0, zIndex: 1 }}>
          <GraphicRenderer config={footerGraphic} />
        </div>
      )}
    </section>
  );
}

// ─── Section header / footer components ─────────────────────────────────────

function SectionHeader({ heading, subheading, eyebrow, lead, variant, darkBg }: {
  heading: string; subheading?: string; eyebrow?: string; lead?: string;
  variant?: "centered" | "split"; darkBg: boolean;
}) {
  const tc = "var(--section-text)";
  const isSplit = variant === "split";

  return (
    <div className={`flex-section-header${isSplit ? " flex-section-header-split" : " text-center"}`} style={{ marginBottom: "32px" }}>
      <div className={isSplit ? "fsh-heading" : undefined}>
        {eyebrow && (
          <p style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.18em", textTransform: "uppercase", color: "var(--bs-success, #22c55e)", marginBottom: "12px" }}>
            {eyebrow}
          </p>
        )}
        <h2 style={{ fontSize: "clamp(28px, 4vw, 52px)", fontWeight: 700, lineHeight: 1.1, color: tc, margin: 0 }}>
          {renderAccentText(heading)}
        </h2>
        {!isSplit && subheading && (
          <p style={{ fontSize: "clamp(15px, 2vw, 18px)", color: tc, opacity: 0.7, marginTop: "12px", marginBottom: 0 }}>
            {subheading}
          </p>
        )}
      </div>
      {isSplit && (lead || subheading) && (
        <div className="fsh-lead">
          <p style={{ fontSize: "clamp(15px, 1.8vw, 17px)", color: tc, opacity: 0.72, lineHeight: 1.6, margin: 0 }}>
            {lead || subheading}
          </p>
        </div>
      )}
    </div>
  );
}

/** Renders section footer left-text, converting [em]...[/em] to green-coloured spans */
function SectionFooterText({ text }: { text: string }) {
  const parts = text.split(/(\[em\].*?\[\/em\])/g);
  return (
    <span>
      {parts.map((part, i) => {
        const match = part.match(/^\[em\](.*)\[\/em\]$/);
        if (match) return <em key={i}>{match[1]}</em>;
        return <span key={i}>{part}</span>;
      })}
    </span>
  );
}

// ─── Mosaic grid layout ──────────────────────────────────────────────────────

function MosaicLayout({ elements, layout, darkBg }: {
  elements: FlexibleElement[];
  layout: { gridAutoRows?: number; gridGap?: number; };
  darkBg: boolean;
}) {
  const rowH = layout.gridAutoRows ?? 180;
  const gap  = layout.gridGap ?? 14;

  return (
    <div
      className="flex-mosaic-grid"
      style={{ gridAutoRows: `${rowH}px`, gap: `${gap}px` }}
    >
      {elements.map(el => {
        const preset = el.position.mosaicPreset ? MOSAIC_PRESETS[el.position.mosaicPreset] : null;
        const colSpan = el.position.colSpan ?? (preset ? preset[0] : 12);
        const rowSpan = el.position.rowSpan ?? (preset ? preset[1] : 1);
        const elStyle = (el as any).style || {};
        return (
          <div
            key={el.id}
            style={{
              gridColumn: `span ${colSpan}`,
              gridRow: `span ${rowSpan}`,
              overflow: "hidden",
              borderRadius: elStyle.borderRadius ?? 4,
              position: "relative",
              ...(elStyle.backgroundColor ? { backgroundColor: elStyle.backgroundColor } : {}),
              ...(elStyle.backgroundImage ? {
                backgroundImage: `url(${elStyle.backgroundImage})`,
                backgroundSize: elStyle.backgroundSize || "cover",
                backgroundPosition: elStyle.backgroundPosition || "center",
              } : {}),
            }}
          >
            <FlexibleElementRenderer element={el} darkBg={darkBg} />
          </div>
        );
      })}
    </div>
  );
}

/** Thin wrapper used by MosaicLayout to render individual FlexibleElement blocks */
function FlexibleElementRenderer({ element, darkBg }: { element: FlexibleElement; darkBg: boolean }) {
  const tc = "var(--section-text)";
  const c = element.content;

  switch (element.type) {
    case "steps": return <StepsBlock c={c} tc={tc} />;
    case "marquee": return <MarqueeBlock c={c} />;
    case "packages": return <PackagesBlock networkSlug={c.networkSlug} columns={c.packageColumns} darkBg={darkBg} />;
    case "pricing-tabs": return <PricingTabsBlock content={c as Record<string, unknown>} darkBg={darkBg} />;
    case "photo-strip": return <PhotoStripBlock c={c} />;
    case "stats": return (
      <div style={{ padding: "24px", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center" }}>
        <StatsBlockEnhanced c={c} tc={tc} />
      </div>
    );
    case "image": return c.imageSrc ? (
      <div style={{ width: "100%", height: "100%", backgroundImage: `url(${c.imageSrc})`, backgroundSize: c.imageFit || "cover", backgroundPosition: "center" }} />
    ) : null;
    default: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cx = c as any;
      const hasImg = !!(element as any).style?.backgroundImage;
      const numbered = !hasImg && !!cx.cardNumber;
      return (
        <div
          className={`flex-card-default${numbered ? " flex-card-numbered" : ""}`}
          style={{
            height: "100%", display: "flex", flexDirection: "column",
            justifyContent: numbered ? "flex-start" : hasImg ? "flex-end" : "center",
            ...(hasImg ? { background: "linear-gradient(to top, rgba(0,0,0,0.75) 0%, rgba(0,0,0,0.1) 55%, transparent 100%)" } : { padding: numbered ? "28px" : "26px", color: tc }),
          }}
        >
          {numbered && <div className="flex-card-number" aria-hidden="true">{cx.cardNumber}</div>}
          <div style={{ padding: hasImg ? "16px 20px" : 0 }}>
            {cx.eyebrow    && <p style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--bs-success, #22c55e)", margin: "0 0 8px" }}>{cx.eyebrow}</p>}
            {cx.heading    && <h3 className={numbered ? "flex-card-heading" : "flex-card-heading"} style={{ margin: "0 0 8px", fontSize: numbered ? "clamp(16px, 1.9vw, 21px)" : "clamp(15px, 1.8vw, 19px)", fontWeight: 700, color: hasImg ? "#fff" : tc }}>{cx.heading}</h3>}
            {cx.subheading && <p style={{ margin: "0 0 4px", opacity: 0.85, fontSize: "13px", fontWeight: 600, color: hasImg ? "rgba(255,255,255,0.85)" : tc }}>{cx.subheading}</p>}
            {cx.text       && <p style={{ margin: 0, opacity: hasImg ? 0.6 : 0.75, fontSize: numbered ? "13.5px" : "13px", lineHeight: numbered ? 1.55 : 1.5, color: hasImg ? "#fff" : tc }}>{cx.text}</p>}
            {Array.isArray(cx.chips) && cx.chips.length > 0 && (
              <div className="flex-step-chips" style={{ marginTop: "16px" }}>
                {(cx.chips as string[]).map((chip, ci) => <span key={ci} className="flex-step-chip">{chip}</span>)}
              </div>
            )}
          </div>
        </div>
      );
    }
  }
}

// ─── New block type components ────────────────────────────────────────────────

/** Numbered steps block — 64px green counter + heading + subtext per step */
function StepsBlock({ c, tc }: { c: FlexibleElement["content"]; tc: string }) {
  const steps = c.steps || [];
  const numW  = c.stepsNumberWidth ?? 120;
  const hasDividers = c.stepsDividers !== false;
  const hasLastDiv  = c.stepsLastDivider !== false;
  // "rich" (Sonic service-row) layout activates when any step carries a tag or chips.
  const rich = steps.some((s) => {
    const x = s as unknown as Record<string, unknown>;
    return !!x.tag || (Array.isArray(x.chips) && x.chips.length > 0);
  });

  return (
    <div className="flex-steps-block" style={{ color: tc }}>
      {steps.map((step, i) => {
        const x = step as unknown as Record<string, unknown>;
        const chips = Array.isArray(x.chips) ? (x.chips as string[]) : [];
        return (
          <div
            key={i}
            className={`flex-step-row${rich ? " flex-step-row--rich" : ""}`}
            style={{
              gridTemplateColumns: rich ? undefined : `${numW}px 1fr`,
              borderTop: hasDividers ? `1px solid ${tc}22` : "none",
              borderBottom: hasLastDiv && i === steps.length - 1 ? `1px solid ${tc}22` : "none",
            }}
          >
            <div className="flex-step-number">{step.number}</div>
            {rich ? (
              <>
                <div className="flex-step-main">
                  <p className="flex-step-heading">{step.heading}</p>
                  {!!x.tag && <p className="flex-step-tag">{x.tag as string}</p>}
                </div>
                <div className="flex-step-side">
                  {step.subtext && <p className="flex-step-desc">{step.subtext}</p>}
                  {chips.length > 0 && (
                    <div className="flex-step-chips">
                      {chips.map((chip, ci) => (
                        <span key={ci} className="flex-step-chip">{chip}</span>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div style={{ paddingTop: "8px" }}>
                <p style={{ margin: "0 0 4px", fontWeight: 700, fontSize: "clamp(15px, 2vw, 18px)" }}>{step.heading}</p>
                {step.subtext && <p style={{ margin: 0, opacity: 0.65, fontSize: "14px", lineHeight: 1.5 }}>{step.subtext}</p>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Photo strip — equal-width columns of background images */
function PhotoStripBlock({ c }: { c: FlexibleElement["content"] }) {
  const images = c.photoStripImages || [];
  const cols   = c.photoStripColumns ?? (images.length || 4);
  const height = c.photoStripHeight ?? 180;
  const gap    = c.photoStripGap ?? 4;
  const hover  = c.photoStripHoverBrightness !== false;

  return (
    <div
      className="flex-photo-strip"
      style={{ gridTemplateColumns: `repeat(${cols}, 1fr)`, height: `${height}px`, gap: `${gap}px` }}
    >
      {images.map((img, i) => (
        <div
          key={i}
          className={`flex-photo-strip-cell${hover ? " hover-brightness" : ""}`}
          role="img"
          aria-label={img.alt || ""}
          style={{
            backgroundImage: `url(${img.src})`,
            filter: hover ? "brightness(0.85)" : "none",
          }}
        />
      ))}
    </div>
  );
}

/**
 * MarqueeBlock — animated horizontal strip (the design's town/stat marquee).
 * Items duplicated once so a -50% translate loops seamlessly. Speed (seconds),
 * direction (left/right via animation-direction), pause-on-hover and separator
 * glyph are all author-configurable. Respects prefers-reduced-motion (CSS).
 */
function MarqueeBlock({ c }: { c: FlexibleElement["content"] }) {
  const items = c.marqueeItems || [];
  if (items.length === 0) return null;
  const speed = c.marqueeSpeed ?? 36;
  const direction = c.marqueeDirection === "right" ? "reverse" : "normal";
  const pause = c.marqueePauseOnHover !== false;
  const style = c.marqueeStyle ?? "town";
  const sep = c.marqueeSeparator ?? "star";
  const sepGlyph = sep === "star" ? "✦" : sep === "dot" ? "•" : sep === "bar" ? "|" : "";
  // Duplicate the list so translateX(-50%) wraps seamlessly
  const loop = [...items, ...items];

  return (
    <div className="flex-marquee">
      <div
        className={`flex-marquee-track${pause ? " pause" : ""}`}
        style={{ animationDuration: `${speed}s`, animationDirection: direction }}
      >
        {loop.map((it, i) => (
          <span
            key={i}
            className={`flex-marquee-item${style === "stat" ? " flex-marquee-item--stat" : ""}`}
            aria-hidden={i >= items.length ? true : undefined}
          >
            {style === "stat" && it.value ? (
              <>
                <span className="mq-v">{it.value}</span>
                <span className="mq-l">{it.label}</span>
              </>
            ) : (
              it.label
            )}
            {sepGlyph && <span className="flex-marquee-sep" aria-hidden="true">{sepGlyph}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Numbered step card with optional horizontal connector line on the right edge */
function HowStepsBlock({ p, darkBg }: { p: Record<string, unknown>; darkBg: boolean }) {
  const accent = (p.accentColor as string) || "var(--bs-success, #22c55e)";
  const textColor = "var(--section-text)";
  return (
    <div style={{ position: "relative", height: "100%", padding: "24px 20px", display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontSize: "clamp(2rem, 4vw, 3rem)", fontWeight: 800, lineHeight: 1, color: accent, letterSpacing: "-0.04em" }}>
        {(p.stepNumber as string) || "01"}
      </div>
      <div style={{ fontSize: "18px", fontWeight: 700, color: textColor, lineHeight: 1.2 }}>
        {(p.title as string) || "Step Title"}
      </div>
      <div style={{ fontSize: "14px", color: darkBg ? "rgba(255,255,255,0.7)" : "#6c757d", lineHeight: 1.55 }}>
        {(p.description as string) || ""}
      </div>
      {!p.isLast && (
        <div style={{
          position: "absolute", right: -1, top: "50%", transform: "translateY(-50%)",
          width: 0, height: 0,
          borderTop: "8px solid transparent",
          borderBottom: "8px solid transparent",
          borderLeft: `10px solid ${accent}`,
        }} />
      )}
    </div>
  );
}

/** Contact form block — submits to /api/contact, fields configurable via props */
function ContactFormBlock({ p, darkBg }: { p: Record<string, unknown>; darkBg: boolean }) {
  const [submitted, setSubmitted] = useState(false);
  const [error, setError]         = useState("");
  const [loading, setLoading]     = useState(false);
  const [formValues, setFormValues] = useState<Record<string, string>>({});

  const fields = (p.fields as Record<string, boolean>) || { name: true, email: true, message: true };
  const successMsg = (p.successMessage as string) || "Thank you! We'll be in touch shortly.";
  const submitLabel = (p.submitLabel as string) || "Send Message";
  const formTitle = p.formTitle as string | undefined;
  // NOTE: p.emailTo is intentionally NOT sent to the API — the recipient is
  // resolved server-side from the block config to prevent open-relay abuse.
  // Booking-form extensions: preferred-date + location selector.
  const locationOptions = (Array.isArray(p.locationOptions) ? (p.locationOptions as string[]) : []).filter(Boolean);
  const locationLabel = (p.locationLabel as string) || "Preferred location";
  const dateLabel = (p.dateLabel as string) || "Preferred date";

  const inputStyle: React.CSSProperties = {
    width: "100%", padding: "8px 12px", fontSize: "14px",
    borderRadius: 6, border: `1px solid ${darkBg ? "rgba(255,255,255,0.2)" : "#ced4da"}`,
    background: darkBg ? "rgba(255,255,255,0.07)" : "#fff",
    color: darkBg ? "#fff" : "#212529",
    outline: "none",
    // Keep native controls (e.g. type="date" text + calendar icon) legible on dark backgrounds
    colorScheme: darkBg ? "dark" : "light",
  };

  const handleChange = (field: string, value: string) =>
    setFormValues(prev => ({ ...prev, [field]: value }));

  // Default-select the first location so a value is always submitted even if the
  // visitor never clicks the pre-highlighted option (single-clinic case).
  useEffect(() => {
    if (fields.location && !formValues.location && locationOptions.length > 0) {
      setFormValues(prev => ({ ...prev, location: locationOptions[0] }));
    }
  }, [fields.location, formValues.location, locationOptions]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // pageSlug lets the API log the lead against (and resolve the recipient
        // from) the page this form lives on. emailTo is never sent — see above.
        body: JSON.stringify({ ...formValues, pageSlug: window.location.pathname }),
      });
      if (res.ok) { setSubmitted(true); }
      else { setError("Something went wrong. Please try again."); }
    } catch {
      setError("Connection error. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  if (submitted) {
    return (
      <div style={{ padding: "32px 24px", textAlign: "center" }}>
        <i className="bi bi-check-circle-fill" style={{ fontSize: "2.5rem", color: "var(--bs-success, #22c55e)" }} />
        <p style={{ marginTop: 12, fontSize: "16px", color: darkBg ? "#fff" : "#212529" }}>{successMsg}</p>
      </div>
    );
  }

  const labelStyle: React.CSSProperties = {
    display: "block", fontSize: "12px", fontWeight: 600, marginBottom: 4,
    color: darkBg ? "rgba(255,255,255,0.75)" : "#495057",
  };

  return (
    <form onSubmit={handleSubmit} style={{ padding: "24px", display: "flex", flexDirection: "column", gap: 14, height: "100%" }}>
      {formTitle && (
        <div style={{ fontSize: "20px", fontWeight: 700, marginBottom: 4, color: darkBg ? "#fff" : "#212529" }}>
          {formTitle}
        </div>
      )}
      {fields.name && (
        <div>
          <label style={labelStyle}>Name</label>
          <input required style={inputStyle} value={formValues.name || ""} onChange={e => handleChange("name", e.target.value)} placeholder="Your name" />
        </div>
      )}
      {fields.email && (
        <div>
          <label style={labelStyle}>Email</label>
          <input required type="email" style={inputStyle} value={formValues.email || ""} onChange={e => handleChange("email", e.target.value)} placeholder="you@email.com" />
        </div>
      )}
      {fields.phone && (
        <div>
          <label style={labelStyle}>Phone</label>
          <input style={inputStyle} value={formValues.phone || ""} onChange={e => handleChange("phone", e.target.value)} placeholder="+27 000 000 0000" />
        </div>
      )}
      {fields.subject && (
        <div>
          <label style={labelStyle}>Subject</label>
          <input style={inputStyle} value={formValues.subject || ""} onChange={e => handleChange("subject", e.target.value)} placeholder="Subject" />
        </div>
      )}
      {fields.location && locationOptions.length > 0 && (
        <div>
          <label style={labelStyle}>{locationLabel}</label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {locationOptions.map((opt) => {
              const active = (formValues.location || locationOptions[0]) === opt;
              return (
                <label
                  key={opt}
                  style={{
                    flex: locationOptions.length <= 3 ? 1 : undefined,
                    display: "flex", alignItems: "center", gap: 8, cursor: "pointer",
                    padding: "10px 14px", borderRadius: 8, fontSize: 14,
                    border: `1px solid ${active ? "var(--bs-success, #2BB3CC)" : darkBg ? "rgba(255,255,255,0.2)" : "#ced4da"}`,
                    background: active ? (darkBg ? "rgba(43,179,204,0.18)" : "#D6F1F7") : (darkBg ? "rgba(255,255,255,0.07)" : "#fff"),
                    color: darkBg ? "#fff" : "#212529",
                  }}
                >
                  <input type="radio" name="location" value={opt} checked={active} onChange={() => handleChange("location", opt)} style={{ accentColor: "var(--bs-success, #2BB3CC)" }} />
                  <span>{opt}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}
      {fields.date && (
        <div>
          <label style={labelStyle}>{dateLabel}</label>
          <input type="date" style={inputStyle} value={formValues.date || ""} onChange={e => handleChange("date", e.target.value)} />
        </div>
      )}
      {fields.message && (
        <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
          <label style={labelStyle}>Message</label>
          <textarea
            required
            rows={4}
            style={{ ...inputStyle, resize: "vertical", flex: 1 }}
            value={formValues.message || ""}
            onChange={e => handleChange("message", e.target.value)}
            placeholder="Your message…"
          />
        </div>
      )}
      {error && <div style={{ fontSize: "13px", color: "#dc3545" }}>{error}</div>}
      <button
        type="submit"
        disabled={loading}
        style={{
          padding: "10px 24px", background: "var(--bs-success, #22c55e)", color: "#fff",
          border: "none", borderRadius: 6, fontWeight: 600, fontSize: "14px", cursor: loading ? "not-allowed" : "pointer",
          opacity: loading ? 0.7 : 1,
        }}
      >
        {loading ? "Sending…" : submitLabel}
      </button>
    </form>
  );
}

/** Enhanced stats block — animated countUp + style variants (stacked / counter / row-dividers) */
function StatsBlockEnhanced({ c, tc }: { c: FlexibleElement["content"]; tc: string }) {
  const numRef     = useRef<HTMLSpanElement>(null);
  const animDone   = useRef(false);
  const numStr     = c.statsNumber || "0";
  const prefix     = c.statsPrefix || "";
  const suffix     = c.statsSuffix || "";
  const dispSuffix = c.statsDisplaySuffix || c.statsLabel || "";
  const duration   = c.statsCountDuration ?? 1600;
  const animate    = c.statsAnimateOnScroll !== false;
  const variant    = c.statsStyleVariant || "stacked";
  const accentColor = c.statsAccentColor || "var(--bs-success, #22c55e)";

  useEffect(() => {
    if (!animate || !numRef.current) return;
    const match = numStr.match(/^(\d[\d,.]*)(.*)/);
    if (!match) return;
    const target = parseFloat(match[1].replace(/,/g, ""));
    if (isNaN(target)) return;
    const el = numRef.current;
    el.textContent = prefix + "0" + suffix;
    animDone.current = false;

    const obs = createEntranceObserver(([entry]) => {
      if (!isEntranceVisible(entry) || animDone.current) return;
      animDone.current = true;
      obs.disconnect();
      const start = performance.now();
      function step(now: number) {
        const t = Math.min((now - start) / duration, 1);
        const eased = 1 - Math.pow(1 - t, 3);
        el.textContent = prefix + Math.round(eased * target).toLocaleString() + suffix;
        if (t < 1) requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    });

    if (numRef.current.parentElement) obs.observe(numRef.current.parentElement);
    return () => obs.disconnect();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numStr, duration, animate]);

  if (variant === "stacked") {
    return (
      <div style={{ textAlign: "center" }}>
        <div style={{ fontSize: "clamp(48px, 6vw, 72px)", fontWeight: 700, color: accentColor, lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>
          <span ref={numRef}>{prefix}{numStr}{suffix}</span>
        </div>
        {dispSuffix && <p style={{ margin: "8px 0 0", fontSize: "13px", opacity: 0.65, color: tc, letterSpacing: "0.06em", textTransform: "uppercase" }}>{dispSuffix}</p>}
      </div>
    );
  }

  if (variant === "counter") {
    return (
      <div style={{ display: "flex", alignItems: "baseline", gap: "8px" }}>
        <span ref={numRef} style={{ fontSize: "clamp(36px, 5vw, 56px)", fontWeight: 700, color: tc, fontVariantNumeric: "tabular-nums" }}>
          {prefix}{numStr}{suffix}
        </span>
        {dispSuffix && <span style={{ fontSize: "13px", color: accentColor, fontWeight: 700 }}>{dispSuffix}</span>}
      </div>
    );
  }

  // row-dividers
  return (
    <div style={{ borderTop: `1px solid ${tc}22`, borderBottom: `1px solid ${tc}22`, padding: "16px 0" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
        <span ref={numRef} style={{ fontSize: "clamp(32px, 4vw, 48px)", fontWeight: 700, color: accentColor, fontVariantNumeric: "tabular-nums" }}>
          {prefix}{numStr}{suffix}
        </span>
        {dispSuffix && <span style={{ fontSize: "14px", color: tc, opacity: 0.7 }}>{dispSuffix}</span>}
      </div>
    </div>
  );
}

// ─── Designer block helpers ───────────────────────────────────────────────────

/**
 * BlockStyleInjector — mounts a bare style element and keeps its textContent
 * in sync with the css prop via a ref+effect.
 * Used to apply per-block customCss from the designer without global side-effects.
 */
function BlockStyleInjector({ css }: { css: string }) {
  const ref = useRef<HTMLStyleElement>(null);
  // Sync CSS string into the DOM node whenever the prop changes
  useEffect(() => { if (ref.current) ref.current.textContent = css; }, [css]);
  return <style ref={ref} />;
}

// ─── Designer Blocks Renderer (mockup format) ────────────────────────────────

/** Pixel coordinates and dimensions for a block within the designer canvas. */
type PixelPos = { x: number; y: number; w: number; h: number };

/**
 * Convert an absolute pixel value to a percentage of a canvas dimension.
 * Guards against non-finite inputs (e.g. undefined or NaN from JSON) by defaulting to 0.
 */
function pct(px: unknown, canvas: number): string {
  const n = isFinite(Number(px)) ? Number(px) : 0;
  return ((n / canvas) * 100).toFixed(3) + "%";
}

/**
 * Return the correct PixelPos for the current screen width using
 * the responsive breakpoints matching the designer canvas (mobile ≤575, tablet ≤991).
 * Falls back to the desktop pixelPos or a safe default if none is defined.
 */
function pickPos(block: { pixelPos?: PixelPos; tabletPos?: PixelPos; mobilePos?: PixelPos }, screenW: number): PixelPos {
  if (screenW <= 575 && block.mobilePos) return block.mobilePos;
  if (screenW <= 991 && block.tabletPos) return block.tabletPos;
  return block.pixelPos || { x: 0, y: 0, w: 300, h: 180 };
}

/**
 * Return the canonical canvas reference width for the active breakpoint.
 * This is needed to convert pixel positions to correct percentages — each
 * breakpoint has its own canvas width (mobile=375, tablet=768, desktop=variable).
 */
function canvasRefW(block: { pixelPos?: PixelPos; tabletPos?: PixelPos; mobilePos?: PixelPos }, desktopCW: number, screenW: number): number {
  if (screenW <= 575 && block.mobilePos) return 375;
  if (screenW <= 991 && block.tabletPos) return 768;
  return desktopCW;
}

/**
 * DesignerBlocksRenderer — parses the JSON blob saved by flexible-designer.html
 * and renders the contained blocks using the correct layout engine:
 *   - "free"  → absolute percentage-based positioning
 *   - "grid"  → CSS grid with row/col coordinates from block.position
 *   - preset  → flex fallback (single-row or stacked for multi-section mode)
 *
 * Tracks window width via state so blocks re-position correctly across breakpoints.
 * Renders a graceful error message if designerData fails to parse.
 */
// Resolve {{pkg.*}} tokens in a block's string props (+ string-array items like
// chips) and its sub-elements' props, using the block's bound package. Used for the
// mosaic render path (designerBlockToElement) so card heading/subheading/chips bind.
function resolveBlockTokens<T extends { props?: Record<string, unknown>; subElements?: SubEl[] }>(block: T, pkg: PackageLike | null | undefined): T {
  if (!pkg) return block;
  const resolveProps = (props?: Record<string, unknown>) => props
    ? Object.fromEntries(Object.entries(props).map(([k, v]) => [
        k,
        typeof v === "string" ? resolvePackageTokens(v, pkg)
          : Array.isArray(v) ? v.map((x) => (typeof x === "string" ? resolvePackageTokens(x, pkg) : x))
          : v,
      ]))
    : props;
  return {
    ...block,
    props: resolveProps(block.props),
    subElements: block.subElements?.map((s) => ({ ...s, props: resolveProps(s.props) as Record<string, unknown> })),
  };
}

// ── Full-bleed volt background ──────────────────────────────────────────────
// A volt block flagged props.fullBleed is a decorative full-section background:
// it is lifted OUT of the in-grid block flow and drawn once by the section body as
// a section-level layer BELOW the z-11 content wrapper (see FullBleedVoltLayer), so
// the section's other blocks automatically sit on top with no manual z-index.
// The same predicate is used to (a) collect these blocks in the section body and
// (b) skip them in DesignerBlocksRenderer, so they render exactly once. voltId is
// required — a full-bleed volt with no voltId stays in-grid (shows its placeholder).
//
// STRICT, explicit-flag-only — deliberately. This predicate drives PROMOTION out of
// the normal content plate into the section-level FullBleedVoltLayer (pointer-events:
// none, aria-hidden, rendered under the section's own background image). The Designer
// never performs that promotion for a block the author didn't explicitly flag — it
// only changes an un-flagged block's fit (contain vs cover); the block stays in place,
// interactive, at its own z-index. A 2026-09-30 branch tried feeding this function a
// geometry fallback (any block whose box happens to cover its canvas) so it would
// promote un-flagged blocks too; that broke every ordinary un-flagged full-canvas Volt
// (e.g. a hero CTA over a background photo) — dead link (pointer-events:none), possible
// invisibility (painted under the section bg), lost z-order, and drift from content
// that applies headerOffset/navbar-guide shift which this layer ignores. Reverted same
// day. The geometry fallback for FIT (cover vs contain) still lives in case "volt" below
// via resolveVoltFullBleed()/freeGeometry — that part is correct and unrelated to this
// promotion decision. See flexible-full-bleed-volt.test.ts for the regression test.
// Exported (2026-09-30, additive-only — every internal call site is unaffected) solely so
// flexible-full-bleed-volt.test.ts can assert this predicate's own behavior directly,
// rather than only the pure resolveVoltFullBleed() helper it deliberately does NOT call —
// see this file's own regression comment above for why the distinction matters.
export function isFullBleedVolt(b: { type?: string; props?: Record<string, unknown> } | undefined): boolean {
  return !!b && b.type === "volt" && !!b.props?.fullBleed && !!b.props?.voltId;
}

// Renders a full-bleed volt as a section-level background layer: absolute, covering
// the whole <section> (inset:0), pointerEvents:none so content above stays clickable
// (decorative background — matches the section bg image/gradient layers). Uses
// VoltBlock fitMode="cover" (#85) to fill the section box. Slot-building mirrors the
// in-grid volt case (kept inline to leave that case byte-for-byte unchanged).
//
// overflow:hidden on the wrapper (below) is NOT redundant with VoltBlock's own
// internal clipping. VoltBlock (fitMode="cover") only clips to ITS OWN container when
// the volt's canvasOverflow !== "visible"; a volt authored with canvasOverflow:"visible"
// (an intentional per-design "let this layer bleed past the canvas edge" option)
// deliberately sets its own container to overflow:"visible" and relies on an ANCESTOR
// for the real clip boundary. FLEXIBLE sections get wrapped in TriangleSectionWrapper
// whenever section.triangleEnabled, which sets the <section>'s own overflow to
// "visible" via direct DOM style (so the triangle shape can bleed upward into the
// PREVIOUS section) — without an independent overflow:hidden here, a full-bleed volt
// with canvasOverflow:"visible" on a triangleEnabled section would render fully
// unclipped, visibly bigger than / cut off from its section's real box. Same class of
// bug as f7b4acd (DynamicSection.tsx's whole-section-Volt layer) and mirrors the
// backgroundVoltId layer above (line ~854), which already carries this overflow:hidden.
function FullBleedVoltLayer({ props: p }: { props: Record<string, unknown> }) {
  const voltId = p.voltId as string | undefined;
  if (!voltId) return null;
  const nested = (p.slots && typeof p.slots === "object" ? p.slots : {}) as Record<string, string>;
  const voltSlots = {
    title:       (p.slotTitle as string)       || nested.title       || undefined,
    body:        (p.slotBody as string)        || nested.body        || undefined,
    imageUrl:    (p.slotImageUrl as string)    || nested.imageUrl    || undefined,
    imageAlt:    (p.slotImageAlt as string)    || nested.imageAlt    || undefined,
    actionLabel: (p.slotActionLabel as string) || nested.actionLabel || undefined,
    actionHref:  (p.slotActionHref as string)  || nested.actionHref  || undefined,
    badge:       (p.slotBadge as string)       || nested.badge       || undefined,
    icon:        (p.slotIcon as string)        || nested.icon        || undefined,
  };
  const productId = (p.productId as string) || undefined;
  return (
    <div aria-hidden="true" style={{ position: "absolute", inset: 0, overflow: "hidden", zIndex: 2, pointerEvents: "none" }}>
      <VoltBlock voltId={voltId} slots={voltSlots} fitMode="cover" productId={productId} />
    </div>
  );
}

function DesignerBlocksRenderer({
  designerData, darkBg, scrollStageZone, plateMode, bgImage, headerOffset, onDynamicScreensChange, resolvedContentMode,
  effectiveDesignerData, isBreakpointFallback, activeBreakpointKey,
}: {
  designerData: string | Record<string, unknown>;
  darkBg: boolean;
  scrollStageZone?: number;
  // ── Per-breakpoint independent layouts (2026-09-11) — the caller's ALREADY-RESOLVED
  // variant, passed down instead of re-derived here ──────────────────────────────────
  // FlexibleSectionRenderer (the parent) computes ONE canonical resolution — which
  // breakpoint is active, which variant blob is effective for it, and whether that's a
  // fallback to Desktop — ONCE, shared by every parent-level decision that must agree
  // with what this component renders (freePlateDesktop's section-height override and
  // background-image-skip gate, freeCanvas's multiLimit, fullBleedVolts, the lower-third
  // promotion split). When the caller passes these three props, the isFreeMode branch
  // below uses them DIRECTLY instead of independently calling resolveVariants()/
  // pickActiveVariant() itself — this is what makes divergence between the parent's
  // decisions and this component's own render impossible (previously: two separate
  // resolutions could disagree for a CUSTOMIZED Mobile variant, producing a doubled
  // background layer and a multi-mode section clipped to one screen — see
  // task-6-report.md's fix-up entry). Only the free-mode PLATE call sites (the base plate
  // and the promoted/"above lower third" plate) pass these, since only they have a
  // parent-level decision that needs to agree. The scroll-stage and in-wrapper/non-plate
  // call sites omit them (stay `undefined`) and fall back to this component's own local
  // resolution below, exactly as before these props existed — neither of those has any
  // competing parent-level decision to diverge from.
  effectiveDesignerData?: Record<string, unknown> | null;
  isBreakpointFallback?: boolean;
  activeBreakpointKey?: "desktop" | "tablet" | "mobile";
  // onDynamicScreensChange: contentMode === "dynamic" only. Reports the freshly-computed
  // "how many 100vh screens does this section need right now" number up to the parent
  // FlexibleSectionRenderer, which owns the actual <section> DOM node and applies it as a
  // CSS custom property (see the outer <section> style + globals.css [data-content-mode
  // "dynamic"]). Wired to the free-mode PLATE call site too (the one that actually
  // renders blocks in free mode and gets real reportBlockHeight() reports) — the
  // non-plate call site is gated OFF for free mode instead, since it always renders
  // null there and would otherwise report a permanently-stuck "1" and stomp the
  // plate's real value. Undefined for promoted-plate and scroll-stage, which don't
  // support Dynamic Content Height Mode.
  onDynamicScreensChange?: (screens: number) => void;
  // resolvedContentMode: the PARENT's already-resolved contentMode (section.contentMode ||
  // content.contentMode || "single") — the SAME value the outer <section>'s own
  // data-content-mode attribute uses. Passed down so dynamicMeta.isDynamic (below) checks
  // THIS instead of re-deriving its own copy from designerData.contentMode.
  //
  // Those two are NOT guaranteed to agree: FlexibleSectionEditorModal's "Content Height
  // Mode" toggle (Single/Multi/Dynamic) writes its choice to content.contentMode on save,
  // but designerData is a separately-maintained blob (round-tripped through the vanilla-JS
  // canvas editor) saved alongside it — nothing keeps designerData's OWN embedded
  // contentMode field in sync with the toggle. A section can end up with
  // content.contentMode: "dynamic" (correct, drives the visible DOM attribute) while
  // designerData.contentMode is still a stale "single" underneath it — which silently
  // gated dynamicScreens' entire computation to always return 1, no matter how tall the
  // content actually grew. Confirmed directly against production DB before this fix:
  // content.contentMode was "dynamic", content.designerData.contentMode was "single".
  // Falls back to designerData.contentMode only when this prop is genuinely absent (the
  // few call sites — free-mode plate, promoted-plate, scroll-stage — that don't pass it,
  // where dynamic mode was never in scope anyway).
  resolvedContentMode?: string;
  // plateMode: this is the SECTION-LEVEL free cover-plate instance (desktop). It owns the
  // desktop free render (bg image + blocks in one COVER-scaled box) and returns null on
  // mobile. The default (plateMode falsy) in-wrapper instance is the inverse: null on
  // desktop free, mobile reading-stack on mobile. Together they never double-render.
  plateMode?: boolean;
  // bgImage: section background image fields, drawn INSIDE the plate (free cover-plate only).
  // zoomLayer (2026-10-01, Phase 2 of "Reposition Background" — see resolveBgZoomLayer in
  // flexible-render-rules.js): non-null only when zoom > 100 for this breakpoint; null means
  // "render the plain cover background below exactly as before this feature" (byte-identical).
  // NOT applied to the multiRepeat tiling branch below — see that branch's own comment.
  bgImage?: { url?: string; size?: string; position?: string; repeat?: string; opacity?: number; maskCss?: string | null; multiRepeat?: boolean; zoomLayer?: { widthPct: number; heightPct: number; leftPct: number; topPct: number } | null };
  // headerOffset: px height of this section's separate CMS "Section Header" (measured live
  // by the caller), single content-mode only. The plate is a z-index-12 layer painted ABOVE
  // the z-index-11 .section-content-wrapper that holds that header, with no innate awareness
  // of it — without this the plate's own top-anchored content paints over the header text
  // whenever the two occupy the same vertical space (worse the more the heading wraps).
  // Insets the plate's top by this amount so the free canvas starts below the header instead.
  // 0/undefined (the default) reproduces the exact prior behaviour — every existing free-mode
  // section without a Section Header, and every multi-mode section, is untouched.
  headerOffset?: number;
}) {
  // Hooks must be called before any conditional returns
  const [screenW, setScreenW] = useState(typeof window !== "undefined" ? window.innerWidth : 1440);
  // Update screen width on resize so responsive positions re-calculate
  useEffect(() => {
    const onResize = () => setScreenW(window.innerWidth);
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Measured width of the free-mode stage container — drives the 1:1 scale factor so the
  // live section is a pixel-exact scaled copy of the designer canvas (see free-mode branch).
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageW, setStageW] = useState(0);
  // stageH is only consumed by the free cover-plate (plateMode) — it measures the SECTION
  // box height so the plate can be COVER-scaled (max of width/height ratios), not width-only.
  const [stageH, setStageH] = useState(0);
  // navH: the live navbar's real, unscaled height (Fix A, 2026-09-30 — navbar-guide-drift
  // fix). Read from the `--navbar-height` CSS custom property on <html>, which Navbar.tsx
  // keeps in sync (and app/layout.tsx sets before first paint) — never hardcoded, so this
  // stays correct if navbarStyle is ever "tall" (140) instead of "standard" (100). Default
  // 100 matches every existing `var(--navbar-height, 100px)` fallback already in this file.
  const [navH, setNavH] = useState(100);
  // useLayoutEffect (not useEffect): the initial clientWidth/clientHeight read must land
  // BEFORE the browser's first paint, not after it. useEffect fires post-paint, so the very
  // first frame renders at the stageW=0 fallback (window.innerWidth/innerHeight) and only
  // snaps to the real measured value on the NEXT frame -- a visible scale correction that,
  // combined with the content plate's will-change:transform compositing layer, intermittently
  // leaves the GPU-rasterized text looking soft (confirmed: 30-load real-browser sample showed
  // this pre-existing race in the c4535fa baseline too, at a lower incidence -- see the
  // 2026-09-28 price-digit crispness investigation). useLayoutEffect runs synchronously
  // before paint, so React flushes the corrected value in the same frame and the browser
  // never paints the stale estimate.
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // --navbar-height is a calc() (navbar + website notice bar offset). Its computed value
    // has var() substituted ("calc(100px + 63px)"), so the px terms are summed from the
    // string — no probe element, no forced layout.
    const readNavH = () => {
      const v = sumPxLengths(getComputedStyle(document.documentElement).getPropertyValue("--navbar-height"));
      if (v !== null) setNavH(v);
    };
    const ro = new ResizeObserver(() => { setStageW(el.clientWidth); setStageH(el.clientHeight); readNavH(); });
    ro.observe(el);
    // The notice bar appearing/disappearing (and the navbar style loading) only changes
    // <html>'s inline style — nothing resizes the stage — so re-read on that too.
    let lastKey = htmlNavStyleKey();
    const mo = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
      const key = htmlNavStyleKey();
      if (key === lastKey) return;
      lastKey = key;
      readNavH();
    });
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    setStageW(el.clientWidth);
    setStageH(el.clientHeight);
    readNavH();
    return () => { ro.disconnect(); mo?.disconnect(); };
  }, []);
  // Mount gate — the free-mode mobile reflow (screenW < 768) must only apply AFTER
  // hydration, otherwise SSR (which has no window) and the first client paint disagree
  // and React throws a hydration mismatch. Desktop scaled-stage renders identically on
  // both, so it stays the pre-mount default.
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  // ── Dynamic Content Height Mode ────────────────────────────────────────────
  // contentMode === "dynamic" reuses Multi's exact scroll-snap mechanic (a section is
  // still N×100vh, still scroll-snap-align:start/stop:normal — see globals.css
  // [data-content-mode="dynamic"]) but N is computed LIVE from whichever block reports the
  // tallest actually-rendered content, instead of being a fixed number the admin picked.
  // Two reporting channels feed the same blockHeights map:
  //  - "template" blocks (sandboxed iframe, opaque origin) report via postMessage — see
  //    TemplateBlock.tsx's onContentHeight / documented message contract.
  //  - "card-tabs"/"product-grid" blocks (same-origin React, no iframe boundary) report via
  //    a ResizeObserver on their own rendered container — see DesignerBlock below.
  // A section can hold >1 dynamic-capable block; height is driven by whichever block
  // CURRENTLY reports the tallest content, so one block shrinking (e.g. switching to a
  // shorter tab) never incorrectly shrinks the section out from under a still-tall sibling.
  const dynamicMeta = useMemo(() => {
    try {
      // Per-breakpoint independent layouts (2026-09-11): prefer the caller's already-
      // resolved effectiveDesignerData prop when provided (currently only the free-mode
      // plate call site, which is also the only one that ever wires onDynamicScreensChange
      // — see that prop's own doc comment) over re-parsing designerData's raw top level.
      // Reading the raw top level here would silently see `undefined` multiLimit for a
      // genuinely per-breakpoint-wrapped free-mode section — the admin's configured safety
      // CAP would incorrectly fall back to the default 5 instead of whichever breakpoint
      // variant is actually live, even though isDynamic (below) is already correctly
      // gated inert for free-mode sections downstream (see the main try block's own
      // `isDynamic = dynamicMeta.isDynamic && !isFreeMode`) — dynamicScreens/cap are
      // computed and reported UP to the parent independently of that gate, so a stale cap
      // here was a real (if narrow) bug for a free+dynamic section combo, not inert.
      //
      // Discriminator: `activeBreakpointKey !== undefined`, the SAME one the isFreeMode
      // branch below uses (not `effectiveDesignerData !== undefined`) — a caller that opts
      // into the shared resolution always passes all three props together (see this
      // component's own props doc comment), so using one consistent discriminator
      // everywhere means a future call site that only passes one of the three props can't
      // silently take mixed "resolved here, local there" paths.
      const d = activeBreakpointKey !== undefined
        ? (effectiveDesignerData ?? null)
        : (typeof designerData === "string" ? JSON.parse(designerData) : designerData);
      const cap = Number((d as Record<string, unknown>)?.multiLimit);
      return {
        // Prefer the parent's already-resolved contentMode (see resolvedContentMode's own
        // doc comment above) — falls back to designerData's own copy only when the caller
        // genuinely didn't pass one.
        isDynamic: (resolvedContentMode ?? (d as Record<string, unknown>)?.contentMode) === "dynamic",
        // Reuses the existing multiLimit field/UI as the safety cap — defaults to 5
        // screens when the admin hasn't set one for a Dynamic section.
        cap: cap > 0 ? cap : 5,
      };
    } catch { return { isDynamic: false, cap: 5 }; }
  }, [designerData, resolvedContentMode, effectiveDesignerData, activeBreakpointKey]);
  const [blockHeights, setBlockHeights] = useState<Record<string, number>>({});
  const reportBlockHeight = useCallback((blockId: string, px: number) => {
    if (!Number.isFinite(px) || px <= 0) return;
    setBlockHeights((prev) => (prev[blockId] === px ? prev : { ...prev, [blockId]: px }));
  }, []);
  // Viewport height, tracked live (mirrors screenW above) — needed to convert a reported
  // px height into a count of 100vh "screens". Only tracked while dynamic mode is active.
  const [viewportH, setViewportH] = useState(typeof window !== "undefined" ? window.innerHeight : 900);
  useEffect(() => {
    if (!dynamicMeta.isDynamic) return;
    const onResize = () => setViewportH(window.innerHeight);
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, [dynamicMeta.isDynamic]);
  const dynamicScreens = useMemo(() => {
    if (!dynamicMeta.isDynamic) return 1;
    const tallest = Object.values(blockHeights).reduce((m, v) => Math.max(m, v), 0);
    // Before any block has reported a height (SSR / first paint), fall back to a single
    // screen — must never be NaN or 0vh. Once a report arrives, clamp the computed need
    // into [1, cap]; beyond the cap the section stops growing and the outer <section>'s
    // fixed max-height + overflow:hidden (globals.css) clips the rest — the same fallback
    // behavior Single mode already uses for oversized content, reused as-is here.
    if (tallest <= 0) return 1;
    return Math.max(1, Math.min(dynamicMeta.cap, Math.ceil(tallest / Math.max(viewportH, 1))));
  }, [dynamicMeta, blockHeights, viewportH]);
  useEffect(() => {
    onDynamicScreensChange?.(dynamicScreens);
  }, [dynamicScreens, onDynamicScreensChange]);

  // ── Coverage-plugin package binding ───────────────────────────────────────
  // Collect every package referenced by a bound card, fetch them once, and expose
  // a map so {{pkg.*}} tokens resolve in the mosaic render path.
  const packageIds = useMemo(() => {
    try {
      const d = typeof designerData === "string" ? JSON.parse(designerData) : designerData;
      const ids = new Set<string>();
      for (const b of ((d?.blocks as Array<{ props?: { packageId?: string } }>) || [])) {
        if (b?.props?.packageId) ids.add(String(b.props.packageId));
      }
      return [...ids];
    } catch { return []; }
  }, [designerData]);
  const [packageMap, setPackageMap] = useState<Record<string, PackageLike>>({});
  useEffect(() => {
    if (packageIds.length === 0) { setPackageMap({}); return; }
    let alive = true;
    fetch(`/api/packages?ids=${packageIds.join(",")}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive && d?.packages) setPackageMap(Object.fromEntries((d.packages as PackageLike[]).map((pp) => [pp.id, pp]))); })
      .catch(() => {});
    return () => { alive = false; };
  }, [packageIds]);

  // ── Google Font loading ───────────────────────────────────────────────────
  // The designer stores a chosen font as props.fontFamily (e.g. "'Poppins', sans-serif")
  // and the render path applies it as CSS — but nothing LOADS the webfont in the
  // published page. Without the stylesheet the browser falls back to the default
  // family, so a saved font appears to "revert to default" on save/reload.
  // Collect every family referenced by blocks + sub-elements and inject the
  // matching Google Fonts stylesheet once (guarded by a derived id).
  // TODO(custom-fonts): user-UPLOADED font files (not Google Fonts) need a stored
  // @font-face source (URL/API) before they can load here — out of scope for now.
  // Each family is loaded with the UNION of weights actually used by elements of
  // that family (plus 400/700 defaults) — requesting only 400;700 made e.g. a
  // fontWeight 300 paragraph fall back to synthetic/400, wrapping differently
  // than the designer canvas (#90).
  // 2026-09-25: family/weight collection, the css2 URL and the <link> injection are now the
  // SHARED collectFontRequests / ensureGoogleFontLinks (flexible-render-rules.js) — the Designer
  // canvas loads its fonts through the very same functions, where it used to keep its own copy
  // that requested only 400;700 (so a weight-300 paragraph wrapped differently on canvas than here).
  const designerFonts = useMemo(() => {
    try {
      // Per-breakpoint independent layouts (2026-09-11): a per-breakpoint-wrapped free-mode
      // section's font-bearing blocks can differ PER VARIANT, so collect from ALL THREE variants
      // (not just whichever one currently renders) — a font used only on the Mobile variant is
      // then loaded before a desktop->mobile resize needs it. A legacy flat blob resolves to
      // desktop-only (tablet/mobile null), a no-op superset of the old single-parse behaviour.
      const resolved = resolveVariants(designerData);
      type FontBlock = { props?: Record<string, unknown>; subElements?: Array<{ props?: Record<string, unknown> }> };
      return collectFontRequests(
        [resolved.desktop, resolved.tablet, resolved.mobile].map((v) => (v?.blocks as FontBlock[] | undefined) ?? null)
      );
    } catch { return []; /* parse errors handled in the render try/catch below */ }
  }, [designerData]);
  useEffect(() => {
    ensureGoogleFontLinks(document, designerFonts);
  }, [designerFonts]);

  try {
    const data = typeof designerData === 'string' ? JSON.parse(designerData) : designerData;
    // Per-breakpoint independent layouts (2026-09-11): `data` may be either the legacy
    // flat shape or the new {variant:"per-breakpoint", desktop, tablet, mobile} wrapper
    // (Task 5) — the SECTION-LEVEL reads immediately below (blocks-existence check,
    // isFreeMode/grid/mosaic detection) must resolve against the canonical DESKTOP
    // variant, matching what "data" meant here before this feature existed (see
    // resolveTopLevelDesignerData's own doc comment for why desktop is always correct for
    // these specific reads). A legacy flat blob round-trips byte-identically, so every
    // existing/grid/mosaic section is completely unaffected. The per-BREAKPOINT selection
    // (which variant's OWN blob actually renders) happens separately, further down inside
    // the isFreeMode branch below.
    const topLevelData = resolveTopLevelDesignerData(data);
    const blocks: Array<{
      id: number; type: string;
      position?: { row: number; col: number; colSpan?: number; rowSpan?: number; section?: number };
      verticalAlign?: "top" | "center" | "bottom";
      pixelPos?: PixelPos;
      tabletPos?: PixelPos;
      mobilePos?: PixelPos;
      props?: Record<string, unknown>;
      subElements?: SubEl[];
      // zIndex: stacking order the Designer canvas already paints by (see
      // flexible-designer.html createBlockElement(), which sets a real CSS
      // z-index from this same field). Previously unused here — this renderer
      // painted purely in array order (implicit z-index:auto) instead, so a
      // block whose zIndex diverged from its array position (e.g. after
      // duplicate/"send to back") stacked correctly on the canvas but
      // backwards on the live page/admin preview.
      zIndex?: number;
    }> = (topLevelData?.blocks as any) || [];

    // Nothing to render — return null to avoid empty DOM nodes
    if (blocks.length === 0) {
      return null;
    }

    const isFreeMode = topLevelData?.positionMode === "free" || topLevelData?.layoutType === "free";
    // Same resolvedContentMode-over-designerData preference as dynamicMeta.isDynamic above,
    // and for the identical reason — data.contentMode is designerData's own possibly-stale
    // embedded copy (see resolvedContentMode's doc comment on this component's props).
    // Multi mode has the exact same latent bug Dynamic mode had: a section correctly
    // switched to "multi" via content.contentMode, whose designerData blob wasn't updated
    // to match, would silently compute isMulti as false here and use the wrong (single-
    // screen) height math despite showing as Multi everywhere else.
    const isMulti    = (resolvedContentMode ?? data.contentMode) === "multi";
    // Dynamic mode is scoped to the non-free designer layout (same path Multi's own
    // containerH/multiLimit logic lives in) — dynamicMeta/dynamicScreens are computed by
    // the unconditional hooks above (must run before this try block's early returns).
    const isDynamic  = dynamicMeta.isDynamic && !isFreeMode;
    // multiLimit defines how many 100vh screens the section spans in multi mode
    const multiLimit = isMulti ? (data.multiLimit || 1) : 1;
    // -1 = mobile signal: show all zones stacked, normal multi layout
    const isMobileScrollStage = scrollStageZone === -1;
    // In scroll stage desktop mode use 100% so content fills the sticky column (prevents internal scroll)
    const isScrollStage = scrollStageZone !== undefined && !isMobileScrollStage;
    // Single sections: use calc to fill the padding-adjusted content area so the grid
    // doesn't overflow .section-content-wrapper and get clipped by overflow:hidden.
    // The CSS vars --section-pt / --section-pb are set as inline styles on the <section> element
    // and cascade down here, so they resolve correctly at every viewport.
    // Use max() to match the actual padding-top applied by .section-content-wrapper
    // (which enforces min 100px navbar clearance via max(--section-pt, --navbar-height)).
    // Without this, the grid is taller than available space and content spills out.
    // Dynamic: same `N × 100vh` formula as Multi, but N (dynamicScreens) is the LIVE
    // computed value from reported block heights, not the admin's fixed multiLimit.
    const containerH = isScrollStage
      ? "100%"
      : isDynamic
        ? `${dynamicScreens * 100}vh`
        : (isMulti ? `${multiLimit * 100}vh` : "calc(100vh - max(var(--section-pt, 100px), var(--navbar-height, 100px)) - var(--section-pb, 80px))");
    // Full-bleed volt blocks are promoted to section-level background layers by the
    // parent section body (FullBleedVoltLayer); drop them from the in-grid flow here so
    // they render once — behind the other blocks — instead of twice. Non-full-bleed
    // volts and every other block type are untouched.
    const gridBlocks = blocks.filter(b => !isFullBleedVolt(b));
    // Filter blocks to active zone when in scroll stage desktop mode
    const filteredBlocks = isScrollStage
      ? gridBlocks.filter(b => (b.position?.section ?? 0) === scrollStageZone)
      : gridBlocks;

    // ── Mosaic layout mode (legacy parity) ────────────────────────────────
    // designerData authored in mosaic mode — including payloads synthesised from a
    // legacy `content.elements` mosaic section — renders through the SAME
    // MosaicLayout / FlexibleElementRenderer used by the legacy `content.elements`
    // path. Reusing the existing renderer guarantees byte-identical output (chips,
    // card styles, gridAutoRows) with no duplicated layout/card code.
    // Guard: only fires when mosaic is explicitly declared, so existing grid/preset/
    // free designerData sections are completely unaffected.
    if ((data.layout as { layoutMode?: string } | undefined)?.layoutMode === "mosaic" || data.layoutType === "mosaic") {
      const mosaicEls = filteredBlocks.map((b) => {
        const pkg = b.props?.packageId ? packageMap[String(b.props.packageId)] : null;
        return designerBlockToElement(resolveBlockTokens(b, pkg));
      });
      const mLayout = data.layout as { gridAutoRows?: number; gridGap?: number } | undefined;
      return (
        <MosaicLayout
          elements={mosaicEls}
          layout={{ gridAutoRows: mLayout?.gridAutoRows, gridGap: mLayout?.gridGap }}
          darkBg={darkBg}
        />
      );
    }

    // ── Free / absolute positioning mode — 1:1 SCALED STAGE ────────────────
    // The designer canvas is a fixed cw×ch px stage with px fonts. To render EXACTLY like
    // the designer at any viewport, we reproduce that stage in absolute PX (children exactly
    // as designed) and scale the WHOLE stage by (containerWidth / cw). The live section is
    // then a pixel-exact scaled photograph of the canvas — identical wrapping, sizes and
    // positions at every width. (Percent-positions + px-fonts could never be 1:1; that drift
    // was the recurring "designer ≠ live" bug.)
    if (isFreeMode) {
      // Per-breakpoint independent layouts (2026-09-11): prefer the CALLER's already-
      // resolved effectiveDesignerData/isBreakpointFallback/activeBreakpointKey props
      // (computed ONCE by FlexibleSectionRenderer, shared with its own parent-level
      // decisions — see this component's own props doc comment for the full rationale and
      // the bug this fixes) over independently re-deriving them here. `activeBreakpointKey`
      // (the prop) is the discriminator: it is only ever passed by call sites that opt into
      // the shared resolution, so its presence/absence cleanly decides which path runs.
      // Falls back to this branch's OWN local resolution — exactly as before these props
      // existed — for call sites that don't pass them (scroll-stage, the in-wrapper/non-
      // plate instance), neither of which has a competing parent-level decision to diverge
      // from. Local names deliberately differ from the prop names above (resolved* prefix)
      // to avoid shadowing confusion between "what the caller passed" and "what this
      // branch is actually using".
      let resolvedActiveBreakpointKey: "desktop" | "tablet" | "mobile";
      let effectiveData: Record<string, unknown> | null;
      let resolvedIsBreakpointFallback: boolean;
      if (activeBreakpointKey !== undefined) {
        resolvedActiveBreakpointKey = activeBreakpointKey;
        effectiveData = effectiveDesignerData ?? null;
        resolvedIsBreakpointFallback = !!isBreakpointFallback;
      } else {
        // mounted/screenW are already read further up this same function for the
        // FreeReflowStack gate below — reuse them here rather than re-deriving.
        resolvedActiveBreakpointKey = pickBreakpointForWidth(
          mounted ? screenW : 1920 // pre-mount/SSR: assume desktop-width, matching this file's existing SSR-safe "pre-mount counts as desktop" convention used elsewhere (see freePlateDesktop's own comment)
        );
        const picked = pickLiveVariant(resolveVariants(data), resolvedActiveBreakpointKey, "desktop");
        effectiveData = picked.data;
        resolvedIsBreakpointFallback = picked.isFallback;
      }

      // Shadow the outer, desktop-only blocks/isMulti/multiLimit/gridBlocks/filteredBlocks
      // (declared above, shared with the grid/mosaic branches) with THIS breakpoint's own
      // values, for the rest of this block's body only — the outer declarations (used by
      // containerH and the grid/mosaic branches above this isFreeMode check) are completely
      // untouched. Every existing line below that already reads these same names (the
      // FreeReflowStack call, the block-rendering map, etc.) picks up the resolved values
      // automatically, with zero further changes needed at those usage sites.
      const blocks: Array<{
        id: number; type: string;
        position?: { row: number; col: number; colSpan?: number; rowSpan?: number; section?: number };
        verticalAlign?: "top" | "center" | "bottom";
        pixelPos?: PixelPos;
        tabletPos?: PixelPos;
        mobilePos?: PixelPos;
        props?: Record<string, unknown>;
        subElements?: SubEl[];
        zIndex?: number;
      }> = (effectiveData?.blocks as any) || [];
      // Same resolvedContentMode-over-variant-data preference the outer isMulti uses above
      // (see its own comment) — resolvedContentMode (content.contentMode, the CMS "Content
      // Height Mode" toggle) is a single section-wide field stored OUTSIDE designerData,
      // untouched by this feature, so it still wins when the caller passes one (true for
      // both free-mode call sites today). When absent, a variant is free to declare its OWN
      // contentMode independent of Desktop's, per this feature's spec (e.g. Desktop
      // multi-3-screen, Mobile single-screen).
      const isMulti = (resolvedContentMode ?? effectiveData?.contentMode) === "multi";
      const multiLimit = isMulti ? ((effectiveData?.multiLimit as number) || 1) : 1;
      const gridBlocks = blocks.filter(b => !isFullBleedVolt(b));
      const filteredBlocks = isScrollStage
        ? gridBlocks.filter(b => (b.position?.section ?? 0) === scrollStageZone)
        : gridBlocks;

      const cw = resolveCanvasDim(effectiveData?.designerCanvasW, 1440);
      const ch = resolveCanvasDim(effectiveData?.designerCanvasH, DESIGN_H);
      // FREE+MULTI plates span multiLimit stacked 100vh bands sharing ONE cw×chTotal
      // coordinate space (matches the Designer canvas's own designerCanvasH*multiLimit
      // sizing, public/flexible-designer.html:2677-2678) — chTotal is the FULL plate
      // extent used for the background/content box heights below. Single mode leaves
      // multiLimit===1 so chTotal===ch, a no-op.
      const chTotal = isMulti ? ch * multiLimit : ch;

      // Smart, readable reflow ONLY for an UNDESIGNED Tablet/Mobile (still showing Desktop's blob as a
      // fallback) — see usesReflowLayout. A section with its OWN authored Tablet/Mobile layout renders it as
      // a real independent scaled-stage plate below, same as desktop, NOT reflowed. The SAME shared function
      // drives the parent's section-height model, so the two can never disagree.
      if (mounted && usesReflowLayout(resolvedActiveBreakpointKey, resolvedIsBreakpointFallback)) {
        if (plateMode) return null;
        return (
          <FreeReflowStack
            blocks={filteredBlocks}
            designerCanvasW={cw}
            containerW={stageW || screenW || cw}
            darkBg={darkBg}
          />
        );
      }

      // ── Desktop free = TRUE 1:1 PLATE ───────────────────────────────────────
      // The section-level plateMode instance draws on desktop; the in-wrapper instance draws
      // nothing (the plate lives at section level so it fills the section box, not the padded
      // content wrapper — that is what keeps the live render registered with the design box).
      if (!plateMode) return null;
      // Two render modes, branched on isMulti:
      //
      // MULTI: WIDTH-ONLY scale = a truthful 1:1 render. Plate width after scale = cw·(stageW/cw)
      //   = stageW = the section content width, so the plate fills the width EXACTLY. The section
      //   is separately grown to the SCALED design height (aspect-ratio on the <section>, above),
      //   so the WHOLE design is visible with no crop and no zoom. Top-left anchored, no centering.
      //   Multi mode has no fixed-height contract to protect (multiLimit already lets it span
      //   N×100vh), so growing it to the design's true height is safe.
      //
      // SINGLE (and any other free-canvas content mode, e.g. an unsupported "dynamic" free
      //   combination): contain-fit, the WHOLE design visible, box never grown or shrunk (the
      //   100vh hard boundary). The background image and the content blocks (cards, text,
      //   buttons — anything the visitor reads or clicks) are still TWO SEPARATE layers
      //   (user directive, 2026-09-04: "the bg and product cards are two separate things"):
      //   - CONTENT layer (every breakpoint): uniform scale = min(width ratio, height ratio),
      //     top-anchored, so cards/buttons/text keep their true aspect ratio.
      //   - BACKGROUND layer, DESKTOP (>= 992px): exactly what it always was — a canvas-sized
      //     (cw x ch) plate under scale(sx, sy) that fills the stage box, whole image visible,
      //     the same picture the Designer canvas shows (the owner-accepted mild stretch on an
      //     off-ratio window). Restored 2026-09-25: a uniform cover here cropped ~21% of the photo
      //     at 1920x950 and moved it out of register with the canvas.
      //   - BACKGROUND layer, TABLET/MOBILE: since 2026-09-25 a plate of (stageW/scale) x
      //     (stageH/scale) canvas units under the SAME uniform scale as the content, so it covers
      //     the whole stage box and `background-size: cover` + the owner's saved focal point
      //     resolve against the real section box. The old scale(sx, sy) stretched a photo ~14% at
      //     768x1024 and ~36% at 800x1280 and drifted out of register with the content.
      // All of it comes from ONE shared function, computeStageFit (flexible-render-rules.js) —
      // the Designer's own fit-to-panel zoom uses it too, so canvas and live cannot disagree.
      const sw = stageW || (typeof window !== "undefined" ? window.innerWidth : cw);
      // Mobile-only upper clamp (see MOBILE_PLATE_MAX_SCALE doc comment) — desktop/tablet
      // are intentionally left unclamped (computeStageFit treats Infinity as "no clamp").
      const plateMaxScale = resolvedActiveBreakpointKey === "mobile" ? MOBILE_PLATE_MAX_SCALE : Infinity;
      // Stage height: measured once mounted; before that a single section fills the viewport and a
      // multi section is exactly as tall as the design scaled to the width (its aspect-ratio height).
      const sh = stageH || (isMulti
        ? (sw * chTotal) / cw
        : (typeof window !== "undefined" ? window.innerHeight : ch));
      // Navbar-guide-drift fix (Fix A, 2026-09-30) — scoped to exactly single-mode content,
      // same as the Designer's own frame guides (never multi, never dynamic): those are the
      // only modes where a fixed-height 100vh box can genuinely hide content under the
      // navbar's fixed overlay. Mirrors the same resolvedContentMode-over-variant-data
      // preference isMulti above already uses (see its own comment) rather than re-deriving
      // a third copy of that fallback.
      const navGuideActive = (resolvedContentMode ?? (effectiveData?.contentMode as string | undefined)) === "single";
      // navCover: how many CSS px of the live navbar's fixed overlay actually reach into this
      // stage — 0 once headerOffset (a CMS Section Header, already measured above this plate)
      // pushes the plate's own top past the navbar's bottom edge.
      const navCover = navGuideActive ? Math.max(0, navH - (headerOffset || 0)) : 0;
      const fit = computeStageFit({
        cw, ch: chTotal, vw: sw, vh: sh, mode: isMulti ? "multi" : "single", maxScale: plateMaxScale,
        breakpoint: resolvedActiveBreakpointKey,
        ...(navGuideActive ? { navGuide: FRAME_GUIDE_NAV, navCover } : {}),
      });
      // fit.scale is already rounded to 4dp inside computeStageFit — a real device width divided by
      // an authored canvas width is essentially never a clean number, and an unrounded scale (e.g.
      // matrix(1.06556,0,0,1.06556,0,0)) renders text visibly soft (confirmed in a real browser).
      const contentTransform = `scale(${fit.scale})`;
      const contentLeft = fit.contentLeft;
      // Per-band "Repeat per section" tiling (multi only) keeps its own cw x chTotal plate under the one width-only scale.
      const repeatBgTransform = `scale(${fit.scale})`;
      return (
        <div ref={stageRef} data-fx-stage="" style={{
          position: "absolute",
          top: headerOffset || 0,
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 12,
          overflow: "hidden",
          pointerEvents: "none",
        }}>
          {/* Background layer — UNIFORM scale, covers the whole stage box (see the doc comment
              above for why this is intentionally split from the content layer). */}
          {bgImage?.url && (
            isMulti && bgImage.multiRepeat ? (
              // "Repeat per section" (opt-in, default false — free+multi/dynamic only):
              // tile the SAME image once per 100vh band instead of stretching one copy
              // across the whole multiLimit-band design. Geometry computed by the shared
              // module so this stays in sync with flexible-designer.html's identical
              // repeat branch in applySectionBgToCanvas() (ONE SYSTEM PER CONCERN — see
              // flexible-render-rules.js's own doc comment on computeMultiBgLayers).
              // repeatBgTransform is applied ONCE, to this OUTER wrapper only — never per-band
              // — so each band's top offset scales correctly instead of the scale
              // compounding a second time on top of an already-scaled offset.
              //
              // NOTE (2026-10-01): bgImage.zoomLayer is deliberately NOT consulted in this
              // branch — the zoom slider has no effect while "Repeat per section" is active.
              // Wiring zoom into per-band tiling needs computeMultiBgLayers' return shape
              // (and this branch's AND flexible-designer.html's matching repeat branch) to
              // support a nested wrapper per band, not just flat CSS props — a larger,
              // separately-scoped change (see this feature's PR description). Safe no-op:
              // the stored zoom value round-trips fine, it's simply inert here.
              <div aria-hidden="true" data-fx-bg="" style={{
                position: "absolute", left: 0, top: 0,
                width: cw, height: chTotal,
                transform: repeatBgTransform,
                transformOrigin: "top left",
                zIndex: 0,
                pointerEvents: "none",
              }}>
                {computeMultiBgLayers({
                  ch, multiLimit, repeat: true,
                  bgImageUrl: bgImage.url,
                  bgImageSize: bgImage.size,
                  bgImagePosition: bgImage.position,
                  bgImageRepeat: bgImage.repeat,
                  bgImageOpacity: bgImage.opacity,
                  maskCss: bgImage.maskCss,
                }).map((layer, i) => (
                  <div key={i} aria-hidden="true" style={{
                    position: "absolute", left: 0, top: layer.top,
                    width: cw, height: layer.height,
                    backgroundImage: layer.backgroundImage,
                    backgroundSize: layer.backgroundSize,
                    backgroundPosition: layer.backgroundPosition,
                    backgroundRepeat: layer.backgroundRepeat,
                    opacity: layer.opacity,
                    ...(layer.maskCss ? { maskImage: layer.maskCss, WebkitMaskImage: layer.maskCss } : {}),
                    pointerEvents: "none",
                  }} />
                ))}
              </div>
            ) : bgImage.zoomLayer ? (
              // Zoom > 100 (resolveBgZoomLayer) — this box keeps the EXACT same left/top/
              // width/height/transform as the plain branch below (so the anisotropic
              // scale(sx,sy)/uniform-cover transform this box already carries is completely
              // unaffected), but becomes a CLIP container for an oversized CHILD layer
              // instead of painting the image itself. The child's width/height/left/top are
              // CSS PERCENTAGES of this box's own (pre-transform) layout size, so they stay
              // correct under the anisotropic transform without any pixel math here.
              <div aria-hidden="true" data-fx-bg="" style={{
                position: "absolute", left: fit.bg.left, top: fit.bg.top,
                width: fit.bg.width, height: fit.bg.height,
                transform: fit.bg.transform,
                transformOrigin: "top left",
                zIndex: 0,
                overflow: "hidden",
                opacity: (bgImage.opacity ?? 100) / 100,
                ...(bgImage.maskCss ? { maskImage: bgImage.maskCss, WebkitMaskImage: bgImage.maskCss } : {}),
                pointerEvents: "none",
              }}>
                <div aria-hidden="true" style={{
                  position: "absolute",
                  width: `${bgImage.zoomLayer.widthPct}%`,
                  height: `${bgImage.zoomLayer.heightPct}%`,
                  left: `${bgImage.zoomLayer.leftPct}%`,
                  top: `${bgImage.zoomLayer.topPct}%`,
                  backgroundImage: `url(${bgImage.url})`,
                  backgroundSize: "cover",
                  backgroundPosition: "center",
                  backgroundRepeat: bgImage.repeat || "no-repeat",
                  pointerEvents: "none",
                }} />
              </div>
            ) : (
              <div aria-hidden="true" data-fx-bg="" style={{
                position: "absolute", left: fit.bg.left, top: fit.bg.top,
                width: fit.bg.width, height: fit.bg.height,
                transform: fit.bg.transform,
                transformOrigin: "top left",
                zIndex: 0,
                backgroundImage: `url(${bgImage.url})`,
                backgroundSize: bgImage.size || "cover",
                backgroundPosition: bgImage.position || "center",
                backgroundRepeat: bgImage.repeat || "no-repeat",
                opacity: (bgImage.opacity ?? 100) / 100,
                ...(bgImage.maskCss ? { maskImage: bgImage.maskCss, WebkitMaskImage: bgImage.maskCss } : {}),
                pointerEvents: "none",
              }} />
            )
          )}
          <div data-fx-content="" style={{
            // Top-anchored, horizontally centred content plate — always a UNIFORM scale, so every
            // card/button/text block renders undistorted. top: fit.contentTop is 0 unless the
            // navbar-guide-drift fix above shrank the scale and shifted the plate down so its
            // navGuide line lands on the navbar's real bottom edge (Fix A, 2026-09-30) — see
            // computeStageFit's own doc comment for the full contract.
            position: "absolute", left: contentLeft, top: fit.contentTop,
            width: cw, height: chTotal,
            transform: contentTransform,
            transformOrigin: "top left",
            pointerEvents: "auto",
            // Own compositing layer so the browser snaps to device pixels instead of
            // blurring text under this transform:scale() — see roundScale() above.
            willChange: "transform",
            backfaceVisibility: "hidden",
          }}>
            {filteredBlocks.map((block, index) => {
              // Per-breakpoint independent layouts (2026-09-11): `block` here is already
              // whichever breakpoint variant's own blob was selected above (Desktop's,
              // Tablet's, or Mobile's own independently-authored blocks) — this stage then
              // scales THAT variant's design 1:1, exactly as it always has for Desktop.
              const pos = block.pixelPos || { x: 0, y: 0, w: 300, h: 180 };
              const subs = (block.subElements || []) as SubEl[];
              const isContainer = block.type === "text" || block.type === "text-block" || block.type === "card";
              if (isContainer && subs.length > 0) {
                // ── Designer-chrome geometry — measured 1:1 against the canvas ──────
                // The canvas does NOT place a child's text at (block.x + se.x): the
                // designer's .container-block has a 2px border, its .cb-content applies
                // the block's padding props (paddingTop/Bottom ?? 16, paddingX ?? 20),
                // and every .sub-element wrapper adds a 1px border + 6px 10px padding
                // (box-sizing: border-box, min-width 60px). So on the canvas the text
                // box actually sits at block + child + (2+padX+1+10, 2+padT+1+6) and
                // FLOWING text wraps at (se.w − 22)px, not se.w. Reproducing these
                // wrapper metrics — instead of raw (block.x+se.x, width se.w) — is what
                // makes live positions AND line breaks land exactly like the canvas.
                // A null se.w fills the padded content box, exactly like the designer's
                // `calc(100% - 0px)` inside .sub-elements-list (= pos.w − 2·padX).
                // No overflow:hidden here, so an oversized heading wraps like the
                // canvas does — it can never left-clip (the old #79 cutoff came from
                // clipping, which this wrapper doesn't do).
                const bp   = (block.props || {}) as Record<string, unknown>;
                return subs.map((sub, si) => (
                  <div key={String(block.id) + "-" + si} data-fx-sub={String(block.id) + ":" + String(sub.id ?? si)} style={{
                    ...computeSubElementPosition(pos, sub, bp),
                    // Same explicit stacking level the non-container branch below gives its
                    // block wrapper (see zIndex doc comment on the `blocks` type above). Without
                    // this, every sub-element here paints at implicit z-index:auto, which always
                    // loses to ANY sibling block carrying an explicit z-index (e.g. a Volt/image
                    // block) regardless of the actual numbers — "Send to back" on that sibling
                    // can never put it behind a container block's (text/text-block/card) content.
                    zIndex: resolveBlockZIndex(block, index + 1),
                  }}>
                    <DesignerSubElement sub={sub} exact darkBg={darkBg} />
                  </div>
                ));
              }
              // Non-container block (hero, image, packages, etc.): whole block at its design px box.
              //
              // SELF_SIZING_TYPES (template/card-tabs/product-grid — see that Set's own doc
              // comment) are the one exception: hard-clipping them to the authored pos.h with
              // overflow:hidden is exactly the bug #131 already fixed for the MOBILE reflow
              // stack, just never carried over to this desktop path. A template block bound to
              // a live pricing grid has content whose real height depends on which tab/term is
              // selected and what's currently expanded — an admin-authored fixed box can only
              // ever be right for ONE of those states. When it's wrong: too-tall content gets
              // silently clipped (a card cut off mid-price) and — since the wrapper clips the
              // BOX but the iframe inside still has its own overflowing internal document —
              // the iframe shows ITS OWN internal scrollbar at the clip boundary, which reads
              // as "why is there a scrollbar, nothing needs to scroll" from outside. Any height
              // CHANGE while clipped (a tab switch to a taller package set, a hover-reveal
              // growing a card) reads as "stuck, then jumps" — the fixed box doesn't move, so
              // the change is invisible until it crosses the clip line, then suddenly isn't.
              //
              // Fix: reuse the SAME blockHeights/reportBlockHeight state this component already
              // maintains for Dynamic Content Height Mode (just below) — SELF_SIZING_TYPES leaves
              // report their live content height via the same onContentHeight channel
              // TemplateBlock/CardTabsBlock/ProductGridBlock already speak, and this box grows
              // to match instead of clipping. Every other block type (image, video, hero, etc.)
              // is completely untouched — same fixed pos.h + overflow:hidden as before.
              const isSelfSizing = SELF_SIZING_TYPES.has(block.type);
              const liveH = isSelfSizing ? blockHeights[String(block.id)] : undefined;
              return (
                <div key={block.id} data-fx-block={String(block.id)} style={{
                  position: "absolute",
                  left: pos.x, top: pos.y, width: pos.w,
                  height: liveH || pos.h,
                  overflow: isSelfSizing ? "visible" : "hidden",
                  // Honor the Designer canvas's own stacking order (see zIndex doc comment
                  // on the `blocks` type above) instead of implicit array-order painting.
                  zIndex: resolveBlockZIndex(block, index + 1),
                }}>
                  <DesignerBlock
                    block={block}
                    darkBg={darkBg}
                    onContentHeight={isSelfSizing ? reportBlockHeight : undefined}
                    freeGeometry={{ x: pos.x, y: pos.y, w: pos.w, h: pos.h, canvasW: cw, canvasH: chTotal }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    // ── Grid layout mode ──────────────────────────────────────────────────
    const isGrid = data.layoutType === "grid";
    const cols   = data.grid?.cols || 3;
    const rows   = data.grid?.rows || 2;
    // In multi-section mode the grid must accommodate rows from all stacked sections
    // In scroll stage mode only one zone is shown at a time, so totalRows = rows
    const totalRows = isScrollStage ? rows : rows * multiLimit;
    const gap    = data.grid?.gap  ?? 16;
    const gridH  = containerH;

    if (isGrid) {
      // ── Smart row sizing ────────────────────────────────────────────────
      // If grid.rowHeights is provided (e.g. ['auto','1fr']), use it directly.
      // Otherwise auto-detect: text-only rows → 'auto' (shrink to content);
      // rows with volt/card/image/other content → '1fr' (fill remaining space).
      // This prevents the classic "heading takes 50% of section height" gap.
      const gridTemplateRows = (() => {
        const explicit = (data.grid as Record<string, unknown> | undefined)?.rowHeights as string[] | undefined;
        if (explicit && explicit.length > 0) {
          return Array.from({ length: totalRows }, (_, i) => explicit[i % explicit.length]).join(" ");
        }
        // Build a type-set per absolute row number
        const rowTypes: Record<number, Set<string>> = {};
        for (let r = 1; r <= totalRows; r++) rowTypes[r] = new Set();
        filteredBlocks.forEach(block => {
          const pos = block.position || {};
          const row = (pos as Record<string, number>).row ?? 1;
          const span = (pos as Record<string, number>).rowSpan ?? 1;
          const section = (pos as Record<string, number>).section ?? 0;
          const absStart = isScrollStage ? row : section * rows + row;
          for (let r = absStart; r < absStart + span; r++) {
            if (rowTypes[r]) rowTypes[r].add(block.type);
          }
        });
        // Visual block types that benefit from filling available space (have aspect ratios
        // or are designed to scale). All other types (text, card, button, etc.) are
        // content-driven and should collapse to their natural height.
        // "template" MUST be here too: TemplateBlock renders an <iframe style="height:100%">
        // (see components/sections/blocks/TemplateBlock.tsx) — a percentage height on a
        // replaced element can never resolve inside an 'auto' grid track (no definite size
        // to resolve against), so the browser falls back to the iframe's UA-default intrinsic
        // box (300×150px). That silently squashed every "template" block (e.g. a pricing
        // grid with tab bars) to ~150px tall with clipped overflow — the tab bar/cards past
        // that point were never visible on the live page even though the row's own content
        // needed 500-700px. '1fr' resolves against the grid's definite minHeight instead,
        // giving the iframe a real height to fill.
        const FILL_TYPES = new Set(["volt", "image", "3d-object", "video", "canvas", "photo-card", "coverage-map", "projects-gallery", "gallery-cta", "template"]);
        return Array.from({ length: totalRows }, (_, i) => {
          const types = rowTypes[i + 1];
          // A row gets '1fr' only if it contains a visual/fill block type.
          // Text, card, stat, and empty rows collapse to content height ('auto').
          const hasFillBlock = [...types].some(t => FILL_TYPES.has(t));
          return hasFillBlock ? "1fr" : "auto";
        }).join(" ");
      })();

      return (
        <div
          className="flexible-grid"
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${cols}, 1fr)`,
            gridTemplateRows,
            gap: `${gap}px`,
            minHeight: gridH,
            // Start content from top — auto rows size to content, 1fr rows fill remaining space
            alignContent: "start",
          }}
        >
          {filteredBlocks.map((block, index) => {
            const pos           = block.position || { row: 1, col: 1, colSpan: 1, rowSpan: 1, section: 0 };
            // In scroll stage mode blocks are already filtered to active zone — no section offset needed
            const sectionOffset = isScrollStage ? 0 : (pos.section || 0) * rows;
            const absoluteRow   = sectionOffset + pos.row;
            const alignSelfMap = { top: "start", center: "center", bottom: "end" } as const;
            const blockHeightAuto = (block.props as Record<string, unknown>)?.heightMode === "auto";
            return (
              <div key={block.id} style={{
                gridColumn: `${pos.col} / span ${pos.colSpan || 1}`,
                gridRow:    `${absoluteRow} / span ${pos.rowSpan || 1}`,
                alignSelf: blockHeightAuto ? "start" : (block.verticalAlign ? alignSelfMap[block.verticalAlign] : "stretch"),
                minHeight: 0,
                // Allow slight overflow for decorative elements that extend beyond their bounds
                overflow: "visible",
                // Honor the Designer canvas's own stacking order (see zIndex doc comment
                // on the `blocks` type above) instead of implicit array-order painting.
                // Grid items apply z-index even at position:static, so no position change needed.
                zIndex: resolveBlockZIndex(block, index + 1),
              }}>
                <DesignerBlock block={block} darkBg={darkBg} onContentHeight={isDynamic ? reportBlockHeight : undefined} />
              </div>
            );
          })}
        </div>
      );
    }

    // Preset / fallback: flex layout
    // In multi mode blocks stack vertically, each taking an equal fraction of the total height.
    // Dynamic mode also stacks vertically, but each block keeps its own natural height (there's
    // no fixed N to divide evenly by — N is computed FROM the content, not authored up front).
    return (
      <div style={{
        display: "flex",
        flexDirection: (isMulti || isDynamic) ? "column" : "row",
        flexWrap: (isMulti || isDynamic) ? "nowrap" : "wrap",
        gap: `${gap ?? 16}px`,
        minHeight: gridH,
      }}>
        {filteredBlocks.map((block, index) => (
          <div key={block.id} style={{
            flex: isMulti ? `0 0 calc(${100 / multiLimit}%)` : (isDynamic ? "0 0 auto" : "1 1 280px"),
            minWidth: 0,
            // Honor the Designer canvas's own stacking order (see zIndex doc comment
            // on the `blocks` type above) instead of implicit array-order painting.
            // Flex items apply z-index even at position:static, so no position change needed.
            zIndex: resolveBlockZIndex(block, index + 1),
          }}>
            <DesignerBlock block={block} darkBg={darkBg} onContentHeight={isDynamic ? reportBlockHeight : undefined} />
          </div>
        ))}
      </div>
    );
  } catch {
    // JSON.parse or property access failed — show a non-crashing fallback
    return <div className="text-muted text-center py-4">Unable to render section layout.</div>;
  }
}

/**
 * DesignerBlock — renders a single block from the flexible-designer JSON format.
 *
 * Handles:
 * - Shell construction (background image/gradient, border, glow, shadow, shimmer)
 * - Optional per-block customCss injection via BlockStyleInjector
 * - Optional overlay colour layer (z-index 1) above the background
 * - Scroll-triggered entrance animation via IntersectionObserver
 * - Content delegation to renderInner() which switches on block.type
 */
type SubEl = { id?: string | number; type: string; props?: Record<string, unknown>; x?: number; y?: number; w?: number | null; h?: number | null; _measuredH?: number; _fontsSettled?: boolean };

/**
 * Groups sub-elements into columns by clustering their x positions.
 * Sub-elements within 80px of each other horizontally are considered the same column.
 * Each column's elements are sorted by their y position (top to bottom).
 * Returns a single-element array (one column) when layout is vertical-only.
 */
function groupSubsByColumn(subs: SubEl[]): SubEl[][] {
  if (subs.length === 0) return [];
  const BUCKET = 80;
  const buckets = new Map<number, SubEl[]>();
  for (const sub of subs) {
    const key = Math.floor((sub.x ?? 0) / BUCKET) * BUCKET;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(sub);
  }
  return Array.from(buckets.keys())
    .sort((a, b) => a - b)
    .map(k => buckets.get(k)!.sort((a, b) => (a.y ?? 0) - (b.y ?? 0)));
}

function DesignerBlock({ block, darkBg, onContentHeight, freeGeometry }: {
  block: { type: string; props?: Record<string, unknown>; subElements?: SubEl[] };
  darkBg: boolean;
  // Dynamic Content Height Mode only (see FlexibleSectionRenderer/DesignerBlocksRenderer) —
  // undefined for every Single/Multi section, so this block's render is byte-identical there.
  onContentHeight?: (blockId: string, px: number) => void;
  // 2026-09-30, free-mode plate call site only: this block's resolved on-canvas box + the
  // design canvas's own size, both in the same px space — lets case "volt" below apply the
  // shared resolveVoltFullBleed() geometry fallback (see that function's own doc comment in
  // flexible-render-rules.js). undefined for every grid/mosaic call site (no such box
  // exists there), which keeps case "volt"'s byte-identical explicit-flag-only check.
  freeGeometry?: { x: number; y: number; w: number; h: number; canvasW: number; canvasH: number };
}) {
  const blockRef    = useRef<HTMLDivElement>(null);
  // Stats countUp: ref to the number display element
  const statsNumRef = useRef<HTMLDivElement>(null);
  const statsAnimDone = useRef(false);
  const p = block.props || {};
  // Default text colour based on the section's background luminance
  const tc = "var(--section-text)";
  const subs = block.subElements || [];
  // Runtime designer blocks always carry an `id` (not part of the narrow prop type above —
  // same cast used elsewhere in this file, e.g. the "template" case's blockDomId).
  const blockId = String((block as unknown as { id?: string | number }).id ?? "");

  // ── Dynamic Content Height Mode: same-origin native blocks (card-tabs/product-grid) ──────
  // These render as normal React DOM (no iframe boundary), so — unlike "template" blocks,
  // which need postMessage — their own rendered container height can be measured directly
  // with a ResizeObserver. Debounced ~100ms so a burst of resize events from a tab-switch
  // reflow doesn't thrash the parent's state on every intermediate frame.
  const contentHeightRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!onContentHeight) return;
    if (block.type !== "card-tabs" && block.type !== "product-grid") return;
    const el = contentHeightRef.current;
    if (!el || !blockId || typeof ResizeObserver === "undefined") return;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect?.height;
      if (!h) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => onContentHeight(blockId, h), 100);
    });
    ro.observe(el);
    return () => { ro.disconnect(); if (debounceTimer) clearTimeout(debounceTimer); };
  }, [block.type, blockId, onContentHeight]);

  // ── Card → Package binding ────────────────────────────────────────────────
  // When a card is bound to a package, fetch it so {{pkg.*}} tokens in the card's
  // label / sub-element text resolve to live values at render.
  const boundPackageId = (p.packageId as string | undefined) || undefined;
  const [boundPkg, setBoundPkg] = useState<PackageLike | null>(null);
  useEffect(() => {
    if (!boundPackageId) { setBoundPkg(null); return; }
    let alive = true;
    fetch(`/api/packages?ids=${encodeURIComponent(boundPackageId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive) setBoundPkg(d?.packages?.[0] ?? null); })
      .catch(() => {});
    return () => { alive = false; };
  }, [boundPackageId]);

  // ── Template block: resolve content LIVE from the library, not the stored
  // copy ────────────────────────────────────────────────────────────────────
  // block.props.customHtml/customCss are a SNAPSHOT taken when the admin last
  // picked this template from the "Change template" dropdown
  // (applyTemplateSelection in flexible-designer.html), not a live link — that
  // copy silently goes stale the moment the library template changes after the
  // fact (see docs/main-cms-sync-prompt.md #145 for the incident this caused).
  // Fetching the CURRENT library content by templateId here makes it a live
  // reference instead: one source of truth, no copy to drift. Falls back to
  // the stored customHtml/customCss while the fetch is in flight or if it
  // fails, so there's still something to render immediately and this can
  // never make a working section blank. A section with no templateId (older,
  // hand-authored inline HTML) never enters this effect at all — untouched.
  const templateId = (p.templateId as string | undefined) || undefined;
  const [resolvedTemplate, setResolvedTemplate] = useState<TemplateLibContent | null>(null);
  useEffect(() => {
    if (block.type !== "template" || !templateId) { setResolvedTemplate(null); return; }
    const cached = templateContentCache.get(templateId);
    if (cached) { setResolvedTemplate(cached); return; }
    let alive = true;
    fetch(`/api/templates/${encodeURIComponent(templateId)}/content`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: TemplateLibContent | null) => {
        if (!alive || !data) return;
        templateContentCache.set(templateId, data);
        setResolvedTemplate(data);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [block.type, templateId]);

  // ── Stats countUp animation ──────────────────────────────────────────────
  // Triggered once when the stats block first enters the viewport.
  // Extracts the leading numeric part from p.number (e.g. "20+" → 20, "15" → 15)
  // and animates 0 → target using ease-out cubic via rAF.
  // Skipped when p.animateCount === false (designer toggle) or the value is non-numeric.
  useEffect(() => {
    if (block.type !== "stats" || subs.length > 0) return; // only for inline stats
    if (p.animateCount === false) return;                   // designer-disabled
    const numStr = String(p.number || "");
    const match  = numStr.match(/^([^0-9]*)(\d[\d,.]*)(.*)$/);
    if (!match) return; // non-numeric label like "SANS 878" — skip automatically
    const prefix = match[1];
    const target = parseFloat(match[2].replace(/,/g, ""));
    const suffix = match[3];
    if (isNaN(target) || !statsNumRef.current) return;
    const el = statsNumRef.current;
    const duration = Number(p.animationDuration) > 0 ? Number(p.animationDuration) : 1600;
    statsAnimDone.current = false;
    el.textContent = prefix + "0" + suffix;

    const obs = createEntranceObserver(([entry]) => {
      if (!isEntranceVisible(entry) || statsAnimDone.current) return;
      statsAnimDone.current = true;
      obs.disconnect();
      const start = performance.now();
      function step(now: number) {
        const t = Math.min((now - start) / duration, 1);
        const eased = 1 - Math.pow(1 - t, 3); // ease-out cubic
        el.textContent = prefix + Math.round(eased * target).toLocaleString() + suffix;
        if (t < 1) requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    });

    if (blockRef.current) obs.observe(blockRef.current);
    return () => obs.disconnect();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block.type, p.number, p.animateCount, p.animationDuration]);

  // Padding / gap helpers
  /** Build padding CSS from block props, falling back to the provided defaults. */
  function blockPadding(defaultPx: string, defaultPxX: string): React.CSSProperties {
    const pt  = p.paddingTop    !== undefined ? `${Number(p.paddingTop)}px`    : defaultPx;
    const pb  = p.paddingBottom !== undefined ? `${Number(p.paddingBottom)}px` : defaultPx;
    const pxv = p.paddingX      !== undefined ? `${Number(p.paddingX)}px`      : defaultPxX;
    return { paddingTop: pt, paddingBottom: pb, paddingLeft: pxv, paddingRight: pxv };
  }
  const blockGap    = p.gap !== undefined ? `${Number(p.gap)}px` : undefined;
  const borderRadius = p.borderRadius !== undefined ? `${Number(p.borderRadius)}px` : "8px";

  // ── Scroll-in animation ────────────────────────────────────────────────
  const scrollAnim = (p.scrollAnim as string) || "none";
  // Hide the block immediately then reveal it with the chosen CSS animation class
  // the first time the block intersects the viewport (one-shot, observer disconnects).
  useEffect(() => {
    if (scrollAnim === "none" || !blockRef.current) return;
    const el = blockRef.current;
    el.classList.add("flex-block-hidden");
    const obs = createEntranceObserver(([e]) => {
      if (isEntranceVisible(e)) {
        el.classList.remove("flex-block-hidden");
        el.classList.add(`flex-ba-${scrollAnim}`);
        obs.disconnect();
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [scrollAnim]);

  // ── Visual shell props ─────────────────────────────────────────────────
  const bgImageSafe  = safeUrl((p.bgImage as string) || "");
  const bgGradient   = (p.bgGradient as string) || "";
  const overlayColor = (p.bgOverlayColor as string) || "#000000";
  const overlayOpac  = Number(p.bgOverlayOpacity ?? 0);
  const borderWidthV    = Number(p.borderWidth ?? 0);
  const borderColorV    = (p.borderColor as string) || "";
  const borderTopWidthV = Number(p.borderTopWidth ?? 0);
  const borderTopColorV = (p.borderTopColor as string) || "";
  const boxShadowPre = (p.boxShadow as string) || "none";
  const cardEffect   = (p.cardEffect as string) || "none";
  const glowColor    = (p.glowColor as string) || "";
  const customCss    = (p.customCss as string) || "";
  // Tracks whether an external background (image or gradient) overrides the default bg
  const hasExtBg     = !!(bgImageSafe || bgGradient);

  // Divider is standalone — render as a plain <hr> with no shell wrapper
  if (block.type === "divider") {
    return <hr style={{ borderColor: (p.dividerColor as string) || "#dee2e6", borderWidth: `${Number(p.thickness) || 2}px 0 0`, margin: "8px 0" }} />;
  }

  // Build CSS class list for the shell: effect and shadow preset classes
  const shellClasses = ["flex-designer-block"];
  // shimmer uses ::before pseudo-element so it needs its own class rather than db-effect-shimmer
  if (cardEffect === "shimmer") shellClasses.push("db-effect-shimmer");
  else if (cardEffect !== "none") shellClasses.push(`db-effect-${cardEffect}`);
  if (boxShadowPre !== "none") shellClasses.push(`db-shadow-${boxShadowPre}`);

  // SELF_SIZING_TYPES (template/card-tabs/product-grid) needs overflow:visible at
  // THIS shell too, regardless of the admin's actual heightMode setting — this
  // shell is a SEPARATE overflow:hidden wrapper nested inside the free-mode
  // absolute box that already respects isSelfSizing (see that box's own comment a
  // few hundred lines up). Fixing only the outer box left this inner one still
  // clipping a self-sizing block's hover-reveal/live-height content whenever
  // heightMode wasn't explicitly "auto" — found by walking the real rendered
  // ancestor chain of a live "template" block and finding overflow:hidden here.
  //
  // height stays height:100% for self-sizing blocks specifically — do NOT switch
  // it to "auto" the way heightMode="auto" does. The iframe inside (TemplateBlock)
  // has its own height:100%, which needs THIS shell to have a real, definite
  // pixel height to resolve against; making this shell height:auto breaks that
  // chain (a percentage height against an auto-height ancestor computes as
  // nothing, i.e. the iframe's own intrinsic/UA-default ~150px) and collapsed
  // the whole card to a sliver in production — caught immediately from the
  // live page and reverted here within the same fix.
  const heightModeAuto = (p?.heightMode as string) === "auto";
  const isSelfSizingBlock = SELF_SIZING_TYPES.has(block.type);
  const shellStyle: React.CSSProperties = {
    position: "relative",
    height: heightModeAuto ? "auto" : "100%",
    overflow: heightModeAuto || isSelfSizingBlock ? "visible" : "hidden",
    borderRadius,
    // Reposition Background Image feature (2026-09-15): bgImageX/bgImageY (0-100,
    // written by the Designer's drag-to-reposition toggle — see startBgReposition
    // in flexible-designer.html) resolve to a CSS position via the SAME shared
    // helper the Designer canvas's createBlockPreview() uses for its 'hero'
    // bgType:'image' case, so the admin's drag and the live page can never
    // disagree (ONE SYSTEM PER CONCERN). Unset → "center", byte-identical to the
    // pre-feature hardcoded default.
    ...(bgImageSafe ? { background: `url("${bgImageSafe}") ${resolveBgPositionCss(p.bgImageX as number | undefined, p.bgImageY as number | undefined)}/cover no-repeat` } : {}),
    ...(!bgImageSafe && bgGradient ? { background: bgGradient } : {}),
    ...(borderWidthV > 0 && borderColorV ? { border: `${borderWidthV}px solid ${borderColorV}` } : {}),
    ...(borderTopWidthV > 0 && borderTopColorV ? { borderTop: `${borderTopWidthV}px solid ${borderTopColorV}` } : {}),
    ...(glowColor ? { ["--db-glow-color" as string]: glowColor } : {}),
  };

  /**
   * renderInner — switch dispatcher that returns the inner JSX for the block.
   * Each case maps a block type string to its dedicated render output.
   * Called inside the shell wrapper so the shell handles background/overlay/effects.
   */
  function renderInner(): React.ReactNode {
    switch (block.type) {
      // ── hero: full-bleed heading + subtext + optional CTA button ──────────
      case "hero":
        return (
          <div style={{
            background: hasExtBg ? "transparent" : ((p.bgColor as string) || "#1e3a5f"),
            color: (p.textColor as string) || "#fff",
            padding: "40px 24px", height: "100%",
            display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center", textAlign: "center",
          }}>
            {!!p.heading && <h2 style={{ margin: 0, marginBottom: "12px", fontSize: "clamp(20px,3vw,36px)", fontWeight: 700 }}>{renderAccentText(p.heading as string)}</h2>}
            {!!p.subtext && <p style={{ margin: 0, opacity: 0.85, fontSize: "clamp(14px,2vw,18px)" }}>{p.subtext as string}</p>}
            {!!p.showBtn && !!p.btnText && (
              <a href={String(p.btnNavTarget || "#")} style={{ marginTop: "20px", background: (p.btnColor as string) || "#0d6efd", color: (p.btnTextColor as string) || "#fff", padding: "10px 24px", borderRadius: "6px", textDecoration: "none", fontWeight: 600, fontSize: "14px" }}>{p.btnText as string}</a>
            )}
          </div>
        );

      // ── card: content container with optional glass morphism effect ──────
      case "card": {
        const cardGlass = (p.glassEffect as string) || "none";
        // Determine translucent background for glass variants; null means no glass
        const cardGlassBg = cardGlass === "light" ? "rgba(255,255,255,0.15)" : cardGlass === "dark" ? "rgba(0,0,0,0.35)" : null;
        // If an external background is set, keep card bg transparent so the shell bg shows through
        const cardBg = cardGlassBg ?? (hasExtBg ? "transparent" : ((p.bgColor as string) || "transparent"));
        const cardGlassStyle: React.CSSProperties = cardGlassBg ? {
          backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)",
          border: `1px solid ${cardGlass === "light" ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.1)"}`,
        } : {};
        return (
          <div style={{
            background: cardBg, color: (p.textColor as string) || tc,
            height: heightModeAuto ? "auto" : "100%", ...cardGlassStyle,
            display: "flex", flexDirection: "column", gap: blockGap,
            ...blockPadding("24px", "24px"),
          }}>
            {!!p.label && <h3 style={{ fontSize: "18px", fontWeight: 600, margin: 0 }}>{resolvePackageTokens(p.label as string, boundPkg)}</h3>}
            {subs.map((sub, i) => <DesignerSubElement key={i} sub={sub} pkg={boundPkg} />)}
          </div>
        );
      }

      // ── text-block / text: sub-element container with optional glass effect ─
      case "text-block":
      case "text": {
        const tbGlass = (p.glassEffect as string) || "none";
        // Same glass logic as card — light/dark/none
        const tbGlassBg = tbGlass === "light" ? "rgba(255,255,255,0.15)" : tbGlass === "dark" ? "rgba(0,0,0,0.35)" : null;
        const tbBg = tbGlassBg ?? (hasExtBg ? "transparent" : ((p.bgColor as string) || "transparent"));
        const tbGlassStyle: React.CSSProperties = tbGlassBg ? {
          backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)",
          border: `1px solid ${tbGlass === "light" ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.1)"}`,
        } : {};
        const outerStyle: React.CSSProperties = {
          background: tbBg, color: (p.textColor as string) || tc,
          textAlign: (p.textAlign as React.CSSProperties["textAlign"]) || undefined,
          height: "100%", ...tbGlassStyle, ...blockPadding("20px", "0px"),
        };
        // Detect multi-column layouts (e.g. 2-col, 3-col presets) from sub-element x positions.
        // On mobile (col-12) all columns stack vertically — true mobile-first behaviour.
        const columns = groupSubsByColumn(subs);
        if (columns.length > 1) {
          const colClass = columns.length === 2 ? "col-12 col-md-6"
                         : columns.length === 3 ? "col-12 col-md-4"
                         : "col-12 col-md-3";
          return (
            <div style={outerStyle}>
              <div className="row g-3">
                {columns.map((col, ci) => (
                  <div key={ci} className={colClass} style={{ display: "flex", flexDirection: "column", gap: blockGap }}>
                    {col.map((sub, i) => <DesignerSubElement key={i} sub={sub} />)}
                  </div>
                ))}
              </div>
            </div>
          );
        }
        return (
          <div style={{ ...outerStyle, display: "flex", flexDirection: "column", gap: blockGap }}>
            {subs.map((sub, i) => <DesignerSubElement key={i} sub={sub} />)}
          </div>
        );
      }

      // ── banner: coloured strip with centred heading or sub-elements ─────
      case "banner":
        return (
          <div style={{
            background: hasExtBg ? "transparent" : ((p.bgColor as string) || "#1e3a5f"),
            color: (p.textColor as string) || "#fff",
            height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
            gap: blockGap || "12px", ...blockPadding("24px", "24px"),
          }}>
            {subs.length > 0
              ? subs.map((sub, i) => <DesignerSubElement key={i} sub={sub} />)
              : !!p.heading && <span style={{ fontSize: "18px", fontWeight: 600 }}>{renderAccentText(p.heading as string)}</span>
            }
          </div>
        );

      // ── stats: centred metric display — number (animated countUp), label, icon ─
      case "stats": {
        // Apply bgOpacity (0-100) to produce transparent rgba background when needed
        const statsBgRaw  = (p.bgColor as string) || "transparent";
        const statsBgOpac = p.bgOpacity !== undefined ? Number(p.bgOpacity) : 100;
        const statsBg     = hasExtBg ? "transparent" : applyBgOpacity(statsBgRaw, statsBgOpac);
        const statsColor  = (p.textColor as string) || tc;
        return (
          <div style={{
            background: statsBg,
            color: statsColor,
            // Responsive padding: scales with viewport height so content fits in short rows
            padding: "clamp(6px, 1.5vh, 24px)",
            height: "100%",
            display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center",
            overflow: "hidden",
          }}>
            {subs.length > 0
              ? subs.map((sub, i) => <DesignerSubElement key={i} sub={sub} />)
              : <>
                  {!!p.icon && (
                    <i
                      className={`bi ${p.icon as string}`}
                      style={{ fontSize: "clamp(1rem, 2.2vh, 2.2rem)", marginBottom: "clamp(3px, 0.6vh, 10px)", color: statsColor, opacity: 0.8 }}
                    />
                  )}
                  {/* statsNumRef drives countUp animation — set in useEffect above */}
                  {!!p.number && (
                    <div ref={statsNumRef} style={{ fontSize: "clamp(1.4rem, 3.2vh, 2.6rem)", fontWeight: 800, lineHeight: 1, letterSpacing: "-0.02em" }}>
                      {p.number as string}
                    </div>
                  )}
                  {!!p.statLabel && (
                    <div style={{ fontSize: "clamp(10px, 1.3vh, 13px)", opacity: 0.65, marginTop: "clamp(3px, 0.6vh, 6px)", fontWeight: 500, letterSpacing: "0.02em" }}>
                      {p.statLabel as string}
                    </div>
                  )}
                </>
            }
          </div>
        );
      }

      // ── image: single image or multi-image carousel ───────────────────────
      case "image": {
        const carouselImages = p.images as Array<{ url: string; alt?: string }> | undefined;
        if (carouselImages && carouselImages.length > 0) {
          return (
            <ImageCarousel
              images={carouselImages}
              columns={Number(p.columns) || 1}
              displayMode={(p.displayMode as string) || "static"}
              transition={(p.transition as string) || "slide"}
              interval={Number(p.interval) || 4}
            />
          );
        }
        return (
          <div style={{ height: "100%", overflow: "hidden", minHeight: "200px" }}>
            {p.src
              // Reposition Background Image feature (2026-09-15): imagePosX/imagePosY
              // (0-100, set via the Designer's drag-to-reposition toggle — see
              // startBgReposition in flexible-designer.html) resolve to objectPosition
              // via the SAME shared helper the Designer canvas uses for this block
              // type's preview (createBlockPreview's 'image' case), so drag and live
              // page can never disagree. Unset → "center", byte-identical to before.
              ? <img src={p.src as string} alt={(p.alt as string) || ""} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: resolveBgPositionCss(p.imagePosX as number | undefined, p.imagePosY as number | undefined) }} />
              : <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", color: "#adb5bd", background: "#f8f9fa" }}><i className="bi bi-image" style={{ fontSize: "3rem" }} /></div>
            }
          </div>
        );
      }

      // ── video: autoplay/loop cover video with poster and empty-state icon ─
      case "video":
        return (
          <div style={{ height: "100%", overflow: "hidden", minHeight: "200px", background: "#000" }}>
            {p.src
              ? <video src={p.src as string} poster={(p.poster as string) || undefined} autoPlay={!!p.autoplay} loop={!!p.loop} muted playsInline style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              : <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", color: "#adb5bd" }}><i className="bi bi-play-circle" style={{ fontSize: "3rem" }} /></div>
            }
          </div>
        );

      // ── html: raw HTML block — only shown as placeholder in admin preview;
      //    actual HTML is rendered server-side via the FlexibleElement pipeline ─
      case "html":
        return (
          <div style={{ height: "100%", color: tc, padding: "8px", display: "flex", alignItems: "center", justifyContent: "center", opacity: 0.5, fontSize: "0.8rem" }}>
            HTML block — visible on live page
          </div>
        );

      // ── coverage-map: embedded Leaflet coverage map ───────────────────────
      case "coverage-map":
        return (
          <div style={{ padding: "20px 0", height: "100%" }}>
            <CoverageMapEmbed
              slug={(p.mapSlug as string) || ""}
              height={(p.mapHeight as number) || 480}
              showSearch={(p.showSearch as boolean) !== false}
              showGeolocation={(p.showGeolocation as boolean) !== false}
              showResults={(p.showResults as boolean) !== false}
              resultCtaUrl={(p.resultCtaUrl as string) || ""}
              fibreCtaLabel={(p.fibreCtaLabel as string) || undefined}
              wirelessCtaLabel={(p.wirelessCtaLabel as string) || undefined}
              missMessage={(p.missMessage as string) || undefined}
            />
          </div>
        );

      // ── photo-card: full-bleed image card with slide-up hover info panel ───
      case "photo-card": {
        const pcImg    = safeUrl((p.bgImageUrl as string) || "");
        const pcTitle  = (p.title    as string) || "";
        const pcLoc    = (p.location as string) || "";
        const pcBadge  = (p.badge    as string) || "";
        const pcPanel  = (p.panelBg  as string) || "rgba(45,90,61,0.97)";
        return (
          <div className="photo-card-block" style={{ position: "relative", height: "100%", overflow: "hidden", borderRadius }}>
            {/* Background image — use <img> for reliable external URL loading */}
            {pcImg
              ? <img src={pcImg} alt="" aria-hidden className="photo-card-bg" style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "center" }} />
              : <div className="photo-card-bg" style={{ background: "#374151" }} />
            }
            {/* Persistent dark gradient at bottom */}
            <div style={{ position: "absolute", inset: 0, background: "linear-gradient(to top, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.12) 55%, transparent 100%)", zIndex: 0 }} />
            {/* Static label (visible when not hovering) */}
            <div className="photo-card-static">
              {pcBadge && <div style={{ fontSize: "10px", fontWeight: 700, letterSpacing: 2, textTransform: "uppercase", color: "#86efac", marginBottom: 6 }}>{pcBadge}</div>}
              <div style={{ fontSize: "18px", fontWeight: 700, color: "#fff", lineHeight: 1.25 }}>{pcTitle}</div>
              {pcLoc && <div style={{ fontSize: "13px", color: "rgba(255,255,255,0.6)", marginTop: 4 }}>{pcLoc}</div>}
            </div>
            {/* Hover slide-up panel */}
            <div className="photo-card-hover" style={{ background: pcPanel }}>
              {pcBadge && <div style={{ fontSize: "10px", fontWeight: 700, letterSpacing: 2, textTransform: "uppercase", color: "#86efac", marginBottom: 10 }}>{pcBadge}</div>}
              <div style={{ fontSize: "18px", fontWeight: 700, color: "#fff", marginBottom: 6, lineHeight: 1.25 }}>{pcTitle}</div>
              {pcLoc && <div style={{ fontSize: "13px", color: "rgba(255,255,255,0.7)", marginBottom: 16 }}>{pcLoc}</div>}
              <a href="#contact" style={{ fontSize: "13px", fontWeight: 700, color: "#86efac", textDecoration: "none" }}>View Project Details →</a>
            </div>
          </div>
        );
      }

      // ── projects-gallery: photo gallery of completed projects ─────────────
      case "projects-gallery":
        return (
          <div style={{ padding: "20px 0", height: "100%" }}>
            <ProjectsGallery
              heading={(p.heading as string) || "Our Projects"}
              subtext={(p.subtext as string) || ""}
              textColor={(p.textColor as string) || "#1f2937"}
              columns={(p.columns as number) || 3}
            />
          </div>
        );

      // ── volt: renders a Volt Studio layered element with live hover animations ──
      case "volt": {
        const voltId = p.voltId as string | undefined;
        if (!voltId) {
          return (
            <div style={{ padding: "20px", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "#6c757d" }}>
              <span style={{ fontSize: "12px" }}>No Volt element selected</span>
            </div>
          );
        }
        // Build slots — support both flat props (slotTitle, slotBody…) and nested props.slots object
        const nested = (p.slots && typeof p.slots === "object" ? p.slots : {}) as Record<string, string>;
        const voltSlots = {
          title:       (p.slotTitle as string)       || nested.title       || undefined,
          body:        (p.slotBody as string)        || nested.body        || undefined,
          imageUrl:    (p.slotImageUrl as string)    || nested.imageUrl    || undefined,
          imageAlt:    (p.slotImageAlt as string)    || nested.imageAlt    || undefined,
          actionLabel: (p.slotActionLabel as string) || nested.actionLabel || undefined,
          actionHref:  (p.slotActionHref as string)  || nested.actionHref  || undefined,
          badge:       (p.slotBadge as string)       || nested.badge       || undefined,
          icon:        (p.slotIcon as string)        || nested.icon        || undefined,
        };
        // Full-bleed background volt → cover fit + full box (no flex centering) so it
        // fills the cell edge-to-edge, matching the designer preview. Off → unchanged.
        // 2026-09-30: freeGeometry (free-mode plate only — undefined for grid/mosaic)
        // routes this through the shared resolveVoltFullBleed(), which ALSO treats an
        // un-flagged block as full-bleed when its box geometrically covers the whole
        // canvas — matching public/flexible-designer.html's buildVoltPreviewUrl() (see
        // that shared function's own doc comment in flexible-render-rules.js for the
        // Designer/live-mismatch history this closes). No freeGeometry (grid/mosaic):
        // byte-identical to the pre-2026-09-30 explicit-flag-only check.
        const voltFullBleed = freeGeometry
          ? resolveVoltFullBleed(p.fullBleed as boolean | undefined, freeGeometry, freeGeometry.canvasW, freeGeometry.canvasH)
          : !!p.fullBleed;
        // Optional data-bound product: VoltBlock fetches the package and auto-populates
        // slots bound to pkg.* field hints. Undefined → manual slot text only (unchanged).
        const voltProductId = (p.productId as string) || undefined;
        return (
          <div style={voltFullBleed
            ? { height: "100%", width: "100%" }
            : { height: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <VoltBlock voltId={voltId} slots={voltSlots} fitMode={voltFullBleed ? "cover" : "contain"} productId={voltProductId} />
          </div>
        );
      }

      // ── card-tabs: auto-populating Product Type -> Network -> Term grid of live
      // packages (see CardTabsBlock.tsx). Falls back to a legacy manually-authored
      // tabs[] shape when productTypeSlugs isn't set — CardTabsBlock itself decides
      // which mode to render, so this case just passes both shapes through as-is. ──
      case "card-tabs": {
        const ctSlugs = p.productTypeSlugs as string[] | undefined;
        const ctTabs = p.tabs as import("@/components/sections/blocks/CardTabsBlock").CardTabsTab[] | undefined;
        if ((!ctSlugs || ctSlugs.length === 0) && (!ctTabs || ctTabs.length === 0)) {
          return (
            <div style={{ padding: "20px", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "#6c757d" }}>
              <span style={{ fontSize: "12px" }}>No product types configured</span>
            </div>
          );
        }
        {
          const ctBlock = (
            <CardTabsBlock
              content={{
                productTypeSlugs: ctSlugs,
                voltId: p.voltId as string | undefined,
                tabs: ctTabs,
                minCardWidth: p.minCardWidth as number | undefined,
                cardAspectRatio: p.cardAspectRatio as string | undefined,
              }}
              darkBg={darkBg}
            />
          );
          // Dynamic Content Height Mode: wrap with the ResizeObserver-measured container
          // (see contentHeightRef above) ONLY when a report callback was actually passed
          // down (contentMode === "dynamic") — Single/Multi sections render the block
          // exactly as before, no extra wrapper div. Deliberately no explicit height here
          // (would clamp the very measurement it needs to make) — natural content sizing.
          return onContentHeight ? <div ref={contentHeightRef}>{ctBlock}</div> : ctBlock;
        }
      }

      // ── product-grid: 3-layer Product Type → Network → Category drill-down grid of
      // existing Volt card designs, each bound to a live package via VoltBlock's productId ──
      case "product-grid": {
        const pgSlugs = p.productTypeSlugs as string[] | undefined;
        const pgVoltId = p.voltId as string | undefined;
        if (!pgSlugs || pgSlugs.length === 0) {
          return (
            <div style={{ padding: "20px", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "#6c757d" }}>
              <span style={{ fontSize: "12px" }}>No product types configured</span>
            </div>
          );
        }
        {
          const pgBlock = <ProductGridBlock content={{ productTypeSlugs: pgSlugs, voltId: pgVoltId, minCardWidth: p.minCardWidth as number | undefined, heading: p.heading as string | undefined }} darkBg={darkBg} />;
          // Dynamic Content Height Mode — see the identical wrapping in the "card-tabs"
          // case above for the full rationale.
          return onContentHeight ? <div ref={contentHeightRef}>{pgBlock}</div> : pgBlock;
        }
      }

      // ── template: renders an admin-imported "Section Block" HTML template as a block ──
      case "template": {
        // templateId/resolvedTemplate come from the component-level hook above —
        // declared once there (not re-derived here) so the effect and this render
        // path can never read two different values for the same block.
        if (!templateId) {
          return (
            <div style={{ padding: "20px", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "#6c757d" }}>
              <span style={{ fontSize: "12px" }}>No template selected</span>
            </div>
          );
        }
        /* SECURITY: admin-only CMS content — same trust model as the existing volt/html block
           types above (no new sanitization added; content is authored via Templates admin). */
        const cmsSite = typeof window !== "undefined" ? (window as any).__CMS_SITE : undefined;
        const applyCmsVars = (input: string) => cmsSite
          ? input
              .replace(/\{\{cms\.logo\}\}/g, cmsSite.logoUrl ?? "")
              .replace(/\{\{cms\.company\}\}/g, cmsSite.companyName ?? "")
              .replace(/\{\{cms\.tagline\}\}/g, cmsSite.tagline ?? "")
              .replace(/\{\{cms\.phone\}\}/g, cmsSite.phone ?? "")
              .replace(/\{\{cms\.email\}\}/g, cmsSite.email ?? "")
              .replace(/\{\{cms\.address\}\}/g, cmsSite.address ?? "")
              .replace(/\{\{cms\.city\}\}/g, cmsSite.city ?? "")
              .replace(/\{\{cms\.postal\}\}/g, cmsSite.postalCode ?? "")
              .replace(/\{\{cms\.country\}\}/g, cmsSite.country ?? "")
              .replace(/\{\{cms\.copyright\}\}/g, cmsSite.copyrightText ?? "")
              .replace(/\{\{cms\.facebook\}\}/g, cmsSite.facebook ?? "")
              .replace(/\{\{cms\.instagram\}\}/g, cmsSite.instagram ?? "")
              .replace(/\{\{cms\.twitter\}\}/g, cmsSite.twitter ?? "")
              .replace(/\{\{cms\.linkedin\}\}/g, cmsSite.linkedin ?? "")
              .replace(/\{\{cms\.youtube\}\}/g, cmsSite.youtube ?? "")
              .replace(/\{\{cms\.tiktok\}\}/g, cmsSite.tiktok ?? "")
          : input;
        // resolvedTemplate is the LIVE library content (see the component-level
        // effect above) — falls back to the block's own stored snapshot while
        // that fetch is in flight or if it fails, so there's still something to
        // render immediately rather than a blank block.
        const effectiveHtml = resolvedTemplate ? resolvedTemplate.customHtml : ((p.customHtml as string) || "");
        const effectiveCss  = resolvedTemplate ? resolvedTemplate.customCss  : ((p.customCss as string) || "");
        const templateMediaSlots = (resolvedTemplate?.mediaSlots ?? (p.mediaSlots && typeof p.mediaSlots === "object" ? p.mediaSlots : {})) as Record<string, string>;
        const applyMediaSlots = (input: string) =>
          input.replace(/\{\{cms\.media\.([a-z0-9_-]+)\}\}/g, (_, slotName: string) => templateMediaSlots[slotName] ?? "");
        const templateHtml = applyMediaSlots(applyCmsVars(effectiveHtml));
        const templateCss  = applyMediaSlots(applyCmsVars(effectiveCss));
        // `block` here isn't typed with an `id` field (see the narrowed param type above), but
        // the runtime designer block object always has one — used as the remount key so
        // switching which template/product is bound doesn't reuse a stale iframe.
        const blockDomId = (block as unknown as { id?: string }).id || templateId;
        const templateProductId = p.productId as string | undefined;
        const templateNetworkSlug = p.networkSlug as string | undefined;
        const templateNetworkName = p.networkName as string | undefined;
        const templateProductTypeSlugs = p.productTypeSlugs as string[] | undefined;
        // "Template Options" ({{tpl.*}} tokens + --tpl-* CSS vars, set via the Designer's
        // Template Options panel). Substitution itself lives in TemplateBlock (shared with
        // the Designer's own /template-preview canvas route) so the two render sites can
        // never drift — this call site only needs to read the prop and pass it through.
        const templateOptions = (p.templateOptions && typeof p.templateOptions === "object" ? p.templateOptions : {}) as Record<string, string>;
        // The {{pkg.*}} layer (optional live product binding) needs its own client fetch —
        // split into TemplateBlock so that hook isn't called conditionally inside this switch.
        return (
          <TemplateBlock
            key={blockDomId}
            html={templateHtml}
            css={templateCss}
            productId={templateProductId}
            networkSlug={templateNetworkSlug}
            networkName={templateNetworkName}
            productTypeSlugs={templateProductTypeSlugs}
            templateOptions={templateOptions}
            onContentHeight={onContentHeight ? (px: number) => onContentHeight(blockDomId, px) : undefined}
          />
        );
      }

      // ── interactive-3d-card: hover-driven 3D product card (custom GLB or procedural fallback) ──
      case "interactive-3d-card": {
        return (
          <InteractiveProductCard
            title={(p.title as string) || undefined}
            subtitle={(p.subtitle as string) || undefined}
            description={(p.description as string) || undefined}
            accentColor={(p.accentColor as string) || undefined}
            bg={(p.bg as string) || undefined}
            modelUrl={(p.modelUrl as string) || undefined}
            modelScale={typeof p.modelScale === "number" ? p.modelScale : 1}
            shapeFrom={(p.shapeFrom as "right" | "left" | "bottom" | "top") || "right"}
          />
        );
      }

      // ── scroll-story: scroll-pinned Three.js 3D storytelling block ────────────
      case "scroll-story":
        return (
          <ScrollStoryBlock block={block} />
        );

      // ── editorial: magazine-style text layout with obstacle-avoidance (pretext) ─
      case "editorial":
        return (
          <EditorialBlock props={{
            text:        (p.text        as string)  ?? '',
            fontFamily:  (p.fontFamily  as string)  ?? 'Merriweather',
            fontSize:    (p.fontSize    as number)  ?? 18,
            lineHeight:  (p.lineHeight  as number)  ?? 1.6,
            textColor:   (p.textColor   as string)  ?? '#212529',
            bgColor:     (p.bgColor     as string)  ?? 'transparent',
            obstacles:   Array.isArray(p.obstacles) ? p.obstacles : [],
            customCss:   (p.customCss   as string)  ?? '',
          }} />
        );

      // ── steps: numbered steps with large accent counter ──────────────────────
      case "steps":
        return <StepsBlock c={{ steps: p.steps as any, stepsDividers: p.stepsDividers as any, stepsLastDivider: p.stepsLastDivider as any, stepsNumberWidth: p.stepsNumberWidth as any }} tc={tc} />;

      // ── photo-strip: horizontal strip of background images ───────────────────
      case "photo-strip":
        return <PhotoStripBlock c={{ photoStripImages: p.images as any, photoStripHeight: p.height as any, photoStripGap: p.gap as any, photoStripHoverBrightness: p.hoverBrightness as any, photoStripColumns: p.columns as any }} />;

      // ── marquee: animated horizontal stat/town strip ─────────────────────────
      case "marquee":
        return <MarqueeBlock c={{
          marqueeItems: p.marqueeItems as any,
          marqueeSpeed: p.marqueeSpeed as any,
          marqueeDirection: p.marqueeDirection as any,
          marqueePauseOnHover: p.marqueePauseOnHover as any,
          marqueeSeparator: p.marqueeSeparator as any,
          marqueeStyle: p.marqueeStyle as any,
        }} />;

      case "packages":
        return <PackagesBlock networkSlug={p.networkSlug as string | undefined} columns={p.packageColumns as number | undefined} heading={p.heading as string | undefined} darkBg={darkBg} />;

      case "contact-form":
        return <ContactFormBlock p={p} darkBg={darkBg} />;

      case "how-steps": {
        const accent = (p.accentColor as string) || "var(--cms-accent, #4caf50)";
        const isLast = !!(p.isLast);
        const textColor = darkBg ? "#fff" : "#1a1a1a";
        return (
          <div style={{ position: "relative", padding: "24px 16px", height: "100%", display: "flex", flexDirection: "column" }}>
            {!isLast && (
              <div style={{
                position: "absolute", top: "36px", right: "-1px",
                width: "50%", height: "2px",
                background: `repeating-linear-gradient(90deg, ${accent} 0, ${accent} 6px, transparent 6px, transparent 12px)`,
                zIndex: 1,
              }} />
            )}
            <div style={{
              width: "44px", height: "44px", borderRadius: "50%",
              background: accent, color: "#fff",
              display: "flex", alignItems: "center", justifyContent: "center",
              fontWeight: 700, fontSize: "16px", marginBottom: "12px",
              flexShrink: 0,
            }}>
              {(p.stepNumber as string) || "01"}
            </div>
            <div style={{ fontWeight: 700, fontSize: "17px", color: textColor, marginBottom: "8px" }}>
              {(p.title as string) || "Step Title"}
            </div>
            <div style={{ fontSize: "14px", color: darkBg ? "rgba(255,255,255,0.75)" : "#666", lineHeight: 1.55 }}>
              {(p.description as string) || "Step description goes here."}
            </div>
          </div>
        );
      }

      // ── gallery-cta: parallax image collage with CTA button ─────────────────
      case "gallery-cta":
        return (
          <GalleryCtaBlock
            heading={(p.heading as string) || "Explore Our Gallery"}
            subtext={(p.subtext as string) || ""}
            accentWord={(p.accentWord as string) || ""}
            buttonText={(p.buttonText as string) || "View Gallery"}
            buttonUrl={(p.buttonUrl as string) || "/gallery"}
            categorySlug={(p.categorySlug as string) || ""}
            stat1Value={(p.stat1Value as string) || ""}
            stat1Label={(p.stat1Label as string) || "Photos"}
            stat2Value={(p.stat2Value as string) || ""}
            stat2Label={(p.stat2Label as string) || "Categories"}
            accentColor={(p.accentColor as string) || "#f59e0b"}
            overlayOpacity={typeof p.overlayOpacity === "number" ? p.overlayOpacity : 55}
            textColor={(p.textColor as string) || "#ffffff"}
          />
        );

      // ── default: unknown block type — render the type name as a placeholder ─
      default:
        return (
          <div style={{ padding: "20px", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "#6c757d" }}>
            <span style={{ fontSize: "12px" }}>{block.type}</span>
          </div>
        );
    }
  }

  return (
    <div ref={blockRef} className={shellClasses.join(" ")} style={shellStyle}>
      {customCss && <BlockStyleInjector css={customCss} />}
      {overlayOpac > 0 && (
        <div aria-hidden style={{
          position: "absolute", inset: 0, zIndex: 1, pointerEvents: "none",
          background: overlayColor, opacity: overlayOpac / 100, borderRadius: "inherit",
        }} />
      )}
      <div style={{ position: "relative", zIndex: 2, height: "100%" }}>
        {renderInner()}
      </div>
    </div>
  );
}

/**
 * DesignerSubElement — renders a single sub-element within a designer block.
 *
 * Sub-elements are the leaf-level content pieces (heading, paragraph, button, image,
 * badge, divider, icon) defined in a block's subElements array from the designer JSON.
 *
 * When the sub-element has any visual override (background, clip-path, opacity, etc.),
 * it wraps the content in a shell div so those styles don't bleed into the element itself.
 * If there are no overrides, the content is returned unwrapped to keep the DOM shallow.
 *
 * Per-element customCss is scoped with a unique class generated by useId() so rules
 * from different sub-elements do not interfere with each other.
 */
/**
 * DesignerSubElement — renders a single sub-element inside a DesignerBlock.
 *
 * Handles:
 * - Per-type inner content (heading, paragraph, button, image, badge, divider, icon)
 * - Optional visual shell wrapper for background/clip/opacity overrides
 * - Per-element entrance animations (countUp, zoomIn, pulse, fadeIn, slideUp,
 *   bounceIn, blurIn, typewriter) triggered on first viewport intersection
 */
/**
 * Estimate a sub-element's rendered height (in design px) when its height is auto/unset.
 * Only used to WEIGHT the reflow gap between stacked elements, so an approximate line
 * count is sufficient — it never sets an actual box height.
 */
function estimateSubHeight(sub: SubEl, w: number): number {
  const p = sub.props || {};
  const fs = Number(p.fontSize) || (sub.type === "heading" ? 22 : sub.type === "icon" ? 48 : 15);
  const lh = Number(p.lineHeight) || (sub.type === "heading" ? 1.2 : 1.6);
  if (sub.type === "icon") return Number(p.size) || 48;
  if (sub.type === "paragraph" || sub.type === "heading") {
    const text = String(p.text || "");
    const cpl  = Math.max(1, Math.floor(w / (fs * 0.52))); // ~chars per line at this size
    const lines = Math.max(1, Math.ceil(text.length / cpl));
    return fs * lh * lines;
  }
  return fs * lh;
}

type ReflowBlock = { id: number; type: string; pixelPos?: PixelPos; props?: Record<string, unknown>; subElements?: SubEl[] };
type ReflowLeaf = {
  top: number; left: number; width: number; height: number;
  textAlign: React.CSSProperties["textAlign"];
  node: React.ReactNode;
  aspect?: number | null; // non-container block design aspect (w/h), else null
  minH?: number;          // non-container block fallback min-height when no aspect
  selfSizing?: boolean;   // true for template/card-tabs/product-grid — see SELF_SIZING_TYPES
  blockId?: string;       // id used to key this leaf's live-reported content height
};

/**
 * Block types whose real content height on mobile can differ wildly from their desktop
 * aspect ratio — a "template" block bound to a multi-card pricing grid is a good example:
 * on desktop the cards sit side by side in a short, wide box; stacked single-column on
 * mobile (FreeReflowStack, single-column always) the SAME cards need several times that
 * height. Forcing these into `aspectRatio: designW/designH` (the treatment every other
 * free-mode block gets below) reproduces the exact box the desktop design used and clips
 * everything past it via the wrapper's overflow:hidden — a card cut off mid-price, or
 * only the first of three cards visible at all. These three types instead get a
 * content-driven height (see reportHeight/liveHeights in FreeReflowStack) — the same
 * onContentHeight channel Dynamic Content Height Mode already uses for these exact block
 * types elsewhere in this file (DesignerBlock's card-tabs/product-grid ResizeObserver and
 * "template" case's postMessage wiring), just consumed here instead of by the section.
 */
const SELF_SIZING_TYPES = new Set(["template", "card-tabs", "product-grid"]);

/**
 * FreeReflowStack — the free-mode layout of an UNDESIGNED Tablet or Mobile (see usesReflowLayout): up to 991px.
 * Instead of shrinking the whole designer canvas into a tiny scaled photograph, it lays
 * the design's leaves out as a single readable column:
 *  1. Collect leaves — every sub-element of a container block (absolute box = block
 *     pixelPos + sub {x,y,w,h}) and every non-container block (its pixelPos box).
 *  2. Order them in READING ORDER — top banded to ~24px rows, then left-to-right.
 *  3. Stack them full-width; the GAP between two consecutive leaves mirrors how close
 *     they were in the design: rendered = clamp(4, originalGap * scaleGuess, 28). So
 *     elements that overlapped or sat adjacent (e.g. a paragraph and the emphasized
 *     heading continuing its sentence) render tight and read as connected, while
 *     far-apart elements keep a normal gap. Fonts become readable fluid clamps (mobile).
 *  4. SELF_SIZING_TYPES (template/card-tabs/product-grid) skip the aspect-ratio box
 *     every other block gets and instead grow to their own live-reported content height
 *     — see reportHeight below and SELF_SIZING_TYPES' doc comment for why.
 */
function FreeReflowStack({ blocks, designerCanvasW, containerW, darkBg }: {
  blocks: ReflowBlock[]; designerCanvasW: number; containerW: number; darkBg: boolean;
}) {
  const isContainerType = (t: string) => t === "text" || t === "text-block" || t === "card";

  // reflowBackdrop-flagged volts (see lib/flexible/reflow-backdrop.ts for the full
  // rationale) never become sequential leaves — they're pulled out here and rendered
  // once, collectively, as a shared backdrop layer behind the whole stack (below).
  // Non-flagged blocks (the common case, including ordinary/fullBleed volts — fullBleed
  // ones are already dropped before this component is ever called, see the caller) are
  // completely unaffected: same leafBlocks array an unflagged `blocks` prop would produce.
  const { leafBlocks, backdropBlocks } = partitionReflowBlocks(blocks);

  // Live content height per self-sizing leaf (keyed by block id), reported by
  // DesignerBlock's own onContentHeight channel (postMessage for "template", a
  // ResizeObserver for "card-tabs"/"product-grid" — same mechanism Dynamic Content
  // Height Mode already uses elsewhere in this file). Undefined until the first report
  // lands, so those leaves start at a placeholder minHeight and grow once real content
  // height is known — never a fixed aspect-ratio box that can clip a multi-card grid.
  const [liveHeights, setLiveHeights] = useState<Record<string, number>>({});
  const reportHeight = useCallback((id: string, px: number) => {
    setLiveHeights((h) => (h[id] === px ? h : { ...h, [id]: px }));
  }, []);

  const leaves: ReflowLeaf[] = [];
  for (const block of leafBlocks) {
    const pos  = block.pixelPos || { x: 0, y: 0, w: 300, h: 180 };
    const subs = (block.subElements || []) as SubEl[];
    if (isContainerType(block.type) && subs.length > 0) {
      subs.forEach((sub, si) => {
        const w = sub.w != null ? sub.w : pos.w;
        const h = sub.h != null ? sub.h : estimateSubHeight(sub, w);
        leaves.push({
          top: (pos.y || 0) + (sub.y || 0),
          left: (pos.x || 0) + (sub.x || 0),
          width: w, height: h,
          textAlign: (sub.props?.textAlign as React.CSSProperties["textAlign"]) || undefined,
          node: <DesignerSubElement key={String(block.id) + "-" + si} sub={sub} mobile />,
        });
      });
    } else if (SELF_SIZING_TYPES.has(block.type)) {
      const blockId = String((block as unknown as { id?: string | number }).id ?? "");
      leaves.push({
        top: pos.y || 0, left: pos.x || 0, width: pos.w, height: pos.h,
        textAlign: undefined,
        selfSizing: true,
        blockId,
        minH: liveHeights[blockId] ?? 240, // placeholder for one card until the real report lands
        node: <DesignerBlock key={block.id} block={block} darkBg={darkBg} onContentHeight={reportHeight} />,
      });
    } else {
      const aspect = pos.w > 0 && pos.h > 0 ? pos.w / pos.h : null;
      leaves.push({
        top: pos.y || 0, left: pos.x || 0, width: pos.w, height: pos.h,
        textAlign: undefined,
        aspect,
        minH: aspect ? undefined : Math.max(80, Math.min(pos.h || 0, 420)),
        node: <DesignerBlock key={block.id} block={block} darkBg={darkBg} />,
      });
    }
  }

  // Reading order: band the top to ~24px rows so near-level elements read left-to-right,
  // then fall back to source order for exact ties.
  const band = (y: number) => Math.round(y / 24);
  const ordered = leaves
    .map((leaf, i) => ({ leaf, i }))
    .sort((a, b) => band(a.leaf.top) - band(b.leaf.top) || a.leaf.left - b.leaf.left || a.i - b.i)
    .map((x) => x.leaf);

  // scaleGuess ≈ how much the design is compressed horizontally into the phone column.
  const scaleGuess = designerCanvasW > 0 ? containerW / designerCanvasW : 0.26;

  // Backdrop-only section (every block got excluded as a reflowBackdrop leaf, so
  // leafBlocks is empty): this flex column's only in-flow content is the (now-empty)
  // leaves wrapper below, which naturally sizes to 0px — and since ReflowBackdropLayer
  // is position:absolute (inset:0, doesn't contribute to flow height), the WHOLE wrapper,
  // backdrop included, would silently collapse to 0px and vanish. That directly
  // contradicts this feature's own "never silently vanish" rule (the voltId safety check
  // in isReflowBackdropVolt exists for exactly this reason — see
  // lib/flexible/reflow-backdrop.ts). Give the wrapper a real minHeight in that one case
  // only, derived from the backdrop blocks' own authored pixelPos.h (so it reflects the
  // designed card's size) clamped to the same "sensible mobile box" range already used
  // for an ordinary non-aspect leaf elsewhere in this component (Math.max(80, Math.min(
  // pos.h||0, 420)) above) — floored at 240 (the same SELF_SIZING placeholder height used
  // above) so even a tiny/zero authored height still renders a visible box. Every other
  // (leaves-present) case is untouched: leafBlocks.length is 0 only when every block in
  // the section was backdrop-flagged, which is this new, narrow edge case exactly.
  const backdropOnlyMinHeight = leafBlocks.length === 0 && backdropBlocks.length > 0
    ? Math.max(240, Math.min(420, Math.max(...backdropBlocks.map((b) => b.pixelPos?.h || 0))))
    : undefined;

  // 12px, not the original 20px — this sits inside the shared `.container-fluid`
  // wrapper (FlexibleSectionRenderer.tsx), which already contributes its own default
  // Bootstrap gutter (12px/side). The two were stacking to 32px/side (64px total on a
  // 375px phone), squeezing a self-sizing block like the pricing widget's iframe down
  // to 311px — not enough room for its own tab row, cutting off the last tab.
  // 12px/side here (24px/side combined with the gutter) still gives every block real
  // breathing room from the screen edge, just not doubled.
  return (
    <div style={{
      display: "flex", flexDirection: "column", width: "100%", padding: "0 12px", position: "relative",
      ...(backdropOnlyMinHeight ? { minHeight: backdropOnlyMinHeight } : {}),
    }}>
      {/* Backdrop layer (reflowBackdrop-flagged volts) — absolutely positioned behind the
          WHOLE reflowed column (inset:0 of this relative wrapper, so it inherits the same
          "0 12px" padding box the leaves column occupies — same width as the text). v1
          scope: full stack height, not a per-leaf partial-overlap range (see
          lib/flexible/reflow-backdrop.ts doc comment). Explicit zIndex:0 vs the leaves
          wrapper's zIndex:1 below — NOT implicit DOM order — because a position:absolute
          sibling paints ABOVE static/flex in-flow siblings by default regardless of source
          order; only comparing explicit z-index values between the two positioned
          siblings reliably keeps the backdrop behind the text. */}
      {backdropBlocks.length > 0 && (
        <ReflowBackdropLayer blocks={backdropBlocks} />
      )}
      <div style={{ display: "flex", flexDirection: "column", width: "100%", position: "relative", zIndex: 1 }}>
        {ordered.map((leaf, i) => {
          const prev = i > 0 ? ordered[i - 1] : null;
          let marginTop = 0;
          if (prev) {
            const originalGap = leaf.top - (prev.top + prev.height);
            marginTop = Math.max(4, Math.min(28, originalGap * scaleGuess));
          }
          const isBlock = leaf.aspect !== undefined || leaf.minH !== undefined;
          return (
            <div key={i} style={{ width: "100%", marginTop, textAlign: leaf.textAlign }}>
              {isBlock ? (
                <div style={{
                  position: "relative", width: "100%",
                  // selfSizing leaves need overflow:visible, not hidden — the height below
                  // is a live-reported value (or a starting placeholder before the first
                  // report lands), and clipping to it would silently hide real content on
                  // any undershoot instead of the brief, self-correcting visual overlap
                  // visible gives instead. Every other leaf keeps the original hidden
                  // (their box is the design's own aspect ratio, never underestimated).
                  overflow: leaf.selfSizing ? "visible" : "hidden",
                  ...(leaf.aspect ? { aspectRatio: `${leaf.aspect}` } : {}),
                  // selfSizing: an explicit `height` (not minHeight) — a percentage height
                  // on the "template" leaf's own <iframe> (height:100%, see TemplateBlock)
                  // only resolves against a DEFINITE containing-block height; minHeight
                  // alone leaves the computed height 'auto' (indeterminate), so the iframe
                  // would fall back to its 300×150 UA default — the exact bug already fixed
                  // once for grid-mode template blocks (see FILL_TYPES above).
                  ...(leaf.selfSizing ? { height: leaf.minH } : leaf.minH != null ? { minHeight: leaf.minH } : {}),
                }}>
                  {leaf.node}
                </div>
              ) : leaf.node}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Renders reflowBackdrop-flagged volt blocks (see lib/flexible/reflow-backdrop.ts)
// collectively as ONE shared decorative layer filling FreeReflowStack's relative wrapper
// (inset:0 — the whole reflowed column's box). Deliberately NOT FullBleedVoltLayer: that
// component means "cover the whole SECTION edge to edge", which is the wrong contract for
// a bounded decorative card stretched to section size (the exact over-promotion mistake
// made and reverted elsewhere in this file today) — this is a separate, narrower layer
// scoped to the reflow column only. Multiple flagged blocks stack in array order (same
// convention fullBleedVolts.map already uses for multiple full-bleed layers). Slot-building
// uses buildReflowBackdropVoltSlots() below, derived from the shared VOLT_SLOT_KEYS/
// slotPropKey (public/volt-slots-rules.js) — this is NEW code (2026-10), so unlike the two
// EXISTING inline slot-builders (FullBleedVoltLayer above, DesignerBlocksRenderer's 'volt'
// case — both untouched, "kept inline to leave that case byte-for-byte unchanged" is a
// precedent for already-reviewed working code, not for new code) CLAUDE.md's "ONE SYSTEM
// PER CONCERN" applies with no override: "None for new code in the Flexible Designer/
// renderer system".
//
// fitMode="fill", NOT "cover": at a typical reflow column width (~351px, per a 500×400-
// authored card) the backdrop's inset:0 box is as tall as the WHOLE reflowed leaf stack
// (v1 scope — see lib/flexible/reflow-backdrop.ts), often several hundred/thousand px —
// nothing like the card's own 500:400 aspect. VoltRenderer's "cover" path (fitMode==='cover'
// branch) scales the design stage by coverScale = max(1, coverBox.h / baseH) and CROPS
// everything outside the box via the wrapper's overflow:hidden; a tall/narrow box forces a
// large coverScale (5x+), so only a thin center sliver of the card's width survives the
// crop — its rounded corners, border and shadow (all near the edges) are cut away entirely,
// leaving an unrecognizable tinted rectangle. VoltRenderer's "fill" path instead renders the
// stage at exactly width:100%/height:100% of the box with no scale/crop (its layers are
// %-based, so they stretch non-uniformly to fill it) — every layer, including the corners/
// border/shadow, stays fully on-screen; the card reads as (a stretched) itself rather than
// a cropped fragment of itself, which is the actual intent here ("render the card as
// designed, just smaller/narrower").
function buildReflowBackdropVoltSlots(p: Record<string, unknown>): Record<string, string | undefined> {
  const nested = (p.slots && typeof p.slots === "object" ? p.slots : {}) as Record<string, string>;
  return Object.fromEntries(VOLT_SLOT_KEYS.map((k) => [k, (p[slotPropKey(k)] as string) || nested[k] || undefined]));
}

function ReflowBackdropLayer({ blocks }: { blocks: ReflowBlock[] }) {
  return (
    <div aria-hidden="true" style={{ position: "absolute", inset: 0, zIndex: 0, overflow: "hidden", pointerEvents: "none" }}>
      {blocks.map((b) => {
        const p = b.props || {};
        const voltId = p.voltId as string | undefined;
        if (!voltId) return null;
        const voltSlots = buildReflowBackdropVoltSlots(p);
        const productId = (p.productId as string) || undefined;
        return (
          <div key={b.id} style={{ position: "absolute", inset: 0 }}>
            <VoltBlock voltId={voltId} slots={voltSlots} fitMode="fill" productId={productId} />
          </div>
        );
      })}
    </div>
  );
}

/**
 * Fluid font size for the free-mode mobile reflow. Maps a fixed design px size to a
 * `clamp(floor, vw, designPx)` so headings/paragraphs are readable on small screens
 * (never the tiny scaled-down px they'd get from the desktop stage) yet never exceed
 * their designed size on wider phones. floor and vw formulas are fixed by spec.
 */
function mobileFontClamp(px: number): string {
  const floor = Math.round(Math.min(Math.max(14, px * 0.5), 44));
  const vw = (px / 14.4) * 1.55;
  return `clamp(${floor}px, ${vw.toFixed(2)}vw, ${px}px)`;
}

/**
 * DesignerSubElement flags:
 * - `exact`  (desktop free stage): reproduce the designer canvas 1:1 — the wrapper
 *   width governs wrapping, so suppress the paragraph maxWidth the designer never
 *   applies, match its white-space (pre-wrap + break-word) so line breaks land
 *   identically, and apply the designer's own text-metric DEFAULTS (heading
 *   line-height 1.2, paragraph 14px/1.6, text-align left, letter-spacing 0,
 *   text-transform none, #212529 text) instead of inheriting the site theme's —
 *   the canvas resolves un-set props to those values, so inheriting anything else
 *   changes wrap width/line height and breaks the 1:1 match.
 * - `darkBg` (with exact): keeps the default text colour inherited on dark section
 *   backgrounds (the white designer canvas can't represent those) so default-colour
 *   text never renders near-black on black.
 * - `mobile` (free reflow): render readable fluid fonts via mobileFontClamp and let
 *   text wrap naturally at full column width.
 */
function DesignerSubElement({ sub, pkg, mobile, exact, darkBg }: { sub: SubEl; pkg?: PackageLike | null; mobile?: boolean; exact?: boolean; darkBg?: boolean }) {
  const uid    = useId();
  // Sanitise the React useId string (contains colons) for use as a CSS class name
  const scopeClass = `dsub-${uid.replace(/:/g, "")}`;
  const styleRef   = useRef<HTMLStyleElement>(null);
  const rawP   = sub.props || {};
  // When the parent card is bound to a package, resolve {{pkg.*}} tokens in any
  // string prop (text, etc.) so sub-elements render live package values.
  const p: Record<string, unknown> = pkg
    ? Object.fromEntries(Object.entries(rawP).map(([k, v]) => [k, typeof v === "string" ? resolvePackageTokens(v, pkg) : v]))
    : rawP;

  // Outlined text — CLEAN hollow outline via the hero's feMorphology technique (#95).
  // -webkit-text-stroke centres the stroke ON the glyph contour, so heavy fonts paint
  // stray internal lines where contours self-approach (R leg/bowl, W inner Vs, B bowls).
  // Instead: render the glyphs FILLED in the outline colour and apply an SVG filter —
  // erode(SourceAlpha) composited OUT of SourceGraphic — leaving a constant-width hollow
  // band that follows the glyph for ANY font with zero junction artifacts. Same filter
  // structure as HeroCarousel.renderRowInner; applied here as a CSS `filter: url(#id)`
  // on the text element itself so multi-line text works and layout metrics are untouched.
  // The designer canvas (createSubElementDOM) applies the identical filter → 1:1.
  // Outline colour: explicit p.outlineColor, else #000000 (the default shown in the props
  // panel + floating toolbar colour pickers). It must NOT fall back to the glyph colour —
  // a white heading toggled "outlined" without picking a colour would inherit white and
  // paint an invisible white hollow outline on a light background (#95 regression). thickness = erode radius.
  const outlineColor    = (p.outlineColor as string) || "#000000";
  const outlineRadius   = Number(p.outlineWidth) || 1;
  const outlineFilterId = `dsub-outline-${scopeClass}`;
  // Text shadow (opt-in) — keeps text legible over busy/photographic backgrounds.
  // OFF by default so existing sections are visually unchanged.
  // For OUTLINED (hollow) text a plain text-shadow fills the transparent glyph body with a
  // solid ghost, so instead the shadow is emitted as filter: drop-shadow(...) — which traces
  // the rendered outline stroke — and merged into the same filter that carries the outline
  // erode (never clobbering it). Non-outlined text keeps a normal text-shadow.
  const shadowX     = Number(p.shadowX) || 0;
  const shadowY     = p.shadowY    !== undefined ? Number(p.shadowY)    : 2;
  const shadowBlur  = p.shadowBlur !== undefined ? Number(p.shadowBlur) : 4;
  const shadowColor = (p.shadowColor as string) || "#000000";
  const dropShadow  = `drop-shadow(${shadowX}px ${shadowY}px ${shadowBlur}px ${shadowColor})`;
  const outlinedStyle: React.CSSProperties = p.outlined
    ? { color: outlineColor, filter: `url(#${outlineFilterId})${p.textShadow ? ` ${dropShadow}` : ""}` }
    : {};
  const textShadowStyle: React.CSSProperties = p.textShadow && !p.outlined
    ? { textShadow: `${shadowX}px ${shadowY}px ${shadowBlur}px ${shadowColor}` }
    : {};
  // Hidden SVG carrying the filter def the CSS filter above references (only when outlined).
  const outlineDefs = p.outlined ? (
    <svg aria-hidden="true" focusable="false" width={0} height={0}
         style={{ position: "absolute", width: 0, height: 0, overflow: "hidden" }}>
      <defs>
        <filter id={outlineFilterId} x="-25%" y="-25%" width="150%" height="150%">
          <feMorphology in="SourceAlpha" operator="erode" radius={outlineRadius} result="eroded" />
          <feComposite in="SourceGraphic" in2="eroded" operator="out" />
        </filter>
      </defs>
    </svg>
  ) : null;

  // ── Animation props ───────────────────────────────────────────────────────
  const animEffect   = (p.animEffect   as string) || "none";
  const animDuration = Number(p.animDuration) || 1000;
  const animDelay    = Number(p.animDelay)    || 0;
  const animRepeat   = !!p.animRepeat;
  // Ref to the animation wrapper div (anime.js targets this element)
  const subRef       = useRef<HTMLDivElement>(null);
  // Ref to the <span> used for countUp / typewriter text animation
  const countSpanRef = useRef<HTMLSpanElement>(null);
  // Prevent retriggering non-looping animations
  const animDone     = useRef(false);

  // Trigger entrance animation when sub-element first enters the viewport
  useEffect(() => {
    if (animEffect === "none" || sub.type === "divider" || !subRef.current) return;
    const el = subRef.current;
    animDone.current = false;

    const obs = createEntranceObserver(([entry]) => {
      if (!isEntranceVisible(entry)) return;
      if (!animRepeat && animDone.current) return;
      animDone.current = true;
      // Pulse loops so we don't disconnect — everything else disconnects after first trigger
      if (animEffect !== "pulse") obs.disconnect();

      const doAnim = () => {
        switch (animEffect) {
          case "countUp": {
            // Animate the counter span from 0 → target number using rAF ease-out cubic
            const span = countSpanRef.current;
            if (!span) return;
            const target = Number(span.dataset.target) || 0;
            const start  = performance.now();
            function stepCount(now: number) {
              const t = Math.min((now - start) / animDuration, 1);
              const eased = 1 - Math.pow(1 - t, 3); // ease-out cubic
              span!.textContent = Math.round(eased * target).toLocaleString();
              if (t < 1) requestAnimationFrame(stepCount);
            }
            requestAnimationFrame(stepCount);
            break;
          }
          case "zoomIn":
            animate(el, { scale: [0.3, 1], opacity: [0, 1], duration: animDuration, ease: "spring(1, 80, 10, 8)" });
            break;
          case "pulse":
            // Loop: scale up and back down continuously
            animate(el, { scale: [1, 1.1, 1], duration: animDuration, ease: "easeInOutSine", loop: animRepeat ? true : 1 });
            break;
          case "fadeIn":
            animate(el, { opacity: [0, 1], duration: animDuration, ease: "cubicBezier(0.4,0,0.2,1)" });
            break;
          case "slideUp":
            animate(el, { translateY: [40, 0], opacity: [0, 1], duration: animDuration, ease: "cubicBezier(0.4,0,0.2,1)" });
            break;
          case "bounceIn":
            animate(el, { scale: [0.3, 1.08, 0.95, 1.02, 1], opacity: [0, 1, 1, 1, 1], duration: animDuration, ease: "spring(1, 80, 10, 0)" });
            break;
          case "blurIn":
            animate(el, { filter: ["blur(14px)", "blur(0px)"], opacity: [0, 1], duration: animDuration, ease: "cubicBezier(0.4,0,0.2,1)" });
            break;
          case "typewriter": {
            // Reveal full text one character at a time
            const span = countSpanRef.current;
            if (!span) return;
            const fullText = span.dataset.fulltext || "";
            span.textContent = "";
            let i = 0;
            const charDur = animDuration / Math.max(fullText.length, 1);
            function typeNext() {
              if (i < fullText.length) { span!.textContent = fullText.slice(0, ++i); setTimeout(typeNext, charDur); }
            }
            typeNext();
            break;
          }
        }
      };

      // Respect the per-element delay setting
      if (animDelay > 0) setTimeout(doAnim, animDelay);
      else doAnim();
    });

    obs.observe(el);
    return () => obs.disconnect();
  }, [animEffect, animDuration, animDelay, animRepeat, sub.type]);

  // ── Visual layer props ────────────────────────────────────────────────────
  const bgColor    = (p.bgColor    as string) || "";
  const bgImage    = safeUrl((p.bgImage    as string) || "");
  const bgGradient = (p.bgGradient as string) || "";
  const clipPath   = (p.clipPath   as string) || "";
  // Convert 0-100 opacity prop to a CSS 0.0-1.0 value; undefined means inherit
  const elOpacity  = p.opacity    !== undefined ? Number(p.opacity) / 100 : undefined;
  const zIdx       = p.zIndex     !== undefined ? Number(p.zIndex)        : undefined;
  const elPad      = p.elPadding  !== undefined ? `${Number(p.elPadding)}px` : undefined;
  const elRadius   = p.elRadius   !== undefined ? `${Number(p.elRadius)}px`  : undefined;
  const customCss  = (p.customCss  as string) || "";

  // button and badge render bgColor inside inner() — don't let bgColor trigger a shell wrapper
  const bgColorForShell = (sub.type === "button" || sub.type === "badge") ? "" : bgColor;
  // Determine whether a shell wrapper is needed for any visual override
  const hasShell = !!(bgColorForShell || bgImage || bgGradient || clipPath ||
                      elOpacity !== undefined || zIdx !== undefined || elPad || elRadius || customCss);

  // Inject scoped customCss into the accompanying <style> element whenever it changes
  useEffect(() => {
    if (styleRef.current && customCss) {
      styleRef.current.textContent = `.${scopeClass}{${customCss}}`;
    }
  }, [customCss, scopeClass]);

  // ── Inner content per type ────────────────────────────────────────────────
  /**
   * inner — switch dispatcher that returns the raw JSX for the sub-element type.
   * Kept separate from the shell so the same content can be rendered with or without a wrapper.
   */
  function inner(): React.ReactNode {
    switch (sub.type) {
      // ── heading: styled block-level heading (not a semantic h-tag — respects font props) ─
      case "heading": {
        const mb   = p.marginBottom !== undefined ? `${Number(p.marginBottom)}px` : "8px";
        const text = (p.text as string) || "Heading";
        // countUp: extract a numeric value from the text and animate 0→num
        const cuMatch = animEffect === "countUp" ? text.match(/^([^0-9]*)(\d[\d,.]*)(.*)$/) : null;
        const cuNum   = cuMatch ? parseFloat(cuMatch[2].replace(/[,.]/g, "")) : NaN;
        const textContent = (cuMatch && !isNaN(cuNum))
          ? <>{cuMatch[1]}<span ref={countSpanRef} data-target={String(cuNum)}>0</span>{cuMatch[3]}</>
          : animEffect === "typewriter"
          ? <span ref={countSpanRef} data-fulltext={text} />
          : text;
        return (
          <div style={{
            // Shared with the Designer canvas (public/flexible-designer.html) via
            // computeSubElementStyle — see its doc comment in flexible-render-rules.js
            // for exactly which defaults `exact`/`mobile`/`darkBg` each resolve to.
            ...computeSubElementStyle("heading", p, {
              exact, mobile, darkBg,
              // Live-only safety net for stored data measured against a still-loading webfont: a heading the
              // Designer measured as ONE line stays on one line (see computeSubElementStyle / measuredLineCount).
              measuredH: exact ? sub._measuredH : undefined,
              fixedHeight: sub.h != null,
              // Stamped by the Designer when the measurement was taken with webfonts settled: trusted as-is.
              measurementSettled: sub._fontsSettled === true,
            }),
            ...outlinedStyle,
            ...textShadowStyle,
            marginBottom:  hasShell ? 0 : mb,
            marginTop:     0,
          }}>
            {typeof textContent === "string" ? renderAccentText(textContent) : textContent}
          </div>
        );
      }
      // ── eyebrow: small uppercase label (Designer sub-element type since #67, 2026-07-03).
      //    Until 2026-09-15 this type had NO branch here and fell into the `default: return
      //    null` below — so an eyebrow authored on the canvas rendered NOTHING on the live
      //    page (reported as "the Volt block covers it"; it was never a stacking issue).
      //    Styles come from the shared computeSubElementStyle, same as heading/paragraph. ──
      case "eyebrow": {
        const mb   = p.marginBottom !== undefined ? `${Number(p.marginBottom)}px` : "8px";
        const text = (p.text as string) || "";
        const textContent = animEffect === "typewriter"
          ? <span ref={countSpanRef} data-fulltext={text} />
          : text;
        return (
          <div style={{
            ...computeSubElementStyle("eyebrow", p, { exact, mobile, darkBg }),
            ...outlinedStyle,
            ...textShadowStyle,
            marginBottom:  hasShell ? 0 : mb,
            marginTop:     0,
          }}>
            {textContent}
          </div>
        );
      }
      // ── paragraph: flowing text block with configurable typography ──────
      case "paragraph": {
        const mb   = p.marginBottom !== undefined ? `${Number(p.marginBottom)}px` : "8px";
        const text = (p.text as string) || "";
        const cuMatch = animEffect === "countUp" ? text.match(/^([^0-9]*)(\d[\d,.]*)(.*)$/) : null;
        const cuNum   = cuMatch ? parseFloat(cuMatch[2].replace(/[,.]/g, "")) : NaN;
        const textContent = (cuMatch && !isNaN(cuNum))
          ? <>{cuMatch[1]}<span ref={countSpanRef} data-target={String(cuNum)}>0</span>{cuMatch[3]}</>
          : animEffect === "typewriter"
          ? <span ref={countSpanRef} data-fulltext={text} />
          : text;
        return (
          <p style={{
            // Shared with the Designer canvas (public/flexible-designer.html) via
            // computeSubElementStyle — including the maxWidth-suppression-under-exact
            // rule (#79: the wrapper/column width is authoritative in exact/mobile
            // modes, so a paragraph maxWidth would wrap narrower than the canvas).
            ...computeSubElementStyle("paragraph", p, { exact, mobile, darkBg }),
            ...outlinedStyle,
            ...textShadowStyle,
            marginBottom:  hasShell ? 0 : mb,
            marginTop:     0,
          }}>
            {textContent}
          </p>
        );
      }
      // ── button: anchor styled as a button, navigates to navTarget ────────
      case "button": {
        const icon = p.icon as string | undefined;
        return (
          <a href={String(p.navTarget || "#")} style={{
            // exact: the designer canvas renders the button as a block-level div that fills
            // its sub-element wrapper and centers its text (`_btn.style.display='block';
            // _btn.style.textAlign='center'` in createSubElementDOM, public/flexible-designer.html)
            // — not an inline-block sized to its own text. The free-canvas wrapper (~line 2218)
            // is position:absolute, not flex, so the old alignSelf:"center" here was inert and
            // the button rendered narrow + left-aligned instead of matching the canvas. Only
            // override for `exact` — the flex-column card/banner/stats layouts below still want
            // a content-sized, alignSelf-centered button and are untouched.
            // exact: designer's .se-button class default is 12px — createSubElementDOM never
            // overrides it inline for the button branch. The old fixed 14px overstated it.
            ...computeSubElementStyle("button", p, { exact }),
          }}>
            {icon && <i className={`bi ${icon} me-1`} />}
            {(p.text as string) || "Button"}
          </a>
        );
      }
      // ── image: inline image with optional clip-path and opacity override ─
      case "image": {
        const imgRadius = p.elRadius !== undefined ? `${Number(p.elRadius)}px` : "6px";
        const imgOpacity = p.opacity !== undefined ? Number(p.opacity) / 100 : undefined;
        return p.src
          ? <img src={p.src as string} alt={(p.alt as string) || ""} style={{
              maxWidth:     "100%",
              display:      "block",
              borderRadius: imgRadius,
              marginBottom: "8px",
              ...(imgOpacity !== undefined ? { opacity: imgOpacity } : {}),
              ...(clipPath ? { clipPath } : {}),
            }} />
          : null;
      }
      // ── badge: pill-shaped inline label ──────────────────────────────────
      case "badge": {
        const br = p.borderRadius !== undefined ? `${Number(p.borderRadius)}px` : "20px";
        return (
          <span style={{
            display:       "inline-block",
            background:    (p.bgColor   as string) || "#0d6efd",
            color:         (p.textColor as string) || "#fff",
            padding:       "2px 10px",
            borderRadius:  br,
            fontSize:      p.fontSize ? `${Number(p.fontSize)}px` : "11px",
            fontWeight:    700,
            marginBottom:  hasShell ? 0 : "8px",
            letterSpacing: "0.5px",
          }}>
            {(p.text as string) || "Badge"}
          </span>
        );
      }
      // ── divider: simple horizontal rule with configurable colour ─────────
      case "divider":
        return <hr style={{ borderColor: (p.dividerColor as string) || "#dee2e6", borderTopWidth: `${Number(p.thickness ?? 2)}px`, borderStyle: "solid", borderLeft: "none", borderRight: "none", borderBottom: "none", margin: "8px 0" }} />;
      // ── icon: Bootstrap Icon with configurable size and colour ────────────
      case "icon":
        return (
          <i className={`bi ${(p.iconName as string) || "bi-star"}`} style={{
            fontSize:   mobile ? mobileFontClamp(Number(p.size) || 48) : `${Number(p.size) || 48}px`,
            color:      (p.color as string) || "#0d6efd",
            display:    "block",
            textAlign:  (p.textAlign as React.CSSProperties["textAlign"]) || "left",
          }} />
        );
      // Unknown sub-element type — render nothing
      default:
        return null;
    }
  }

  // Divider needs no shell and no animation wrapper
  if (sub.type === "divider") return inner() as React.ReactElement;

  // ── Shell wrapper with visual layer ──────────────────────────────────────
  // Priority order for backgrounds: image > gradient > solid colour (first match wins)
  const shellStyle: React.CSSProperties = {
    ...(bgImage     ? { background: `url("${bgImage}") center/cover no-repeat` }      : {}),
    ...(!bgImage && bgGradient ? { background: bgGradient }                           : {}),
    ...(!bgImage && !bgGradient && bgColorForShell ? { backgroundColor: bgColorForShell } : {}),
    ...(clipPath    ? { clipPath }                                                     : {}),
    ...(elOpacity   !== undefined  ? { opacity: elOpacity }                           : {}),
    // zIndex requires position:relative to take effect
    ...(zIdx        !== undefined  ? { position: "relative" as const, zIndex: zIdx }  : {}),
    ...(elPad       ? { padding: elPad }                                              : {}),
    // overflow:hidden clips content to the rounded corners
    ...(elRadius    ? { borderRadius: elRadius, overflow: "hidden" as const }         : {}),
    marginBottom: p.marginBottom !== undefined ? `${Number(p.marginBottom)}px` : "8px",
  };

  // Build the content node (shell or bare). outlineDefs (hidden 0×0 svg) hosts the
  // feMorphology filter that outlined heading/paragraph text references (#95).
  const contentNode = hasShell
    ? (
      <div className={scopeClass} style={shellStyle}>
        {customCss && <style ref={styleRef} />}
        {outlineDefs}
        {inner()}
      </div>
    )
    : <>{outlineDefs}{inner()}</>;

  // When an animation effect is active, wrap in a ref div so anime.js can target it
  if (animEffect !== "none") {
    return <div ref={subRef}>{contentNode}</div>;
  }

  return contentNode;
}

// ─── Layout Engines ───────────────────────────────────────────────────────────

/**
 * GridLayout — renders FlexibleElements into an explicit row×column grid.
 *
 * Builds a 2-D array (grid[row][col]) by placing each element at its declared
 * grid coordinates (1-indexed, converted to 0-indexed internally).
 *
 * A `consumed` matrix tracks columns that are covered by a preceding element's
 * gridColSpan so those cells are skipped during rendering (avoids empty ghost cells).
 *
 * Rendered using CSS flexbox rows with percentage-based column widths so the layout
 * degrades gracefully when the container is narrower than expected.
 */
function GridLayout({ layout, elements, darkBg }: {
  layout: FlexibleSection["content"]["layout"];
  elements: FlexibleElement[];
  darkBg: boolean;
}) {
  const { gridRows = 1, gridCols = 12, gridGap = 20 } = layout;

  // Initialise an empty 2-D array of element buckets indexed by [row][col]
  const grid: FlexibleElement[][][] = Array.from({ length: gridRows }, () =>
    Array.from({ length: gridCols }, () => [])
  );

  // Place each grid-mode element into the correct cell (0-indexed)
  elements.forEach((el) => {
    if (el.position.mode === "grid" && el.position.gridRow && el.position.gridCol) {
      const r = el.position.gridRow - 1;
      const c = el.position.gridCol - 1;
      if (r >= 0 && r < gridRows && c >= 0 && c < gridCols) grid[r][c].push(el);
    }
  });

  // Mark columns that are spanned by a multi-column element so they are not rendered separately
  const consumed: boolean[][] = Array.from({ length: gridRows }, () => Array(gridCols).fill(false));
  elements.forEach((el) => {
    if (el.position.mode === "grid" && el.position.gridRow && el.position.gridCol) {
      const r = el.position.gridRow - 1;
      const c = el.position.gridCol - 1;
      const span = (el.position.gridColSpan || 1) - 1;
      for (let i = 1; i <= span && c + i < gridCols; i++) consumed[r][c + i] = true;
    }
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: `${gridGap}px` }}>
      {grid.map((row, rowIdx) => (
        <div key={rowIdx} style={{ display: "flex", gap: `${gridGap}px`, alignItems: "stretch" }}>
          {row.map((cell, colIdx) => {
            // Skip cells that are consumed by a spanning element starting in a previous column
            if (consumed[rowIdx][colIdx]) return null;
            const colSpan = cell[0]?.position.gridColSpan || 1;
            // Calculate percentage width as a fraction of the total columns
            const pct     = (colSpan / gridCols) * 100;
            // Render an empty spacer for cells with no elements
            if (cell.length === 0) {
              return <div key={colIdx} style={{ flex: `0 0 ${pct}%` }} />;
            }
            return (
              // Subtract a proportional share of the gap from the cell width to maintain alignment
              <div key={colIdx} style={{ flex: `0 0 calc(${pct}% - ${(gridGap * (gridCols - 1) / gridCols)}px)`, minWidth: 0 }}>
                {cell.map((el) => <ElementRenderer key={el.id} element={el} darkBg={darkBg} />)}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * AbsoluteLayout — renders FlexibleElements with CSS absolute positioning.
 * Each element's position, size and z-index come directly from el.position.
 * Only elements with position.mode === "absolute" are rendered; others are filtered out.
 */
function AbsoluteLayout({ elements, darkBg }: { elements: FlexibleElement[]; darkBg: boolean }) {
  return (
    <div style={{ position: "relative", minHeight: "400px" }}>
      {elements
        .filter((el) => el.position.mode === "absolute")
        .map((el) => (
          <div key={el.id} style={{ position: "absolute", left: el.position.x || "0", top: el.position.y || "0", width: el.position.width || "auto", height: el.position.height || "auto", zIndex: el.position.zIndex || 1 }}>
            <ElementRenderer element={el} darkBg={darkBg} />
          </div>
        ))}
    </div>
  );
}

/**
 * PresetLayout — renders FlexibleElements using Bootstrap responsive column classes.
 *
 * The `preset` string maps to a fixed array of col-md-* classes. Elements are placed
 * into columns in order, cycling back to the start when there are more elements than
 * columns (idx % colClasses.length).
 *
 * Falls back to "col-12" (full width) for unknown preset names.
 */
function PresetLayout({ preset, elements, darkBg }: { preset: string; elements: FlexibleElement[]; darkBg: boolean }) {
  // Maps preset name to Bootstrap column classes for each column position
  const colClassMap: Record<string, string[]> = {
    "2-col-split":           ["col-md-6", "col-md-6"],
    "3-col-grid":            ["col-md-4", "col-md-4", "col-md-4"],
    "asymmetric-2col-60-40": ["col-md-7", "col-md-5"],
    "asymmetric-2col-40-60": ["col-md-5", "col-md-7"],
    "4-col-grid":            ["col-md-3", "col-md-3", "col-md-3", "col-md-3"],
  };
  const colClasses = colClassMap[preset] || ["col-12"];
  return (
    <div className="row g-3">
      {elements.map((el, idx) => (
        // Cycle through the column class array so extra elements wrap to the pattern
        <div key={el.id} className={colClasses[idx % colClasses.length]}>
          <ElementRenderer element={el} darkBg={darkBg} />
        </div>
      ))}
    </div>
  );
}

// ─── Element Renderer ─────────────────────────────────────────────────────────

/**
 * ElementRenderer — wrapper component for all FlexibleElement types.
 *
 * Responsibilities:
 * - Build a style object from element.styling (background, colour, font, spacing…)
 * - Set up a one-shot IntersectionObserver to trigger the entrance animation when
 *   the element first enters the viewport (animateElement via Anime.js)
 * - Dispatch to the correct leaf component based on element.type
 *
 * The element starts invisible (opacity=0) when an animation is configured and
 * becomes visible only after the observer fires, preventing a flash of content.
 */
function ElementRenderer({ element, darkBg }: { element: FlexibleElement; darkBg: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  // Set up scroll-triggered entrance animation — fires once then disconnects
  useEffect(() => {
    if (!element.animation?.type || !ref.current) return;
    const el = ref.current;
    // Hide the element before the animation starts to prevent a FOUC
    el.style.opacity = "0";
    const observer = createEntranceObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (isEntranceVisible(entry)) { animateElement(el, element.animation!); observer.disconnect(); }
        });
      }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [element.animation]);

  // backgroundGradient takes priority over backgroundColor
  const rawBg      = element.styling?.backgroundGradient || element.styling?.backgroundColor;
  // CSS gradient strings require the `background` shorthand rather than `background-color`
  const bgIsCssGrad = rawBg && isGradient(rawBg);

  const style: React.CSSProperties = {
    ...(bgIsCssGrad ? { background: rawBg } : { backgroundColor: rawBg }),
    color:       element.styling?.textColor || (darkBg ? "#ffffff" : undefined),
    fontSize:    element.styling?.fontSize ? `${element.styling.fontSize}px` : undefined,
    fontWeight:  element.styling?.fontWeight,
    fontFamily:  element.styling?.fontFamily,
    padding:     element.styling?.padding,
    margin:      element.styling?.margin,
    borderRadius:element.styling?.borderRadius,
    boxShadow:   element.styling?.boxShadow,
    clipPath:    element.styling?.clipPath,
    textAlign:   element.styling?.textAlign as React.CSSProperties["textAlign"],
    height:      "100%",
  };

  return (
    <div ref={ref} className={`flexible-element flexible-element-${element.type}`} style={style}>
      {element.type === "text"    && <TextElement    element={element} darkBg={darkBg} />}
      {element.type === "image"   && <ImageElement   element={element} />}
      {element.type === "video"   && <VideoElement   element={element} />}
      {element.type === "button"  && <ButtonElement  element={element} />}
      {element.type === "banner"  && <BannerElement  element={element} />}
      {element.type === "card"    && <CardElement    element={element} />}
      {element.type === "stats"   && <StatsElement   element={element} />}
      {element.type === "divider" && <DividerElement element={element} />}
      {element.type === "html"    && <HTMLElement    element={element} />}
      {element.type === "hero"    && <HeroElement    element={element} />}
      {element.type === "isp-price-card" && <IspPriceCardElement element={element} />}
    </div>
  );
}

// ─── Element Components ───────────────────────────────────────────────────────

/**
 * TextElement — renders a rich text block with an optional badge, heading, subheading,
 * and HTML body text. The fallback text colour adapts to the section's background luminance
 * so content remains readable on both light and dark backgrounds.
 */
function TextElement({ element, darkBg }: { element: FlexibleElement; darkBg: boolean }) {
  const { heading, subheading, text, badge, badgeColor, accent, headingAlign } = element.content;
  // Use explicit textColor, or fall back to white/dark based on section background
  const fallbackColor = element.styling?.textColor || (darkBg ? "#ffffff" : "#1a1a1a");

  return (
    <div className="text-element" style={{ height: "100%", display: "flex", flexDirection: "column", justifyContent: "center" }}>
      {badge && (
        <span className="badge mb-2 d-inline-block" style={{ background: badgeColor || accent || "#0969da", fontSize: "11px", letterSpacing: "0.06em", textTransform: "uppercase", padding: "5px 12px", borderRadius: "20px" }}>
          {badge}
        </span>
      )}
      {heading && (
        <h2 style={{ fontWeight: element.styling?.fontWeight || 800, fontSize: element.styling?.fontSize ? `${element.styling.fontSize}px` : "2rem", textAlign: (headingAlign || element.styling?.textAlign) as React.CSSProperties["textAlign"] || "inherit", margin: "0 0 8px", color: fallbackColor, lineHeight: 1.2 }}>
          {renderAccentText(heading)}
        </h2>
      )}
      {subheading && (
        <h4 style={{ fontWeight: 400, opacity: 0.75, fontSize: "1.1rem", margin: "0 0 12px", color: fallbackColor }}>
          {subheading}
        </h4>
      )}
      {text && (
        <div
          style={{ color: fallbackColor, opacity: 0.9 }}
          /* SECURITY: admin-only CMS content, not public user input */
          dangerouslySetInnerHTML={{ __html: text }}
        />
      )}
    </div>
  );
}

/**
 * ImageElement — renders a cover-fit image with an optional colour overlay and caption bar.
 * imageHeight (in px) controls the container height; defaults to "100%" for fluid layouts.
 */
function ImageElement({ element }: { element: FlexibleElement }) {
  const { imageSrc, imageAlt, imageOverlay, imageHeight, imageFit = "cover", imageCaption } = element.content;
  return (
    <div style={{ position: "relative", borderRadius: element.styling?.borderRadius, overflow: "hidden", height: imageHeight ? `${imageHeight}px` : "100%", minHeight: "140px" }}>
      <img src={imageSrc} alt={imageAlt || ""} style={{ width: "100%", height: "100%", objectFit: imageFit as React.CSSProperties["objectFit"], display: "block" }} />
      {imageOverlay && <div style={{ position: "absolute", inset: 0, background: imageOverlay }} />}
      {imageCaption && <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, background: "rgba(0,0,0,0.55)", color: "#fff", fontSize: "12px", padding: "6px 12px" }}>{imageCaption}</div>}
    </div>
  );
}

/**
 * VideoElement — renders a native HTML5 video element. Muted is defaulted to true
 * unless explicitly set to false; browsers require muted for autoplay to work.
 */
function VideoElement({ element }: { element: FlexibleElement }) {
  const { videoSrc, videoPoster, autoplay, loop, muted, videoHeight, controls } = element.content;
  return (
    <video src={videoSrc} poster={videoPoster} autoPlay={autoplay} loop={loop} muted={muted !== false} controls={controls} style={{ width: "100%", height: videoHeight ? `${videoHeight}px` : "auto", display: "block", borderRadius: element.styling?.borderRadius }} />
  );
}

/**
 * ButtonElement — renders a Bootstrap-styled anchor button.
 * Variant ("filled", "outline", "dark", "ghost") and size ("sm", "md", "lg") props
 * are mapped to Bootstrap utility classes. textAlign drives flexbox justification.
 */
function ButtonElement({ element }: { element: FlexibleElement }) {
  const { buttonText, buttonHref = "#", buttonVariant = "filled", buttonIcon, buttonSize = "md", buttonFullWidth } = element.content;
  // Map size string to Bootstrap button-size class
  const sizeClass    = buttonSize === "lg" ? "btn-lg" : buttonSize === "sm" ? "btn-sm" : "";
  // Map variant string to Bootstrap button variant class
  const variantClass = buttonVariant === "filled" ? "btn-primary" : buttonVariant === "outline" ? "btn-outline-primary" : buttonVariant === "dark" ? "btn-dark" : "btn-link";
  // Map textAlign to a flexbox justify-content value for the wrapper div
  const justify      = element.styling?.textAlign === "center" ? "center" : element.styling?.textAlign === "right" ? "flex-end" : "flex-start";
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: justify, height: "100%", padding: "8px 0" }}>
      <a href={buttonHref} className={`btn ${variantClass} ${sizeClass}${buttonFullWidth ? " w-100" : ""}`} style={{ borderRadius: "8px" }}>
        {buttonIcon && <i className={`bi ${buttonIcon} me-2`}></i>}
        {buttonText}
      </a>
    </div>
  );
}

/**
 * BannerElement — full-width or floated image/video/gradient banner with optional
 * heading, subheading and CTA button overlaid on top.
 *
 * bannerType: "image" | "video" | "gradient"
 * bannerFloat: "left" | "right" — allows text content to flow around the banner
 * bannerOverlay: semi-transparent scrim colour applied over media for text legibility
 */
function BannerElement({ element }: { element: FlexibleElement }) {
  const { bannerType = "image", bannerSrc, bannerHeight = 280, bannerGradient, bannerHeading, bannerSubheading, bannerTextPosition = "center", bannerButton, bannerOverlay = "rgba(0,0,0,0.38)", bannerFloat, bannerFloatWidth = "45%" } = element.content;
  const hasContent  = bannerHeading || bannerSubheading || bannerButton;
  // Maps the bannerTextPosition string to a CSS alignItems value for flexbox centring
  const alignMap: Record<string, React.CSSProperties["alignItems"]> = { left: "flex-start", center: "center", right: "flex-end" };
  // CSS float class is applied when the banner should wrap inline with adjacent text
  const floatClass  = bannerFloat === "left" ? "flex-banner-float-left" : bannerFloat === "right" ? "flex-banner-float-right" : "";

  return (
    <div className={`banner-element ${floatClass}`} style={{ height: `${bannerHeight}px`, overflow: "hidden", position: "relative", borderRadius: element.styling?.borderRadius || "12px", ...(bannerFloat ? { width: bannerFloatWidth, display: "inline-block" } : {}) }}>
      {/* Background layer: gradient takes priority over image/video */}
      {bannerGradient ? (
        <div style={{ position: "absolute", inset: 0, background: bannerGradient }} />
      ) : bannerType === "image" && bannerSrc ? (
        <img src={bannerSrc} alt="Banner" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, width: "100%", height: "100%", objectFit: "cover" }} />
      ) : bannerType === "video" && bannerSrc ? (
        <video src={bannerSrc} autoPlay loop muted style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", objectFit: "cover" }} />
      ) : null}
      {hasContent && <div style={{ position: "absolute", inset: 0, background: bannerOverlay }} />}
      {hasContent && (
        <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", justifyContent: "center", alignItems: alignMap[bannerTextPosition] || "center", padding: "32px", color: "#fff", textAlign: bannerTextPosition as React.CSSProperties["textAlign"] }}>
          {bannerHeading && <h3 style={{ fontWeight: 800, fontSize: "1.6rem", margin: 0, textShadow: "0 2px 8px rgba(0,0,0,0.4)" }}>{bannerHeading}</h3>}
          {bannerSubheading && <p style={{ margin: "8px 0 0", opacity: 0.85, fontSize: "0.95rem" }}>{bannerSubheading}</p>}
          {bannerButton && (
            <a href={bannerButton.href || "#"} className="btn btn-light btn-sm mt-3" style={{ borderRadius: "6px", alignSelf: alignMap[bannerTextPosition] || "center" }}>
              {bannerButton.icon && <i className={`bi ${bannerButton.icon} me-1`}></i>}
              {bannerButton.text}
            </a>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * CardElement — Bootstrap card with support for five background types (default, colour,
 * gradient, image, image+gradient overlay) and five visual effects (glass, glow, RGB,
 * shimmer, pulse-glow) applied via FLEXIBLE_CSS classes.
 *
 * cardBgType drives which CSS background value is constructed. When an external background
 * is present, the text colour automatically defaults to white for legibility.
 */
function CardElement({ element }: { element: FlexibleElement }) {
  const { cardBgType = "default", cardBgColor, cardBgGradient, cardBgImage, cardBgImageGradient, cardEffect = "default", cardGlowColor, cardTitle, cardBody, cardImage, cardImageHeight = 180, cardButton, cardBadge, cardBadgeColor, cardTags, cardIcon, cardTextColor, cardFooter } = element.content;

  // Determine the CSS background value from the active background type
  let background: string | undefined;
  if      (cardBgType === "gradient"       && cardBgGradient) background = cardBgGradient;
  else if (cardBgType === "image"          && cardBgImage)    background = `url(${cardBgImage}) center/cover no-repeat`;
  // image-gradient composites a gradient scrim over the image using CSS multiple-background syntax
  else if (cardBgType === "image-gradient" && cardBgImage)    background = `${cardBgImageGradient || "linear-gradient(to bottom, rgba(0,0,0,0.3), rgba(0,0,0,0.7))"}, url(${cardBgImage}) center/cover no-repeat`;
  else if (cardBgColor)                                        background = cardBgColor;

  const isGlass    = cardEffect === "glass";
  // Auto-set white text when a background image/gradient is present
  const textColor  = cardTextColor || (background ? "#ffffff" : undefined);
  // Compose Bootstrap + FLEXIBLE_CSS class names, filtering out empty strings for clean output
  const cssClasses = ["card", "flexible-card", "h-100", isGlass ? "card-glass" : "", cardEffect === "glow" ? "card-glow" : "", cardEffect === "rgb" ? "card-rgb" : "", cardEffect === "shimmer" ? "card-shimmer" : "", cardEffect === "pulse-glow" ? "card-pulse-glow" : ""].filter(Boolean).join(" ");

  const cardStyle: React.CSSProperties = {
    background:    isGlass ? "rgba(255,255,255,0.12)" : background,
    border:        isGlass ? "1px solid rgba(255,255,255,0.25)" : undefined,
    borderRadius:  element.styling?.borderRadius || "14px",
    boxShadow:     element.styling?.boxShadow || "0 4px 24px rgba(0,0,0,0.14)",
    color:         textColor,
    position:      "relative",
    overflow:      "hidden",
    "--card-glow-color": cardGlowColor || "rgba(9,105,218,0.55)",
  } as React.CSSProperties;

  return (
    <div className={cssClasses} style={cardStyle}>
      {cardImage && cardBgType !== "image" && cardBgType !== "image-gradient" && (
        <div style={{ height: `${cardImageHeight}px`, overflow: "hidden" }}>
          <img src={cardImage} alt="Card" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        </div>
      )}
      <div className="card-body" style={{ padding: "20px 22px" }}>
        {cardIcon && <div style={{ marginBottom: "12px" }}><i className={`bi ${cardIcon}`} style={{ fontSize: "2rem", color: cardGlowColor || "#0969da" }}></i></div>}
        {cardBadge && <span className="badge mb-2 d-inline-block" style={{ background: cardBadgeColor || "#0969da", fontSize: "10px", letterSpacing: "0.06em", borderRadius: "12px", padding: "4px 10px" }}>{cardBadge}</span>}
        {cardTitle && <h5 className="card-title" style={{ fontWeight: 700, marginBottom: "8px" }}>{cardTitle}</h5>}
        {cardBody  && <p  className="card-text"  style={{ opacity: 0.82, fontSize: "0.9rem", lineHeight: 1.6 }}>{cardBody}</p>}
        {cardTags  && (
          <div className="d-flex flex-wrap gap-1 mb-3">
            {(Array.isArray(cardTags) ? cardTags : [cardTags]).map((tag: string, i: number) => (
              <span key={i} style={{ fontSize: "11px", padding: "3px 10px", borderRadius: "20px", background: "rgba(255,255,255,0.15)", border: "1px solid rgba(255,255,255,0.2)" }}>{tag}</span>
            ))}
          </div>
        )}
        {cardButton && (
          <a href={cardButton.href || "#"} className={`btn btn-sm mt-1 ${cardButton.variant === "outline" ? "btn-outline-light" : cardButton.variant === "ghost" ? "btn-link" : "btn-primary"}`} style={{ borderRadius: "6px", fontSize: "13px" }}>
            {cardButton.icon && <i className={`bi ${cardButton.icon} me-1`}></i>}
            {cardButton.text}
          </a>
        )}
      </div>
      {cardFooter && <div className="card-footer" style={{ background: "rgba(0,0,0,0.12)", borderTop: "1px solid rgba(255,255,255,0.1)", fontSize: "12px", opacity: 0.75, padding: "10px 22px" }}>{cardFooter}</div>}
    </div>
  );
}

/**
 * StatsElement — centred metric display with a large number, label, optional icon,
 * optional sub-label, and optional trend indicator (up/down arrow + value).
 * Supports a glass morphism background via the statsGlass flag.
 */
function StatsElement({ element }: { element: FlexibleElement }) {
  const { statsNumber, statsLabel, statsIcon, statsSubLabel, statsAccentColor, statsTrend, statsTrendValue, statsGlass } = element.content;
  const accent = statsAccentColor || "#0969da";

  return (
    <div className="flexible-stats" style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "24px 16px", textAlign: "center", height: "100%", borderRadius: element.styling?.borderRadius || "12px", ...(statsGlass ? { background: "rgba(255,255,255,0.1)", backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)", border: "1px solid rgba(255,255,255,0.2)" } : {}) }}>
      {statsIcon && <i className={`bi ${statsIcon}`} style={{ fontSize: "2.4rem", color: accent, marginBottom: "10px" }}></i>}
      <div style={{ fontSize: "2.8rem", fontWeight: 800, lineHeight: 1, color: accent, fontVariantNumeric: "tabular-nums" }}>{statsNumber}</div>
      <div style={{ fontSize: "0.9rem", fontWeight: 600, marginTop: "6px", opacity: 0.85 }}>{statsLabel}</div>
      {statsSubLabel   && <div style={{ fontSize: "0.78rem", opacity: 0.6, marginTop: "4px" }}>{statsSubLabel}</div>}
      {statsTrend      && <div style={{ marginTop: "8px", fontSize: "12px", color: statsTrend === "up" ? "#22c55e" : "#ef4444" }}><i className={`bi bi-arrow-${statsTrend === "up" ? "up" : "down"}-right me-1`}></i>{statsTrendValue}</div>}
    </div>
  );
}

/**
 * DividerElement — horizontal visual separator with three style variants:
 *   "line"     — solid coloured rule (default)
 *   "dots"     — three dots with the middle at full opacity
 *   "gradient" — line that fades to transparent at both ends
 *
 * When dividerLabel is set, the line is split into two equal segments flanking the label text.
 */
function DividerElement({ element }: { element: FlexibleElement }) {
  const { dividerType = "line", dividerHeight = 2, dividerColor = "#dee2e6", dividerLabel } = element.content;

  // Label variant: two <hr> segments with the label centred between them
  if (dividerLabel) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: "12px", margin: "16px 0" }}>
        <hr style={{ flex: 1, height: `${dividerHeight}px`, background: dividerColor, border: "none", margin: 0 }} />
        <span style={{ fontSize: "12px", fontWeight: 600, opacity: 0.6, whiteSpace: "nowrap", textTransform: "uppercase", letterSpacing: "0.05em" }}>{dividerLabel}</span>
        <hr style={{ flex: 1, height: `${dividerHeight}px`, background: dividerColor, border: "none", margin: 0 }} />
      </div>
    );
  }
  // Dots variant: three circles, centre one at full opacity for visual emphasis
  if (dividerType === "dots") {
    return <div style={{ display: "flex", justifyContent: "center", gap: "8px", margin: "20px 0" }}>{[0,1,2].map(i => <span key={i} style={{ width: "6px", height: "6px", borderRadius: "50%", background: dividerColor, display: "inline-block", opacity: i === 1 ? 1 : 0.4 }} />)}</div>;
  }
  // Gradient variant: rule that fades at both ends using a symmetric gradient
  if (dividerType === "gradient") {
    return <hr style={{ height: `${dividerHeight}px`, background: `linear-gradient(to right, transparent, ${dividerColor}, transparent)`, border: "none", margin: "20px 0" }} />;
  }
  // Default line variant
  return <hr style={{ height: `${dividerHeight}px`, backgroundColor: dividerColor, border: "none", margin: "20px 0" }} />;
}

/**
 * HTMLElement — injects raw HTML from element.content.html directly into the DOM.
 * Restricted to admin-authored CMS content; not safe for arbitrary user input.
 */
function HTMLElement({ element }: { element: FlexibleElement }) {
  /* SECURITY: admin-only CMS content */
  /* Replaces {{cms.*}} template vars using window.__CMS_SITE injected by layout.tsx */
  const raw = element.content.html || "";
  const html = typeof window !== "undefined" && (window as any).__CMS_SITE
    ? raw.replace(/\{\{cms\.logo\}\}/g, (window as any).__CMS_SITE.logoUrl ?? "")
        .replace(/\{\{cms\.company\}\}/g, (window as any).__CMS_SITE.companyName ?? "")
        .replace(/\{\{cms\.tagline\}\}/g, (window as any).__CMS_SITE.tagline ?? "")
        .replace(/\{\{cms\.phone\}\}/g, (window as any).__CMS_SITE.phone ?? "")
        .replace(/\{\{cms\.email\}\}/g, (window as any).__CMS_SITE.email ?? "")
        .replace(/\{\{cms\.address\}\}/g, (window as any).__CMS_SITE.address ?? "")
        .replace(/\{\{cms\.city\}\}/g, (window as any).__CMS_SITE.city ?? "")
        .replace(/\{\{cms\.postal\}\}/g, (window as any).__CMS_SITE.postalCode ?? "")
        .replace(/\{\{cms\.country\}\}/g, (window as any).__CMS_SITE.country ?? "")
        .replace(/\{\{cms\.copyright\}\}/g, (window as any).__CMS_SITE.copyrightText ?? "")
        .replace(/\{\{cms\.facebook\}\}/g, (window as any).__CMS_SITE.facebook ?? "")
        .replace(/\{\{cms\.instagram\}\}/g, (window as any).__CMS_SITE.instagram ?? "")
        .replace(/\{\{cms\.twitter\}\}/g, (window as any).__CMS_SITE.twitter ?? "")
        .replace(/\{\{cms\.linkedin\}\}/g, (window as any).__CMS_SITE.linkedin ?? "")
        .replace(/\{\{cms\.youtube\}\}/g, (window as any).__CMS_SITE.youtube ?? "")
        .replace(/\{\{cms\.tiktok\}\}/g, (window as any).__CMS_SITE.tiktok ?? "")
    : raw;
  return <div className="html-element" dangerouslySetInnerHTML={{ __html: html }} />;
}

/**
 * HeroElement — full-bleed hero section embedded within a FlexibleElement.
 *
 * Supports background image, autoplay cover video, and/or a gradient overlay.
 * heroType "full-hero" expands to 100vh; "mini-hero" defaults to 320px minimum height.
 * When both gradient and a dark overlay would appear, only the gradient is shown to avoid
 * double-darkening the background.
 */
function HeroElement({ element }: { element: FlexibleElement }) {
  const { heroType = "mini-hero", backgroundImage, backgroundVideo, gradient, gradientOpacity = 100, heroHeading, heroSubheading, heroText, heroButton, heroSecondButton, heroAlign = "center", heroMinHeight } = element.content;
  // full-hero fills the entire viewport; mini-hero has a fixed minimum height
  const minH   = heroMinHeight || (heroType === "full-hero" ? "100vh" : "320px");
  const alignMap: Record<string, React.CSSProperties["alignItems"]> = { left: "flex-start", center: "center", right: "flex-end" };
  const hasContent = heroHeading || heroSubheading || heroText || heroButton;

  return (
    <div className={`hero-element ${heroType}`} style={{ backgroundImage: backgroundImage ? `url(${backgroundImage})` : undefined, backgroundSize: "cover", backgroundPosition: "center", minHeight: minH, position: "relative", borderRadius: element.styling?.borderRadius || "14px", overflow: "hidden" }}>
      {/* Video layer — renders below gradient (zIndex 0); muted required for autoplay */}
      {backgroundVideo && (
        <video autoPlay loop muted playsInline style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", objectFit: "cover", zIndex: 0 }}>
          <source src={backgroundVideo} type="video/mp4" />
        </video>
      )}
      {/* Gradient scrim — applied above the image/video layer */}
      {gradient && <div style={{ position: "absolute", inset: 0, background: typeof gradient === "string" ? gradient : undefined, opacity: gradientOpacity / 100, zIndex: 1 }} />}
      {/* Fallback dark overlay — only shown when no gradient is configured, to maintain text legibility */}
      {!gradient && hasContent && <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1 }} />}
      {hasContent && (
        <div style={{ position: "relative", zIndex: 2, minHeight: minH, display: "flex", flexDirection: "column", justifyContent: "center", alignItems: alignMap[heroAlign] || "center", padding: "40px 36px", color: "#fff", textAlign: heroAlign as React.CSSProperties["textAlign"] }}>
          {heroHeading    && <h2 style={{ fontWeight: 900, fontSize: "2.4rem", textShadow: "0 2px 16px rgba(0,0,0,0.45)", margin: 0, lineHeight: 1.15 }}>{heroHeading}</h2>}
          {heroSubheading && <p  style={{ fontSize: "1.1rem", opacity: 0.88, margin: "12px 0 0", maxWidth: "580px" }}>{heroSubheading}</p>}
          {/* SECURITY: admin-only CMS content */}
          {heroText && <div style={{ margin: "16px 0 0", opacity: 0.82 }} dangerouslySetInnerHTML={{ __html: heroText }} />}
          <div style={{ display: "flex", gap: "12px", marginTop: "24px", flexWrap: "wrap", justifyContent: heroAlign === "center" ? "center" : undefined }}>
            {heroButton       && <a href={heroButton.href       || "#"} className="btn btn-primary btn-lg"      style={{ borderRadius: "8px", fontWeight: 600 }}>{heroButton.icon       && <i className={`bi ${heroButton.icon} me-2`}></i>}{heroButton.text}</a>}
            {heroSecondButton && <a href={heroSecondButton.href || "#"} className="btn btn-outline-light btn-lg" style={{ borderRadius: "8px", fontWeight: 600 }}>{heroSecondButton.icon && <i className={`bi ${heroSecondButton.icon} me-2`}></i>}{heroSecondButton.text}</a>}
          </div>
        </div>
      )}
    </div>
  );
}

// ISPPriceCard placeholder — component not yet implemented
function ISPPriceCard(props: Record<string, any>) {
  return (
    <div style={{ border: "1px solid #ddd", borderRadius: 8, padding: 16, textAlign: "center" }}>
      <strong>{props.packageName || "Package"}</strong>
      <div style={{ fontSize: 24, fontWeight: 700 }}>{props.price || "R0"}</div>
      <div>{props.downloadSpeed ?? 0} {props.speedUnit || "Mbps"}</div>
    </div>
  );
}

// ─── IspPriceCardElement — wraps ISPPriceCard for FlexibleElement content ────

/**
 * IspPriceCardElement — adapter that reads ISP pricing data from a FlexibleElement's
 * content record and renders the shared ISPPriceCard component.
 *
 * Performs the same prop-extraction and type-coercion as the DesignerBlock isp-price-card
 * case so both entry points produce identical card output.
 */
function IspPriceCardElement({ element }: { element: FlexibleElement }) {
  const c = element.content as Record<string, unknown>;
  const pkg      = (c.packageType as string) || "fibre";
  // Ensure numeric types regardless of whether the stored value is a string or number
  const dlNum    = parseFloat(String(c.downloadSpeed ?? 0)) || 0;
  const ulNum    = parseFloat(String(c.uploadSpeed   ?? 0)) || 0;
  // Features are stored as a newline-delimited string; split and filter empty lines
  const features = (String(c.features || "")).split("\n").filter(Boolean);
  // Select the appropriate Bootstrap Icon class for the package type
  const pkgIcon  = pkg === "wifi" ? "bi-wifi" : pkg === "lte" ? "bi-reception-4" : pkg === "fwa" ? "bi-broadcast" : "bi-lightning-charge";
  return (
    <ISPPriceCard
      packageName={(c.packageName as string) || "Package"}
      packageIcon={pkgIcon}
      packageType={pkg}
      price={(c.price as string) || "R0"}
      priceLabel={(c.priceLabel as string) || "/pm"}
      downloadSpeed={dlNum}
      uploadSpeed={ulNum}
      speedUnit={(c.speedUnit as string) || "Mbps"}
      features={features}
      isFeatured={!!(c.isFeatured)}
      featuredLabel={(c.featuredLabel as string) || "MOST POPULAR"}
      accentColor={(c.accentColor as string) || "#4ecdc4"}
      cardBg={(c.cardBgColor as string) || "#0f172a"}
      textColor={(c.textColor as string) || "#ffffff"}
      buttonText={(c.buttonText as string) || "Get Started"}
      buttonHref={(c.navTarget as string) || "#"}
      cardPreset={(c.cardPreset as any) || "aurora"}
      expandMode={(c.expandMode as any) || "flip"}
      headerImage={(c.headerImage as string) || ""}
    />
  );
}

// ─── Graphic Renderer ─────────────────────────────────────────────────────────

/**
 * GraphicRenderer — renders a decorative graphic element used for header/footer overlays.
 *
 * Supports three types:
 *   "image"    — an <img> tag spanning the full container width/height
 *   "gradient" — a CSS gradient fill (useful for fade-in/fade-out edge effects)
 *   "shape"    — a solid-colour div clipped by a CSS clipPath (e.g. triangles)
 *
 * opacity (0-100) and blendMode (CSS mix-blend-mode) allow compositing over the section background.
 */
function GraphicRenderer({ config }: { config: any }) {
  const { type, height, opacity = 100, blendMode = "normal" } = config;
  return (
    <div style={{ height: `${height}px`, opacity: opacity / 100, mixBlendMode: blendMode as React.CSSProperties["mixBlendMode"] }}>
      {type === "image"    && <img src={config.image} alt="Graphic" style={{ width: "100%", height: "100%" }} />}
      {type === "gradient" && <div style={{ background: config.gradient || "linear-gradient(to bottom, #000, transparent)", height: "100%" }} />}
      {type === "shape"    && <div style={{ background: config.color || "#000", height: "100%", clipPath: config.clipPath }} />}
    </div>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * resolveBgColor — converts a background preset name or raw CSS value to a concrete
 * CSS color or gradient string.
 *
 * Preset names (white, gray, blue, etc.) map to specific values including CSS gradient
 * strings for the midnight/teal/purple presets. Unknown strings are returned as-is,
 * allowing arbitrary hex colours and CSS gradient strings to pass through.
 */
function resolveBgColor(background?: string): string {
  const BG_PRESETS: Record<string, string> = {
    white:       "#ffffff",
    gray:        "#f8f9fa",
    blue:        "#1e3a5f",
    lightblue:   "#e8f4fd",
    transparent: "transparent",
    dark:        "#0d1117",
    midnight:    "linear-gradient(135deg, #0f0c29, #302b63, #24243e)",
    teal:        "linear-gradient(135deg, #0d4a4a, #0a2a2a)",
    purple:      "linear-gradient(135deg, #2d1b69, #11073f)",
  };
  if (!background) return "#ffffff";
  return BG_PRESETS[background] ?? background;
}

/**
 * isDarkBackground — determines whether the section background is dark enough that
 * white text should be used for contrast.
 *
 * Strategy:
 * 1. Check known-dark/known-light preset name lists for O(1) lookup
 * 2. Treat any CSS gradient as dark (gradients are typically dark in this design system)
 * 3. For hex colours, calculate the W3C relative luminance with standard coefficients
 *    (0.299 R + 0.587 G + 0.114 B) and compare against the 0.5 threshold
 */
/**
 * isThemeToken — true if the value references a theme CSS custom property
 * (e.g. "var(--theme-surface)"). Such values flip with the [data-theme] toggle,
 * so contrast can't be computed statically; default text follows --theme-text.
 */
function isThemeToken(value?: string): boolean {
  return typeof value === "string" && value.indexOf("var(--theme") === 0;
}

/**
 * renderAccentText — converts an inline accent marker `**word**` in heading text
 * into an accent-coloured span (`.cms-accent` → var(--theme-red)). Lets authors
 * highlight one word per heading from a plain text field. Returns the raw string
 * unchanged when no marker is present.
 */
/**
 * renderAccentText — inline markup in headings/labels:
 *   **word**  → red accent  (.cms-accent)
 *   __word__  → outlined / hollow letters (.cms-outline — transparent fill + stroke)
 * Both can be mixed in one string. Plain text returns unchanged.
 */
function renderAccentText(text: string): React.ReactNode {
  if (!text || (text.indexOf("**") === -1 && text.indexOf("__") === -1)) return text;
  // Split while KEEPING the delimited tokens so order is preserved.
  const parts = text.split(/(\*\*[^*]+\*\*|__[^_]+__)/g);
  return parts.map((part, i) => {
    const accent = part.match(/^\*\*([^*]+)\*\*$/);
    if (accent) return <span key={i} className="cms-accent">{accent[1]}</span>;
    const outline = part.match(/^__([^_]+)__$/);
    if (outline) return <span key={i} className="cms-outline">{outline[1]}</span>;
    return part;
  });
}

function isDarkBackground(background?: string): boolean {
  if (!background) return false;
  const dark = ["blue", "dark", "midnight", "teal", "purple"];
  if (dark.includes(background)) return true;
  const light = ["white", "gray", "lightblue", "transparent"];
  if (light.includes(background)) return false;
  const resolved = resolveBgColor(background);
  // CSS gradient strings — treated as dark
  if (isGradient(resolved)) return true;
  // Hex colour — compute luminance with W3C coefficients
  if (resolved.startsWith("#") && resolved.length >= 7) {
    const r = parseInt(resolved.slice(1, 3), 16);
    const g = parseInt(resolved.slice(3, 5), 16);
    const b = parseInt(resolved.slice(5, 7), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5;
  }
  return false;
}

/**
 * isGradient — returns true if the CSS value string is a gradient (linear or radial).
 * Used to decide whether to apply the `background` shorthand instead of `background-color`.
 */
function isGradient(value?: string): boolean {
  if (!value) return false;
  return value.includes("gradient") || value.startsWith("linear-") || value.startsWith("radial-");
}

/**
 * animateElement — triggers an Anime.js entrance animation on a DOM element.
 *
 * The animation type string maps to a predefined keyframe definition (defs).
 * bounceIn uses a spring easing for a natural overshoot; all others use
 * cubicBezier(0.4, 0, 0.2, 1) (Material Design standard easing).
 *
 * The element's opacity is cleared first so the animation can take full control
 * from its initial keyframe value (avoids a flash where opacity=0 persists).
 */
function animateElement(element: HTMLElement, animation: FlexibleElement["animation"]) {
  const { type, duration = 600, delay = 0 } = animation!;
  // Keyframe definitions indexed by animation type string
  const defs: Record<string, any> = {
    fadeIn:       { opacity: [0, 1] },
    slideUp:      { translateY: [30, 0],  opacity: [0, 1] },
    slideDown:    { translateY: [-30, 0], opacity: [0, 1] },
    slideInLeft:  { translateX: [-40, 0], opacity: [0, 1] },
    slideInRight: { translateX: [40, 0],  opacity: [0, 1] },
    scaleIn:      { scale: [0.85, 1],     opacity: [0, 1] },
    zoomIn:       { scale: [1.15, 1],     opacity: [0, 1] },
    flipInX:      { rotateX: [90, 0],     opacity: [0, 1] },
    flipInY:      { rotateY: [90, 0],     opacity: [0, 1] },
    bounceIn:     { scale: [0.3, 1.08, 0.95, 1.02, 1], opacity: [0, 1, 1, 1, 1] },
    rotateIn:     { rotate: [-15, 0],     opacity: [0, 1], scale: [0.9, 1] },
  };
  // Clear the hidden state set by ElementRenderer before animation starts
  element.style.opacity = "";
  if (defs[type!]) {
    animate(element, {
      ...defs[type!],
      duration,
      delay,
      // bounceIn needs spring physics for the overshoot; others use standard ease-in-out
      ease: type === "bounceIn" ? "spring(1, 80, 10, 0)" : "cubicBezier(0.4, 0, 0.2, 1)",
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// ImageCarousel — multi-image carousel for the "image" block type
// ─────────────────────────────────────────────────────────────────────────────
function ImageCarousel({
  images, columns, displayMode, transition, interval,
}: {
  images: Array<{ url: string; alt?: string }>;
  columns: number;
  displayMode: string;
  transition: string;
  interval: number;
}) {
  const cols = Math.max(1, Math.min(3, columns));
  const maxIndex = Math.max(0, images.length - cols);
  const [index, setIndex] = useState(() =>
    displayMode === "random" ? Math.floor(Math.random() * Math.max(1, images.length)) : 0
  );
  const isFade = transition === "fade";

  // Auto-rotate
  useEffect(() => {
    if (displayMode !== "auto-rotate" || images.length <= cols) return;
    const t = setInterval(() => setIndex((i) => i >= maxIndex ? 0 : i + 1), interval * 1000);
    return () => clearInterval(t);
  }, [displayMode, interval, images.length, cols, maxIndex]);

  const transitionCss = (() => {
    if (isFade)              return undefined;
    if (transition === "snap") return "transform 0ms";
    if (transition === "ease") return "transform 600ms ease-in-out";
    return "transform 400ms ease"; // slide default
  })();

  const slideWidthPct = 100 / cols;

  const btnStyle: React.CSSProperties = {
    position: "absolute", top: "50%", transform: "translateY(-50%)",
    width: 36, height: 36, borderRadius: "50%", border: "none",
    background: "rgba(0,0,0,0.45)", color: "#fff", fontSize: 20,
    cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center",
    zIndex: 5, lineHeight: 1,
  };

  const showNav = images.length > cols;

  return (
    <div style={{ height: "100%", minHeight: 200, position: "relative", overflow: "hidden" }}>
      {isFade ? (
        // Fade mode: stack all images, animate opacity
        images.map((img, i) => (
          <div key={i} style={{
            position: "absolute", inset: 0,
            opacity: i === index ? 1 : 0,
            transition: "opacity 500ms ease",
            pointerEvents: i === index ? "auto" : "none",
          }}>
            <img src={img.url} alt={img.alt || ""} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
          </div>
        ))
      ) : (
        // Slide/ease/snap mode: translate strip
        <div style={{
          display: "flex", height: "100%", width: "100%",
          transform: `translateX(-${index * slideWidthPct}%)`,
          transition: transitionCss,
        }}>
          {images.map((img, i) => (
            <div key={i} style={{ flexShrink: 0, width: `${slideWidthPct}%`, height: "100%" }}>
              <img src={img.url} alt={img.alt || ""} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
            </div>
          ))}
        </div>
      )}

      {showNav && (
        <>
          <button style={{ ...btnStyle, left: 8 }} disabled={index === 0}
            onClick={() => setIndex((i) => Math.max(0, i - 1))}>‹</button>
          <button style={{ ...btnStyle, right: 8 }} disabled={index >= maxIndex}
            onClick={() => setIndex((i) => Math.min(maxIndex, i + 1))}>›</button>
        </>
      )}

      {/* Dot indicators */}
      {images.length > 1 && (
        <div style={{ position: "absolute", bottom: 8, left: 0, right: 0, display: "flex", justifyContent: "center", gap: 5, zIndex: 5 }}>
          {Array.from({ length: maxIndex + 1 }).map((_, i) => (
            <button key={i} onClick={() => setIndex(i)} style={{
              width: i === index ? 16 : 8, height: 8, borderRadius: 4, border: "none", padding: 0,
              background: i === index ? "#fff" : "rgba(255,255,255,0.5)",
              cursor: "pointer", transition: "all 200ms",
            }} />
          ))}
        </div>
      )}
    </div>
  );
}
