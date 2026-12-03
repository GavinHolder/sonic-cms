import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, utimesSync } from 'fs'
import os from 'os'
import path from 'path'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'
import { createNotice, deleteNotice, type Notice } from '@/lib/status-notices'

// The real file store, pointed at a throwaway folder: the module works out its
// paths from process.cwd() when it is loaded, so each test loads a fresh copy.
vi.mock('@/lib/network-status-fetch', () => ({
  getKnownStatusServices: vi.fn(async () => ({ names: ['Core', 'Fibre'], complete: true })),
}))
vi.mock('@/lib/audit-log', () => ({ auditLog: vi.fn(async () => undefined) }))

// Matched by name and message: each test loads a fresh copy of the modules, so the class itself differs.
const STORE_ERROR = { name: 'NoticeStoreError', message: 'The updates file could not be read. Nothing was changed.' }

let root: string
let dataDir: string
let file: string

const INPUT = { category: 'outage' as const, kind: 'full' as const, services: ['Fibre'], area: '', text: 'Fibre is down.', scheduledStart: null, scheduledEnd: null }
const VALID_BODY = { category: 'outage', kind: 'full', services: ['Fibre'], text: 'We are investigating.' }

function stored(id = 'n1', overrides: Partial<Notice> = {}): Notice {
  return {
    id, category: 'outage', kind: 'full', services: ['Fibre'], area: '', status: 'open',
    createdAt: '2026-12-03T09:00:00.000Z', resolvedAt: null, scheduledStart: null, scheduledEnd: null,
    entries: [{ id: 'e1', text: 'Fibre is down.', at: '2026-12-03T09:00:00.000Z' }],
    ...overrides,
  }
}

async function loadStore() {
  vi.resetModules()
  return import('@/lib/status-notices-server')
}

async function postCreate(): Promise<Response> {
  vi.resetModules()
  const { POST } = await import('@/app/api/status-notices/route')
  const token = generateAccessToken({ userId: 'user-1', email: 'test@example.com', username: 'testuser', role: UserRole.EDITOR })
  return POST(new NextRequest('http://localhost/api/status-notices', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: `access_token=${token}` },
    body: JSON.stringify(VALID_BODY),
  }))
}

const corruptCopies = () => (existsSync(dataDir) ? readdirSync(dataDir).filter((f) => f.startsWith('status-notices.corrupt-')) : [])
const tempFiles = () => (existsSync(dataDir) ? readdirSync(dataDir).filter((f) => f.endsWith('.tmp')) : [])

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'status-notices-'))
  dataDir = path.join(root, 'data')
  file = path.join(dataDir, 'status-notices.json')
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('status notices store — missing file', () => {
  it('reads as empty, and a create works and makes the file', async () => {
    const store = await loadStore()
    expect(await store.readStatusNotices()).toEqual([])
    const result = await store.changeStatusNotices((notices, { now, newId }) => createNotice(notices, INPUT, now, newId))
    expect(result.ok).toBe(true)
    const saved = JSON.parse(readFileSync(file, 'utf-8'))
    expect(saved).toHaveLength(1)
    expect(saved[0].entries[0].text).toBe('Fibre is down.')
    expect(tempFiles()).toEqual([])
    expect(corruptCopies()).toEqual([])
  })

  it('through the route: ENOENT then a create → 201', async () => {
    const res = await postCreate()
    expect(res.status).toBe(201)
    expect(JSON.parse(readFileSync(file, 'utf-8'))).toHaveLength(1)
  })
})

