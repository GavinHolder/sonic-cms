import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * CI check: no section renderer may request a resource hint on the server.
 *
 * WHY: with SSR_SECTIONS on, the sections are rendered on the server into the markup
 * copy (components/sections/ServerSectionMarkup.tsx). A react-dom resource hint called
 * while a section renders there — preinit / preload / preconnect / prefetchDNS, or a
 * next/image with `priority` / `preload`, which calls preload — does NOT stay in the
 * copy: it is hoisted into the real page's <head> for every visitor (pinned by the
 * "KNOWN LIMITATION" tests in server-section-markup-dual-react.test.ts). Nothing in
 * ServerSectionMarkup can stop that, so the rule lives in the renderers:
 *
 *     if (typeof window !== "undefined") { preconnect(...); preinit(...); }
 *
 * This test reads the source of the server-rendered section tree and fails on any hint
 * that is not inside such a guard and not on the allowlist below.
 *
 * ASSUMPTIONS:
 * 1. The section tree lives in components/sections and components/layout. A renderer
 *    added elsewhere is not seen: add its directory to SCANNED_DIRS.
 * 2. This is a text check, not a parser. A guard counts when `typeof window !==
 *    "undefined"` appears on the same line before the call, or on one of the 12 lines
 *    above it with the block it opens still open at the call. Hints reached through a
 *    helper function defined elsewhere, or under another name, are not seen.
 */

const ROOT = path.resolve(__dirname, "../../..");
const SCANNED_DIRS = ["components/sections", "components/layout"];

/**
 * Deliberate exceptions. Key: "<file>: <the trimmed source line>". Value: why this hint
 * is safe to run during a server render. Keep it empty unless there is a real reason.
 */
const ALLOWED: Record<string, string> = {};

