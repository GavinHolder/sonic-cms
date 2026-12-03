import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHash } from 'crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { parseStoredNotices } from '@/lib/status-notices'

vi.mock('@/lib/prisma', async () => {
  const { fakeDb } = await import('../../helpers/fake-status-db')
  return { prisma: fakeDb.client, default: fakeDb.client }
})

import { fakeDb, resetNoticeMemory } from '../../helpers/fake-status-db'
import { bootLegacyImport, ensureLegacyImport, planLegacyImport } from '@/lib/status-notices-import'
import { applyNoticeOp, readStatusNotices } from '@/lib/status-notices-server'
import { noticeState } from '@/lib/status-notices-state'

const T = (minute: number) => `2026-12-03T09:${String(minute).padStart(2, '0')}:00.000Z`
const STORE_ERROR = { name: 'NoticeStoreError' }

function legacy(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] },
    entries: [{ id: 'e1', text: `Notice ${id}.`, at: T(1) }, { id: 'e2', text: 'An update.', at: T(2) }],
    status: 'open', createdAt: T(1), resolvedAt: null, scheduledStart: null, scheduledEnd: null,
    ...overrides,
  }
}

let root: string
let file: string

function writeFile(content: unknown): string {
  const bytes = typeof content === 'string' ? content : JSON.stringify(content, null, 2)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, bytes)
  return bytes
}

/** A new process: memory is gone, the database and the file stay. */
const restart = () => resetNoticeMemory()
const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex')

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'status-notices-import-'))
  file = path.join(root, 'data', 'status-notices.json')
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

