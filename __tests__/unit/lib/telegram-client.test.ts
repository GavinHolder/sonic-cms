import { describe, it, expect, vi, afterEach } from "vitest";
import { TelegramError, answerCallbackQuery, describeTelegramError, getMe, getWebhookInfo, isBotTokenShape, sendMessage, setWebhook } from "@/lib/telegram/client";

const TOKEN = "123456789:AAExampleExampleExampleExampleExample";

function mockFetch(body: unknown, fail = false) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (fail) throw new Error(`connect ECONNREFUSED ${url}`);
    return { json: async () => body } as Response;
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("telegram client", () => {
  it("accepts only token-shaped values, so nothing else can reach the URL path", () => {
    expect(isBotTokenShape(TOKEN)).toBe(true);
    for (const bad of ["", "abc", "123456789:short", `${TOKEN}/../x`, `123456789:${"A".repeat(30)}/getMe`, "../../etc:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", ` ${TOKEN}`, 5, null]) {
      expect(isBotTokenShape(bad)).toBe(false);
    }
  });

  it("refuses a malformed token before making any request", async () => {
    const calls = mockFetch({ ok: true, result: {} });
    await expect(getMe("not-a-token")).rejects.toMatchObject({ name: "TelegramError", kind: "token" });
    expect(calls).toHaveLength(0);
  });

  it("only ever calls the fixed Telegram host, with a timeout and no redirects", async () => {
    const calls = mockFetch({ ok: true, result: { id: 42, is_bot: true, first_name: "Example Status", username: "example_status_bot" } });
    expect(await getMe(TOKEN)).toEqual({ id: 42, name: "Example Status", username: "example_status_bot" });
    expect(calls[0].url).toBe(`https://api.telegram.org/bot${TOKEN}/getMe`);
    expect(calls[0].init.redirect).toBe("error");
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends plain text: no parse_mode, link previews off", async () => {
    const calls = mockFetch({ ok: true, result: {} });
    const hostile = '<b>bold</b> [click](https://example.com) *x* _y_ `z` <a href="https://example.com">here</a>';
    await sendMessage(TOKEN, 7, hostile, [[{ text: "Back", callback_data: "tok" }]]);
    const sent = JSON.parse(String(calls[0].init.body));
    expect(sent).not.toHaveProperty("parse_mode");
    expect(sent.text).toBe(hostile); // unchanged: with no parse mode Telegram shows it literally
    expect(sent.link_preview_options).toEqual({ is_disabled: true });
    expect(sent.reply_markup).toEqual({ inline_keyboard: [[{ text: "Back", callback_data: "tok" }]] });
    expect(sent.chat_id).toBe(7);
  });

  it("registers the webhook with the secret, the two update kinds and dropped backlog", async () => {
    const calls = mockFetch({ ok: true, result: true });
    await setWebhook(TOKEN, "https://www.example.com/api/plugins/telegram-status-bot/webhook", "s3cret");
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({
      url: "https://www.example.com/api/plugins/telegram-status-bot/webhook",
      secret_token: "s3cret",
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: true,
    });
  });

  it("never leaks the token in an error, even if Telegram or the network echoes it", async () => {
    mockFetch({ ok: false, error_code: 400, description: `Bad Request: bot${TOKEN} is confused` });
    const apiError = await getMe(TOKEN).catch((e: unknown) => e);
    expect(apiError).toBeInstanceOf(TelegramError);
    expect((apiError as TelegramError).message).not.toContain(TOKEN);
    expect(describeTelegramError(apiError)).not.toContain(TOKEN);

    mockFetch(null, true);
    const networkError = await getMe(TOKEN).catch((e: unknown) => e);
    expect(networkError).toMatchObject({ kind: "unreachable" });
    expect((networkError as TelegramError).message).not.toContain(TOKEN);
    expect(describeTelegramError(networkError)).toMatch(/could not be reached/);
  });

  it("describes common Telegram refusals in plain words", () => {
    expect(describeTelegramError(new TelegramError("api", "Unauthorized", 401))).toMatch(/did not accept this token/);
    expect(describeTelegramError(new TelegramError("api", "Forbidden: bot was blocked by the user", 403))).toMatch(/blocked the bot|not pressed Start/);
    expect(describeTelegramError(new TelegramError("api", "Too Many Requests", 429))).toMatch(/Wait a minute/);
    expect(describeTelegramError(new TelegramError("api", "Bad Request: chat not found", 400))).toBe("Telegram said: Bad Request: chat not found");
    expect(describeTelegramError(new Error("boom"))).toMatch(/Something went wrong/);
  });

  it("reads webhook health and answers button presses", async () => {
    let calls = mockFetch({ ok: true, result: { url: "https://www.example.com/hook", pending_update_count: 3, last_error_date: 1796292000, last_error_message: "Wrong response from the webhook: 500" } });
    expect(await getWebhookInfo(TOKEN)).toEqual({ url: "https://www.example.com/hook", pendingUpdates: 3, lastErrorAt: new Date(1796292000 * 1000).toISOString(), lastError: "Wrong response from the webhook: 500" });
    calls = mockFetch({ ok: true, result: true });
    await answerCallbackQuery(TOKEN, "cb-1");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ callback_query_id: "cb-1" });
  });
});
