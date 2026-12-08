import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'

// The routes on the real history reads, over the in-memory stand-in for Prisma.
vi.mock('@/lib/prisma', async () => {
  const { fakeDb } = await import('../../helpers/fake-status-db')
  return { prisma: fakeDb.client, default: fakeDb.client }
})
const config = vi.hoisted(() => ({ value: { statusEnabled: true, statusPublicHistoryEnabled: true } as Record<string, unknown> }))
vi.mock('@/lib/navbar-config-server', () => ({
  readNavbarConfig: vi.fn(async () => config.value),
  writeNavbarConfig: vi.fn(),
}))
vi.mock('@/lib/network-status-fetch', () => ({
  STATUS_CACHE_SECONDS: 30,
  getKnownStatusServices: vi.fn(async () => ({ names: ['Core', 'Fibre'], complete: true })),
}))
vi.mock('@/lib/audit-log', () => ({ auditLog: vi.fn(async () => undefined) }))

import { fakeDb, resetNoticeMemory } from '../../helpers/fake-status-db'
import { GET as resolvedGET } from '@/app/api/public/network-status/resolved/route'
import { GET as historyGET } from '@/app/api/status-notices/history/route'
import { GET as timelineGET } from '@/app/api/status-notices/[id]/route'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const ago = (ms: number) => new Date(Date.now() - ms)

async function put(id: string, over: Record<string, unknown> = {}, texts: string[] = ['Fibre is down.']): Promise<void> {
  const createdAt = (over.createdAt as Date | undefined) ?? ago(2 * HOUR)
  await fakeDb.client.statusNotice.create({
    data: {
      id, category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] }, status: 'open',
      createdAt, resolvedAt: null, scheduledStart: null, scheduledEnd: null, authorRef: 'user:7', authorName: 'sam-the-author', ...over,
    },
  })
  for (const [seq, text] of texts.entries()) {
    await fakeDb.client.statusNoticeEntry.create({ data: { noticeId: id, id: `e${seq}`, seq, text, at: new Date(createdAt.getTime() + seq * 1000) } })
  }
}
const resolved = (id: string, msAgo: number, over: Record<string, unknown> = {}) =>
  put(id, { status: 'resolved', createdAt: ago(msAgo + HOUR), resolvedAt: ago(msAgo), ...over }, [`${id} is down.`, 'Fixed.'])

function req(url: string, role?: UserRole): NextRequest {
  const cookie = role ? `access_token=${generateAccessToken({ userId: 'user-1', email: 'test@example.com', username: 'testuser', role })}` : null
  return new NextRequest(`http://localhost${url}`, { headers: cookie ? { cookie } : {} })
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  config.value = { statusEnabled: true, statusPublicHistoryEnabled: true }
  fakeDb.reset()
  resetNoticeMemory()
})
afterEach(() => vi.restoreAllMocks())

