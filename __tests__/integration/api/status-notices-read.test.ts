import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { parseStoredNotices, type CreateNoticeInput, type Notice } from '@/lib/status-notices'

vi.mock('@/lib/prisma', async () => {
  const { fakeDb } = await import('../../helpers/fake-status-db')
  return { prisma: fakeDb.client, default: fakeDb.client }
})

import { fakeDb, resetNoticeMemory } from '../../helpers/fake-status-db'
import { applyNoticeOp, readStatusNotices } from '@/lib/status-notices-server'
import { ensureLegacyImport } from '@/lib/status-notices-import'
import { noticeState } from '@/lib/status-notices-state'

const INPUT: CreateNoticeInput = { category: 'outage', kind: 'full', services: ['Fibre'], area: '', text: 'Fibre is down.', scheduledStart: null, scheduledEnd: null }
const DOWN = new Error('database unreachable')
const queries = () => fakeDb.calls.filter((c) => c === 'statusNotice.findMany').length

let root: string

async function create(text: string): Promise<Notice> {
  const result = await applyNoticeOp({ kind: 'create', input: { ...INPUT, text } }, null)
  if (!result.ok) throw new Error(result.message)
  return result.notice
}

function seedLegacyFile(notices: unknown): void {
  mkdirSync(path.join(root, 'data'), { recursive: true })
  writeFileSync(path.join(root, 'data', 'status-notices.json'), JSON.stringify(notices))
}

const legacy = (id: string, status = 'open') => ({
  id, category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] },
  entries: [{ id: 'e1', text: `Notice ${id}.`, at: '2026-12-03T09:00:00.000Z' }],
  status, createdAt: '2026-12-03T09:00:00.000Z', resolvedAt: status === 'resolved' ? '2026-12-03T09:30:00.000Z' : null, scheduledStart: null, scheduledEnd: null,
})

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'status-notices-read-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fakeDb.reset()
  resetNoticeMemory()
})

afterEach(async () => {
  vi.useRealTimers()
  await noticeState().saving // the last good copy is written to disk in the background
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('reading notices — what is returned', () => {
  it('every open notice plus the newest 200 resolved ones, newest first', async () => {
    await ensureLegacyImport()
    const open = await create('Stays open')
    for (let i = 0; i < 203; i += 1) {
      const n = await create(`Resolved ${i}`)
      await applyNoticeOp({ kind: 'close', noticeId: n.id, message: 'Done.' }, null)
    }
    resetNoticeMemory()
    const shown = await readStatusNotices()
    // 1 open + 200 resolved read, then the same 200 cap the file reader applied.
    expect(shown).toHaveLength(200)
    expect(shown[0].entries[0].text).toBe('Resolved 202')
    expect(shown.at(-1)?.id).toBe(open.id)
    expect(shown.some((n) => n.entries[0].text === 'Resolved 3')).toBe(false)
    const resolvedQuery = fakeDb.calls.filter((c) => c === 'statusNotice.findMany')
    expect(resolvedQuery.length).toBeGreaterThanOrEqual(2)
  })

  it('never throws and gives none when the database is empty', async () => {
    await ensureLegacyImport()
    expect(await readStatusNotices()).toEqual([])
  })
})

describe('reading notices — cache, single flight, time limit', () => {
  it('serves from memory for 15 seconds, then asks the database again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await ensureLegacyImport()
    await create('A')
    resetNoticeMemory()
    const first = await readStatusNotices()
    const asked = queries()
    expect(await readStatusNotices()).toBe(first)
    vi.setSystemTime(Date.now() + 14_000)
    expect(await readStatusNotices()).toBe(first)
    expect(queries()).toBe(asked)
    vi.setSystemTime(Date.now() + 2_000)
    expect(await readStatusNotices()).toEqual(first)
    expect(queries()).toBeGreaterThan(asked)
  })

  it('many readers at once share one database read', async () => {
    await ensureLegacyImport()
    await create('A')
    resetNoticeMemory()
    await ensureLegacyImport()
    const before = queries()
    const results = await Promise.all([readStatusNotices(), readStatusNotices(), readStatusNotices(), readStatusNotices()])
    expect(results.every((r) => r.length === 1)).toBe(true)
    expect(queries() - before).toBe(2) // one read = the open query and the resolved query
  })

  it('a database that hangs is given 2 seconds, then the last good copy is served', async () => {
    await ensureLegacyImport()
    const a = await create('A')
    expect((await readStatusNotices()).map((n) => n.id)).toEqual([a.id])

    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 60_000) // the 15s cache has passed
    let release: () => void = () => undefined
    fakeDb.hold = new Promise<void>((resolve) => { release = resolve })
    const pending = readStatusNotices()
    await vi.advanceTimersByTimeAsync(1_900)
    let settled = false
    void pending.then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    expect((await pending).map((n) => n.id)).toEqual([a.id])
    release()
  })
})

