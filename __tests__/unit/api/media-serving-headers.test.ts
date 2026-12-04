import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NextRequest } from 'next/server'
import { mediaServeHeaders, SAFE_UPLOAD_EXTENSIONS } from '@/lib/media/serve-headers'
import { HTML, MP4, PDF, PNG_SIGNATURE, SVG } from '../../helpers/media-fixtures'

// Both public serving routes (/uploads/* and /images/uploads/*) must type every response from
// a fixed extension map, forbid content sniffing, and never serve active content inline.

const IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
const VIDEO_CSP = "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; sandbox"
const CACHE = 'public, max-age=31536000, immutable'
const SECRET = 'TOP-SECRET-OUTSIDE-UPLOADS'

const FILES: Record<string, Uint8Array> = {
  'a.png': PNG_SIGNATURE,
  'a.jpg': PNG_SIGNATURE,
  'a.jpeg': PNG_SIGNATURE,
  'a.webp': PNG_SIGNATURE,
  'a.gif': PNG_SIGNATURE,
  'a.ico': PNG_SIGNATURE,
  'a.avif': PNG_SIGNATURE,
  'a.glb': PNG_SIGNATURE,
  'a.shtml': HTML,
  'a.xht': HTML,
  'a.xsl': SVG,
  'a.blend': PNG_SIGNATURE,
  'UPPER.PNG': PNG_SIGNATURE,
  'a.mp4': MP4,
  'a.webm': MP4,
  'a.pdf': PDF,
  'a.svg': SVG,
  'a.html': HTML,
  'a.htm': HTML,
  'a.xml': SVG,
  'a.js': HTML,
  'a.png.svg': SVG,
  'a.svg.upload': SVG,
  'noext': SVG,
}

let root: string

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'media-serving-'))
  for (const dir of [join(root, 'public', 'uploads'), join(root, 'public', 'images', 'uploads')]) {
    mkdirSync(join(dir, 'nested'), { recursive: true })
    for (const [name, bytes] of Object.entries(FILES)) writeFileSync(join(dir, name), bytes)
    writeFileSync(join(dir, 'nested', 'deep.svg'), SVG)
  }
  writeFileSync(join(root, 'public', 'secret.txt'), SECRET)
  writeFileSync(join(root, 'public', 'images', 'secret.txt'), SECRET)
  vi.spyOn(process, 'cwd').mockReturnValue(root)
})