describe('status notices store — a damaged file is never written over', () => {
  const damaged: Array<[string, string]> = [
    ['invalid JSON', '[{"id":"n1", "category": "outage"'],
    ['a zero-length file', ''],
    ['only whitespace', '  \n'],
    ['a top level that is not a list', JSON.stringify({ notices: [stored()] })],
    ['one notice that does not parse', JSON.stringify([stored(), { id: 'broken' }])],
    ['one entry that does not parse', JSON.stringify([{ ...stored(), entries: [{ id: 'e1', text: 'ok', at: '2026-12-03T09:00:00.000Z' }, { id: 'e2', text: 7 }] }])],
  ]

  it.each(damaged)('%s: the change throws, the bytes are unchanged, and a copy is kept', async (_name, bytes) => {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(file, bytes)
    const store = await loadStore()
    await expect(store.changeStatusNotices((notices, { now, newId }) => createNotice(notices, INPUT, now, newId))).rejects.toMatchObject(STORE_ERROR)
    expect(readFileSync(file, 'utf-8')).toBe(bytes)
    expect(tempFiles()).toEqual([])
    const copies = corruptCopies()
    expect(copies).toHaveLength(1)
    expect(readFileSync(path.join(dataDir, copies[0]), 'utf-8')).toBe(bytes)

    // A second attempt on the same damaged file is refused again without a second copy.
    await expect(store.changeStatusNotices((notices) => deleteNotice(notices, 'n1'))).rejects.toMatchObject(STORE_ERROR)
    expect(corruptCopies()).toHaveLength(1)
    expect(readFileSync(file, 'utf-8')).toBe(bytes)
  })

  it('through the route: corrupt JSON then a create → 500 with the plain message, bytes unchanged', async () => {
    const bytes = '{not json'
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(file, bytes)
    const res = await postCreate()
    expect(res.status).toBe(500)
    expect((await res.json()).error.message).toBe('The updates file could not be read. Nothing was changed.')
    expect(readFileSync(file, 'utf-8')).toBe(bytes)
    expect(corruptCopies()).toHaveLength(1)
  })

  it('a read error that is not "missing" → refused, nothing written, no copy', async () => {
    // A folder where the file should be: reading it fails with an error other than ENOENT,
    // the same path a permission error (EACCES) takes.
    mkdirSync(file, { recursive: true })
    const store = await loadStore()
    await expect(store.changeStatusNotices((notices, { now, newId }) => createNotice(notices, INPUT, now, newId))).rejects.toMatchObject(STORE_ERROR)
    expect(readdirSync(dataDir)).toEqual(['status-notices.json'])
    expect(readdirSync(file)).toEqual([])
    const res = await postCreate()
    expect(res.status).toBe(500)
    expect(readdirSync(dataDir)).toEqual(['status-notices.json'])
  })

  it('public reads stay lenient: a damaged file shows none, a partly damaged one shows what reads cleanly', async () => {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(file, '{not json')
    const store = await loadStore()
    expect(await store.readStatusNotices()).toEqual([])
    writeFileSync(file, JSON.stringify([stored('good'), { id: 'broken' }]))
    utimesSync(file, new Date(), new Date(Date.now() + 5000))
    expect((await store.readStatusNotices()).map((n) => n.id)).toEqual(['good'])
    expect(corruptCopies()).toEqual([])
  })
})

describe('status notices store — cache and size limit', () => {
  it('public reads are served from memory until the file changes, and a write is seen at once', async () => {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(file, JSON.stringify([stored('a')]))
    const store = await loadStore()
    const first = await store.readStatusNotices()
    expect(first.map((n) => n.id)).toEqual(['a'])
    // Same file → the very same parsed list (not re-read, not re-parsed).
    expect(await store.readStatusNotices()).toBe(first)

    const result = await store.changeStatusNotices((notices, { now, newId }) => createNotice(notices, INPUT, now, newId))
    expect(result.ok).toBe(true)
    const after = await store.readStatusNotices()
    expect(after).toHaveLength(2)
    expect(after).not.toBe(first)

    // Edited by hand outside the app (different size) → picked up as well.
    writeFileSync(file, JSON.stringify([stored('a'), stored('b'), stored('c')]))
    expect((await store.readStatusNotices()).map((n) => n.id)).toEqual(['a', 'b', 'c'])
  })

  it('a change that would make the file larger than 1 MB is refused and nothing is written', async () => {
    const big = Array.from({ length: 180 }, (_, i) => stored(`n${i}`, {
      status: i < 100 ? 'open' : 'resolved',
      resolvedAt: i < 100 ? null : '2026-12-03T09:30:00.000Z',
      entries: Array.from({ length: 6 }, (_, e) => ({ id: `e${e}`, text: 'x'.repeat(1000), at: '2026-12-03T09:00:00.000Z' })),
    }))
    mkdirSync(dataDir, { recursive: true })
    const bytes = JSON.stringify(big)
    writeFileSync(file, bytes)
    expect(Buffer.byteLength(bytes)).toBeGreaterThan(1024 * 1024)
    const store = await loadStore()

    const result = await store.changeStatusNotices((notices, { now, newId }) => createNotice(notices, INPUT, now, newId))
    expect(result).toEqual({ ok: false, code: 'LIMIT', message: 'The updates store is full. Delete some resolved updates.' })
    expect(readFileSync(file, 'utf-8')).toBe(bytes)

    // Deleting still works once it brings the file back under the limit.
    let last = result
    for (let i = 179; i >= 100 && !last.ok; i -= 1) {
      last = await store.changeStatusNotices((notices) => {
        const keep = notices.filter((n) => n.status === 'open' || Number(n.id.slice(1)) < i - 20)
        return { ok: true, notice: notices[0], notices: keep }
      })
    }
    expect(last.ok).toBe(true)
    expect(Buffer.byteLength(readFileSync(file, 'utf-8'))).toBeLessThanOrEqual(1024 * 1024)
  })

  it('a refused change (not found) writes nothing', async () => {
    const store = await loadStore()
    const result = await store.changeStatusNotices((notices) => deleteNotice(notices, 'nope'))
    expect(result.ok).toBe(false)
    expect(existsSync(file)).toBe(false)
  })
})
