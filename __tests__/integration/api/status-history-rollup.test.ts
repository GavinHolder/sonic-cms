import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'

// Release 3: the roll-up of short interruptions and the site timezone, on the
// real history reads and routes over the in-memory stand-in for Prisma.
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
import { listNoticeHistory, readResolvedPage } from '@/lib/status-history-server'
import { blipLine, blipsRowKey, blipsSummary, blipsTitle, blipsToggleLabel, parseResolvedPage, resolvedRowCard, type PublicBlipsRow, type PublicResolvedPage } from '@/lib/status-history-public'
import type { BlipRule } from '@/lib/status-history'

const NOW = new Date('2026-12-04T12:00:00.000Z')
const HOUR = 60 * 60 * 1000
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const wall = (date: Date) => date.toISOString().slice(0, 19).replace('T', ' ')
const on = (minutes: BlipRule['minutes']): BlipRule => ({ enabled: true, minutes })

async function notice(id: string, over: Record<string, unknown>): Promise<void> {
  const createdAt = over.createdAt as Date
  await fakeDb.client.statusNotice.create({
    data: {
      id, category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] }, status: 'open',
      resolvedAt: null, scheduledStart: null, scheduledEnd: null, authorRef: 'user:7', authorName: 'sam', ...over,
    },
  })
  await fakeDb.client.statusNoticeEntry.create({ data: { noticeId: id, id: 'e0', seq: 0, text: `${id} is down.`, at: createdAt, closing: false, supersededAt: null } })
}
const resolvedAt = (id: string, at: Date) => notice(id, { status: 'resolved', createdAt: new Date(at.getTime() - HOUR), resolvedAt: at })

async function feed(service: string, ended: Date, seconds: number): Promise<void> {
  const started = new Date(ended.getTime() - seconds * 1000)
  await fakeDb.client.statusFeedIncident.createMany({
    data: [{ service, serviceKey: service.toLowerCase(), startedAt: wall(started), endedAt: wall(ended), endedUtc: ended, seconds, dayKey: wall(started).slice(0, 10) }],
  })
}

const shape = (page: PublicResolvedPage) =>
  page.days.map((day) => [day.day, day.rows.map((row) => (row.type === 'notice' ? row.notice.id : row.type === 'incident' ? `feed:${row.service}` : `blips:${row.service}:${row.items.length}`))])