describe('legacy import — first run', () => {
  it('imports a clean file: same notices, same order, same bytes out; the file is untouched', async () => {
    const content = [legacy('c'), legacy('b', { status: 'resolved', resolvedAt: T(9), entries: [{ id: 'e1', text: 'Down.', at: T(1) }, { id: 'e2', text: 'Fixed.', at: T(9), closing: true }] }), legacy('a')]
    const bytes = writeFile(content)
    const marker = await ensureLegacyImport()
    expect(marker).toMatchObject({ sha: sha(bytes), notices: 3, entries: 6, dropped: 0, normalised: [], conflicts: 0 })
    expect(fakeDb.marker()).toMatchObject({ sha: sha(bytes), notices: 3, entries: 6 })

    // Inserted in reverse file order, so ORDER BY ord DESC is the file's order.
    expect(fakeDb.state.notices.map((n) => n.id)).toEqual(['a', 'b', 'c'])
    const shown = await readStatusNotices()
    expect(shown.map((n) => n.id)).toEqual(['c', 'b', 'a'])
    expect(JSON.stringify(shown)).toBe(JSON.stringify(parseStoredNotices(content)))
    expect(fakeDb.entriesOf('b').map((e) => [e.id, e.seq, e.closing])).toEqual([['e1', 0, false], ['e2', 1, true]])

    expect(readFileSync(file, 'utf-8')).toBe(bytes)
    // The only other file is the last good copy of what the database now holds.
    await noticeState().saving
    expect(readdirSync(path.dirname(file)).sort()).toEqual(['status-notices.json', 'status-notices.lastgood.json'])
  })

  it('runs in one transaction under the advisory lock', async () => {
    writeFile([legacy('a')])
    await ensureLegacyImport()
    expect(fakeDb.transactions).toEqual([{ maxWait: 5000, timeout: 30000 }])
    expect(fakeDb.raw).toHaveLength(1)
    expect(fakeDb.raw[0].sql).toContain('pg_advisory_xact_lock')
    const start = fakeDb.calls.indexOf('$transaction')
    expect(fakeDb.calls[start + 1]).toBe('$executeRaw')
  })

  it.each([
    ['no file', null],
    ['an empty list', '[]'],
  ])('%s: the marker is written with zeros and writes work', async (_name, bytes) => {
    if (bytes !== null) writeFile(bytes)
    const marker = await ensureLegacyImport()
    expect(marker).toMatchObject({ sha: bytes === null ? 'absent' : sha(bytes), notices: 0, entries: 0, dropped: 0 })
    expect(fakeDb.state.notices).toEqual([])
    const created = await applyNoticeOp({ kind: 'create', input: { category: 'info', kind: null, services: ['General'], area: '', text: 'Hello.', scheduledStart: null, scheduledEnd: null } }, null)
    expect(created.ok).toBe(true)
  })

  it.each([
    ['a zero-length file', ''],
    ['invalid JSON', '[{"id":"n1", "category": "outage"'],
    ['a top level that is not a list', JSON.stringify({ notices: [legacy('a')] })],
  ])('%s: nothing is imported, it is recorded as unreadable, and the file is left alone', async (_name, bytes) => {
    writeFile(bytes)
    const marker = await ensureLegacyImport()
    expect(marker).toMatchObject({ sha: sha(bytes), notices: 0, unreadable: true })
    expect(fakeDb.state.notices).toEqual([])
    expect(readFileSync(file, 'utf-8')).toBe(bytes)
    expect(console.error).toHaveBeenCalled()
  })

  it('one bad notice: every notice that reads cleanly is imported and the rest are counted', async () => {
    writeFile([legacy('good-1'), { id: 'broken' }, legacy('good-2'), 'not a notice'])
    const marker = await ensureLegacyImport()
    expect(marker).toMatchObject({ notices: 2, dropped: 2 })
    expect((await readStatusNotices()).map((n) => n.id)).toEqual(['good-1', 'good-2'])
    expect(console.error).toHaveBeenCalled()
  })

  it('legacy quirks: entries without ids, a second closing flag, a reopened notice, missing places', async () => {
    const content = [
      { ...legacy('quirky'), places: undefined, entries: [{ text: 'No id here.', at: T(1) }, { id: 'x', text: 'Closed.', at: T(2), closing: true }, { text: 'After reopen.', at: T(3), closing: true }] },
    ]
    writeFile(content)
    await ensureLegacyImport()
    expect(fakeDb.entriesOf('quirky').map((e) => [e.id, e.closing])).toEqual([['e0', false], ['x', true], ['e2', false]])
    expect(JSON.stringify(await readStatusNotices())).toBe(JSON.stringify(parseStoredNotices(content)))
  })

  it('two entries of one notice with the same id are both kept (the later one is renamed and reported)', async () => {
    writeFile([{ ...legacy('dup'), entries: [{ id: 'e1', text: 'First.', at: T(1) }, { text: 'Second, no id.', at: T(2) }, { id: 'e1', text: 'Third, same id.', at: T(3) }] }])
    const marker = await ensureLegacyImport()
    const rows = fakeDb.entriesOf('dup')
    expect(rows.map((e) => e.text)).toEqual(['First.', 'Second, no id.', 'Third, same id.'])
    expect(new Set(rows.map((e) => e.id)).size).toBe(3)
    expect(marker.normalised).toContainEqual({ noticeId: 'dup', field: 'entries[2].id', original: 'e1' })
  })

  it('a second notice with an id already seen in the file is counted as dropped, not merged', async () => {
    writeFile([legacy('same'), legacy('same', { area: 'Elsewhere' }), legacy('other')])
    const marker = await ensureLegacyImport()
    expect(marker).toMatchObject({ notices: 2, dropped: 1 })
    expect(fakeDb.state.notices.find((n) => n.id === 'same')?.area).toBe('')
  })

  it('reports times that are not in toISOString() form, and stores them normalised', async () => {
    writeFile([legacy('odd', {
      category: 'maintenance', kind: 'planned',
      createdAt: '2026-12-03T09:01:00Z', scheduledStart: '2026-12-03T12:00:00+02:00', scheduledEnd: '2026-12-04',
      entries: [{ id: 'e1', text: 'Planned.', at: '2026-12-03T09:01:00.000Z' }, { id: 'e2', text: 'More.', at: '2026-12-03T09:02:00Z' }],
    })])
    const marker = await ensureLegacyImport()
    expect(marker.normalised).toEqual([
      { noticeId: 'odd', field: 'createdAt', original: '2026-12-03T09:01:00Z' },
      { noticeId: 'odd', field: 'scheduledStart', original: '2026-12-03T12:00:00+02:00' },
      { noticeId: 'odd', field: 'scheduledEnd', original: '2026-12-04' },
      { noticeId: 'odd', field: 'entries[1].at', original: '2026-12-03T09:02:00Z' },
    ])
    const [shown] = await readStatusNotices()
    expect([shown.createdAt, shown.scheduledStart, shown.scheduledEnd]).toEqual(['2026-12-03T09:01:00.000Z', '2026-12-03T10:00:00.000Z', '2026-12-04T00:00:00.000Z'])
  })

  it('fills in who posted each notice from the audit log, for the admin screen and for the bot', async () => {
    writeFile([legacy('by-admin'), legacy('by-bot'), legacy('unknown')])
    const row = (resourceId: string, more: Record<string, unknown>, at: number) => ({ resource: 'status-notice', action: 'create', resourceId, userId: null, username: null, details: null, createdAt: new Date(T(at)), ...more })
    fakeDb.state.audit.push(
      row('by-admin', { userId: 'u7', username: 'sam' }, 1),
      row('by-admin', { userId: 'u9', username: 'later' }, 5),
      row('by-bot', { details: { via: 'telegram', actor: 'telegram:42', chatId: 42, name: 'Jo' } }, 2),
      { ...row('unknown', { userId: 'u1', username: 'x' }, 3), action: 'close' },
    )
    await ensureLegacyImport()
    const author = (id: string) => { const n = fakeDb.state.notices.find((r) => r.id === id); return [n?.authorRef, n?.authorName] }
    expect(author('by-admin')).toEqual(['user:u7', 'sam'])
    expect(author('by-bot')).toEqual(['telegram:42', 'Jo'])
    expect(author('unknown')).toEqual([null, null])
    // The first entry carries the creator too; later entries are not recorded.
    expect(fakeDb.entriesOf('by-admin').map((e) => e.authorRef)).toEqual(['user:u7', null])
  })
})

