/**
 * Telegram status bot — the token store. Server only.
 *
 * Where everything lives (the existing key/value SystemSettings table):
 * - telegram_bot_token       the bot token, AES-256-GCM encrypted (lib/crypto.ts)
 * - telegram_webhook_secret  the webhook secret, encrypted the same way
 * - telegram_bot_state       JSON, not secret but server-only: the bot's id and
 *                            name, the webhook address, the timezone, the linked
 *                            accounts and the HMACs of unused link codes
 * Nothing here is ever put in Plugin.config, which any signed-in role can read.
 *
 * ASSUMPTIONS:
 * 1. GSC_ENCRYPTION_KEY is set (isEncryptionConfigured). Without it nothing can
 *    be saved (saveBotConnection throws) and nothing stored can be read.
 * 2. One server process writes the state (single app container). State changes
 *    inside that process are queued so two webhook calls cannot interleave a
 *    read-change-write.
 * 3. Only SUPER_ADMIN routes and the authenticated webhook handler call this file.
 *
 * FAILURE MODES:
 * - Encryption key missing or changed, or a stored value damaged → the token and
 *   secret cannot be decrypted → loadBot() reports "not connected". The webhook
 *   then answers 404 and the bot does nothing; the admin page offers setup again.
 *   Never falls back to plain text.
 * - State JSON damaged or of the wrong shape → read as "no links, no codes" (fail
 *   closed: nobody is linked) while the token stays in place.
 * - Database unreachable → the error is thrown to the caller; the webhook answers
 *   without acting, admin routes answer 500. The token, the state and the linked
 *   list are never cached, so a wipe or a removed link takes effect on the very
 *   next message. Only the webhook secret is remembered for a minute
 *   (webhookGateSecret), to turn away unauthenticated callers without database
 *   reads; saving or wiping a bot forgets it at once.
 * - Process stops between the three writes of a save → they are one transaction,
 *   so either all three are stored or none.
 */

import prisma from "@/lib/prisma";
import { decrypt, encrypt, isEncryptionConfigured } from "@/lib/crypto";
import { DEFAULT_TIMEZONE, isSupportedTimezone } from "./time";
import type { BotLink, PendingCode } from "./link-codes";

export const TOKEN_KEY = "telegram_bot_token";
export const SECRET_KEY = "telegram_webhook_secret";
export const STATE_KEY = "telegram_bot_state";
const ALL_KEYS = [TOKEN_KEY, SECRET_KEY, STATE_KEY];

export interface BotState {
  botId: number;
  botName: string;
  botUsername: string;
  /** The exact webhook address registered with Telegram. */
  webhookUrl: string;
  /** IANA zone used for times typed and shown in Telegram. */
  timezone: string;
  connectedAt: string;
  links: BotLink[];
  codes: PendingCode[];
}

export interface ConnectedBot {
  token: string;
  secret: string;
  state: BotState;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function parseLinks(raw: unknown): BotLink[] {
  if (!Array.isArray(raw)) return [];
  const links: BotLink[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.chatId !== "number" || !Number.isSafeInteger(item.chatId)) continue;
    links.push({
      chatId: item.chatId,
      name: text(item.name, 80),
      username: typeof item.username === "string" ? item.username.slice(0, 40) : null,
      linkedAt: text(item.linkedAt, 40),
      linkedBy: text(item.linkedBy, 80),
    });
  }
  return links.slice(0, 10);
}

function parseCodes(raw: unknown): PendingCode[] {
  if (!Array.isArray(raw)) return [];
  const codes: PendingCode[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.hash !== "string" || !/^[0-9a-f]{64}$/.test(item.hash)) continue;
    if (typeof item.expiresAt !== "string" || Number.isNaN(Date.parse(item.expiresAt))) continue;
    codes.push({ hash: item.hash, expiresAt: item.expiresAt, createdBy: text(item.createdBy, 80) });
  }
  return codes.slice(0, 5);
}