const HINT_CALL = /\b(preinit|preinitModule|preload|preloadModule|preconnect|prefetchDNS)\s*\(/;
/** `priority` / `preload` as a JSX attribute that is on (bare, or `={…}` other than `{false}`). */
const IMAGE_ATTR_OWN_LINE = /^(priority|preload)\s*(=\s*\{(?!\s*false\s*\})[^}]*\}\s*)?$/;
const IMAGE_ATTR_INLINE = /<Image\b[^>]*\s(priority|preload)(?=[\s/>]|=\{(?!\s*false\s*\}))/;
const WINDOW_GUARD = /typeof\s+window\s*!==?\s*["']undefined["']/;
const GUARD_LOOKBACK_LINES = 12;

function isComment(trimmed: string): boolean {
  return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*") || trimmed.startsWith("{/*");
}

/** True when line `index` is on the guard's own line (after it) or inside a block the guard opened. */
function isGuarded(lines: string[], index: number): boolean {
  const sameLine = lines[index].search(WINDOW_GUARD);
  if (sameLine > -1 && sameLine < lines[index].search(/\b(preinit|preinitModule|preload|preloadModule|preconnect|prefetchDNS|priority)\b/)) {
    return true;
  }
  for (let g = index - 1; g >= Math.max(0, index - GUARD_LOOKBACK_LINES); g--) {
    if (!WINDOW_GUARD.test(lines[g])) continue;
    let depth = 0;
    let stillOpen = true;
    for (let i = g; i < index && stillOpen; i++) {
      depth += (lines[i].match(/\{/g) ?? []).length - (lines[i].match(/\}/g) ?? []).length;
      if (depth < 1) stillOpen = false;
    }
    if (stillOpen) return true;
  }
  return false;
}

/** Unguarded resource hints in one source file, as "<line number>: <trimmed line>". */
function findUnguardedHints(source: string): Array<{ line: number; text: string }> {
  const lines = source.split(/\r?\n/);
  const usesNextImage = /from\s+["']next\/image["']/.test(source);
  const found: Array<{ line: number; text: string }> = [];
  lines.forEach((raw, index) => {
    const text = raw.trim();
    if (!text || isComment(text) || text.startsWith("import ")) return;
    const isHint =
      HINT_CALL.test(text) || (usesNextImage && (IMAGE_ATTR_OWN_LINE.test(text) || IMAGE_ATTR_INLINE.test(text)));
    if (isHint && !isGuarded(lines, index)) found.push({ line: index + 1, text });
  });
  return found;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(rel);
    return /\.(tsx?|jsx?)$/.test(entry.name) ? [rel] : [];
  });
}

describe("the detector itself", () => {
  it("flags an unguarded hint call", () => {
    expect(findUnguardedHints(`function S() {\n  preinit(href, { as: "style" });\n  return null;\n}`)).toEqual([
      { line: 2, text: 'preinit(href, { as: "style" });' },
    ]);
    expect(findUnguardedHints(`ReactDOM.preload(src, { as: "image" });`)).toHaveLength(1);
  });

  it("accepts a hint inside a typeof window block, nested or on the same line", () => {
    const block = `if (typeof window !== "undefined" && fonts.length > 0) {\n  try {\n    preconnect(a);\n    for (const f of fonts) preinit(f, { as: "style" });\n  } catch {}\n}`;
    expect(findUnguardedHints(block)).toEqual([]);
    expect(findUnguardedHints(`if (typeof window !== 'undefined') prefetchDNS(a);`)).toEqual([]);
  });

  it("flags a hint after the guard's block has closed, and one placed before a guard on the same line", () => {
    const closed = `if (typeof window !== "undefined") {\n  warm();\n}\npreload(src, { as: "font" });`;
    expect(findUnguardedHints(closed).map((f) => f.line)).toEqual([4]);
    expect(findUnguardedHints(`preconnect(a); if (typeof window !== "undefined") warm();`)).toHaveLength(1);
  });

  it("ignores comments, imports and other words", () => {
    const source = [
      `import { preconnect, preinit } from "react-dom";`,
      `// preinit(href) would hoist a link`,
      ` * preload(x) in a doc comment`,
      `{/* gradient takes priority over image */}`,
      `const preloaded = usePreloadedThing();`,
    ].join("\n");
    expect(findUnguardedHints(source)).toEqual([]);
  });

  it("flags next/image priority and preload attributes, but not other elements' attributes", () => {
    const image = (attr: string) => `import Image from "next/image";\nconst a = (\n  <Image\n    src="/a.png"\n    ${attr}\n  />\n);`;
    expect(findUnguardedHints(image("priority")).map((f) => f.line)).toEqual([5]);
    expect(findUnguardedHints(image("priority={isFirst}")).map((f) => f.line)).toEqual([5]);
    expect(findUnguardedHints(image("preload")).map((f) => f.line)).toEqual([5]);
    expect(findUnguardedHints(`import Image from "next/image";\nconst a = <Image src="/a.png" alt="" priority />;`)).toHaveLength(1);
    expect(findUnguardedHints(image("priority={false}"))).toEqual([]);
    // A <video preload="metadata"> is not a resource hint, with or without next/image in the file.
    expect(findUnguardedHints(image('preload="metadata"'))).toEqual([]);
    expect(findUnguardedHints(`const v = (\n  <video\n    preload\n  />\n);`)).toEqual([]);
  });
});

describe("section renderers request no resource hints during a server render", () => {
  const files = SCANNED_DIRS.flatMap(sourceFiles);

  it("scans the real section tree", () => {
    expect(files).toContain("components/sections/HeroCarousel.tsx");
    expect(files).toContain("components/sections/CTAFooter.tsx");
    expect(files).toContain("components/sections/ServerSectionMarkup.tsx");
    expect(files.some((f) => f.startsWith("components/layout/"))).toBe(true);
  });

  it("every preinit / preload / preconnect / prefetchDNS call and next/image priority is behind a typeof window guard (or allowlisted with a reason)", () => {
    const usedAllowances = new Set<string>();
    const violations = files.flatMap((file) =>
      findUnguardedHints(readFileSync(path.join(ROOT, file), "utf8"))
        .filter(({ text }) => {
          const key = `${file}: ${text}`;
          if (!(key in ALLOWED)) return true;
          usedAllowances.add(key);
          return false;
        })
        .map(({ line, text }) => `${file}:${line}: ${text}`),
    );
    expect(
      violations,
      'Resource hint requested during render without a guard. On the server it is hoisted into the real page <head> ' +
        'from the SSR_SECTIONS markup copy. Wrap it in `if (typeof window !== "undefined") { ... }` ' +
        "(see HeroCarousel.tsx / CTAFooter.tsx), or add it to ALLOWED in this file with the reason it is safe.",
    ).toEqual([]);
    // Every allowlist entry has a reason and still matches something.
    for (const [key, reason] of Object.entries(ALLOWED)) {
      expect(reason.trim().length, `ALLOWED["${key}"] needs a reason`).toBeGreaterThan(10);
      expect(usedAllowances.has(key), `ALLOWED["${key}"] no longer matches any line: remove it`).toBe(true);
    }
  });
});