describe('GET /api/public/network-status/resolved', () => {
  const URL_ = '/api/public/network-status/resolved'

  it('is public, cached for 30 seconds, and lists the last 30 days only', async () => {
    await resolved('recent', DAY)
    await resolved('old', 31 * DAY)
    await resolved('removed', 2 * DAY, { deletedAt: new Date(), deletedBy: 'user:7' })
    await put('open')
    const res = await resolvedGET(req(URL_))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=30')
    const body = await res.json()
    expect(body).toMatchObject({ page: 1, pages: 1, total: 1, perPage: 10, windowDays: 30 })
    expect(body.days.flatMap((d: { rows: Array<{ notice: { id: string } }> }) => d.rows.map((r) => r.notice.id))).toEqual(['recent'])
    const sent = JSON.stringify(body)
    for (const secret of ['sam-the-author', 'author', 'user:7', 'removed', 'deleted']) expect(sent).not.toContain(secret)
  })

  it('uses the admin setting for the cut-off and says which window it used', async () => {
    await resolved('d2', 2 * DAY)
    await resolved('d10', 10 * DAY)
    await resolved('d40', 40 * DAY)
    const ids = async () => {
      const body = await (await resolvedGET(req(URL_))).json()
      return [body.windowDays, body.days.flatMap((d: { rows: Array<{ notice: { id: string } }> }) => d.rows.map((r) => r.notice.id))]
    }
    config.value = { statusEnabled: true, statusPublicHistoryEnabled: true, statusPublicHistoryDays: 7 }
    expect(await ids()).toEqual([7, ['d2']])
    config.value = { statusEnabled: true, statusPublicHistoryEnabled: true, statusPublicHistoryDays: 14 }
    expect(await ids()).toEqual([14, ['d2', 'd10']])
    // A settings file edited by hand cannot open the whole record to visitors, or break the page.
    for (const tooMany of [31, 365, 999999]) {
      config.value = { statusEnabled: true, statusPublicHistoryEnabled: true, statusPublicHistoryDays: tooMany }
      expect(await ids()).toEqual([30, ['d2', 'd10']])
    }
    for (const bad of [0, -3]) {
      config.value = { statusEnabled: true, statusPublicHistoryEnabled: true, statusPublicHistoryDays: bad }
      expect((await ids())[0]).toBe(1)
    }
    for (const bad of ['lots', null, NaN]) {
      config.value = { statusEnabled: true, statusPublicHistoryEnabled: true, statusPublicHistoryDays: bad }
      expect(await ids()).toEqual([30, ['d2', 'd10']])
    }
  })

  it('pages by 10 and clamps a page past the end', async () => {
    for (let i = 0; i < 23; i++) await resolved(`n${i}`, (i + 1) * HOUR)
    const second = await (await resolvedGET(req(`${URL_}?page=2`))).json()
    expect(second).toMatchObject({ page: 2, pages: 3, total: 23 })
    expect(second.days.flatMap((d: { rows: unknown[] }) => d.rows)).toHaveLength(10)
    expect(await (await resolvedGET(req(`${URL_}?page=500`))).json()).toMatchObject({ page: 3, pages: 3 })
  })

  it('filters by service', async () => {
    await resolved('fibre', DAY)
    await resolved('core', 2 * DAY, { services: ['Core'] })
    const body = await (await resolvedGET(req(`${URL_}?service=core`))).json()
    expect(body.days.flatMap((d: { rows: Array<{ notice: { id: string } }> }) => d.rows.map((r) => r.notice.id))).toEqual(['core'])
  })

  it('refuses a page or service that is not valid, without reading anything', async () => {
    for (const bad of ['page=0', 'page=-1', 'page=1.5', 'page=abc', 'page=99999999', 'page=1%20OR%201', `service=${'x'.repeat(200)}`]) {
      const res = await resolvedGET(req(`${URL_}?${bad}`))
      expect(res.status, bad).toBe(400)
      expect((await res.json()).error.code).toBe('VALIDATION_ERROR')
    }
    expect(fakeDb.calls).toEqual([])
  })

  it('an empty page or an empty service means "not given"', async () => {
    await resolved('n1', DAY)
    expect(await (await resolvedGET(req(`${URL_}?page=&service=`))).json()).toMatchObject({ page: 1, total: 1 })
  })

  it('gives an empty, uncached page while the feature is off, without reading the database', async () => {
    config.value = { statusEnabled: false }
    await resolved('n1', DAY)
    fakeDb.calls = []
    const res = await resolvedGET(req(URL_))
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toMatchObject({ total: 0, days: [] })
    expect(fakeDb.calls).toEqual([])
  })

  it('a database failure is an uncached "unavailable" page, never a 500 or a leaked message', async () => {
    fakeDb.failOn = () => new Error('connect ECONNREFUSED 10.0.0.5:5432')
    const res = await resolvedGET(req(URL_))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const body = await res.json()
    expect(body).toMatchObject({ unavailable: true, total: 0, days: [] })
    expect(JSON.stringify(body)).not.toContain('ECONNREFUSED')
  })
})

