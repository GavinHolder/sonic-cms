import { describe, it, expect } from "vitest";
import {
  PHOTO_UNAVAILABLE,
  focusBackTarget,
  imageBroken,
  openPhotoLabel,
  photoAlt,
  photoCounter,
  photosDueRetry,
  swipeStep,
  touchGestureEnd,
  touchGestureStart,
  threadRowMedia,
  viewerAnnouncement,
  viewerKeyStep,
  viewerReduce,
  viewerSync,
  visiblePhotos,
  withFailedPhoto,
  withoutFailedPhotos,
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

describe("review fixes", () => {
  it("words a failed photo neutrally: a removal and a network error look the same", () => {
    expect(PHOTO_UNAVAILABLE).toBe("This photo could not be loaded.");
  });

  describe("one automatic retry per failed photo", () => {
    it("is due for a failed photo that was not retried yet, in a stable order", () => {
      expect(photosDueRetry(new Set(["b", "a"]), new Set())).toEqual(["b", "a"]);
      expect(photosDueRetry(new Set(["a", "b"]), new Set(["a"]))).toEqual(["b"]);
    });

    it("is never due twice, and never for a photo that did not fail", () => {
      expect(photosDueRetry(new Set(["a"]), new Set(["a"]))).toEqual([]);
      expect(photosDueRetry(new Set(), new Set(["a"]))).toEqual([]);
    });

    it("clears the failed mark of the photos being retried, without changing the set it was given", () => {
      const before: ReadonlySet<string> = new Set(["a", "b", "c"]);
      expect([...withoutFailedPhotos(before, ["a", "c"])]).toEqual(["b"]);
      expect([...before]).toEqual(["a", "b", "c"]);
      expect(withoutFailedPhotos(before, [])).toBe(before);
      expect(withoutFailedPhotos(before, ["zz"])).toBe(before);
    });

    it("a photo that fails again after its retry stays hidden", () => {
      const retried = new Set<string>();
      let failed = withFailedPhoto(new Set(), "a");
      const due = photosDueRetry(failed, retried);
      due.forEach((id) => retried.add(id));
      failed = withoutFailedPhotos(failed, due);
      expect(visiblePhotos([{ id: "a" }], failed)).toHaveLength(1);
      failed = withFailedPhoto(failed, "a");
      expect(photosDueRetry(failed, retried)).toEqual([]);
      expect(visiblePhotos([{ id: "a" }], failed)).toEqual([]);
    });
  });

  describe("touch gestures in the viewer", () => {
    const one = (x: number, y: number) => [{ clientX: x, clientY: y }];
    const two = [{ clientX: 10, clientY: 10 }, { clientX: 200, clientY: 200 }];

    it("one finger moving sideways steps when it lifts", () => {
      const gesture = touchGestureStart(null, one(200, 100));
      expect(touchGestureEnd(gesture, 0, { clientX: 100, clientY: 104 }, 4)).toEqual({ gesture: null, step: 1 });
      expect(touchGestureEnd(touchGestureStart(null, one(100, 100)), 0, { clientX: 200, clientY: 100 }, 4)).toEqual({ gesture: null, step: -1 });
    });

    it("a second finger at any point makes it a zoom, never a step", () => {
      // The second finger lands after the first.
      const pinch = touchGestureStart(touchGestureStart(null, one(200, 100)), two);
      // One finger lifts: the gesture is still going, and still not a swipe.
      const still = touchGestureEnd(pinch, 1, { clientX: 20, clientY: 100 }, 4);
      expect(still.step).toBe(0);
      expect(still.gesture).not.toBeNull();
      // The last finger lifts far to the left: no step.
      expect(touchGestureEnd(still.gesture, 0, { clientX: 20, clientY: 100 }, 4)).toEqual({ gesture: null, step: 0 });
      // Both fingers land at once.
      expect(touchGestureEnd(touchGestureStart(null, two), 0, { clientX: -500, clientY: 10 }, 4)).toEqual({ gesture: null, step: 0 });
    });

    it("the next one-finger gesture after a zoom is a swipe again", () => {
      const ended = touchGestureEnd(touchGestureStart(null, two), 0, { clientX: 0, clientY: 0 }, 4);
      expect(touchGestureEnd(touchGestureStart(ended.gesture, one(200, 100)), 0, { clientX: 100, clientY: 100 }, 4).step).toBe(1);
    });

    it("an end with no start, or no end point, is nothing", () => {
      expect(touchGestureEnd(null, 0, { clientX: 0, clientY: 0 }, 4)).toEqual({ gesture: null, step: 0 });
      expect(touchGestureEnd(touchGestureStart(null, one(200, 100)), 0, undefined, 4)).toEqual({ gesture: null, step: 0 });
      expect(touchGestureStart(null, [])).toBeNull();
    });
  });

  describe("where focus goes when the viewer goes away", () => {
    const on = { isConnected: true };
    const off = { isConnected: false };

    it("back to the tile that opened it while that is on the page", () => {
      expect(focusBackTarget(on, on)).toBe(on);
    });

    it("to the first tile when the opener is gone, and nowhere when both are", () => {
      const first = { isConnected: true };
      expect(focusBackTarget(off, first)).toBe(first);
      expect(focusBackTarget(undefined, first)).toBe(first);
      expect(focusBackTarget(off, off)).toBeNull();
      expect(focusBackTarget(undefined, undefined)).toBeNull();
    });
  });
});
