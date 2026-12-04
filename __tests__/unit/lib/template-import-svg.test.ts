import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sniffMediaType } from '@/lib/media/sniff'
import { SVG, SVG_WITH_SCRIPT, HTML } from '../../helpers/media-fixtures'

// Template import must never store a client-supplied SVG as-is in the served uploads folder:
// SVG images are converted to WebP, exactly like every other imported image.

const root = mkdtempSync(join(tmpdir(), 'template-import-svg-'))
const UPLOADS = join(root, 'public', 'images', 'uploads')

beforeAll(() => {
  vi.spyOn(process, 'cwd').mockReturnValue(root)
})

afterAll(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('uploadSvgBuffer', () => {
  it.each([
    ['a plain SVG', SVG, 'assets/logo.svg', 'logo'],
    ['an SVG containing a <script>', SVG_WITH_SCRIPT, 'img/icons/Brand Mark.SVG', 'Brand_Mark'],
  ])('stores %s as WebP and returns a .webp URL', async (_label, bytes, entryName, base) => {
    const { uploadSvgBuffer } = await import('@/lib/template-import-utils')
    const url = await uploadSvgBuffer(Buffer.from(bytes), entryName)

    expect(url).toMatch(new RegExp(`^/images/uploads/${base}-\\d+\\.webp$`))
    const stored = url.replace('/images/uploads/', '')
    expect(readdirSync(UPLOADS)).toContain(stored)
    const out = readFileSync(join(UPLOADS, stored))
    expect(sniffMediaType(Uint8Array.from(out))).toBe('image/webp')
    expect(out.toString('latin1')).not.toMatch(/<svg|<script|alert\(/i)
  })

  it('never leaves an .svg (or any non-WebP) file in the uploads folder', async () => {
    const { uploadSvgBuffer } = await import('@/lib/template-import-utils')
    await uploadSvgBuffer(Buffer.from(SVG), 'x.svg')
    for (const name of readdirSync(UPLOADS)) expect(name).toMatch(/\.webp$/)
  })

  it('rejects a file that is not an image at all, storing nothing new', async () => {
    const { uploadSvgBuffer } = await import('@/lib/template-import-utils')
    const before = readdirSync(UPLOADS)
    await expect(uploadSvgBuffer(Buffer.from(HTML), 'page.svg')).rejects.toThrow()
    expect(readdirSync(UPLOADS)).toEqual(before)
  })
})
