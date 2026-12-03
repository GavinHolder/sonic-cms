/**
 * Telegram status bot — the conversation with a LINKED account. Pure state machine.
 *
 * converse(session, event, deps) → the next session and the messages to send.
 * It never talks to Telegram, the database or the notices file itself: reading
 * notices and every write go through `deps`, which lib/telegram/bot.ts wires to
 * the same validation and the same functions the admin API uses.
 *
 * BUTTONS: Telegram sends back a button's `callback_data`, at most 64 bytes.
 * Every button here carries a short random token only; what the token means is
 * kept in the session. Tokens are replaced each time a message with buttons is
 * built, so a button on an older message no longer means anything and can never
 * act on a different notice than the one it was shown for.
 *
 * FAILURE MODES:
 * - Sessions live in server memory (lib/telegram/bot.ts) and end after 15 idle
 *   minutes. If the server restarts mid-way the session is gone: the person is
 *   told nothing was posted and starts again from the menu. Nothing is saved
 *   until "Post" / a typed update / a closing message, so a lost session can
 *   never leave a half-written notice.
 * - A button from an old message, or pressed after the session ended → "out of
 *   date", current step (or the menu) is shown again, nothing changes.
 * - A write is refused (validation, notice already resolved or deleted, store
 *   unreadable) → the reason is shown in plain words and nothing changes.
 */

import {
  CLOSING_MESSAGES,
  GENERAL_SERVICE,
  KINDS_BY_CATEGORY,
  MAINTENANCE_PHASE_LABELS,
  MAX_NOTICE_AREA,
  NOTICE_CATEGORY_LABELS,
  NOTICE_KIND_LABELS,
  checkNoticeServices,
  cleanLine,
  maintenancePhase,
  noticeTypeLabel,
  type Notice,
  type NoticeCategory,
  type NoticeKind,
} from "@/lib/status-notices";
import type { InlineKeyboard } from "./client";
import { TIME_EXAMPLE, describeTimeProblem, formatInTimezone, parseLocalTime } from "./time";

export const SESSION_IDLE_MS = 15 * 60 * 1000;
/** Longest button label sent. Telegram cuts long labels off on small screens. */
export const MAX_BUTTON_LABEL = 48;
/** Most open notices offered as buttons in the menu. */
export const MAX_MENU_NOTICES = 20;

export type Step =
  | "menu" | "notice" | "addUpdate" | "closeChoose" | "closeText" | "endTime"
  | "newCategory" | "newKind" | "newServices" | "newArea" | "newStart" | "newEnd" | "newText" | "newConfirm";

export type ButtonAction =
  | { a: "refresh" } | { a: "new" } | { a: "open"; id: string }
  | { a: "addUpdate" } | { a: "close" } | { a: "closeDefault" } | { a: "closeOwn" } | { a: "endTime" } | { a: "noEnd" }
  | { a: "category"; v: NoticeCategory } | { a: "kind"; v: NoticeKind } | { a: "service"; i: number } | { a: "servicesDone" }
  | { a: "skipArea" } | { a: "startNow" } | { a: "noStart" } | { a: "post" }
  | { a: "back" } | { a: "cancel" };

export interface Draft {
  category: NoticeCategory | null;
  kind: NoticeKind | null;
  /** Names offered as buttons when the services step was opened (known services, then "General"). */
  offered: string[];
  services: string[];
  area: string;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  text: string;
}

export interface Session {
  step: Step;
  /** When the person last did something (epoch ms). Idle sessions end after SESSION_IDLE_MS. */
  touchedAt: number;
  /** Meaning of each button token on the most recent message with buttons. */
  buttons: Record<string, ButtonAction>;
  /** The notice being viewed, updated or closed. */
  noticeId: string | null;
  draft: Draft;
}

export type BotEvent = { kind: "text"; text: string } | { kind: "button"; token: string };
export interface Reply { text: string; keyboard?: InlineKeyboard }
export type WriteOutcome = { ok: true; notice: Notice } | { ok: false; message: string };
export type CheckedText = { ok: true; text: string } | { ok: false; message: string };

