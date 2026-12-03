import { describe, it, expect } from "vitest";
import {
  CLOSING_MESSAGES,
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
  createNoticeSchema,
  deleteNotice,
  editNoticeEntry,
  entryTextSchema,
  maintenancePhase,
  noticeEndedAt,
  noticeLevel,
  noticePatchSchema,
  noticeTypeLabel,
  parseStoredNotices,
  reopenNotice,
  sanitisePublicNotices,
  setNoticeSchedule,
  toPublicNotices,
  type Notice,
} from "@/lib/status-notices";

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
      category: "outage", kind: "full", services: ["Fibre"], area: "North field, Southgate",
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
    expect(Object.keys(out).sort()).toEqual(["area", "category", "kind", "scheduledEnd", "scheduledStart", "services", "text"]);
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
      id: "id-1", category: "outage", kind: "partial", services: ["Fibre", "Voice"], area: "Northfield", status: "open",
      createdAt: NOW, resolvedAt: null, scheduledStart: null, scheduledEnd: null, entries: [{ id: "id-2", text: "Slow.", at: NOW }],
    });
  });

  it("keeps only the newest MAX_NOTICES", () => {
    const full = Array.from({ length: MAX_NOTICES }, (_, i) => make({ id: `old-${i}` }));
    const result = createNotice(full, schema.parse({ category: "info", services: ["Core"], text: "Hi" }), NOW, ids());
    if (!result.ok) throw new Error("expected ok");
    expect(result.notices).toHaveLength(MAX_NOTICES);
    expect(result.notices[0].id).toBe("id-1");
    expect(result.notices.some((n) => n.id === `old-${MAX_NOTICES - 1}`)).toBe(false);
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
      { id: "id-1", text: "This issue has been resolved. Services are back to normal.", at: later },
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
    expect(parseStoredNotices(Array.from({ length: 500 }, (_, i) => make({ id: `n${i}` })))).toHaveLength(MAX_NOTICES);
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
      ["area", "category", "createdAt", "entries", "id", "kind", "resolvedAt", "scheduledEnd", "scheduledStart", "services", "status"],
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
