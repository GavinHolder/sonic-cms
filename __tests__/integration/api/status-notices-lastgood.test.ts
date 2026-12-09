/**
 * Status notices — the last good copy kept on disk, and the limits on waiting.
 * Covers what happens when the server restarts while the database cannot be reached.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'fs'
import os from 'os'
import path from 'path'
import type { CreateNoticeInput, Notice } from '@/lib/status-notices'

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
const STORE_ERROR = { name: 'NoticeStoreError' }
const realSetTimeout = setTimeout
/** Let real file reads finish while the timers are faked. */
const io = () => new Promise<void>((resolve) => realSetTimeout(resolve, 60))
/**
 * Waits, on the real clock, until real file I/O has got as far as `ready` says — rather than
 * guessing that 60 ms is enough. On a busy machine a file read can take longer than that, and a
 * fake clock advanced before the code has started its timer never fires that timer.
 */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (let tries = 0; tries < 1000 && !ready(); tries++) await new Promise<void>((resolve) => realSetTimeout(resolve, 10))
  if (!ready()) throw new Error(`still waiting for ${what}`)
}
/** The read has finished looking for a last good copy on disk and started its wait on the import. */
const waitStarted = () => until(() => vi.getTimerCount() > 0, 'the read to start waiting on the import')
const queries = () => fakeDb.calls.filter((c) => c === 'statusNotice.findMany').length

let root: string
let legacyFile: string
let snapshotFile: string

async function create(text: string): Promise<Notice> {
  const result = await applyNoticeOp({ kind: 'create', input: { ...INPUT, text } }, null)
  if (!result.ok) throw new Error(result.message)
  return result.notice
}

const legacy = (id: string, status = 'open') => ({
  id, category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] },
  entries: [{ id: 'e1', text: `Notice ${id}.`, at: '2026-12-03T09:00:00.000Z' }],
  status, createdAt: '2026-12-03T09:00:00.000Z', resolvedAt: status === 'resolved' ? '2026-12-03T09:30:00.000Z' : null, scheduledStart: null, scheduledEnd: null,
})

function seedLegacyFile(notices: unknown): string {
  const bytes = JSON.stringify(notices)
  mkdirSync(path.dirname(legacyFile), { recursive: true })
  writeFileSync(legacyFile, bytes)
  return bytes
}

/** The snapshot is written in the background: wait for it. */
const saved = () => noticeState().saving
/** A new process: memory is gone, the database and the files stay. */
const restart = () => resetNoticeMemory()

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'status-notices-lastgood-'))
  legacyFile = path.join(root, 'data', 'status-notices.json')
  snapshotFile = path.join(root, 'data', 'status-notices.lastgood.json')
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  fakeDb.reset()
  resetNoticeMemory()
})

afterEach(async () => {
  vi.useRealTimers()
  await noticeState().saving // the last good copy is written to disk in the background
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('last good copy on disk — written', () => {
  it('a database read is saved next to the legacy file, whole, with no temporary file left', async () => {
    const bytes = seedLegacyFile([legacy('n1')])
    const shown = await readStatusNotices()
    await saved()
    expect(readdirSync(path.dirname(legacyFile)).sort()).toEqual(['status-notices.json', 'status-notices.lastgood.json'])
    expect(JSON.parse(readFileSync(snapshotFile, 'utf-8'))).toEqual(JSON.parse(JSON.stringify(shown)))
    expect(readFileSync(legacyFile, 'utf-8')).toBe(bytes)
  })

  it('a write is saved too, without waiting for the next read', async () => {
    await ensureLegacyImport()
    const a = await create('A')
    await readStatusNotices()
    await applyNoticeOp({ kind: 'close', noticeId: a.id, message: 'Fixed.' }, null)
    const b = await create('B')
    await saved()
    const onDisk = JSON.parse(readFileSync(snapshotFile, 'utf-8')) as Notice[]
    expect(onDisk.map((n) => [n.id, n.status])).toEqual([[b.id, 'open'], [a.id, 'resolved']])
  })

  it('an unchanged list is not written again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await ensureLegacyImport()
    await create('A')
    await readStatusNotices()
    await saved()
    writeFileSync(snapshotFile, 'sentinel')
    vi.setSystemTime(Date.now() + 60_000)
    await readStatusNotices()
    await saved()
    expect(readFileSync(snapshotFile, 'utf-8')).toBe('sentinel')
  })

  it('a snapshot that cannot be written is logged, and the read still answers', async () => {
    await ensureLegacyImport()
    const a = await create('A')
    mkdirSync(snapshotFile, { recursive: true }) // a directory in its place: the rename fails
    const log = vi.mocked(console.error)
    log.mockClear()
    expect((await readStatusNotices()).map((n) => n.id)).toEqual([a.id])
    await saved()
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls[0][0])).toContain('last good copy could not be saved')
    expect(readdirSync(path.dirname(snapshotFile))).toEqual(['status-notices.lastgood.json'])
  })
})