describe('reading notices — while the database is down', () => {
  it('serves the last good copy with no time limit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await ensureLegacyImport()
    const a = await create('A')
    await readStatusNotices()
    fakeDb.failOn = (call) => (call.startsWith('statusNotice.') ? DOWN : null)
    for (const minutes of [1, 10, 600]) {
      vi.setSystemTime(Date.now() + minutes * 60_000)
      expect((await readStatusNotices()).map((n) => n.id)).toEqual([a.id])
    }
  })

  it('the last good copy includes the last write, so a resolved outage is not shown as open', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await ensureLegacyImport()
    const a = await create('A')
    const b = await create('B')
    expect((await readStatusNotices()).map((n) => n.status)).toEqual(['open', 'open'])
    await applyNoticeOp({ kind: 'close', noticeId: a.id, message: 'Fixed.' }, null)
    await applyNoticeOp({ kind: 'delete', noticeId: b.id }, null)
    const c = await create('C')

    fakeDb.failOn = (call) => (call.startsWith('statusNotice.') ? DOWN : null)
    vi.setSystemTime(Date.now() + 60_000)
    const served = await readStatusNotices()
    expect(served.map((n) => [n.id, n.status])).toEqual([[c.id, 'open'], [a.id, 'resolved']])
    expect(served[1].entries.at(-1)).toMatchObject({ text: 'Fixed.', closing: true })
  })

  it('a write is seen at once by the next read, without waiting for the cache to expire', async () => {
    await ensureLegacyImport()
    await create('A')
    const first = await readStatusNotices()
    const b = await create('B')
    const after = await readStatusNotices()
    expect(after).not.toBe(first)
    expect(after.map((n) => n.id)[0]).toBe(b.id)
  })

  it('gives none when the database was never read in this process and the import is done', async () => {
    await ensureLegacyImport()
    fakeDb.failOn = (call) => (call.startsWith('statusNotice.') ? Object.assign(new Error('missing table'), { code: 'P2021' }) : null)
    expect(await readStatusNotices()).toEqual([])
  })

  it('logs a failing database at most once a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await ensureLegacyImport()
    const log = vi.mocked(console.error)
    log.mockClear()
    fakeDb.failOn = (call) => (call.startsWith('statusNotice.') ? DOWN : null)
    await readStatusNotices()
    await readStatusNotices()
    await readStatusNotices()
    expect(log).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 61_000)
    await readStatusNotices()
    expect(log).toHaveBeenCalledTimes(2)
  })
})

describe('reading notices — before the import marker exists (cutover window)', () => {
  it('falls back to the legacy file, read-only, so an open outage is never hidden', async () => {
    seedLegacyFile([legacy('n1'), legacy('n2', 'resolved')])
    fakeDb.failOn = () => Object.assign(new Error('The table `public.status_notices` does not exist'), { code: 'P2021' })
    expect((await readStatusNotices()).map((n) => [n.id, n.status])).toEqual([['n1', 'open'], ['n2', 'resolved']])
    // Still the file on the next call (the failed import is not retried for 30 seconds).
    expect((await readStatusNotices()).map((n) => n.id)).toEqual(['n1', 'n2'])
    expect(fakeDb.state.notices).toEqual([])
  })

  it('a damaged or missing file reads as none, as before', async () => {
    fakeDb.failOn = () => DOWN
    expect(await readStatusNotices()).toEqual([])
    mkdirSync(path.join(root, 'data'), { recursive: true })
    writeFileSync(path.join(root, 'data', 'status-notices.json'), '{not json')
    expect(await readStatusNotices()).toEqual([])
  })

  it('the first read runs the import itself and then answers from the database, identically', async () => {
    const file = [legacy('n1'), legacy('n2', 'resolved')]
    seedLegacyFile(file)
    const first = await readStatusNotices()
    expect(fakeDb.state.notices).toHaveLength(2)
    expect(queries()).toBeGreaterThan(0)
    expect(JSON.stringify(first)).toBe(JSON.stringify(parseStoredNotices(file)))
  })

  it('an import that hangs holds a read for 2 seconds at most, then the file is served', async () => {
    seedLegacyFile([legacy('n1')])
    const realSetTimeout = setTimeout
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(fakeDb.client.systemSettings, 'findUnique').mockImplementation(() => new Promise<null>(() => undefined))
    const pending = readStatusNotices()
    // The read first looks on disk for a saved last good copy (real file access), then starts its 2 seconds.
    // Wait on the real clock until that timer exists: a fixed pause is too short on a busy machine,
    // and a fake clock advanced before the timer starts never fires it.
    for (let tries = 0; tries < 1000 && vi.getTimerCount() === 0; tries++) await new Promise<void>((resolve) => realSetTimeout(resolve, 10))
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(2_100)
    expect((await pending).map((n) => n.id)).toEqual(['n1'])
  })
})