describe('legacy import — running again', () => {
  it('twice in one process and again after a restart: the counts do not change', async () => {
    writeFile([legacy('a'), legacy('b')])
    const first = await ensureLegacyImport()
    expect(await ensureLegacyImport()).toBe(first)
    restart()
    await ensureLegacyImport()
    expect(fakeDb.state.notices).toHaveLength(2)
    expect(fakeDb.state.entries).toHaveLength(4)
    expect(fakeDb.transactions).toHaveLength(1) // the second boot stops at the marker
    expect(fakeDb.marker()).toMatchObject({ notices: 2, entries: 4 })
  })

  it('two callers at once share one run', async () => {
    writeFile([legacy('a'), legacy('b')])
    const [one, two] = await Promise.all([ensureLegacyImport(), ensureLegacyImport()])
    expect(one).toBe(two)
    expect(fakeDb.transactions).toHaveLength(1)
    expect(fakeDb.state.notices).toHaveLength(2)
  })

  it('two processes at once: the second finds the marker inside the lock and adds nothing', async () => {
    writeFile([legacy('a'), legacy('b')])
    // The other process finishes between this one's first look at the marker and its transaction.
    const original = fakeDb.client.$transaction
    let stolen = false
    vi.spyOn(fakeDb.client, '$transaction').mockImplementation(async (run, options) => {
      if (!stolen) {
        stolen = true
        await original(run, options)
      }
      return original(run, options)
    })
    await ensureLegacyImport()
    expect(fakeDb.state.notices).toHaveLength(2)
    expect(fakeDb.state.entries).toHaveLength(4)
    expect(fakeDb.state.conflicts).toEqual([])
  })

  it('absent at first, present later: the file is imported on the next boot', async () => {
    expect(await ensureLegacyImport()).toMatchObject({ sha: 'absent', notices: 0 })
    writeFile([legacy('late-1'), legacy('late-2')])
    restart()
    expect(await ensureLegacyImport()).toMatchObject({ notices: 2 })
    expect((await readStatusNotices()).map((n) => n.id)).toEqual(['late-1', 'late-2'])
  })

  it('a changed file is add-only: new ids are inserted, a changed notice is recorded as a conflict and never applied', async () => {
    writeFile([legacy('b'), legacy('a')])
    await ensureLegacyImport()
    // After cutover the database moves on: "a" is resolved there.
    await applyNoticeOp({ kind: 'close', noticeId: 'a', message: 'Fixed in the database.' }, null)

    // The old image wrote the file meanwhile: a new notice, and a different change to "b".
    const changedB = legacy('b', { area: 'Changed on the old image' })
    const bytes = writeFile([legacy('new'), changedB, legacy('a')])
    restart()
    const marker = await ensureLegacyImport()
    expect(marker).toMatchObject({ sha: sha(bytes), notices: 1, entries: 2, conflicts: 2 })
    expect(vi.mocked(console.warn)).toHaveBeenCalledWith(
      '[status-notices] 2 notice(s) changed in the legacy file were NOT applied — review status_notice_import_conflicts',
    )

    const shown = await readStatusNotices()
    expect(shown.map((n) => n.id)).toEqual(['new', 'b', 'a'])
    expect(shown[1].area).toBe('') // not applied
    expect(shown[2].status).toBe('resolved') // not reverted
    expect(fakeDb.state.conflicts.map((c) => [c.noticeId, c.fileSha])).toEqual([['b', sha(bytes)], ['a', sha(bytes)]])
    expect(fakeDb.state.conflicts[0].fileJson).toMatchObject({ id: 'b', area: 'Changed on the old image' })

    // The same file again: nothing more happens.
    restart()
    await ensureLegacyImport()
    expect(fakeDb.state.conflicts).toHaveLength(2)
    expect(fakeDb.state.notices).toHaveLength(3)
  })

  it('a notice deleted in the database is not brought back by the file', async () => {
    writeFile([legacy('a')])
    await ensureLegacyImport()
    await applyNoticeOp({ kind: 'delete', noticeId: 'a' }, null)
    writeFile([legacy('a'), legacy('z')])
    restart()
    await ensureLegacyImport()
    expect((await readStatusNotices()).map((n) => n.id)).toEqual(['z'])
    expect(fakeDb.state.notices.find((n) => n.id === 'a')?.deletedAt).toBeInstanceOf(Date)
  })
})