describe('GET /api/status-notices/history', () => {
  const URL_ = '/api/status-notices/history'

  it('needs a signed-in EDITOR or above', async () => {
    expect((await historyGET(req(URL_))).status).toBe(401)
    expect((await historyGET(req(URL_, UserRole.VIEWER))).status).toBe(403)
    expect(fakeDb.calls).toEqual([])
    for (const role of [UserRole.EDITOR, UserRole.PUBLISHER, UserRole.SUPER_ADMIN]) expect((await historyGET(req(URL_, role))).status).toBe(200)
  })

  it('lists everything, 20 a page, removed updates included and marked, never cached', async () => {
    for (let i = 0; i < 21; i++) await put(`n${String(i).padStart(2, '0')}`, { createdAt: ago((i + 1) * HOUR) })
    await put('removed', { createdAt: ago(400 * DAY), deletedAt: new Date(), deletedBy: 'user:7' })
    const res = await historyGET(req(URL_, UserRole.EDITOR))
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.services).toEqual(['Core', 'Fibre'])
    expect(body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(body.data).toMatchObject({ page: 1, pages: 2, total: 22, perPage: 20 })
    expect(body.data.days.flatMap((d: { rows: unknown[] }) => d.rows)).toHaveLength(20)
    const last = (await (await historyGET(req(`${URL_}?page=2`, UserRole.EDITOR))).json()).data
    expect(last.days.flatMap((d: { rows: Array<{ id: string; deleted: boolean; postedBy: string }> }) => d.rows.map((r) => [r.id, r.deleted, r.postedBy]))).toEqual([
      ['n20', false, 'sam-the-author'], ['removed', true, 'sam-the-author'],
    ])
  })

  it('applies month, category, service and search together', async () => {
    await put('match', { createdAt: new Date('2026-11-10T10:00:00.000Z'), category: 'maintenance', kind: 'planned', services: ['Core'] }, ['Router upgrade tonight.'])
    await put('other-month', { createdAt: new Date('2026-10-10T10:00:00.000Z'), category: 'maintenance', kind: 'planned', services: ['Core'] }, ['Router upgrade tonight.'])
    await put('other-text', { createdAt: new Date('2026-11-11T10:00:00.000Z'), category: 'maintenance', kind: 'planned', services: ['Core'] }, ['Tower work.'])
    const body = await (await historyGET(req(`${URL_}?month=2026-11&category=maintenance&service=Core&q=%20ROUTER%20`, UserRole.EDITOR))).json()
    expect(body.data.days.flatMap((d: { rows: Array<{ id: string }> }) => d.rows.map((r) => r.id))).toEqual(['match'])
  })

  it('`ended=1` lists only notices that have ended and are not removed; without it nothing changes', async () => {
    await put('open', { createdAt: ago(HOUR) })
    await put('done', { createdAt: ago(3 * HOUR), status: 'resolved', resolvedAt: ago(2 * HOUR) })
    await put('removed', { createdAt: ago(5 * HOUR), status: 'resolved', resolvedAt: ago(4 * HOUR), deletedAt: new Date(), deletedBy: 'user:7' })
    const ids = async (query: string) =>
      (await (await historyGET(req(`${URL_}${query}`, UserRole.EDITOR))).json()).data.days.flatMap((d: { rows: Array<{ id: string }> }) => d.rows.map((r) => r.id))
    expect(await ids('?ended=1')).toEqual(['done'])
    expect(await ids('')).toEqual(['open', 'done', 'removed'])
    expect(await ids('?ended=')).toEqual(['open', 'done', 'removed'])
    expect((await historyGET(req(`${URL_}?ended=1`))).status).toBe(401)
    expect((await historyGET(req(`${URL_}?ended=1`, UserRole.VIEWER))).status).toBe(403)
  })

  it('refuses values that are present but wrong', async () => {
    for (const bad of ['month=2026-13', 'month=December', 'category=fire', 'page=0', `q=${'x'.repeat(101)}`, `service=${'x'.repeat(200)}`, 'ended=0', 'ended=true', 'ended=yes', 'ended=11', 'ended=%201']) {
      const res = await historyGET(req(`${URL_}?${bad}`, UserRole.EDITOR))
      expect(res.status, bad).toBe(400)
    }
  })

  it('a database failure is a plain 500', async () => {
    fakeDb.failOn = () => new Error('connect ECONNREFUSED 10.0.0.5:5432')
    const res = await historyGET(req(URL_, UserRole.EDITOR))
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ success: false, error: { code: 'STORE_UNREADABLE', message: 'The history could not be loaded just now.' } })
  })
})

describe('GET /api/status-notices/[id] — the timeline', () => {
  const URL_ = '/api/status-notices/n1'

  it('needs a signed-in EDITOR or above', async () => {
    await put('n1')
    fakeDb.calls = []
    expect((await timelineGET(req(URL_), ctx('n1'))).status).toBe(401)
    expect((await timelineGET(req(URL_, UserRole.VIEWER), ctx('n1'))).status).toBe(403)
    expect(fakeDb.calls).toEqual([])
  })

  it('gives the notice with its messages, also when it was removed', async () => {
    await put('n1', { deletedAt: new Date('2026-12-01T10:00:00.000Z'), deletedBy: 'user:7' }, ['Fibre is down.', 'Team on site.'])
    const res = await timelineGET(req(URL_, UserRole.EDITOR), ctx('n1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const body = await res.json()
    expect(body.data).toMatchObject({ deleted: true, deletedAt: '2026-12-01T10:00:00.000Z', postedBy: 'sam-the-author' })
    expect(body.data.notice.entries.map((e: { text: string }) => e.text)).toEqual(['Fibre is down.', 'Team on site.'])
  })

  it('answers 404 for an id that does not exist or cannot be one', async () => {
    expect((await timelineGET(req(URL_, UserRole.EDITOR), ctx('nope'))).status).toBe(404)
    fakeDb.calls = []
    expect((await timelineGET(req(URL_, UserRole.EDITOR), ctx('x'.repeat(5000)))).status).toBe(404)
    expect(fakeDb.calls).toEqual([])
  })

  it('a database failure is a plain 500', async () => {
    fakeDb.failOn = () => new Error('boom')
    expect((await timelineGET(req(URL_, UserRole.EDITOR), ctx('n1'))).status).toBe(500)
  })
})