describe('last good copy on disk — a restart while the database is down', () => {
  it('serves the snapshot, not the stale legacy file: a resolved outage stays resolved', async () => {
    seedLegacyFile([legacy('n1')])
    expect((await readStatusNotices()).map((n) => [n.id, n.status])).toEqual([['n1', 'open']])
    await applyNoticeOp({ kind: 'close', noticeId: 'n1', message: 'Fixed.' }, null)
    await saved()

    restart()
    fakeDb.failOn = () => DOWN
    const served = await readStatusNotices()
    expect(served.map((n) => [n.id, n.status])).toEqual([['n1', 'resolved']])
    expect(served[0].entries.at(-1)).toMatchObject({ text: 'Fixed.', closing: true })
  })

  it('a notice deleted after the cutover does not come back from the legacy file', async () => {
    seedLegacyFile([legacy('n1'), legacy('n2')])
    await readStatusNotices()
    await applyNoticeOp({ kind: 'delete', noticeId: 'n1' }, null)
    await saved()
    restart()
    fakeDb.failOn = () => DOWN
    expect((await readStatusNotices()).map((n) => n.id)).toEqual(['n2'])
  })

  it('the marker is found but the notices cannot be read: the snapshot, not an empty list', async () => {
    await ensureLegacyImport()
    const a = await create('A')
    await readStatusNotices()
    await saved()
    restart()
    fakeDb.failOn = (call) => (call.startsWith('statusNotice.') ? DOWN : null)
    expect((await readStatusNotices()).map((n) => n.id)).toEqual([a.id])
    expect(noticeState().markerSeen).toBe(true)
  })

  it('no snapshot yet (first cutover): the legacy file is still what is shown', async () => {
    seedLegacyFile([legacy('n1')])
    fakeDb.failOn = () => DOWN
    expect((await readStatusNotices()).map((n) => n.id)).toEqual(['n1'])
    expect(existsSync(snapshotFile)).toBe(false)
  })

  it('a damaged snapshot is treated as no snapshot', async () => {
    seedLegacyFile([legacy('n1')])
    writeFileSync(snapshotFile, '{not json')
    fakeDb.failOn = () => DOWN
    expect((await readStatusNotices()).map((n) => n.id)).toEqual(['n1'])
  })

  it('neither file: none', async () => {
    fakeDb.failOn = () => DOWN
    expect(await readStatusNotices()).toEqual([])
  })
})

describe('legacy import — the marker is read before the file', () => {
  it('a file that cannot be read once the marker exists is logged and the finished import stands', async () => {
    const first = await ensureLegacyImport()
    restart()
    mkdirSync(legacyFile, { recursive: true }) // reading a directory fails with something other than "missing"
    const log = vi.mocked(console.error)
    log.mockClear()
    await expect(ensureLegacyImport()).resolves.toEqual(first)
    expect(noticeState().markerSeen).toBe(true)
    expect(log).toHaveBeenCalledTimes(1)
    expect(fakeDb.transactions).toHaveLength(1)
    // Reads go to the database, not to a fallback.
    const a = await create('A')
    expect((await readStatusNotices()).map((n) => n.id)).toEqual([a.id])
  })

  it('a file that cannot be read before any marker exists still fails the import', async () => {
    mkdirSync(legacyFile, { recursive: true })
    await expect(ensureLegacyImport()).rejects.toMatchObject(STORE_ERROR)
    expect(fakeDb.marker()).toBeNull()
    expect(noticeState().markerSeen).toBe(false)
  })
})

