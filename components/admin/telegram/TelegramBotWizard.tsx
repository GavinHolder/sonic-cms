"use client";

import { useCallback, useMemo, useState } from "react";
import { useToast } from "@/components/admin/ToastProvider";
import LinkCodeCard from "./LinkCodeCard";
import { botApi, browserTimezone, timezoneOptions, type BotStatus } from "./api";

interface TelegramBotWizardProps {
  status: BotStatus;
  /** Re-read the status from the server (used while waiting for a link code to be used). */
  reload: () => Promise<void>;
  /** Leave the wizard for the status panel. */
  onDone: () => void;
  /**
   * Called as soon as a first-time setup has connected the bot, BEFORE the status is re-read.
   * The parent must keep this wizard on screen from then on, so steps 3 and 4 are not skipped
   * when the status turns to "connected". Not called in replace-only mode.
   */
  onConnected?: () => void;
  /** "Replace token": only steps 1 and 2, then back to the panel. */
  replaceOnly?: boolean;
  onCancel?: () => void;
}

const STEPS = ["Create your bot", "Connect", "Link your account", "Test"] as const;

interface TestOutcome { sent: number; failures: Array<{ name: string; reason: string }> }

/**
 * Setup wizard for the Telegram status bot (SUPER_ADMIN). The token is held in
 * this component's memory until "Yes, connect" and is never shown again after that.
 */
