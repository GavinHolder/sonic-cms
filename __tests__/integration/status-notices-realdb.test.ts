/**
 * Real-database checks for the status notices store: what a stand-in for Prisma cannot prove.
 *  - two writers at once are kept apart by the advisory lock;
 *  - scripts/status-notices-export.sql writes exactly what legacyExport writes, for the notices the app reads;
 *  - a read is one repeatable-read transaction, and its result is saved as the last good copy.
 * Runs ONLY against a localhost DATABASE_URL that already has the status_notices tables, and
 * creates + removes its own rows. Skips (with a clear message) otherwise. Never targets a
 * non-localhost database, and never runs the legacy import (it is stubbed).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'fs'
import os from 'os'
import path from 'path'
import { PrismaClient } from '@prisma/client'
import type { CreateNoticeInput, Notice } from '@/lib/status-notices'

vi.mock('@/lib/status-notices-import', () => ({ ensureLegacyImport: vi.fn(async () => ({ sha: 'test' })) }))

import { applyNoticeOp, readStatusNotices } from '@/lib/status-notices-server'
import { noticeState } from '@/lib/status-notices-state'
import { legacyExport } from '@/lib/status-notices-rows'

function localUrl(): string | null {
  let url = process.env.DATABASE_URL ?? ''
  if (!url && existsSync('.env')) {
    const m = readFileSync('.env', 'utf8').match(/^DATABASE_URL="?([^"\r\n]+)"?/m)
    url = m?.[1] ?? ''
  }
  try {
    const h = new URL(url).hostname
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' ? url : null
  } catch { return null }
}

const url = localUrl()
let db: PrismaClient | null = null
let ready = false
const made: string[] = []
const INPUT: CreateNoticeInput = { category: 'outage', kind: 'full', services: ['Fibre'], area: 'realdb-test', text: 'Fibre is down.', scheduledStart: null, scheduledEnd: null }
const ACTOR = { ref: 'user:realdb-test', name: 'realdb-test' }

async function create(text = INPUT.text): Promise<Notice> {
  const result = await applyNoticeOp({ kind: 'create', input: { ...INPUT, text } }, ACTOR)
  if (!result.ok) throw new Error(result.message)
  made.push(result.notice.id)
  return result.notice
}

beforeAll(async () => {
  if (!url) { console.warn('[status-notices-realdb] SKIPPED: no localhost DATABASE_URL'); return }
  try {
    db = new PrismaClient({ datasources: { db: { url } } })
    await db.statusNotice.count()
    await db.statusNoticeEntry.count()
    await db.statusNoticeMedia.count() // the store reads photos with every notice: without the table it cannot run
    ready = true
  } catch (e) {
    console.warn('[status-notices-realdb] SKIPPED: local DB unavailable or the status_notices tables are missing:', (e as Error).message.split('\n').pop())
  }
})

afterAll(async () => {
  if (db && made.length > 0) {
    await db.statusNoticeEntry.deleteMany({ where: { noticeId: { in: made } } }).catch(() => undefined)
    await db.statusNotice.deleteMany({ where: { id: { in: made } } }).catch(() => undefined)
  }
  await db?.$disconnect()
})

describe('status notices store on a real database', () => {
  it('an update racing a resolve: one order or the other, never a mix', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const notice = await create()
    const [added, closed] = await Promise.all([
      applyNoticeOp({ kind: 'add_entry', noticeId: notice.id, text: 'Engineers on site.' }, ACTOR),
      applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Fixed.' }, ACTOR),
    ])
    expect(closed.ok).toBe(true)
    if (!added.ok) expect(added.message).toBe('This update is closed. Reopen it to add an update.')
    const rows = await db.statusNoticeEntry.findMany({ where: { noticeId: notice.id }, orderBy: { seq: 'asc' } })
    expect(rows.map((r) => r.seq)).toEqual(rows.map((_, i) => i))
    expect(rows.at(-1)).toMatchObject({ text: 'Fixed.', closing: true, supersededAt: null })
    expect(rows).toHaveLength(added.ok ? 3 : 2)
  })

  it('two creates at once both land, each with its own place in the order', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const [a, b] = await Promise.all([create('A'), create('B')])
    const rows = await db.statusNotice.findMany({ where: { id: { in: [a.id, b.id] } } })
    expect(rows).toHaveLength(2)
    expect(rows[0].ord).not.toBe(rows[1].ord)
  })

  it('reopen and close again keeps the replaced closing message as a record', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const notice = await create()
    await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Closed 1.' }, ACTOR)
    await applyNoticeOp({ kind: 'reopen', noticeId: notice.id }, ACTOR)
    const again = await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Closed 2.' }, ACTOR)
    expect(again.ok && again.notice.entries.map((e) => e.text)).toEqual(['Fibre is down.', 'Closed 2.'])
    const rows = await db.statusNoticeEntry.findMany({ where: { noticeId: notice.id, closing: true }, orderBy: { seq: 'asc' } })
    expect(rows.map((r) => [r.text, r.supersededAt === null])).toEqual([['Closed 1.', false], ['Closed 2.', true]])
  })

  it('the SQL export writes exactly what legacyExport writes, and leaves deleted notices out', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const kept = await create('Line one\nline two "quoted".')
    await applyNoticeOp({ kind: 'add_entry', noticeId: kept.id, text: 'An update.' }, ACTOR)
    await applyNoticeOp({ kind: 'close', noticeId: kept.id, message: 'Closed 1.' }, ACTOR)
    await applyNoticeOp({ kind: 'reopen', noticeId: kept.id }, ACTOR)
    await applyNoticeOp({ kind: 'close', noticeId: kept.id, message: 'Closed 2.' }, ACTOR)
    const gone = await create('Deleted.')
    await applyNoticeOp({ kind: 'delete', noticeId: gone.id }, ACTOR)

    const sql = readFileSync('scripts/status-notices-export.sql', 'utf8')
    const [{ notices }] = await db.$queryRawUnsafe<Array<{ notices: Array<{ id: string }> }>>(sql)
    const mine = notices.filter((n) => made.includes(n.id))
    const rows = await db.statusNotice.findMany({ where: { id: { in: made }, deletedAt: null }, include: { entries: true }, orderBy: { ord: 'desc' } })
    expect(mine.map((n) => n.id)).not.toContain(gone.id)
    expect(JSON.stringify(mine)).toBe(JSON.stringify(legacyExport(rows)))
  })

  it('a read is one snapshot of the open and the resolved notices, and is saved as the last good copy', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const open = await create('Open.')
    const closed = await create('Closed.')
    await applyNoticeOp({ kind: 'close', noticeId: closed.id, message: 'Fixed.' }, ACTOR)
    // The last good copy is written under the working directory: keep it out of the project.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'status-notices-realdb-'))
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    try {
      noticeState().markerSeen = true // the import is stubbed here
      const shown = await readStatusNotices()
      const mine = shown.filter((n) => n.id === open.id || n.id === closed.id)
      expect(mine.map((n) => [n.id, n.status])).toEqual([[closed.id, 'resolved'], [open.id, 'open']])
      expect(mine[0].entries.map((e) => e.text)).toEqual(['Closed.', 'Fixed.'])
      await noticeState().saving
      const onDisk = JSON.parse(readFileSync(path.join(dir, 'data', 'status-notices.lastgood.json'), 'utf8'))
      expect(onDisk).toEqual(JSON.parse(JSON.stringify(shown)))
    } finally {
      await noticeState().saving
      delete (globalThis as { __statusNotices?: unknown }).__statusNotices
      cwd.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the SQL export stops at the newest 200 resolved notices, and keeps every open one', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const open = await create('Open, and older than every resolved one.')
    const resolved: Notice[] = []
    for (let i = 0; i < 201; i += 1) {
      const notice = await create(`Resolved ${i}`)
      resolved.push(notice)
      // Resolved as it goes: no more than 200 notices may be open at once.
      await db.statusNotice.update({ where: { id: notice.id }, data: { status: 'resolved', resolvedAt: new Date() } })
    }

    const sql = readFileSync('scripts/status-notices-export.sql', 'utf8')
    const [{ notices }] = await db.$queryRawUnsafe<Array<{ notices: Array<{ id: string; status: string }> }>>(sql)
    const ids = notices.map((n) => n.id)
    expect(notices.filter((n) => n.status === 'resolved')).toHaveLength(200)
    expect(ids).toContain(open.id)
    expect(ids).toContain(resolved[200].id) // the newest
    expect(ids).toContain(resolved[1].id)
    expect(ids).not.toContain(resolved[0].id) // the 201st newest
    // Newest first throughout.
    const here = new Set([open.id, ...resolved.map((n) => n.id)])
    const mine = ids.filter((id) => here.has(id))
    expect(mine).toHaveLength(201)
    expect(mine.slice(0, 2)).toEqual([resolved[200].id, resolved[199].id])
    expect(mine.at(-1)).toBe(open.id)
  }, 60_000)
})