describe('waiting on the import', () => {
  it('a read with a snapshot waits a quarter of a second at most on an import that hangs', async () => {
    await ensureLegacyImport()
    const a = await create('A')
    await readStatusNotices()
    await saved()
    restart()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(fakeDb.client.systemSettings, 'findUnique').mockImplementation(() => new Promise<null>(() => undefined))
    let answer: Notice[] | null = null
    void readStatusNotices().then((notices) => { answer = notices })
    await waitStarted()
    await vi.advanceTimersByTimeAsync(200)
    expect(answer).toBeNull()
    await vi.advanceTimersByTimeAsync(100)
    await until(() => answer !== null, 'the read to answer')
    expect((answer as Notice[] | null)?.map((n) => n.id)).toEqual([a.id])
  })

  it('a read with no snapshot (first boot) still gives the import 2 seconds before showing the file', async () => {
    seedLegacyFile([legacy('n1')])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(fakeDb.client.systemSettings, 'findUnique').mockImplementation(() => new Promise<null>(() => undefined))
    let answer: Notice[] | null = null
    void readStatusNotices().then((notices) => { answer = notices })
    await waitStarted()
    await vi.advanceTimersByTimeAsync(1_900)
    await io()
    expect(answer).toBeNull()
    await vi.advanceTimersByTimeAsync(200)
    await until(() => answer !== null, 'the read to answer')
    expect((answer as Notice[] | null)?.map((n) => n.id)).toEqual(['n1'])
  })

  it('a write waits 5 seconds at most on an import that hangs, then fails with the store error', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(fakeDb.client.systemSettings, 'findUnique').mockImplementation(() => new Promise<null>(() => undefined))
    let outcome: unknown = 'pending'
    void applyNoticeOp({ kind: 'create', input: INPUT }, null).then(() => { outcome = 'saved' }, (error: unknown) => { outcome = error })
    await vi.advanceTimersByTimeAsync(4_900)
    expect(outcome).toBe('pending')
    await vi.advanceTimersByTimeAsync(200)
    expect(outcome).toMatchObject(STORE_ERROR)
    expect(fakeDb.state.notices).toEqual([])
  })
})

describe('reads — one snapshot, and no repeated waiting', () => {
  it('the open and the resolved notices are read in one repeatable-read transaction', async () => {
    await ensureLegacyImport()
    await create('A')
    resetNoticeMemory()
    await ensureLegacyImport()
    fakeDb.batches = []
    await readStatusNotices()
    expect(fakeDb.batches).toEqual([{ isolationLevel: 'RepeatableRead' }])
  })

  it('after a read that timed out, the last good copy is served at once for the cache time', async () => {
    await ensureLegacyImport()
    const a = await create('A')
    await readStatusNotices()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(Date.now() + 60_000)
    fakeDb.hold = new Promise<void>(() => undefined)
    const slow = readStatusNotices()
    await vi.advanceTimersByTimeAsync(2_100)
    expect((await slow).map((n) => n.id)).toEqual([a.id])

    const asked = queries()
    // No timers are advanced: these must not wait on the database at all.
    expect((await readStatusNotices()).map((n) => n.id)).toEqual([a.id])
    vi.setSystemTime(Date.now() + 14_000)
    expect((await readStatusNotices()).map((n) => n.id)).toEqual([a.id])
    expect(queries()).toBe(asked)
  })

  it('after a read that failed, the database is not asked again until the cache time has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await ensureLegacyImport()
    const a = await create('A')
    await readStatusNotices()
    fakeDb.failOn = (call) => (call.startsWith('statusNotice.') ? DOWN : null)
    vi.setSystemTime(Date.now() + 60_000)
    expect((await readStatusNotices()).map((n) => n.id)).toEqual([a.id])
    const asked = queries()
    expect((await readStatusNotices()).map((n) => n.id)).toEqual([a.id])
    expect(queries()).toBe(asked)
    vi.setSystemTime(Date.now() + 16_000)
    await readStatusNotices()
    expect(queries()).toBeGreaterThan(asked)
  })
})

describe('writes — the time of a change', () => {
  it('is taken after the lock is held, not before waiting for it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await ensureLegacyImport()
    vi.setSystemTime(new Date('2026-12-03T10:00:00.000Z'))
    const lock = fakeDb.client.$executeRaw
    vi.spyOn(fakeDb.client, '$executeRaw').mockImplementation(async (...args: Parameters<typeof lock>) => {
      const result = await lock(...args)
      vi.setSystemTime(new Date('2026-12-03T10:00:04.000Z')) // four seconds spent waiting for another writer
      return result
    })
    const notice = await create('A')
    expect(notice.createdAt).toBe('2026-12-03T10:00:04.000Z')
  })
})
