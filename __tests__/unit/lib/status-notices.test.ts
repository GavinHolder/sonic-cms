import { describe, it, expect } from "vitest";
import {
  CLOSING_MESSAGES,
  MAX_PUBLIC_RESOLVED,
  NoticeStoreError,
  capNotices,
  parseStoredNoticesStrict,
  MAX_ENTRIES_PER_NOTICE,
  MAX_NOTICES,
  MAX_NOTICE_AREA,
  MAX_NOTICE_TEXT,
  addNoticeEntry,
  checkNoticeServices,
  cleanLine,
  cleanMessage,
  closeNotice,
  createNotice,
  deleteNotice,
  editNoticeEntry,
  maintenancePhase,
  noticeEndedAt,
  noticeLevel,
  noticeThread,
  noticeTypeLabel,
  parseStoredNotices,
  reopenNotice,
  sanitisePublicNotices,
  setNoticeSchedule,
  toPublicNotices,
  type Notice,
} from "@/lib/status-notices";
import { createNoticeSchema, entryTextSchema, noticePatchSchema } from "@/lib/status-notices-schemas";

const NOW = "2026-12-03T10:00:00.000Z";
const KNOWN = ["Core", "Fibre", "Wireless", "Voice"];
const LS = String.fromCharCode(0x2028);
const NUL = String.fromCharCode(0);
const ESC = String.fromCharCode(27);
const HOUR = 60 * 60 * 1000;

function ids() {
  let n = 0;
  return () => `id-${++n}`;
}

function make(overrides: Partial<Notice> = {}): Notice {
  return {
    id: "n1",
    category: "outage",
    kind: "full",
    services: ["Fibre"],
    area: "",
    places: { fibre: [], towers: [] },
    entries: [{ id: "e1", text: "Fibre is down.", at: NOW }],
    status: "open",
    createdAt: NOW,
    resolvedAt: null,
    scheduledStart: null,
    scheduledEnd: null,
    ...overrides,
  };
}

const schema = createNoticeSchema(KNOWN);
const OUTAGE = { category: "outage", kind: "full", services: ["Fibre"], area: "Northfield", text: "We are investigating." };

describe("cleaning", () => {
  it("cleanLine removes control characters and collapses whitespace", () => {
    expect(cleanLine(`  North${NUL}\tarea\n${ESC}[31m ${LS} `)).toBe("North area [31m");
  });
  it("removes zero-width and bidi characters from lines and messages", () => {
    const c = (code: number) => String.fromCharCode(code);
    const invisible = [0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff].map(c);
    for (const char of invisible) {
      expect(cleanLine(`Vo${char}ice`)).toBe("Voice");
      expect(cleanMessage(`Line${char} one\nLine two${char}`)).toBe("Line one\nLine two");
    }
    expect(cleanLine(invisible.join(""))).toBe("");
    // Ordinary non-Latin text and emoji joiners outside those ranges are untouched.
    expect(cleanLine("Zürich — café")).toBe("Zürich — café");
  });
  it("cleanMessage keeps line breaks and removes other control characters", () => {
    expect(cleanMessage(`Line one\r\nLine${NUL} two${ESC}\n\n\n\nLine three${LS}  `)).toBe("Line one\nLine two\n\nLine three");
  });
});

describe("derived level and type label", () => {
  it.each([
    ["outage", "full", "major", "Full outage"],
    ["outage", "partial", "degraded", "Partly affected"],
    ["maintenance", "planned", "maintenance", "Planned maintenance"],
    ["maintenance", "emergency", "maintenance", "Emergency maintenance"],
    ["info", null, "info", "Information"],
  ] as const)("%s + %s → %s (%s)", (category, kind, level, label) => {
    expect(noticeLevel({ category, kind })).toBe(level);
    expect(noticeTypeLabel({ category, kind })).toBe(label);
  });
});

describe("createNoticeSchema — category and type", () => {
  const base = { services: ["Fibre"], text: "Hello." };
  const start = { scheduledStart: "2026-12-04T20:00:00Z" };

  it.each([
    ["outage", "full", {}],
    ["outage", "partial", {}],
    ["maintenance", "planned", start],
    ["maintenance", "emergency", {}],
    ["info", null, {}],
    ["info", undefined, {}],
  ])("accepts %s with type %s", (category, kind, extra) => {
    const out = schema.safeParse({ ...base, ...extra, category, kind });
    expect(out.success).toBe(true);
    if (out.success) expect(out.data.kind).toBe(kind ?? null);
  });

  it.each([
    ["outage", "planned"], ["outage", "emergency"], ["outage", null], ["outage", undefined],
    ["maintenance", "full"], ["maintenance", "partial"], ["maintenance", null], ["maintenance", undefined],
    ["info", "full"], ["info", "partial"], ["info", "planned"], ["info", "emergency"],
    ["outage", "Full"], ["outage", "total"], ["incident", "full"], [undefined, "full"], ["Outage", "full"],
  ])("rejects %s with type %s", (category, kind) => {
    expect(schema.safeParse({ ...base, ...start, category, kind }).success).toBe(false);
  });
});

