import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'
import { sniffMediaType, MOV_NOT_SUPPORTED_MESSAGE } from '@/lib/media/sniff'
import {
  ascii,
  concat,
  ftyp,
  realGif,
  realJpeg,
  realPng,
  realWebp,
  HTML,
  MOV,
  MP4,
  PDF,
  PNG_SIGNATURE,
  SVG,
  SVG_WITH_SCRIPT,
  WEBM,
  XML_SVG,
} from '../../helpers/media-fixtures'

// Both upload routes must type a file by its CONTENT and store it under a server-derived
// extension. The client's declared type and filename are never trusted for either.

vi.mock('@/lib/prisma', () => ({
  default: {
    mediaAsset: { create: vi.fn(), findFirst: vi.fn() },
    auditLog: { create: vi.fn(), deleteMany: vi.fn() },
  },
}))

import prisma from '@/lib/prisma'

type Fn = ReturnType<typeof vi.fn>
const db = prisma as unknown as {
  mediaAsset: { create: Fn; findFirst: Fn }
  auditLog: { create: Fn; deleteMany: Fn }
}

const root = mkdtempSync(join(tmpdir(), 'media-upload-'))
const UPLOADS = join(root, 'public', 'uploads')
const SIMPLE = join(root, 'public', 'images', 'uploads')
process.env.UPLOAD_DIR = UPLOADS
process.env.MEDIA_URL = '/uploads'
delete process.env.MAX_IMAGE_SIZE
delete process.env.MAX_VIDEO_SIZE

const cookie = `access_token=${generateAccessToken({
  userId: 'user-1',
  email: 'test@example.com',
  username: 'testuser',
  role: UserRole.EDITOR,
})}`

