"use client";

import { useState, useEffect } from "react";
import DynamicSection from "@/components/sections/DynamicSection";
import SectionNavButtons from "@/components/ui/SectionNavButtons";
import ServerSectionMarkup from "@/components/sections/ServerSectionMarkup";
import type { SectionConfig } from "@/types/section";
import { getSections } from "@/lib/section-manager";
import { isHeroSectionType } from "@/lib/section-rules";
import { isSafeForServerMarkup } from "@/lib/ssr-sections";
/**
 * Homepage
 *
 * Renders all enabled sections from the section system.
 * Sections are loaded from the database API and rendered
 * using the DynamicSection component.
 *
 * Scroll snapping is handled purely by CSS (scroll-snap-type: y mandatory on html).
 * This matches the prototype branch behavior exactly.
 */

/**
 * `initialSections` (optional) is the server-loaded section list, passed only when
 * SSR_SECTIONS is on. Without it this component behaves exactly as before.
 *
 * ASSUMPTIONS:
 * 1. initialSections has the /api/sections data shape (enabled sections only,
 *    no draft content) and does not change for the life of the page.
 * 2. The first render (server and browser) still shows the spinner; the real
 *    section tree only ever mounts in the browser, after the effect below.
 *
 * FAILURE MODES:
 * - No initialSections (flag off, server read failed, preview route) → client
 *   fetch, as before.
 * - A section throws while the server renders the markup copy → that section is
 *   left out of the HTML (see ServerSectionMarkup); the live page is unaffected.
 */
export default function HomepageClient({
  initialSections = null,
}: {
  initialSections?: SectionConfig[] | null;
} = {}) {
  const [sections, setSections] = useState<SectionConfig[]>(initialSections ?? []);
  const [loading, setLoading] = useState(true);

  // Load sections from database API
  useEffect(() => {
    async function loadSections() {
      // Server already supplied the sections: skip the fetch and swap the spinner for
      // the real tree, which mounts fresh in the browser exactly as after a fetch.
      if (initialSections) {
        setSections(initialSections);
        setLoading(false);
        return;
      }
      try {
        const loadedSections = await getSections("/");
        setSections(loadedSections);
      } catch (error) {
        console.error("Failed to load sections:", error);
        setSections([]);
      } finally {
        setLoading(false);
      }
    }
    loadSections();
  }, []);

  // Filter enabled sections and sort by order
  const enabledSections = sections
    .filter((section) => section.enabled)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  if (loading) {
    return (
      <>
        <div
          className="d-flex align-items-center justify-content-center"
          style={{ minHeight: "100vh" }}
        >
          <div className="text-center">
            <div className="spinner-border text-primary mb-3" role="status">
              <span className="visually-hidden">Loading...</span>
            </div>
            <p className="text-muted">Loading page content...</p>
          </div>
        </div>
        {/* Server-rendered copy of the sections for readers without JavaScript.
            Inert in a browser; removed with the spinner. Only with initialSections. */}
        {initialSections ? (
          <ServerSectionMarkup>
            {enabledSections.filter(isSafeForServerMarkup).map((section) => (
              <DynamicSection key={section.id} section={section} />
            ))}
          </ServerSectionMarkup>
        ) : null}
      </>
    );
  }

  // Show empty state if no sections exist
  if (enabledSections.length === 0) {
    return (
      <div
        className="d-flex align-items-center justify-content-center"
        style={{ minHeight: "100vh", backgroundColor: "#f8f9fa" }}
      >
        <div className="text-center px-4">
          <i className="bi bi-layers" style={{ fontSize: "4rem", color: "#6c757d" }}></i>
          <h2 className="mt-4 mb-3" style={{ color: "#495057" }}>
            No Content Yet
          </h2>
          <p className="text-muted mb-4">
            This page has no sections configured. Visit the{" "}
            <a href="/admin/content/landing-page" className="text-primary">
              admin panel
            </a>{" "}
            to add sections to your landing page.
          </p>
        </div>
      </div>
    );
  }

  // Find the index of the first section after the hero
  const heroIndex = enabledSections.findIndex((s) => isHeroSectionType(s.type));

  return (
    <>
      {enabledSections.map((section, index) => (
        <DynamicSection
          key={section.id}
          section={section}
          isFirstAfterHero={heroIndex >= 0 && index === heroIndex + 1}
        />
      ))}
      <SectionNavButtons />
    </>
  );
}
