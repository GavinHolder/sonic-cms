import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// The history reads, on the in-memory stand-in for Prisma.
vi.mock('@/lib/prisma', async () => {
  const { fakeDb } = await import('../../helpers/fake-status-db')
  return { prisma: fakeDb.client, default: fakeDb.client }
})

import { fakeDb, resetNoticeMemory } from '../../helpers/fake-status-db'
import {
  HistoryUnavailableError,
  ensureSearchText,
  listNoticeHistory,
  readNoticeTimeline,
  readResolvedPage,
} from '@/lib/status-history-server'
import { noticeState } from '@/lib/status-notices-state'

const NOW = new Date('2026-12-04T12:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const ago = (ms: number) => new Date(NOW.getTime() - ms)

type Entry = { text: string; at?: Date; closing?: boolean; supersededAt?: Date | null }

/** Store one notice row with its entries, exactly as the store writes them. */
async function put(id: string, over: Record<string, unknown> = {}, entries: Entry[] = [{ text: 'Fibre is down.' }]): Promise<void> {
  const createdAt = (over.createdAt as Date | undefined) ?? ago(2 * 60 * 60 * 1000)
  await fakeDb.client.statusNotice.create({
    data: {
      id, category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] }, status: 'open',
      createdAt, resolvedAt: null, scheduledStart: null, scheduledEnd: null, ...over,
    },
  })
  for (const [seq, entry] of entries.entries()) {
    await fakeDb.client.statusNoticeEntry.create({
      data: { noticeId: id, id: `e${seq}`, seq, text: entry.text, at: entry.at ?? new Date(createdAt.getTime() + seq * 60_000), closing: entry.closing === true, supersededAt: entry.supersededAt ?? null },
    })
  }
}

/** A notice resolved `msAgo` ago (posted an hour before that), with a closing message. */
const resolved = (id: string, msAgo: number, over: Record<string, unknown> = {}) =>
  put(id, { status: 'resolved', createdAt: ago(msAgo + 60 * 60 * 1000), resolvedAt: ago(msAgo), ...over }, [
    { text: `${id} is down.` },
    { text: 'Fixed.', at: ago(msAgo), closing: true },
  ])

const wall = (date: Date) => date.toISOString().slice(0, 19).replace('T', ' ')

async function feed(service: string, endedMsAgo: number, seconds = 600): Promise<void> {
  const ended = ago(endedMsAgo)
  const started = new Date(ended.getTime() - seconds * 1000)
  await fakeDb.client.statusFeedIncident.createMany({
    data: [{ service, serviceKey: service.toLowerCase(), startedAt: wall(started), endedAt: wall(ended), endedUtc: ended, seconds, dayKey: wall(started).slice(0, 10) }],
  })
}