function emptyDirs() {
  for (const dir of [UPLOADS, SIMPLE]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
}

beforeAll(() => {
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

beforeEach(() => {
  emptyDirs()
  vi.clearAllMocks()
  db.mediaAsset.findFirst.mockResolvedValue(null)
  db.mediaAsset.create.mockResolvedValue({
    id: 'media-1',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    uploadedByUser: { username: 'testuser' },
  })
  db.auditLog.create.mockResolvedValue({})
  db.auditLog.deleteMany.mockResolvedValue({ count: 0 })
})

afterAll(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function form(bytes: Uint8Array, type: string, name?: string): FormData {
  const fd = new FormData()
  const blob = new Blob([Buffer.from(bytes)], { type })
  if (name === undefined) fd.append('file', blob)
  else fd.append('file', blob, name)
  return fd
}

function request(path: string, body: FormData, withCookie = true): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    body,
    headers: withCookie ? { cookie } : {},
  })
}

const sniffFile = (dir: string, name: string) => sniffMediaType(Uint8Array.from(readFileSync(join(dir, name))))

// ───────────────────────────── POST /api/media/upload ─────────────────────────────

async function upload(bytes: Uint8Array, type: string, name?: string, withCookie = true) {
  const { POST } = await import('@/app/api/media/upload/route')
  const res = await POST(request('/api/media/upload', form(bytes, type, name), withCookie))
  return { res, json: await res.json() }
}

describe('POST /api/media/upload — rejects files whose content is not an allowed type', () => {
  const cases: Array<[string, Uint8Array, string, string]> = [
    ['SVG declared as video/mp4', SVG, 'video/mp4', 'clip.mp4'],
    ['SVG declared as video/mp4 with an .svg name', SVG, 'video/mp4', 'x.svg'],
    ['XML+SVG declared as video/webm', XML_SVG, 'video/webm', 'x.svg'],
    ['HTML declared as image/png', HTML, 'image/png', 'x.html'],
    ['HTML declared as video/mp4', HTML, 'video/mp4', 'x.html'],
    ['PDF declared as video/mp4 (PDF is not accepted by this route)', PDF, 'video/mp4', 'x.pdf'],
    ['QuickTime-brand ftyp declared as video/mp4', ftyp('qt  '), 'video/mp4', 'x.mov'],
    ['AVIF declared as image/png (not accepted by this route)', ftyp('avif'), 'image/png', 'x.png'],
    ['empty file declared as image/png', new Uint8Array(0), 'image/png', 'x.png'],
  ]

  it.each(cases)('%s', async (_label, bytes, type, name) => {
    const { res, json } = await upload(bytes, type, name)
    expect(res.status).toBe(400)
    expect(json.success).toBe(false)
    expect(json.error.code).toBe('INVALID_FILE_TYPE')
    expect(json.error.field).toBe('file')
    expect(readdirSync(UPLOADS)).toEqual([])
    expect(db.mediaAsset.create).not.toHaveBeenCalled()
  })

  it('rejects content that contradicts the declared class (image declared as video, video declared as image)', async () => {
    const a = await upload(await realPng(), 'video/mp4', 'x.mp4')
    expect(a.res.status).toBe(400)
    expect(a.json.error.code).toBe('INVALID_FILE_TYPE')
    const b = await upload(MP4, 'image/png', 'x.png')
    expect(b.res.status).toBe(400)
    expect(b.json.error.code).toBe('INVALID_FILE_TYPE')
    expect(readdirSync(UPLOADS)).toEqual([])
  })

  it('refuses MOV video with specific guidance, whether declared honestly or as MP4', async () => {
    for (const declared of ['video/quicktime', 'video/mp4']) {
      const { res, json } = await upload(MOV, declared, 'clip.mov')
      expect(res.status).toBe(400)
      expect(json.error).toEqual({ code: 'INVALID_FILE_TYPE', message: MOV_NOT_SUPPORTED_MESSAGE, field: 'file' })
    }
    expect(readdirSync(UPLOADS)).toEqual([])
  })

  it('still rejects SVG however it is declared (this route never accepted SVG)', async () => {
    for (const declared of ['image/svg+xml', 'image/png', 'image/webp']) {
      const { res, json } = await upload(SVG_WITH_SCRIPT, declared, 'logo.svg')
      expect(res.status).toBe(400)
      expect(json.error.code).toBe('INVALID_FILE_TYPE')
    }
    expect(readdirSync(UPLOADS)).toEqual([])
  })

  it('still rejects a declared type outside the allow-list (unchanged)', async () => {
    const { res, json } = await upload(SVG, 'image/svg+xml', 'x.svg')
    expect(res.status).toBe(400)
    expect(json.error.code).toBe('INVALID_FILE_TYPE')
    expect(readdirSync(UPLOADS)).toEqual([])
  })

  it('a PNG signature followed by markup is never stored (image decode fails, nothing written)', async () => {
    const { res, json } = await upload(concat(PNG_SIGNATURE, SVG), 'image/png', 'x.svg')
    expect(res.status).toBe(500)
    expect(json.success).toBe(false)
    expect(readdirSync(UPLOADS)).toEqual([])
    expect(db.mediaAsset.create).not.toHaveBeenCalled()
  })

  it('still requires an EDITOR session and writes nothing without one', async () => {
    const { res } = await upload(await realPng(), 'image/png', 'x.png', false)
    expect(res.status).toBe(401)
    expect(readdirSync(UPLOADS)).toEqual([])
  })
})

describe('POST /api/media/upload — accepts real media under a server-derived extension', () => {
  const cases: Array<[string, (() => Promise<Uint8Array>) | Uint8Array, string, string | undefined, string, string]> = [
    ['PNG named x.svg', realPng, 'image/png', 'x.svg', 'png', 'image/png'],
    ['PNG named x.html', realPng, 'image/png', 'x.html', 'png', 'image/png'],
    ['PNG named photo.png', realPng, 'image/png', 'photo.png', 'png', 'image/png'],
    ['PNG named PHOTO.PNG', realPng, 'image/png', 'PHOTO.PNG', 'png', 'image/png'],
    ['PNG with a double extension', realPng, 'image/png', 'a.png.svg', 'png', 'image/png'],
    ['PNG with no extension', realPng, 'image/png', 'photo', 'png', 'image/png'],
    ['PNG with no filename', realPng, 'image/png', undefined, 'png', 'image/png'],
    ['JPEG named x.svg', realJpeg, 'image/jpeg', 'x.svg', 'jpg', 'image/jpeg'],
    ['JPEG declared as image/jpg', realJpeg, 'image/jpg', 'photo.jpeg', 'jpg', 'image/jpeg'],
    ['JPEG declared as image/png', realJpeg, 'image/png', 'photo.png', 'jpg', 'image/jpeg'],
    ['WebP named x.html', realWebp, 'image/webp', 'x.html', 'webp', 'image/webp'],
    ['GIF named x.svg', realGif, 'image/gif', 'x.svg', 'gif', 'image/gif'],
    ['MP4 named x.svg', MP4, 'video/mp4', 'x.svg', 'mp4', 'video/mp4'],
    ['MP4 named a.html.svg', MP4, 'video/mp4', 'a.html.svg', 'mp4', 'video/mp4'],
    ['WebM named x.html', WEBM, 'video/webm', 'x.html', 'webm', 'video/webm'],
    ['MP4 with a 3GPP major brand and an isom compatible brand', ftyp('3gp4', ['isom']), 'video/mp4', 'phone.3gp', 'mp4', 'video/mp4'],
  ]

  it.each(cases)('%s', async (_label, make, declared, name, ext, mime) => {
    const bytes = typeof make === 'function' ? await make() : make
    const { res, json } = await upload(bytes, declared, name)
    expect(res.status).toBe(201)
    expect(json.success).toBe(true)
    const media = json.data.media

    expect(media.filename).toMatch(new RegExp(`^\\d+-[a-z0-9]+\\.${ext}$`))
    expect(media.url).toBe(`/uploads/${media.filename}`)
    expect(media.mimeType).toBe(mime)
    expect(media.originalName).toBe(name ?? 'blob')
    expect(media.fileSize).toBe(bytes.length)
    expect(media.id).toBe('media-1')
    expect(Object.keys(media).sort()).toEqual(
      ['altText', 'caption', 'createdAt', 'fileSize', 'filename', 'height', 'id', 'mimeType',
        'originalName', 'tags', 'thumbnailUrl', 'uploadedBy', 'url', 'width'].sort()
    )

    expect(readdirSync(UPLOADS)).toEqual([media.filename])
    expect(sniffFile(UPLOADS, media.filename)).toBe(mime)

    const record = db.mediaAsset.create.mock.calls[0][0].data
    expect(record.filename).toBe(media.filename)
    expect(record.url).toBe(media.url)
    expect(record.mimeType).toBe(mime)
  })

  it('keeps image dimensions and stores videos byte-for-byte (unchanged)', async () => {
    const img = await upload(await realPng(), 'image/png', 'x.svg')
    expect(img.json.data.media.width).toBe(4)
    expect(img.json.data.media.height).toBe(4)

    const vid = await upload(MP4, 'video/mp4', 'x.svg')
    const name = vid.json.data.media.filename
    expect(Buffer.from(readFileSync(join(UPLOADS, name))).equals(Buffer.from(MP4))).toBe(true)
    expect(vid.json.data.media.width).toBeNull()
  })
})

// ───────────────────────────── POST /api/media/upload-simple ─────────────────────────────

async function uploadSimple(body: FormData, withCookie = true, query = '') {
  const { POST } = await import('@/app/api/media/upload-simple/route')
  const res = await POST(request(`/api/media/upload-simple${query}`, body, withCookie))
  return { res, json: await res.json() }
}

describe('POST /api/media/upload-simple — rejects files whose content is not an allowed type', () => {
  const cases: Array<[string, Uint8Array, string, string]> = [
    ['SVG declared as video/mp4', SVG, 'video/mp4', 'clip.mp4'],
    ['SVG declared as video/mp4 with an .svg name', SVG, 'video/mp4', 'x.svg'],
    ['HTML declared as image/svg+xml', HTML, 'image/svg+xml', 'x.svg'],
    ['HTML embedding an svg, declared as image/svg+xml', ascii('<html><body><svg></svg></body></html>'), 'image/svg+xml', 'x.svg'],
    ['SVG declared as application/pdf', SVG, 'application/pdf', 'x.pdf'],
    ['XML+SVG declared as application/pdf', XML_SVG, 'application/pdf', 'x.svg'],
    ['HTML declared as application/pdf', HTML, 'application/pdf', 'x.pdf'],
    ['HTML declared as application/pdf with an .html name', HTML, 'application/pdf', 'x.html'],
    ['HTML declared as image/png with an .svg name', HTML, 'image/png', 'x.svg'],
    ['HTML declared as video/webm', HTML, 'video/webm', 'x.html'],
    ['QuickTime-brand ftyp declared as video/quicktime', ftyp('qt  '), 'video/quicktime', 'x.mov'],
    ['empty file declared as image/png', new Uint8Array(0), 'image/png', 'x.png'],
  ]

  it.each(cases)('%s — and leaves nothing on disk', async (_label, bytes, type, name) => {
    const { res, json } = await uploadSimple(form(bytes, type, name))
    expect(res.status).toBe(400)
    expect(typeof json.error).toBe('string')
    expect(json.error.length).toBeGreaterThan(0)
    expect(readdirSync(SIMPLE)).toEqual([])
    expect(db.mediaAsset.create).not.toHaveBeenCalled()
  })

  it('rejects content that contradicts the declared class', async () => {
    for (const [bytes, type, name] of [
      [await realPng(), 'video/mp4', 'x.mp4'],
      [MP4, 'application/pdf', 'x.pdf'],
      [PDF, 'video/mp4', 'x.mp4'],
      [MP4, 'image/png', 'x.png'],
      [PDF, 'image/png', 'x.png'],
    ] as Array<[Uint8Array, string, string]>) {
      const { res, json } = await uploadSimple(form(bytes, type, name))
      expect(res.status, `${type} ${name}`).toBe(400)
      expect(typeof json.error).toBe('string')
      expect(readdirSync(SIMPLE)).toEqual([])
    }
  })

  it('still rejects a declared type that is not image / video / PDF (unchanged message)', async () => {
    const { res, json } = await uploadSimple(form(HTML, 'text/html', 'x.html'))
    expect(res.status).toBe(400)
    expect(json.error).toBe('Only images, videos, and PDFs are allowed.')
    expect(readdirSync(SIMPLE)).toEqual([])
  })

  it('refuses MOV video with specific guidance', async () => {
    for (const declared of ['video/quicktime', 'video/mp4']) {
      const { res, json } = await uploadSimple(form(MOV, declared, 'clip.mov'))
      expect(res.status).toBe(400)
      expect(json).toEqual({ error: MOV_NOT_SUPPORTED_MESSAGE })
    }
    expect(readdirSync(SIMPLE)).toEqual([])
  })

  it('answers 400 "No file provided" instead of hanging when the form has no file part', async () => {
    const fd = new FormData()
    fd.append('note', 'no file here')
    const { res, json } = await uploadSimple(fd)
    expect(res.status).toBe(400)
    expect(json).toEqual({ error: 'No file provided' })
    expect(readdirSync(SIMPLE)).toEqual([])

    const empty = await uploadSimple(new FormData())
    expect(empty.res.status).toBe(400)
  })

  it('removes the holding file when the upload is cut off mid-stream', async () => {
    const boundary = '----testboundary'
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.mp4"\r\nContent-Type: video/mp4\r\n\r\n`
      ),
      Buffer.from(MP4),
    ])
    const { POST } = await import('@/app/api/media/upload-simple/route')
    const res = await POST(
      new NextRequest('http://localhost/api/media/upload-simple', {
        method: 'POST',
        body,
        headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      })
    )
    expect(res.status).toBe(400)
    await vi.waitFor(() => expect(readdirSync(SIMPLE)).toEqual([]))
    expect(db.mediaAsset.create).not.toHaveBeenCalled()
  })

  it('rejects a part with no filename and a generic type', async () => {
    const boundary = '----testboundary'
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"\r\nContent-Type: application/octet-stream\r\n\r\n`
      ),
      Buffer.from(SVG),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ])
    const { POST } = await import('@/app/api/media/upload-simple/route')
    const res = await POST(
      new NextRequest('http://localhost/api/media/upload-simple', {
        method: 'POST',
        body,
        headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      })
    )
    expect(res.status).toBe(400)
    expect(readdirSync(SIMPLE)).toEqual([])
  })

  it('a PNG signature followed by markup is never stored (image decode fails, nothing left on disk)', async () => {
    const { res, json } = await uploadSimple(form(concat(PNG_SIGNATURE, SVG), 'image/png', 'x.svg'))
    expect(res.status).toBe(400)
    expect(typeof json.error).toBe('string')
    expect(readdirSync(SIMPLE)).toEqual([])
    expect(db.mediaAsset.create).not.toHaveBeenCalled()
  })

  it('still requires an EDITOR session and writes nothing without one', async () => {
    const { res } = await uploadSimple(form(await realPng(), 'image/png', 'x.png'), false)
    expect(res.status).toBe(401)
    expect(readdirSync(SIMPLE)).toEqual([])
  })
})

