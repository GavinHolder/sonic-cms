/**
 * Photos on status messages: the upload route, the files on disk, the clean-up,
 * and the two routes that serve a photo. Real files in a throwaway folder, the
 * real image pipeline, the in-memory stand-in for Prisma.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import sharp from 'sharp'
import { NextRequest } from 'next/server'
import nextConfig from '../../../next.config'
import { UserRole } from '@prisma/client'
import { generateAccessToken, type JWTPayload } from '@/lib/auth'

vi.mock('@/lib/prisma', async () => {
  const { fakeDb } = await import('../../helpers/fake-status-db')
  return { prisma: fakeDb.client, default: fakeDb.client }
})
const disk = vi.hoisted(() => ({ free: null as number | null }))
vi.mock('fs/promises', async (original) => {
  const real = await original<typeof import('fs/promises')>()
  const statfs = async (...args: Parameters<typeof real.statfs>) => (disk.free === null ? real.statfs(...args) : { bavail: disk.free, bsize: 1 })
  return { ...real, statfs, default: { ...real, statfs } }
})
const config = vi.hoisted(() => ({ value: { statusEnabled: true, statusPublicHistoryEnabled: true, statusFeedUrl: '', statusExtraServices: [], statusTimezone: 'UTC' } as Record<string, unknown> }))
vi.mock('@/lib/navbar-config-server', () => ({ readNavbarConfig: vi.fn(async () => config.value), writeNavbarConfig: vi.fn() }))
vi.mock('@/lib/network-status-fetch', async (original) => ({
  ...(await original<typeof import('@/lib/network-status-fetch')>()),
  getKnownStatusServices: vi.fn(async () => ({ names: ['Core', 'Fibre'], complete: true })),
}))
vi.mock('@/lib/audit-log', () => ({ auditLog: vi.fn(async () => undefined) }))

import { fakeDb, resetNoticeMemory } from '../../helpers/fake-status-db'
import * as fx from '../../helpers/notice-media-fixtures'
import { POST as uploadPOST } from '@/app/api/media/upload/notice/route'
import { GET as publicMediaGET } from '@/app/api/public/notice-media/[id]/[variant]/route'
import { GET as adminMediaGET } from '@/app/api/status-notices/media/[id]/[variant]/route'
import { GET as statusGET } from '@/app/api/public/network-status/route'
import { POST as createPOST } from '@/app/api/status-notices/route'
import { DELETE as noticeDELETE, PATCH as noticePATCH } from '@/app/api/status-notices/[id]/route'
import { PATCH as entryPATCH } from '@/app/api/status-notices/[id]/entries/[entryId]/route'
import { handleNoticeUpload, readUploadName, NOTICE_UPLOAD_SLOTS, UPLOAD_MESSAGES, type UploadDeps } from '@/lib/status-notices-media-upload'
import { servePublicNoticeMedia } from '@/lib/status-notices-media-serve'
import { cleanTmpFiles, mediaFilePath, noticeMediaDir, sweepNoticeMedia, sweepNoticeMediaIfDue } from '@/lib/status-notices-media-store'
import { resetLiveMedia } from '@/lib/status-notices-media-live'
import { noticeMediaUrl } from '@/lib/status-notices-media-urls'
import { createSemaphore, createSlotPool } from '@/lib/media/semaphore'
import { resetRateLimit } from '@/lib/rate-limit'
import { noticeState } from '@/lib/status-notices-state'
import { lastGoodFile } from '@/lib/status-notices-lastgood'
import { readStatusNotices } from '@/lib/status-notices-server'
import { buildStatusView, parseNetworkStatus } from '@/lib/network-status'

const ORIGIN = 'https://backend.example.com'
const SAM: JWTPayload = { userId: '7', email: 'sam@example.com', username: 'sam', role: UserRole.EDITOR }
const cookie = (user: JWTPayload = SAM) => `access_token=${generateAccessToken(user)}`
const NOTICE = { category: 'outage', kind: 'full', services: ['Fibre'], area: '', text: 'Fibre is down.', scheduledStart: null, scheduledEnd: null }
const HOUR = 60 * 60 * 1000

let root: string

interface UploadOptions { user?: JWTPayload | null; headers?: Record<string, string>; name?: string; length?: number | null; body?: BodyInit | null }

function uploadRequest(bytes: Uint8Array | null, options: UploadOptions = {}): NextRequest {
  const length = options.length === undefined ? bytes?.byteLength ?? 0 : options.length
  const headers: Record<string, string> = {
    origin: ORIGIN,
    host: 'backend.example.com',
    'content-type': 'application/x-msdownload', // never trusted
    ...(length === null ? {} : { 'content-length': String(length) }),
    ...(options.user === null ? {} : { cookie: cookie(options.user ?? SAM) }),
    ...(options.name === undefined ? {} : { 'x-upload-name': options.name }),
    ...options.headers,
  }
  const body = options.body !== undefined ? options.body : bytes
  return new NextRequest('http://0.0.0.0:3000/api/media/upload/notice', { method: 'POST', headers, ...(body === null ? {} : { body, duplex: 'half' }) } as ConstructorParameters<typeof NextRequest>[1])
}

async function upload(bytes: Uint8Array | null, options: UploadOptions = {}, deps?: UploadDeps) {
  const request = uploadRequest(bytes, options)
  const response = deps ? await handleNoticeUpload(request, options.user ?? SAM, deps) : await uploadPOST(request)
  const body = await response.json()
  return { status: response.status, body, code: body?.error?.code as string | undefined, message: body?.error?.message as string | undefined, media: body?.data?.media as { id: string; width: number; height: number; bytes: number; originalName: string } | undefined, response }
}

const json = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/api/status-notices', { method, headers: { 'Content-Type': 'application/json', cookie: cookie() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const mediaRequest = (id: string, variant: string, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${noticeMediaUrl(id, variant as 'full')}`, { headers })
const publicGet = (id: string, variant = 'thumb', headers: Record<string, string> = {}) =>
  publicMediaGET(mediaRequest(id, variant, headers), { params: Promise.resolve({ id, variant }) })
const adminGet = (id: string, variant = 'thumb', signedIn: JWTPayload | null = SAM) =>
  adminMediaGET(mediaRequest(id, variant, signedIn ? { cookie: cookie(signedIn) } : {}), { params: Promise.resolve({ id, variant }) })
const tmpFiles = () => (existsSync(path.join(noticeMediaDir(), 'tmp')) ? readdirSync(path.join(noticeMediaDir(), 'tmp')) : [])
const storedFiles = () => readdirSync(noticeMediaDir(), { recursive: true }).map(String).filter((f) => f.endsWith('.webp'))
const rowOf = (id: string) => fakeDb.state.media.find((m) => m.id === id) as Record<string, unknown>

async function post(mediaIds: string[]): Promise<{ id: string; entryId: string }> {
  const response = await createPOST(json('POST', { ...NOTICE, mediaIds }))
  expect(response.status).toBe(201)
  const notice = (await response.json()).data
  return { id: notice.id, entryId: notice.entries[0].id }
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'notice-media-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.stubEnv('ADMIN_ALLOWED_ORIGINS', ORIGIN)
  disk.free = null
  fakeDb.reset()
  resetNoticeMemory()
  resetLiveMedia()
  resetRateLimit('noticeMedia')
  resetRateLimit('noticeMedia404')
  delete (globalThis as { __statusNoticeMediaGates?: unknown }).__statusNoticeMediaGates
  delete (globalThis as { __statusNoticeMediaSweptAt?: unknown }).__statusNoticeMediaSweptAt
  fakeDb.addUser('7')
})

afterEach(async () => {
  await noticeState().saving
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('POST /api/media/upload/notice', () => {
  it('stores a cleaned WebP in two sizes under server-made names, outside public/, and says only what staff need', async () => {
    const result = await upload(await fx.jpegWithGps(640, 480), { name: encodeURIComponent('Fibre cabinet (north).JPG') })
    expect(result.status).toBe(201)
    const media = result.media!
    expect(media).toMatchObject({ kind: 'image', width: 640, height: 480, originalName: 'Fibre cabinet (north).JPG' })
    expect(media.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(Object.keys(result.body.data.media).sort()).toEqual(['bytes', 'createdAt', 'height', 'id', 'kind', 'originalName', 'width'])
    expect(result.response.headers.get('cache-control')).toBe('no-store')

    expect(noticeMediaDir()).toBe(path.join(root, 'data', 'notice-media'))
    expect(noticeMediaDir()).not.toContain('public')
    const full = readFileSync(mediaFilePath(media.id, 'full'))
    const thumb = readFileSync(mediaFilePath(media.id, 'thumb'))
    expect(storedFiles().sort()).toEqual([`${media.id}-full.webp`, `${media.id}-thumb.webp`].map((f) => path.join(media.id.slice(0, 2), f)).sort())
    expect(media.bytes).toBe(full.byteLength + thumb.byteLength)
    // test_jpeg_gps_stripped (F2): nothing of the original's metadata is kept.
    for (const file of [full, thumb]) {
      const meta = await sharp(file).metadata()
      expect(meta.format).toBe('webp')
      expect(meta.exif).toBeUndefined()
      expect(meta.xmp).toBeUndefined()
    }
    expect((await sharp(thumb).metadata()).width).toBe(480)
    expect(rowOf(media.id)).toMatchObject({ state: 'ready', uploadedByRef: 'user:7', uploadedByName: 'sam', noticeId: null, entryId: null, position: null, expiredAt: null })
    expect(String(rowOf(media.id).sha256)).toMatch(/^[0-9a-f]{64}$/)
    expect(tmpFiles()).toEqual([])
  })

  it('test_upload_requires_editor: 401 / 403 before the body is read', async () => {
    const body = new ReadableStream<Uint8Array>({ pull() { throw new Error('the body must not be read') } })
    expect((await upload(null, { user: null, body, length: 10 })).status).toBe(401)
    expect((await upload(null, { user: { ...SAM, role: UserRole.VIEWER }, body, length: 10 })).status).toBe(403)
    expect(fakeDb.state.media).toHaveLength(0)
    expect(existsSync(noticeMediaDir())).toBe(false)
  })

  it('test_origin_missing_403 / test_origin_mismatch_403 / test_sec_fetch_site_cross_403 on the real route', async () => {
    const photo = await fx.plainJpeg()
    for (const headers of [{ origin: '' }, { origin: 'https://evil.example', host: 'evil.example' }, { origin: 'https://shop.example.com' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }]) {
      const result = await upload(photo, { headers })
      expect([result.status, result.code], JSON.stringify(headers)).toEqual([403, 'FORBIDDEN_ORIGIN'])
    }
    vi.stubEnv('ADMIN_ALLOWED_ORIGINS', '')
    vi.stubEnv('NODE_ENV', 'production')
    expect((await upload(photo)).code).toBe('FORBIDDEN_ORIGIN') // unset in production: uploads are refused
    expect(fakeDb.state.media).toHaveLength(0)
  })

  it('test_deactivated_user_upload_refused (F14): a valid session for an account switched off, lowered or removed', async () => {
    const photo = await fx.plainJpeg()
    const account = fakeDb.state.users[0]
    for (const change of [{ isActive: false }, { isActive: true, role: 'VIEWER' }]) {
      Object.assign(account, change)
      expect([(await upload(photo)).status, (await upload(photo)).code]).toEqual([403, 'FORBIDDEN'])
    }
    fakeDb.state.users = []
    expect((await upload(photo)).status).toBe(403)
    expect(fakeDb.state.media).toHaveLength(0)
    expect(tmpFiles()).toEqual([])
  })

  it('test_empty_body: no Content-Length, a zero one, a junk one, or a declared size with nothing behind it', async () => {
    const photo = await fx.plainJpeg()
    for (const options of [{ length: null }, { length: 0 }, { headers: { 'content-length': '12abc' } }, { headers: { 'content-length': '-5' } }] as UploadOptions[]) {
      expect([(await upload(photo, options)).status, (await upload(photo, options)).code], JSON.stringify(options)).toEqual([400, 'EMPTY'])
    }
    expect((await upload(new Uint8Array(0), { length: 10 })).code).toBe('EMPTY')
    expect((await upload(null, { length: 10 })).code).toBe('EMPTY')
    expect(tmpFiles()).toEqual([])
  })

  it('test_wrong_magic, test_heic_gif_svg_rejected, test_mp4_rejected_in_v1: the type is read from the bytes only', async () => {
    const ftyp = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}`, 'latin1'), Buffer.alloc(8), Buffer.from(brand, 'latin1'), Buffer.alloc(64)])
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).gif().toBuffer()
    const others: Array<[string, Buffer]> = [
      ['text named .jpg', Buffer.from('just some text, not a photo at all')],
      ['svg', Buffer.from(fx.SVG_TEXT)],
      ['html', Buffer.from(fx.HTML_TEXT)],
      ['gif', gif],
      ['heic', ftyp('heic')],
      ['pdf', Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj\n')],
    ]
    for (const [label, bytes] of others) {
      const result = await upload(bytes, { name: 'photo.jpg', headers: { 'content-type': 'image/jpeg' } })
      expect([result.status, result.code, result.message], label).toEqual([400, 'UNSUPPORTED_TYPE', 'This file type cannot be shown on the website. Use JPG, PNG or WebP.'])
    }
    for (const brand of ['isom', 'mp42', 'qt  ']) {
      const result = await upload(ftyp(brand), { name: 'clip.mp4' })
      expect([result.status, result.code, result.message], brand).toEqual([400, 'UNSUPPORTED_TYPE', 'Video is not supported yet. Use a photo (JPG, PNG or WebP).'])
    }
    expect(fakeDb.state.media).toHaveLength(0)
    expect(tmpFiles()).toEqual([])
    expect(existsSync(noticeMediaDir()) ? storedFiles() : []).toEqual([])
  })

  it('test_svg_disguised_as_png_rejected and test_sniff_metadata_mismatch (F1): INVALID_FILE, with no decoder text', async () => {
    for (const bytes of [fx.svgBehindPngSignature(), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('not really a jpeg '.repeat(20))]), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), (await fx.plainJpeg())])]) {
      const result = await upload(bytes)
      expect([result.status, result.code, result.message]).toEqual([400, 'INVALID_FILE', UPLOAD_MESSAGES.INVALID_FILE])
    }
    expect(fakeDb.state.media).toHaveLength(0)
    expect(tmpFiles()).toEqual([])
  })

  it('test_polyglot_reencoded / test_html_polyglot_jpeg_reencoded: accepted as a photo, the appended payload is gone', async () => {
    const polyglot = await fx.polyglotJpeg()
    expect(fx.includes(polyglot, 'POLYGLOT-PAYLOAD')).toBe(true)
    const result = await upload(polyglot)
    expect(result.status).toBe(201)
    for (const variant of ['full', 'thumb'] as const) expect(fx.includes(readFileSync(mediaFilePath(result.media!.id, variant)), 'POLYGLOT')).toBe(false)
  })

  it('test_png_bomb_rejected (F4): too many pixels is refused from the header', async () => {
    const result = await upload(await fx.pngBomb())
    expect([result.status, result.code]).toEqual([400, 'TOO_LARGE_DIMENSIONS'])
    expect(fakeDb.state.media).toHaveLength(0)
    expect(tmpFiles()).toEqual([])
  }, 30_000)

  it('test_image_size_cap_streamed and test_body_exceeds_declared_length: 413, decided on the bytes that arrive', async () => {
    const big = new Uint8Array(8 * 1024 * 1024 + 1)
    expect([(await upload(big)).status, (await upload(big)).code]).toEqual([413, 'TOO_LARGE']) // honest Content-Length
    const lying = await upload(big, { length: 1000 }) // says 1000, sends 8 MB + 1
    expect([lying.status, lying.code]).toEqual([413, 'TOO_LARGE'])
    const photo = await fx.plainJpeg()
    expect((await upload(photo, { length: photo.byteLength - 1 })).code).toBe('TOO_LARGE')
    expect(fakeDb.state.media).toHaveLength(0)
    expect(tmpFiles()).toEqual([])
  })

  it('a body that never arrives is given up on with 408, and the slot is freed', async () => {
    const hanging = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array([0xff, 0xd8, 0xff])) } })
    const slots = createSlotPool(4, 1)
    const result = await upload(null, { body: hanging, length: 5000 }, { deadlineMs: 60, slots })
    expect([result.status, result.code]).toEqual([408, 'UPLOAD_TIMEOUT'])
    expect(slots.inUse()).toBe(0)
    expect(tmpFiles()).toEqual([])
  })

  it('test_upload_name_attacks (F15) and test_name_never_in_path (I5)', async () => {
    const photo = await fx.plainJpeg()
    for (const name of ['%E0%A4%A', '%', 'a'.repeat(5000)]) {
      expect([(await upload(photo, { name })).status, (await upload(photo, { name })).code], name.slice(0, 12)).toEqual([400, 'BAD_NAME'])
    }
    expect(readUploadName(encodeURIComponent('evil\r\nSet-Cookie: x=1\u0000.jpg'))).toBe('evilSet-Cookie: x=1.jpg')
    expect(readUploadName(encodeURIComponent('invoice\u202Egpj.exe\u2066\u200F\u061C'))).toBe('invoicegpj.exe')
    // L4: characters that take no room, and line / paragraph separators, go too.
    expect(readUploadName(encodeURIComponent('pay\u200Bro\u200Cll\u200D\uFEFF\u180E.p\u2028n\u2029g'))).toBe('payroll.png')
    expect(readUploadName(encodeURIComponent('e\u0301.jpg'))).toBe('\u00e9.jpg') // NFC
    expect(Array.from(readUploadName(encodeURIComponent('\u{1F600}'.repeat(300))) ?? '')).toHaveLength(255)
    expect(readUploadName(null)).toBe('')

    const log = vi.spyOn(console, 'error')
    const hostile = '../../../../public/uploads/shell.php\r\n.svg'
    const result = await upload(photo, { name: encodeURIComponent(hostile) })
    expect(result.status).toBe(201)
    expect(result.media!.originalName).toBe('../../../../public/uploads/shell.php.svg')
    const everything = readdirSync(root, { recursive: true }).map(String)
    expect(everything.some((f) => /shell|php|svg|public/.test(f))).toBe(false)
    expect(everything.filter((f) => f.endsWith('.webp'))).toHaveLength(2)
    expect(JSON.stringify(log.mock.calls)).not.toContain('shell')
  })

  it('test_upload_rate_limited: 40 in 10 minutes per person (its own limits and clock here)', async () => {
    const photo = await fx.plainJpeg()
    let clock = 1_000_000
    const deps: UploadDeps = { rateLimit: { config: { max: 2, windowSec: 600 }, now: () => clock } }
    expect((await upload(photo, {}, deps)).status).toBe(201)
    expect((await upload(photo, {}, deps)).status).toBe(201)
    const third = await upload(photo, {}, deps)
    expect([third.status, third.code, third.response.headers.get('retry-after')]).toEqual([429, 'RATE_LIMITED', '600'])
    fakeDb.addUser('8')
    expect((await upload(photo, { user: { ...SAM, userId: '8' } }, deps)).status).toBe(201) // per person
    clock += 601_000
    expect((await upload(photo, {}, deps)).status).toBe(201)
  })

  it('test_concurrency_caps (L2): 1 at once for one person, 4 in all, else 503 BUSY', async () => {
    expect(NOTICE_UPLOAD_SLOTS).toEqual({ total: 4, perUser: 1 })
    const photo = await fx.plainJpeg()
    // The route's own slots: uploads that hang hold them until they are given up on.
    const hang = (userId: string) => {
      fakeDb.addUser(userId)
      const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array([0xff, 0xd8, 0xff])) } })
      return upload(null, { body, length: 5000, user: { ...SAM, userId } }, { deadlineMs: 400 })
    }
    const first = hang('20')
    await new Promise((resolve) => setTimeout(resolve, 50))
    const second = await upload(photo, { user: { ...SAM, userId: '20' } }, {})
    expect([second.status, second.code, second.response.headers.get('retry-after')]).toEqual([503, 'BUSY', '2']) // one per person
    const others = ['21', '22', '23'].map(hang)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const fifth = await upload(photo, {}, {})
    expect([fifth.status, fifth.code]).toEqual([503, 'BUSY']) // four in all
    expect((await Promise.all([first, ...others])).map((r) => r.code)).toEqual(Array(4).fill('UPLOAD_TIMEOUT'))
    expect((await upload(photo, {}, {})).status).toBe(201) // every slot was given back
    expect(fakeDb.state.media).toHaveLength(1)
  })

  it('L5: a failure is logged by its kind only, never with the error text (it can hold a path or a file name)', async () => {
    const log = vi.spyOn(console, 'error')
    const failed = await upload(await fx.plainJpeg(), { name: 'private-name.jpg' }, {
      publish: async () => { throw Object.assign(new Error("EIO: i/o error, rename '/app/data/notice-media/tmp/abc' -> private-name"), { code: 'EIO' }) },
    })
    expect([failed.status, failed.code]).toEqual([500, 'UPLOAD_FAILED'])
    const logged = JSON.stringify(log.mock.calls)
    expect(logged).toContain('Error')
    expect(logged).toContain('EIO')
    for (const secret of ['/app/data', 'private-name', 'rename', 'i/o error']) expect(logged).not.toContain(secret)
  })

  it('test_sharp_queue_overflow_503 (F4): one photo converted at a time, a bounded line behind it', async () => {
    const photo = await fx.plainJpeg()
    const imageQueue = createSemaphore(1, 0)
    let finish!: () => void
    const running = imageQueue.run(() => new Promise<void>((resolve) => { finish = resolve }))
    const busy = await upload(photo, {}, { imageQueue })
    expect([busy.status, busy.code]).toEqual([503, 'BUSY'])
    expect(tmpFiles()).toEqual([])
    finish(); await running
    expect((await upload(photo, {}, { imageQueue })).status).toBe(201)
  })

  it('test_user_quota_24h: 1 GiB per person per day, photos since removed or cleaned up still count', async () => {
    const photo = await fx.plainJpeg()
    const used = { id: '00000000-0000-4000-8000-000000000001', bytes: 1024 ** 3 - 10, width: 1, height: 1, sha256: 'x', state: 'ready', uploadedByRef: 'user:7', expiredAt: new Date(), createdAt: new Date(Date.now() - 23 * HOUR) }
    await fakeDb.client.statusNoticeMedia.create({ data: used })
    const over = await upload(photo)
    expect([over.status, over.code, over.message]).toEqual([429, 'QUOTA', UPLOAD_MESSAGES.QUOTA])
    expect(tmpFiles()).toEqual([])
    rowOf(used.id).createdAt = new Date(Date.now() - 25 * HOUR) // older than a day: no longer counted
    expect((await upload(photo)).status).toBe(201)
  })

  it('at most 12 uploaded photos waiting to be posted per person', async () => {
    const photo = await fx.plainJpeg()
    for (let i = 0; i < 12; i += 1) {
      await fakeDb.client.statusNoticeMedia.create({ data: { id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, bytes: 10, width: 1, height: 1, sha256: 'x', state: 'ready', uploadedByRef: 'user:7' } })
    }
    const over = await upload(photo)
    expect([over.status, over.code, over.message]).toEqual([429, 'QUOTA', UPLOAD_MESSAGES.PENDING])
    rowOf('00000000-0000-4000-8000-000000000100').expiredAt = new Date()
    expect((await upload(photo)).status).toBe(201)
  })

  it('test_global_cap and test_storage_full_returns_507 (F5)', async () => {
    const photo = await fx.plainJpeg()
    await fakeDb.client.statusNoticeMedia.create({ data: { id: '00000000-0000-4000-8000-000000000002', bytes: 5000, width: 1, height: 1, sha256: 'x', state: 'ready', uploadedByRef: 'user:99', noticeId: null } })
    vi.stubEnv('NOTICE_MEDIA_MAX_TOTAL_BYTES', '5100')
    const capped = await upload(photo)
    expect([capped.status, capped.code, capped.message]).toEqual([507, 'STORAGE_FULL', 'The server is out of space for uploads. Tell the site administrator.'])
    vi.stubEnv('NOTICE_MEDIA_MAX_TOTAL_BYTES', '')

    disk.free = 1024 ** 3 - 1 // less than 1 GiB free on the volume
    expect([(await upload(photo)).status, (await upload(photo)).code]).toEqual([507, 'STORAGE_FULL'])
    disk.free = 1024 ** 3
    expect((await upload(photo)).status).toBe(201)

    // The disk fills up while the files are being written.
    const before = fakeDb.state.media.length
    const full = await upload(photo, {}, { publish: async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }) } })
    expect([full.status, full.code]).toEqual([507, 'STORAGE_FULL'])
    expect(fakeDb.state.media.length).toBe(before + 1)
    expect(fakeDb.state.media.at(-1)).toMatchObject({ state: 'processing' })
    expect(fakeDb.state.media.at(-1)?.expiredAt).toBeInstanceOf(Date)
    expect(tmpFiles()).toEqual([])
  })

  it('test_crash_between_insert_and_rename (F6): the row exists, is never "ready", cannot be posted, and the clean-up removes it', async () => {
    const photo = await fx.plainJpeg()
    // The process dies after the row is written and one file is in place: nothing after that runs.
    const crashed = await upload(photo, {}, {
      publish: async (id, full) => {
        mkdirSync(path.dirname(mediaFilePath(id, 'full')), { recursive: true })
        writeFileSync(mediaFilePath(id, 'full'), full)
        throw new Error('the process stopped here')
      },
    })
    expect([crashed.status, crashed.code]).toEqual([500, 'UPLOAD_FAILED'])
    const row = fakeDb.state.media[0]
    expect(row.state).toBe('processing')
    expect(existsSync(mediaFilePath(String(row.id), 'full'))).toBe(false) // removed on the way out
    // Even if that removal had not run (a real crash), the row is still not usable and gets expired:
    Object.assign(row, { expiredAt: null, createdAt: new Date(Date.now() - 25 * HOUR) })
    writeFileSync(mediaFilePath(String(row.id), 'full'), 'half a file')
    const refused = await createPOST(json('POST', { ...NOTICE, mediaIds: [row.id] }))
    expect(refused.status).toBe(400)
    expect(await sweepNoticeMedia()).toMatchObject({ expired: 1 })
    expect(existsSync(mediaFilePath(String(row.id), 'full'))).toBe(false)
    expect((await adminGet(String(row.id))).status).toBe(404)
  })
})

describe('the clean-up', () => {
  it('test_orphan_sweep (I6): expires only photos never posted and older than 24 hours, and removes only their files', async () => {
    const photo = await fx.plainJpeg()
    const [old, fresh, posted] = [await upload(photo), await upload(photo), await upload(photo)].map((r) => r.media!.id)
    await post([posted])
    for (const id of [old, posted]) rowOf(id).createdAt = new Date(Date.now() - 30 * HOUR)
    expect(await sweepNoticeMedia()).toEqual({ expired: 1, tmpRemoved: 0 })
    expect(rowOf(old).expiredAt).toBeInstanceOf(Date)
    expect([rowOf(fresh).expiredAt, rowOf(posted).expiredAt]).toEqual([null, null])
    expect(fakeDb.state.media).toHaveLength(3) // rows are never deleted
    expect(storedFiles().map((f) => path.basename(f)).sort()).toEqual([fresh, posted].flatMap((id) => [`${id}-full.webp`, `${id}-thumb.webp`]).sort())
    // R2: both times are sent as parameters (never the database's now(), which follows the session's time zone).
    const sweep = fakeDb.raw.at(-1)
    expect(sweep?.sql).toMatch(/UPDATE "status_notice_media" SET "expiredAt" = \?\s+WHERE "noticeId" IS NULL AND "expiredAt" IS NULL AND "createdAt" < \?\s+RETURNING "id"/)
    expect(sweep?.sql).not.toMatch(/now\(\)|interval/i)
    const [setTo, cutoff] = sweep?.values as [Date, Date]
    expect(setTo).toBeInstanceOf(Date)
    expect(setTo.getTime() - cutoff.getTime()).toBe(24 * HOUR)
    expect(Math.abs(Date.now() - setTo.getTime())).toBeLessThan(60_000)
    expect(await sweepNoticeMedia()).toEqual({ expired: 0, tmpRemoved: 0 }) // again: nothing left to do
    // An expired photo cannot be posted.
    expect((await createPOST(json('POST', { ...NOTICE, mediaIds: [old] }))).status).toBe(400)
  })

  it('test_tmp_files_cleaned: upload leftovers older than an hour go, newer ones stay, even with the database down', async () => {
    const tmp = path.join(noticeMediaDir(), 'tmp')
    mkdirSync(tmp, { recursive: true })
    writeFileSync(path.join(tmp, 'old-leftover'), 'x')
    writeFileSync(path.join(tmp, 'in-progress'), 'x')
    const twoHoursAgo = new Date(Date.now() - 2 * HOUR)
    utimesSync(path.join(tmp, 'old-leftover'), twoHoursAgo, twoHoursAgo)
    fakeDb.failOn = (call) => (call === '$queryRaw' ? new Error('database is down') : null)
    expect(await sweepNoticeMedia()).toEqual({ expired: 0, tmpRemoved: 1 })
    fakeDb.failOn = null
    expect(tmpFiles()).toEqual(['in-progress'])
    expect(await cleanTmpFiles(Date.now() + 2 * HOUR)).toBe(1)
  })

  it('runs on the first tick after a start and then once an hour, and never throws', async () => {
    const sweeps = () => fakeDb.calls.filter((c) => c === '$queryRaw').length
    expect(await sweepNoticeMediaIfDue(1_000_000)).toBe(true)
    expect(await sweepNoticeMediaIfDue(1_000_000 + 59 * 60_000)).toBe(false)
    expect(sweeps()).toBe(1)
    fakeDb.failOn = () => new Error('database is down')
    expect(await sweepNoticeMediaIfDue(1_000_000 + 61 * 60_000)).toBe(true)
    fakeDb.failOn = null
  })
})

describe('serving a photo', () => {
  it('the round trip: upload, post with mediaIds, visitors see it, remove the notice, 404 at once', async () => {
    const { media } = await upload(await fx.jpegWithGps(640, 480))
    const id = media!.id
    expect((await publicGet(id)).status).toBe(404) // uploaded, not posted: not public
    const notice = await post([id])

    const status = await (await statusGET(new NextRequest('http://localhost/api/public/network-status?detail=1'))).json()
    const entry = status.notices[0].entries[0]
    expect(entry).toEqual({ text: 'Fibre is down.', at: entry.at, media: [{ id, kind: 'image', width: 640, height: 480 }] })
    // The status page's own reading of that answer keeps the photos on the card and its thread.
    const card = buildStatusView(parseNetworkStatus(status)).outages[0]
    expect(card.entries[0].media).toEqual(entry.media)
    expect(card.thread?.opening).toEqual({ text: 'Fibre is down.', at: entry.at, media: entry.media })

    for (const variant of ['thumb', 'full'] as const) {
      const response = await publicGet(id, variant)
      expect(response.status).toBe(200)
      expect(Buffer.from(await response.arrayBuffer()).equals(readFileSync(mediaFilePath(id, variant)))).toBe(true)
    }

    // test_media_404_after_notice_delete / test_media_deletion_latency: with the commit, not after a cache time.
    expect((await noticeDELETE(json('DELETE'), { params: Promise.resolve({ id: notice.id }) })).status).toBe(200)
    expect((await publicGet(id)).status).toBe(404)
    expect((await publicGet(id, 'full', { 'if-none-match': `"${id}-full"` })).status).toBe(404) // no 304 for a removed photo
    resetLiveMedia() // and the database says the same after a restart
    expect((await publicGet(id)).status).toBe(404)
    // test_deleted_notice_media: staff can still look at it; the files were not touched.
    expect((await adminGet(id)).status).toBe(200)
    expect(existsSync(mediaFilePath(id, 'full'))).toBe(true)
  })

  it('test_media_response_headers (F1): fixed type, nosniff, sandbox, same-origin, short private cache, ETag and 304', async () => {
    const { media } = await upload(await fx.plainPng())
    const id = media!.id
    await post([id])
    const response = await publicGet(id, 'full')
    const size = readFileSync(mediaFilePath(id, 'full')).byteLength
    expect(Object.fromEntries(response.headers)).toEqual({
      'content-type': 'image/webp',
      'content-length': String(size),
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
      'content-disposition': `inline; filename="${id}-full.webp"`,
      'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
      etag: `"${id}-full"`,
    })
    for (const sent of [`"${id}-full"`, `W/"${id}-full"`, `"other", "${id}-full"`]) {
      const cached = await publicGet(id, 'full', { 'if-none-match': sent })
      expect(cached.status, sent).toBe(304)
      expect(cached.headers.get('cache-control')).toBe('private, max-age=300')
      expect(cached.body).toBeNull()
    }
    expect((await publicGet(id, 'full', { 'if-none-match': `"${id}-thumb"` })).status).toBe(200)

    const admin = await adminGet(id, 'full')
    expect(admin.headers.get('cache-control')).toBe('private, no-store')
    expect(admin.headers.get('content-security-policy')).toBe(response.headers.get('content-security-policy'))
    expect(admin.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('test_public_route_404s: every "no" is the same answer, and nothing odd reaches the database or the disk', async () => {
    const photo = await fx.plainJpeg()
    const [pendingId, detachedId] = [(await upload(photo)).media!.id, (await upload(photo)).media!.id]
    const notice = await post([detachedId])
    // test_media_404_after_detach
    expect((await publicGet(detachedId)).status).toBe(200)
    expect((await entryPATCH(json('PATCH', { text: 'Fibre is down.', mediaIds: [] }), { params: Promise.resolve({ id: notice.id, entryId: notice.entryId }) })).status).toBe(200)

    const answers: string[] = []
    fakeDb.calls = []
    for (const [id, variant] of [['../../../etc/passwd', 'thumb'], ['not-a-uuid', 'full'], ['00000000-0000-4000-8000-00000000000G', 'thumb'], [pendingId.toUpperCase(), 'thumb'], [pendingId, 'original'], [pendingId, '../full']]) {
      const response = await publicGet(id, variant)
      answers.push(JSON.stringify([response.status, Object.fromEntries(response.headers), await response.text()]))
    }
    expect(fakeDb.calls).toEqual([]) // never looked up
    for (const id of ['00000000-0000-4000-8000-0000000000aa', pendingId, detachedId]) {
      const response = await publicGet(id)
      answers.push(JSON.stringify([response.status, Object.fromEntries(response.headers), await response.text()]))
    }
    expect(new Set(answers).size).toBe(1)
    expect(JSON.parse(answers[0])[0]).toBe(404)
    // A photo whose file is missing (database restored without the files) is the same 404, not an error.
    const { media } = await upload(photo)
    await post([media!.id])
    rmSync(mediaFilePath(media!.id, 'thumb'))
    expect((await publicGet(media!.id)).status).toBe(404)
    expect((await adminGet(media!.id)).status).toBe(404)
  })

  it('the staff route needs an editor, and shows photos that are not public', async () => {
    const { media } = await upload(await fx.plainJpeg())
    expect((await adminGet(media!.id, 'thumb', null)).status).toBe(401)
    expect((await adminGet(media!.id, 'thumb', { ...SAM, role: UserRole.VIEWER })).status).toBe(403)
    expect((await adminGet(media!.id)).status).toBe(200) // pending
    // L1: the session outlives the account; the account is asked again.
    for (const change of [{ isActive: false }, { isActive: true, role: 'VIEWER' }]) {
      Object.assign(fakeDb.state.users[0], change)
      expect((await adminGet(media!.id)).status).toBe(403)
    }
    Object.assign(fakeDb.state.users[0], { role: 'EDITOR' })
    expect((await adminGet(media!.id)).status).toBe(200)
    // The staff address needs its ?v=1 too, so the image optimizer cannot be made to keep a copy of an unposted photo.
    const bare = new NextRequest(`http://localhost/api/status-notices/media/${media!.id}/thumb`, { headers: { cookie: cookie() } })
    expect((await adminMediaGET(bare, { params: Promise.resolve({ id: media!.id, variant: 'thumb' }) })).status).toBe(404)
    expect((await adminGet('nope')).status).toBe(404)
    expect((await adminGet(media!.id, 'original')).status).toBe(404)
  })

  it('public history off: a photo is served while its notice is current and is the same 404 from the moment the notice is resolved', async () => {
    const saved = config.value
    try {
      const { media } = await upload(await fx.plainJpeg())
      const id = media!.id
      const notice = await post([id])
      const unknown = await publicGet('00000000-0000-4000-8000-0000000000aa')
      const off = { ...saved, statusPublicHistoryEnabled: false }
      // Nothing saved at all (an existing install), a saved "off", and a value that is not a real true: all off.
      const offValues = [off, Object.fromEntries(Object.entries(saved).filter(([key]) => key !== 'statusPublicHistoryEnabled')), { ...saved, statusPublicHistoryEnabled: 'true' }]
      for (const value of offValues) {
        config.value = value
        expect((await publicGet(id)).status).toBe(200) // still an open outage
      }
      const closed = await noticePATCH(json('PATCH', { status: 'resolved', message: 'Fixed.' }), { params: Promise.resolve({ id: notice.id }) })
      expect(closed.status).toBe(200)
      for (const value of offValues) {
        config.value = value
        for (const variant of ['thumb', 'full']) {
          const response = await publicGet(id, variant, { 'if-none-match': `"${id}-${variant}"` })
          expect([response.status, Object.fromEntries(response.headers)]).toEqual([unknown.status, Object.fromEntries(unknown.headers)])
        }
      }
      resetLiveMedia() // the same after a restart
      expect((await publicGet(id)).status).toBe(404)
      // Staff still see it, and switching history on shows it to visitors again, as before the switch existed.
      expect((await adminGet(id)).status).toBe(200)
      config.value = saved
      expect((await publicGet(id)).status).toBe(200)
    } finally {
      config.value = saved
    }
  })

  it('test_public_404_ip_limit: many misses from one address are cut off; real photos are still served to it', async () => {
    const { media } = await upload(await fx.plainJpeg())
    await post([media!.id])
    const limiter = { config: { max: 3, windowSec: 60 }, now: () => 5_000_000 }
    const from = (ip: string, id: string) => servePublicNoticeMedia(mediaRequest(id, 'thumb', { 'x-forwarded-for': ip }), id, 'thumb', limiter)
    const missing = (n: number) => `00000000-0000-4000-8000-0000000009${String(n).padStart(2, '0')}`
    expect((await from('203.0.113.9', 'junk')).status).toBe(404) // a malformed id counts too
    expect((await from('203.0.113.9', missing(1))).status).toBe(404)
    expect((await from('203.0.113.9', missing(2))).status).toBe(404)
    fakeDb.calls = []
    const limited = await from('203.0.113.9', missing(3))
    expect([limited.status, limited.headers.get('retry-after')]).toEqual([429, '60'])
    expect(fakeDb.calls).toEqual([]) // refused before any lookup
    expect((await from('203.0.113.9', media!.id)).status).toBe(200)
    expect((await from('203.0.113.10', missing(4))).status).toBe(404) // another address is not affected
  })

  it('test_media_served_when_db_down_from_lastgood (F16), and a removal while the database is down still takes effect', async () => {
    const { media } = await upload(await fx.plainJpeg())
    const id = media!.id
    await readStatusNotices() // starts the last good copy
    const notice = await post([id])
    await noticeState().saving

    fakeDb.failOn = (call) => (call.startsWith('statusNoticeMedia.') ? new Error('database is down') : null)
    expect((await publicGet(id)).status).toBe(200) // from the map
    resetLiveMedia() // the map is lost; the last good copy in memory still lists the photo
    expect((await publicGet(id)).status).toBe(200)
    expect((await publicGet('00000000-0000-4000-8000-0000000000aa')).status).toBe(404)
    fakeDb.failOn = null

    expect((await noticeDELETE(json('DELETE'), { params: Promise.resolve({ id: notice.id }) })).status).toBe(200)
    await noticeState().saving
    fakeDb.failOn = (call) => (call.startsWith('statusNoticeMedia.') ? new Error('database is down') : null)
    resetLiveMedia()
    expect((await publicGet(id)).status).toBe(404) // the last good copy was patched by the same commit
    fakeDb.failOn = null
  })

  it('L3: the last good copy ON DISK is never trusted for photos (it can be older than a removal)', async () => {
    const { media } = await upload(await fx.plainJpeg())
    const id = media!.id
    await readStatusNotices()
    await post([id])
    await noticeState().saving
    expect(readFileSync(lastGoodFile(), 'utf8')).toContain(id) // the file on disk lists the photo
    // As after a restart: nothing in memory, the file still there, the database not answering.
    resetNoticeMemory()
    fakeDb.failOn = (call) => (call.startsWith('statusNoticeMedia.') ? new Error('database is down') : null)
    expect((await publicGet(id)).status).toBe(404)
    fakeDb.failOn = null
    expect((await publicGet(id)).status).toBe(200) // the database is the authority again
  })

  it('test_next_image_optimizer_refuses_notice_media (H1): every address carries ?v=1 and is a 404 without it', async () => {
    const { media } = await upload(await fx.plainJpeg())
    const id = media!.id
    await post([id])
    expect(noticeMediaUrl(id, 'full')).toBe(`/api/public/notice-media/${id}/full?v=1`)
    const get = (pathAndQuery: string, variant: string) => publicMediaGET(new NextRequest(`http://localhost${pathAndQuery}`), { params: Promise.resolve({ id, variant }) })
    const answer = async (response: Response) => JSON.stringify([response.status, Object.fromEntries(response.headers), await response.text()])
    expect((await get(`/api/public/notice-media/${id}/full?v=1`, 'full')).status).toBe(200)
    const unknown = await answer(await publicGet('00000000-0000-4000-8000-0000000000aa', 'full'))
    for (const [address, variant] of [
      [`/api/public/notice-media/${id}/full`, 'full'], // what /_next/image would fetch: no query
      [`/api/public/notice-media/${id}/full?v=2`, 'full'],
      [`/api/public/notice-media/${id}/full?v=`, 'full'],
      [`/api/public/notice-media/${id}/full?V=1`, 'full'],
      [`/api/public/notice-media/${id}/full?w=640&q=75`, 'full'],
      [`/api/public/notice-media/${id}/full%3Fv=1`, 'full?v=1'], // the query hidden in the path: Next hands the route "full?v=1"
    ]) {
      expect(await answer(await get(address, variant)), address).toBe(unknown) // the same 404 as a photo that never existed
    }
    // A removed photo has no 304 either, with or without the query.
    expect((await get(`/api/public/notice-media/${id}/full`, 'full')).headers.get('etag')).toBeNull()
  })

  it('next.config.ts has no images.localPatterns entry that would let the optimizer fetch a photo address with its query', () => {
    // Without `localPatterns`, Next only optimizes local addresses that have NO query string, which
    // the photo routes answer with 404. A pattern added later must not undo that.
    const patterns = (nextConfig.images as { localPatterns?: Array<{ pathname?: string; search?: string }> } | undefined)?.localPatterns
    const toRegex = (glob: string) => new RegExp(`^${glob.split('**').map((part) => part.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*')}$`)
    const addresses = ['/api/public/notice-media/00000000-0000-4000-8000-000000000001/full', '/api/status-notices/media/00000000-0000-4000-8000-000000000001/thumb']
    for (const pattern of patterns ?? []) {
      const matchesPath = addresses.some((address) => toRegex(pattern.pathname ?? '**').test(address))
      // `search: ''` (no query allowed) is the only safe setting for a pattern that reaches these paths.
      if (matchesPath) expect(pattern.search, `images.localPatterns ${JSON.stringify(pattern)} would let /_next/image fetch notice photos`).toBe('')
    }
    // The checker itself: it must catch the dangerous shapes.
    expect(toRegex('/api/**').test(addresses[0])).toBe(true)
    expect(toRegex('/uploads/**').test(addresses[0])).toBe(false)
  })
})
