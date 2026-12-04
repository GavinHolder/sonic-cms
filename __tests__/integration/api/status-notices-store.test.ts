import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'
import type { CreateNoticeInput, Notice } from '@/lib/status-notices'

// The real database store, on an in-memory stand-in for Prisma. The legacy file
// lives in a throwaway folder (the store works out its path from process.cwd()).
vi.mock('@/lib/prisma', async () => {
  const { fakeDb } = await import('../../helpers/fake-status-db')
  return { prisma: fakeDb.client, default: fakeDb.client }
})
vi.mock('@/lib/network-status-fetch', () => ({
  getKnownStatusServices: vi.fn(async () => ({ names: ['Core', 'Fibre'], complete: true })),
}))
vi.mock('@/lib/audit-log', () => ({ auditLog: vi.fn(async () => undefined) }))

import { fakeDb, resetNoticeMemory } from '../../helpers/fake-status-db'
import { applyNoticeOp, readStatusNotices } from '@/lib/status-notices-server'
import { noticeState } from '@/lib/status-notices-state'
import { ensureLegacyImport } from '@/lib/status-notices-import'
import { POST as createPOST } from '@/app/api/status-notices/route'
import { DELETE as noticeDELETE } from '@/app/api/status-notices/[id]/route'
import { PATCH as entryPATCH } from '@/app/api/status-notices/[id]/entries/[entryId]/route'

const STORE_ERROR = { name: 'NoticeStoreError', message: 'The updates could not be saved just now. Nothing was changed.' }
const INPUT: CreateNoticeInput = { category: 'outage', kind: 'full', services: ['Fibre'], area: '', text: 'Fibre is down.', scheduledStart: null, scheduledEnd: null }
const SAM = { ref: 'user:7', name: 'sam' }

let root: string

async function create(input: Partial<CreateNoticeInput> = {}, actor: typeof SAM | null = SAM): Promise<Notice> {
  const result = await applyNoticeOp({ kind: 'create', input: { ...INPUT, ...input } }, actor)
  if (!result.ok) throw new Error(result.message)
  return result.notice
}

function seedLegacyFile(bytes: string): void {
  mkdirSync(path.join(root, 'data'), { recursive: true })
  writeFileSync(path.join(root, 'data', 'status-notices.json'), bytes)
}

