"use client";

import type { CSSProperties } from "react";
import {
  STATUS_META,
  STATUS_SYMBOL_PATHS,
  STATUS_TONE_COLOURS,
  formatStatusTime,
  incidentMinutes,
  unknownStatus,
  type NetworkState,
  type NetworkStatus,
  type StatusGroup,
} from "@/lib/network-status";
import { useNetworkStatus } from "@/components/layout/useNetworkStatus";
import styles from "./network-status.module.css";

const REFRESH_SECONDS = 30;

/** The page is always light, so every state uses its on-light colour. */
function stateColour(state: NetworkState): CSSProperties {
  return { "--ns-state": STATUS_TONE_COLOURS[STATUS_META[state].tone].onLight } as CSSProperties;
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function bannerDetail(status: NetworkStatus, unavailable: boolean): string {
  if (unavailable || status.state === "unknown") {
    return "We can’t read the live status right now. This page will keep trying.";
  }
  const affected = status.groups.filter((g) => g.state === "degraded" || g.state === "major").map((g) => g.name);
  if (status.state === "operational") {
    return status.groups.length > 0
      ? `${joinNames(status.groups.map((g) => g.name))} ${status.groups.length === 1 ? "is" : "are"} running normally.`
      : "Everything is running normally.";
  }
  if (status.state === "maintenance") return "Planned maintenance is under way. Some services may be interrupted.";
  if (affected.length === 0) return "Our team is working on it.";
  return `${joinNames(affected)} ${affected.length === 1 ? "is" : "are"} affected. Our team is working on it.`;
}

function sinceText(group: StatusGroup): string {
  const when = formatStatusTime(group.since);
  if (group.state === "unknown") return "No current reading";
  if (!when) return group.state === "operational" ? "Running normally" : "Currently affected";
  if (group.state === "operational") return `Stable since ${when}`;
  if (group.state === "maintenance") return `In maintenance since ${when}`;
  return `Affected since ${when}`;
}

function checkedText(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Not checked yet";
  const day = date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  return `Last checked ${day}, ${time}`;
}

export default function NetworkStatusPageClient({ initialStatus }: { initialStatus: NetworkStatus }) {
  const { status: live, isLoading, isError } = useNetworkStatus(true, REFRESH_SECONDS, initialStatus);

  // Explicit states: a failed refresh shows "unavailable" rather than a stale reading.
  const unavailable = isError || (!isLoading && live === null);
  const status = live ?? unknownStatus(initialStatus.checkedAt);
  const overall: NetworkState = unavailable ? "unknown" : status.state;
  const meta = STATUS_META[overall];

  return (
    <main className={styles.page}>
      <div className={styles.inner}>
        <h1 className={styles.title}>Network status</h1>

        <div className={styles.banner} style={stateColour(overall)} role="status" aria-live="polite">
          <svg className={styles.bannerIcon} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d={STATUS_SYMBOL_PATHS[meta.symbol]} />
          </svg>
          <div>
            <strong className={styles.bannerLabel}>{isLoading ? "Checking status…" : meta.label}</strong>
            <span className={styles.bannerSub}>{isLoading ? "One moment." : bannerDetail(status, unavailable)}</span>
          </div>
        </div>

        <h2 className={styles.sectionLabel}>Services</h2>
        {unavailable || status.groups.length === 0 ? (
          <p className={styles.empty}>
            {unavailable ? "Service details are unavailable at the moment." : "No services are listed yet."}
          </p>
        ) : (
          <ul className={styles.grid}>
            {status.groups.map((group, i) => (
              <li className={styles.card} key={`${group.name}-${i}`}>
                <div className={styles.cardRow}>
                  <h3 className={styles.cardName}>{group.name}</h3>
                  <span className={styles.chip} style={stateColour(group.state)}>
                    {STATUS_META[group.state].serviceLabel}
                  </span>
                </div>
                <span className={styles.small}>{sinceText(group)}</span>
              </li>
            ))}
          </ul>
        )}

        {!unavailable && status.activeIncidents.length > 0 && (
          <>
            <h2 className={styles.sectionLabel}>Current incidents</h2>
            <ul className={styles.list}>
              {status.activeIncidents.map((incident, i) => {
                const started = formatStatusTime(incident.startedAt, true);
                return (
                  <li className={styles.incident} key={`${incident.group}-${incident.startedAt ?? i}`}>
                    <span className={styles.incidentName}>
                      {incident.group}
                      <span className={styles.chip} style={stateColour("major")}>Ongoing</span>
                    </span>
                    <span className={styles.small}>{started ? `Started ${started}` : "Start time not available"}</span>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        <h2 className={styles.sectionLabel}>Past incidents</h2>
        {unavailable || status.recentIncidents.length === 0 ? (
          <p className={styles.empty}>
            {unavailable ? "Incident history is unavailable at the moment." : "No recent incidents."}
          </p>
        ) : (
          <ul className={styles.list}>
            {status.recentIncidents.map((incident, i) => {
              const started = formatStatusTime(incident.startedAt, true);
              const minutes = incidentMinutes(incident.startedAt, incident.endedAt);
              const parts = [started, minutes === null ? null : `lasted ${minutes} min`].filter(Boolean);
              return (
                <li className={styles.incident} key={`${incident.group}-${incident.startedAt ?? i}`}>
                  <span className={styles.incidentName}>
                    {incident.group}
                    <span className={styles.chip} style={stateColour("operational")}>Resolved</span>
                  </span>
                  <span className={styles.small}>{parts.length > 0 ? parts.join(" · ") : "Time not available"}</span>
                </li>
              );
            })}
          </ul>
        )}

        <div className={styles.foot}>
          <span suppressHydrationWarning>{checkedText(status.checkedAt)}</span>
          <span>Updates automatically every {REFRESH_SECONDS} seconds</span>
        </div>
      </div>
    </main>
  );
}
