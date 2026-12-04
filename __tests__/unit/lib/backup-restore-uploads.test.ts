import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Restoring the media part of a backup must only ever write inside the uploads folder, and
// must not bring back file types that are never served as content.

vi.mock('@/lib/prisma', () => ({ default: {} }))

import { resolveUploadRestorePath, restoreUploadEntries } from '@/lib/backup'
import { SAFE_UPLOAD_EXTENSIONS } from '@/lib/media/serve-headers'

const root = mkdtempSync(path.join(tmpdir(), 'backup-restore-'))
const UPLOADS = path.join(root, 'public', 'images', 'uploads')
const DATA = Buffer.from('file-bytes')

const entry = (entryName: string, opts: { isDirectory?: boolean; attr?: number } = {}) => ({
  entryName,
  isDirectory: opts.isDirectory ?? false,
  attr: opts.attr ?? 0,
  getData: () => DATA,
})

/** Every file under `dir`, as forward-slash paths relative to it. */
function tree(dir: string, base = ''): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? tree(path.join(dir, d.name), `${base}${d.name}/`) : [`${base}${d.name}`]
  )
}

beforeEach(() => {
  rmSync(root, { recursive: true, force: true })
  mkdirSync(UPLOADS, { recursive: true })
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('resolveUploadRestorePath', () => {
  it('maps a normal entry to a path inside the uploads folder', () => {
    expect(resolveUploadRestorePath(UPLOADS, 'uploads/photo.webp')).toBe(path.join(UPLOADS, 'photo.webp'))
    expect(resolveUploadRestorePath(UPLOADS, 'uploads/2026/12/photo.PNG')).toBe(
      path.join(UPLOADS, '2026', '12', 'photo.PNG')
    )
    expect(resolveUploadRestorePath(UPLOADS, 'uploads/a/../b.png')).toBe(path.join(UPLOADS, 'b.png'))
    expect(resolveUploadRestorePath(UPLOADS, 'uploads/clip.mp4')).toBe(path.join(UPLOADS, 'clip.mp4'))
    expect(resolveUploadRestorePath(UPLOADS, 'uploads/doc.pdf')).toBe(path.join(UPLOADS, 'doc.pdf'))
    expect(resolveUploadRestorePath(UPLOADS, 'uploads/favicon.ico')).toBe(path.join(UPLOADS, 'favicon.ico'))
  })

  it.each([
    'uploads/../evil.png',
    'uploads/../../evil.png',
    'uploads/../../../../etc/cron.d/evil',
    'uploads/a/../../evil.png',
    'uploads/..',
    'uploads/.',
    'uploads/',
    'uploads/../uploads-evil/x.png',
    'uploads/a\0.png',
    'config/site.json',
    'manifest.json',
    '../uploads/x.png',
    'xuploads/x.png',
  ])('refuses %j', (name) => {
    expect(resolveUploadRestorePath(UPLOADS, name)).toBeNull()
  })

  it('refuses an absolute path smuggled into the entry name', () => {
    const outside = path.join(root, 'outside.png')
    expect(resolveUploadRestorePath(UPLOADS, `uploads/${outside}`)).toSatisfy(
      (p: string | null) => p === null || p.startsWith(path.resolve(UPLOADS) + path.sep)
    )
    expect(resolveUploadRestorePath(UPLOADS, 'uploads//etc/passwd.png')).toSatisfy(
      (p: string | null) => p === null || p.startsWith(path.resolve(UPLOADS) + path.sep)
    )
  })

  it('restores only the safe extensions, in any letter case', () => {
    for (const ext of SAFE_UPLOAD_EXTENSIONS) {
      expect(resolveUploadRestorePath(UPLOADS, `uploads/a.${ext}`), ext).toBe(path.join(UPLOADS, `a.${ext}`))
      expect(resolveUploadRestorePath(UPLOADS, `uploads/a.${ext.toUpperCase()}`), ext).toBe(
        path.join(UPLOADS, `a.${ext.toUpperCase()}`)
      )
    }
    for (const ext of [
      'svg', 'svgz', 'html', 'htm', 'xhtml', 'xml', 'js', 'mjs', 'css', 'upload',
      'shtml', 'xht', 'xsl', 'xsd', 'rdf', 'rss', 'atom', 'mathml', 'php', 'txt', 'json', 'mov', 'tiff',
    ]) {
      expect(resolveUploadRestorePath(UPLOADS, `uploads/a.${ext}`), ext).toBeNull()
      expect(resolveUploadRestorePath(UPLOADS, `uploads/a.${ext.toUpperCase()}`), ext).toBeNull()
      expect(resolveUploadRestorePath(UPLOADS, `uploads/nested/a.png.${ext}`), ext).toBeNull()
    }
    expect(resolveUploadRestorePath(UPLOADS, 'uploads/.svg')).toBeNull()
    expect(resolveUploadRestorePath(UPLOADS, 'uploads/noext')).toBeNull()
    expect(resolveUploadRestorePath(UPLOADS, 'uploads/a.')).toBeNull()
    expect(resolveUploadRestorePath(UPLOADS, 'uploads/a.svg.png')).toBe(path.join(UPLOADS, 'a.svg.png'))
  })
})

describe('restoreUploadEntries', () => {
  it('writes safe entries and skips everything that escapes, is dangerous, or is not a file', () => {
    const restored = restoreUploadEntries(
      [
        entry('uploads/photo.webp'),
        entry('uploads/nested/deep/clip.mp4'),
        entry('uploads/doc.pdf'),
        entry('uploads/../escaped.png'),
        entry('uploads/../../escaped2.png'),
        entry('uploads/nested/../../../escaped3.png'),
        entry('uploads/logo.svg'),
        entry('uploads/page.HTML'),
        entry('uploads/x-1.upload'),
        entry('uploads/page.shtml'),
        entry('uploads/feed.rss'),
        entry('uploads/noext'),
        entry('uploads/dir/', { isDirectory: true }),
        entry('uploads/link.png', { attr: (0o120777 << 16) >>> 0 }),
        entry('config/site.json'),
        entry('manifest.json'),
      ],
      UPLOADS
    )

    expect(restored).toBe(3)
    expect(tree(UPLOADS).sort()).toEqual(['doc.pdf', 'nested/deep/clip.mp4', 'photo.webp'])
    expect(readFileSync(path.join(UPLOADS, 'photo.webp')).equals(DATA)).toBe(true)
    // nothing was written anywhere else under the temp root
    expect(tree(root).sort()).toEqual([
      'public/images/uploads/doc.pdf',
      'public/images/uploads/nested/deep/clip.mp4',
      'public/images/uploads/photo.webp',
    ])
  })

  it('does not write through a symlink that already sits in the uploads folder', () => {
    const outside = path.join(root, 'outside')
    mkdirSync(outside, { recursive: true })
    writeFileSync(path.join(outside, 'target.png'), 'original')
    try {
      symlinkSync(outside, path.join(UPLOADS, 'linkdir'), 'junction')
      symlinkSync(path.join(outside, 'target.png'), path.join(UPLOADS, 'linkfile.png'), 'file')
    } catch {
      return // symlinks not permitted on this machine; covered on CI
    }

    const restored = restoreUploadEntries(
      [entry('uploads/linkdir/new.png'), entry('uploads/linkfile.png'), entry('uploads/ok.png')],
      UPLOADS
    )

    expect(restored).toBe(1)
    expect(readdirSync(outside)).toEqual(['target.png'])
    expect(readFileSync(path.join(outside, 'target.png'), 'utf8')).toBe('original')
    expect(existsSync(path.join(UPLOADS, 'ok.png'))).toBe(true)
  })
})
