"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { NavbarConfig } from "@/lib/navbar-config";
import { fetchWithRefresh } from "@/lib/fetch-with-refresh";
import { NETWORK_STATUS_PAGE_PATH, normaliseExtraServices, validateStatusFeedUrl, type StatusButtonStyle } from "@/lib/network-status";
import { MAX_PUBLIC_RESOLVED_DAYS, MIN_PUBLIC_RESOLVED_DAYS, daysLabel, publicHistoryDays, publicHistoryWindow } from "@/lib/status-notices";
import { BLIP_MINUTES, HISTORY_DAY_ZONE, historySettings, isBlipMinutes } from "@/lib/status-history";
import { useHydrated } from "@/components/network-status/LocalTime";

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

/** Every timezone this browser knows, UTC first. Empty when the browser cannot list them. */
function browserTimezones(): string[] {
  try {
    return [HISTORY_DAY_ZONE, ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== HISTORY_DAY_ZONE)];
  } catch {
    return [];
  }
}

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

  // Kept as typed text so a half-typed number is not rewritten under the cursor; only a valid value reaches the config.
  const savedHistoryDays = publicHistoryDays(config.statusPublicHistoryDays);
  const [historyDaysText, setHistoryDaysText] = useState(() => String(savedHistoryDays));
  // The config can arrive (or be reloaded) after this card is first drawn: show the saved value then.
  const [seenHistoryDays, setSeenHistoryDays] = useState(savedHistoryDays);
  if (savedHistoryDays !== seenHistoryDays) {
    setSeenHistoryDays(savedHistoryDays);
    setHistoryDaysText(String(savedHistoryDays));
  }
  const historyDaysValid =
    /^[0-9]{1,3}$/.test(historyDaysText.trim()) &&
    Number(historyDaysText) >= MIN_PUBLIC_RESOLVED_DAYS &&
    Number(historyDaysText) <= MAX_PUBLIC_RESOLVED_DAYS;

  // Whether visitors see past incidents at all, read exactly as the server reads it (anything but a saved "on" is off).
  const historyOn = publicHistoryWindow(config).enabled;
  // While history is off the days field cannot be edited, so it shows no error either. A half-typed
  // number never reached the config (only a valid one does), so the saved value is still the last valid one.
  const historyDaysError = historyOn && !historyDaysValid;

  // Roll-up and site timezone, read exactly as the server reads them (a missing or wrong saved value shows as off / UTC).
  const { rule: blipRule, timezone } = historySettings(config);
  // The full list is only built in the browser, after the first draw, so the server and the browser draw the same thing first.
  const hydrated = useHydrated();
  // The saved value itself is what the list shows as chosen, even one this browser or the server does not know,
  // so it is never quietly shown as UTC and the server and the browser draw the same choice.
  const rawTimezone: unknown = config.statusTimezone;
  const storedTimezone = typeof rawTimezone === "string" && rawTimezone !== "" ? rawTimezone : HISTORY_DAY_ZONE;
  const timezones = useMemo(() => {
    const listed = hydrated ? browserTimezones() : [];
    return [...new Set([HISTORY_DAY_ZONE, storedTimezone, ...listed])];
  }, [hydrated, storedTimezone]);
  // Only worked out in the browser (after the first draw): the zone days are really counted in, when it is not the saved one.
  const timezoneNote = hydrated && timezone !== storedTimezone;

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

          <div className="mb-3">
            <div className="form-check form-switch">
              <input
                className="form-check-input"
                type="checkbox"
                role="switch"
                id="statusPublicHistoryEnabled"
                checked={historyOn}
                aria-describedby="statusPublicHistoryEnabledHelp"
                onChange={(e) => setField("statusPublicHistoryEnabled", e.target.checked)}
              />
              <label className="form-check-label fw-semibold" htmlFor="statusPublicHistoryEnabled">
                Show past incidents on the public status page
              </label>
            </div>
            <div id="statusPublicHistoryEnabledHelp" className="form-text">
              <strong>{historyOn ? "On." : "Off."}</strong>{" "}
              {historyOn
                ? `Resolved outages and completed maintenance stay visible to clients for ${daysLabel(savedHistoryDays)} (set below), on a Resolved tab.`
                : "Clients see only active outages and maintenance (planned or under way). An outage or maintenance disappears from the public page as soon as it is resolved, and there is no Resolved tab."}
              {" "}Staff always see everything in Update history.
            </div>
          </div>

          <div className="mb-3">
            <label className="form-label small fw-semibold" htmlFor="statusPublicHistoryDays">
              Show resolved notices to visitors for
            </label>
            <div className="input-group" style={{ maxWidth: "12rem" }}>
              <input
                type="number"
                inputMode="numeric"
                min={MIN_PUBLIC_RESOLVED_DAYS}
                max={MAX_PUBLIC_RESOLVED_DAYS}
                step={1}
                className={`form-control ${historyDaysError ? "is-invalid" : ""}`}
                id="statusPublicHistoryDays"
                value={historyDaysText}
                disabled={!historyOn}
                aria-invalid={historyDaysError}
                aria-describedby={`statusPublicHistoryDaysHelp${historyDaysError ? " statusPublicHistoryDaysError" : ""}`}
                onChange={(e) => {
                  const text = e.target.value;
                  setHistoryDaysText(text);
                  const days = Number(text);
                  if (/^[0-9]{1,3}$/.test(text.trim()) && days >= MIN_PUBLIC_RESOLVED_DAYS && days <= MAX_PUBLIC_RESOLVED_DAYS) {
                    setField("statusPublicHistoryDays", days);
                  }
                }}
              />
              <span className="input-group-text">days</span>
            </div>
            {historyDaysError && (
              <div id="statusPublicHistoryDaysError" className="invalid-feedback d-block" role="alert">
                Enter a whole number from {MIN_PUBLIC_RESOLVED_DAYS} to {MAX_PUBLIC_RESOLVED_DAYS}. Until then the last valid value
                ({savedHistoryDays}) is kept.
              </div>
            )}
            <div id="statusPublicHistoryDaysHelp" className="form-text">
              From {MIN_PUBLIC_RESOLVED_DAYS} to {MAX_PUBLIC_RESOLVED_DAYS} days. Older notices are hidden from the public status page only. They always stay in Update history.
              {!historyOn && (
                <span className="d-block mt-1">
                  <i className="bi bi-lock me-1" aria-hidden="true" />
                  Not used while past incidents are switched off above. The number is kept for when you switch them on.
                </span>
              )}
            </div>
          </div>

          <fieldset className="mb-3">
            <legend className="form-label small fw-semibold mb-1" style={{ fontSize: "0.875rem" }}>Short interruptions on the Resolved tab</legend>
            <div className="form-check form-switch">
              <input
                className="form-check-input"
                type="checkbox"
                role="switch"
                id="statusBlipRollup"
                checked={blipRule.enabled}
                aria-describedby="statusBlipRollupHelp"
                onChange={(e) => setField("statusBlipRollup", e.target.checked)}
              />
              <label className="form-check-label" htmlFor="statusBlipRollup">
                Group short interruptions into one line per service and day
              </label>
            </div>
            <label className="form-label small fw-semibold mt-2" htmlFor="statusBlipMinutes">
              An interruption is short when it lasted less than
            </label>
            <select
              className="form-select"
              id="statusBlipMinutes"
              style={{ maxWidth: "12rem" }}
              value={blipRule.minutes}
              disabled={!blipRule.enabled}
              aria-describedby="statusBlipRollupHelp"
              onChange={(e) => {
                const minutes = Number(e.target.value);
                if (isBlipMinutes(minutes)) setField("statusBlipMinutes", minutes);
              }}
            >
              {BLIP_MINUTES.map((minutes) => (
                <option key={minutes} value={minutes}>{minutes} minutes</option>
              ))}
            </select>
            <div id="statusBlipRollupHelp" className="form-text">
              Off by default: every incident then has its own card, as it always has. When on, incidents detected
              automatically that were shorter than the limit become one line per service and day, and visitors can open
              it to see each time. Updates written by staff are never grouped. Switch grouping on to choose the limit.
            </div>
          </fieldset>

          <div className="mb-3">
            <label className="form-label small fw-semibold" htmlFor="statusTimezone">Site timezone</label>
            <select
              className="form-select"
              id="statusTimezone"
              style={{ maxWidth: "22rem" }}
              value={storedTimezone}
              aria-describedby={timezoneNote ? "statusTimezoneHelp statusTimezoneNote" : "statusTimezoneHelp"}
              onChange={(e) => setField("statusTimezone", e.target.value)}
            >
              {timezones.map((zone) => (
                <option key={zone} value={zone}>{zone}</option>
              ))}
            </select>
            <div id="statusTimezoneHelp" className="form-text">
              Decides which day a status update is listed under, what counts as &ldquo;Today&rdquo; and
              &ldquo;Yesterday&rdquo;, and what a month covers in Update history. The default is UTC, which is how days
              have been counted until now: nothing changes until you choose your own timezone. The times shown on each
              update are not changed by this. Automatically detected incidents keep the date sent by the status feed, so
              choose the timezone the feed uses.
            </div>
            {timezoneNote && (
              <div id="statusTimezoneNote" className="form-text fw-semibold">
                The saved timezone &ldquo;{storedTimezone}&rdquo; cannot be used, so days are counted in {timezone}. Choose
                a timezone from the list and save.
              </div>
            )}
          </div>

          <p className="small mb-3">
            <Link href="/admin/content/network-status">Write status updates for visitors</Link>
            <span aria-hidden="true"> · </span>
            <Link href="/admin/content/network-status/history">Update history</Link>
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
