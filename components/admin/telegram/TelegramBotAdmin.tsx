"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import TelegramBotPanel from "./TelegramBotPanel";
import TelegramBotWizard from "./TelegramBotWizard";
import { botApi, type BotStatus } from "./api";

type View = "auto" | "wizard" | "replace" | "panel";

/**
 * Admin screen for the Telegram status bot: the setup wizard until a bot is
 * connected, the status panel after that. Rendered inside AdminLayout.
 */
export default function TelegramBotAdmin() {
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // "auto" follows the server (wizard until connected); the others hold the screen while a wizard is being worked through.
  const [view, setView] = useState<View>("auto");

  const reload = useCallback(async (health = false) => {
    const result = await botApi<BotStatus>(`/status${health ? "?health=1" : ""}`);
    setIsLoading(false);
    if (result.ok) {
      // A plain reload keeps the last health check on screen.
      setStatus((previous) => (health || !previous?.webhook ? result.data : { ...result.data, webhook: previous.webhook }));
      setError(null);
    } else {
      setError(result.message);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void reload(true); }, 0);
    return () => window.clearTimeout(timer);
  }, [reload]);

  if (isLoading) {
    return <div className="text-center py-5" role="status"><div className="spinner-border text-primary" aria-hidden="true" /><div className="small text-muted mt-2">Loading…</div></div>;
  }
  if (error && !status) {
    return (
      <div className="alert alert-danger" role="alert" style={{ maxWidth: 760 }}>
        {error}
        <div className="mt-2"><button type="button" className="btn btn-outline-danger btn-sm" onClick={() => { setIsLoading(true); void reload(true); }}>Try again</button></div>
      </div>
    );
  }
  if (!status) return null;

  if (!status.enabled) {
    return (
      <div className="alert alert-info" role="status" style={{ maxWidth: 760 }}>
        The Telegram status bot is switched off, so it does nothing.{" "}
        <Link href="/admin/plugins">Switch it on in the Plugin Manager</Link>, then come back here to set it up.
      </div>
    );
  }

  const showWizard = view === "wizard" || view === "replace" || (view === "auto" && !status.configured);
  return (
    <>
      {error && <div className="alert alert-warning py-2 small" role="alert" style={{ maxWidth: 760 }}>{error}</div>}
      {showWizard ? (
        <TelegramBotWizard
          // "auto" and "wizard" are the same first-time wizard: one key, so it is not restarted when it holds the screen after connecting.
          key={view === "replace" ? "replace" : "setup"}
          status={status}
          reload={reload}
          replaceOnly={view === "replace"}
          onConnected={() => setView("wizard")}
          onCancel={view === "replace" ? () => setView("panel") : undefined}
          onDone={() => { setView("panel"); void reload(true); }}
        />
      ) : (
        <TelegramBotPanel key={status.timezone} status={status} reload={reload} onReplaceToken={() => setView("replace")} />
      )}
    </>
  );
}
