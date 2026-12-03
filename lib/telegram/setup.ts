/**
 * Telegram status bot — what the SUPER_ADMIN setup wizard and status panel do.
 * Server only. Every function here is called from a route that has already
 * required SUPER_ADMIN (app/api/plugins/telegram-status-bot/**).
 *
 * ASSUMPTIONS:
 * 1. The webhook address is built from the address the administrator is using
 *    right now (the proxy's X-Forwarded-Proto / X-Forwarded-Host, else Host),
 *    because that address demonstrably reaches this server. The project has no
 *    single stored "public origin": the SEO canonical base and the Google
 *    redirect base are both optional and can point elsewhere. The wizard shows
 *    the exact address and the server only registers it if the administrator
 *    sends the same address back.
 * 2. The reverse proxy overwrites X-Forwarded-* from clients (see the trust
 *    model in lib/rate-limit.ts).
 *
 * FAILURE MODES:
 * - Admin opened over http, localhost or an IP address → refused with a plain
 *   message; nothing is stored and Telegram is not called.
 * - Telegram rejects the token or the webhook → nothing is stored; the reason
 *   is returned in plain words without the token.
 * - Webhook registered but the database write then fails → Telegram calls with
 *   a secret this server does not have; the webhook answers 404 and nothing
 *   happens. Running "Connect" again fixes it.
 * - Token replaced with one for a DIFFERENT bot → linked people are removed
 *   (they have never opened the new bot, so it could not message them).
 */

import prisma from "@/lib/prisma";
import { isEncryptionConfigured } from "@/lib/crypto";
import { getPlugin, updatePluginConfig } from "@/lib/plugins/registry";
import { PLUGIN_SLUG, WEBHOOK_PATH, forgetSession, generateWebhookSecret, resetBotMemory } from "./bot";
import {
  TelegramError,
  deleteWebhook,
  describeTelegramError,
  getMe,
  getWebhookInfo,
  isBotTokenShape,
  sendMessage,
  setMyCommands,
  setWebhook,
  type TelegramBotInfo,
} from "./client";
import { activeCodes, issueLinkCode } from "./link-codes";
import { changeBotState, loadBot, saveBotConnection, wipeBot, type BotState } from "./store";
import { DEFAULT_TIMEZONE, isSupportedTimezone } from "./time";

export const BOT_COMMANDS = [
  { command: "status", description: "Current notices; add an update or close one" },
  { command: "new", description: "Post a new issue" },
  { command: "cancel", description: "Stop what you are doing" },
  { command: "help", description: "What this bot can do" },
];

export type SetupResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string; field?: string };

const fail = (message: string, status = 400, field?: string): { ok: false; status: number; message: string; field?: string } => ({ ok: false, status, message, field });

export async function isPluginEnabled(): Promise<boolean> {
  return (await getPlugin(PLUGIN_SLUG))?.enabled === true;
}

export const ENCRYPTION_MESSAGE =
  "The bot token cannot be stored safely yet: this server has no encryption key. Ask whoever runs the server to set GSC_ENCRYPTION_KEY (64 hex characters), then come back.";

const DISABLED = "Switch the Telegram status bot on in the Plugin Manager first.";
const NOT_CONNECTED = "No bot is connected yet. Run the setup first.";

// ── Webhook address ─────────────────────────────────────────────────────────

const firstValue = (header: string | null) => (header ?? "").split(",")[0].trim();

export type WebhookAddress = { ok: true; url: string } | { ok: false; message: string };

/** The public https address Telegram will call, from the address this admin request arrived on. */
export function webhookAddress(request: Request): WebhookAddress {
  const requestUrl = new URL(request.url);
  const proto = firstValue(request.headers.get("x-forwarded-proto")) || requestUrl.protocol.replace(":", "");
  const host = firstValue(request.headers.get("x-forwarded-host")) || firstValue(request.headers.get("host")) || requestUrl.host;
  let origin: URL;
  try {
    origin = new URL(`${proto}://${host}`);
  } catch {
    return { ok: false, message: "This site's address could not be worked out. Open the admin from the site's public https address and try again." };
  }
  const name = origin.hostname.toLowerCase();
  const isIp = /^[\d.]+$/.test(name) || name.includes(":") || name.startsWith("[");
  const isLocal = name === "localhost" || !name.includes(".") || /\.(localhost|local|test|internal|lan)$/.test(name);
  if (origin.protocol !== "https:" || isIp || isLocal || origin.username !== "" || origin.pathname !== "/") {
    return {
      ok: false,
      message: `Telegram can only reach a public https address, and you opened the admin at ${proto}://${host}. Open the admin from the site's public https address and run the setup there.`,
    };
  }
  return { ok: true, url: `${origin.origin}${WEBHOOK_PATH}` };
}

// ── Status ──────────────────────────────────────────────────────────────────

