/**
 * POST /api/plugins/telegram-status-bot/webhook — called by Telegram, not by a browser.
 *
 * Public by necessity (Telegram has no session), so it authenticates itself:
 * Telegram sends the secret this server gave it in X-Telegram-Bot-Api-Secret-Token.
 *
 * ASSUMPTIONS:
 * 1. Only Telegram and this server know the webhook secret (32 random bytes,
 *    stored encrypted, replaced whenever the bot is connected again).
 * 2. The request body is untrusted even after the secret matches: it is size
 *    capped, parsed defensively and only named fields are read (parseUpdate).
 * 3. Who may act is decided per update from the linked list in the database
 *    (lib/telegram/bot.ts), never from anything in the request.
 *
 * FAILURE MODES:
 * - Plugin disabled, no bot connected, or the stored token unreadable → 404,
 *   before the header is compared or the body is read. Nothing is processed.
 * - Flood of requests without the right secret → answered from a one-minute
 *   in-memory copy of "is the webhook open, and what is its secret"
 *   (webhookGateSecret): no database reads, no decryption. A request that does
 *   match is then checked again against freshly loaded values, so the copy can
 *   only ever turn a caller away, never let one in.
 * - Secret missing or wrong → 401 with an empty body. Nothing is read or changed.
 * - Body too large, not JSON, or not an update this bot uses → 200 and ignored
 *   (a non-200 would make Telegram send the same thing again and again).
 * - The action itself fails → the person is told in the chat; still 200.
 * - Database unreachable while loading the bot → 503; Telegram retries later.
 *   That is the one case where a retry is wanted, because nothing was done.
 * - Same update delivered twice → processed once (update_id is remembered).
 */

import { NextRequest, NextResponse } from "next/server";
import { readCappedText } from "@/lib/capped-body";
import { getPlugin } from "@/lib/plugins/registry";
import { MAX_UPDATE_BYTES, PLUGIN_SLUG, handleUpdate, parseUpdate, secretMatches } from "@/lib/telegram/bot";
import { loadBot, webhookGateSecret, type ConnectedBot } from "@/lib/telegram/store";

export const dynamic = "force-dynamic";

const empty = (status: number) => new NextResponse(null, { status, headers: { "Cache-Control": "no-store" } });

const pluginEnabled = async () => (await getPlugin(PLUGIN_SLUG))?.enabled === true;

export async function POST(request: NextRequest) {
  const given = request.headers.get("x-telegram-bot-api-secret-token");
  let bot: ConnectedBot | null;
  try {
    const gateSecret = await webhookGateSecret(pluginEnabled);
    if (gateSecret === null) return empty(404);
    if (!secretMatches(given, gateSecret)) return empty(401);
    // The secret matched the remembered copy: now decide from what is stored at this moment.
    bot = (await pluginEnabled()) ? await loadBot() : null;
  } catch {
    return empty(503);
  }
  if (!bot) return empty(404);
  if (!secretMatches(given, bot.secret)) return empty(401);

  // Authenticated from here on: always 200, so Telegram never retries in a loop.
  const text = await readCappedText(request, MAX_UPDATE_BYTES).catch(() => null);
  if (text === null) return empty(200);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return empty(200);
  }
  const update = parseUpdate(json);
  if (update) await handleUpdate(bot, update, request);
  return empty(200);
}
