import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

// Guard: no route under app/api/media/ may derive the extension of a file it WRITES from the
// client-supplied filename. A stored extension must come from extensionFor(<sniffed type>).

const MEDIA_API = join(__dirname, '..', '..', '..', 'app', 'api', 'media')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx|js|mjs)$/.test(entry) ? [full] : []
  })
}

const rel = (file: string) => relative(MEDIA_API, file).split(sep).join('/')

/** Strip comments so prose about the old behaviour cannot trip (or hide from) the scan. */
const code = (file: string) =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')

const WRITES_FILES = /\bwriteFile\s*\(|\bcreateWriteStream\s*\(|\.toFile\s*\(|\brename\s*\(/
const EXTENSION_FROM_NAME = [
  /\bextname\s*\(/,
  /\.split\(\s*["'`]\.["'`]\s*\)\s*\.\s*(pop|at)\s*\(/,
  /\.split\(\s*["'`]\.["'`]\s*\)\s*\[/,
  /\.lastIndexOf\(\s*["'`]\.["'`]\s*\)/,
]

describe('app/api/media — stored extensions are never taken from the client filename', () => {
  const files = sourceFiles(MEDIA_API)
  const writers = files.filter((f) => WRITES_FILES.test(code(f)))

  it('finds the two upload routes as the only file-writing routes', () => {
    expect(writers.map(rel).sort()).toEqual(['upload-simple/route.ts', 'upload/route.ts'])
  })

  it.each(writers.map((f) => [rel(f), f]))('%s does not read an extension out of a filename', (_name, file) => {
    const src = code(file)
    for (const pattern of EXTENSION_FROM_NAME) expect(src, String(pattern)).not.toMatch(pattern)
  })

  it.each(writers.map((f) => [rel(f), f]))(
    '%s types the file with classifyUpload and names it with extensionFor',
    (_name, file) => {
      const src = code(file)
      expect(src).toMatch(/\bclassifyUpload\s*\(/)
      expect(src).toMatch(/\bextensionFor\s*\(/)
    }
  )
})