export interface BotStatus {
  enabled: boolean;
  encryptionConfigured: boolean;
  configured: boolean;
  siteName: string;
  /** The address that would be (or is) registered with Telegram; null with `addressProblem` when it cannot be used. */
  webhookUrl: string | null;
  addressProblem: string | null;
  bot: { name: string; username: string } | null;
  timezone: string;
  links: Array<{ chatId: number; name: string; username: string | null; linkedAt: string; linkedBy: string }>;
  activeCodes: number;
  /** Only with `health`: what Telegram reports about the webhook. */
  webhook?: { ok: boolean; pendingUpdates: number; lastError: string | null; lastErrorAt: string | null; problem: string | null };
}

async function siteName(): Promise<string> {
  const config = await prisma.siteConfig.findUnique({ where: { id: "singleton" }, select: { companyName: true } }).catch(() => null);
  return config?.companyName?.trim() || "this website";
}

/** Everything the admin page shows. Never includes the token or the webhook secret. */
export async function getBotStatus(request: Request, health: boolean): Promise<BotStatus> {
  const enabled = await isPluginEnabled();
  const address = webhookAddress(request);
  const base: BotStatus = {
    enabled,
    encryptionConfigured: isEncryptionConfigured(),
    configured: false,
    siteName: await siteName(),
    webhookUrl: address.ok ? address.url : null,
    addressProblem: address.ok ? null : address.message,
    bot: null,
    timezone: DEFAULT_TIMEZONE,
    links: [],
    activeCodes: 0,
  };
  if (!enabled) return base;
  const bot = await loadBot();
  if (!bot) return base;

  const status: BotStatus = {
    ...base,
    configured: true,
    webhookUrl: bot.state.webhookUrl,
    addressProblem: null,
    bot: { name: bot.state.botName, username: bot.state.botUsername },
    timezone: bot.state.timezone,
    links: bot.state.links,
    activeCodes: activeCodes(bot.state.codes, Date.now()).length,
  };
  if (!health) return status;
  try {
    const info = await getWebhookInfo(bot.token);
    const problem = info.url !== bot.state.webhookUrl
      ? "Telegram is not pointed at this site any more. Use Replace token to connect it again."
      : null;
    return { ...status, webhook: { ok: problem === null && info.lastError === null, pendingUpdates: info.pendingUpdates, lastError: info.lastError, lastErrorAt: info.lastErrorAt, problem } };
  } catch (error) {
    return { ...status, webhook: { ok: false, pendingUpdates: 0, lastError: null, lastErrorAt: null, problem: describeTelegramError(error) } };
  }
}

// ── Setup ───────────────────────────────────────────────────────────────────

/** Step 2, "Check token": ask Telegram who the token belongs to. Nothing is stored. */
export async function checkBotToken(token: unknown): Promise<SetupResult<{ name: string; username: string }>> {
  if (!(await isPluginEnabled())) return fail(DISABLED, 409);
  if (!isEncryptionConfigured()) return fail(ENCRYPTION_MESSAGE, 409);
  if (!isBotTokenShape(token)) return fail(describeTelegramError(new TelegramError("token", "")), 400, "token");
  try {
    const me = await getMe(token);
    return { ok: true, data: { name: me.name, username: me.username } };
  } catch (error) {
    return fail(describeTelegramError(error), 400, "token");
  }
}

export interface ConnectInput { token: unknown; timezone: unknown; webhookUrl: unknown }

/**
 * Step 2, "Yes, connect": register the webhook with a new secret, then store
 * the token and secret encrypted. `webhookUrl` must be the address the wizard
 * showed; it is compared with what the server works out itself.
 */
export async function connectBot(request: Request, input: ConnectInput): Promise<SetupResult<{ name: string; username: string }>> {
  if (!(await isPluginEnabled())) return fail(DISABLED, 409);
  if (!isEncryptionConfigured()) return fail(ENCRYPTION_MESSAGE, 409);
  if (!isBotTokenShape(input.token)) return fail(describeTelegramError(new TelegramError("token", "")), 400, "token");
  if (!isSupportedTimezone(input.timezone)) return fail("Choose a timezone from the list.", 400, "timezone");
  const address = webhookAddress(request);
  if (!address.ok) return fail(address.message, 400, "webhookUrl");
  if (input.webhookUrl !== address.url) return fail("The site address changed since the page was loaded. Reload the page and try again.", 409, "webhookUrl");

  const token = input.token;
  const secret = generateWebhookSecret();
  let me: TelegramBotInfo;
  try {
    me = await getMe(token);
    await setWebhook(token, address.url, secret);
  } catch (error) {
    return fail(describeTelegramError(error), 400, "token");
  }

  const previous = await loadBot();
  const sameBot = previous?.state.botId === me.id;
  const state: BotState = {
    botId: me.id,
    botName: me.name,
    botUsername: me.username,
    webhookUrl: address.url,
    timezone: input.timezone,
    connectedAt: new Date().toISOString(),
    links: sameBot && previous ? previous.state.links : [],
    codes: [],
  };
  await saveBotConnection({ token, secret, state });
  if (!sameBot) {
    resetBotMemory();
    // A different bot took over: tell Telegram to stop calling for the old one (best effort; its secret no longer matches anyway).
    if (previous) await deleteWebhook(previous.token).catch(() => undefined);
  }
  // A display hint for the Plugin Manager card only. Whether a bot is connected is always decided by loadBot().
  await updatePluginConfig(PLUGIN_SLUG, { configured: true });
  // The command list is a convenience in Telegram's menu: failing to set it does not undo the connection.
  await setMyCommands(token, BOT_COMMANDS).catch(() => undefined);
  return { ok: true, data: { name: me.name, username: me.username } };
}