describe('legacy import — failure', () => {
  it('a failure at the marker rolls everything back, and the public page keeps showing the file', async () => {
    writeFile([legacy('a'), legacy('b', { status: 'resolved', resolvedAt: T(5) })])
    fakeDb.failOn = (call) => (call === 'systemSettings.upsert' ? new Error('connection lost') : null)
    await expect(ensureLegacyImport()).rejects.toMatchObject(STORE_ERROR)
    expect(fakeDb.state.notices).toEqual([])
    expect(fakeDb.state.entries).toEqual([])
    expect(fakeDb.marker()).toBeNull()
    expect((await readStatusNotices()).map((n) => [n.id, n.status])).toEqual([['a', 'open'], ['b', 'resolved']])
    await expect(applyNoticeOp({ kind: 'delete', noticeId: 'a' }, null)).rejects.toMatchObject(STORE_ERROR)
  })

  it('is retried after 30 seconds, not before', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    writeFile([legacy('a')])
    fakeDb.failOn = () => Object.assign(new Error('missing table'), { code: 'P2021' })
    await expect(ensureLegacyImport()).rejects.toMatchObject(STORE_ERROR)
    fakeDb.failOn = null
    const attempts = fakeDb.calls.length
    vi.setSystemTime(Date.now() + 29_000)
    await expect(ensureLegacyImport()).rejects.toMatchObject(STORE_ERROR)
    expect(fakeDb.calls.length).toBe(attempts)
    vi.setSystemTime(Date.now() + 2_000)
    expect(await ensureLegacyImport()).toMatchObject({ notices: 1 })
    expect((await readStatusNotices()).map((n) => n.id)).toEqual(['a'])
  })

  it('a file that cannot be read at all (not "missing") is a failure, not an empty import', async () => {
    mkdirSync(file, { recursive: true }) // a folder where the file should be
    await expect(ensureLegacyImport()).rejects.toMatchObject(STORE_ERROR)
    expect(fakeDb.marker()).toBeNull()
  })

  it('at boot: waits no longer than the cap, never throws, and the import still finishes later', async () => {
    writeFile([legacy('a')])
    vi.useFakeTimers()
    let release: (value: null) => void = () => undefined
    const gate = new Promise((resolve) => { release = resolve })
    const original = fakeDb.client.systemSettings.findUnique
    vi.spyOn(fakeDb.client.systemSettings, 'findUnique').mockImplementationOnce(async (args) => {
      await gate
      return original(args)
    })
    let returned = false
    const boot = bootLegacyImport(10_000).then(() => { returned = true })
    await vi.advanceTimersByTimeAsync(9_000)
    expect(returned).toBe(false)
    await vi.advanceTimersByTimeAsync(1_500)
    await boot
    expect(returned).toBe(true)
    expect(fakeDb.marker()).toBeNull()
    release(null)
    await ensureLegacyImport()
    expect(fakeDb.marker()).toMatchObject({ notices: 1 })

    restart()
    fakeDb.failOn = () => new Error('database unreachable')
    await expect(bootLegacyImport(10_000)).resolves.toBeUndefined()
  })
})

describe('planLegacyImport — pure reading of the file bytes', () => {
  it('hashes the exact bytes and keeps the file order', () => {
    const bytes = Buffer.from(JSON.stringify([legacy('x'), legacy('y')]))
    const plan = planLegacyImport(bytes)
    expect(plan.sha).toBe(createHash('sha256').update(bytes).digest('hex'))
    expect(plan.notices.map((n) => n.id)).toEqual(['x', 'y'])
    expect(planLegacyImport(null)).toMatchObject({ sha: 'absent', notices: [], dropped: 0, unreadable: false })
  })
})
