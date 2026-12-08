/**
 * Golden byte-identity check for everything that reads status notices.
 *
 * The files in __tests__/fixtures/status-notices-golden/ were captured from the code as it
 * was BEFORE photo attachments existed (v1.87.2). A notice without photos must keep
 * producing exactly those bytes, for every consumer:
 *   1. GET /api/public/network-status?detail=1   (the public status page)
 *   2. GET /api/public/network-status/resolved   (the public "Resolved" list)
 *   3. GET /api/status-notices/history           (the admin history)
 *   4. the website notice bar (the slim status answer and buildBanner)
 *   5. the Telegram bot's messages
 *   6. GET /api/status-notices/[id] reads (the admin timeline of one notice)
 *   7. the answers to POST create, POST add update and PATCH edit (ids made by the server are
 *      written as <id>, because they differ on every run)
 * plus the admin list, the legacy export and the last good copy on disk.
 *
 * To re-capture (only when an intended change to one of these outputs is agreed):
 *   UPDATE_NOTICE_GOLDEN=1 npx vitest run __tests__/integration/api/status-notices-golden.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'

vi.mock('@/lib/prisma', async () => {
  const { fakeDb } = await import('../../helpers/fake-status-db')
  return { prisma: fakeDb.client, default: fakeDb.client }
})
const config = vi.hoisted(() => ({
  value: { statusEnabled: true, statusPublicHistoryEnabled: true, statusFeedUrl: '', statusExtraServices: ['Voice'], statusTimezone: 'Africa/Johannesburg', noticeShowOutages: true, noticeShowMaintenanceInProgress: true, noticeShowMaintenanceUpcoming: true } as Record<string, unknown>,
}))
vi.mock('@/lib/navbar-config-server', () => ({
  readNavbarConfig: vi.fn(async () => config.value),
  writeNavbarConfig: vi.fn(),
}))
vi.mock('@/lib/status-notices-import', () => ({ ensureLegacyImport: vi.fn(async () => ({ sha: 'golden' })) }))
vi.mock('@/lib/audit-log', () => ({ auditLog: vi.fn(async () => undefined) }))

import { fakeDb, resetNoticeMemory } from '../../helpers/fake-status-db'
import { GET as statusGET } from '@/app/api/public/network-status/route'
import { GET as resolvedGET } from '@/app/api/public/network-status/resolved/route'
import { GET as historyGET } from '@/app/api/status-notices/history/route'
import { GET as listGET, POST as createPOST } from '@/app/api/status-notices/route'
import { POST as entryPOST } from '@/app/api/status-notices/[id]/entries/route'
import { PATCH as entryPATCH } from '@/app/api/status-notices/[id]/entries/[entryId]/route'
import { readNoticeTimeline } from '@/lib/status-history-server'
import { readStatusNotices } from '@/lib/status-notices-server'
import { noticeState } from '@/lib/status-notices-state'
import { legacyExport, type NoticeRow } from '@/lib/status-notices-rows'
import { buildBanner, readSiteNoticeSettings } from '@/lib/site-notices'
import { converse, type ConversationDeps, type Reply, type Session } from '@/lib/telegram/conversation'

const GOLDEN_DIR = path.join(__dirname, '..', '..', 'fixtures', 'status-notices-golden')
const NOW = new Date('2026-12-04T10:00:00.000Z')
const HOUR = 60 * 60 * 1000
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR)

let root: string

/** Compare with the stored bytes, or store them when UPDATE_NOTICE_GOLDEN=1. */
function golden(name: string, actual: string): void {
  const file = path.join(GOLDEN_DIR, name)
  if (process.env.UPDATE_NOTICE_GOLDEN === '1') {
    mkdirSync(GOLDEN_DIR, { recursive: true })
    writeFileSync(file, actual, 'utf8')
    return
  }
  expect(existsSync(file), `missing golden file ${name}`).toBe(true)
  expect(actual).toBe(readFileSync(file, 'utf8'))
}

interface SeedEntry { id: string; text: string; hoursAgo: number; closing?: boolean; supersededHoursAgo?: number; revisions?: unknown[] }