function request(method: string, body?: unknown): NextRequest {
  const token = generateAccessToken({ userId: 'user-1', email: 'test@example.com', username: 'testuser', role: UserRole.EDITOR })
  return new NextRequest('http://localhost/api/status-notices', {
    method,
    headers: { 'Content-Type': 'application/json', cookie: `access_token=${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'status-notices-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fakeDb.reset()
  resetNoticeMemory()
})

afterEach(async () => {
  await noticeState().saving // the last good copy is written to disk in the background
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('status notices store — every write is one transaction under one lock', () => {
  it('takes the advisory lock first, with the agreed limits, and never writes a file', async () => {
    await create()
    const write = fakeDb.transactions.at(-1)
    expect(write).toEqual({ maxWait: 2000, timeout: 5000 })
    const lock = fakeDb.raw.at(-1)
    expect(lock?.sql).toContain('pg_advisory_xact_lock')
    expect(typeof lock?.values[0]).toBe('bigint')
    // The lock is the first statement inside the write transaction.
    const start = fakeDb.calls.lastIndexOf('$transaction')
    expect(fakeDb.calls[start + 1]).toBe('$executeRaw')
    expect(readdirSync(root)).toEqual([])
  })

  it('a write that fails part-way leaves nothing behind and answers with the store error', async () => {
    const notice = await create()
    fakeDb.failOn = (call) => (call === 'statusNoticeEntry.create' ? new Error('connection lost') : null)
    await expect(applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Fixed.' }, SAM)).rejects.toMatchObject(STORE_ERROR)
    fakeDb.failOn = null
    expect(fakeDb.state.notices[0].status).toBe('open')
    expect(fakeDb.entriesOf(notice.id)).toHaveLength(1)
    expect((await readStatusNotices())[0].status).toBe('open')
  })

  it('a refused change writes nothing', async () => {
    await ensureLegacyImport()
    const before = fakeDb.calls.length
    expect(await applyNoticeOp({ kind: 'delete', noticeId: 'nope' }, SAM)).toEqual({ ok: false, code: 'NOT_FOUND', message: 'That update no longer exists.' })
    expect(fakeDb.calls.slice(before).filter((c) => /create|update|upsert/.test(c))).toEqual([])
    expect(fakeDb.state.notices).toEqual([])
  })
})

describe('status notices store — each operation persists exactly its own change', () => {
  it('create: one notice row and its first entry, both carrying who posted', async () => {
    const notice = await create()
    expect(fakeDb.state.notices).toHaveLength(1)
    expect(fakeDb.state.notices[0]).toMatchObject({ id: notice.id, status: 'open', authorRef: 'user:7', authorName: 'sam', deletedAt: null })
    expect(fakeDb.state.notices[0].createdAt).toEqual(new Date(notice.createdAt))
    expect(fakeDb.entriesOf(notice.id)).toMatchObject([{ id: notice.entries[0].id, seq: 0, text: 'Fibre is down.', closing: false, authorRef: 'user:7', authorName: 'sam' }])
    expect(await readStatusNotices()).toEqual([notice])
  })

  it('create with no known actor is stored as not recorded', async () => {
    const notice = await create({}, null)
    expect(fakeDb.state.notices[0]).toMatchObject({ authorRef: null, authorName: null })
    expect(fakeDb.entriesOf(notice.id)[0]).toMatchObject({ authorRef: null, authorName: null })
  })

  it('persist ignores the list: creating with 200 resolved notices deletes none of them', async () => {
    for (let i = 0; i < 200; i += 1) {
      const n = await create({ text: `Old ${i}` })
      await applyNoticeOp({ kind: 'close', noticeId: n.id, message: 'Done.' }, SAM)
    }
    const newest = await create({ text: 'New one' })
    expect(fakeDb.state.notices).toHaveLength(201)
    expect(fakeDb.state.notices.every((n) => n.deletedAt === null)).toBe(true)
    // The admin list still shows 200, the oldest resolved one left out, exactly as the file store did.
    resetNoticeMemory()
    const shown = await readStatusNotices()
    expect(shown).toHaveLength(200)
    expect(shown[0].id).toBe(newest.id)
    expect(shown.some((n) => n.entries[0].text === 'Old 0')).toBe(false)
  })

  it('create is refused at 200 open notices with the same message, and writes nothing', async () => {
    for (let i = 0; i < 200; i += 1) await create({ text: `Open ${i}` })
    const result = await applyNoticeOp({ kind: 'create', input: INPUT }, SAM)
    expect(result).toEqual({ ok: false, code: 'LIMIT', message: 'Too many open updates. Resolve some first.' })
    expect(fakeDb.state.notices).toHaveLength(200)
  })

  it('add_entry: one new entry row; the 30-entry limit still applies', async () => {
    const notice = await create()
    const added = await applyNoticeOp({ kind: 'add_entry', noticeId: notice.id, text: 'Engineers on site.' }, { ref: 'telegram:42', name: 'Jo' })
    expect(added.ok && added.notice.entries.map((e) => e.text)).toEqual(['Fibre is down.', 'Engineers on site.'])
    expect(fakeDb.entriesOf(notice.id)[1]).toMatchObject({ seq: 1, text: 'Engineers on site.', authorRef: 'telegram:42', authorName: 'Jo' })
    for (let i = 2; i < 30; i += 1) await applyNoticeOp({ kind: 'add_entry', noticeId: notice.id, text: `Update ${i}` }, SAM)
    const refused = await applyNoticeOp({ kind: 'add_entry', noticeId: notice.id, text: 'One too many' }, SAM)
    expect(refused).toEqual({ ok: false, code: 'LIMIT', message: 'An update can have at most 30 entries. Close it and post a new one.' })
    expect(fakeDb.entriesOf(notice.id)).toHaveLength(30)
    // Closing is still possible at the limit.
    expect((await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Fixed.' }, SAM)).ok).toBe(true)
  })

  it('edit_entry: the new text is shown and the prior text is kept as a revision', async () => {
    const notice = await create()
    const entryId = notice.entries[0].id
    const edited = await applyNoticeOp({ kind: 'edit_entry', noticeId: notice.id, entryId, text: 'Fibre is down in the north.' }, SAM)
    expect(edited.ok && edited.notice.entries[0]).toEqual({ id: entryId, text: 'Fibre is down in the north.', at: notice.entries[0].at })
    const row = fakeDb.entriesOf(notice.id)[0]
    expect(row.text).toBe('Fibre is down in the north.')
    expect(row.revisions).toMatchObject([{ text: 'Fibre is down.', authorRef: 'user:7', authorName: 'sam' }])
    await applyNoticeOp({ kind: 'edit_entry', noticeId: notice.id, entryId, text: 'Third wording.' }, null)
    expect((fakeDb.entriesOf(notice.id)[0].revisions as Array<{ text: string }>).map((r) => r.text)).toEqual(['Fibre is down.', 'Fibre is down in the north.'])
    expect(await applyNoticeOp({ kind: 'edit_entry', noticeId: notice.id, entryId: 'nope', text: 'x' }, SAM)).toMatchObject({ ok: false, code: 'NOT_FOUND' })
  })

  it('close and reopen: status and times follow; closing twice is refused', async () => {
    const notice = await create()
    const closed = await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Fixed.' }, SAM)
    if (!closed.ok) throw new Error('close failed')
    expect(closed.notice.status).toBe('resolved')
    expect(fakeDb.state.notices[0]).toMatchObject({ status: 'resolved', resolvedAt: new Date(closed.notice.resolvedAt as string) })
    expect(await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Again.' }, SAM)).toEqual({ ok: false, code: 'INVALID', message: 'This update is already closed.' })
    const reopened = await applyNoticeOp({ kind: 'reopen', noticeId: notice.id }, SAM)
    expect(reopened.ok && reopened.notice.status).toBe('open')
    expect(fakeDb.state.notices[0]).toMatchObject({ status: 'open', resolvedAt: null })
  })

  it('reopen → add → close three times keeps every closing row and shows one', async () => {
    const notice = await create()
    await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Closed 1.' }, SAM)
    for (const round of [2, 3]) {
      await applyNoticeOp({ kind: 'reopen', noticeId: notice.id }, SAM)
      await applyNoticeOp({ kind: 'add_entry', noticeId: notice.id, text: `Back again ${round}.` }, SAM)
      await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: `Closed ${round}.` }, SAM)
    }
    const rows = fakeDb.entriesOf(notice.id)
    expect(rows.filter((e) => e.closing)).toHaveLength(3)
    expect(rows.filter((e) => e.closing && e.supersededAt === null).map((e) => e.text)).toEqual(['Closed 3.'])
    expect(rows.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5])
    resetNoticeMemory()
    const shown = (await readStatusNotices())[0]
    expect(shown.entries.map((e) => e.text)).toEqual(['Fibre is down.', 'Back again 2.', 'Back again 3.', 'Closed 3.'])
    expect(shown.entries.filter((e) => e.closing)).toHaveLength(1)
  })

  it('schedule: only the times change', async () => {
    const notice = await create({ category: 'maintenance', kind: 'planned', scheduledStart: '2026-12-04T08:00:00.000Z', scheduledEnd: null })
    const result = await applyNoticeOp({ kind: 'schedule', noticeId: notice.id, start: '2026-12-04T09:00:00.000Z', end: '2026-12-04T11:00:00.000Z' }, SAM)
    expect(result.ok).toBe(true)
    expect(fakeDb.state.notices[0]).toMatchObject({ scheduledStart: new Date('2026-12-04T09:00:00.000Z'), scheduledEnd: new Date('2026-12-04T11:00:00.000Z'), status: 'open' })
    expect(fakeDb.entriesOf(notice.id)).toHaveLength(1)
  })

  it('delete is a soft delete: the row stays, the notice is gone everywhere, and later changes get NOT_FOUND', async () => {
    const notice = await create()
    const other = await create({ text: 'Another.' })
    const deleted = await applyNoticeOp({ kind: 'delete', noticeId: notice.id }, SAM)
    expect(deleted.ok && deleted.notice.id).toBe(notice.id)
    expect(fakeDb.state.notices).toHaveLength(2)
    expect(fakeDb.state.notices[0]).toMatchObject({ id: notice.id, deletedBy: 'user:7' })
    expect(fakeDb.state.notices[0].deletedAt).toBeInstanceOf(Date)
    expect(fakeDb.entriesOf(notice.id)).toHaveLength(1)
    expect((await readStatusNotices()).map((n) => n.id)).toEqual([other.id])
    resetNoticeMemory()
    expect((await readStatusNotices()).map((n) => n.id)).toEqual([other.id])
    const missing = { ok: false, code: 'NOT_FOUND', message: 'That update no longer exists.' }
    expect(await applyNoticeOp({ kind: 'add_entry', noticeId: notice.id, text: 'x' }, SAM)).toEqual(missing)
    expect(await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'x' }, SAM)).toEqual(missing)
    expect(await applyNoticeOp({ kind: 'delete', noticeId: notice.id }, SAM)).toEqual(missing)
  })

  it('newest first: the read order is the order of creation, whatever the clock says', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-03T10:00:00.000Z'))
      const a = await create({ text: 'A' })
      const b = await create({ text: 'B' })
      vi.setSystemTime(new Date('2026-12-03T09:00:00.000Z')) // the clock steps back
      const c = await create({ text: 'C' })
      expect(a.createdAt).toBe(b.createdAt)
      resetNoticeMemory()
      expect((await readStatusNotices()).map((n) => n.id)).toEqual([c.id, b.id, a.id])
    } finally {
      vi.useRealTimers()
    }
  })

  it('an id from the address is only ever a bound value', async () => {
    const hostile = `x'; DROP TABLE status_notices; --${'a'.repeat(10_000)}`
    expect(await applyNoticeOp({ kind: 'delete', noticeId: hostile }, SAM)).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(fakeDb.raw.every((r) => !r.sql.includes('DROP'))).toBe(true)
  })
})

