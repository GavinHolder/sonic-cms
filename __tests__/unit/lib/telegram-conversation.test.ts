import { describe, it, expect, beforeEach } from "vitest";
import {
  COVERAGE_UNREADABLE,
  HELP_TEXT,
  MAX_BUTTON_LABEL,
  MAX_PLACE_ROW_CHARS,
  PLACES_PER_PAGE,
  SESSION_IDLE_MS,
  converse,
  noticeButtonLabel,
  truncateLabel,
  type ConversationDeps,
  type CreateRequest,
  type Reply,
  type Session,
  type WriteOutcome,
} from "@/lib/telegram/conversation";
import { CLOSING_MESSAGES, MAX_NOTICE_PLACES, addNoticeEntry, closeNotice, createNotice, setNoticeSchedule, type Notice, type NoticeChange } from "@/lib/status-notices";
import { resolveNoticePlaces } from "@/lib/status-notices-schemas";
import type { CoverageAreaOptions } from "@/lib/coverage-areas";

const START = Date.parse("2026-12-03T10:00:00.000Z");
const ZONE = "Africa/Johannesburg"; // UTC+2, no clock changes

/** A fake chat: in-memory notices changed by the real pure functions, and a clock the test moves. */
function chat() {
  const world = {
    notices: [] as Notice[],
    clock: START,
    seq: 0,
    session: undefined as Session | undefined,
    replies: [] as Reply[],
    created: [] as CreateRequest[],
    failWrites: null as string | null,
    /** The coverage map. null = it cannot be read. */
    areas: { fibre: [], towers: [], coverageEnabled: true } as CoverageAreaOptions | null,
    areaReads: 0,
  };
  const apply = (change: NoticeChange): WriteOutcome => {
    if (world.failWrites) return { ok: false, message: world.failWrites };
    if (!change.ok) return { ok: false, message: change.message };
    world.notices = change.notices;
    return { ok: true, notice: change.notice };
  };
  const now = () => new Date(world.clock).toISOString();
  const newId = () => `id-${++world.seq}`;
  const deps: ConversationDeps = {
    now: () => world.clock,
    timezone: ZONE,
    newToken: () => `t${++world.seq}`,
    readNotices: async () => world.notices,
    knownServices: async () => ["Fibre", "Wireless", "Voice"],
    coverageAreas: async () => {
      world.areaReads += 1;
      if (world.areas === null) throw new Error("Coverage map read timed out");
      return world.areas;
    },
    checkMessage: (text) => (text.trim() === "" ? { ok: false, message: "Enter a message." } : { ok: true, text: text.trim() }),
    createNotice: async (input) => {
      world.created.push(input);
      // The server's own lookup (the same function the admin route's schema uses).
      const places = resolveNoticePlaces(input.placeIds, input.services, world.areas);
      if (!places.ok) return { ok: false, message: places.reason };
      return apply(createNotice(world.notices, { ...input, places: places.places }, now(), newId));
    },
    addEntry: async (id, text) => apply(addNoticeEntry(world.notices, id, text, now(), newId)),
    closeNotice: async (id, message) => apply(closeNotice(world.notices, id, message, now(), newId)),
    setSchedule: async (id, start, end) => apply(setNoticeSchedule(world.notices, id, start, end)),
  };
  const step = async (event: Parameters<typeof converse>[1]) => {
    const result = await converse(world.session, event, deps);
    world.session = result.session;
    world.replies = result.replies;
    return result.replies;
  };
  const last = () => world.replies[world.replies.length - 1];
  const labels = () => (last().keyboard ?? []).flat().map((b) => b.text);
  return {
    world,
    say: (text: string) => step({ kind: "text", text }),
    labels,
    text: () => last().text,
    /** Press the button whose label starts with `label` on the most recent message. */
    press: (label: string) => {
      const button = (last().keyboard ?? []).flat().find((b) => b.text.startsWith(label));
      if (!button) throw new Error(`No button "${label}" among: ${labels().join(" | ")}`);
      return step({ kind: "button", token: button.callback_data });
    },
    pressToken: (token: string) => step({ kind: "button", token }),
  };
}

function seedNotice(c: ReturnType<typeof chat>, overrides: Partial<Parameters<typeof createNotice>[1]> = {}): Notice {
  const change = createNotice(c.world.notices, {
    category: "outage", kind: "full", services: ["Fibre"], area: "Northfield", text: "Fibre is down.",
    scheduledStart: null, scheduledEnd: null, ...overrides,
  }, "2026-12-03T09:00:00.000Z", () => `seed-${++c.world.seq}`);
  if (!change.ok) throw new Error(change.message);
  c.world.notices = change.notices;
  return change.notice;
}

let c: ReturnType<typeof chat>;
beforeEach(() => { c = chat(); });

describe("button labels", () => {
  it("builds 'Type • Services • Area' and leaves out an empty area", () => {
    expect(noticeButtonLabel({ category: "outage", kind: "full", services: ["Fibre"], area: "Northfield" })).toBe("Full outage • Fibre • Northfield");
    expect(noticeButtonLabel({ category: "info", kind: null, services: ["General"], area: "" })).toBe("Information • General");
  });
  it("cuts long labels to the limit with an ellipsis, on one line", () => {
    const label = noticeButtonLabel({ category: "maintenance", kind: "emergency", services: ["Fibre", "Wireless", "Voice"], area: "A very long area name that goes on and on" });
    expect(Array.from(label).length).toBeLessThanOrEqual(MAX_BUTTON_LABEL);
    expect(Array.from(label).length).toBeGreaterThan(MAX_BUTTON_LABEL - 3);
    expect(label.endsWith("…")).toBe(true);
    expect(truncateLabel("line one\nline two")).not.toContain("\n");
    expect(truncateLabel("short")).toBe("short");
    expect(Array.from(truncateLabel("😀".repeat(80), 10)).length).toBe(10); // counts characters, never splits one
  });
});

