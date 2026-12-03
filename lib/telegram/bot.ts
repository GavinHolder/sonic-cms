/**
 * Telegram status bot — what happens when Telegram calls the webhook. Server only.
 *
 * INVARIANTS:
 * 1. Nothing is read from or written to the status notices unless the message
 *    comes from a PRIVATE chat whose id is in the linked list at that moment
 *    (re-read from the database for every update; nothing is cached).
 * 2. An unlinked chat learns nothing: not a notice, not a service name, not
 *    whether a code was close. It gets the same short refusal, rate limited.
 * 3. Every change to a notice goes through lib/status-notices-actions.ts with
 *    the same schemas the admin API uses. There is no second copy of the rules.
 * 4. Times of entries are the server's, taken when the change is saved. Nothing
 *    a person types (or Telegram sends) can set an entry's time or a notice's id.
 * 5. Every change is written to the audit log with the Telegram chat id and
 *    display name. Message text is never logged.
 * 6. The bot token and webhook secret are never logged, never sent to a browser
 *    and never placed in Plugin.config.
 * 7. Text sent to Telegram is plain text (no parse_mode), so words written by
 *    other staff cannot become formatting or links.
 * 8. With the plugin disabled, or no bot connected, the webhook does nothing.
 *
 * ASSUMPTIONS (processUpdate / handleUpdate):
 * 1. The caller (the webhook route) has already checked the secret header in
 *    constant time. Everything in the update body is still untrusted input.
 * 2. One app container: update de-duplication, sessions and rate limits live in
 *    this process's memory.
 * 3. In a private chat Telegram's chat id equals the sender's user id; an update
 *    where they differ is ignored.
 *
 * FAILURE MODES:
 * - Telegram retries an update (slow answer, network) → its update_id is
 *   remembered, so it is processed once. After a server restart the memory is
 *   empty: a retry that arrives after the restart could be processed again. The
 *   conversation state is also gone then, so a replayed "typed update" lands on
 *   the menu and posts nothing; a replayed button token means nothing.
 * - Server restarts mid-conversation → the session is lost; the person is told
 *   nothing was posted and starts again (lib/telegram/conversation.ts).
 * - A write fails (validation, store unreadable, notice gone) → the person gets
 *   the reason in plain words; nothing is changed; Telegram still gets 200.
 * - Telegram cannot be reached when replying → logged without the token; the
 *   change (if any) has already been saved and audited.
 * - Flood of messages → per-chat limits, then silence; replies to linked people
 *   share one global cap per minute, refusals to everyone else a separate,
 *   smaller one (so strangers cannot use up the replies meant for staff).
 * - Two updates for one chat arrive together (a double tap) → they are handled
 *   one after the other (chatChains), so the second sees what the first did.
 * - Many wrong link codes from many accounts → code attempts are refused for
 *   10 minutes. Unused codes are kept, so staff can still link afterwards.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { auditLog } from "@/lib/audit-log";
import { checkRateLimit } from "@/lib/rate-limit";
import { readStatusNotices } from "@/lib/status-notices-server";
import { getKnownStatusServices } from "@/lib/network-status-fetch";
import { entryTextSchema, noticePatchSchema } from "@/lib/status-notices-schemas";
import { addStatusNoticeEntry, createStatusNotice, currentCreateNoticeSchema, noticePatchAuditAction, patchStatusNotice } from "@/lib/status-notices-actions";
import type { NoticeChange } from "@/lib/status-notices";
import { listCoverageAreaOptions } from "@/lib/coverage-areas";
import { withinCoverageTimeout } from "@/lib/coverage-timeout";
import { TelegramError, answerCallbackQuery, sendMessage } from "./client";
import { converse, isSessionExpired, type BotEvent, type ConversationDeps, type Reply, type Session, type WriteOutcome } from "./conversation";
import { addLink, isLinked, isLinkCodeShape, redeemLinkCode } from "./link-codes";
import { changeBotState, clearWebhookGate, type ConnectedBot } from "./store";

export const PLUGIN_SLUG = "telegram-status-bot";
export const WEBHOOK_PATH = "/api/plugins/telegram-status-bot/webhook";
/** Telegram updates with a text message are a few KB; anything larger is not read. */
export const MAX_UPDATE_BYTES = 64 * 1024;

export const PRIVATE_REPLY = "This bot is private. Ask an administrator for a link code.";
export const GROUP_REPLY = "Message me privately to use this bot.";
export const COOLDOWN_REPLY = "Too many attempts. Wait 10 minutes, then ask an administrator for a new code.";
export const LINKED_REPLY = "You are linked. Send /status to see the current notices.";
export const FULL_REPLY = "This bot already has the maximum number of linked people. Ask an administrator to remove one first.";
export const BUSY_REPLY = "You are going too fast. Wait a minute and try again.";
export const FAILED_REPLY = "Something went wrong. Nothing was changed. Send /status to start again.";

