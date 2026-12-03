"use client";

import { useEffect, useState } from "react";
import { botApi } from "./api";

interface LinkCodeCardProps {
  botUsername: string;
  /** Called every few seconds while a code is waiting, so the parent can re-read who is linked. */
  onPoll: () => void;
  /** Create the first code as soon as the card appears (the wizard does; the status panel waits for the button). */
  autoStart?: boolean;
}

interface IssuedCode { code: string; expiresAt: string }

const POLL_MS = 3000;

function remainingSeconds(expiresAt: string, now: number): number {
  return Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000));
}

/**
 * One-time link code with a countdown and the instructions for the person
 * being linked. The code is shown once here; the server only keeps its hash.
 */
export default function LinkCodeCard({ botUsername, onPoll, autoStart = false }: LinkCodeCardProps) {
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);

  async function createCode() {
    setLoading(true);
    setError(null);
    const result = await botApi<IssuedCode>("/links", "POST");
    setLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setIssued(result.data);
    setNow(Date.now());
  }

  useEffect(() => {
    if (!autoStart) return;
    // Deferred so the request starts after the first paint, not during it.
    const timer = window.setTimeout(() => { void createCode(); }, 0);
    return () => window.clearTimeout(timer);
  }, [autoStart]);

  useEffect(() => {
    if (!issued) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const poll = window.setInterval(onPoll, POLL_MS);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(poll);
    };
  }, [issued, onPoll]);

  const left = issued && now !== null ? remainingSeconds(issued.expiresAt, now) : 0;
  const expired = issued !== null && left === 0;
  const botLink = `https://t.me/${botUsername}`;

  return (
    <div>
      <ol className="small mb-3 ps-3" style={{ lineHeight: 1.7 }}>
        <li>Open your bot in Telegram: <a href={botLink} target="_blank" rel="noopener noreferrer">{botLink}</a></li>
        <li>Press <strong>Start</strong>.</li>
        <li>Send the 8-digit code below as a message.</li>
      </ol>

      {error && <div className="alert alert-danger py-2 small" role="alert">{error}</div>}

      {issued && !expired && (
        <div className="border rounded p-3 mb-3 text-center" aria-live="polite">
          <div className="text-muted small mb-1">One-time link code</div>
          <div className="fw-bold" style={{ fontSize: "2rem", letterSpacing: "0.2em", fontVariantNumeric: "tabular-nums" }}>{issued.code}</div>
          <div className="text-muted small mt-1" style={{ fontVariantNumeric: "tabular-nums" }}>
            Works once. Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
          </div>
          <div className="small mt-2">
            <span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />
            Waiting for the code to be sent to the bot…
          </div>
        </div>
      )}
      {expired && <div className="alert alert-warning py-2 small" role="status">That code has expired. Create a new one.</div>}

      {(!issued || expired) && (
        <button type="button" className="btn btn-primary btn-sm" onClick={createCode} disabled={loading}>
          {loading ? <><span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />Creating code…</> : issued ? "Create a new code" : "Create link code"}
        </button>
      )}
    </div>
  );
}