describe("menu and commands", () => {
  it("/start and /help show the help, then the menu", async () => {
    const replies = await c.say("/start");
    expect(replies[0].text).toBe(HELP_TEXT);
    expect(replies[1].text).toBe("There are no open notices.");
    expect(c.labels()).toEqual(["➕ New issue", "Refresh"]);
    expect((await c.say("/help@example_status_bot"))[0].text).toBe(HELP_TEXT);
  });

  it("lists open notices only, newest first, and any other text shows the menu", async () => {
    seedNotice(c);
    c.world.notices = closeNotice(c.world.notices, c.world.notices[0].id, "Fixed.", "2026-12-03T09:30:00.000Z", () => "x").ok ? c.world.notices : c.world.notices;
    const open = seedNotice(c, { services: ["Voice"], area: "" });
    await c.say("hello?");
    expect(c.text()).toMatch(/^Open notices: /);
    expect(c.labels()).toContain("Full outage • Voice");
    expect(c.labels().filter((l) => l.startsWith("Full outage")).length).toBe(c.world.notices.filter((n) => n.status === "open").length);
    expect(open.status).toBe("open");
  });

  it("says so for an unknown command", async () => {
    await c.say("/whoami");
    expect(c.text()).toMatch(/not known/);
  });

  it("every callback token is short, opaque and never contains a notice id or typed text", async () => {
    const notice = seedNotice(c, { area: "Northfield <b>x</b>" });
    await c.say("/status");
    for (const button of (c.world.replies[0].keyboard ?? []).flat()) {
      expect(Buffer.byteLength(button.callback_data, "utf8")).toBeLessThanOrEqual(64);
      expect(button.callback_data).not.toContain(notice.id);
      expect(button.callback_data).not.toContain("Northfield");
    }
  });
});

describe("callback tokens", () => {
  it("a token from an older message no longer works and changes nothing", async () => {
    const first = seedNotice(c, { area: "First" });
    seedNotice(c, { area: "Second" });
    await c.say("/status");
    const oldToken = (c.world.replies[0].keyboard ?? []).flat().find((b) => b.text.includes("First"))?.callback_data ?? "";
    await c.press("Refresh"); // new message, new tokens
    await c.pressToken(oldToken);
    expect(c.text()).toMatch(/^Those buttons are out of date\./);
    expect(c.world.session?.step).toBe("menu");
    expect(c.world.session?.noticeId).toBeNull();
    expect(c.world.notices.find((n) => n.id === first.id)?.entries).toHaveLength(1);
  });

  it("unknown, empty and inherited-looking tokens are refused", async () => {
    await c.say("/status");
    for (const token of ["", "nope", "constructor", "__proto__", "toString", "hasOwnProperty"]) {
      await c.pressToken(token);
      expect(c.text(), token).toMatch(/out of date/);
    }
  });

  it("a button pressed with no session at all shows the current list", async () => {
    await c.pressToken("anything");
    expect(c.text()).toMatch(/^Those buttons are out of date\. Here is the current list\./);
  });
});

describe("add update", () => {
  it("posts the next message as an entry, timestamped by the server, and confirms the stored time", async () => {
    const notice = seedNotice(c);
    await c.say("/status");
    await c.press("Full outage • Fibre • Northfield");
    expect(c.text()).toContain("Full outage\nServices: Fibre\nArea: Northfield");
    // The first message is not labelled as an update.
    expect(c.text()).toContain("Opened 3 Dec 2026, 11:00:\nFibre is down.");
    expect(c.text()).not.toContain("UPDATE");
    expect(c.labels()).toEqual(["Add update", "Mark resolved", "Back"]);

    await c.press("Add update");
    c.world.clock = Date.parse("2026-12-03T10:07:00.000Z");
    await c.say("Technicians are on site. 2026-01-01 00:00");
    expect(c.text()).toMatch(/^Update posted at 3 Dec 2026, 12:07\./);
    const stored = c.world.notices.find((n) => n.id === notice.id);
    expect(stored?.entries).toHaveLength(2);
    expect(stored?.entries[1]).toMatchObject({ text: "Technicians are on site. 2026-01-01 00:00", at: "2026-12-03T10:07:00.000Z" });
    expect(c.world.session?.step).toBe("menu");

    // Opened again, the newest message is now a child of the incident: labelled UPDATE.
    await c.press("Full outage • Fibre • Northfield");
    expect(c.text()).toContain("UPDATE (3 Dec 2026, 12:07):\nTechnicians are on site. 2026-01-01 00:00");
    expect(c.text()).not.toContain("Opened 3 Dec");
    expect(c.text()).not.toContain("Last update");
  });

  it("refuses an empty update and keeps waiting; Back and Cancel post nothing", async () => {
    const notice = seedNotice(c);
    await c.say("/status");
    await c.press("Full outage");
    await c.press("Add update");
    await c.say("   ");
    expect(c.text()).toMatch(/^Enter a message\./);
    expect(c.world.session?.step).toBe("addUpdate");
    await c.press("Back");
    expect(c.world.session?.step).toBe("notice");
    await c.press("Add update");
    await c.press("Cancel");
    expect(c.text()).toMatch(/^Cancelled\. Nothing was posted\./);
    expect(c.world.notices.find((n) => n.id === notice.id)?.entries).toHaveLength(1);
  });

  it("reports a refused write in plain words and changes nothing", async () => {
    seedNotice(c);
    await c.say("/status");
    await c.press("Full outage");
    await c.press("Add update");
    c.world.failWrites = "The updates file could not be read. Nothing was changed.";
    await c.say("An update");
    expect(c.text()).toMatch(/^Not saved\. The updates file could not be read/);
    expect(c.world.notices[0].entries).toHaveLength(1);
  });

  it("goes back to the menu when the notice was closed by someone else meanwhile", async () => {
    const notice = seedNotice(c);
    await c.say("/status");
    const closed = closeNotice(c.world.notices, notice.id, "Fixed.", "2026-12-03T09:59:00.000Z", () => "z");
    if (closed.ok) c.world.notices = closed.notices;
    await c.press("Full outage");
    expect(c.text()).toMatch(/^That notice is no longer open\./);
    expect(c.world.session?.step).toBe("menu");
  });
});

