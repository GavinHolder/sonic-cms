/**
 * Real-database checks for photos on status messages: what a stand-in for Prisma cannot prove.
 *  - the migration can be applied twice, and leaves exactly what prisma/schema.prisma describes;
 *  - two messages claiming the same photo at once: exactly one wins (the lock + the conditional UPDATE);
 *  - the unique place of a photo on a message survives a reorder; a message with photos cannot be deleted;
 *  - the clean-up's UPDATE expires only photos never posted and older than 24 hours;
 *  - the "is this photo public" filter is a real relation filter.
 *
 * Runs ONLY against a localhost DATABASE_URL whose database name contains "scratch" (it changes
 * the schema and expires rows), and removes the rows it makes. Skips otherwise:
 *   DATABASE_URL=postgresql://USER:PASS@localhost:5432/status_media_scratch npx vitest run __tests__/integration/status-notices-media-realdb.test.ts
 * (create the database and `npx prisma db push` the schema into it first).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs'
import os from 'os'
import path from 'path'
import { randomUUID } from 'crypto'
import { PrismaClient } from '@prisma/client'
import type { CreateNoticeInput, Notice } from '@/lib/status-notices'

vi.mock('@/lib/status-notices-import', () => ({ ensureLegacyImport: vi.fn(async () => ({ sha: 'test' })) }))

import { applyNoticeOp } from '@/lib/status-notices-server'
import { noticeState } from '@/lib/status-notices-state'
import { isLiveNoticeMedia, resetLiveMedia } from '@/lib/status-notices-media-live'
import { mediaFilePath, sweepNoticeMedia } from '@/lib/status-notices-media-store'

const MIGRATION = path.join('prisma', 'migrations', '20261205000000_status_notice_media', 'migration.sql')

function scratchUrl(): string | null {
  const url = process.env.DATABASE_URL ?? ''
  try {
    const parsed = new URL(url)
    const local = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
    return local && parsed.pathname.includes('scratch') ? url : null
  } catch { return null }
}

const url = scratchUrl()
let db: PrismaClient | null = null
let ready = false
let root = ''
const userId = randomUUID()
const ACTOR = { ref: `user:${userId}`, name: 'media-realdb-test' }
const OTHER = { ref: `user:${randomUUID()}`, name: 'someone-else' }
const INPUT: CreateNoticeInput = { category: 'outage', kind: 'full', services: ['Fibre'], area: 'media-realdb-test', text: 'Fibre is down.', scheduledStart: null, scheduledEnd: null }
const HOUR = 60 * 60 * 1000
const notices: string[] = []
const photos: string[] = []

async function pending(over: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID()
  await db!.statusNoticeMedia.create({ data: { id, state: 'ready', bytes: 100, width: 800, height: 600, sha256: 'x'.repeat(64), uploadedByRef: ACTOR.ref, uploadedByName: ACTOR.name, ...over } })
  photos.push(id)
  return id
}

async function create(mediaIds?: string[]): Promise<Notice> {
  const result = await applyNoticeOp({ kind: 'create', input: INPUT, ...(mediaIds ? { mediaIds } : {}) }, ACTOR)
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
  notices.push(result.notice.id)
  return result.notice
}

beforeAll(async () => {
  if (!url) { console.warn('[status-notices-media-realdb] SKIPPED: DATABASE_URL is not a localhost database with "scratch" in its name'); return }
  try {
    db = new PrismaClient({ datasources: { db: { url } } })
    await db.statusNoticeMedia.count()
    await db.user.create({ data: { id: userId, email: `${userId}@example.com`, username: `media-test-${userId}`, passwordHash: 'x', role: 'EDITOR', isActive: true } })
    root = mkdtempSync(path.join(os.tmpdir(), 'notice-media-realdb-'))
    vi.stubEnv('NOTICE_MEDIA_DIR', path.join(root, 'media'))
    vi.spyOn(process, 'cwd').mockReturnValue(root) // the last good copy is written under cwd/data
    ready = true
  } catch (e) {
    console.warn('[status-notices-media-realdb] SKIPPED: the scratch database is not reachable or has no status_notice_media table:', (e as Error).message.split('\n').pop())
  }
})

afterAll(async () => {
  await noticeState().saving
  if (db && ready) {
    await db.statusNoticeMedia.deleteMany({ where: { id: { in: photos } } }).catch(() => undefined)
    await db.statusNoticeEntry.deleteMany({ where: { noticeId: { in: notices } } }).catch(() => undefined)
    await db.statusNotice.deleteMany({ where: { id: { in: notices } } }).catch(() => undefined)
    await db.user.deleteMany({ where: { id: userId } }).catch(() => undefined)
  }
  await db?.$disconnect()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  if (root) rmSync(root, { recursive: true, force: true })
})

describe('photos on status messages, on a real database', () => {
  it('test_migration_idempotent and test_migrations_match_schema: applying it twice changes nothing, and nothing differs from the schema', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const prisma = path.join('node_modules', 'prisma', 'build', 'index.js')
    const run = (args: string[]) => execFileSync(process.execPath, [prisma, ...args], { cwd: process.env.INIT_CWD ?? path.resolve(__dirname, '..', '..'), encoding: 'utf8', stdio: 'pipe' })
    const repo = path.resolve(__dirname, '..', '..')
    for (let i = 0; i < 2; i += 1) run(['db', 'execute', '--url', url!, '--file', path.join(repo, MIGRATION)])
    // Exit code 0 = no difference (2 = differences, which throws here).
    const diff = run(['migrate', 'diff', '--from-url', url!, '--to-schema-datamodel', path.join(repo, 'prisma', 'schema.prisma'), '--exit-code'])
    expect(diff).toContain('No difference detected')
    const sql = readFileSync(path.join(repo, MIGRATION), 'utf8')
    expect(sql).not.toMatch(/\bDROP\b|\bALTER TABLE (?!"status_notice_media")|\bDELETE FROM\b|\bTRUNCATE\b|\bUPDATE "/i) // additive only
  }, 120_000)

  it('test_concurrent_claim_one_wins (I8): two messages asking for the same photo at the same moment', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const photo = await pending()
    const results = await Promise.all([1, 2, 3].map(() => applyNoticeOp({ kind: 'create', input: INPUT, mediaIds: [photo] }, ACTOR)))
    for (const result of results) if (result.ok) notices.push(result.notice.id)
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    for (const lost of results.filter((r) => !r.ok)) expect(lost).toMatchObject({ code: 'MEDIA_NOT_ALLOWED' })
    const row = await db.statusNoticeMedia.findUniqueOrThrow({ where: { id: photo } })
    expect(row.noticeId).toBe(results.find((r) => r.ok && r.notice)?.ok ? (results.find((r) => r.ok) as { notice: Notice }).notice.id : null)
    expect([row.position, row.attachedByRef, row.entryId === null]).toEqual([0, ACTOR.ref, false])
    // The losers left nothing behind.
    expect(await db.statusNotice.count({ where: { area: 'media-realdb-test', id: { notIn: notices } } })).toBe(0)
  })

  it('the claim is refused for someone else\'s photo, a stale one and an expired one, and writes nothing', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const before = await db.statusNotice.count()
    for (const over of [{ uploadedByRef: OTHER.ref }, { createdAt: new Date(Date.now() - 23 * HOUR - 60_000) }, { expiredAt: new Date() }, { state: 'processing' }]) {
      const photo = await pending(over)
      const result = await applyNoticeOp({ kind: 'create', input: INPUT, mediaIds: [photo] }, ACTOR)
      expect(result, JSON.stringify(over)).toMatchObject({ ok: false, code: 'INVALID' })
      expect((await db.statusNoticeMedia.findUniqueOrThrow({ where: { id: photo } })).noticeId).toBeNull()
    }
    expect(await db.statusNotice.count()).toBe(before)
  })

  it('reorder, replace and remove on the real unique index (I7); a detached photo is never claimed again', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const [a, b, c] = [await pending(), await pending(), await pending()]
    const notice = await create([a, b])
    const entryId = notice.entries[0].id
    const edit = (mediaIds: string[]) => applyNoticeOp({ kind: 'edit_entry', noticeId: notice.id, entryId, text: INPUT.text, mediaIds }, ACTOR)
    const order = async () => (await db!.statusNoticeMedia.findMany({ where: { noticeId: notice.id, detachedAt: null }, orderBy: { position: 'asc' } })).map((m) => [m.id, m.position])
    expect((await edit([b, a])).ok).toBe(true)
    expect(await order()).toEqual([[b, 0], [a, 1]])
    expect((await edit([c, b])).ok).toBe(true)
    expect(await order()).toEqual([[c, 0], [b, 1]])
    const detached = await db.statusNoticeMedia.findUniqueOrThrow({ where: { id: a } })
    expect([detached.position, detached.noticeId, detached.detachedByRef, detached.detachedAt !== null]).toEqual([null, notice.id, ACTOR.ref, true])
    expect(await edit([c, b, a])).toMatchObject({ ok: false, code: 'INVALID' })
    const revisions = (await db.statusNoticeEntry.findUniqueOrThrow({ where: { noticeId_id: { noticeId: notice.id, id: entryId } } })).revisions
    expect(revisions).toEqual([expect.objectContaining({ priorMediaIds: [a, b] }), expect.objectContaining({ priorMediaIds: [b, a] })])
    // ON DELETE RESTRICT: a message that has (or had) photos cannot be deleted from under them.
    await expect(db.statusNoticeEntry.delete({ where: { noticeId_id: { noticeId: notice.id, id: entryId } } })).rejects.toThrow()
  })

  it('the "is it public" filter on real rows: posted yes; removed notice, detached, pending no', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const [posted, removed, waiting] = [await pending(), await pending(), await pending()]
    const kept = await create([posted])
    const gone = await create([removed])
    expect((await applyNoticeOp({ kind: 'delete', noticeId: gone.id }, ACTOR)).ok).toBe(true)
    resetLiveMedia() // ask the database, not the memory of this process
    expect(await isLiveNoticeMedia(posted)).toBe(true)
    expect(await isLiveNoticeMedia(removed)).toBe(false)
    expect(await isLiveNoticeMedia(waiting)).toBe(false)
    expect((await applyNoticeOp({ kind: 'edit_entry', noticeId: kept.id, entryId: kept.entries[0].id, text: INPUT.text, mediaIds: [] }, ACTOR)).ok).toBe(true)
    resetLiveMedia()
    expect(await isLiveNoticeMedia(posted)).toBe(false)
  })

  it('test_orphan_sweep on the real UPDATE: only photos never posted and older than 24 hours, and only their files', async (ctx) => {
    if (!ready || !db) return ctx.skip()
    const old = new Date(Date.now() - 25 * HOUR)
    const [orphan, fresh, postedOld] = [await pending({ createdAt: old }), await pending(), await pending()]
    await create([postedOld])
    await db.statusNoticeMedia.update({ where: { id: postedOld }, data: { createdAt: old } })
    for (const id of [orphan, fresh, postedOld]) {
      const file = mediaFilePath(id, 'full')
      execFileSync(process.execPath, ['-e', 'require("fs").mkdirSync(process.argv[1],{recursive:true})', path.dirname(file)])
      writeFileSync(file, 'x')
    }
    const result = await sweepNoticeMedia()
    expect(result.expired).toBeGreaterThanOrEqual(1)
    const rows = await db.statusNoticeMedia.findMany({ where: { id: { in: [orphan, fresh, postedOld] } } })
    const expired = Object.fromEntries(rows.map((r) => [r.id, r.expiredAt !== null]))
    expect(expired).toEqual({ [orphan]: true, [fresh]: false, [postedOld]: false })
    expect([orphan, fresh, postedOld].map((id) => existsSync(mediaFilePath(id, 'full')))).toEqual([false, true, true])
    expect((await sweepNoticeMedia()).expired).toBe(0)
    // And an expired photo cannot be claimed (the two UPDATEs exclude each other).
    expect(await applyNoticeOp({ kind: 'create', input: INPUT, mediaIds: [orphan] }, ACTOR)).toMatchObject({ ok: false })
  })
})