describe("createNoticeSchema — services", () => {
  const parse = (services: unknown, known: string[] | null = KNOWN) =>
    createNoticeSchema(known).safeParse({ category: "outage", kind: "partial", services, text: "Hello." });

  it("accepts one to six known services and stores the known spelling", () => {
    const out = parse(["fibre", " VOICE "]);
    expect(out.success && out.data.services).toEqual(["Fibre", "Voice"]);
    const six = createNoticeSchema(["A", "B", "C", "D", "E", "F", "G"]).safeParse({ category: "info", services: ["A", "B", "C", "D", "E", "F"], text: "x" });
    expect(six.success).toBe(true);
  });

  it("General alone is allowed whatever the known list is", () => {
    const out = parse(["general"]);
    expect(out.success && out.data.services).toEqual(["General"]);
  });

  it("names that differ only by a zero-width or bidi character are the same service", () => {
    const out = parse([`Fib${String.fromCharCode(0x200b)}re`, `${String.fromCharCode(0x202e)}Fibre`]);
    expect(out.success && out.data.services).toEqual(["Fibre"]);
    expect(parse([String.fromCharCode(0x200b)]).success).toBe(false);
  });

  it("merges duplicates", () => {
    const out = parse(["Fibre", "fibre", "FIBRE ", "Voice"]);
    expect(out.success && out.data.services).toEqual(["Fibre", "Voice"]);
  });

  it.each([
    ["an empty list", []],
    ["missing", undefined],
    ["a single string", "Fibre"],
    ["an unknown name", ["Fibre", "Satellite"]],
    ["a blank name", ["  "]],
    ["a non-string entry", ["Fibre", 7]],
    ["a name over 40 characters", ["s".repeat(41)]],
    ["General mixed with others", ["General", "Fibre"]],
  ])("rejects %s", (_name, services) => {
    expect(parse(services).success).toBe(false);
  });

  it("rejects more than six distinct services", () => {
    const many = ["A", "B", "C", "D", "E", "F", "G"];
    const out = createNoticeSchema(many).safeParse({ category: "info", services: many, text: "x" });
    expect(out.success).toBe(false);
    if (!out.success) expect(out.error.issues[0].message).toBe("Choose at most 6 services.");
  });

  it("when the known names cannot be read, any well-formed name is accepted but the rules still apply", () => {
    const ok = parse([`Satellite${NUL}`, "satellite"], null);
    expect(ok.success && ok.data.services).toEqual(["Satellite"]);
    expect(parse([], null).success).toBe(false);
    expect(parse(["General", "Satellite"], null).success).toBe(false);
    expect(parse(["s".repeat(41)], null).success).toBe(false);
  });

  it("checkNoticeServices reports a reason", () => {
    expect(checkNoticeServices(["Satellite"], KNOWN)).toEqual({ ok: false, reason: "Satellite is not one of the services." });
    expect(checkNoticeServices(["General", "Fibre"], KNOWN)).toEqual({ ok: false, reason: "Choose either General or specific services, not both." });
  });
});

describe("createNoticeSchema — area, message and what is ignored", () => {
  it("accepts a valid notice and cleans every field", () => {
    const out = schema.parse({ ...OUTAGE, services: [` Fibre${NUL} `], area: "North\nfield,  Southgate", text: `  Down${ESC}.\r\nMore soon.  ` });
    expect(out).toEqual({
      category: "outage", kind: "full", services: ["Fibre"], area: "North field, Southgate", places: { fibre: [], towers: [] },
      text: "Down.\nMore soon.", scheduledStart: null, scheduledEnd: null,
    });
  });

  it("area is optional and defaults to empty", () => {
    expect(schema.parse({ category: "info", services: ["General"], text: "Hello" }).area).toBe("");
  });

  it.each([
    ["missing message", { ...OUTAGE, text: undefined }],
    ["blank message", { ...OUTAGE, text: "   \n " }],
    ["message made only of control characters", { ...OUTAGE, text: `${NUL}${ESC}` }],
    ["oversize message", { ...OUTAGE, text: "a".repeat(MAX_NOTICE_TEXT + 1) }],
    ["oversize area", { ...OUTAGE, area: "t".repeat(MAX_NOTICE_AREA + 1) }],
    ["non-string message", { ...OUTAGE, text: 42 }],
    ["non-string area", { ...OUTAGE, area: { a: 1 } }],
  ])("rejects %s", (_name, input) => {
    expect(schema.safeParse(input).success).toBe(false);
  });

  it("accepts a message and an area of exactly the maximum length", () => {
    expect(schema.safeParse({ ...OUTAGE, text: "a".repeat(MAX_NOTICE_TEXT), area: "b".repeat(MAX_NOTICE_AREA) }).success).toBe(true);
  });

  it("ignores ids, times, status, level, title and authors sent by the client", () => {
    const out = schema.parse({ ...OUTAGE, id: "evil", createdAt: "2000-01-01T00:00:00Z", status: "resolved", level: "info", title: "x", service: "y", author: "z" });
    expect(Object.keys(out).sort()).toEqual(["area", "category", "kind", "places", "scheduledEnd", "scheduledStart", "services", "text"]);
  });
});

describe("createNoticeSchema — maintenance window", () => {
  const planned = { category: "maintenance", kind: "planned", services: ["Core"], text: "Router upgrade." };
  const emergency = { ...planned, kind: "emergency" };

  it("stores both times as ISO UTC", () => {
    const out = schema.parse({ ...planned, scheduledStart: "2026-12-04T22:00:00+02:00", scheduledEnd: "2026-12-05T00:00:00.000Z" });
    expect(out.scheduledStart).toBe("2026-12-04T20:00:00.000Z");
    expect(out.scheduledEnd).toBe("2026-12-05T00:00:00.000Z");
  });

  it("planned maintenance without a start is rejected", () => {
    for (const body of [planned, { ...planned, scheduledStart: "" }, { ...planned, scheduledStart: null, scheduledEnd: "2026-12-05T00:00:00Z" }]) {
      const out = schema.safeParse(body);
      expect(out.success).toBe(false);
      if (!out.success) expect(out.error.issues[0].message).toBe("Planned maintenance needs a start date and time.");
    }
  });

  it("the end is optional; emergency maintenance needs neither", () => {
    expect(schema.parse({ ...planned, scheduledStart: "2026-12-04T20:00:00Z", scheduledEnd: "" }).scheduledEnd).toBeNull();
    expect(schema.parse(emergency)).toMatchObject({ scheduledStart: null, scheduledEnd: null });
    expect(schema.parse({ ...emergency, scheduledEnd: "2026-12-05T00:00:00Z" }).scheduledEnd).toBe("2026-12-05T00:00:00.000Z");
  });

  it("rejects an end that is before or equal to the start", () => {
    const before = schema.safeParse({ ...planned, scheduledStart: "2026-12-05T00:00:00Z", scheduledEnd: "2026-12-04T20:00:00Z" });
    expect(before.success).toBe(false);
    if (!before.success) expect(before.error.issues[0].message).toBe("The end must be after the start.");
    expect(schema.safeParse({ ...planned, scheduledStart: "2026-12-05T00:00:00Z", scheduledEnd: "2026-12-05T00:00:00Z" }).success).toBe(false);
  });

  it.each(["tomorrow", "2026-12-04", "2026-12-04T22:00", "2026-13-45T99:99:00Z", "04/12/2026 22:00", 1764885600000])(
    "rejects the invalid time %j",
    (bad) => {
      expect(schema.safeParse({ ...planned, scheduledStart: bad }).success).toBe(false);
    },
  );

  it("drops the window on every other category", () => {
    const out = schema.parse({ ...OUTAGE, scheduledStart: "2026-12-04T20:00:00Z", scheduledEnd: "2026-12-05T00:00:00Z" });
    expect(out.scheduledStart).toBeNull();
    expect(out.scheduledEnd).toBeNull();
  });
});