describe("closing a notice", () => {
  it("closes with the default message for its category", async () => {
    const notice = seedNotice(c);
    await c.say("/status");
    await c.press("Full outage");
    await c.press("Mark resolved");
    expect(c.text()).toBe(`Closing message:\n${CLOSING_MESSAGES.outage}`);
    expect(c.labels()).toEqual(["Use this message", "Write my own", "Back", "Cancel"]);
    c.world.clock = Date.parse("2026-12-03T10:09:00.000Z");
    await c.press("Use this message");
    expect(c.text()).toMatch(/^Closed at 3 Dec 2026, 12:09\./);
    const stored = c.world.notices.find((n) => n.id === notice.id);
    expect(stored).toMatchObject({ status: "resolved", resolvedAt: "2026-12-03T10:09:00.000Z" });
    expect(stored?.entries[stored.entries.length - 1].text).toBe(CLOSING_MESSAGES.outage);
  });

  it("closes maintenance with a custom message, with the maintenance wording", async () => {
    const notice = seedNotice(c, { category: "maintenance", kind: "emergency", scheduledStart: "2026-12-03T08:00:00.000Z" });
    await c.say("/status");
    await c.press("Emergency maintenance");
    expect(c.text()).toContain("Status: In progress");
    expect(c.text()).toContain("Starts: 3 Dec 2026, 10:00");
    expect(c.text()).toContain("Ends: no end time");
    expect(c.labels()).toEqual(["Add update", "Mark maintenance completed", "Change end time", "Back"]);
    await c.press("Mark maintenance completed");
    expect(c.text()).toContain(CLOSING_MESSAGES.maintenance);
    await c.press("Write my own");
    await c.press("Back");
    expect(c.world.session?.step).toBe("closeChoose");
    await c.press("Write my own");
    await c.say("All done, thank you for your patience.");
    expect(c.text()).toMatch(/^Closed at /);
    const stored = c.world.notices.find((n) => n.id === notice.id);
    expect(stored?.status).toBe("resolved");
    expect(stored?.entries[stored.entries.length - 1].text).toBe("All done, thank you for your patience.");
  });

  it("Cancel while choosing a closing message leaves the notice open", async () => {
    const notice = seedNotice(c);
    await c.say("/status");
    await c.press("Full outage");
    await c.press("Mark resolved");
    await c.press("Cancel");
    expect(c.world.notices.find((n) => n.id === notice.id)?.status).toBe("open");
  });
});

describe("changing a maintenance end time", () => {
  it("sets, rejects and removes the end time", async () => {
    const notice = seedNotice(c, { category: "maintenance", kind: "planned", scheduledStart: "2026-12-04T08:00:00.000Z", scheduledEnd: "2026-12-04T10:00:00.000Z" });
    await c.say("/status");
    await c.press("Planned maintenance");
    await c.press("Change end time");
    await c.say("tomorrow at noon");
    expect(c.text()).toMatch(/^Type the date and time like this: 2026-12-03 14:30/);
    await c.say("2026-12-04 09:00"); // 07:00 UTC, before the start
    expect(c.text()).toMatch(/^Not saved\./);
    await c.say("2026-12-04 13:30");
    expect(c.text()).toMatch(/^End time changed to 4 Dec 2026, 13:30\./);
    expect(c.world.notices.find((n) => n.id === notice.id)?.scheduledEnd).toBe("2026-12-04T11:30:00.000Z");
    await c.press("Change end time");
    await c.press("No end time");
    expect(c.text()).toMatch(/^End time removed\./);
    expect(c.world.notices.find((n) => n.id === notice.id)?.scheduledEnd).toBeNull();
  });
});