export async function setBotTimezone(timezone: unknown): Promise<SetupResult<{ timezone: string }>> {
  if (!(await isPluginEnabled())) return fail(DISABLED, 409);
  if (!isSupportedTimezone(timezone)) return fail("Choose a timezone from the list.", 400, "timezone");
  const state = await changeBotState((current) => ({ ...current, timezone }));
  return state ? { ok: true, data: { timezone: state.timezone } } : fail(NOT_CONNECTED, 409);
}

// ── Linking ─────────────────────────────────────────────────────────────────

/** A new one-time code. The plain code is returned once here and never stored. */
export async function createLinkCode(adminUsername: string): Promise<SetupResult<{ code: string; expiresAt: string }>> {
  if (!(await isPluginEnabled())) return fail(DISABLED, 409);
  if (!(await loadBot())) return fail(NOT_CONNECTED, 409);
  const issued: { code?: string; expiresAt?: string; tooMany?: boolean } = {};
  const now = Date.now();
  await changeBotState((state) => {
    const result = issueLinkCode(state.codes, adminUsername, now);
    if (!result.ok) {
      issued.tooMany = true;
      return null;
    }
    issued.code = result.code;
    issued.expiresAt = result.expiresAt;
    return { ...state, codes: result.codes };
  });
  if (issued.tooMany) return fail("There are already 5 unused codes. Wait for one to be used or to expire (10 minutes).", 409);
  if (!issued.code || !issued.expiresAt) return fail(NOT_CONNECTED, 409);
  return { ok: true, data: { code: issued.code, expiresAt: issued.expiresAt } };
}

export async function removeLink(chatId: unknown): Promise<SetupResult<{ removed: boolean }>> {
  if (typeof chatId !== "number" || !Number.isSafeInteger(chatId)) return fail("That person could not be found.", 400);
  const found = { removed: false };
  const state = await changeBotState((current) => {
    found.removed = current.links.some((link) => link.chatId === chatId);
    return found.removed ? { ...current, links: current.links.filter((link) => link.chatId !== chatId) } : null;
  });
  if (!state) return fail(NOT_CONNECTED, 409);
  forgetSession(chatId);
  return found.removed ? { ok: true, data: { removed: true } } : fail("That person is not linked any more.", 404);
}

// ── Test message and disconnect ─────────────────────────────────────────────

export interface TestOutcome { sent: number; failures: Array<{ name: string; reason: string }> }

/** "Send test message": one message to every linked account, with what happened for each. */
export async function sendTestMessage(): Promise<SetupResult<TestOutcome>> {
  if (!(await isPluginEnabled())) return fail(DISABLED, 409);
  const bot = await loadBot();
  if (!bot) return fail(NOT_CONNECTED, 409);
  if (bot.state.links.length === 0) return fail("Nobody is linked yet. Link a Telegram account first.", 409);
  const text = `Your status bot is connected to ${await siteName()}.`;
  const outcome: TestOutcome = { sent: 0, failures: [] };
  for (const link of bot.state.links) {
    try {
      await sendMessage(bot.token, link.chatId, text);
      outcome.sent += 1;
    } catch (error) {
      outcome.failures.push({ name: link.name, reason: describeTelegramError(error) });
    }
  }
  return { ok: true, data: outcome };
}

/**
 * "Disconnect bot": tell Telegram to stop calling, then remove the token, the
 * secret, every linked account and every unused code. The stored values are
 * removed even when Telegram cannot be reached (the webhook then answers 404).
 */
export async function disconnectBot(): Promise<SetupResult<{ telegramNotified: boolean }>> {
  const bot = await loadBot();
  let telegramNotified = false;
  if (bot) {
    try {
      await deleteWebhook(bot.token);
      telegramNotified = true;
    } catch {
      telegramNotified = false;
    }
  }
  await wipeBot();
  resetBotMemory();
  await updatePluginConfig(PLUGIN_SLUG, { configured: false }).catch(() => undefined);
  return { ok: true, data: { telegramNotified } };
}