export default function TelegramBotWizard({ status, reload, onDone, onConnected, replaceOnly = false, onCancel }: TelegramBotWizardProps) {
  const toast = useToast();
  const [atStep, setStep] = useState(0);
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<{ name: string; username: string } | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [connected, setConnected] = useState<{ name: string; username: string } | null>(null);
  const [timezone, setTimezone] = useState(() => (status.configured ? status.timezone : browserTimezone()));
  const [linksAtStart] = useState(() => new Set(status.links.map((link) => link.chatId)));
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestOutcome | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const zones = useMemo(() => timezoneOptions(), []);
  const steps = replaceOnly ? STEPS.slice(0, 2) : STEPS;
  const newlyLinked = status.links.filter((link) => !linksAtStart.has(link.chatId));
  // The link step moves on by itself as soon as the code has been used.
  const step = atStep === 2 && newlyLinked.length > 0 ? 3 : atStep;
  const botUsername = connected?.username ?? status.bot?.username ?? "";
  const poll = useCallback(() => { void reload(); }, [reload]);

  async function checkToken() {
    setChecking(true);
    setCheckError(null);
    setChecked(null);
    const result = await botApi<{ name: string; username: string }>("/setup", "POST", { action: "check", token: token.trim() });
    setChecking(false);
    if (result.ok) setChecked(result.data);
    else setCheckError(result.message);
  }

  async function connect() {
    setConnecting(true);
    setConnectError(null);
    const result = await botApi<{ name: string; username: string }>("/setup", "POST", {
      action: "connect", token: token.trim(), timezone, webhookUrl: status.webhookUrl,
    });
    setConnecting(false);
    if (!result.ok) {
      setConnectError(result.message);
      return;
    }
    setToken("");
    setConnected(result.data);
    toast.success(`Connected to @${result.data.username}.`);
    if (!replaceOnly) onConnected?.();
    await reload();
    if (replaceOnly) onDone();
    else setStep(2);
  }

  async function sendTest() {
    setTesting(true);
    setTestError(null);
    setTestResult(null);
    const result = await botApi<TestOutcome>("/test", "POST");
    setTesting(false);
    if (result.ok) setTestResult(result.data);
    else setTestError(result.message);
  }

  return (
    <div className="card shadow-sm" style={{ maxWidth: 760 }}>
      <div className="card-body">
        <ol className="d-flex justify-content-between list-unstyled mb-4" aria-label="Setup steps">
          {steps.map((label, i) => (
            <li key={label} className="text-center flex-fill" aria-current={i === step ? "step" : undefined}>
              <div
                className={`d-inline-flex align-items-center justify-content-center rounded-circle mb-1 ${
                  i < step ? "bg-success text-white" : i === step ? "bg-primary text-white" : "bg-light text-muted border"
                }`}
                style={{ width: 32, height: 32, fontSize: 14, fontWeight: 600 }}
              >
                {i < step ? <i className="bi bi-check" aria-label="Done" /> : i + 1}
              </div>
              <div className={`small ${i === step ? "fw-semibold text-primary" : "text-muted"}`}>{label}</div>
            </li>
          ))}
        </ol>

        {!status.encryptionConfigured && (
          <div className="alert alert-danger small" role="alert">
            The bot token cannot be stored safely yet: this server has no encryption key. Ask whoever runs the server to set
            GSC_ENCRYPTION_KEY (64 hex characters), then come back. Nothing can be saved until then.
          </div>
        )}

        {step === 0 && (
          <div>
            <h2 className="h5 fw-bold mb-3">1. Create your bot</h2>
            <ol className="small ps-3 mb-4" style={{ lineHeight: 1.7 }}>
              <li>Open Telegram and search for <strong>BotFather</strong> (the account with the blue tick).</li>
              <li>Send it <code>/newbot</code>.</li>
              <li>Choose a display name, for example &ldquo;Example ISP Status&rdquo;.</li>
              <li>Choose a username that ends in <strong>bot</strong>, for example <code>example_status_bot</code>.</li>
              <li>Copy the token BotFather replies with and paste it below.</li>
            </ol>
            <label htmlFor="telegramBotToken" className="form-label fw-semibold small">Bot token</label>
            <div className="input-group" style={{ maxWidth: 520 }}>
              <input
                id="telegramBotToken"
                className="form-control"
                type={showToken ? "text" : "password"}
                value={token}
                onChange={(e) => { setToken(e.target.value); setChecked(null); setCheckError(null); }}
                autoComplete="off"
                spellCheck={false}
                disabled={!status.encryptionConfigured}
                aria-describedby="telegramBotTokenHelp"
              />
              <button type="button" className="btn btn-outline-secondary" onClick={() => setShowToken((v) => !v)} aria-pressed={showToken}>
                {showToken ? "Hide" : "Show"}
              </button>
            </div>
            <div id="telegramBotTokenHelp" className="form-text">Keep this token private. Anyone who has it can control the bot.</div>
          </div>
        )}

        {step === 1 && (
          <div>
            <h2 className="h5 fw-bold mb-3">2. Connect</h2>
            {status.addressProblem && <div className="alert alert-danger small" role="alert">{status.addressProblem}</div>}

            <button type="button" className="btn btn-outline-primary btn-sm mb-3" onClick={checkToken} disabled={checking || token.trim() === ""}>
              {checking ? <><span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />Checking with Telegram…</> : "Check token"}
            </button>
            {checkError && <div className="alert alert-danger py-2 small" role="alert">{checkError}</div>}

            {checked && (
              <div className="border rounded p-3 mb-3">
                <div className="fw-semibold">{checked.name} <span className="text-muted fw-normal">@{checked.username}</span></div>
                <div className="small text-muted mb-3">Is this your bot?</div>

                <label htmlFor="telegramTimezone" className="form-label fw-semibold small">Timezone for times typed in Telegram</label>
                <select id="telegramTimezone" className="form-select form-select-sm mb-3" style={{ maxWidth: 320 }} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                  {!zones.includes(timezone) && <option value={timezone}>{timezone}</option>}
                  {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
                </select>

                <div className="small fw-semibold">Telegram will send messages to this address</div>
                <code className="d-block small mb-3" style={{ overflowWrap: "anywhere" }}>{status.webhookUrl ?? "Not available"}</code>

                {connectError && <div className="alert alert-danger py-2 small" role="alert">{connectError}</div>}
                <button type="button" className="btn btn-primary btn-sm" onClick={connect} disabled={connecting || status.webhookUrl === null}>
                  {connecting ? <><span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />Connecting…</> : "Yes, connect this bot"}
                </button>
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div>
            <h2 className="h5 fw-bold mb-3">3. Link your Telegram account</h2>
            <p className="small text-muted">Only linked people can use the bot. Everyone else gets a short &ldquo;this bot is private&rdquo; reply.</p>
            <LinkCodeCard botUsername={botUsername} onPoll={poll} autoStart />
          </div>
        )}

        {step === 3 && (
          <div>
            <h2 className="h5 fw-bold mb-3">4. Test</h2>
            {newlyLinked.length > 0 && (
              <div className="alert alert-success py-2 small" role="status">
                <i className="bi bi-check-circle me-2" aria-hidden="true" />
                Linked: <strong>{newlyLinked.map((link) => link.name).join(", ")}</strong>
              </div>
            )}
            <p className="small text-muted">Sends &ldquo;Your status bot is connected to {status.siteName}.&rdquo; to every linked person.</p>
            <button type="button" className="btn btn-outline-primary btn-sm mb-3" onClick={sendTest} disabled={testing}>
              {testing ? <><span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />Sending…</> : "Send test message"}
            </button>
            {testError && <div className="alert alert-danger py-2 small" role="alert">{testError}</div>}
            {testResult && testResult.sent > 0 && (
              <div className="alert alert-success py-2 small" role="status">Sent to {testResult.sent} {testResult.sent === 1 ? "person" : "people"}. Check Telegram.</div>
            )}
            {testResult?.failures.map((failure) => (
              <div key={failure.name} className="alert alert-danger py-2 small" role="alert">{failure.name}: {failure.reason}</div>
            ))}
          </div>
        )}
      </div>

      <div className="card-footer bg-white d-flex justify-content-between gap-2">
        <div>
          {step > 0 && step < 2 && (
            <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => setStep(step - 1)}>Back</button>
          )}
          {step === 0 && onCancel && <button type="button" className="btn btn-outline-secondary btn-sm" onClick={onCancel}>Cancel</button>}
        </div>
        <div>
          {step === 0 && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setStep(1)} disabled={token.trim() === "" || !status.encryptionConfigured}>Next</button>
          )}
          {step === 2 && status.links.length > 0 && (
            <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => setStep(3)}>Skip, someone is already linked</button>
          )}
          {step === 3 && <button type="button" className="btn btn-primary btn-sm" onClick={onDone}>Finish</button>}
        </div>
      </div>
    </div>
  );
}