/** The stored state, or null when there is none or it does not describe a bot. Damaged lists read as empty. */
export function parseBotState(value: string | undefined): BotState | null {
  if (!value) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return null;
  }
  if (!isRecord(raw) || typeof raw.botId !== "number" || typeof raw.botUsername !== "string") return null;
  return {
    botId: raw.botId,
    botName: text(raw.botName, 80),
    botUsername: raw.botUsername.slice(0, 40),
    webhookUrl: text(raw.webhookUrl, 300),
    timezone: isSupportedTimezone(raw.timezone) ? raw.timezone : DEFAULT_TIMEZONE,
    connectedAt: text(raw.connectedAt, 40),
    links: parseLinks(raw.links),
    codes: parseCodes(raw.codes),
  };
}

async function readRows(): Promise<Map<string, string>> {
  const rows = await prisma.systemSettings.findMany({ where: { key: { in: ALL_KEYS } } });
  return new Map(rows.map((row) => [row.key, row.value]));
}

/** The connected bot (token, webhook secret, state), or null when it is not fully set up or cannot be read. */
export async function loadBot(): Promise<ConnectedBot | null> {
  if (!isEncryptionConfigured()) return null;
  const rows = await readRows();
  const state = parseBotState(rows.get(STATE_KEY));
  const storedToken = rows.get(TOKEN_KEY);
  const storedSecret = rows.get(SECRET_KEY);
  if (!state || !storedToken || !storedSecret) return null;
  try {
    return { token: decrypt(storedToken), secret: decrypt(storedSecret), state };
  } catch {
    // Deliberately silent about why: the stored values and the key are never logged.
    console.error("[telegram-bot] The stored bot token could not be read. Set the bot up again.");
    return null;
  }
}

function upsert(key: string, value: string) {
  return prisma.systemSettings.upsert({ where: { key }, update: { value }, create: { key, value } });
}

/** Store a newly connected bot: token and secret encrypted, all three values in one transaction. */
export async function saveBotConnection(bot: ConnectedBot): Promise<void> {
  if (!isEncryptionConfigured()) throw new Error("Encryption is not configured; the bot token cannot be stored.");
  try {
    await prisma.$transaction([
      upsert(TOKEN_KEY, encrypt(bot.token)),
      upsert(SECRET_KEY, encrypt(bot.secret)),
      upsert(STATE_KEY, JSON.stringify(bot.state)),
    ]);
  } finally {
    clearWebhookGate();
  }
}

// ── Webhook gate: the first check for callers that have not proved who they are ──

const GATE_TTL_MS = 60 * 1000;
let gate: { until: number; secret: string | null } | null = null;
let gateVersion = 0;

/** Forget the remembered webhook secret. Called whenever the bot is saved or wiped. */
export function clearWebhookGate(): void {
  gate = null;
  gateVersion += 1;
}

/**
 * The webhook secret to compare an incoming request against, or null when the
 * webhook is closed (plugin disabled, no bot connected, or the stored values
 * unreadable). Remembered in this process for up to a minute so that requests
 * without the right secret cost no database reads and no decryption.
 *
 * Used ONLY to turn callers away. A request whose secret matches is then checked
 * again against freshly loaded values (see the webhook route), so a disabled
 * plugin or a removed link still takes effect at once. The one delay: after the
 * plugin is switched back on, the webhook can stay closed for up to a minute
 * (Telegram retries).
 */
export async function webhookGateSecret(isEnabled: () => Promise<boolean>): Promise<string | null> {
  const now = Date.now();
  if (gate && now < gate.until) return gate.secret;
  const version = gateVersion;
  const secret = (await isEnabled()) ? ((await loadBot())?.secret ?? null) : null;
  // Not remembered when the bot was saved or wiped while this was loading.
  if (version === gateVersion) gate = { until: now + GATE_TTL_MS, secret };
  return secret;
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Read the state, apply one change, save it. Changes run one at a time.
 * `change` returns the new state, or null to leave it as it is. Resolves to the
 * state as stored afterwards, or null when no bot is connected.
 */
export function changeBotState(change: (state: BotState) => BotState | null): Promise<BotState | null> {
  const run = async (): Promise<BotState | null> => {
    const current = parseBotState((await readRows()).get(STATE_KEY));
    if (!current) return null;
    const next = change(current);
    if (next === null) return current;
    await upsert(STATE_KEY, JSON.stringify(next));
    return next;
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}

/** Remove the token, the secret, every linked account and every unused code. */
export async function wipeBot(): Promise<void> {
  try {
    await prisma.systemSettings.deleteMany({ where: { key: { in: ALL_KEYS } } });
  } finally {
    clearWebhookGate();
  }
}