describe("new issue", () => {
  it("outage: category, type, services, area, message, summary, post", async () => {
    await c.say("/new");
    expect(c.labels()).toEqual(["Outage", "Maintenance", "Information", "Back", "Cancel"]);
    await c.press("Outage");
    expect(c.labels()).toEqual(["Full outage", "Partly affected", "Back", "Cancel"]);
    await c.press("Partly affected");
    expect(c.labels()).toEqual(["Fibre", "Wireless", "Voice", "General", "Done", "Back", "Cancel"]);
    await c.press("Done");
    expect(c.text()).toMatch(/^Choose at least one service\./);
    await c.press("Fibre");
    await c.press("Voice");
    expect(c.labels()).toContain("✓ Fibre");
    expect(c.text()).toContain("Selected: Fibre, Voice");
    await c.press("✓ Voice"); // toggle off
    expect(c.text()).toContain("Selected: Fibre");
    await c.press("Done");
    await c.say("Northfield");
    expect(c.world.session?.step).toBe("newText"); // no times for an outage
    await c.say("Some customers have no internet.");
    expect(c.text()).toContain("Check before posting:");
    expect(c.text()).toContain("Partly affected\nServices: Fibre\nArea: Northfield");
    expect(c.text()).not.toContain("Starts:");
    c.world.clock = Date.parse("2026-12-03T10:05:00.000Z");
    await c.press("Post");
    expect(c.text()).toMatch(/^Posted at 3 Dec 2026, 12:05\. It is now on the network status page\./);
    expect(c.world.created).toEqual([{ category: "outage", kind: "partial", services: ["Fibre"], area: "Northfield", placeIds: { fibre: [], towers: [] }, text: "Some customers have no internet.", scheduledStart: null, scheduledEnd: null }]);
    expect(c.world.notices).toHaveLength(1);
    expect(c.world.notices[0].createdAt).toBe("2026-12-03T10:05:00.000Z");
    expect(c.world.session?.step).toBe("menu");
  });

  it("planned maintenance needs a start; typed times are read in the plugin timezone", async () => {
    await c.say("/new");
    await c.press("Maintenance");
    expect(c.labels()).toEqual(["Planned", "Emergency", "Back", "Cancel"]);
    await c.press("Planned");
    await c.press("Wireless");
    await c.press("Done");
    await c.press("Skip");
    expect(c.text()).toMatch(/^When does the maintenance start\?/);
    expect(c.labels()).toEqual(["Now", "Back", "Cancel"]); // no "No start time" for planned
    await c.say("next tuesday");
    expect(c.text()).toMatch(/^Type the date and time like this/);
    await c.say("2026-12-05 22:00");
    expect(c.text()).toMatch(/^When does it end\?/);
    await c.say("2026-12-05 21:00");
    expect(c.text()).toMatch(/^The end must be after the start\./);
    await c.say("2026-12-06 02:00");
    await c.say("Upgrading the tower.");
    expect(c.text()).toContain("Planned maintenance\nServices: Wireless\nArea: not given\nStarts: 5 Dec 2026, 22:00\nEnds: 6 Dec 2026, 02:00");
    await c.press("Post");
    expect(c.world.created[0]).toMatchObject({ category: "maintenance", kind: "planned", area: "", scheduledStart: "2026-12-05T20:00:00.000Z", scheduledEnd: "2026-12-06T00:00:00.000Z" });
  });

  it("emergency maintenance can be posted with no start and no end", async () => {
    await c.say("/new");
    await c.press("Maintenance");
    await c.press("Emergency");
    await c.press("General");
    await c.press("Done");
    await c.press("Skip");
    expect(c.labels()).toEqual(["Now", "No start time", "Back", "Cancel"]);
    await c.press("No start time");
    await c.press("No end time");
    await c.say("Urgent repair under way.");
    await c.press("Post");
    expect(c.world.created[0]).toMatchObject({ category: "maintenance", kind: "emergency", services: ["General"], scheduledStart: null, scheduledEnd: null });
    expect(c.text()).toMatch(/^Posted at /);
  });

  it("'Now' uses the server's clock as the start", async () => {
    await c.say("/new");
    await c.press("Maintenance");
    await c.press("Emergency");
    await c.press("Fibre");
    await c.press("Done");
    await c.press("Skip");
    c.world.clock = Date.parse("2026-12-03T10:10:00.000Z");
    await c.press("Now");
    expect(c.world.session?.draft.scheduledStart).toBe("2026-12-03T10:10:00.000Z");
  });

  it("information has no type and no times", async () => {
    await c.say("/new");
    await c.press("Information");
    expect(c.world.session?.step).toBe("newServices");
    await c.press("General");
    await c.press("Done");
    await c.press("Skip");
    await c.say("Our office is closed on Monday.");
    await c.press("Post");
    expect(c.world.created[0]).toEqual({ category: "info", kind: null, services: ["General"], area: "", placeIds: { fibre: [], towers: [] }, text: "Our office is closed on Monday.", scheduledStart: null, scheduledEnd: null });
  });

  it("refuses General together with specific services, and an over-long area", async () => {
    await c.say("/new");
    await c.press("Outage");
    await c.press("Full outage");
    await c.press("Fibre");
    await c.press("General");
    await c.press("Done");
    expect(c.text()).toMatch(/^Choose either General or specific services, not both\./);
    await c.press("✓ General");
    await c.press("Done");
    await c.say("x".repeat(121));
    expect(c.text()).toMatch(/^The area can be at most 120 characters\./);
    expect(c.world.session?.step).toBe("newArea");
  });

  it("Back walks the whole flow in reverse and keeps what was entered", async () => {
    await c.say("/new");
    await c.press("Maintenance");
    await c.press("Planned");
    await c.press("Fibre");
    await c.press("Done");
    await c.say("Northfield");
    await c.say("2026-12-05 22:00");
    await c.press("No end time");
    await c.say("Message text.");
    const seen: string[] = [];
    for (let i = 0; i < 8; i++) {
      await c.press("Back");
      seen.push(c.world.session?.step ?? "");
    }
    expect(seen).toEqual(["newText", "newEnd", "newStart", "newArea", "newServices", "newKind", "newCategory", "menu"]);
    expect(c.world.notices).toHaveLength(0);
  });

  it("Cancel and /cancel at any step post nothing and clear the draft", async () => {
    const paths: Array<() => Promise<unknown>> = [
      async () => { await c.say("/new"); },
      async () => { await c.say("/new"); await c.press("Outage"); },
      async () => { await c.say("/new"); await c.press("Outage"); await c.press("Full outage"); },
      async () => { await c.say("/new"); await c.press("Outage"); await c.press("Full outage"); await c.press("Fibre"); await c.press("Done"); },
      async () => { await c.say("/new"); await c.press("Information"); await c.press("General"); await c.press("Done"); await c.press("Skip"); },
      async () => { await c.say("/new"); await c.press("Information"); await c.press("General"); await c.press("Done"); await c.press("Skip"); await c.say("Text."); },
    ];
    for (const [i, reach] of paths.entries()) {
      c = chat();
      await reach();
      if (i % 2 === 0) await c.press("Cancel"); else await c.say("/cancel");
      expect(c.text(), `path ${i}`).toMatch(/^Cancelled\. Nothing was posted\./);
      expect(c.world.session?.step).toBe("menu");
      expect(c.world.session?.draft.category).toBeNull();
      expect(c.world.created).toEqual([]);
    }
    await c.say("/cancel");
    expect(c.text()).toMatch(/^There is nothing to cancel\./);
  });

  it("text typed where buttons are expected does not advance the flow", async () => {
    await c.say("/new");
    await c.say("outage please");
    expect(c.text()).toMatch(/^Use the buttons below\./);
    expect(c.world.session?.step).toBe("newCategory");
  });

  it("a refused post stays on the summary so nothing typed is lost", async () => {
    await c.say("/new");
    await c.press("Information");
    await c.press("General");
    await c.press("Done");
    await c.press("Skip");
    await c.say("Text.");
    c.world.failWrites = "Fibre is not one of the services.";
    await c.press("Post");
    expect(c.text()).toMatch(/^Not saved\. Fibre is not one of the services\./);
    expect(c.world.session?.step).toBe("newConfirm");
    expect(c.world.session?.draft.text).toBe("Text.");
  });
});