const keysOf = (page: Awaited<ReturnType<typeof readResolvedPage>>) =>
  page.days.flatMap((day) => day.rows.map((row) => (row.type === 'notice' ? row.notice.id : `feed:${row.service}`)))

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fakeDb.reset()
  resetNoticeMemory()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('readResolvedPage — the public list', () => {
  it('an empty database gives one empty page, not an error', async () => {
    expect(await readResolvedPage({ page: 1, service: null, now: NOW })).toEqual({
      page: 1, pages: 1, total: 0, perPage: 10, windowDays: 30, generatedAt: NOW.toISOString(), days: [],
    })
  })

  it('lists resolved notices and feed incidents together, newest first, by day', async () => {
    await resolved('n-today', 2 * 60 * 60 * 1000)
    await resolved('n-old', 3 * DAY)
    await feed('Wireless', 26 * 60 * 60 * 1000)
    await feed('Fibre', 60 * 60 * 1000)
    const page = await readResolvedPage({ page: 1, service: null, now: NOW })
    expect(keysOf(page)).toEqual(['feed:Fibre', 'n-today', 'feed:Wireless', 'n-old'])
    expect(page.days.map((d) => d.day)).toEqual(['2026-12-04', '2026-12-03', '2026-12-01'])
    expect(page).toMatchObject({ page: 1, pages: 1, total: 4, perPage: 10 })
  })

  it('sends a notice in the visitor-safe shape only: no author, no entry ids, no removal fields', async () => {
    await resolved('n1', DAY, { authorRef: 'user:7', authorName: 'sam-the-author', deletedBy: null })
    const page = await readResolvedPage({ page: 1, service: null, now: NOW })
    const row = page.days[0].rows[0]
    expect(row.type).toBe('notice')
    if (row.type !== 'notice') return
    expect(Object.keys(row.notice).sort()).toEqual(['area', 'category', 'createdAt', 'entries', 'id', 'kind', 'places', 'resolvedAt', 'scheduledEnd', 'scheduledStart', 'services', 'status'])
    expect(row.notice.entries).toEqual([{ text: 'n1 is down.', at: expect.any(String) }, { text: 'Fixed.', at: expect.any(String) }])
    const sent = JSON.stringify(page)
    for (const secret of ['author', 'sam-the-author', 'user:7', 'deleted', 'searchText', 'ord']) expect(sent).not.toContain(secret)
  })

  it('keeps exactly 30 days: resolved 30 days ago is listed, a moment longer is not', async () => {
    await resolved('edge-in', 30 * DAY)
    await resolved('edge-out', 30 * DAY + 1)
    await resolved('ancient', 400 * DAY)
    await feed('Core', 30 * DAY)
    await feed('Voice', 30 * DAY + 1000)
    expect(keysOf(await readResolvedPage({ page: 1, service: null, now: NOW }))).toEqual(['edge-in', 'feed:Core'])
  })

  it('follows the admin setting: the cut-off is exactly N days, and the answer says which N', async () => {
    await resolved('d1', DAY)
    await resolved('d7', 7 * DAY)
    await resolved('d7plus', 7 * DAY + 1)
    await resolved('d20', 20 * DAY)
    await resolved('d20plus', 20 * DAY + 1)
    await feed('Core', 7 * DAY)
    await feed('Voice', 8 * DAY)
    const week = await readResolvedPage({ page: 1, service: null, days: 7, now: NOW })
    expect(keysOf(week)).toEqual(['d1', 'd7', 'feed:Core'])
    expect(week.windowDays).toBe(7)
    // A different window is never answered from the refs kept for another one.
    const longer = await readResolvedPage({ page: 1, service: null, days: 20, now: NOW })
    expect(keysOf(longer)).toEqual(['d1', 'd7', 'feed:Core', 'd7plus', 'feed:Voice', 'd20'])
    expect(longer.windowDays).toBe(20)
    expect(keysOf(await readResolvedPage({ page: 1, service: null, days: 1, now: NOW }))).toEqual(['d1'])
  })

  it('never trusts the window it is given: out of range is brought back, nonsense is 30', async () => {
    await resolved('d31', 31 * DAY)
    await resolved('d30', 30 * DAY)
    expect(await readResolvedPage({ page: 1, service: null, days: 31, now: NOW })).toMatchObject({ windowDays: 30, total: 1 })
    expect(await readResolvedPage({ page: 1, service: null, days: 100000, now: NOW })).toMatchObject({ windowDays: 30, total: 1 })
    expect(await readResolvedPage({ page: 1, service: null, days: 0, now: NOW })).toMatchObject({ windowDays: 1, total: 0 })
    expect(await readResolvedPage({ page: 1, service: null, days: NaN, now: NOW })).toMatchObject({ windowDays: 30, total: 1 })
  })

  it('never lists a removed notice, an open notice, or one that was reopened', async () => {
    await resolved('gone', DAY, { deletedAt: ago(1000), deletedBy: 'user:7' })
    await put('open', {})
    await resolved('shown', 2 * DAY)
    expect(keysOf(await readResolvedPage({ page: 1, service: null, now: NOW }))).toEqual(['shown'])
  })

  it('drops a notice removed after the window was read (the page is always read fresh)', async () => {
    await resolved('a', DAY)
    await resolved('b', 2 * DAY)
    expect(keysOf(await readResolvedPage({ page: 1, service: null, now: NOW }))).toEqual(['a', 'b'])
    // Removed behind the store's back: the kept refs still name it.
    const row = fakeDb.state.notices.find((n) => n.id === 'a')
    if (row) row.deletedAt = new Date()
    expect(keysOf(await readResolvedPage({ page: 1, service: null, now: NOW }))).toEqual(['b'])
  })

  it('reads the refs again after this process writes a notice', async () => {
    await resolved('a', DAY)
    await readResolvedPage({ page: 1, service: null, now: NOW })
    await resolved('b', 60_000)
    expect(keysOf(await readResolvedPage({ page: 1, service: null, now: NOW }))).toEqual(['a'])
    noticeState().writes += 1
    expect(keysOf(await readResolvedPage({ page: 1, service: null, now: NOW }))).toEqual(['b', 'a'])
  })

  it('lists maintenance nobody marked completed once it is 24 hours past its planned end', async () => {
    const maintenance = { category: 'maintenance', kind: 'planned', createdAt: ago(5 * DAY), scheduledStart: ago(4 * DAY) }
    await put('auto-closed', { ...maintenance, scheduledEnd: ago(2 * DAY) })
    await put('overdue', { ...maintenance, scheduledEnd: ago(DAY / 2) })
    await put('upcoming', { ...maintenance, scheduledStart: new Date(NOW.getTime() + DAY), scheduledEnd: new Date(NOW.getTime() + 2 * DAY) })
    expect(keysOf(await readResolvedPage({ page: 1, service: null, now: NOW }))).toEqual(['auto-closed'])
  })

  it('filters by service whatever its letter case; a General notice shows under every service', async () => {
    await resolved('fibre', DAY)
    await resolved('wireless', 2 * DAY, { services: ['Wireless'] })
    await resolved('general', 3 * DAY, { services: ['General'] })
    await feed('Fibre', 4 * DAY)
    await feed('Wireless', 5 * DAY)
    expect(keysOf(await readResolvedPage({ page: 1, service: 'FIBRE', now: NOW }))).toEqual(['fibre', 'general', 'feed:Fibre'])
    expect(keysOf(await readResolvedPage({ page: 1, service: 'Nothing', now: NOW }))).toEqual(['general'])
  })

  it('pages by 10 and clamps a page past the end', async () => {
    for (let i = 0; i < 11; i++) await resolved(`n${String(i).padStart(2, '0')}`, (i + 1) * 60 * 60 * 1000)
    const first = await readResolvedPage({ page: 1, service: null, now: NOW })
    expect(first).toMatchObject({ page: 1, pages: 2, total: 11, perPage: 10 })
    expect(keysOf(first)).toHaveLength(10)
    const second = await readResolvedPage({ page: 2, service: null, now: NOW })
    expect(keysOf(second)).toEqual(['n10'])
    expect(await readResolvedPage({ page: 99, service: null, now: NOW })).toMatchObject({ page: 2, pages: 2 })
    // Only the page's own notices are read in full.
    const hydrate = fakeDb.finds.at(-1) as { where: { id: { in: string[] } } }
    expect(hydrate.where.id.in).toEqual(['n10'])
  })

  it('a database that fails gives an empty page marked unavailable, never an exception', async () => {
    fakeDb.failOn = (call) => (call.startsWith('statusNotice.find') ? new Error('relation "status_notices" does not exist') : null)
    expect(await readResolvedPage({ page: 3, service: null, now: NOW })).toEqual({
      page: 1, pages: 1, total: 0, perPage: 10, windowDays: 30, generatedAt: NOW.toISOString(), unavailable: true, days: [],
    })
  })

  it('a database that hangs is given 2 seconds', async () => {
    vi.useFakeTimers()
    fakeDb.hold = new Promise(() => undefined)
    const answer = readResolvedPage({ page: 1, service: null, now: NOW })
    await vi.advanceTimersByTimeAsync(2000)
    expect((await answer).unavailable).toBe(true)
  })

  it('requests that arrive together share one read of the refs', async () => {
    await resolved('a', DAY)
    await feed('Fibre', 2 * DAY)
    const [first, second, other] = await Promise.all([
      readResolvedPage({ page: 1, service: null, now: NOW }),
      readResolvedPage({ page: 1, service: null, now: NOW }),
      readResolvedPage({ page: 1, service: 'Wireless', now: NOW }),
    ])
    expect(keysOf(first)).toEqual(['a', 'feed:Fibre'])
    expect(keysOf(second)).toEqual(['a', 'feed:Fibre'])
    expect(keysOf(other)).toEqual([])
    expect(fakeDb.calls.filter((c) => c === 'statusFeedIncident.findMany')).toHaveLength(1)
    // The refs once, then each page's own notices (the Wireless page has none to read).
    expect(fakeDb.calls.filter((c) => c === 'statusNotice.findMany')).toHaveLength(3)
  })

  it('a shared read is not joined once a write has landed or the window differs', async () => {
    await resolved('a', DAY)
    const before = readResolvedPage({ page: 1, service: null, now: NOW })
    noticeState().writes += 1
    const after = readResolvedPage({ page: 1, service: null, now: NOW })
    const week = readResolvedPage({ page: 1, service: null, days: 7, now: NOW })
    await Promise.all([before, after, week])
    expect(fakeDb.calls.filter((c) => c === 'statusFeedIncident.findMany')).toHaveLength(3)
  })

  it('a shared read that failed is not kept: the next request reads again', async () => {
    await resolved('a', DAY)
    fakeDb.failOn = (call) => (call === 'statusFeedIncident.findMany' ? new Error('boom') : null)
    const failed = await Promise.all([readResolvedPage({ page: 1, service: null, now: NOW }), readResolvedPage({ page: 1, service: null, now: NOW })])
    expect(failed.map((page) => page.unavailable)).toEqual([true, true])
    fakeDb.failOn = null
    expect(keysOf(await readResolvedPage({ page: 1, service: null, now: NOW }))).toEqual(['a'])
  })

  it('a read that hangs is not joined by later requests', async () => {
    vi.useFakeTimers()
    await resolved('a', DAY)
    fakeDb.hold = new Promise(() => undefined)
    const stuck = readResolvedPage({ page: 1, service: null, now: NOW })
    await vi.advanceTimersByTimeAsync(2000)
    expect((await stuck).unavailable).toBe(true)
    fakeDb.hold = null
    expect(keysOf(await readResolvedPage({ page: 1, service: null, now: NOW }))).toEqual(['a'])
  })
})

