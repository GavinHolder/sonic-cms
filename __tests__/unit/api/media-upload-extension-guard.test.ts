import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

// Guard: nothing under app/ or lib/ may write a file into the publicly served upload folders
// under an extension taken from client input (an upload's filename, a ZIP entry name, …).
// Every file that writes there is listed below with the rule it has to satisfy, so adding a
// new writer fails this test until it has been reviewed and given a rule.

const ROOT = join(__dirname, '..', '..', '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) return entry === 'node_modules' ? [] : sourceFiles(full)
    return /\.(ts|tsx|js|mjs)$/.test(entry) ? [full] : []
  })
}

const rel = (file: string) => relative(ROOT, file).split(sep).join('/')

/** Strip comments so prose about old behaviour cannot trip (or hide from) the scan. */
const code = (file: string) =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')

const WRITES_FILES =
  /\bwriteFile(Sync)?\s*\(|\bcreateWriteStream\s*\(|\.toFile\s*\(|\brename(Sync)?\s*\(|\bcopyFile(Sync)?\s*\(/
const MENTIONS_UPLOADS = /uploads/
/** Real file access (not just prose that mentions these words, e.g. the in-app docs text). */
const USES_FS_OR_SHARP = /["'](?:node:)?fs(?:\/promises)?["']|["']sharp["']/

/** Ways of reading an extension out of a name. */
const EXTENSION_FROM_NAME = [
  /\bextname\s*\(/,
  /\.split\(\s*["'`]\.["'`]\s*\)\s*\.\s*(pop|at)\s*\(/,
  /\.split\(\s*["'`]\.["'`]\s*\)\s*\[/,
  /\.lastIndexOf\(\s*["'`]\.["'`]\s*\)/,
]

function expectNoExtensionFromName(src: string) {
  for (const pattern of EXTENSION_FROM_NAME) expect(src, String(pattern)).not.toMatch(pattern)
}

/** Upload routes: typed by content, named by extensionFor(). */
function contentTypedUpload(src: string) {
  expectNoExtensionFromName(src)
  expect(src).toMatch(/\bclassifyUpload\s*\(/)
  expect(src).toMatch(/\bextensionFor\s*\(/)
}

const RULES: Record<string, (src: string) => void> = {
  'app/api/media/upload/route.ts': contentTypedUpload,
  'app/api/media/upload-simple/route.ts': contentTypedUpload,

  // Template import: every stored file is re-encoded by the image pipeline to a fixed .webp
  // name. (It reads entry extensions only to pick which ZIP entries are images.)
  'lib/template-import-utils.ts': (src) => {
    expect(src).not.toMatch(/\bwriteFile(Sync)?\s*\(|\bcreateWriteStream\s*\(|\brename(Sync)?\s*\(|\bcopyFile(Sync)?\s*\(/)
    const outNames = src.match(/const outName\s*=\s*`[^`]*`/g) ?? []
    expect(outNames.length).toBeGreaterThan(0)
    for (const decl of outNames) expect(decl).toMatch(/\.webp`$/)
    expect(src).not.toMatch(/\.svg`/)
    const toFileCalls = src.match(/\.toFile\s*\(/g) ?? []
    const fixedNameCalls = src.match(/\.toFile\(join\(UPLOAD_DIR, outName\)\)/g) ?? []
    expect(toFileCalls.length).toBeGreaterThan(0)
    expect(fixedNameCalls).toHaveLength(toFileCalls.length)
  },

  // Backup restore keeps original names by design, so it must go through the path check that
  // confines writes to the uploads folder and refuses the dangerous extensions.
  'lib/backup.ts': (src) => {
    expect(src).toMatch(/import\s*\{\s*DANGEROUS_EXTENSIONS\s*\}\s*from\s*["']@\/lib\/media\/serve-headers["']/)
    expect(src).toMatch(/const destPath = resolveUploadRestorePath\(uploadsDir, entry\.entryName\)\s*\n\s*if \(!destPath\) continue/)
    expect(src).toMatch(/restoreUploadEntries\(zip\.getEntries\(\), UPLOADS_DIR\)/)
    // the only write into the uploads folder is the checked one
    expect(src).not.toMatch(/path\.join\(UPLOADS_DIR,[^)]*\)\s*\n?[^\n]*writeFileSync/)
    expect(src.match(/writeFileSync\(destPath, entry\.getData\(\)\)/g) ?? []).toHaveLength(2) // uploads + config
  },

  // 3D models: the name is built by the caller from a database id and a fixed extension.
  'lib/volt-3d-upload.ts': (src) => {
    expectNoExtensionFromName(src)
    const caller = code(join(ROOT, 'app', 'api', 'volt-3d', 'route.ts'))
    const calls = caller.match(/saveUploadedFile\([^)]*\)/g) ?? []
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) expect(call).toMatch(/`\$\{asset\.id\}_v\$\{versionNum\}\.(glb|blend)`\)$/)
  },
}

describe('writes into the served upload folders never take an extension from client input', () => {
  const files = [...sourceFiles(join(ROOT, 'app')), ...sourceFiles(join(ROOT, 'lib'))]
  const writers = files.filter((f) => {
    const src = code(f)
    return WRITES_FILES.test(src) && MENTIONS_UPLOADS.test(src) && USES_FS_OR_SHARP.test(src)
  })

  it('every file that writes into an upload folder is known and has a rule', () => {
    expect(writers.map(rel).sort()).toEqual(Object.keys(RULES).sort())
  })

  it.each(Object.keys(RULES))('%s satisfies its rule', (name) => {
    RULES[name](code(join(ROOT, ...name.split('/'))))
  })
})