describe('status notices store — before the legacy import has finished', () => {
  it('a write fails with the store error while the tables are missing; the file is untouched', async () => {
    const bytes = JSON.stringify([{ id: 'n1', category: 'outage', kind: 'full', services: ['Fibre'], entries: [{ id: 'e1', text: 'Down.', at: '2026-12-03T09:00:00.000Z' }], status: 'open', createdAt: '2026-12-03T09:00:00.000Z' }])
    seedLegacyFile(bytes)
    fakeDb.failOn = () => Object.assign(new Error('The table `public.status_notices` does not exist'), { code: 'P2021' })
    await expect(applyNoticeOp({ kind: 'create', input: INPUT }, SAM)).rejects.toMatchObject(STORE_ERROR)
    expect(readFileSync(path.join(root, 'data', 'status-notices.json'), 'utf-8')).toBe(bytes)
    expect(readdirSync(path.join(root, 'data'))).toEqual(['status-notices.json'])
  })

  it('through the route: 500 STORE_UNREADABLE with the plain message', async () => {
    fakeDb.failOn = () => new Error('database unreachable')
    const res = await createPOST(request('POST', { category: 'outage', kind: 'full', services: ['Fibre'], text: 'We are investigating.' }))
    expect(res.status).toBe(500)
    expect((await res.json()).error).toMatchObject({ code: 'STORE_UNREADABLE', message: STORE_ERROR.message })
  })
})

