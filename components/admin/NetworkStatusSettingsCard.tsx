"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { NavbarConfig } from "@/lib/navbar-config";
import { fetchWithRefresh } from "@/lib/fetch-with-refresh";
import { NETWORK_STATUS_PAGE_PATH, normaliseExtraServices, validateStatusFeedUrl, type StatusButtonStyle } from "@/lib/network-status";

interface NetworkStatusSettingsCardProps {
  config: NavbarConfig;
  /** The navbar editor's own field setter; values are saved with its Save button. */
  setField: <K extends keyof NavbarConfig>(key: K, value: NavbarConfig[K]) => void;
  /** Called when the feed address input is edited, so the save knows to send it as a change. */
  onFeedUrlEdited: () => void;
}

const STYLE_OPTIONS: Array<{ value: StatusButtonStyle; label: string; help: string }> = [
  { value: "tag", label: "Outlined “Status” tag", help: "Quiet: only the outline, symbol and word take the colour." },
  { value: "pill", label: "Coloured pill with words", help: "A pill reading “Network online”. Clearest, takes the most room." },
  { value: "icon", label: "Coloured round icon", help: "Compact round button. Words show on hover." },
];

/**
 * "Network Status Indicator" card for Admin → Content → Navbar.
 * Only edits fields of the navbar config it is given; saving stays with the page.
 * The feed address is Super Admin only (also enforced by PATCH /api/navbar).
 */
export default function NetworkStatusSettingsCard({ config, setField, onFeedUrlEdited }: NetworkStatusSettingsCardProps) {
  // null = role not known yet → treat as not allowed until it is.
  const [role, setRole] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchWithRefresh("/api/auth/me")
      .then((r) => r.json())
      .then((d) => { if (!cancelled && d?.success && d.data?.user?.role) setRole(d.data.user.role); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  // Kept as typed text so line breaks and commas survive while editing; the saved value is the cleaned list.
  const [extraServicesText, setExtraServicesText] = useState(() => (config.statusExtraServices ?? []).join(String.fromCharCode(10)));

  const canEditFeed = role === "SUPER_ADMIN";
  const enabled = config.statusEnabled ?? false;
  const style: StatusButtonStyle = config.statusStyle ?? "tag";
  const feedUrl = config.statusFeedUrl ?? "";
  const feedCheck = feedUrl.trim() === "" ? null : validateStatusFeedUrl(feedUrl);
  const feedError = feedCheck && !feedCheck.ok ? feedCheck.reason : null;
  const feedMissing = enabled && feedUrl.trim() === "";

  return (
    <div className="col-12">
      <div className="card shadow-sm">
        <div className="card-header d-flex align-items-center gap-2 py-2">
          <i className="bi bi-activity text-primary" />
          <strong className="small">Network Status Indicator</strong>
        </div>
        <div className="card-body">
          <div className="form-check form-switch mb-3">
            <input
              className="form-check-input"
              type="checkbox"
              role="switch"
              id="statusEnabled"
              checked={enabled}
              onChange={(e) => setField("statusEnabled", e.target.checked)}
            />
            <label className="form-check-label fw-semibold" htmlFor="statusEnabled">
              Show network status in the navbar
            </label>
          </div>

          <fieldset className="mb-3">
            <legend className="form-label small fw-semibold mb-1" style={{ fontSize: "0.875rem" }}>Button style</legend>
            {STYLE_OPTIONS.map((option) => (
              <div className="form-check py-1" key={option.value}>
                <input
                  className="form-check-input"
                  type="radio"
                  name="statusStyle"
                  id={`statusStyle-${option.value}`}
                  checked={style === option.value}
                  onChange={() => setField("statusStyle", option.value)}
                />
                <label className="form-check-label" htmlFor={`statusStyle-${option.value}`}>
                  {option.label}
                  <span className="d-block text-muted small">{option.help}</span>
                </label>
              </div>
            ))}
            <p className="text-muted small mb-0 mt-1">On phones each style keeps its own look, just smaller.</p>
          </fieldset>

          <div className="mb-3">
            <label className="form-label small fw-semibold" htmlFor="statusFeedUrl">Status feed address</label>
            <input
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              className={`form-control ${feedError ? "is-invalid" : ""}`}
              id="statusFeedUrl"
              placeholder="https://status.example.com/api/public/status"
              value={feedUrl}
              disabled={!canEditFeed}
              aria-describedby="statusFeedUrlHelp"
              onChange={(e) => { setField("statusFeedUrl", e.target.value); onFeedUrlEdited(); }}
            />
            {feedError && <div className="invalid-feedback d-block">{feedError}</div>}
            <div id="statusFeedUrlHelp" className="form-text">
              Where the live status is read from. Must start with https://. Visitors never see this address.
              {!canEditFeed && (
                <span className="d-block mt-1">
                  <i className="bi bi-lock me-1" aria-hidden="true" />
                  Only a Super Admin can change the feed address.
                </span>
              )}
            </div>
            {feedMissing && (
              <div className="alert alert-warning py-2 mt-2 mb-0 small" role="status">
                No feed address yet, so the button will show grey with &ldquo;Status unavailable&rdquo;.
              </div>
            )}
          </div>

          <div className="mb-3">
            <label className="form-label small fw-semibold" htmlFor="statusExtraServices">Extra services</label>
            <textarea
              className="form-control"
              id="statusExtraServices"
              rows={3}
              value={extraServicesText}
              aria-describedby="statusExtraServicesHelp"
              onChange={(e) => {
                setExtraServicesText(e.target.value);
                setField("statusExtraServices", normaliseExtraServices(e.target.value));
              }}
            />
            <div id="statusExtraServicesHelp" className="form-text">
              Services that are not in the monitoring feed, for example Voice. One per line or comma separated, up to 8.
            </div>
          </div>

          <p className="small mb-3">
            <Link href="/admin/content/network-status">Write status updates for visitors</Link>
          </p>

          <p className="text-muted small mb-1" style={{ lineHeight: 1.6 }}>
            The button always opens this site&apos;s own status page (<code>{NETWORK_STATUS_PAGE_PATH}</code>), which shows
            service names, their state and times only. Device numbers are never shown to visitors.
          </p>
          <p className="text-muted small mb-0" style={{ lineHeight: 1.6 }}>
            If the feed can&apos;t be reached, the button shows grey with &ldquo;Status unavailable&rdquo; instead of guessing.
          </p>
        </div>
      </div>
    </div>
  );
}