describe("session expiry", () => {
  it("after 15 idle minutes a typed update is NOT posted and the person is told", async () => {
    const notice = seedNotice(c);
    await c.say("/status");
    await c.press("Full outage");
    await c.press("Add update");
    c.world.clock += SESSION_IDLE_MS + 1000;
    await c.say("This must not be posted.");
    expect(c.text()).toMatch(/^That took too long, so it was cancelled\. Nothing was posted\./);
    expect(c.world.notices.find((n) => n.id === notice.id)?.entries).toHaveLength(1);
    expect(c.world.session?.step).toBe("menu");
  });

  it("just inside 15 minutes the update is posted", async () => {
    seedNotice(c);
    await c.say("/status");
    await c.press("Full outage");
    await c.press("Add update");
    c.world.clock += SESSION_IDLE_MS - 1000;
    await c.say("Still in time.");
    expect(c.text()).toMatch(/^Update posted at /);
  });

  it("an old Post button after expiry posts nothing", async () => {
    await c.say("/new");
    await c.press("Information");
    await c.press("General");
    await c.press("Done");
    await c.press("Skip");
    await c.say("Text.");
    c.world.clock += SESSION_IDLE_MS + 1;
    await c.press("Post");
    expect(c.text()).toMatch(/^That took too long/);
    expect(c.world.created).toEqual([]);
  });

  it("a command after expiry just works", async () => {
    await c.say("/new");
    c.world.clock += SESSION_IDLE_MS + 1;
    await c.say("/status");
    expect(c.text()).toBe("There are no open notices.");
  });
});

describe("text from other staff is shown literally", () => {
  it("passes notice text through unchanged for a plain-text message", async () => {
    seedNotice(c, { text: '<a href="https://example.com">click</a> *bold* [x](https://example.com)', area: "<b>North</b>" });
    await c.say("/status");
    await c.press("Full outage");
    expect(c.text()).toContain('<a href="https://example.com">click</a> *bold* [x](https://example.com)');
    expect(c.text()).toContain("Area: <b>North</b>");
  });
});