afterAll(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

type Getter = (segments: string[]) => Promise<Response>

const routes: Array<[string, Getter]> = [
  [
    '/uploads/[...path]',
    async (segments) => {
      const { GET } = await import('@/app/uploads/[...path]/route')
      const req = new Request('http://localhost/uploads/x') as unknown as NextRequest
      return GET(req, { params: Promise.resolve({ path: segments }) })
    },
  ],
  [
    '/images/uploads/[...path]',
    async (segments) => {
      const { GET } = await import('@/app/images/uploads/[...path]/route')
      const req = new Request('http://localhost/images/uploads/x') as unknown as NextRequest
      return GET(req, { params: Promise.resolve({ path: segments }) })
    },
  ],
]

describe.each(routes)('GET %s — response headers', (_name, get) => {
  it.each([
    ['a.png', 'image/png'],
    ['a.jpg', 'image/jpeg'],
    ['a.jpeg', 'image/jpeg'],
    ['a.webp', 'image/webp'],
    ['a.gif', 'image/gif'],
    ['a.ico', 'image/x-icon'],
    ['a.avif', 'image/avif'],
    ['UPPER.PNG', 'image/png'],
  ])('serves %s inline as %s with nosniff and a sandboxing CSP', async (file, type) => {
    const res = await get([file])
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe(type)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Security-Policy')).toBe(IMAGE_CSP)
    expect(res.headers.get('Content-Disposition')).toBeNull()
    expect(res.headers.get('Cache-Control')).toBe(CACHE)
    expect(res.headers.get('Content-Length')).toBe(String(FILES[file].length))
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(FILES[file]))).toBe(true)
  })

  it.each([
    ['a.mp4', 'video/mp4'],
    ['a.webm', 'video/webm'],
  ])('serves %s inline as %s with nosniff and a sandboxing CSP', async (file, type) => {
    const res = await get([file])
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe(type)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Security-Policy')).toBe(VIDEO_CSP)
    expect(res.headers.get('Content-Disposition')).toBeNull()
    expect(res.headers.get('Cache-Control')).toBe(CACHE)
    expect(res.headers.get('Content-Length')).toBe(String(FILES[file].length))
  })

  it('serves a PDF inline with nosniff and WITHOUT a sandbox (browsers will not render a sandboxed PDF)', async () => {
    const res = await get(['a.pdf'])
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Security-Policy')).toBeNull()
    expect(res.headers.get('Content-Disposition')).toBeNull()
    expect(res.headers.get('Cache-Control')).toBe(CACHE)
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(PDF))).toBe(true)
  })

  it('serves a 3D model (.glb) as an inert binary type with nosniff, for fetch-based loaders', async () => {
    const res = await get(['a.glb'])
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('model/gltf-binary')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Cache-Control')).toBe(CACHE)
  })

  it.each([
    [['a.svg']],
    [['a.html']],
    [['a.htm']],
    [['a.xml']],
    [['a.js']],
    [['a.shtml']],
    [['a.xht']],
    [['a.xsl']],
    [['a.blend']],
    [['a.png.svg']],
    [['a.svg.upload']],
    [['noext']],
    [['nested', 'deep.svg']],
  ])('serves %j as a download, never as active content', async (segments) => {
    const res = await get(segments)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream')
    expect(res.headers.get('Content-Disposition')).toBe('attachment')
    expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox")
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Cache-Control')).toBe(CACHE)
  })

  it('never answers with an SVG, HTML or script content type', async () => {
    for (const name of Object.keys(FILES)) {
      const type = (await get([name])).headers.get('Content-Type') ?? ''
      expect(type, name).not.toMatch(/svg|html|xml|javascript|text\//i)
    }
  })

  it('still 404s for a missing file and for a directory', async () => {
    expect((await get(['nope.png'])).status).toBe(404)
    expect((await get(['nested'])).status).toBe(404)
  })

  it('still refuses traversal out of the uploads root', async () => {
    for (const segments of [
      ['..', 'secret.txt'],
      ['nested', '..', '..', 'secret.txt'],
      ['../secret.txt'],
      ['..', '..', 'secret.txt'],
    ]) {
      const res = await get(segments)
      expect([400, 404], segments.join('/')).toContain(res.status)
      expect(Buffer.from(await res.arrayBuffer()).toString('utf8')).not.toContain(SECRET)
    }
  })
})

describe('mediaServeHeaders', () => {
  it('always sets nosniff, length and the long-lived cache header', () => {
    for (const name of ['a.png', 'a.mp4', 'a.pdf', 'a.svg', '', '.', '..svg', 'a.']) {
      const h = mediaServeHeaders(name, 7)
      expect(h['X-Content-Type-Options'], name).toBe('nosniff')
      expect(h['Content-Length'], name).toBe('7')
      expect(h['Cache-Control'], name).toBe(CACHE)
    }
  })

  it('falls back to a download for unknown, empty and prototype-named extensions', () => {
    for (const name of ['', 'x', 'a.', 'a.svg', 'a.SVG', 'a.svgz', 'a.xhtml', 'a.constructor', 'a.__proto__', 'a.toString']) {
      const h = mediaServeHeaders(name, 1)
      expect(h['Content-Type'], name).toBe('application/octet-stream')
      expect(h['Content-Disposition'], name).toBe('attachment')
    }
  })

  it('uses only the last extension', () => {
    expect(mediaServeHeaders('a.svg.png', 1)['Content-Type']).toBe('image/png')
    expect(mediaServeHeaders('a.png.svg', 1)['Content-Type']).toBe('application/octet-stream')
  })
})

describe('one safe list for both serving paths', () => {
  it('the route handlers serve exactly SAFE_UPLOAD_EXTENSIONS inline and download everything else', () => {
    for (const ext of SAFE_UPLOAD_EXTENSIONS) {
      const h = mediaServeHeaders(`a.${ext}`, 1)
      expect(h['Content-Type'], ext).not.toBe('application/octet-stream')
      expect(h['Content-Disposition'], ext).toBeUndefined()
    }
    for (const ext of ['svg', 'shtml', 'xht', 'xsl', 'xsd', 'rdf', 'rss', 'atom', 'mathml', 'html', 'js', 'tiff', 'blend', 'upload']) {
      const h = mediaServeHeaders(`a.${ext}`, 1)
      expect(h['Content-Type'], ext).toBe('application/octet-stream')
      expect(h['Content-Disposition'], ext).toBe('attachment')
    }
  })
})
