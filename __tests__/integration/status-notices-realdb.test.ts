/**
 * Real-database checks for the status notices store: what a stand-in for Prisma cannot prove.
 *  - two writers at once are kept apart by the advisory lock;
 *  - scripts/status-notices-export.sql writes exactly what legacyExport writes.
 * Runs ONLY against a localhost DATABASE_URL that already has the status_notices tables, and
 * creates + removes its own rows. Skips (with a clear message) otherwise. Never targets a
 * non-localhost database, and never runs the legacy import (it is stubbed).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { readFileSync, existsSync } from 'fs'
import { PrismaClient } from '@prisma/client'
import type { CreateNoticeInput, Notice } from '@/lib/status-notices'

vi.mock('@/lib/status-notices-import', () => ({ ensureLegacyImport: vi.fn(async () => ({ sha: 'test' })) }))

import { applyNoticeOp } from '@/lib/status-notices-server'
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
})
