/**
 * Pure rules for putting real section content into the server-sent HTML
 * (the SSR_SECTIONS feature). No database, no request objects: every decision
 * here is unit-tested in __tests__/unit/lib/ssr-sections.test.ts.
 *
 * INVARIANTS:
 * 1. With SSR_SECTIONS unset, ssrSectionsEnabled is false for every host, so the
 *    pages pass no initial data and behave exactly as before the feature.
 * 2. Server props never contain draft content or disabled sections.
 * 3. Server markup whose finished HTML contains "</noscript" is never put into the
 *    page (it would close the <noscript> wrapper early in a browser).
 */

export interface SsrSectionsEnv {
  SSR_SECTIONS?: string;
  SSR_SECTIONS_HOSTS?: string;
}

/** Lower-case host without a port ("Example.test:3000" → "example.test", "[::1]:3000" → "[::1]"). */
function normaliseHost(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end === -1 ? h : h.slice(0, end + 1);
  }
  const colon = h.indexOf(":");
  return colon === -1 ? h : h.slice(0, colon);
}

/**
 * Whether this request gets server-rendered section content.
 *
 * - SSR_SECTIONS must be exactly "1"; anything else is off.
 * - SSR_SECTIONS_HOSTS unset or blank: on for every host.
 * - SSR_SECTIONS_HOSTS set: on only when the request Host (case and port ignored)
 *   is one of the comma-separated entries. Empty entries are ignored; a list with
 *   no usable entry, or a request without a Host, is off.
 */
export function ssrSectionsEnabled(env: SsrSectionsEnv, host: string | null | undefined): boolean {
  if ((env.SSR_SECTIONS ?? "").trim() !== "1") return false;

  const rawHosts = env.SSR_SECTIONS_HOSTS;
  if (rawHosts === undefined || rawHosts.trim() === "") return true;

  const allowed = rawHosts
    .split(",")
    .map(normaliseHost)
    .filter((entry) => entry !== "");
  if (!host) return false;
  const requestHost = normaliseHost(host);
  return requestHost !== "" && allowed.includes(requestHost);
}

/** Section fields that exist for editors only and must never be inlined in public HTML. */
const SERVER_PROP_STRIPPED_FIELDS = ["contentDraft", "createdBy"] as const;

/**
 * Section rows → the props a server page hands to the client page component:
 * enabled sections only, editor-only fields removed, and JSON round-tripped so
 * Dates are strings exactly as they are in the /api/sections response.
 * Order is kept as given (the reader already sorts by `order`).
 */
export function toServerSectionProps<T extends { enabled?: boolean | null }>(rows: readonly T[]): T[] {
  const visible = rows
    .filter((row) => row.enabled)
    .map((row) => {
      const copy: Record<string, unknown> = { ...row };
      for (const field of SERVER_PROP_STRIPPED_FIELDS) delete copy[field];
      return copy;
    });
  return JSON.parse(JSON.stringify(visible)) as T[];
}

/**
 * The finished HTML of one section's server copy, or "" when it must be left out.
 *
 * A browser with scripting on reads <noscript> content as raw text that ends at the
 * first literal "</noscript" (any case); everything after it would become live DOM.
 * React escapes text and attributes, so this only appears when a section emits raw
 * HTML (HTML blocks) or renders a <noscript> of its own. Checked on the OUTPUT, so
 * it holds whatever the section's data looked like; the section still renders
 * normally once the page is running.
 */
export function noscriptSafeHtml(html: string): string {
  return /<\/noscript/i.test(html) ? "" : html;
}