export interface CreateRequest {
  category: NoticeCategory;
  kind: NoticeKind | null;
  services: string[];
  area: string;
  text: string;
  scheduledStart: string | null;
  scheduledEnd: string | null;
}

export interface ConversationDeps {
  now: () => number;
  timezone: string;
  /** A new opaque button token. */
  newToken: () => string;
  readNotices: () => Promise<Notice[]>;
  /** The services staff may choose (without "General"). */
  knownServices: () => Promise<string[]>;
  /** The message rules of the admin screen (cleaning, required, maximum length). */
  checkMessage: (text: string) => CheckedText;
  createNotice: (input: CreateRequest) => Promise<WriteOutcome>;
  addEntry: (noticeId: string, text: string) => Promise<WriteOutcome>;
  closeNotice: (noticeId: string, message: string) => Promise<WriteOutcome>;
  setSchedule: (noticeId: string, start: string | null, end: string | null) => Promise<WriteOutcome>;
}

export interface ConversationResult { session: Session; replies: Reply[] }

const EMPTY_DRAFT: Draft = { category: null, kind: null, offered: [], services: [], area: "", scheduledStart: null, scheduledEnd: null, text: "" };

export const HELP_TEXT = [
  "This bot posts updates to the network status page.",
  "",
  "/status  current notices, add an update or close one",
  "/new  post a new issue",
  "/cancel  stop what you are doing",
  "/help  this message",
].join("\n");

