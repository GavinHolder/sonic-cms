"use client";

import { useCallback, useMemo, useState } from "react";
import { useToast } from "@/components/admin/ToastProvider";
import { useConfirm } from "@/components/admin/ConfirmProvider";
import LinkCodeCard from "./LinkCodeCard";
import { botApi, timezoneOptions, type BotLinkInfo, type BotStatus } from "./api";

interface TelegramBotPanelProps {
  status: BotStatus;
  reload: (health?: boolean) => Promise<void>;
  onReplaceToken: () => void;
}

function formatDate(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? "" : new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Status panel for a connected bot: health, linked people, test message, timezone, replace token, disconnect. */
export default function TelegramBotPanel({ status, reload, onReplaceToken }: TelegramBotPanelProps) {
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const [timezone, setTimezone] = useState(status.timezone);
  const zones = useMemo(() => timezoneOptions(), []);
  const poll = useCallback(() => { void reload(); }, [reload]);
  const webhook = status.webhook;

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    await action();
    setBusy(null);
  }

  const refresh = () => run("refresh", () => reload(true));

  const remove = (link: BotLinkInfo) => run(`remove-${link.chatId}`, async () => {
    const yes = await confirm({
      title: "Remove this person?",
      message: `${link.name} will no longer be able to read or post status notices from Telegram.`,
      confirmText: "Remove",
      variant: "danger",
    });
    if (!yes) return;
    const result = await botApi("/links", "DELETE", { chatId: link.chatId });
    if (result.ok) toast.success(`${link.name} was removed.`);
    else toast.error(result.message);
    await reload();
  });

  const sendTest = () => run("test", async () => {
    const result = await botApi<{ sent: number; failures: Array<{ name: string; reason: string }> }>("/test", "POST");
    if (!result.ok) {
      toast.error(result.message);
      return;
    }
    if (result.data.sent > 0) toast.success(`Test message sent to ${result.data.sent} ${result.data.sent === 1 ? "person" : "people"}.`);
    for (const failure of result.data.failures) toast.error(`${failure.name}: ${failure.reason}`, 10000);
  });

  const saveTimezone = () => run("timezone", async () => {
    const result = await botApi("/setup", "PATCH", { timezone });
    if (result.ok) toast.success("Timezone saved.");
    else toast.error(result.message);
    await reload();
  });

  const disconnect = () => run("disconnect", async () => {
    const yes = await confirm({
      title: "Disconnect the bot?",
      message: "The bot stops working straight away. Its token and every linked person are removed from this site. You can set it up again later.",
      confirmText: "Disconnect",
      variant: "danger",
    });
    if (!yes) return;
    const result = await botApi<{ telegramNotified: boolean }>("/setup", "DELETE");
    if (!result.ok) toast.error(result.message);
    else if (result.data.telegramNotified) toast.success("The bot was disconnected.");
    else toast.warning("The bot was removed from this site, but Telegram could not be told. It will stop on its own.", 10000);
    await reload();
  });

  return (
    <div className="row g-3" style={{ maxWidth: 960 }}>
      <div className="col-12">
        <div className="card shadow-sm">
          <div className="card-body d-flex flex-wrap align-items-start justify-content-between gap-3">
            <div>
              <h2 className="h5 mb-1">{status.bot?.name}</h2>
              <a href={`https://t.me/${status.bot?.username}`} target="_blank" rel="noopener noreferrer" className="small">@{status.bot?.username}</a>
              <div className="small mt-2">
                {busy === "refresh" && <span className="text-muted"><span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />Asking Telegram…</span>}
                {busy !== "refresh" && !webhook && <span className="text-muted">Connection not checked yet.</span>}
                {busy !== "refresh" && webhook?.ok && (
                  <span className="text-success fw-semibold"><i className="bi bi-check-circle me-1" aria-hidden="true" />Connected. Telegram is delivering messages.</span>
                )}
                {busy !== "refresh" && webhook && !webhook.ok && (
                  <span className="text-danger fw-semibold">
                    <i className="bi bi-exclamation-triangle me-1" aria-hidden="true" />
                    Problem: {webhook.problem ?? `Telegram could not deliver a message${webhook.lastErrorAt ? ` (${formatDate(webhook.lastErrorAt)})` : ""}: ${webhook.lastError}`}
                  </span>
                )}
              </div>
              <div className="small text-muted mt-1" style={{ overflowWrap: "anywhere" }}>Address: {status.webhookUrl}</div>
            </div>
            <div className="d-flex gap-2">
              <button type="button" className="btn btn-outline-secondary btn-sm" onClick={refresh} disabled={busy !== null}>Check connection</button>
              <button type="button" className="btn btn-outline-primary btn-sm" onClick={sendTest} disabled={busy !== null || status.links.length === 0}>
                {busy === "test" ? "Sending…" : "Send test message"}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="col-12">
        <div className="card shadow-sm">
          <div className="card-header py-2"><strong className="small">Linked people ({status.links.length} of 10)</strong></div>
          <div className="card-body">
            {status.links.length === 0 ? (
              <p className="small text-muted mb-3">Nobody is linked yet, so nobody can use the bot. Link a Telegram account below.</p>
            ) : (
              <div className="table-responsive mb-3">
                <table className="table table-sm align-middle mb-0">
                  <thead>
                    <tr className="small text-muted"><th scope="col">Name</th><th scope="col">Linked</th><th scope="col">Code created by</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr>
                  </thead>
                  <tbody>
                    {status.links.map((link) => (
                      <tr key={link.chatId}>
                        <td>{link.name}{link.username && <span className="text-muted small ms-2">@{link.username}</span>}</td>
                        <td className="small">{formatDate(link.linkedAt)}</td>
                        <td className="small">{link.linkedBy}</td>
                        <td className="text-end">
                          <button type="button" className="btn btn-outline-danger btn-sm" onClick={() => remove(link)} disabled={busy !== null}>Remove</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {linking ? (
              <div className="border-top pt-3">
                <LinkCodeCard botUsername={status.bot?.username ?? ""} onPoll={poll} autoStart linkedCount={status.links.length} />
                <button type="button" className="btn btn-link btn-sm px-0 mt-2" onClick={() => setLinking(false)}>Done linking</button>
              </div>
            ) : (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setLinking(true)} disabled={status.links.length >= 10}>
                {status.links.length === 0 ? "Link a person" : "Link another person"}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="col-md-6">
        <div className="card shadow-sm h-100">
          <div className="card-header py-2"><strong className="small">Timezone</strong></div>
          <div className="card-body">
            <label htmlFor="telegramPanelTimezone" className="form-label small fw-semibold">Times typed and shown in Telegram use</label>
            <select id="telegramPanelTimezone" className="form-select form-select-sm mb-3" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {!zones.includes(timezone) && <option value={timezone}>{timezone}</option>}
              {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
            </select>
            <button type="button" className="btn btn-outline-primary btn-sm" onClick={saveTimezone} disabled={busy !== null || timezone === status.timezone}>
              {busy === "timezone" ? "Saving…" : "Save timezone"}
            </button>
          </div>
        </div>
      </div>

      <div className="col-md-6">
        <div className="card shadow-sm h-100">
          <div className="card-header py-2"><strong className="small">Bot token</strong></div>
          <div className="card-body">
            <p className="small text-muted">Token: <span aria-label="hidden">••••••••</span> (stored encrypted, never shown).</p>
            <div className="d-flex flex-wrap gap-2">
              <button type="button" className="btn btn-outline-secondary btn-sm" onClick={onReplaceToken} disabled={busy !== null}>Replace token</button>
              <button type="button" className="btn btn-outline-danger btn-sm" onClick={disconnect} disabled={busy !== null}>
                {busy === "disconnect" ? "Disconnecting…" : "Disconnect bot"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
