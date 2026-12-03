/**
 * Telegram Bot API — the one small typed client. Server only.
 *
 * ASSUMPTIONS:
 * 1. Every call goes to the fixed host https://api.telegram.org and nowhere else.
 *    The token is part of the URL path, so it is shape-checked first
 *    (isBotTokenShape) and can never carry a slash, a dot-dot or a host.
 * 2. Callers hold the token; this file never stores it and never logs it.
 *
 * FAILURE MODES:
 * - Telegram unreachable or slower than the timeout → TelegramError("unreachable").
 * - The server keeps its connection to Telegram open between calls. After an idle
 *   spell that connection can be dead, and the next request then fails before any
 *   answer arrives. Such a request is sent once more on a fresh connection. A
 *   timeout is never sent again (the first attempt may have been delivered), and
 *   neither is an answer that arrived but could not be read.
 * - Every final "unreachable" failure writes one line to the server log: the
 *   method, the error's name and its low-level code. Never its message or the URL.
 * - Telegram answers ok:false → TelegramError with its error code and its
 *   description, with the token removed in case Telegram ever echoes it.
 * - A redirect is treated as a failure (redirect: "error"): the token must not
 *   follow a redirect to another host.
 * - Malformed token → TelegramError("token") before any request is made.
 */

const API_ORIGIN = "https://api.telegram.org";
const TIMEOUT_MS = 8000;
/** Pause before the one retry of a request that never got an answer. */
const RETRY_DELAY_MS = 150;

/** What a real token looks like: the bot's numeric id, a colon, then a URL-safe secret. */
const TOKEN_SHAPE = /^\d{5,15}:[A-Za-z0-9_-]{30,80}$/;

export function isBotTokenShape(value: unknown): value is string {
  return typeof value === "string" && TOKEN_SHAPE.test(value);
}

export type TelegramErrorKind = "token" | "unreachable" | "api";

/** Why an "unreachable" error happened: no connection, no answer in time, or an answer that was not JSON. */
export type TelegramUnreachableReason = "network" | "timeout" | "malformed";

export class TelegramError extends Error {
  readonly kind: TelegramErrorKind;
  /** Telegram's own error code (401, 403, 429...) when it answered; null otherwise. */
  readonly code: number | null;
  /** Set only on kind "unreachable". For the server's own use; people see the same words for all three. */
  readonly reason: TelegramUnreachableReason | null;
  constructor(kind: TelegramErrorKind, message: string, code: number | null = null, reason: TelegramUnreachableReason | null = null) {
    super(message);
    this.name = "TelegramError";
    this.kind = kind;
    this.code = code;
    this.reason = reason;
  }
}

/** A Telegram error in plain words, safe to show to an administrator or a chat. Never contains the token. */
export function describeTelegramError(error: unknown): string {
  if (!(error instanceof TelegramError)) return "Something went wrong talking to Telegram. Try again.";
  if (error.kind === "token") return "That does not look like a bot token. Copy the whole token from BotFather and try again.";
  if (error.kind === "unreachable") return "Telegram could not be reached. Check the server's internet connection and try again.";
  if (error.code === 401 || error.code === 404) return "Telegram did not accept this token. Check that you copied all of it, or create a new token in BotFather.";
  if (error.code === 403) return "Telegram refused to deliver the message. The person has blocked the bot or has not pressed Start.";
  if (error.code === 429) return "Telegram is limiting how fast the bot may send. Wait a minute and try again.";
  return `Telegram said: ${error.message}`;
}

export interface TelegramBotInfo { id: number; name: string; username: string }
export interface TelegramWebhookInfo { url: string; pendingUpdates: number; lastErrorAt: string | null; lastError: string | null }
export interface InlineButton { text: string; callback_data: string }
export type InlineKeyboard = InlineButton[][];

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

const isTimeout = (error: unknown) => error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");

/**
 * Give up on a call that got no usable answer. Writes ONE line to the server log.
 * The underlying error's message can carry the request URL (and so the token), so
 * only its name and its low-level code (for example ECONNRESET) are ever written.
 */