describe('listNoticeHistory — the admin list', () => {
  const ALL = { page: 1, pageSize: 20, includeDeleted: true }
  const idsOf = (page: Awaited<ReturnType<typeof listNoticeHistory>>) => page.days.flatMap((d) => d.rows.map((r) => r.id))

  it('an empty database gives one empty page', async () => {
    expect(await listNoticeHistory(ALL, NOW)).toEqual({ page: 1, pages: 1, total: 0, perPage: 20, days: [] })
  })

  it('pages in the database: count, then LIMIT/OFFSET in posting order', async () => {
    for (let i = 0; i < 45; i++) await put(`n${String(i).padStart(2, '0')}`, { createdAt: ago(i * 60 * 60 * 1000) })
    const first = await listNoticeHistory(ALL, NOW)
    expect(first).toMatchObject({ page: 1, pages: 3, total: 45, perPage: 20 })
    expect(idsOf(first)).toHaveLength(20)
    expect(idsOf(first)[0]).toBe('n00')
    const last = await listNoticeHistory({ ...ALL, page: 3 }, NOW)
    expect(idsOf(last)).toEqual(['n40', 'n41', 'n42', 'n43', 'n44'])
    expect(fakeDb.finds.at(-1)).toMatchObject({ skip: 40, take: 20, orderBy: [{ createdAt: 'desc' }, { ord: 'desc' }] })
    expect(await listNoticeHistory({ ...ALL, page: 99 }, NOW)).toMatchObject({ page: 3 })
    expect(fakeDb.calls.filter((c) => c === 'statusNotice.findMany')).toHaveLength(3)
  })

  it('without `ended` the query is exactly the one from before: no extra condition, removed notices included', async () => {
    await put('n1')
    await listNoticeHistory(ALL, NOW)
    expect(fakeDb.finds.at(-1)?.where).toEqual({})
    await listNoticeHistory({ ...ALL, ended: false }, NOW)
    expect(fakeDb.finds.at(-1)?.where).toEqual({})
    await listNoticeHistory({ ...ALL, includeDeleted: false, category: 'outage', service: 'Fibre' }, NOW)
    expect(fakeDb.finds.at(-1)?.where).toEqual({ deletedAt: null, category: 'outage', services: { has: 'Fibre' } })
  })

  it('`ended` lists only notices that have ended: resolved, or maintenance more than 24 hours past its planned end', async () => {
    const maintenance = { category: 'maintenance', kind: 'planned', createdAt: ago(5 * DAY), scheduledStart: ago(4 * DAY) }
    await put('open')
    await resolved('resolved', DAY)
    await put('reopened', { status: 'open', resolvedAt: null, createdAt: ago(3 * DAY) }, [{ text: 'Down.' }, { text: 'Fixed.', closing: true }])
    await put('auto-closed', { ...maintenance, scheduledEnd: ago(2 * DAY) })
    await put('overdue', { ...maintenance, scheduledEnd: ago(DAY / 2) })
    await put('no-end', { ...maintenance, scheduledEnd: null })
    await put('upcoming', { ...maintenance, scheduledStart: new Date(NOW.getTime() + DAY), scheduledEnd: new Date(NOW.getTime() + 2 * DAY) })
    await put('completed-by-staff', { ...maintenance, status: 'resolved', resolvedAt: ago(DAY), scheduledEnd: ago(DAY) })
    const page = await listNoticeHistory({ ...ALL, ended: true }, NOW)
    expect(idsOf(page).sort()).toEqual(['auto-closed', 'completed-by-staff', 'resolved'])
    // The list and the rule each row is described by never disagree.
    expect(page.days.flatMap((d) => d.rows).every((row) => row.ended)).toBe(true)
    expect(page.total).toBe(3)
  })

  it('`ended` keeps the 24-hour edge of the safety net: exactly 24 hours past the end is still running', async () => {
    const maintenance = { category: 'maintenance', kind: 'planned', createdAt: ago(5 * DAY), scheduledStart: ago(4 * DAY) }
    await put('exactly-24h', { ...maintenance, scheduledEnd: ago(DAY) })
    await put('a-moment-more', { ...maintenance, scheduledEnd: ago(DAY + 1) })
    // A start in the future is "scheduled" whatever its end says, as maintenancePhase reads it.
    await put('starts-later', { ...maintenance, scheduledStart: new Date(NOW.getTime() + 1), scheduledEnd: ago(2 * DAY) })
    await put('starts-now', { ...maintenance, scheduledStart: NOW, scheduledEnd: ago(2 * DAY) })
    await put('no-start', { ...maintenance, scheduledStart: null, scheduledEnd: ago(2 * DAY) })
    const page = await listNoticeHistory({ ...ALL, ended: true }, NOW)
    expect(idsOf(page).sort()).toEqual(['a-moment-more', 'no-start', 'starts-now'])
    const all = (await listNoticeHistory(ALL, NOW)).days.flatMap((d) => d.rows)
    expect(all.filter((row) => row.ended).map((row) => row.id).sort()).toEqual(['a-moment-more', 'no-start', 'starts-now'])
  })

  it('`ended` never lists a removed notice, whatever includeDeleted says, and still filters and pages', async () => {
    await resolved('kept', DAY)
    await resolved('removed', 2 * DAY, { deletedAt: new Date(), deletedBy: 'user:1' })
    await resolved('core', 3 * DAY, { services: ['Core'] })
    expect(idsOf(await listNoticeHistory({ ...ALL, ended: true }, NOW))).toEqual(['kept', 'core'])
    expect(idsOf(await listNoticeHistory({ ...ALL, ended: true, includeDeleted: false }, NOW))).toEqual(['kept', 'core'])
    expect(idsOf(await listNoticeHistory({ ...ALL, ended: true, service: 'Core' }, NOW))).toEqual(['core'])
    expect(await listNoticeHistory({ ...ALL, ended: true, pageSize: 1, page: 2 }, NOW)).toMatchObject({ page: 2, pages: 2, total: 2 })
  })

  it('never asks for more than 100 a page', async () => {
    await put('n1')
    await listNoticeHistory({ ...ALL, pageSize: 100000 }, NOW)
    expect(fakeDb.finds.at(-1)).toMatchObject({ take: 100 })
  })

  it('groups by the day of posting; equal times keep the newest post first', async () => {
    const same = new Date('2026-12-03T23:59:59.999Z')
    await put('late-1', { createdAt: same })
    await put('late-2', { createdAt: same })
    await put('next-day', { createdAt: new Date('2026-12-04T00:00:00.000Z') })
    const page = await listNoticeHistory(ALL, NOW)
    expect(page.days.map((d) => [d.day, d.rows.map((r) => r.id)])).toEqual([['2026-12-04', ['next-day']], ['2026-12-03', ['late-2', 'late-1']]])
  })

  it('describes each row: title, first message, update count, how long it took, who posted it', async () => {
    await put('open', { authorRef: 'user:7', authorName: 'sam', createdAt: ago(60_000) }, [{ text: 'Fibre is down.' }, { text: 'Team on site.' }])
    await resolved('done', 2 * DAY, { authorRef: 'telegram:99', authorName: 'T. Tech', places: { fibre: [{ id: 'r1', name: 'Northfield' }], towers: [] } })
    await put('legacy', { createdAt: ago(9 * DAY) })
    const rows = (await listNoticeHistory(ALL, NOW)).days.flatMap((d) => d.rows)
    expect(rows.find((r) => r.id === 'open')).toMatchObject({
      title: 'Fibre', typeLabel: 'Full outage', category: 'outage', text: 'Fibre is down.', updateCount: 1,
      ended: false, resolvedAfterMinutes: null, postedBy: 'sam', deleted: false,
    })
    expect(rows.find((r) => r.id === 'done')).toMatchObject({ title: 'Northfield', updateCount: 1, ended: true, resolvedAfterMinutes: 60, postedBy: 'Telegram: T. Tech' })
    expect(rows.find((r) => r.id === 'legacy')?.postedBy).toBe('Not recorded')
  })

  it('lists removed notices marked as removed, or leaves them out when asked to', async () => {
    await put('kept')
    await put('removed', { deletedAt: ago(1000), deletedBy: 'user:7', createdAt: ago(DAY) })
    const rows = (await listNoticeHistory(ALL, NOW)).days.flatMap((d) => d.rows)
    expect(rows.map((r) => [r.id, r.deleted])).toEqual([['kept', false], ['removed', true]])
    expect(idsOf(await listNoticeHistory({ ...ALL, includeDeleted: false }, NOW))).toEqual(['kept'])
  })

  it('filters by month, category and service, in the database', async () => {
    await put('dec-outage', { createdAt: new Date('2026-12-01T00:00:00.000Z') })
    await put('nov-outage', { createdAt: new Date('2026-11-30T23:59:59.999Z') })
    await put('nov-maint', { createdAt: new Date('2026-11-10T10:00:00.000Z'), category: 'maintenance', kind: 'planned', services: ['Wireless', 'Core'] })
    expect(idsOf(await listNoticeHistory({ ...ALL, month: '2026-12' }, NOW))).toEqual(['dec-outage'])
    expect(idsOf(await listNoticeHistory({ ...ALL, month: '2026-11' }, NOW))).toEqual(['nov-outage', 'nov-maint'])
    expect(idsOf(await listNoticeHistory({ ...ALL, category: 'maintenance' }, NOW))).toEqual(['nov-maint'])
    expect(idsOf(await listNoticeHistory({ ...ALL, service: 'Core' }, NOW))).toEqual(['nov-maint'])
    expect(idsOf(await listNoticeHistory({ ...ALL, month: '2026-11', category: 'outage', service: 'Fibre' }, NOW))).toEqual(['nov-outage'])
    expect(await listNoticeHistory({ ...ALL, month: '2025-01' }, NOW)).toMatchObject({ total: 0, days: [] })
    expect(fakeDb.finds.at(-1)).toMatchObject({ where: { createdAt: { gte: new Date('2026-11-01T00:00:00.000Z'), lt: new Date('2026-12-01T00:00:00.000Z') }, category: 'outage', services: { has: 'Fibre' } } })
  })

  it('searches older rows too: their search text is filled the first time someone searches', async () => {
    await put('cable', { area: 'Harbour Road' }, [{ text: 'Cable damaged by roadworks.' }, { text: 'Splicing under way.' }])
    await put('power', { places: { fibre: [], towers: [{ id: 't1', name: 'Hill Tower' }] } }, [{ text: 'Power failure at the site.' }])
    expect(fakeDb.state.notices.every((n) => n.searchText === '')).toBe(true)
    expect(idsOf(await listNoticeHistory({ ...ALL, q: 'SPLICING' }, NOW))).toEqual(['cable'])
    expect(idsOf(await listNoticeHistory({ ...ALL, q: 'harbour' }, NOW))).toEqual(['cable'])
    expect(idsOf(await listNoticeHistory({ ...ALL, q: 'hill tower' }, NOW))).toEqual(['power'])
    expect(idsOf(await listNoticeHistory({ ...ALL, q: 'full outage' }, NOW))).toEqual(['power', 'cable'])
    expect(idsOf(await listNoticeHistory({ ...ALL, q: 'nothing like this' }, NOW))).toEqual([])
    expect(fakeDb.state.notices.every((n) => n.searchText !== '')).toBe(true)
    // Filled once: later searches do not look for empty rows again.
    const fills = fakeDb.finds.filter((f) => (f.where as { searchText?: unknown }).searchText === '')
    expect(fills).toHaveLength(2)
  })

  it('searches for % and _ and a backslash as plain characters, not as wildcards', async () => {
    await put('percent', { searchText: 'speed is 100% down' })
    await put('plain', { searchText: 'speed is 1000 down', createdAt: ago(DAY) })
    await put('under', { searchText: 'node core_a is down', createdAt: ago(2 * DAY) })
    await put('dash', { searchText: 'node core-a is down', createdAt: ago(3 * DAY) })
    await put('slash', { searchText: 'path c:\\temp is full', createdAt: ago(4 * DAY) })
    expect(idsOf(await listNoticeHistory({ ...ALL, q: '100%' }, NOW))).toEqual(['percent'])
    expect(idsOf(await listNoticeHistory({ ...ALL, q: '%' }, NOW))).toEqual(['percent'])
    expect(idsOf(await listNoticeHistory({ ...ALL, q: 'core_a' }, NOW))).toEqual(['under'])
    expect(idsOf(await listNoticeHistory({ ...ALL, q: '_' }, NOW))).toEqual(['under'])
    expect(idsOf(await listNoticeHistory({ ...ALL, q: 'c:\\temp' }, NOW))).toEqual(['slash'])
    expect(fakeDb.finds.at(-1)).toMatchObject({ where: { searchText: { contains: 'c:\\\\temp' } } })
  })

  it('the fill never overwrites text a write has already stored', async () => {
    await put('n1', { searchText: 'stored by a write' })
    await put('n2')
    await ensureSearchText()
    expect(fakeDb.state.notices.map((n) => n.searchText)).toEqual(['stored by a write', 'fibre outage full outage fibre is down.'])
  })

  it('a failing fill does not stop the search; a failing read is one plain error', async () => {
    await put('n1', { searchText: 'fibre is down.' })
    fakeDb.failOn = (call) => (call === 'statusNotice.updateMany' || call === 'statusNotice.findMany' ? new Error('boom') : null)
    await expect(listNoticeHistory({ ...ALL, q: 'fibre' }, NOW)).rejects.toBeInstanceOf(HistoryUnavailableError)
    fakeDb.failOn = (call) => (call === 'statusNotice.count' ? new Error('connection refused at 10.0.0.5') : null)
    await expect(listNoticeHistory(ALL, NOW)).rejects.toThrow('The history could not be loaded just now.')
  })
})

