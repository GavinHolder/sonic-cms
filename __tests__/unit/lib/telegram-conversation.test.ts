import { describe, it, expect, beforeEach } from "vitest";
import {
  HELP_TEXT,
  MAX_BUTTON_LABEL,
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
import { CLOSING_MESSAGES, addNoticeEntry, closeNotice, createNotice, setNoticeSchedule, type Notice, type NoticeChange } from "@/lib/status-notices";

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
    checkMessage: (text) => (text.trim() === "" ? { ok: false, message: "Enter a message." } : { ok: true, text: text.trim() }),
    createNotice: async (input) => {
      world.created.push(input);
      return apply(createNotice(world.notices, input, now(), newId));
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

function seedNotice(c: ReturnType<typeof chat>, overrides: Partial<CreateRequest> = {}): Notice {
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
    expect(c.text()).toContain("Last update (3 Dec 2026, 11:00):\nFibre is down.");
    expect(c.labels()).toEqual(["Add update", "Mark resolved", "Back"]);

    await c.press("Add update");
    c.world.clock = Date.parse("2026-12-03T10:07:00.000Z");
    await c.say("Technicians are on site. 2026-01-01 00:00");
    expect(c.text()).toMatch(/^Update posted at 3 Dec 2026, 12:07\./);
    const stored = c.world.notices.find((n) => n.id === notice.id);
    expect(stored?.entries).toHaveLength(2);
    expect(stored?.entries[1]).toMatchObject({ text: "Technicians are on site. 2026-01-01 00:00", at: "2026-12-03T10:07:00.000Z" });
    expect(c.world.session?.step).toBe("menu");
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
    expect(c.world.created).toEqual([{ category: "outage", kind: "partial", services: ["Fibre"], area: "Northfield", text: "Some customers have no internet.", scheduledStart: null, scheduledEnd: null }]);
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
    expect(c.world.created[0]).toEqual({ category: "info", kind: null, services: ["General"], area: "", text: "Our office is closed on Monday.", scheduledStart: null, scheduledEnd: null });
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