function unreachable(method: string, error: unknown, reason: TelegramUnreachableReason): TelegramError {
  const name = error instanceof Error ? error.name : "Error";
  const cause = error instanceof Error ? record(error.cause).code : undefined;
  const code = typeof cause === "string" && /^[A-Z0-9_]{1,40}$/.test(cause) ? ` ${cause}` : "";
  console.error(`[telegram] ${method} failed: ${/^[A-Za-z]{1,40}$/.test(name) ? name : "Error"}${code}`);
  return new TelegramError("unreachable", "Telegram could not be reached.", null, reason);
}

async function call(token: string, method: string, params: Record<string, unknown>): Promise<unknown> {
  if (!isBotTokenShape(token)) throw new TelegramError("token", "Malformed bot token.");
  const send = () =>
    fetch(`${API_ORIGIN}/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(params),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  let res: Response;
  try {
    res = await send();
  } catch (first) {
    // No answer at all. A timeout is not sent again: the request may have been delivered.
    if (isTimeout(first)) throw unreachable(method, first, "timeout");
    // Most often a kept-open connection that died while idle: once more, on a fresh request.
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    try {
      res = await send();
    } catch (second) {
      throw unreachable(method, second, isTimeout(second) ? "timeout" : "network");
    }
  }

  let body: Record<string, unknown>;
  try {
    body = record(await res.json());
  } catch (error) {
    // An answer arrived but was not JSON: Telegram received the request, so it is never sent again.
    throw unreachable(method, error, "malformed");
  }
  if (body.ok !== true) {
    const description = typeof body.description === "string" ? body.description : "The request was refused.";
    const code = typeof body.error_code === "number" ? body.error_code : null;
    throw new TelegramError("api", description.split(token).join("[token]").slice(0, 200), code);
  }
  return body.result;
}

/** Who this token belongs to. Used to check a token before it is stored. */
export async function getMe(token: string): Promise<TelegramBotInfo> {
  const me = record(await call(token, "getMe", {}));
  if (typeof me.id !== "number" || typeof me.username !== "string" || me.is_bot !== true) {
    throw new TelegramError("api", "Telegram did not describe a bot for this token.");
  }
  return { id: me.id, name: typeof me.first_name === "string" ? me.first_name.slice(0, 80) : me.username, username: me.username.slice(0, 40) };
}

export async function setWebhook(token: string, url: string, secret: string): Promise<void> {
  await call(token, "setWebhook", {
    url,
    secret_token: secret,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true,
    max_connections: 4,
  });
}

export async function deleteWebhook(token: string): Promise<void> {
  await call(token, "deleteWebhook", { drop_pending_updates: true });
}

export async function getWebhookInfo(token: string): Promise<TelegramWebhookInfo> {
  const info = record(await call(token, "getWebhookInfo", {}));
  const lastErrorDate = typeof info.last_error_date === "number" ? new Date(info.last_error_date * 1000).toISOString() : null;
  return {
    url: typeof info.url === "string" ? info.url : "",
    pendingUpdates: typeof info.pending_update_count === "number" ? info.pending_update_count : 0,
    lastErrorAt: lastErrorDate,
    lastError: typeof info.last_error_message === "string" ? info.last_error_message.slice(0, 200) : null,
  };
}

export async function setMyCommands(token: string, commands: Array<{ command: string; description: string }>): Promise<void> {
  await call(token, "setMyCommands", { commands });
}

/**
 * Send a PLAIN TEXT message. No parse_mode is ever set, so nothing in `text`
 * (which can include words typed by other staff) is treated as formatting or a link,
 * and link previews are off.
 */
export async function sendMessage(token: string, chatId: number, text: string, keyboard?: InlineKeyboard): Promise<void> {
  await call(token, "sendMessage", {
    chat_id: chatId,
    text: text.slice(0, 4000),
    link_preview_options: { is_disabled: true },
    ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
  });
}

/** Stops the "loading" state on the button that was pressed. `text`, if any, shows as a brief notice. */
export async function answerCallbackQuery(token: string, callbackQueryId: string, text?: string): Promise<void> {
  await call(token, "answerCallbackQuery", { callback_query_id: callbackQueryId, ...(text ? { text: text.slice(0, 180) } : {}) });
}