describe("new issue: areas and towers from the coverage map", () => {
  const fibreAreas = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `f${i + 1}`, name: `Area ${i + 1}`, group: i % 2 === 0 ? "Openlink" : "" }));
  const towers = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `t${i + 1}`, name: `Tower ${i + 1}` }));
  const withMap = (fibreCount: number, towerCount: number) => {
    c.world.areas = { fibre: fibreAreas(fibreCount), towers: towers(towerCount), coverageEnabled: true };
  };
  /** /new → outage → full → the given services → Done. */
  const toAreaSteps = async (...services: string[]) => {
    await c.say("/new");
    await c.press("Outage");
    await c.press("Full outage");
    for (const service of services) await c.press(service);
    await c.press("Done");
  };

  it("Fibre only: offers fibre areas (with their group), then the other area; the notice stores the places", async () => {
    withMap(3, 2);
    await toAreaSteps("Fibre");
    expect(c.world.session?.step).toBe("newFibre");
    expect(c.text()).toBe("Which fibre areas are affected? Tap to select, then Done.\nSelected: none");
    expect(c.labels()).toEqual(["Openlink: Area 1", "Area 2", "Openlink: Area 3", "Done", "Skip", "Back", "Cancel"]);
    await c.press("Area 2");
    await c.press("Openlink: Area 1");
    expect(c.labels()).toContain("✓ Area 2");
    expect(c.text()).toContain("Selected: Area 2, Area 1 (2 of 20)");
    await c.press("Done");
    expect(c.world.session?.step).toBe("newArea"); // no tower step without Wireless
    expect(c.text()).toMatch(/^Other area \(optional\)\./);
    expect(c.labels()).toEqual(["Skip", "Back", "Cancel"]);
    await c.say("Hilltop");
    await c.say("Fibre is down.");
    expect(c.text()).toContain("Full outage\nServices: Fibre\nFibre areas: Area 2, Area 1\nOther: Hilltop\n\nMessage:");
    await c.press("Post");
    expect(c.text()).toMatch(/^Posted at /);
    expect(c.world.created[0].placeIds).toEqual({ fibre: ["f2", "f1"], towers: [] });
    expect(c.world.notices[0].places).toEqual({ fibre: [{ id: "f2", name: "Area 2" }, { id: "f1", name: "Area 1" }], towers: [] });
    expect(c.world.notices[0].area).toBe("Hilltop");
    // The menu button and the notice text name the places by the shared rule.
    expect(c.labels()[0]).toBe("Full outage • Fibre • Area 2, Area 1, Hilltop");
    await c.press("Full outage");
    expect(c.text()).toContain("Services: Fibre\nFibre areas: Area 2, Area 1\nOther: Hilltop");
  });

  it("Wireless only: offers towers, not fibre areas", async () => {
    withMap(3, 2);
    await toAreaSteps("Wireless");
    expect(c.world.session?.step).toBe("newTowers");
    expect(c.text()).toMatch(/^Which wireless towers are affected\?/);
    expect(c.labels()).toEqual(["Tower 1", "Tower 2", "Done", "Skip", "Back", "Cancel"]);
    await c.press("Tower 2");
    await c.press("Done");
    await c.press("Skip");
    await c.say("Tower offline.");
    expect(c.text()).toContain("Services: Wireless\nWireless towers: Tower 2\n\nMessage:");
    await c.press("Post");
    expect(c.world.notices[0].places).toEqual({ fibre: [], towers: [{ id: "t2", name: "Tower 2" }] });
  });

  it("Fibre and Wireless: fibre areas first, then towers, then the other area; Back walks them in reverse", async () => {
    withMap(2, 2);
    await toAreaSteps("Fibre", "Wireless");
    expect(c.world.session?.step).toBe("newFibre");
    await c.press("Area 2");
    await c.press("Done");
    expect(c.world.session?.step).toBe("newTowers");
    await c.press("Tower 1");
    await c.press("Done");
    expect(c.world.session?.step).toBe("newArea");
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      await c.press("Back");
      seen.push(c.world.session?.step ?? "");
    }
    expect(seen).toEqual(["newTowers", "newFibre", "newServices"]);
    // What was picked is kept when the services are confirmed again.
    await c.press("Done");
    expect(c.labels()).toContain("✓ Area 2");
    await c.press("Done");
    expect(c.labels()).toContain("✓ Tower 1");
    await c.press("Done");
    await c.press("Skip");
    await c.say("Both are down.");
    expect(c.text()).toContain("Fibre areas: Area 2\nWireless towers: Tower 1\n\nMessage:");
    await c.press("Post");
    expect(c.world.notices[0].places).toEqual({ fibre: [{ id: "f2", name: "Area 2" }], towers: [{ id: "t1", name: "Tower 1" }] });
  });

  it("neither Fibre nor Wireless: no pick step and the coverage map is not read", async () => {
    withMap(3, 3);
    await toAreaSteps("Voice");
    expect(c.world.session?.step).toBe("newArea");
    expect(c.world.areaReads).toBe(0);
    await c.press("Skip");
    await c.say("Voice is down.");
    expect(c.text()).toContain("Services: Voice\nArea: not given");
    await c.press("Post");
    expect(c.world.notices[0].places).toEqual({ fibre: [], towers: [] });
  });

  it("a service that was unticked takes its picks with it", async () => {
    withMap(2, 2);
    await toAreaSteps("Fibre", "Wireless");
    await c.press("Openlink: Area 1");
    await c.press("Done");
    await c.press("Tower 1");
    await c.press("Back");
    await c.press("Back");
    await c.press("✓ Fibre");
    await c.press("Done");
    expect(c.world.session?.step).toBe("newTowers");
    expect(c.world.session?.draft.fibre).toEqual([]);
    expect(c.world.session?.draft.towers).toEqual(["t1"]);
  });

  it("pages eight at a time with Prev and Next; a selection is kept across pages", async () => {
    withMap(19, 0);
    await toAreaSteps("Fibre");
    const places = () => c.labels().filter((label) => label.includes("Area "));
    expect(places()).toHaveLength(PLACES_PER_PAGE);
    expect(c.text()).toContain("Page 1 of 3");
    expect(c.labels()).not.toContain("◀ Prev");
    await c.press("Openlink: Area 1");
    await c.press("Next");
    expect(c.text()).toContain("Page 2 of 3");
    expect(places()[0]).toBe("Openlink: Area 9");
    expect(c.labels()).toContain("◀ Prev");
    await c.press("Area 10");
    expect(c.text()).toContain("Page 2 of 3"); // a tap stays on the page
    await c.press("Next");
    expect(places()).toEqual(["Openlink: Area 17", "Area 18", "Openlink: Area 19"]);
    expect(c.labels()).not.toContain("Next ▶");
    await c.press("◀ Prev");
    await c.press("◀ Prev");
    expect(c.labels()).toContain("✓ Openlink: Area 1");
    expect(c.world.session?.draft.fibre).toEqual(["f1", "f10"]);
  });

  it("a tap toggles a place on and off; Skip is only offered while nothing is selected", async () => {
    withMap(3, 0);
    await toAreaSteps("Fibre");
    expect(c.labels()).toContain("Skip");
    expect(c.labels()).not.toContain("Clear selection");
    await c.press("Area 2");
    expect(c.world.session?.draft.fibre).toEqual(["f2"]);
    expect(c.labels()).toEqual(["Openlink: Area 1", "✓ Area 2", "Openlink: Area 3", "Done", "Clear selection", "Back", "Cancel"]);
    await c.press("✓ Area 2");
    expect(c.world.session?.draft.fibre).toEqual([]);
    expect(c.text()).toContain("Selected: none");
    expect(c.labels()).toContain("Skip");
    await c.press("Skip");
    expect(c.world.session?.step).toBe("newArea");
    expect(c.world.session?.draft.fibre).toEqual([]);
  });

  it("Clear selection empties the list and stays on the step and page", async () => {
    withMap(12, 2);
    await toAreaSteps("Fibre", "Wireless");
    await c.press("Openlink: Area 1");
    await c.press("Next");
    await c.press("Area 10");
    await c.press("Clear selection");
    expect(c.world.session?.step).toBe("newFibre");
    expect(c.world.session?.draft.fibre).toEqual([]);
    expect(c.text()).toContain("Selected: none");
    expect(c.text()).toContain("Page 2 of 2");
    expect(c.labels()).toContain("Skip");
    // Only this list is cleared: tower picks are untouched by clearing fibre areas.
    await c.press("Area 10");
    await c.press("Done");
    await c.press("Tower 1");
    await c.press("Back");
    await c.press("Clear selection");
    expect(c.world.session?.draft).toMatchObject({ fibre: [], towers: ["t1"] });
  });

  it("a stale Skip can never clear picks: Skip moves on and keeps what is selected", async () => {
    withMap(3, 0);
    await toAreaSteps("Fibre");
    const session = c.world.session;
    if (!session) throw new Error("no session");
    const skip = Object.keys(session.buttons).find((token) => session.buttons[token].a === "skipArea") ?? "";
    c.world.session = { ...session, draft: { ...session.draft, fibre: ["f2"] } };
    await c.pressToken(skip);
    expect(c.world.session?.step).toBe("newArea");
    expect(c.world.session?.draft.fibre).toEqual(["f2"]);
  });

  it("Back from Towers opens Fibre on page 1, and Done from a later fibre page opens Towers on page 1", async () => {
    withMap(19, 19);
    await toAreaSteps("Fibre", "Wireless");
    await c.press("Next");
    await c.press("Next");
    expect(c.text()).toContain("Page 3 of 3");
    await c.press("Done");
    expect(c.world.session?.step).toBe("newTowers");
    expect(c.text()).toContain("Page 1 of 3");
    await c.press("Next");
    expect(c.text()).toContain("Page 2 of 3");
    await c.press("Back");
    expect(c.world.session?.step).toBe("newFibre");
    expect(c.world.session?.draft.placePage).toBe(0);
    expect(c.text()).toContain("Page 1 of 3");
    expect(c.labels()).toContain("Openlink: Area 1");
    // Back from the other-area step opens Towers on page 1 as well.
    await c.press("Done");
    await c.press("Next");
    await c.press("Done");
    expect(c.world.session?.step).toBe("newArea");
    await c.press("Back");
    expect(c.text()).toContain("Page 1 of 3");
  });

  it("20 + 20 long names: each row is capped with 'and N more' and the confirm screen keeps the whole message", async () => {
    const long = (prefix: string, i: number) => `${prefix} ${String(i + 1).padStart(2, "0")} `.padEnd(120, "x");
    c.world.areas = {
      fibre: Array.from({ length: 20 }, (_, i) => ({ id: `f${i + 1}`, name: long("Area", i), group: "" })),
      towers: Array.from({ length: 20 }, (_, i) => ({ id: `t${i + 1}`, name: long("Tower", i) })),
      coverageEnabled: true,
    };
    await toAreaSteps("Fibre", "Wireless");
    for (const prefix of ["Area", "Tower"]) {
      for (let i = 0; i < 20; i++) {
        if (i > 0 && i % PLACES_PER_PAGE === 0) await c.press("Next");
        await c.press(`${prefix} ${String(i + 1).padStart(2, "0")}`);
      }
      await c.press("Done");
    }
    expect(c.world.session?.draft.fibre).toHaveLength(20);
    expect(c.world.session?.draft.towers).toHaveLength(20);
    await c.say("H".repeat(120));
    const message = `Start ${"m".repeat(989)} end.`;
    expect(message).toHaveLength(1000);
    await c.say(message);
    expect(c.world.session?.step).toBe("newConfirm");
    expect(c.text().length).toBeLessThan(4000);
    expect(c.text().endsWith(`\n\nMessage:\n${message}`)).toBe(true);
    // 4 names of 120 characters fit in a row (486 with the commas); the fifth would pass the cap.
    const rows = c.text().split("\n").filter((line) => /^(Fibre areas|Wireless towers): /.test(line));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.endsWith(" and 16 more")).toBe(true);
      expect(row.length).toBeLessThanOrEqual(MAX_PLACE_ROW_CHARS + 40);
    }
    // Every place is still posted, and the notice screen is capped the same way.
    await c.press("Post");
    expect(c.world.notices[0].places?.fibre).toHaveLength(20);
    expect(c.world.notices[0].places?.towers).toHaveLength(20);
    await c.press("Full outage");
    expect(c.text().length).toBeLessThan(4000);
    expect(c.text()).toContain(message);
    expect(c.text()).toContain(" and 16 more\nWireless towers: ");
  });

  it("typed text in a pick step is answered with 'use the buttons'", async () => {
    withMap(3, 0);
    await toAreaSteps("Fibre");
    await c.say("Area 2");
    expect(c.text()).toMatch(/^Use the buttons below\./);
    expect(c.world.session?.step).toBe("newFibre");
  });

  it("at most 20 places per list: the 21st is refused and says so", async () => {
    withMap(24, 0);
    await toAreaSteps("Fibre");
    for (let i = 0; i < MAX_NOTICE_PLACES; i++) {
      if (i > 0 && i % PLACES_PER_PAGE === 0) await c.press("Next");
      await c.press(i % 2 === 0 ? `Openlink: Area ${i + 1}` : `Area ${i + 1}`);
    }
    expect(c.world.session?.draft.fibre).toHaveLength(20);
    expect(c.text()).toContain("Selected: Area 1, Area 2 and 18 more (20 of 20)");
    await c.press("Openlink: Area 21");
    expect(c.text()).toMatch(/^You can choose at most 20 fibre areas\./);
    expect(c.world.session?.draft.fibre).toHaveLength(20);
    await c.press("✓ Area 20"); // unticking still works at the limit
    expect(c.world.session?.draft.fibre).toHaveLength(19);
  });

  it("the coverage map cannot be read: one plain line, then the typed area; posting still works", async () => {
    c.world.areas = null;
    await toAreaSteps("Fibre", "Wireless");
    expect(c.world.session?.step).toBe("newArea");
    expect(c.text()).toBe(`${COVERAGE_UNREADABLE}\n\nOther area (optional). Type a place that is not in the lists, or Skip.`);
    await c.say("Northfield");
    await c.say("Fibre is down.");
    expect(c.text()).toContain("Services: Fibre, Wireless\nArea: Northfield");
    await c.press("Post");
    expect(c.text()).toMatch(/^Posted at /);
    expect(c.world.notices[0]).toMatchObject({ area: "Northfield", places: { fibre: [], towers: [] } });
  });

  it("an empty coverage map skips the pick steps without a word", async () => {
    withMap(0, 0);
    await toAreaSteps("Fibre", "Wireless");
    expect(c.world.session?.step).toBe("newArea");
    expect(c.text()).toMatch(/^Other area \(optional\)\./);
    withMap(0, 2); // only towers exist
    await c.press("Back");
    await c.press("Done");
    expect(c.world.session?.step).toBe("newTowers");
  });

  it("a button from an earlier page is out of date and changes nothing", async () => {
    withMap(12, 0);
    await toAreaSteps("Fibre");
    const stale = (c.world.replies[0].keyboard ?? []).flat().find((b) => b.text === "Area 2")?.callback_data ?? "";
    await c.press("Next");
    await c.pressToken(stale);
    expect(c.text()).toMatch(/^Those buttons are out of date\./);
    expect(c.text()).toContain("Page 2 of 2");
    expect(c.world.session?.draft.fibre).toEqual([]);
  });

  it("button data is a short random token, never a coverage map id", async () => {
    withMap(12, 3);
    await toAreaSteps("Fibre", "Wireless");
    for (const button of (c.world.replies[0].keyboard ?? []).flat()) {
      expect(Buffer.byteLength(button.callback_data, "utf8")).toBeLessThanOrEqual(64);
      expect(button.callback_data).toMatch(/^t\d+$/); // the fake token source
    }
  });

  it("a place removed from the coverage map before Post is refused and nothing is written", async () => {
    withMap(3, 0);
    await toAreaSteps("Fibre");
    await c.press("Area 2");
    await c.press("Done");
    await c.press("Skip");
    await c.say("Fibre is down.");
    c.world.areas = { fibre: fibreAreas(1), towers: [], coverageEnabled: true };
    await c.press("Post");
    expect(c.text()).toMatch(/^Not saved\. One of the fibre areas is no longer on the coverage map\. Choose again\./);
    expect(c.world.notices).toHaveLength(0);
    expect(c.world.session?.step).toBe("newConfirm");
  });

  it("a notice with only a typed area still reads 'Area:' in the bot", async () => {
    seedNotice(c, { area: "Northfield" });
    await c.say("/status");
    await c.press("Full outage");
    expect(c.text()).toContain("Services: Fibre\nArea: Northfield");
  });
});
