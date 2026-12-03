/** Telegram status bot admin screens — types and the one fetch helper. Client side. */

export interface BotLinkInfo { chatId: number; name: string; username: string | null; linkedAt: string; linkedBy: string }

export interface BotStatus {
  enabled: boolean;
  encryptionConfigured: boolean;
  configured: boolean;
  siteName: string;
  webhookUrl: string | null;
  addressProblem: string | null;
  bot: { name: string; username: string } | null;
  timezone: string;
  links: BotLinkInfo[];
  activeCodes: number;
  webhook?: { ok: boolean; pendingUpdates: number; lastError: string | null; lastErrorAt: string | null; problem: string | null };
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

const BASE = "/api/plugins/telegram-status-bot";

/** Call one of the bot's admin routes. Never throws: network and server failures come back as a plain message. */
export async function botApi<T>(path: string, method: "GET" | "POST" | "PATCH" | "DELETE" = "GET", body?: Record<string, unknown>): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    const json: unknown = await res.json().catch(() => null);
    const parsed = (typeof json === "object" && json !== null ? json : {}) as { success?: boolean; data?: T; error?: { message?: string } };
    if (res.ok && parsed.success === true) return { ok: true, data: parsed.data as T };
    const fallback = res.status === 401 ? "Your session has ended. Sign in again."
      : res.status === 403 ? "Only a super administrator can manage the Telegram bot."
      : "That did not work. Try again in a moment.";
    return { ok: false, status: res.status, message: parsed.error?.message && res.status !== 401 && res.status !== 403 ? parsed.error.message : fallback };
  } catch {
    return { ok: false, status: 0, message: "The server could not be reached. Check your connection and try again." };
  }
}

/** Every timezone this browser knows, with UTC first. */
export function timezoneOptions(): string[] {
  try {
    return ["UTC", ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== "UTC")];
  } catch {
    return ["UTC"];
  }
}

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
