import { describe, it, expect } from "vitest";
import {
  PHOTO_UNAVAILABLE,
  imageBroken,
  openPhotoLabel,
  photoAlt,
  photoCounter,
  swipeStep,
  threadRowMedia,
  viewerAnnouncement,
  viewerKeyStep,
  viewerReduce,
  viewerSync,
  visiblePhotos,
  withFailedPhoto,
} from "@/lib/notice-media-view";
import { lockPageScroll } from "@/lib/page-scroll-lock";
import { photoAlt as adminPhotoAlt } from "@/components/admin/network-status/noticeMediaRules";
import type { StatusCardThread } from "@/lib/network-status";

const photo = (id: string) => ({ id, kind: "image" as const, width: 1600, height: 1200 });
const IDS = ["a", "b", "c", "d"];

describe("photo wording", () => {
  it("names a photo by its place in the message", () => {
    expect(photoAlt(1, 4)).toBe("Photo 2 of 4 attached to this update");
    expect(photoAlt(0, 1)).toBe("Photo attached to this update");
    expect(openPhotoLabel(1, 4)).toBe("Open photo 2 of 4");
    expect(openPhotoLabel(0, 1)).toBe("Open photo");
    expect(photoCounter(1, 4)).toBe("Photo 2 of 4");
    expect(photoCounter(0, 1)).toBe("Photo 1 of 1");
  });

  it("is one helper for the admin and the public page", () => {
    expect(adminPhotoAlt).toBe(photoAlt);
  });

  it("announces the place, and that a photo is gone", () => {
    expect(viewerAnnouncement(1, 4, "loading")).toBe("Photo 2 of 4");
    expect(viewerAnnouncement(1, 4, "ready")).toBe("Photo 2 of 4");
    expect(viewerAnnouncement(1, 4, "failed")).toBe(`Photo 2 of 4. ${PHOTO_UNAVAILABLE}`);
  });
});

describe("tiles that fail to load", () => {
  it("drops a failed photo and keeps the order of the rest", () => {
    const media = IDS.map(photo);
    expect(visiblePhotos(media, new Set())).toEqual(media);
    expect(visiblePhotos(media, new Set(["b"])).map((m) => m.id)).toEqual(["a", "c", "d"]);
  });

  it("has nothing to show when every photo failed, or there are none", () => {
    expect(visiblePhotos(IDS.map(photo), new Set(IDS))).toEqual([]);
    expect(visiblePhotos(undefined, new Set())).toEqual([]);
    expect(visiblePhotos([], new Set())).toEqual([]);
  });

  it("remembers a failure without changing the set it was given", () => {
    const before: ReadonlySet<string> = new Set(["a"]);
    const after = withFailedPhoto(before, "b");
    expect([...after]).toEqual(["a", "b"]);
    expect([...before]).toEqual(["a"]);
    // Same failure again: the same set, so nothing re-renders.
    expect(withFailedPhoto(after, "b")).toBe(after);
  });

  it("tells a broken image from one that is loading or shown", () => {
    expect(imageBroken({ complete: true, naturalWidth: 0 })).toBe(true);
    expect(imageBroken({ complete: false, naturalWidth: 0 })).toBe(false);
    expect(imageBroken({ complete: true, naturalWidth: 320 })).toBe(false);
  });
});

describe("the photos of a thread row", () => {
  const thread: StatusCardThread = {
    opening: { text: "First", at: "2026-12-03T12:00:00.000Z", media: [photo("o")] },
    updates: [
      { text: "One", at: "2026-12-03T12:10:00.000Z", label: "UPDATE" },
      { text: "Two", at: "2026-12-03T12:20:00.000Z", label: "UPDATE", media: [photo("u1"), photo("u2")] },
    ],
    collapsedCount: 3,
  };

  it("finds them by the row's place in time order", () => {
    expect(threadRowMedia(thread, 0)?.map((m) => m.id)).toEqual(["o"]);
    expect(threadRowMedia(thread, 1)).toBeUndefined();
    expect(threadRowMedia(thread, 2)?.map((m) => m.id)).toEqual(["u1", "u2"]);
  });

  it("gives nothing for a place that does not exist", () => {
    expect(threadRowMedia(thread, 3)).toBeUndefined();
    expect(threadRowMedia(thread, -1)).toBeUndefined();
    expect(threadRowMedia(thread, 1.5)).toBeUndefined();
  });
});