describe("entry and patch schemas", () => {
  it("entry text is cleaned, required and capped", () => {
    expect(entryTextSchema.parse({ text: ` Fixed${NUL}. ` })).toEqual({ text: "Fixed." });
    expect(entryTextSchema.safeParse({ text: "" }).success).toBe(false);
    expect(entryTextSchema.safeParse({}).success).toBe(false);
    expect(entryTextSchema.safeParse({ text: "x".repeat(MAX_NOTICE_TEXT + 1) }).success).toBe(false);
  });

  it("closing needs a message", () => {
    expect(noticePatchSchema.parse({ status: "resolved", message: ` Done${NUL}. ` })).toEqual({ action: "close", message: "Done." });
    for (const message of ["", "   ", undefined, null, 5, "x".repeat(MAX_NOTICE_TEXT + 1)]) {
      expect(noticePatchSchema.safeParse({ status: "resolved", message }).success).toBe(false);
    }
    const empty = noticePatchSchema.safeParse({ status: "resolved", message: "" });
    if (!empty.success) expect(empty.error.issues[0].message).toBe("Enter a closing message.");
  });

  it("reopening takes no message", () => {
    expect(noticePatchSchema.parse({ status: "open" })).toEqual({ action: "reopen" });
    expect(noticePatchSchema.parse({ status: "open", message: "ignored" })).toEqual({ action: "reopen" });
  });

  it("new times are normalised to ISO UTC", () => {
    expect(noticePatchSchema.parse({ scheduledStart: "2026-12-04T22:00:00+02:00", scheduledEnd: null })).toEqual({
      action: "schedule", scheduledStart: "2026-12-04T20:00:00.000Z", scheduledEnd: null,
    });
    expect(noticePatchSchema.safeParse({ scheduledStart: "soon" }).success).toBe(false);
  });

  it.each([{ status: "closed" }, { status: "Resolved" }, { status: "" }, { status: null }, {}, [], "resolved", null, 7])(
    "rejects %j",
    (body) => expect(noticePatchSchema.safeParse(body).success).toBe(false),
  );
});

describe("maintenancePhase", () => {
  const START = "2026-12-04T20:00:00.000Z";
  const END = "2026-12-05T00:00:00.000Z";
  const endMs = Date.parse(END);
  const open = { status: "open" as const, scheduledStart: START, scheduledEnd: END };

  it.each([
    ["before the start", "2026-12-04T19:59:59.999Z", "scheduled"],
    ["exactly at the start", START, "in_progress"],
    ["between start and end", "2026-12-04T22:00:00.000Z", "in_progress"],
    ["exactly at the end", END, "in_progress"],
    ["just past the end", "2026-12-05T00:00:00.001Z", "overdue"],
    ["23 hours past the end", new Date(endMs + 23 * HOUR).toISOString(), "overdue"],
    ["exactly 24 hours past the end", new Date(endMs + 24 * HOUR).toISOString(), "overdue"],
    ["just over 24 hours past the end", new Date(endMs + 24 * HOUR + 1).toISOString(), "completed"],
    ["a week past the end", new Date(endMs + 7 * 24 * HOUR).toISOString(), "completed"],
  ])("%s → %s", (_name, now, phase) => {
    expect(maintenancePhase(open, now)).toBe(phase);
    expect(maintenancePhase(open, Date.parse(now))).toBe(phase);
  });

  it("cleared by staff is completed whatever the times say", () => {
    for (const now of ["2026-12-01T00:00:00Z", START, END, "2027-01-01T00:00:00Z"]) {
      expect(maintenancePhase({ ...open, status: "resolved" }, now)).toBe("completed");
    }
  });

  it("no start: in progress until the end passes, then overdue, then the safety net", () => {
    const w = { status: "open" as const, scheduledStart: null, scheduledEnd: END };
    expect(maintenancePhase(w, "2020-01-01T00:00:00Z")).toBe("in_progress");
    expect(maintenancePhase(w, END)).toBe("in_progress");
    expect(maintenancePhase(w, endMs + 1000)).toBe("overdue");
    expect(maintenancePhase(w, endMs + 25 * HOUR)).toBe("completed");
  });

  it("no end: scheduled before the start, then in progress and never closed automatically", () => {
    const w = { status: "open" as const, scheduledStart: START, scheduledEnd: null };
    expect(maintenancePhase(w, "2026-12-04T19:00:00Z")).toBe("scheduled");
    expect(maintenancePhase(w, "2036-01-01T00:00:00Z")).toBe("in_progress");
    expect(maintenancePhase({ status: "open", scheduledStart: null, scheduledEnd: null }, "2036-01-01T00:00:00Z")).toBe("in_progress");
  });

  it("noticeEndedAt: closed → resolvedAt; safety net → planned end; otherwise null", () => {
    const m = make({ category: "maintenance", kind: "planned", scheduledStart: START, scheduledEnd: END });
    expect(noticeEndedAt(m, END)).toBeNull();
    expect(noticeEndedAt(m, endMs + HOUR)).toBeNull();
    expect(noticeEndedAt(m, endMs + 25 * HOUR)).toBe(END);
    expect(noticeEndedAt({ ...m, status: "resolved", resolvedAt: "2026-12-04T23:00:00.000Z" }, endMs + 25 * HOUR)).toBe("2026-12-04T23:00:00.000Z");
    expect(noticeEndedAt(make(), "2036-01-01T00:00:00Z")).toBeNull();
  });
});

