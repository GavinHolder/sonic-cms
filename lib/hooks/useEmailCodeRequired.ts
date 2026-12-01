"use client";

import { useEffect, useState } from "react";

/**
 * useEmailCodeRequired
 *
 * Tells a public form whether the site-wide "Require emailed code on all forms" switch is on,
 * read from the `requireEmailCode` field of the public GET /api/features/public payload
 * (answered server-side by lib/email-code-gate.ts, the single source of truth).
 *
 * Returns false until the answer arrives, and false on any failure, so a form behaves exactly
 * as it always has unless the server positively says the switch is on. The server enforces the
 * rule regardless; this only lets the form offer the right verification method and pass the proof.
 *
 * @param active  pass false to skip the request entirely (e.g. a section that has no form)
 */
export function useEmailCodeRequired(active: boolean = true): boolean {
  const [required, setRequired] = useState(false);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    fetch("/api/features/public")
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && d && d.requireEmailCode === true) setRequired(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [active]);

  return required;
}