describe("viewer: which photo is open", () => {
  it("opens on the photo that was pressed", () => {
    expect(viewerReduce(null, { type: "open", id: "c" }, IDS)).toEqual({ id: "c", index: 2 });
  });

  it("does not open on a photo that is not there", () => {
    expect(viewerReduce(null, { type: "open", id: "zz" }, IDS)).toBeNull();
    expect(viewerReduce(null, { type: "open", id: "a" }, [])).toBeNull();
  });

  it("steps forward and back, and wraps round at both ends", () => {
    expect(viewerReduce({ id: "a", index: 0 }, { type: "step", delta: 1 }, IDS)).toEqual({ id: "b", index: 1 });
    expect(viewerReduce({ id: "d", index: 3 }, { type: "step", delta: 1 }, IDS)).toEqual({ id: "a", index: 0 });
    expect(viewerReduce({ id: "a", index: 0 }, { type: "step", delta: -1 }, IDS)).toEqual({ id: "d", index: 3 });
  });

  it("stays put when there is one photo", () => {
    const at = { id: "a", index: 0 };
    expect(viewerReduce(at, { type: "step", delta: 1 }, ["a"])).toBe(at);
    expect(viewerReduce(at, { type: "step", delta: -1 }, ["a"])).toBe(at);
  });

  it("stepping while closed stays closed", () => {
    expect(viewerReduce(null, { type: "step", delta: 1 }, IDS)).toBeNull();
  });

  it("closes", () => {
    expect(viewerReduce({ id: "a", index: 0 }, { type: "close" }, IDS)).toBeNull();
    expect(viewerReduce(null, { type: "close" }, IDS)).toBeNull();
  });

  it("keeps the same photo open when the list changes around it", () => {
    const at = { id: "c", index: 2 };
    expect(viewerSync(at, IDS)).toBe(at);
    expect(viewerSync(at, ["a", "c", "d"])).toEqual({ id: "c", index: 1 });
  });

  it("moves to the neighbour when the open photo is removed, and closes when none is left", () => {
    expect(viewerSync({ id: "b", index: 1 }, ["a", "c", "d"])).toEqual({ id: "c", index: 1 });
    expect(viewerSync({ id: "d", index: 3 }, ["a", "b", "c"])).toEqual({ id: "c", index: 2 });
    expect(viewerSync({ id: "a", index: 0 }, [])).toBeNull();
    expect(viewerSync(null, IDS)).toBeNull();
  });

  it("steps from the neighbour when the open photo has just gone", () => {
    expect(viewerReduce({ id: "b", index: 1 }, { type: "step", delta: 1 }, ["a", "c", "d"])).toEqual({ id: "d", index: 2 });
  });
});

describe("viewer: keys and swipes", () => {
  it("arrow keys step; every other key is left alone", () => {
    expect(viewerKeyStep("ArrowRight", 4)).toBe(1);
    expect(viewerKeyStep("ArrowLeft", 4)).toBe(-1);
    for (const key of ["Escape", "Tab", "Enter", " ", "ArrowUp", "ArrowDown", "a"]) expect(viewerKeyStep(key, 4)).toBe(0);
  });

  it("arrow keys do nothing with one photo", () => {
    expect(viewerKeyStep("ArrowRight", 1)).toBe(0);
    expect(viewerKeyStep("ArrowLeft", 1)).toBe(0);
  });

  it("a sideways swipe steps: left for the next photo, right for the one before", () => {
    expect(swipeStep(-80, 5, 4)).toBe(1);
    expect(swipeStep(80, -5, 4)).toBe(-1);
  });

  it("a short, mostly vertical or unreadable movement is not a swipe", () => {
    expect(swipeStep(-30, 0, 4)).toBe(0);
    expect(swipeStep(-80, 70, 4)).toBe(0);
    expect(swipeStep(0, 0, 4)).toBe(0);
    expect(swipeStep(Number.NaN, 0, 4)).toBe(0);
    expect(swipeStep(-Infinity, 0, 4)).toBe(0);
    expect(swipeStep(-80, 0, 1)).toBe(0);
  });
});

describe("page scroll lock", () => {
  const fakeDoc = (snapOverflowY: string | null, bodyOverflow = "") => {
    const body = { style: { overflow: bodyOverflow } };
    const snap = snapOverflowY === null ? null : { style: { overflowY: snapOverflowY } };
    return { doc: { body, getElementById: (id: string) => (id === "snap-container" ? snap : null) }, body, snap };
  };

  it("locks the page's scroll container, then puts it back; the body is left alone", () => {
    const { doc, body, snap } = fakeDoc("");
    const unlock = lockPageScroll(doc);
    expect(snap?.style.overflowY).toBe("hidden");
    // The website notice bar hides itself while the body is locked: it must not be.
    expect(body.style.overflow).toBe("");
    unlock();
    expect(snap?.style.overflowY).toBe("");
    expect(body.style.overflow).toBe("");
  });

  it("puts back what was set before, not a default", () => {
    const withContainer = fakeDoc("auto", "clip");
    lockPageScroll(withContainer.doc)();
    expect(withContainer.snap?.style.overflowY).toBe("auto");
    expect(withContainer.body.style.overflow).toBe("clip");
    const bodyOnly = fakeDoc(null, "clip");
    const unlock = lockPageScroll(bodyOnly.doc);
    expect(bodyOnly.body.style.overflow).toBe("hidden");
    unlock();
    expect(bodyOnly.body.style.overflow).toBe("clip");
  });

  it("works on a page without the scroll container, and unlocking twice is harmless", () => {
    const { doc, body } = fakeDoc(null);
    const unlock = lockPageScroll(doc);
    expect(body.style.overflow).toBe("hidden");
    unlock();
    body.style.overflow = "hidden"; // someone else locked it afterwards
    unlock();
    expect(body.style.overflow).toBe("hidden");
  });
});
