"use client";

import type { NavbarConfig } from "@/lib/navbar-config";
import type { SiteNoticeStyle, SiteNoticeSwitchKey } from "@/lib/site-notices";

interface WebsiteNoticesSettingsCardProps {
  config: NavbarConfig;
  /** The navbar editor's own field setter; values are saved with its Save button. */
  setField: <K extends keyof NavbarConfig>(key: K, value: NavbarConfig[K]) => void;
}

const SWITCHES: Array<{ key: SiteNoticeSwitchKey; label: string; help: string }> = [
  { key: "noticeShowOutages", label: "Outages", help: "While an outage update is open, including ones posted for a specific area." },
  { key: "noticeShowMaintenanceInProgress", label: "Maintenance in progress", help: "From the start time until the end time." },
  { key: "noticeShowMaintenanceUpcoming", label: "Maintenance coming up", help: "From 3 days before the start time." },
];

const STYLES: Array<{ value: SiteNoticeStyle; label: string; help: string }> = [
  { value: "bar", label: "Bar across the top", help: "A slim bar fixed to the top of the screen. Hard to miss." },
  { value: "popup", label: "Popup in the corner", help: "Floats over the page. Less intrusive." },
];

/**
 * "Website Notices" card for Admin → Content → Navbar, next to the Network
 * Status Indicator card. Only edits fields of the navbar config it is given;
 * saving stays with the page. Rules live in lib/site-notices.ts.
 */
export default function WebsiteNoticesSettingsCard({ config, setField }: WebsiteNoticesSettingsCardProps) {
  const statusOn = config.statusEnabled ?? false;
  const style: SiteNoticeStyle = config.noticeStyle ?? "bar";

  return (
    <div className="col-12">
      <div className="card shadow-sm">
        <div className="card-header d-flex align-items-center gap-2 py-2">
          <i className="bi bi-megaphone text-primary" aria-hidden="true" />
          <strong className="small">Website Notices</strong>
        </div>
        <div className="card-body">
          {!statusOn && (
            <div className="alert alert-warning py-2 small" role="status">
              Notices only show while &ldquo;Show network status in the navbar&rdquo; is switched on in the card above.
              Nothing below takes effect until then.
            </div>
          )}

          <fieldset className="mb-3">
            <legend className="form-label small fw-semibold mb-1" style={{ fontSize: "0.875rem" }}>Show a notice on the website for</legend>
            {SWITCHES.map((item) => (
              <div className="form-check py-1" key={item.key}>
                <input
                  className="form-check-input"
                  type="checkbox"
                  id={item.key}
                  checked={config[item.key] ?? false}
                  onChange={(e) => setField(item.key, e.target.checked)}
                />
                <label className="form-check-label" htmlFor={item.key}>
                  {item.label}
                  <span className="d-block text-muted small">{item.help}</span>
                </label>
              </div>
            ))}
          </fieldset>

          <fieldset className="mb-3">
            <legend className="form-label small fw-semibold mb-1" style={{ fontSize: "0.875rem" }}>Style</legend>
            {STYLES.map((option) => (
              <div className="form-check py-1" key={option.value}>
                <input
                  className="form-check-input"
                  type="radio"
                  name="noticeStyle"
                  id={`noticeStyle-${option.value}`}
                  checked={style === option.value}
                  onChange={() => setField("noticeStyle", option.value)}
                />
                <label className="form-check-label" htmlFor={`noticeStyle-${option.value}`}>
                  {option.label}
                  <span className="d-block text-muted small">{option.help}</span>
                </label>
              </div>
            ))}
          </fieldset>

          <p className="text-muted small mb-0" style={{ lineHeight: 1.6 }}>
            A visitor who dismisses a notice won&apos;t see it again unless a new update is posted on it.
            Notices come from the updates written under Network Status Updates; information updates never show here.
            Changes can take up to a minute to reach visitors. Switching notices on for the first time shows on a visitor&apos;s next page load.
          </p>
        </div>
      </div>
    </div>
  );
}
