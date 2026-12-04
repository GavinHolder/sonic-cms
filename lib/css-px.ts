/**
 * Sum every `Npx` term of a CSS length string, without touching layout.
 *
 * Built for the computed value of a custom property that is a sum of px lengths, e.g.
 * `--navbar-height` = "calc(100px + 63px)" (var() already substituted) or plain "100px".
 *
 * ASSUMPTIONS: every term is a px length joined by `+` — other units, `-`, `*`, min()/max()
 * are not modelled. Returns null for empty input, no px term, or a non-finite / <= 0 total,
 * so callers keep their previous value.
 */
export function sumPxLengths(raw: string): number | null {
  const terms = (raw || "").match(/-?\d*\.?\d+(?=px)/g);
  if (!terms) return null;
  const total = terms.reduce((sum, t) => sum + parseFloat(t), 0);
  return Number.isFinite(total) && total > 0 ? total : null;
}