describe("list operations", () => {
  it("createNotice adds an open notice at the top with server-made ids and time", () => {
    const input = schema.parse({ category: "outage", kind: "partial", services: ["Fibre", "Voice"], area: "Northfield", text: "Slow." });
    const result = createNotice([make()], input, NOW, ids());
    if (!result.ok) throw new Error("expected ok");
    expect(result.notices).toHaveLength(2);
    expect(result.notices[0]).toEqual({
      id: "id-1", category: "outage", kind: "partial", services: ["Fibre", "Voice"], area: "Northfield", places: { fibre: [], towers: [] }, status: "open",
      createdAt: NOW, resolvedAt: null, scheduledStart: null, scheduledEnd: null, entries: [{ id: "id-2", text: "Slow.", at: NOW }],
    });
  });

  it("over the cap the oldest RESOLVED notices make room; an open notice is never dropped", () => {
    const input = schema.parse({ category: "info", services: ["Core"], text: "Hi" });
    // Oldest two are open, the two before them resolved.
    const full = Array.from({ length: MAX_NOTICES }, (_, i) =>
      make({ id: `n-${i}`, ...(i === MAX_NOTICES - 3 || i === MAX_NOTICES - 4 ? { status: "resolved" as const, resolvedAt: NOW } : {}) }));
    const result = createNotice(full, input, NOW, ids());
    if (!result.ok) throw new Error("expected ok");
    expect(result.notices).toHaveLength(MAX_NOTICES);
    expect(result.notices[0].id).toBe("id-1");
    const kept = result.notices.map((n) => n.id);
    expect(kept).not.toContain(`n-${MAX_NOTICES - 3}`);
    expect(kept).toContain(`n-${MAX_NOTICES - 4}`);
    expect(kept).toContain(`n-${MAX_NOTICES - 1}`);
    expect(kept).toContain(`n-${MAX_NOTICES - 2}`);
  });

  it("refuses a new notice when every stored one is open, and changes nothing", () => {
    const full = Array.from({ length: MAX_NOTICES }, (_, i) => make({ id: `n-${i}` }));
    const result = createNotice(full, schema.parse({ category: "info", services: ["Core"], text: "Hi" }), NOW, ids());
    expect(result).toEqual({ ok: false, code: "LIMIT", message: "Too many open updates. Resolve some first." });
  });

  it("capNotices: under the cap unchanged; over it drops oldest resolved only; null when all are open", () => {
    const few = [make({ id: "a" }), make({ id: "b" })];
    expect(capNotices(few)).toBe(few);
    const mixed = [
      ...Array.from({ length: MAX_NOTICES }, (_, i) => make({ id: `open-${i}` })),
      make({ id: "r-new", status: "resolved", resolvedAt: NOW }),
      make({ id: "r-old", status: "resolved", resolvedAt: NOW }),
      make({ id: "open-last" }),
    ];
    expect(capNotices(mixed.slice(0, MAX_NOTICES + 2))?.map((n) => n.id).slice(-1)).toEqual([`open-${MAX_NOTICES - 1}`]);
    expect(capNotices(mixed)).toBeNull();
    expect(capNotices(Array.from({ length: MAX_NOTICES + 1 }, (_, i) => make({ id: `o-${i}` })))).toBeNull();
  });

  it("does not change the list it was given", () => {
    const list = [make(), make({ id: "m", category: "maintenance", kind: "emergency" })];
    const frozen = JSON.stringify(list);
    addNoticeEntry(list, "n1", "More", NOW, ids());
    closeNotice(list, "n1", "Done", NOW, ids());
    reopenNotice(list, "n1");
    setNoticeSchedule(list, "m", NOW, null);
    deleteNotice(list, "n1");
    expect(JSON.stringify(list)).toBe(frozen);
  });

  it("addNoticeEntry appends, refuses the entry after the cap, and refuses a closed notice", () => {
    const added = addNoticeEntry([make()], "n1", "Engineers on site.", "2026-12-03T11:00:00.000Z", ids());
    if (!added.ok) throw new Error("expected ok");
    expect(added.notice.entries.map((e) => e.text)).toEqual(["Fibre is down.", "Engineers on site."]);

    const full = make({ entries: Array.from({ length: MAX_ENTRIES_PER_NOTICE }, (_, i) => ({ id: `e${i}`, text: "x", at: NOW })) });
    expect(addNoticeEntry([full], "n1", "One more", NOW, ids())).toMatchObject({ ok: false, code: "LIMIT" });
    expect(addNoticeEntry([make({ status: "resolved", resolvedAt: NOW })], "n1", "Late", NOW, ids())).toMatchObject({ ok: false, code: "INVALID" });
  });

  it("editNoticeEntry changes only that entry's text", () => {
    const edited = editNoticeEntry([make()], "n1", "e1", "Fibre is partly down.");
    if (!edited.ok) throw new Error("expected ok");
    expect(edited.notice.entries).toEqual([{ id: "e1", text: "Fibre is partly down.", at: NOW }]);
    expect(editNoticeEntry([make()], "n1", "nope", "x")).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });

  it("closeNotice appends exactly one entry with the given text and sets resolvedAt", () => {
    const later = "2026-12-03T12:00:00.000Z";
    const closed = closeNotice([make()], "n1", CLOSING_MESSAGES.outage, later, ids());
    if (!closed.ok) throw new Error("expected ok");
    expect(closed.notice.status).toBe("resolved");
    expect(closed.notice.resolvedAt).toBe(later);
    expect(closed.notice.entries).toEqual([
      { id: "e1", text: "Fibre is down.", at: NOW },
      { id: "id-1", text: "This issue has been resolved. Services are back to normal.", at: later, closing: true },
    ]);
    // Closing twice must not add the message twice.
    expect(closeNotice(closed.notices, "n1", "Again", later, ids())).toMatchObject({ ok: false, code: "INVALID" });
  });

  it("closeNotice works even at the entry limit, and the closing entry survives a re-read", () => {
    const full = make({ entries: Array.from({ length: MAX_ENTRIES_PER_NOTICE }, (_, i) => ({ id: `e${i}`, text: "x", at: NOW })) });
    const closed = closeNotice([full], "n1", "Maintenance completed.", NOW, ids());
    if (!closed.ok) throw new Error("expected ok");
    expect(closed.notice.entries).toHaveLength(MAX_ENTRIES_PER_NOTICE + 1);
    const reread = parseStoredNotices(JSON.parse(JSON.stringify(closed.notices)));
    expect(reread[0].entries[MAX_ENTRIES_PER_NOTICE].text).toBe("Maintenance completed.");
  });

  it("close → reopen → close at the entry limit replaces the closing message instead of growing the list", () => {
    const full = make({ entries: Array.from({ length: MAX_ENTRIES_PER_NOTICE }, (_, i) => ({ id: `e${i}`, text: `update ${i}`, at: NOW })) });
    const newId = ids();
    const first = closeNotice([full], "n1", "First closing message.", "2026-12-03T11:00:00.000Z", newId);
    if (!first.ok) throw new Error("expected ok");
    const reopened = reopenNotice(first.notices, "n1");
    if (!reopened.ok) throw new Error("expected ok");
    expect(reopened.notice.entries).toHaveLength(MAX_ENTRIES_PER_NOTICE + 1);
    // Still at the limit for ordinary follow-ups (the closing message does not count, 30 others do).
    expect(addNoticeEntry(reopened.notices, "n1", "One more", NOW, newId)).toMatchObject({ ok: false, code: "LIMIT" });

    const second = closeNotice(reopened.notices, "n1", "Second closing message.", "2026-12-03T12:00:00.000Z", newId);
    if (!second.ok) throw new Error("expected ok");
    expect(second.notice.entries).toHaveLength(MAX_ENTRIES_PER_NOTICE + 1);
    expect(second.notice.entries.filter((e) => e.closing)).toEqual([
      { id: "id-2", text: "Second closing message.", at: "2026-12-03T12:00:00.000Z", closing: true },
    ]);
    expect(second.notice.entries.some((e) => e.text === "First closing message.")).toBe(false);
    expect(second.notice.entries.slice(0, MAX_ENTRIES_PER_NOTICE).map((e) => e.text)).toEqual(full.entries.map((e) => e.text));

    // Many cycles never exceed the cap, and the newest message survives a re-read.
    let list = second.notices;
    for (let i = 0; i < 5; i += 1) {
      const open = reopenNotice(list, "n1");
      if (!open.ok) throw new Error("expected ok");
      const shut = closeNotice(open.notices, "n1", `Closing ${i}`, NOW, newId);
      if (!shut.ok) throw new Error("expected ok");
      list = shut.notices;
    }
    expect(list[0].entries).toHaveLength(MAX_ENTRIES_PER_NOTICE + 1);
    const reread = parseStoredNoticesStrict(JSON.parse(JSON.stringify(list)));
    expect(reread?.[0].entries.at(-1)).toMatchObject({ text: "Closing 4", closing: true });
  });

  it("a follow-up added after a reopen stays; the next close still replaces the old closing message", () => {
    const newId = ids();
    const closed = closeNotice([make()], "n1", "Old closing.", NOW, newId);
    if (!closed.ok) throw new Error("expected ok");
    const reopened = reopenNotice(closed.notices, "n1");
    if (!reopened.ok) throw new Error("expected ok");
    const added = addNoticeEntry(reopened.notices, "n1", "It came back.", NOW, newId);
    if (!added.ok) throw new Error("expected ok");
    const again = closeNotice(added.notices, "n1", "New closing.", NOW, newId);
    if (!again.ok) throw new Error("expected ok");
    expect(again.notice.entries.map((e) => e.text)).toEqual(["Fibre is down.", "It came back.", "New closing."]);
  });

  it("reopenNotice appends nothing, clears resolvedAt, and maintenance returns to the phase its times imply", () => {
    const window = { scheduledStart: "2026-12-04T20:00:00.000Z", scheduledEnd: "2026-12-05T00:00:00.000Z" };
    const m = make({ category: "maintenance", kind: "planned", ...window });
    const closed = closeNotice([m], "n1", CLOSING_MESSAGES.maintenance, "2026-12-04T21:00:00.000Z", ids());
    if (!closed.ok) throw new Error("expected ok");
    const reopened = reopenNotice(closed.notices, "n1");
    if (!reopened.ok) throw new Error("expected ok");
    expect(reopened.notice).toMatchObject({ status: "open", resolvedAt: null });
    expect(reopened.notice.entries).toHaveLength(2);
    expect(maintenancePhase(reopened.notice, "2026-12-04T19:00:00Z")).toBe("scheduled");
    expect(maintenancePhase(reopened.notice, "2026-12-04T21:30:00Z")).toBe("in_progress");
    expect(maintenancePhase(reopened.notice, "2026-12-05T01:00:00Z")).toBe("overdue");
  });

  it("setNoticeSchedule changes the times of open maintenance without adding an entry", () => {
    const m = make({ category: "maintenance", kind: "planned", scheduledStart: "2026-12-04T20:00:00.000Z", scheduledEnd: "2026-12-05T00:00:00.000Z" });
    const moved = setNoticeSchedule([m], "n1", "2026-12-04T20:00:00.000Z", "2026-12-05T04:00:00.000Z");
    if (!moved.ok) throw new Error("expected ok");
    expect(moved.notice.scheduledEnd).toBe("2026-12-05T04:00:00.000Z");
    expect(moved.notice.entries).toEqual(m.entries);

    expect(setNoticeSchedule([m], "n1", null, "2026-12-05T04:00:00.000Z")).toMatchObject({ ok: false, code: "INVALID", field: "scheduledStart" });
    expect(setNoticeSchedule([m], "n1", "2026-12-05T04:00:00.000Z", "2026-12-05T00:00:00.000Z")).toMatchObject({ ok: false, code: "INVALID", field: "scheduledEnd" });
    expect(setNoticeSchedule([{ ...m, kind: "emergency" }], "n1", null, null).ok).toBe(true);
    expect(setNoticeSchedule([make()], "n1", NOW, null)).toMatchObject({ ok: false, code: "INVALID" });
    expect(setNoticeSchedule([{ ...m, status: "resolved", resolvedAt: NOW }], "n1", NOW, null)).toMatchObject({ ok: false, code: "INVALID" });
  });

  it("every operation reports an unknown notice", () => {
    expect(addNoticeEntry([make()], "x", "t", NOW, ids())).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(closeNotice([make()], "x", "t", NOW, ids())).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(reopenNotice([make()], "x")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(setNoticeSchedule([make()], "x", NOW, null)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(deleteNotice([make()], "x")).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });

  it("deleteNotice removes it", () => {
    const result = deleteNotice([make(), make({ id: "n2" })], "n1");
    if (!result.ok) throw new Error("expected ok");
    expect(result.notices.map((n) => n.id)).toEqual(["n2"]);
  });
});

describe("parseStoredNotices", () => {
  it.each([null, undefined, "x", 5, {}, { notices: [] }])("gives an empty list for %j", (raw) => {
    expect(parseStoredNotices(raw)).toEqual([]);
  });

  it("drops malformed notices and entries, and caps both", () => {
    const good = make();
    const out = parseStoredNotices([
      null, "x", { id: "a" },
      { ...good, id: "bad-category", category: "critical" },
      { ...good, id: "kind-mismatch", kind: "planned" },
      { ...good, id: "info-with-kind", category: "info", kind: "full" },
      { ...good, id: "no-services", services: [] },
      { ...good, id: "general-mixed", services: ["General", "Fibre"] },
      { ...good, id: "old-shape", services: undefined, service: "Fibre", level: "major" },
      { ...good, id: "no-entries", entries: [] },
      { ...good, id: "bad-time", createdAt: "yesterday" },
      { ...good, id: "ok", entries: [{ id: "e1", text: "Fine", at: NOW }, { text: 5, at: NOW }, { id: "e3", text: "No time" }, ...Array.from({ length: 50 }, (_, i) => ({ id: `x${i}`, text: "t", at: NOW }))] },
    ]);
    expect(out.map((n) => n.id)).toEqual(["ok"]);
    expect(out[0].entries).toHaveLength(MAX_ENTRIES_PER_NOTICE + 1);
  });

  it("over the cap on read: oldest resolved are dropped, open notices are all kept", () => {
    const resolved = (i: number) => make({ id: `r${i}`, status: "resolved", resolvedAt: NOW });
    const out = parseStoredNotices([
      ...Array.from({ length: 150 }, (_, i) => make({ id: `o${i}` })),
      ...Array.from({ length: 100 }, (_, i) => resolved(i)),
    ]);
    expect(out).toHaveLength(MAX_NOTICES);
    expect(out.filter((n) => n.status === "open")).toHaveLength(150);
    expect(out.at(-1)?.id).toBe("r49");
    expect(parseStoredNotices(Array.from({ length: 260 }, (_, i) => make({ id: `o${i}` })))).toHaveLength(260);
  });

  it("the closing flag is kept (once) and anything else on an entry is not", () => {
    const [out] = parseStoredNotices([{ ...make(), entries: [
      { id: "a", text: "one", at: NOW, closing: true, by: "alice" },
      { id: "b", text: "two", at: NOW, closing: true },
      { id: "c", text: "three", at: NOW, closing: "yes" },
    ] }]);
    expect(out.entries).toEqual([
      { id: "a", text: "one", at: NOW, closing: true },
      { id: "b", text: "two", at: NOW },
      { id: "c", text: "three", at: NOW },
    ]);
  });
});

describe("parseStoredNoticesStrict (write path)", () => {
  it("returns the list when everything reads cleanly, including an empty list", () => {
    expect(parseStoredNoticesStrict([])).toEqual([]);
    const list = [make(), make({ id: "n2", category: "maintenance", kind: "emergency" })];
    expect(parseStoredNoticesStrict(JSON.parse(JSON.stringify(list)))).toEqual(list);
  });

  it.each([
    ["not a list", { notices: [] }],
    ["null", null],
    ["text", "[]"],
    ["one notice that does not parse", [make(), { id: "broken" }]],
    ["a notice with an unknown category", [{ ...make(), category: "critical" }]],
    ["a notice with no entries", [{ ...make(), entries: [] }]],
    ["one entry that does not parse", [{ ...make(), entries: [{ id: "e1", text: "ok", at: NOW }, { id: "e2", text: 5, at: NOW }] }]],
    ["an entry with no readable time", [{ ...make(), entries: [{ id: "e1", text: "ok", at: "yesterday" }] }]],
    ["more entries than can be kept", [{ ...make(), entries: Array.from({ length: MAX_ENTRIES_PER_NOTICE + 2 }, (_, i) => ({ id: `e${i}`, text: "x", at: NOW })) }]],
  ])("null for %s", (_name, raw) => {
    expect(parseStoredNoticesStrict(raw)).toBeNull();
  });

  it("NoticeStoreError carries the plain message", () => {
    expect(new NoticeStoreError().message).toBe("The updates could not be saved just now. Nothing was changed.");
  });

  it("cleans stored text and ignores a window on non-maintenance notices", () => {
    const [out] = parseStoredNotices([{ ...make(), area: `Area${NUL} one`, scheduledStart: NOW, scheduledEnd: NOW, entries: [{ id: "e1", text: `Hi${ESC}`, at: NOW }] }]);
    expect(out.area).toBe("Area one");
    expect(out.entries[0].text).toBe("Hi");
    expect(out.scheduledStart).toBeNull();
    expect(out.scheduledEnd).toBeNull();
  });
});

describe("public shape", () => {
  const stored = { ...make({ id: "pub", area: "Northfield", services: ["Fibre", "Voice"] }), postedBy: "alice", author: { email: "alice@example.com" }, total: 19, title: "old", service: "old" };

  it("contains only the allow-listed fields and never who posted", () => {
    const [out] = toPublicNotices([stored as Notice], NOW);
    expect(Object.keys(out).sort()).toEqual(
      ["area", "category", "createdAt", "entries", "id", "kind", "places", "resolvedAt", "scheduledEnd", "scheduledStart", "services", "status"],
    );
    expect(Object.keys(out.entries[0]).sort()).toEqual(["at", "text"]);
    const json = JSON.stringify(out);
    for (const leak of ["alice", "postedBy", "author", "total", "e1", "title", "\"service\"", "level"]) expect(json).not.toContain(leak);
  });

  it("includes category, type, services, area and the maintenance window", () => {
    const [out] = toPublicNotices([make({ category: "maintenance", kind: "emergency", services: ["Core"], area: "Eastside", scheduledStart: "2026-12-04T20:00:00.000Z", scheduledEnd: "2026-12-05T00:00:00.000Z" })], NOW);
    expect(out).toMatchObject({ category: "maintenance", kind: "emergency", services: ["Core"], area: "Eastside", scheduledStart: "2026-12-04T20:00:00.000Z", scheduledEnd: "2026-12-05T00:00:00.000Z" });
  });

  it("shows current notices and ones that ended in the last 30 days only", () => {
    const m = { category: "maintenance" as const, kind: "planned" as const };
    const list = [
      make({ id: "open-old", createdAt: "2025-01-01T00:00:00.000Z" }),
      make({ id: "resolved-recent", status: "resolved", resolvedAt: "2026-11-20T00:00:00.000Z" }),
      make({ id: "resolved-old", status: "resolved", resolvedAt: "2026-10-01T00:00:00.000Z" }),
      make({ id: "maint-overdue", ...m, scheduledEnd: "2026-12-03T00:00:00.000Z" }),
      make({ id: "maint-auto-closed-recent", ...m, scheduledEnd: "2026-12-01T00:00:00.000Z" }),
      make({ id: "maint-auto-closed-old", ...m, scheduledEnd: "2026-09-01T00:00:00.000Z" }),
      make({ id: "maint-future", ...m, scheduledStart: "2027-01-01T00:00:00.000Z" }),
      make({ id: "maint-no-end-ancient", ...m, kind: "emergency", createdAt: "2024-01-01T00:00:00.000Z" }),
    ];
    expect(toPublicNotices(list, NOW).map((n) => n.id)).toEqual([
      "open-old", "resolved-recent", "maint-overdue", "maint-auto-closed-recent", "maint-future", "maint-no-end-ancient",
    ]);
  });

  it("sends every open notice but only the 50 most recently resolved", () => {
    const day = 24 * HOUR;
    const resolved = Array.from({ length: 70 }, (_, i) =>
      make({ id: `r${i}`, status: "resolved", resolvedAt: new Date(Date.parse(NOW) - (i + 1) * (day / 4)).toISOString() }));
    const open = Array.from({ length: 60 }, (_, i) => make({ id: `o${i}` }));
    // Stored order is not by resolved time: reverse the resolved ones.
    const out = toPublicNotices([...open, ...[...resolved].reverse()], NOW);
    expect(out.filter((n) => n.status === "open")).toHaveLength(60);
    const sent = out.filter((n) => n.status === "resolved").map((n) => n.id);
    expect(sent).toHaveLength(MAX_PUBLIC_RESOLVED);
    expect(sent).toContain("r0");
    expect(sent).toContain("r49");
    expect(sent).not.toContain("r50");
    expect(JSON.stringify(out)).not.toContain("closing");
  });

  it("the closing flag is not sent to visitors", () => {
    const closed = closeNotice([make()], "n1", "Done.", NOW, ids());
    if (!closed.ok) throw new Error("expected ok");
    const [out] = toPublicNotices(closed.notices, NOW);
    expect(out.entries).toEqual([{ text: "Fibre is down.", at: NOW }, { text: "Done.", at: NOW }]);
  });

  it("sanitisePublicNotices re-checks a received list with the same allow-list", () => {
    const clean = toPublicNotices([make({ category: "maintenance", kind: "planned", services: ["Core", "Voice"], area: "Eastside", scheduledStart: NOW })], NOW);
    expect(sanitisePublicNotices(JSON.parse(JSON.stringify(clean)))).toEqual(clean);
    const dirty = sanitisePublicNotices([{ ...clean[0], postedBy: "alice", down: 3, title: "x", entries: [{ text: `Hi${NUL}`, at: NOW, by: "alice" }] }, { id: "x" }, "junk"]);
    expect(dirty).toHaveLength(1);
    expect(JSON.stringify(dirty)).not.toContain("alice");
    expect(JSON.stringify(dirty)).not.toContain("title");
    expect(dirty[0].entries).toEqual([{ text: "Hi", at: NOW }]);
    expect(sanitisePublicNotices("<html>")).toEqual([]);
  });
});

describe("noticeThread: one incident, its updates underneath", () => {
  const at = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60 * 1000).toISOString();
  const entry = (id: string, minutes: number, closing = false) => ({ id, text: `text ${id}`, at: at(minutes), ...(closing ? { closing: true as const } : {}) });
  const idsOf = (list: Array<{ entry: { id: string } }>) => list.map((item) => item.entry.id);

  it("no entries gives no thread", () => {
    expect(noticeThread({ status: "open", entries: [] })).toBeNull();
  });

  it("one entry: it is the opening message, with no updates and nothing closing", () => {
    const thread = noticeThread(make());
    expect(thread?.opening.id).toBe("e1");
    expect(thread?.updates).toEqual([]);
    expect(thread?.closing).toBeNull();
    expect(thread?.items).toEqual([]);
  });

  it("three entries, stored oldest first (the real storage order): the first opens, the rest are UPDATEs oldest to newest", () => {
    // Built with the real write path, so this is the order the file holds.
    const newId = ids();
    const created = createNotice([], { category: "outage", kind: "full", services: ["Fibre"], area: "", text: "Down.", scheduledStart: null, scheduledEnd: null }, at(0), newId);
    if (!created.ok) throw new Error("create failed");
    const second = addNoticeEntry(created.notices, created.notice.id, "On site.", at(10), newId);
    if (!second.ok) throw new Error("add failed");
    const third = addNoticeEntry(second.notices, created.notice.id, "Splicing.", at(20), newId);
    if (!third.ok) throw new Error("add failed");
    expect(third.notice.entries.map((e) => e.text)).toEqual(["Down.", "On site.", "Splicing."]);

    const thread = noticeThread(third.notice);
    expect(thread?.opening.text).toBe("Down.");
    expect(thread?.items.map((item) => [item.entry.text, item.label])).toEqual([["On site.", "UPDATE"], ["Splicing.", "UPDATE"]]);
    expect(thread?.closing).toBeNull();
  });

  it("the same entries arriving newest first give the same thread", () => {
    const stored = [entry("a", 0), entry("b", 10), entry("c", 20)];
    const forwards = noticeThread({ status: "open", entries: stored });
    const backwards = noticeThread({ status: "open", entries: [...stored].reverse() });
    expect(backwards).toEqual(forwards);
    expect(backwards?.opening.id).toBe("a");
    expect(idsOf(backwards?.items ?? [])).toEqual(["b", "c"]);
  });

  it("entries with the same time keep their stored order; the list given is not changed", () => {
    const stored = [entry("a", 0), entry("b", 0), entry("c", 0)];
    const before = JSON.stringify(stored);
    expect(idsOf(noticeThread({ status: "open", entries: stored })?.items ?? [])).toEqual(["b", "c"]);
    expect(JSON.stringify(stored)).toBe(before);
  });

  it("a closed notice: the closing message is RESOLVED and last, the others are UPDATEs", () => {
    const closed = closeNotice([make({ entries: [entry("a", 0), entry("b", 10)] })], "n1", "All fixed.", at(30), ids());
    if (!closed.ok) throw new Error("close failed");
    const thread = noticeThread(closed.notice);
    expect(thread?.opening.id).toBe("a");
    expect(thread?.items.map((item) => [item.entry.text, item.label])).toEqual([["text b", "UPDATE"], ["All fixed.", "RESOLVED"]]);
    expect(thread?.closing?.text).toBe("All fixed.");
    expect(thread?.updates.map((e) => e.id)).toEqual(["b"]);
  });

  it("opening plus closing only: no updates, one RESOLVED", () => {
    const thread = noticeThread({ status: "resolved", entries: [entry("a", 0), entry("z", 5, true)] });
    expect(thread?.updates).toEqual([]);
    expect(thread?.items.map((item) => [item.entry.id, item.label])).toEqual([["z", "RESOLVED"]]);
  });

  it("the public shape (no closing flag is ever sent): the newest message of a closed notice is RESOLVED", () => {
    const closed = closeNotice([make({ entries: [entry("a", 0), entry("b", 10)] })], "n1", "All fixed.", at(30), ids());
    if (!closed.ok) throw new Error("close failed");
    const [visitor] = toPublicNotices(closed.notices, at(31));
    expect(visitor.entries.some((e) => "closing" in e)).toBe(false);
    const thread = noticeThread(visitor);
    const staff = noticeThread(closed.notice);
    expect(thread?.items.map((item) => [item.entry.text, item.label])).toEqual(staff?.items.map((item) => [item.entry.text, item.label]));
  });

  it("a closed notice with a single entry has an opening and nothing RESOLVED", () => {
    const thread = noticeThread(make({ status: "resolved", resolvedAt: NOW }));
    expect(thread?.items).toEqual([]);
    expect(thread?.closing).toBeNull();
  });

  it("after a reopen nothing is RESOLVED: the old closing message reads as an update", () => {
    const closed = closeNotice([make()], "n1", "It came back.", at(5), ids());
    if (!closed.ok) throw new Error("close failed");
    const reopened = reopenNotice(closed.notices, "n1");
    if (!reopened.ok) throw new Error("reopen failed");
    const thread = noticeThread(reopened.notice);
    expect(thread?.closing).toBeNull();
    expect(thread?.items.map((item) => item.label)).toEqual(["UPDATE"]);
  });

  it("the most a notice can hold (30 entries plus the closing one): 29 UPDATEs then RESOLVED", () => {
    const full = make({ entries: Array.from({ length: MAX_ENTRIES_PER_NOTICE }, (_, i) => entry(`e${i}`, i)) });
    const open = noticeThread(full);
    expect(open?.items).toHaveLength(MAX_ENTRIES_PER_NOTICE - 1);
    expect(open?.items.every((item) => item.label === "UPDATE")).toBe(true);

    const closed = closeNotice([full], "n1", "Done.", at(99), ids());
    if (!closed.ok) throw new Error("close failed");
    const thread = noticeThread(closed.notice);
    expect(thread?.opening.id).toBe("e0");
    expect(thread?.items).toHaveLength(MAX_ENTRIES_PER_NOTICE);
    expect(thread?.items.filter((item) => item.label === "RESOLVED").map((item) => item.entry.text)).toEqual(["Done."]);
    expect(thread?.items[thread.items.length - 1].label).toBe("RESOLVED");
    expect(idsOf(thread?.items ?? []).slice(0, 3)).toEqual(["e1", "e2", "e3"]);
  });
});