describe('POST /api/media/upload-simple — accepts real media under a server-derived extension', () => {
  const images: Array<[string, () => Promise<Uint8Array>, string, string, string]> = [
    ['PNG named x.svg', realPng, 'image/png', 'x.svg', 'x'],
    ['PNG named x.html', realPng, 'image/png', 'x.html', 'x'],
    ['PNG named logo.png', realPng, 'image/png', 'logo.png', 'logo'],
    ['PNG with a double extension', realPng, 'image/png', 'a.html.svg', 'a\\.html'],
    ['PNG with no extension', realPng, 'image/png', 'photo', 'upload'],
    ['PNG with no filename', realPng, 'image/png', '', 'blob|upload'],
    ['JPEG named x.svg', realJpeg, 'image/jpeg', 'x.svg', 'x'],
    ['JPEG declared as image/png', realJpeg, 'image/png', 'x.png', 'x'],
    ['WebP named x.html', realWebp, 'image/webp', 'x.html', 'x'],
    ['GIF named x.svg', realGif, 'image/gif', 'x.svg', 'x'],
  ]

  it.each(images)('%s → converted to .webp (unchanged)', async (_label, make, declared, name, base) => {
    const bytes = await make()
    const { res, json } = await uploadSimple(form(bytes, declared, name === '' ? undefined : name))
    expect(res.status).toBe(200)
    expect(json).toEqual({ success: true, mediaId: 'media-1', url: json.url, type: 'image' })
    expect(json.url).toMatch(new RegExp(`^/images/uploads/(${base})-\\d+\\.webp$`))

    const stored = json.url.replace('/images/uploads/', '')
    expect(readdirSync(SIMPLE)).toEqual([stored])
    expect(sniffFile(SIMPLE, stored)).toBe('image/webp')

    const record = db.mediaAsset.create.mock.calls[0][0].data
    expect(record.filename).toBe(stored)
    expect(record.url).toBe(json.url)
    expect(record.mimeType).toBe('image/webp')
    expect(record.fileSize).toBe(bytes.length)
  })

  // SVG keeps working on this route exactly as before: it is rasterised by the image pipeline
  // and only the WebP result is stored. It is never stored or served as SVG.
  const svgs: Array<[string, Uint8Array, string, string]> = [
    ['plain SVG declared as image/svg+xml', SVG, 'image/svg+xml', 'logo.svg'],
    ['SVG with prolog, comment, doctype and a <script>', SVG_WITH_SCRIPT, 'image/svg+xml', 'logo.svg'],
    ['SVG declared as image/png', SVG, 'image/png', 'logo.png'],
    ['SVG with a UTF-8 BOM', concat(Uint8Array.from([0xef, 0xbb, 0xbf]), SVG), 'image/svg+xml', 'logo.svg'],
  ]

  it.each(svgs)('%s → rasterised to .webp, never stored as SVG', async (_label, bytes, declared, name) => {
    const { res, json } = await uploadSimple(form(bytes, declared, name))
    expect(res.status).toBe(200)
    expect(json).toEqual({ success: true, mediaId: 'media-1', url: json.url, type: 'image' })
    expect(json.url).toMatch(/^\/images\/uploads\/logo-\d+\.webp$/)

    const stored = json.url.replace('/images/uploads/', '')
    expect(readdirSync(SIMPLE)).toEqual([stored])
    const out = readFileSync(join(SIMPLE, stored))
    expect(sniffMediaType(Uint8Array.from(out))).toBe('image/webp')
    expect(out.toString('latin1')).not.toMatch(/<svg|<script|alert\(/i)
    expect(db.mediaAsset.create.mock.calls[0][0].data.mimeType).toBe('image/webp')
  })

  const raw: Array<[string, Uint8Array, string, string, string, string, string]> = [
    ['MP4 named clip.mp4', MP4, 'video/mp4', 'clip.mp4', 'clip', 'mp4', 'video'],
    ['MP4 named x.svg', MP4, 'video/mp4', 'x.svg', 'x', 'mp4', 'video'],
    ['MP4 named x.html', MP4, 'video/mp4', 'x.html', 'x', 'mp4', 'video'],
    ['MP4 named a.html.svg', MP4, 'video/mp4', 'a.html.svg', 'a\\.html', 'mp4', 'video'],
    ['MP4 (M4V brand) declared as video/x-m4v', ftyp('M4V '), 'video/x-m4v', 'x.m4v', 'x', 'mp4', 'video'],
    ['MP4 with a 3GPP major brand and an isom compatible brand', ftyp('3gp4', ['isom']), 'video/3gpp', 'phone.3gp', 'phone', 'mp4', 'video'],
    ['WebM named x.svg', WEBM, 'video/webm', 'x.svg', 'x', 'webm', 'video'],
    ['PDF named doc.pdf', PDF, 'application/pdf', 'doc.pdf', 'doc', 'pdf', 'pdf'],
    ['PDF named x.svg', PDF, 'application/pdf', 'x.svg', 'x', 'pdf', 'pdf'],
    ['PDF named x.html', PDF, 'application/pdf', 'x.html', 'x', 'pdf', 'pdf'],
  ]

  it.each(raw)('%s → stored byte-for-byte', async (_label, bytes, declared, name, base, ext, kind) => {
    const { res, json } = await uploadSimple(form(bytes, declared, name))
    expect(res.status).toBe(200)
    expect(json).toEqual({ success: true, mediaId: 'media-1', url: json.url, type: kind, size: bytes.length })
    expect(json.url).toMatch(new RegExp(`^/images/uploads/${base}-\\d+\\.${ext}$`))

    const stored = json.url.replace('/images/uploads/', '')
    expect(readdirSync(SIMPLE)).toEqual([stored])
    expect(Buffer.from(readFileSync(join(SIMPLE, stored))).equals(Buffer.from(bytes))).toBe(true)

    const record = db.mediaAsset.create.mock.calls[0][0].data
    expect(record.filename).toBe(stored)
    expect(record.mimeType).toBe(kind === 'pdf' ? 'application/pdf' : `video/${ext}`)
    expect(record.originalName).toBe(name)
  })

  it('keeps the folderId and duplicate-upload behaviour (unchanged)', async () => {
    const first = await uploadSimple(form(PDF, 'application/pdf', 'doc.pdf'), true, '?folderId=f1')
    expect(db.mediaAsset.create.mock.calls[0][0].data.folderId).toBe('f1')

    db.mediaAsset.findFirst.mockResolvedValue({ id: 'media-1', url: first.json.url })
    emptyDirs()
    const second = await uploadSimple(form(PDF, 'application/pdf', 'doc.pdf'), true, '?folderId=f1')
    expect(second.json.mediaId).toBe('media-1')
    expect(second.json.url).toBe(first.json.url)
    expect(readdirSync(SIMPLE)).toEqual([])
  })
})