async function seed(id: string, over: Record<string, unknown>, entries: SeedEntry[]): Promise<void> {
  await fakeDb.client.statusNotice.create({
    data: {
      id, category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] }, status: 'open',
      createdAt: at(entries[0].hoursAgo), resolvedAt: null, scheduledStart: null, scheduledEnd: null,
      authorRef: 'user:7', authorName: 'sam-the-author', searchText: `golden ${id}`, ...over,
    },
  })
  for (const [seq, entry] of entries.entries()) {
    await fakeDb.client.statusNoticeEntry.create({
      data: {
        noticeId: id, id: entry.id, seq, text: entry.text, at: at(entry.hoursAgo), closing: entry.closing === true,
        supersededAt: entry.supersededHoursAgo === undefined ? null : at(entry.supersededHoursAgo),
        revisions: entry.revisions ?? [], authorRef: 'user:7', authorName: 'sam-the-author',
      },
    })
  }
}

/** A fixed set of notices covering every shape: threads, edits, a replaced closing message, places, maintenance, a removed one. */
async function seedAll(): Promise<void> {
  await seed('g-resolved-old', { status: 'resolved', resolvedAt: at(70), services: ['Voice'] }, [
    { id: 'e0', text: 'Voice calls are failing.', hoursAgo: 80 },
    { id: 'e1', text: 'Closed too early.', hoursAgo: 76, closing: true, supersededHoursAgo: 74 },
    { id: 'e2', text: 'Carrier is investigating.\nNext update at 14:00.', hoursAgo: 73 },
    { id: 'e3', text: 'This issue has been resolved. Services are back to normal.', hoursAgo: 70, closing: true },
  ])
  await seed('g-deleted', { deletedAt: at(20), deletedBy: 'user:7', area: 'Posted by mistake' }, [
    { id: 'e0', text: 'This notice was removed.', hoursAgo: 30 },
  ])
  await seed('g-info', { category: 'info', kind: null, services: ['General'], area: 'Head office' }, [
    { id: 'e0', text: 'Our office is closed on 16 December.', hoursAgo: 26 },
  ])
  await seed('g-maintenance', {
    category: 'maintenance', kind: 'planned', services: ['Fibre', 'Wireless'],
    scheduledStart: new Date(NOW.getTime() + 20 * HOUR), scheduledEnd: new Date(NOW.getTime() + 24 * HOUR),
    places: { fibre: [{ id: 'area-1', name: 'Northfield' }], towers: [{ id: 'tower-9', name: 'Hilltop tower' }] },
  }, [
    { id: 'e0', text: 'We are replacing a core switch.', hoursAgo: 12 },
  ])
  await seed('g-resolved-new', { status: 'resolved', resolvedAt: at(5), kind: 'partial', area: 'Riverside "East"' }, [
    { id: 'e0', text: 'Some fibre customers are offline.', hoursAgo: 9 },
    { id: 'e1', text: 'Fixed.', hoursAgo: 5, closing: true },
  ])
  await seed('g-open', { places: { fibre: [{ id: 'area-2', name: 'Southgate' }], towers: [] } }, [
    { id: 'e0', text: 'Fibre is down in Southgate.', hoursAgo: 3, revisions: [{ text: 'Fibre is donw.', at: at(2.5).toISOString(), authorRef: 'user:7', authorName: 'sam-the-author' }] },
    { id: 'e1', text: 'Engineers are on site.', hoursAgo: 2 },
    { id: 'e2', text: 'A cable was cut. Splicing has started.', hoursAgo: 1 },
  ])
}

function req(url: string, role?: UserRole): NextRequest {
  const cookie = role ? `access_token=${generateAccessToken({ userId: 'user-1', email: 'test@example.com', username: 'testuser', role })}` : null
  return new NextRequest(`http://localhost${url}`, { headers: cookie ? { cookie } : {} })
}

