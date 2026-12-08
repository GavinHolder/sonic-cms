"use client";

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import {
  STATUS_META,
  STATUS_SYMBOL_PATHS,
  STATUS_TABS,
  STATUS_TAB_EMPTY,
  STATUS_TAB_LABELS,
  STATUS_TONE_COLOURS,
  bandStateLine,
  buildStatusView,
  cardMatchesService,
  knownHistoryEnabled,
  shownStatusTab,
  statusTabCounts,
  visibleStatusTabs,
  heroColoursFor,
  unknownStatus,
  updateCountLabel,
  type NetworkState,
  type NetworkStatus,
  type StatusCard,
  type StatusSymbol,
  type StatusTab,
  type StatusTone,
} from "@/lib/network-status";
import { useNetworkStatus } from "@/components/layout/useNetworkStatus";
import LocalTime, { useHydrated } from "@/components/network-status/LocalTime";
import { areaBadges, daysLabel } from "@/lib/status-notices";
import { maintenanceWindow } from "@/lib/maintenance-window";
import AreaBadges from "./AreaBadges";
import IncidentThread from "./IncidentThread";
import MaintenanceBand from "./MaintenanceBand";
import NoticeMediaStrip from "./NoticeMediaStrip";
import ResolvedHistory from "./ResolvedHistory";
import { useResolvedHistory } from "./useResolvedHistory";
import styles from "./network-status.module.css";
import headStyles from "./notice-card-header.module.css";

const REFRESH_SECONDS = 30;

/** The page is always light, so every state uses its on-light colour. */
function toneColour(tone: StatusTone): CSSProperties {
  return { "--ns-state": STATUS_TONE_COLOURS[tone].onLight } as CSSProperties;
}