function req(url: string, role?: UserRole): NextRequest {
  const cookie = role ? `access_token=${generateAccessToken({ userId: 'user-1', email: 'test@example.com', username: 'testuser', role })}` : null
  return new NextRequest(`http://localhost${url}`, { headers: cookie ? { cookie } : {} })
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  config.value = { statusEnabled: true, statusPublicHistoryEnabled: true }
  fakeDb.reset()
  resetNoticeMemory()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('readResolvedPage — short interruptions rolled up', () => {
  beforeEach(async () => {
    await resolvedAt('n-today', ago(2 * HOUR))
    await feed('Fibre', ago(1 * HOUR), 45)
    await feed('Fibre', ago(3 * HOUR), 110)
    await feed('Wireless', ago(4 * HOUR), 20)
    await feed('Fibre', ago(5 * HOUR), 1800)
    await feed('Fibre', ago(25 * HOUR), 299)
    await feed('Fibre', ago(26 * HOUR), 300)
  })

  it('off (the default): every incident is its own row', async () => {
    const page = await readResolvedPage({ page: 1, service: null, now: NOW })
    expect(page.total).toBe(7)
    expect(shape(page)).toEqual([
      ['2026-12-04', ['feed:Fibre', 'n-today', 'feed:Fibre', 'feed:Wireless', 'feed:Fibre']],
      ['2026-12-03', ['feed:Fibre', 'feed:Fibre']],
    ])
    expect(await readResolvedPage({ page: 1, service: null, now: NOW, rule: { enabled: false, minutes: 15 } })).toEqual(page)
  })

  it('on: one row per service and day, last in its day, and the total counts a group once', async () => {
    const page = await readResolvedPage({ page: 1, service: null, now: NOW, rule: on(5) })
    expect(page).toMatchObject({ page: 1, pages: 1, total: 6, perPage: 10 })
    expect(shape(page)).toEqual([
      ['2026-12-04', ['n-today', 'feed:Fibre', 'blips:Fibre:2', 'blips:Wireless:1']],
      // 299 s is under 5 minutes; 300 s is not.
      ['2026-12-03', ['feed:Fibre', 'blips:Fibre:1']],
    ])
  })

  it('sends a group as service, limit and the times only: no ids, no seconds, no end times', async () => {
    const page = await readResolvedPage({ page: 1, service: null, now: NOW, rule: on(5) })
    expect(page.days[0].rows[2]).toEqual({
      type: 'blips', service: 'Fibre', limitMinutes: 5,
      items: [{ startedAt: '2026-12-04 10:59:15', minutes: 0 }, { startedAt: '2026-12-04 08:58:10', minutes: 1 }],
    })
    expect(page.days[0].rows[3]).toEqual({ type: 'blips', service: 'Wireless', limitMinutes: 5, items: [{ startedAt: '2026-12-04 07:59:40', minutes: 0 }] })
  })

  it('a larger limit takes in more, a smaller one less', async () => {
    expect((await readResolvedPage({ page: 1, service: null, now: NOW, rule: on(2) })).total).toBe(6)
    expect(shape(await readResolvedPage({ page: 1, service: null, now: NOW, rule: on(2) }))[1]).toEqual(['2026-12-03', ['feed:Fibre', 'feed:Fibre']])
    expect((await readResolvedPage({ page: 1, service: null, now: NOW, rule: on(10) })).total).toBe(5)
    expect(shape(await readResolvedPage({ page: 1, service: null, now: NOW, rule: on(10) }))[1]).toEqual(['2026-12-03', ['blips:Fibre:2']])
  })

  it('a changed setting shows on the very next request, with the refs still kept', async () => {
    const reads = () => fakeDb.calls.filter((call) => call === 'statusFeedIncident.findMany').length
    const before = (await readResolvedPage({ page: 1, service: null, now: NOW })).total
    const readsAfterFirst = reads()
    const rolled = await readResolvedPage({ page: 1, service: null, now: NOW, rule: on(5) })
    const zoned = await readResolvedPage({ page: 1, service: null, now: NOW, rule: on(5), timezone: 'Pacific/Kiritimati' })
    expect([before, rolled.total]).toEqual([7, 6])
    expect(zoned.today).toBe('2026-12-05')
    // The refs were read once: they do not depend on either setting.
    expect(reads()).toBe(readsAfterFirst)
  })

  it('follows the service filter: only that service\'s group', async () => {
    const page = await readResolvedPage({ page: 1, service: 'wireless', now: NOW, rule: on(5) })
    expect(shape(page)).toEqual([['2026-12-04', ['blips:Wireless:1']]])
    expect(page.total).toBe(1)
  })

  it('pages with groups: a group is one of the 10 rows and is never cut in two', async () => {
    for (let i = 0; i < 12; i++) await feed('Core', ago((30 + i) * 60 * 1000), 30)
    for (let i = 0; i < 9; i++) await resolvedAt(`extra-${i}`, ago((6 + i) * 60 * 1000 + HOUR / 2))
    const first = await readResolvedPage({ page: 1, service: null, now: NOW, rule: on(5) })
    // 10 notices + 1 long incident on the 4th, then 3 groups there, then 2 rows on the 3rd.
    expect(first).toMatchObject({ pages: 2, total: 16 })
    const second = await readResolvedPage({ page: 2, service: null, now: NOW, rule: on(5) })
    const rows = [...first.days, ...second.days].flatMap((day) => day.rows)
    expect(rows).toHaveLength(16)
    const core = rows.filter((row): row is PublicBlipsRow => row.type === 'blips' && row.service === 'Core')
    expect(core.map((row) => row.items.length)).toEqual([12])
  })

  it('a blip that spans midnight is listed on the day it started', async () => {
    fakeDb.reset()
    resetNoticeMemory()
    await feed('Fibre', new Date('2026-12-03T00:00:20.000Z'), 30)
    await feed('Fibre', new Date('2026-12-02T08:00:00.000Z'), 30)
    const page = await readResolvedPage({ page: 1, service: null, now: NOW, rule: on(2) })
    expect(shape(page)).toEqual([['2026-12-02', ['blips:Fibre:2']]])
    expect(page.days[0].rows[0]).toMatchObject({ items: [{ startedAt: '2026-12-02 23:59:50', minutes: 0 }, { startedAt: '2026-12-02 07:59:30', minutes: 0 }] })
  })
})

describe('the site timezone', () => {
  it('lists a notice on its day in the site timezone and says which day is today', async () => {
    await resolvedAt('late', new Date('2026-12-03T23:30:00.000Z'))
    const utc = await readResolvedPage({ page: 1, service: null, now: NOW })
    expect(shape(utc)).toEqual([['2026-12-03', ['late']]])
    expect('today' in utc).toBe(false)
    expect('today' in (await readResolvedPage({ page: 1, service: null, now: NOW, timezone: 'UTC' }))).toBe(false)

    const local = await readResolvedPage({ page: 1, service: null, now: NOW, timezone: 'Africa/Johannesburg' })
    expect(shape(local)).toEqual([['2026-12-04', ['late']]])
    expect(local.today).toBe('2026-12-04')
    // "Today" moves with the zone too: 23:30 UTC is already tomorrow in Johannesburg.
    const night = await readResolvedPage({ page: 1, service: null, now: new Date('2026-12-04T23:30:00.000Z'), timezone: 'Africa/Johannesburg' })
    expect(night.today).toBe('2026-12-05')
  })

  it('an unknown timezone is UTC, never an error or an empty page', async () => {
    await resolvedAt('late', new Date('2026-12-03T23:30:00.000Z'))
    const page = await readResolvedPage({ page: 1, service: null, now: NOW, timezone: 'Mars/Phobos' })
    expect(page.unavailable).toBeUndefined()
    expect(shape(page)).toEqual([['2026-12-03', ['late']]])
    expect('today' in page).toBe(false)
  })

  it('admin history: the day of posting and the month filter follow the timezone', async () => {
    await notice('new-year', { createdAt: new Date('2026-12-31T22:30:00.000Z') })
    await notice('december', { createdAt: new Date('2026-12-31T21:30:00.000Z') })
    const query = { page: 1, pageSize: 20, includeDeleted: true }
    const ids = (page: Awaited<ReturnType<typeof listNoticeHistory>>) => page.days.map((day) => [day.day, day.rows.map((row) => row.id)])

    expect(ids(await listNoticeHistory(query, NOW))).toEqual([['2026-12-31', ['new-year', 'december']]])
    expect(ids(await listNoticeHistory({ ...query, timezone: 'Africa/Johannesburg' }, NOW))).toEqual([['2027-01-01', ['new-year']], ['2026-12-31', ['december']]])

    expect(ids(await listNoticeHistory({ ...query, month: '2026-12' }, NOW))).toEqual([['2026-12-31', ['new-year', 'december']]])
    expect(ids(await listNoticeHistory({ ...query, month: '2026-12', timezone: 'Africa/Johannesburg' }, NOW))).toEqual([['2026-12-31', ['december']]])
    expect(ids(await listNoticeHistory({ ...query, month: '2027-01', timezone: 'Africa/Johannesburg' }, NOW))).toEqual([['2027-01-01', ['new-year']]])
    expect(ids(await listNoticeHistory({ ...query, month: '2027-01', timezone: 'Not/AZone' }, NOW))).toEqual([])
  })
})

describe('the routes read the settings from the navbar config', () => {
  const URL_ = '/api/public/network-status/resolved'
  beforeEach(async () => {
    await resolvedAt('late', new Date('2026-12-03T23:30:00.000Z'))
    await feed('Fibre', ago(1 * HOUR), 45)
    await feed('Fibre', ago(3 * HOUR), 110)
  })
  const body = async () => parseResolvedPage(await (await resolvedGET(req(URL_))).json())!

  it('nothing saved: every incident its own row, UTC days, no "today" in the answer', async () => {
    const page = await body()
    expect(shape(page)).toEqual([['2026-12-04', ['feed:Fibre', 'feed:Fibre']], ['2026-12-03', ['late']]])
    expect('today' in page).toBe(false)
  })

  it('roll-up and timezone saved: grouped, on the site\'s days', async () => {
    config.value = { statusEnabled: true, statusPublicHistoryEnabled: true, statusBlipRollup: true, statusBlipMinutes: 2, statusTimezone: 'Africa/Johannesburg' }
    const page = await body()
    expect(shape(page)).toEqual([['2026-12-04', ['late', 'blips:Fibre:2']]])
    expect(page).toMatchObject({ total: 2, today: '2026-12-04' })
  })

  it.each([
    [{ statusBlipRollup: 'yes', statusBlipMinutes: 2 }],
    [{ statusBlipRollup: true, statusBlipMinutes: 3 }],
    [{ statusBlipRollup: 1, statusBlipMinutes: 15, statusTimezone: 'Mars/Phobos' }],
  ])('wrong saved values %j fall back safely', async (saved) => {
    config.value = { statusEnabled: true, statusPublicHistoryEnabled: true, ...saved }
    const page = await body()
    expect('today' in page).toBe(false)
    expect(page.days.map((day) => day.day)).toEqual(['2026-12-04', '2026-12-03'])
    // A limit that is not allowed is read as 5 minutes: both are under it when the switch is really on.
    expect(shape(page)[0][1]).toEqual(saved.statusBlipRollup === true ? ['blips:Fibre:2'] : ['feed:Fibre', 'feed:Fibre'])
  })

  it('the admin history says which day is today in the site timezone', async () => {
    vi.setSystemTime(new Date('2026-12-04T23:30:00.000Z'))
    const today = async () => (await (await historyGET(req('/api/status-notices/history', UserRole.EDITOR))).json()).today
    expect(await today()).toBe('2026-12-04')
    config.value = { statusEnabled: true, statusPublicHistoryEnabled: true, statusTimezone: 'Africa/Johannesburg' }
    expect(await today()).toBe('2026-12-05')
    config.value = { statusEnabled: true, statusPublicHistoryEnabled: true, statusTimezone: 'Mars/Phobos' }
    expect(await today()).toBe('2026-12-04')
  })
})

describe('reading a group on the page', () => {
  const page = (rows: unknown[], extra: Record<string, unknown> = {}) =>
    parseResolvedPage({ page: 1, pages: 1, total: rows.length, perPage: 10, windowDays: 30, generatedAt: NOW.toISOString(), days: [{ day: '2026-12-04', rows }], ...extra })
  const group = { type: 'blips', service: 'Fibre', limitMinutes: 5, items: [{ startedAt: '2026-12-04 10:59:15', minutes: 1 }, { startedAt: '2026-12-04 08:58:10', minutes: 0 }] }

  it('keeps a well-formed group as it is', () => {
    expect(page([group])!.days[0].rows).toEqual([group])
  })

  it.each([
    ['a limit that is not allowed', { ...group, limitMinutes: 3 }],
    ['no service', { ...group, service: '' }],
    ['no times', { ...group, items: [] }],
    ['times that are not a list', { ...group, items: 'many' }],
    ['only unreadable times', { ...group, items: [{ startedAt: 'soon', minutes: 1 }, { startedAt: '2026-12-04 10:00:00', minutes: -1 }, { startedAt: '2026-12-04 10:00:00', minutes: 1.5 }, null] }],
  ])('leaves out a group with %s', (_what, row) => {
    expect(page([row])).toMatchObject({ days: [] })
  })

  it('drops the unreadable times of a group and anything extra on it', () => {
    const rows = page([{ ...group, secret: 'x', items: [...group.items, { startedAt: 'bad', minutes: 2 }, { startedAt: '2026-12-04 07:00:00', minutes: 3, id: 'feed-9' }] }])!.days[0].rows
    expect(rows).toEqual([{ ...group, items: [...group.items, { startedAt: '2026-12-04 07:00:00', minutes: 3 }] }])
  })

  it('reads "today" only when it is a day', () => {
    expect(page([group], { today: '2026-12-05' })!.today).toBe('2026-12-05')
    for (const bad of ['tomorrow', 20261205, null, '2026-12-05T00:00:00Z']) expect('today' in page([group], { today: bad })!).toBe(false)
  })

  it('words a group plainly', () => {
    const row = page([group])!.days[0].rows[0] as PublicBlipsRow
    const single: PublicBlipsRow = { ...row, items: row.items.slice(0, 1) }
    expect(blipsTitle(row)).toBe('Fibre: 2 brief interruptions')
    expect(blipsTitle(single)).toBe('Fibre: 1 brief interruption')
    expect(blipsSummary(row)).toBe('Each lasted under 5 minutes.')
    expect(blipsSummary(single)).toBe('Lasted under 5 minutes.')
    expect([blipsToggleLabel(row, false), blipsToggleLabel(row, true)]).toEqual(['Show all 2 times', 'Hide times'])
    expect([blipsToggleLabel(single, false), blipsToggleLabel(single, true)]).toEqual(['Show the time', 'Hide the time'])
    expect(row.items.map(blipLine)).toEqual(['10:59 · 1 min', '08:58 · under 1 min'])
    expect(blipLine({ startedAt: '2026-12-04 09:05:00', minutes: 14 })).toBe('09:05 · 14 min')
    expect(blipsRowKey('2026-12-04', { ...row, service: ' FIBRE ' })).toBe('blips-2026-12-04-fibre')
    // A group is never turned into an incident card.
    expect(resolvedRowCard(row, NOW.toISOString())).toBeNull()
  })
})