/** One line, cut to `max` characters with an ellipsis. */
export function truncateLabel(label: string, max: number = MAX_BUTTON_LABEL): string {
  const line = cleanLine(label);
  const chars = Array.from(line);
  return chars.length <= max ? line : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

/** "Full outage • Fibre • Northfield", cut to fit a button. */
export function noticeButtonLabel(notice: Pick<Notice, "category" | "kind" | "services" | "area">): string {
  const parts = [noticeTypeLabel(notice), notice.services.join(", "), notice.area].filter((part) => part !== "");
  return truncateLabel(parts.join(" • "));
}

export function isSessionExpired(session: Session, now: number): boolean {
  return now - session.touchedAt > SESSION_IDLE_MS;
}

function newSession(now: number): Session {
  return { step: "menu", touchedAt: now, buttons: {}, noticeId: null, draft: EMPTY_DRAFT };
}

/** Builds one keyboard and the token → action map that goes with it. */
function keyboardBuilder(deps: ConversationDeps) {
  const buttons: Record<string, ButtonAction> = {};
  const rows: InlineKeyboard = [];
  const button = (text: string, action: ButtonAction) => {
    const token = deps.newToken();
    buttons[token] = action;
    return { text: truncateLabel(text), callback_data: token };
  };
  return {
    row: (...items: Array<[string, ButtonAction]>) => { rows.push(items.map(([text, action]) => button(text, action))); },
    backAndCancel: () => { rows.push([button("Back", { a: "back" }), button("Cancel", { a: "cancel" })]); },
    done: () => ({ keyboard: rows, buttons }),
  };
}

function isMaintenance(draft: Draft): boolean {
  return draft.category === "maintenance";
}

function scheduleLines(start: string | null, end: string | null, timezone: string): string[] {
  return [
    `Starts: ${start === null ? "not set" : formatInTimezone(start, timezone)}`,
    `Ends: ${end === null ? "no end time" : formatInTimezone(end, timezone)}`,
  ];
}

function noticeSummary(notice: Notice, deps: ConversationDeps): string {
  const last = notice.entries[notice.entries.length - 1];
  const lines = [noticeTypeLabel(notice), `Services: ${notice.services.join(", ")}`];
  if (notice.area !== "") lines.push(`Area: ${notice.area}`);
  if (notice.category === "maintenance") {
    lines.push(`Status: ${MAINTENANCE_PHASE_LABELS[maintenancePhase(notice, deps.now())]}`);
    lines.push(...scheduleLines(notice.scheduledStart, notice.scheduledEnd, deps.timezone));
  }
  if (last) lines.push("", `Last update (${formatInTimezone(last.at, deps.timezone)}):`, last.text);
  return lines.join("\n");
}

function draftSummary(draft: Draft, deps: ConversationDeps): string {
  const type = draft.category === null ? "" : noticeTypeLabel({ category: draft.category, kind: draft.kind });
  const lines = [type, `Services: ${draft.services.join(", ")}`, `Area: ${draft.area === "" ? "not given" : draft.area}`];
  if (isMaintenance(draft)) lines.push(...scheduleLines(draft.scheduledStart, draft.scheduledEnd, deps.timezone));
  lines.push("", "Message:", draft.text);
  return lines.join("\n");
}

const timeHint = (deps: ConversationDeps) => `Type it like this: ${TIME_EXAMPLE} (${deps.timezone} time).`;

/** The message and buttons for the session's current step. Returns the session with the new button tokens. */
async function show(session: Session, deps: ConversationDeps, lead?: string): Promise<ConversationResult> {
  const k = keyboardBuilder(deps);
  const draft = session.draft;
  let text = "";
  let next = session;

  if (session.step === "notice" || session.step === "closeChoose") {
    const notice = (await deps.readNotices()).find((n) => n.id === session.noticeId && n.status === "open");
    if (!notice) return show({ ...session, step: "menu", noticeId: null }, deps, "That notice is no longer open.");
    if (session.step === "notice") {
      text = noticeSummary(notice, deps);
      k.row(["Add update", { a: "addUpdate" }]);
      k.row([notice.category === "maintenance" ? "Mark maintenance completed" : "Mark resolved", { a: "close" }]);
      if (notice.category === "maintenance") k.row(["Change end time", { a: "endTime" }]);
      k.row(["Back", { a: "back" }]);
    } else {
      text = `Closing message:\n${CLOSING_MESSAGES[notice.category]}`;
      k.row(["Use this message", { a: "closeDefault" }], ["Write my own", { a: "closeOwn" }]);
      k.backAndCancel();
    }
  } else if (session.step === "menu") {
    const open = (await deps.readNotices()).filter((n) => n.status === "open").sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const listed = open.slice(0, MAX_MENU_NOTICES);
    text = open.length === 0
      ? "There are no open notices."
      : `Open notices: ${open.length}${open.length > listed.length ? ` (showing the newest ${listed.length})` : ""}. Choose one to update or close it.`;
    for (const notice of listed) k.row([noticeButtonLabel(notice), { a: "open", id: notice.id }]);
    k.row(["➕ New issue", { a: "new" }], ["Refresh", { a: "refresh" }]);
    next = { ...session, noticeId: null, draft: EMPTY_DRAFT };
  } else if (session.step === "addUpdate") {
    text = "Type the update. It is posted as soon as you send it.";
    k.backAndCancel();
  } else if (session.step === "closeText") {
    text = "Type the closing message. The notice is closed as soon as you send it.";
    k.backAndCancel();
  } else if (session.step === "endTime") {
    text = `When does the maintenance end? ${timeHint(deps)}`;
    k.row(["No end time", { a: "noEnd" }]);
    k.backAndCancel();
  } else if (session.step === "newCategory") {
    text = "New issue. What kind is it?";
    k.row([NOTICE_CATEGORY_LABELS.outage, { a: "category", v: "outage" }], [NOTICE_CATEGORY_LABELS.maintenance, { a: "category", v: "maintenance" }]);
    k.row([NOTICE_CATEGORY_LABELS.info, { a: "category", v: "info" }]);
    k.backAndCancel();
  } else if (session.step === "newKind") {
    text = "Which type?";
    k.row(...KINDS_BY_CATEGORY[draft.category ?? "outage"].map((kind): [string, ButtonAction] => [NOTICE_KIND_LABELS[kind], { a: "kind", v: kind }]));
    k.backAndCancel();
  } else if (session.step === "newServices") {
    text = `Which services are affected? Tap to select, then Done.\nSelected: ${draft.services.length === 0 ? "none" : draft.services.join(", ")}`;
    for (let i = 0; i < draft.offered.length; i += 2) {
      k.row(...draft.offered.slice(i, i + 2).map((name, offset): [string, ButtonAction] => [
        `${draft.services.includes(name) ? "✓ " : ""}${name}`, { a: "service", i: i + offset },
      ]));
    }
    k.row(["Done", { a: "servicesDone" }]);
    k.backAndCancel();
  } else if (session.step === "newArea") {
    text = "Type the area affected, or Skip.";
    k.row(["Skip", { a: "skipArea" }]);
    k.backAndCancel();
  } else if (session.step === "newStart") {
    text = `When does the maintenance start? ${timeHint(deps)}`;
    k.row(...(draft.kind === "planned"
      ? [["Now", { a: "startNow" }] as [string, ButtonAction]]
      : [["Now", { a: "startNow" }] as [string, ButtonAction], ["No start time", { a: "noStart" }] as [string, ButtonAction]]));
    k.backAndCancel();
  } else if (session.step === "newEnd") {
    text = `When does it end? ${timeHint(deps)}`;
    k.row(["No end time", { a: "noEnd" }]);
    k.backAndCancel();
  } else if (session.step === "newText") {
    text = "Type the message visitors will read.";
    k.backAndCancel();
  } else {
    text = `Check before posting:\n\n${draftSummary(draft, deps)}`;
    k.row(["Post", { a: "post" }]);
    k.backAndCancel();
  }

  const built = k.done();
  return {
    session: { ...next, buttons: built.buttons, touchedAt: deps.now() },
    replies: [{ text: lead ? `${lead}\n\n${text}` : text, keyboard: built.keyboard }],
  };
}

const goTo = (session: Session, step: Step, deps: ConversationDeps, lead?: string, changes: Partial<Session> = {}) =>
  show({ ...session, ...changes, step }, deps, lead);

const withDraft = (session: Session, changes: Partial<Draft>): Session => ({ ...session, draft: { ...session.draft, ...changes } });

/** Where "Back" leads from each step. */
function previousStep(session: Session): Step {
  const draft = session.draft;
  switch (session.step) {
    case "addUpdate": case "closeChoose": case "endTime": return "notice";
    case "closeText": return "closeChoose";
    case "newKind": return "newCategory";
    case "newServices": return draft.category === "info" ? "newCategory" : "newKind";
    case "newArea": return "newServices";
    case "newStart": return "newArea";
    case "newEnd": return "newStart";
    case "newText": return isMaintenance(draft) ? "newEnd" : "newArea";
    case "newConfirm": return "newText";
    default: return "menu";
  }
}

/**
 * THE AREA STEP. The one place the bot takes the "area affected" for a new
 * notice: `typed` is what the person sent, or null for "Skip". The area is a
 * single free-text line, the same shape the admin form saves. To offer a
 * pick-list here later, change this function and the "newArea" message in show().
 */
function collectArea(session: Session, typed: string | null, deps: ConversationDeps): Promise<ConversationResult> {
  const area = typed === null ? "" : cleanLine(typed);
  if (area.length > MAX_NOTICE_AREA) return show(session, deps, `The area can be at most ${MAX_NOTICE_AREA} characters.`);
  return goTo(withDraft(session, { area }), isMaintenance(session.draft) ? "newStart" : "newText", deps);
}

async function finish(session: Session, deps: ConversationDeps, outcome: WriteOutcome, done: (at: string) => string): Promise<ConversationResult> {
  if (!outcome.ok) return show(session, deps, `Not saved. ${outcome.message}`);
  const entries = outcome.notice.entries;
  const at = entries.length > 0 ? entries[entries.length - 1].at : outcome.notice.createdAt;
  return goTo(session, "menu", deps, done(formatInTimezone(at, deps.timezone)));
}

async function onButton(session: Session, action: ButtonAction, deps: ConversationDeps): Promise<ConversationResult> {
  const draft = session.draft;
  const noticeId = session.noticeId ?? "";
  switch (action.a) {
    case "cancel": return goTo(session, "menu", deps, "Cancelled. Nothing was posted.");
    case "back": return goTo(session, previousStep(session), deps);
    case "refresh": return goTo(session, "menu", deps);
    case "open": return goTo(session, "notice", deps, undefined, { noticeId: action.id });
    case "new": return goTo(session, "newCategory", deps, undefined, { noticeId: null, draft: EMPTY_DRAFT });
    case "addUpdate": return goTo(session, "addUpdate", deps);
    case "close": return goTo(session, "closeChoose", deps);
    case "closeOwn": return goTo(session, "closeText", deps);
    case "endTime": return goTo(session, "endTime", deps);
    case "closeDefault": {
      const notice = (await deps.readNotices()).find((n) => n.id === noticeId);
      if (!notice) return goTo(session, "menu", deps, "That notice is no longer open.");
      return finish(session, deps, await deps.closeNotice(noticeId, CLOSING_MESSAGES[notice.category]), (at) => `Closed at ${at}.`);
    }
    case "noEnd": {
      if (session.step === "newEnd") return goTo(withDraft(session, { scheduledEnd: null }), "newText", deps);
      const notice = (await deps.readNotices()).find((n) => n.id === noticeId);
      if (!notice) return goTo(session, "menu", deps, "That notice is no longer open.");
      const outcome = await deps.setSchedule(noticeId, notice.scheduledStart, null);
      return outcome.ok ? goTo(session, "notice", deps, "End time removed.") : show(session, deps, `Not saved. ${outcome.message}`);
    }
    case "category": {
      const offered = [...(await deps.knownServices()).filter((name) => name !== GENERAL_SERVICE).slice(0, 40), GENERAL_SERVICE];
      const next = withDraft({ ...session, draft: EMPTY_DRAFT }, { category: action.v, offered });
      return goTo(next, action.v === "info" ? "newServices" : "newKind", deps);
    }
    case "kind": {
      if (draft.category === null || !KINDS_BY_CATEGORY[draft.category].includes(action.v)) return show(session, deps, "Choose one of the types below.");
      return goTo(withDraft(session, { kind: action.v }), "newServices", deps);
    }
    case "service": {
      const name = draft.offered[action.i];
      if (name === undefined) return show(session, deps);
      const services = draft.services.includes(name) ? draft.services.filter((s) => s !== name) : [...draft.services, name];
      return show(withDraft(session, { services }), deps);
    }
    case "servicesDone": {
      // The same check the API applies; `offered` minus "General" is the list of known names.
      const checked = checkNoticeServices(draft.services, draft.offered.filter((name) => name !== GENERAL_SERVICE));
      if (!checked.ok) return show(session, deps, checked.reason);
      return goTo(withDraft(session, { services: checked.services }), "newArea", deps);
    }
    case "skipArea": return collectArea(session, null, deps);
    case "startNow": return goTo(withDraft(session, { scheduledStart: new Date(deps.now()).toISOString() }), "newEnd", deps);
    case "noStart": {
      if (draft.kind === "planned") return show(session, deps, "Planned maintenance needs a start time.");
      return goTo(withDraft(session, { scheduledStart: null }), "newEnd", deps);
    }
    case "post": {
      if (draft.category === null) return goTo(session, "menu", deps);
      const outcome = await deps.createNotice({
        category: draft.category, kind: draft.kind, services: draft.services, area: draft.area,
        text: draft.text, scheduledStart: draft.scheduledStart, scheduledEnd: draft.scheduledEnd,
      });
      return finish(session, deps, outcome, (at) => `Posted at ${at}. It is now on the network status page.`);
    }
  }
}

/** Steps where the next text message is the answer. Everywhere else text is "unrecognised". */
const TEXT_STEPS: ReadonlySet<Step> = new Set<Step>(["addUpdate", "closeText", "endTime", "newArea", "newStart", "newEnd", "newText"]);

async function onText(session: Session, raw: string, deps: ConversationDeps): Promise<ConversationResult> {
  const typed = raw.trim();
  const command = typed.startsWith("/") ? typed.split(/[\s@]/)[0].toLowerCase() : "";
  if (command === "/cancel") {
    return goTo(session, "menu", deps, session.step === "menu" ? "There is nothing to cancel." : "Cancelled. Nothing was posted.");
  }
  if (command === "/start" || command === "/help") {
    const shown = await show(session, deps);
    return { session: shown.session, replies: [{ text: HELP_TEXT }, ...shown.replies] };
  }
  if (command === "/status") return goTo(session, "menu", deps);
  if (command === "/new") return goTo(session, "newCategory", deps, undefined, { noticeId: null, draft: EMPTY_DRAFT });
  if (command !== "") return show(session, deps, "That command is not known. Send /help to see what the bot can do.");

  if (!TEXT_STEPS.has(session.step)) {
    // Idle: any other text shows the current notices. In a step that is answered with buttons: say so.
    return session.step === "menu" ? show(session, deps) : show(session, deps, "Use the buttons below.");
  }

  const noticeId = session.noticeId ?? "";
  const draft = session.draft;
  if (session.step === "addUpdate" || session.step === "closeText" || session.step === "newText") {
    const checked = deps.checkMessage(raw);
    if (!checked.ok) return show(session, deps, checked.message);
    if (session.step === "newText") return goTo(withDraft(session, { text: checked.text }), "newConfirm", deps);
    return session.step === "addUpdate"
      ? finish(session, deps, await deps.addEntry(noticeId, checked.text), (at) => `Update posted at ${at}.`)
      : finish(session, deps, await deps.closeNotice(noticeId, checked.text), (at) => `Closed at ${at}.`);
  }
  if (session.step === "newArea") return collectArea(session, raw, deps);

  // The remaining text steps are times.
  const time = parseLocalTime(typed, deps.timezone);
  if (!time.ok) return show(session, deps, describeTimeProblem(time.reason));
  if (session.step === "newStart") return goTo(withDraft(session, { scheduledStart: time.iso }), "newEnd", deps);
  if (session.step === "newEnd") {
    if (draft.scheduledStart !== null && Date.parse(time.iso) <= Date.parse(draft.scheduledStart)) {
      return show(session, deps, "The end must be after the start.");
    }
    return goTo(withDraft(session, { scheduledEnd: time.iso }), "newText", deps);
  }
  const notice = (await deps.readNotices()).find((n) => n.id === noticeId);
  if (!notice) return goTo(session, "menu", deps, "That notice is no longer open.");
  const outcome = await deps.setSchedule(noticeId, notice.scheduledStart, time.iso);
  return outcome.ok
    ? goTo(session, "notice", deps, `End time changed to ${formatInTimezone(time.iso, deps.timezone)}.`)
    : show(session, deps, `Not saved. ${outcome.message}`);
}

/**
 * One step of the conversation. `session` is what was kept for this chat (or
 * undefined). Always returns a session to keep and at least one reply.
 */
export async function converse(session: Session | undefined, event: BotEvent, deps: ConversationDeps): Promise<ConversationResult> {
  const now = deps.now();
  if (!session || isSessionExpired(session, now)) {
    const fresh = newSession(now);
    const lostWork = session !== undefined && session.step !== "menu" && session.step !== "notice";
    if (event.kind === "button") {
      return show(fresh, deps, lostWork ? "That took too long, so it was cancelled. Nothing was posted." : "Those buttons are out of date. Here is the current list.");
    }
    if (lostWork && !event.text.trim().startsWith("/")) return show(fresh, deps, "That took too long, so it was cancelled. Nothing was posted.");
    return onText(fresh, event.text, deps);
  }
  const current = { ...session, touchedAt: now };
  if (event.kind === "text") return onText(current, event.text, deps);
  // An own-property check: the token comes from Telegram and must never resolve to something inherited.
  if (!Object.prototype.hasOwnProperty.call(current.buttons, event.token)) return show(current, deps, "Those buttons are out of date.");
  return onButton(current, current.buttons[event.token], deps);
}