describe('status notices routes on the real store', () => {
  it('POST creates (201) and records the signed-in user as the author', async () => {
    const res = await createPOST(request('POST', { category: 'outage', kind: 'full', services: ['Fibre'], text: 'We are investigating.' }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(Object.keys(body.data)).toEqual(['id', 'category', 'kind', 'services', 'area', 'places', 'entries', 'status', 'createdAt', 'resolvedAt', 'scheduledStart', 'scheduledEnd'])
    expect(fakeDb.state.notices[0]).toMatchObject({ id: body.data.id, authorRef: 'user:user-1', authorName: 'testuser' })
  })

  it('PATCH entry and DELETE go through the store: revision kept, soft delete, 404 afterwards', async () => {
    const notice = await create()
    const entryId = notice.entries[0].id
    const edit = await entryPATCH(request('PATCH', { text: 'Corrected text.' }), { params: Promise.resolve({ id: notice.id, entryId }) })
    expect(edit.status).toBe(200)
    expect(fakeDb.entriesOf(notice.id)[0]).toMatchObject({ text: 'Corrected text.' })
    expect(fakeDb.entriesOf(notice.id)[0].revisions).toMatchObject([{ text: 'Fibre is down.', authorRef: 'user:user-1' }])

    const del = await noticeDELETE(request('DELETE'), { params: Promise.resolve({ id: notice.id }) })
    expect(del.status).toBe(200)
    expect((await del.json()).data.id).toBe(notice.id)
    expect(fakeDb.state.notices[0]).toMatchObject({ deletedBy: 'user:user-1' })
    const again = await noticeDELETE(request('DELETE'), { params: Promise.resolve({ id: notice.id }) })
    expect(again.status).toBe(404)
  })
})

describe('status notices store — the history search text follows every message', () => {
  const searchText = (id: string) => fakeDb.state.notices.find((n) => n.id === id)?.searchText

  it('is stored with a new notice and rewritten when a message is added, corrected or the notice is closed', async () => {
    const notice = await create({ area: 'Harbour Road', text: 'Cable damaged.' })
    expect(searchText(notice.id)).toBe('harbour road harbour road fibre outage full outage cable damaged.')

    await applyNoticeOp({ kind: 'add_entry', noticeId: notice.id, text: 'Splicing now.' }, SAM)
    expect(searchText(notice.id)).toContain('cable damaged. splicing now.')

    const entryId = fakeDb.entriesOf(notice.id)[1].id as string
    await applyNoticeOp({ kind: 'edit_entry', noticeId: notice.id, entryId, text: 'Splicing started.' }, SAM)
    expect(searchText(notice.id)).toContain('splicing started.')
    expect(searchText(notice.id)).not.toContain('splicing now.')

    await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'All restored.' }, SAM)
    expect(searchText(notice.id)).toContain('all restored.')
  })

  it('is left alone by a change that touches no message, and by a refused change', async () => {
    const notice = await create()
    const before = searchText(notice.id)
    await applyNoticeOp({ kind: 'delete', noticeId: notice.id }, SAM)
    expect(searchText(notice.id)).toBe(before)
    const refused = await applyNoticeOp({ kind: 'add_entry', noticeId: notice.id, text: 'Too late.' }, SAM)
    expect(refused.ok).toBe(false)
    expect(searchText(notice.id)).toBe(before)
  })
})
