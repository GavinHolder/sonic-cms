import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as never),
}));

import NetworkStatusPageClient from "@/app/network-status/NetworkStatusPageClient";
import IncidentThread from "@/app/network-status/IncidentThread";
import { buildStatusView, unknownStatus, type NetworkStatus } from "@/lib/network-status";
import type { PublicNotice } from "@/lib/status-notices";

/**
 * The public status page as the server draws it, for notices WITHOUT photos.
 * The snapshot was taken before photos were shown on the page (v1.90.0) and must
 * never change because of them: a page without photos gets no new wrapper, no
 * new class and no new attribute.
 */
const NOW = "2026-12-03T12:40:00.000Z";

const notice = (over: Partial<PublicNotice>): PublicNotice => ({
  id: "n1", category: "outage", kind: "partial", services: ["Fibre"], area: "", places: { fibre: [], towers: [] },
  status: "open", scheduledStart: null, scheduledEnd: null, createdAt: "2026-12-03T12:07:00.000Z", resolvedAt: null,
  entries: [{ text: "Down.", at: "2026-12-03T12:07:00.000Z" }], ...over,
} as PublicNotice);

export const NOTICES_WITHOUT_PHOTOS: PublicNotice[] = [
  notice({
    id: "thread", area: "River bend",
    entries: [
      { text: "We are aware of an outage in River bend.", at: "2026-12-03T12:07:00.000Z" },
      { text: "A contractor damaged the fibre.\nRepairs are under way.", at: "2026-12-03T12:20:00.000Z" },
      { text: "Splicing has started.", at: "2026-12-03T12:25:00.000Z" },
      { text: "Half of the connections are back.", at: "2026-12-03T12:30:00.000Z" },
      { text: "Most connections are back.", at: "2026-12-03T12:35:00.000Z" },
    ],
  } as Partial<PublicNotice>),
  notice({ id: "single", services: ["Wireless"], kind: "full" }),
];

export const statusWith = (notices: PublicNotice[]): NetworkStatus => ({
  ...unknownStatus(NOW),
  state: "degraded",
  groups: [{ name: "Fibre", state: "degraded", since: null }, { name: "Core", state: "major", since: null }],
  activeIncidents: [{ group: "Core", startedAt: "2026-12-03 12:00:00" }],
  notices,
});

export const drawPage = (notices: PublicNotice[]): string =>
  renderToStaticMarkup(createElement(NetworkStatusPageClient, { initialStatus: statusWith(notices) }));

export const drawThread = (notices: PublicNotice[], expanded: boolean): string => {
  const thread = buildStatusView(statusWith(notices), NOW).outages.find((card) => card.key.includes("thread"))?.thread;
  if (!thread) throw new Error("fixture has no thread");
  return renderToStaticMarkup(createElement(IncidentThread, { thread, expanded, onToggle: () => undefined }));
};

describe("status page without photos: markup is what it was before photos", () => {
  it("the whole page", () => {
    const html = drawPage(NOTICES_WITHOUT_PHOTOS);
    expect(html).toContain("River bend");
    expect(html).toContain("Show ");
    expect(html).toMatchSnapshot();
  });

  it("a thread with its earlier updates open", () => {
    const html = drawThread(NOTICES_WITHOUT_PHOTOS, true);
    expect(html).toContain("We are aware of an outage in River bend.");
    expect(html).toMatchSnapshot();
  });
});