/** The Telegram conversation over the real store reads; writes are never reached here. */
function telegramDeps(): ConversationDeps {
  let seq = 0
  const refuse = async () => ({ ok: false as const, message: 'not used' })
  return {
    now: () => NOW.getTime(),
    timezone: 'Africa/Johannesburg',
    newToken: () => `t${++seq}`,
    readNotices: () => readStatusNotices(),
    knownServices: async () => ['Fibre', 'Wireless', 'Voice'],
    coverageAreas: async () => ({ fibre: [], towers: [], coverageEnabled: true }),
    checkMessage: (text) => ({ ok: true, text }),
    createNotice: refuse,
    addEntry: refuse,
    closeNotice: refuse,
    setSchedule: refuse,
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  root = mkdtempSync(path.join(os.tmpdir(), 'status-notices-golden-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  fakeDb.reset()
  resetNoticeMemory()
  noticeState().markerSeen = true // the import is stubbed here
  await seedAll()
})

afterEach(async () => {
  await noticeState().saving
  vi.restoreAllMocks()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

describe('test_golden_payloads_unchanged_without_media — notices without photos read exactly as before', () => {
  it('1. the public status page answer (detail)', async () => {
    golden('public-status-detail.json', await (await statusGET(req('/api/public/network-status?detail=1'))).text())
  })

  it('2. the public resolved list', async () => {
    golden('public-resolved.json', await (await resolvedGET(req('/api/public/network-status/resolved'))).text())
  })

  it('3. the admin history and the admin list', async () => {
    golden('admin-history.json', await (await historyGET(req('/api/status-notices/history', UserRole.EDITOR))).text())
    golden('admin-list.json', await (await listGET(req('/api/status-notices', UserRole.EDITOR))).text())
  })

  it('4. the website notice bar', async () => {
    golden('public-status-slim.json', await (await statusGET(req('/api/public/network-status'))).text())
    const banner = buildBanner(await readStatusNotices(), readSiteNoticeSettings(config.value), NOW.toISOString())
    golden('site-notice-bar.json', JSON.stringify(banner))
  })

  it('5. the Telegram bot messages', async () => {
    const deps = telegramDeps()
    const replies: Reply[][] = []
    let session: Session | undefined
    const step = async (event: Parameters<typeof converse>[1]) => {
      const result = await converse(session, event, deps)
      session = result.session
      replies.push(result.replies)
      return result.replies
    }
    const list = await step({ kind: 'text', text: '/status' })
    // Open every notice on the list, one after the other.
    const buttons = (list[list.length - 1].keyboard ?? []).flat().filter((b) => !['➕ New issue', 'Refresh'].includes(b.text))
    expect(buttons.length).toBeGreaterThan(0)
    for (const button of buttons) {
      await step({ kind: 'button', token: button.callback_data })
      await step({ kind: 'text', text: '/status' })
    }
    golden('telegram-replies.json', JSON.stringify(replies))
  })

  it('6. the admin timeline of one notice', async () => {
    const timelines = [await readNoticeTimeline('g-open'), await readNoticeTimeline('g-resolved-old'), await readNoticeTimeline('g-deleted'), await readNoticeTimeline('nope')]
    golden('admin-timeline.json', JSON.stringify(timelines))
  })

  it('7. the answers to a write: create, add an update, correct a message', async () => {
    const write = (method: string, body: unknown) =>
      new NextRequest('http://localhost/api/status-notices', {
        method,
        headers: { 'Content-Type': 'application/json', cookie: `access_token=${generateAccessToken({ userId: 'user-1', email: 'test@example.com', username: 'testuser', role: UserRole.EDITOR })}` },
        body: JSON.stringify(body),
      })
    // Ids the server makes are random: written as <id>. Everything else, key order included, is compared as it is.
    const answer = async (response: Response) => `${response.status} ${(await response.text()).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')}`
    const created = await createPOST(write('POST', { category: 'outage', kind: 'partial', services: ['Voice'], area: 'East side', text: 'Some calls are failing.', scheduledStart: null, scheduledEnd: null }))
    golden('write-create.json', await answer(created))
    const added = await entryPOST(write('POST', { text: 'The splice is half done.' }), { params: Promise.resolve({ id: 'g-open' }) })
    golden('write-add-entry.json', await answer(added))
    const edited = await entryPATCH(write('PATCH', { text: 'Engineers are on site now.' }), { params: Promise.resolve({ id: 'g-open', entryId: 'e1' }) })
    golden('write-edit-entry.json', await answer(edited))
  })

  it('the legacy export and the last good copy on disk', async () => {
    const rows = fakeDb.state.notices
      .filter((n) => n.deletedAt === null)
      .sort((a, b) => Number((b.ord as bigint) - (a.ord as bigint)))
      .map((n) => ({ ...n, entries: fakeDb.entriesOf(n.id as string) })) as unknown as NoticeRow[]
    golden('legacy-export.json', JSON.stringify(legacyExport(rows)))
    await readStatusNotices()
    await noticeState().saving
    golden('last-good.json', readFileSync(path.join(root, 'data', 'status-notices.lastgood.json'), 'utf8'))
  })
})