function Icon({ symbol, className }: { symbol: StatusSymbol; className?: string }) {
  return (
    <svg className={`${styles.icon} ${className ?? ""}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={STATUS_SYMBOL_PATHS[symbol]} />
    </svg>
  );
}

interface IncidentCardProps {
  card: StatusCard;
  /** Whether every update of this incident is shown (see the page's expandedCards). */
  expanded: boolean;
  onToggle: () => void;
}

function IncidentCard({ card, expanded, onToggle }: IncidentCardProps) {
  const hydrated = useHydrated();
  const planned = card.window;
  const thread = card.thread;
  const updateCount = thread === null ? "" : updateCountLabel(thread.updates.length);
  const badges = areaBadges(card.where);
  // Only an ended notice has the "ok" look (RESOLVED_LOOK in placeNotice, lib/network-status).
  const ended = card.tone === "ok";
  // Whether the window can be drawn does not depend on the time, so the server and the browser agree.
  const banded = planned !== null && maintenanceWindow({ start: planned.start, end: planned.end, now: 0, status: "ended" }) !== null;
  // With the band, the state line carries the phase and merely scheduled work reads in blue, like its band.
  const stateColour = banded && card.phaseLabel !== null && card.tone === "neutral"
    ? ({ "--ns-state": "var(--ns-link)" } as CSSProperties)
    : toneColour(card.tone);
  const head = (
    <>
      {/* With badges the place is not repeated in the heading. */}
      <h3 className={styles.cardTitle}>{card.badgeTitle ?? card.title}</h3>
      <p className={styles.stateLine} style={stateColour}>
        <Icon symbol={card.symbol} />
        {banded ? bandStateLine(card) : card.stateLine}
      </p>
      {/* The band shows the phase (in the state line) and the times, so this line is only for a card without one. */}
      {!banded && (card.phaseLabel !== null || planned !== null) && (
        <p className={styles.window}>
          {card.phaseLabel}
          {hydrated && planned !== null && (
            <>
              {card.phaseLabel !== null && " · "}
              {planned.start !== null && <>From <LocalTime iso={planned.start} format="short" /></>}
              {planned.end !== null && <>{planned.start !== null ? " to " : "Until "}<LocalTime iso={planned.end} format="short" /></>}
            </>
          )}
        </p>
      )}
      {thread !== null && (
        <p className={styles.threadMeta}>
          {updateCount}
          {hydrated && <>{updateCount !== "" ? " · opened " : "Opened "}<LocalTime iso={thread.opening.at} /></>}
        </p>
      )}
    </>
  );
  return (
    <article className={styles.card}>
      {/* Without badges the header is exactly the plain one; the two-column layout is only for badges. */}
      {badges.length > 0 ? (
        <header className={`${styles.cardHead} ${headStyles.cardHeadSplit}`}>
          <div className={headStyles.cardHeadMain}>{head}</div>
          <AreaBadges badges={badges} />
        </header>
      ) : (
        <header className={styles.cardHead}>{head}</header>
      )}
      {planned !== null && banded && (
        <MaintenanceBand start={planned.start} end={planned.end} ended={ended} underWay={card.tone === "warn"} />
      )}
      <div className={styles.cardBody}>
        {/* A staff-written notice shows as a thread; an incident from monitoring alone keeps its single message. */}
        {thread !== null ? <IncidentThread thread={thread} expanded={expanded} onToggle={onToggle} /> : card.entries.map((entry, i) => (
          <div className={styles.entry} key={i}>
            <span className={styles.entryTime}>
              {entry.at !== null ? <LocalTime iso={entry.at} /> : entry.timeLabel}
            </span>
            <p className={styles.entryText}>{entry.text}</p>
            <NoticeMediaStrip media={entry.media} />
          </div>
        ))}
      </div>
    </article>
  );
}

export default function NetworkStatusPageClient({ initialStatus }: { initialStatus: NetworkStatus }) {
  const { status: live, isLoading, isError } = useNetworkStatus(true, REFRESH_SECONDS, initialStatus, true);
  const [pickedTab, setTab] = useState<StatusTab>("outages");
  const [picked, setPicked] = useState<string | null>(null);
  // Incidents whose earlier updates the visitor opened, by card key (the notice id).
  // Kept here rather than in the card so the 30-second refresh, a tab change or a
  // filter change never folds an incident back up.
  const [expandedCards, setExpandedCards] = useState<ReadonlySet<string>>(() => new Set<string>());
  const toggleCard = (key: string) =>
    setExpandedCards((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const pageRef = useRef<HTMLElement>(null);
  const heroRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<StatusTab, HTMLButtonElement | null>>>({});

  // The hero takes the site's brand colour. Measure what the browser resolved it
  // to and set a text colour that is at least 4.5:1 on it (rules in lib/network-status).
  // .hero has no transition, so the measured value is the final one.
  useLayoutEffect(() => {
    const page = pageRef.current;
    const hero = heroRef.current;
    if (!page || !hero) return;
    const colours = heroColoursFor(getComputedStyle(hero).backgroundColor);
    if (colours.background !== null) page.style.setProperty("--ns-brand", colours.background);
    page.style.setProperty("--ns-on-brand", colours.text);
    page.style.setProperty("--ns-hero-shade", colours.light ? "rgba(19, 31, 66, 0.28)" : "rgba(253, 253, 254, 0.5)");
  }, []);

  // Explicit states: a failed refresh shows "unavailable" rather than a stale reading.
  const unavailable = isError || (!isLoading && live === null);
  const status = live ?? unknownStatus(initialStatus.checkedAt);
  const overall: NetworkState = unavailable ? "unknown" : status.state;
  const meta = STATUS_META[overall];
  // Past incidents are shown only when the admin switched public history on. While it is off
  // there is no Resolved tab, the resolved list is never asked for, and a visitor who was on
  // that tab is shown the first one.
  // A refresh that fails gives no answer: the last value that did arrive is kept (first the
  // server-drawn one), so the tab never comes or goes because of a failed request.
  const [lastHistoryOn, setLastHistoryOn] = useState(initialStatus.historyEnabled);
  const historyOn = knownHistoryEnabled(live, lastHistoryOn);
  if (historyOn !== lastHistoryOn) setLastHistoryOn(historyOn);
  const tabs = visibleStatusTabs(historyOn);
  const tab = shownStatusTab(pickedTab, historyOn);

  // Built from the same instant the server used for the overall state (status.generatedAt),
  // so the summary and the cards can never disagree about a maintenance phase.
  const view = useMemo(() => buildStatusView(status), [status]);
  const service = picked !== null && status.groups.some((g) => g.name === picked) ? picked : null;
  const lists = useMemo(
    () => Object.fromEntries(STATUS_TABS.map((t) => [t, view[t].filter((c) => cardMatchesService(c, service))])) as Record<StatusTab, StatusCard[]>,
    [view, service],
  );
  const cards = lists[tab];

  // The Resolved tab is paged by the server (lib/status-history-server.ts). It is asked once
  // when the page opens, for the count on the tab, and again with each refresh of the status
  // while the tab is showing. Until it answers, and if it cannot, the live answer's list is used.
  const [resolvedPage, setResolvedPage] = useState(1);
  const [pagedService, setPagedService] = useState(service);
  if (pagedService !== service) {
    setPagedService(service);
    setResolvedPage(1);
  }
  const historyRefresh = tab === "resolved" ? status.generatedAt : "";
  const history = useResolvedHistory(resolvedPage, service, historyRefresh, historyOn);
  // The count on the Resolved tab is for every service. With no service picked, the list above
  // is already that one; with a service picked, its first page is asked for all services too.
  const allHistory = useResolvedHistory(1, null, historyRefresh, historyOn && service !== null);
  const everyService = service === null ? history : allHistory;
  const [allResolvedTotal, setAllResolvedTotal] = useState<number | null>(null);
  if (everyService.data !== null && everyService.data.total !== allResolvedTotal) setAllResolvedTotal(everyService.data.total);
  const panelRef = useRef<HTMLDivElement>(null);
  const goToResolvedPage = (next: number) => {
    setResolvedPage(Math.max(1, next));
    panelRef.current?.scrollIntoView({ block: "start" });
  };
  // Never the picked service's numbers: only the list under the tabs follows the filter.
  const counts = statusTabCounts(view, {
    failed: everyService.isError,
    total: everyService.data?.total ?? null,
    remembered: allResolvedTotal,
  });
  const renderCard = (card: StatusCard) => (
    <IncidentCard card={card} key={card.key} expanded={expandedCards.has(card.key)} onToggle={() => toggleCard(card.key)} />
  );
  const scopeState = service === null ? overall : status.groups.find((g) => g.name === service)?.state ?? "unknown";

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = tabs.indexOf(tab);
    const next =
      event.key === "ArrowRight" ? tabs[(index + 1) % tabs.length]
      : event.key === "ArrowLeft" ? tabs[(index + tabs.length - 1) % tabs.length]
      : event.key === "Home" ? tabs[0]
      : event.key === "End" ? tabs[tabs.length - 1]
      : null;
    if (next === null) return;
    event.preventDefault();
    setTab(next);
    tabRefs.current[next]?.focus();
  };

  let emptyTitle = `${STATUS_TAB_EMPTY[tab]}${service !== null ? ` on ${service}` : ""}`;
  let emptyText: string | null =
    tab === "maintenance" ? "Planned work is listed here ahead of time."
    : tab === "resolved" ? (history.last !== null ? `Incidents from the last ${daysLabel(history.last.windowDays)} are listed here.` : null)
    : scopeState === "operational" ? "Running normally."
    : null;
  let emptySymbol: StatusSymbol = tab === "outages" && scopeState === "operational" ? "tick" : "info";
  if (isLoading) {
    emptyTitle = "Checking status…";
    emptyText = "One moment.";
    emptySymbol = "question";
  } else if (unavailable) {
    emptyTitle = STATUS_META.unknown.label;
    emptyText = "We can’t read the status right now. This page will keep trying.";
    emptySymbol = "question";
  } else if (tab === "outages" && scopeState === "unknown") {
    emptyTitle = STATUS_META.unknown.label;
    emptyText = "Live monitoring can’t be read right now. Updates from our team will still appear here.";
    emptySymbol = "question";
  }

  return (
    <main className={styles.page} ref={pageRef}>
      <div className={styles.inner}>
        <div className={styles.hero} ref={heroRef}>
          <div>
            <h1 className={styles.heroTitle}>Network status.</h1>
            <p className={styles.summary} role="status" aria-live="polite">
              <Icon symbol={meta.symbol} />
              {isLoading ? "Checking status…" : meta.label}
            </p>
          </div>
          <div className={styles.tabs} role="tablist" aria-label="Incident lists">
            {tabs.map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                id={`ns-tab-${t}`}
                className={styles.tab}
                aria-selected={tab === t}
                aria-controls="ns-panel"
                tabIndex={tab === t ? 0 : -1}
                ref={(el) => { tabRefs.current[t] = el; }}
                onClick={() => setTab(t)}
                onKeyDown={onTabKey}
              >
                {STATUS_TAB_LABELS[t]}
                <span className={styles.count}>{counts[t]}</span>
              </button>
            ))}
          </div>
        </div>

        <div className={styles.cols}>
          <aside className={styles.panel} aria-labelledby="ns-service-title">
            <h2 className={styles.panelTitle} id="ns-service-title">Service</h2>
            <div className={styles.services}>
              <button type="button" className={styles.service} aria-pressed={service === null} onClick={() => setPicked(null)}>
                <span className={styles.serviceName}>All services</span>
              </button>
              {status.groups.map((group, i) => {
                const groupMeta = STATUS_META[group.state];
                return (
                  <button
                    key={`${group.name}-${i}`}
                    type="button"
                    className={styles.service}
                    style={toneColour(groupMeta.tone)}
                    aria-pressed={service === group.name}
                    onClick={() => setPicked(group.name)}
                  >
                    <Icon symbol={groupMeta.symbol} className={styles.serviceIcon} />
                    <span className={styles.serviceName}>{group.name}</span>
                    <span className={styles.serviceState}>{groupMeta.serviceLabel}</span>
                  </button>
                );
              })}
            </div>
          </aside>

          <div id="ns-panel" role="tabpanel" aria-labelledby={`ns-tab-${tab}`} tabIndex={0} className={styles.tabPanel} ref={panelRef}>
            <div className={styles.top}>
              <h2 className={styles.heading}>{STATUS_TAB_LABELS[tab]} • {service ?? "All services"}</h2>
              <span className={styles.checked}>
                Last checked <LocalTime iso={status.checkedAt} format="full" /> · updates every {REFRESH_SECONDS} seconds
              </span>
            </div>

            {!isLoading && !unavailable && tab === "resolved" ? (
              <ResolvedHistory query={history} service={service} onPage={goToResolvedPage} renderCard={renderCard} fallbackCards={cards} />
            ) : !isLoading && !unavailable && cards.length > 0 ? (
              cards.map(renderCard)
            ) : (
              <div className={styles.empty} style={toneColour(emptySymbol === "tick" ? "ok" : "neutral")}>
                <Icon symbol={emptySymbol} className={styles.emptyIcon} />
                <strong className={styles.emptyTitle}>{emptyTitle}</strong>
                {emptyText !== null && <span className={styles.emptyText}>{emptyText}</span>}
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