describe('readNoticeTimeline', () => {
  it('gives the notice with every message it shows, and who posted it', async () => {
    await put('n1', { status: 'resolved', resolvedAt: ago(1000), authorRef: 'user:7', authorName: 'sam' }, [
      { text: 'Fibre is down.' },
      { text: 'Old closing.', closing: true, supersededAt: ago(5000) },
      { text: 'Team on site.' },
      { text: 'Fixed.', closing: true },
    ])
    const timeline = await readNoticeTimeline('n1')
    expect(timeline).toMatchObject({ postedBy: 'sam', deleted: false, deletedAt: null })
    expect(timeline?.notice.entries.map((e) => e.text)).toEqual(['Fibre is down.', 'Team on site.', 'Fixed.'])
  })

  it('still answers for a removed notice, marked as removed', async () => {
    const at = ago(1000)
    await put('gone', { deletedAt: at, deletedBy: 'user:7' })
    expect(await readNoticeTimeline('gone')).toMatchObject({ deleted: true, deletedAt: at.toISOString(), notice: { id: 'gone' } })
  })

  it('gives null for an unknown id and a plain error when the database fails', async () => {
    expect(await readNoticeTimeline("x' OR '1'='1")).toBeNull()
    fakeDb.failOn = () => new Error('boom')
    await expect(readNoticeTimeline('n1')).rejects.toBeInstanceOf(HistoryUnavailableError)
  })
})