/** Constant-time check of the X-Telegram-Bot-Api-Secret-Token header. Both sides are hashed first so lengths never differ. */
export function secretMatches(given: string | null, expected: string): boolean {
  if (given === null || given === "" || expected === "") return false;
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** A new webhook secret: 32 random bytes, URL-safe (Telegram allows A-Z a-z 0-9 _ -). */
export function generateWebhookSecret(): string {
  return randomBytes(32).toString("base64url");
}

// ── Reading an update ───────────────────────────────────────────────────────

export interface ParsedUpdate {
  updateId: number;
  chatId: number;
  isPrivate: boolean;
  /** Display name and @username of the sender, as Telegram reports them. */
  name: string;
  username: string | null;
  event: BotEvent;
  /** Set for a button press: must be answered so the button stops "loading". */
  callbackQueryId: string | null;
}

function rec(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * The parts of a Telegram update this bot uses, or null when it is not a text
 * message or button press from a person. Only the listed fields are read;
 * everything else in the update is ignored.
 */
export function parseUpdate(raw: unknown): ParsedUpdate | null {
  const update = rec(raw);
  if (!update || typeof update.update_id !== "number" || !Number.isSafeInteger(update.update_id)) return null;
  const callback = rec(update.callback_query);
  const message = rec(callback ? callback.message : update.message);
  const from = rec(callback ? callback.from : message?.from);
  const chat = rec(message?.chat);
  if (!from || !chat || typeof chat.id !== "number" || !Number.isSafeInteger(chat.id)) return null;
  if (typeof from.id !== "number" || from.is_bot === true) return null;

  const isPrivate = chat.type === "private" && chat.id === from.id;
  const first = typeof from.first_name === "string" ? from.first_name : "";
  const last = typeof from.last_name === "string" ? from.last_name : "";
  const name = `${first} ${last}`.replace(/\s+/g, " ").trim().slice(0, 80) || "Unnamed";
  const username = typeof from.username === "string" && /^[A-Za-z0-9_]{1,40}$/.test(from.username) ? from.username : null;
  const base = { updateId: update.update_id, chatId: chat.id, isPrivate, name, username };

  if (callback) {
    if (typeof callback.id !== "string" || callback.id.length > 100) return null;
    const token = typeof callback.data === "string" && callback.data.length <= 64 ? callback.data : "";
    return { ...base, event: { kind: "button", token }, callbackQueryId: callback.id };
  }
  // A photo, sticker or anything else without text counts as an empty message.
  const text = typeof message?.text === "string" ? message.text.slice(0, 4096) : "";
  return { ...base, event: { kind: "text", text }, callbackQueryId: null };
}

// ── Per-process memory ──────────────────────────────────────────────────────

const MAX_REMEMBERED_UPDATES = 2000;
const seenUpdates = new Set<number>();
const sessions = new Map<number, Session>();
/** The update being handled (and any waiting behind it) per chat. An entry is removed when its chain settles. */
const chatChains = new Map<number, Promise<void>>();

/** True the first time an update id is seen. Remembers the most recent 2000. */
function firstSight(updateId: number): boolean {
  if (seenUpdates.has(updateId)) return false;
  seenUpdates.add(updateId);
  if (seenUpdates.size > MAX_REMEMBERED_UPDATES) seenUpdates.delete(seenUpdates.values().next().value as number);
  return true;
}

/** Forget every session, remembered update and (for tests) start clean. Called when the bot is disconnected. */
export function resetBotMemory(): void {
  seenUpdates.clear();
  sessions.clear();
  wrongCodes = [];
  codeTriesBlockedUntil = 0;
  clearWebhookGate();
}

/** End one chat's conversation (used when a linked person is removed). */
export function forgetSession(chatId: number): void {
  sessions.delete(chatId);
}

const allowed = (config: Parameters<typeof checkRateLimit>[1], key: string) => checkRateLimit(key, config).allowed;

// ── Sending ─────────────────────────────────────────────────────────────────

function logTelegramFailure(what: string, error: unknown): void {
  // Kind and code only: never the token, never message text.
  const detail = error instanceof TelegramError ? `${error.kind}${error.code === null ? "" : ` ${error.code}`}` : "unexpected error";
  console.error(`[telegram-bot] ${what} failed: ${detail}`);
}

/** `budget`: replies to linked people use the main one; refusals to anyone else have their own small one. */
async function send(bot: ConnectedBot, chatId: number, reply: Reply, budget: "telegramOutbound" | "telegramRefusalGlobal" = "telegramOutbound"): Promise<void> {
  if (!allowed(budget, "all")) {
    console.error("[telegram-bot] Outgoing message limit reached; a reply was not sent.");
    return;
  }
  try {
    await sendMessage(bot.token, chatId, reply.text, reply.keyboard);
  } catch (error) {
    logTelegramFailure("Sending a reply", error);
  }
}

async function answer(bot: ConnectedBot, update: ParsedUpdate): Promise<void> {
  if (update.callbackQueryId === null) return;
  try {
    await answerCallbackQuery(bot.token, update.callbackQueryId);
  } catch (error) {
    logTelegramFailure("Answering a button press", error);
  }
}

// ── Writes: the same validation and functions as the admin API ──────────────

function firstIssue(error: { issues: Array<{ message: string }> }, fallback: string): string {
  return error.issues[0]?.message ?? fallback;
}

function conversationDeps(bot: ConnectedBot, update: ParsedUpdate, request: Request): ConversationDeps {
  // Stored with each row the bot writes: the linked chat, as in the audit line below.
  const actor = { ref: `telegram:${update.chatId}`, name: update.name };
  const saved = async (action: string, run: () => Promise<NoticeChange>): Promise<WriteOutcome> => {
    let result: NoticeChange;
    try {
      result = await run();
    } catch (error) {
      console.error("[telegram-bot] A notice change could not be saved:", error instanceof Error ? error.name : "error");
      return { ok: false, message: "The updates could not be saved just now. Try again, or use the admin screen." };
    }
    if (!result.ok) return { ok: false, message: result.message };
    await auditLog(request, null, {
      action,
      resource: "status-notice",
      resourceId: result.notice.id,
      details: { via: "telegram", actor: `telegram:${update.chatId}`, chatId: update.chatId, name: update.name },
    });
    return { ok: true, notice: result.notice };
  };
  const patch = async (noticeId: string, raw: unknown): Promise<WriteOutcome> => {
    const parsed = noticePatchSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, message: firstIssue(parsed.error, "That could not be read.") };
    return saved(noticePatchAuditAction(parsed.data), () => patchStatusNotice(noticeId, parsed.data, actor));
  };
  return {
    now: () => Date.now(),
    timezone: bot.state.timezone,
    newToken: () => randomBytes(9).toString("base64url"),
    readNotices: readStatusNotices,
    knownServices: async () => (await getKnownStatusServices()).names,
    // Only what the pick steps show. Rejects on a failure or after the shared time limit; the conversation then asks for typed text.
    coverageAreas: async () => {
      const { fibre, towers } = await withinCoverageTimeout(listCoverageAreaOptions());
      return { fibre, towers };
    },
    checkMessage: (text) => {
      const parsed = entryTextSchema.safeParse({ text });
      return parsed.success ? { ok: true, text: parsed.data.text } : { ok: false, message: firstIssue(parsed.error, "Enter a message.") };
    },
    // `input.placeIds` is checked against the coverage map by the schema, exactly as for the admin form.
    createNotice: async (input) => {
      const schemaFor = await currentCreateNoticeSchema();
      const parsed = (await schemaFor(input)).safeParse(input);
      if (!parsed.success) return { ok: false, message: firstIssue(parsed.error, "Check the details and try again.") };
      return saved("create", () => createStatusNotice(parsed.data, actor));
    },
    addEntry: async (noticeId, text) => {
      const parsed = entryTextSchema.safeParse({ text });
      if (!parsed.success) return { ok: false, message: firstIssue(parsed.error, "Enter a message.") };
      return saved("add_entry", () => addStatusNoticeEntry(noticeId, parsed.data.text, actor));
    },
    closeNotice: (noticeId, message) => patch(noticeId, { status: "resolved", message }),
    setSchedule: (noticeId, start, end) => patch(noticeId, { scheduledStart: start, scheduledEnd: end }),
  };
}

// ── Unlinked chats ──────────────────────────────────────────────────────────

/** Wrong codes from all chats together; past the limit nobody can try a code until the window has passed. Unused codes are kept. */
const WRONG_CODE_LIMIT = 30;
const WRONG_CODE_WINDOW_MS = 10 * 60 * 1000;
let wrongCodes: number[] = [];
let codeTriesBlockedUntil = 0;

async function handleUnlinked(bot: ConnectedBot, update: ParsedUpdate, request: Request): Promise<void> {
  const chatKey = String(update.chatId);
  const refuse = async () => {
    if (allowed("telegramRefusal", chatKey)) await send(bot, update.chatId, { text: PRIVATE_REPLY }, "telegramRefusalGlobal");
  };
  const text = update.event.kind === "text" ? update.event.text.trim() : "";
  // Only something that looks like a code (exactly 8 digits) counts as a code attempt.
  if (!isLinkCodeShape(text)) return refuse();
  const now = Date.now();
  // Too many wrong codes from everyone together: no code is looked at, right or wrong, and the reply is the usual one.
  if (now < codeTriesBlockedUntil) return refuse();

  if (!allowed("telegramLinkTry", chatKey)) {
    if (allowed("telegramOnce", `cooldown:${chatKey}`)) await send(bot, update.chatId, { text: COOLDOWN_REPLY }, "telegramRefusalGlobal");
    return;
  }

  const result: { outcome: "linked" | "wrong" | "full" } = { outcome: "wrong" };
  await changeBotState((state) => {
    const redeemed = redeemLinkCode(state.codes, text, now);
    if (!redeemed.ok) return { ...state, codes: redeemed.codes };
    const added = addLink(state.links, {
      chatId: update.chatId, name: update.name, username: update.username,
      linkedAt: new Date(now).toISOString(), linkedBy: redeemed.createdBy,
    });
    if (!added.ok) {
      result.outcome = "full";
      return null; // the code stays usable once a place is free
    }
    result.outcome = "linked";
    return { ...state, codes: redeemed.codes, links: added.links };
  });

  if (result.outcome === "linked") {
    await auditLog(request, null, {
      action: "telegram_link",
      resource: PLUGIN_SLUG,
      resourceId: chatKey,
      details: { via: "telegram", actor: `telegram:${update.chatId}`, chatId: update.chatId, name: update.name },
    });
    return send(bot, update.chatId, { text: LINKED_REPLY });
  }
  if (result.outcome === "full") return send(bot, update.chatId, { text: FULL_REPLY }, "telegramRefusalGlobal");

  wrongCodes = [...wrongCodes.filter((at) => now - at < WRONG_CODE_WINDOW_MS), now];
  if (wrongCodes.length > WRONG_CODE_LIMIT) {
    wrongCodes = [];
    codeTriesBlockedUntil = now + WRONG_CODE_WINDOW_MS;
    console.error("[telegram-bot] Too many wrong link codes: code attempts are refused for 10 minutes.");
  }
  return refuse();
}

// ── Entry point ─────────────────────────────────────────────────────────────

/**
 * Act on one authenticated update. Never throws: whatever happens, the webhook
 * route answers Telegram with 200 so it does not retry in a loop.
 */
export function handleUpdate(bot: ConnectedBot, update: ParsedUpdate, request: Request): Promise<void> {
  // One at a time per chat: a second update for the same chat waits for the first to finish.
  const chatId = update.chatId;
  const run = (chatChains.get(chatId) ?? Promise.resolve()).then(() => handleInTurn(bot, update, request));
  chatChains.set(chatId, run);
  void run.then(() => {
    if (chatChains.get(chatId) === run) chatChains.delete(chatId);
  });
  return run;
}

/** One update, with no other update for the same chat in progress. Never throws. */
async function handleInTurn(bot: ConnectedBot, update: ParsedUpdate, request: Request): Promise<void> {
  try {
    if (!firstSight(update.updateId)) return;
    await answer(bot, update);

    if (!update.isPrivate) {
      if (allowed("telegramOnce", `group:${update.chatId}`)) await send(bot, update.chatId, { text: GROUP_REPLY }, "telegramRefusalGlobal");
      return;
    }
    if (!isLinked(bot.state.links, update.chatId)) return await handleUnlinked(bot, update, request);

    if (!allowed("telegramAction", String(update.chatId))) {
      if (allowed("telegramOnce", `busy:${update.chatId}`)) await send(bot, update.chatId, { text: BUSY_REPLY });
      return;
    }

    const now = Date.now();
    for (const [chatId, session] of sessions) {
      if (chatId !== update.chatId && isSessionExpired(session, now)) sessions.delete(chatId);
    }
    try {
      const result = await converse(sessions.get(update.chatId), update.event, conversationDeps(bot, update, request));
      sessions.set(update.chatId, result.session);
      for (const reply of result.replies) await send(bot, update.chatId, reply);
    } catch (error) {
      console.error("[telegram-bot] A conversation step failed:", error instanceof Error ? error.name : "error");
      sessions.delete(update.chatId);
      await send(bot, update.chatId, { text: FAILED_REPLY });
    }
  } catch (error) {
    console.error("[telegram-bot] An update could not be handled:", error instanceof Error ? error.name : "error");
  }
}
