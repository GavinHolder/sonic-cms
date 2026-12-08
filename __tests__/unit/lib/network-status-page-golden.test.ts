import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as never),
}));

import NetworkStatusPageClient from "@/app/network-status/NetworkStatusPageClient";
import IncidentThread from "@/app/network-status/IncidentThread";
import NoticeMediaViewer from "@/app/network-status/NoticeMediaViewer";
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

const NOTICES_WITHOUT_PHOTOS: PublicNotice[] = [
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

const statusWith = (notices: PublicNotice[]): NetworkStatus => ({
  ...unknownStatus(NOW),
  historyEnabled: true,
  state: "degraded",
  groups: [{ name: "Fibre", state: "degraded", since: null }, { name: "Core", state: "major", since: null }],
  activeIncidents: [{ group: "Core", startedAt: "2026-12-03 12:00:00" }],
  notices,
});

const drawPage = (notices: PublicNotice[]): string =>
  renderToStaticMarkup(createElement(NetworkStatusPageClient, { initialStatus: statusWith(notices) }));

const drawThread = (notices: PublicNotice[], expanded: boolean): string => {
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

describe("status page with photos", () => {
  const photo = (id: string) => ({ id, kind: "image" as const, width: 1600, height: 1200 });
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const C = "33333333-3333-4333-8333-333333333333";
  /** The same notices, with photos on the first post and on the newest update of the thread. */
  const withPhotos = (): PublicNotice[] => {
    const [thread, ...rest] = NOTICES_WITHOUT_PHOTOS;
    const entries = thread.entries.map((entry, i) =>
      i === 0 ? { ...entry, media: [photo(A)] } : i === thread.entries.length - 1 ? { ...entry, media: [photo(B), photo(C)] } : entry,
    );
    return [{ ...thread, entries } as PublicNotice, ...rest];
  };
  const STRIP = /<div class="[^"]*" role="group" aria-label="Photos on this message">.*?<\/div>/g;

  it("adds a row of thumbnail buttons under the message, and nothing else", () => {
    const html = drawThread(withPhotos(), true);
    const strips = html.match(STRIP) ?? [];
    expect(strips).toHaveLength(2);
    // Take the rows of thumbnails away and the thread is, byte for byte, the one without photos.
    expect(html.replace(STRIP, "")).toBe(drawThread(NOTICES_WITHOUT_PHOTOS, true));
    expect(drawPage(withPhotos()).replace(STRIP, "")).toBe(drawPage(NOTICES_WITHOUT_PHOTOS));
  });

  it("names every thumbnail, reserves its space and loads it lazily from the public address", () => {
    const [newest, opening] = drawThread(withPhotos(), true).match(STRIP) ?? [];
    expect(newest).toContain('aria-label="Open photo 1 of 2"');
    expect(newest).toContain('aria-label="Open photo 2 of 2"');
    expect(newest).toContain('alt="Photo 2 of 2 attached to this update"');
    expect(newest).toContain(`src="/api/public/notice-media/${B}/thumb?v=1"`);
    expect(newest).toContain(`src="/api/public/notice-media/${C}/thumb?v=1"`);
    expect(opening).toContain('aria-label="Open photo"');
    expect(opening).toContain(`src="/api/public/notice-media/${A}/thumb?v=1"`);
    for (const strip of [newest, opening]) {
      expect(strip.match(/<button type="button"/g)).toHaveLength(strip.match(/<img /g)?.length ?? -1);
      expect(strip).toContain('width="112" height="84" loading="lazy" decoding="async"');
      // The viewer is only on the page while it is open, and the full photo is only asked for then.
      expect(strip).not.toContain("<dialog");
      expect(strip).not.toContain("/full?");
    }
  });

  it("never uses a <section>, the image optimizer or a photo's other details", () => {
    const html = drawPage(withPhotos());
    expect(html).not.toContain("<section");
    expect(html).not.toContain("/_next/image");
    expect(html).not.toContain("1600");
  });

  it("only the collapsed part of a thread is left out", () => {
    // The first post (with photo A) is under "Show earlier updates" until it is opened.
    expect(drawThread(withPhotos(), false)).not.toContain(A);
    expect(drawThread(withPhotos(), true)).toContain(A);
  });
});

describe("photo viewer markup", () => {
  const ID = "44444444-4444-4444-8444-444444444444";
  const draw = (index: number, total: number): string =>
    renderToStaticMarkup(createElement(NoticeMediaViewer, {
      photo: { id: ID, kind: "image", width: 1600, height: 1200 }, index, total, onStep: () => undefined, onClose: () => undefined, onGone: () => undefined,
    }));

  it("is a labelled dialog that shows the full photo in its own shape, with a counter that is also announced", () => {
    const html = draw(1, 4);
    const describedBy = /<dialog[^>]*aria-label="Photo viewer"[^>]*aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(describedBy).toBeTruthy();
    expect(html).toContain(`id="${describedBy}">Photo 2 of 4</p>`);
    expect(html).toMatch(/aria-live="polite" aria-atomic="true">Photo 2 of 4<\/span>/);
    expect(html).toContain(`src="/api/public/notice-media/${ID}/full?v=1"`);
    expect(html).toContain('alt="Photo 2 of 4 attached to this update"');
    expect(html).toContain('width="1600" height="1200"');
    expect(html).not.toContain('loading="lazy"');
    expect(html).toContain("Loading photo…");
    // Not open until showModal() is called in the browser: never drawn open by the server.
    expect(html).not.toMatch(/<dialog[^>]* open/);
  });

  it("has Previous, Next and Close, in that order", () => {
    expect([...draw(0, 3).matchAll(/<button type="button"[^>]*>([^<]+)<\/button>/g)].map((m) => m[1])).toEqual(["Previous", "Next", "Close"]);
  });

  it("has only Close when the message has one photo", () => {
    expect([...draw(0, 1).matchAll(/<button type="button"[^>]*>([^<]+)<\/button>/g)].map((m) => m[1])).toEqual(["Close"]);
  });
});
