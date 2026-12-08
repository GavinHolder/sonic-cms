import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import type { Notice } from '@/lib/status-notices'

// The public status page is for ACTIVE status only unless the admin switches
// history on (statusPublicHistoryEnabled, off by default). The server is the gate:
// with it off, no public answer holds anything that has ended.
const config = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('@/lib/navbar-config-server', () => ({
  readNavbarConfig: vi.fn(async () => config.value),
  writeNavbarConfig: vi.fn(),
}))
const store = vi.hoisted(() => ({ notices: [] as unknown[] }))
vi.mock('@/lib/status-notices-server', () => ({
  readStatusNotices: vi.fn(async () => store.notices),
  applyNoticeOp: vi.fn(),
}))
// Neither answer may read the database while history is off: any call fails the test.
const db = vi.hoisted(() => ({ calls: 0 }))
vi.mock('@/lib/prisma', () => {
  const prisma = new Proxy({}, { get: () => { db.calls += 1; throw new Error('must not read the database') } })
  return { prisma, default: prisma }
})
vi.mock('@/lib/status-feed-incidents', async (original) => ({
  ...(await original<typeof import('@/lib/status-feed-incidents')>()),
  persistFeedIncidents: vi.fn(),
}))

import { GET as statusGET } from '@/app/api/public/network-status/route'
import { GET as resolvedGET } from '@/app/api/public/network-status/resolved/route'
import { buildStatusView, parseNetworkStatus } from '@/lib/network-status'
import { parseResolvedPage } from '@/lib/status-history-public'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString()
const wall = (msAgo: number) => iso(msAgo).slice(0, 19).replace('T', ' ')
const ENDED_PHOTO = '22222222-2222-4222-8222-222222222222'

function notice(id: string, over: Partial<Notice> = {}): Notice {
  return {
    id, category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] }, status: 'open',
    createdAt: iso(2 * HOUR), resolvedAt: null, scheduledStart: null, scheduledEnd: null,
    entries: [{ id: 'e1', text: `${id} is down.`, at: iso(2 * HOUR) }], ...over,
  }
}
const ended = (id: string, msAgo: number, over: Partial<Notice> = {}): Notice =>
  notice(id, {
    status: 'resolved', createdAt: iso(msAgo + HOUR), resolvedAt: iso(msAgo),
    entries: [
      { id: 'e1', text: `${id} was down.`, at: iso(msAgo + HOUR), media: [{ id: ENDED_PHOTO, kind: 'image', width: 64, height: 48 }] },
      { id: 'e2', text: `${id} closing words.`, at: iso(msAgo), closing: true },
    ],
    ...over,
  })

const FEED = {
  state: 'operational',
  groups: [{ name: 'Fibre', state: 'operational', since: null }, { name: 'Wireless', state: 'operational', since: null }],
  active_incidents: [],
  // One short enough to be rolled up as a "short interruption", one long.
  recent_incidents: [
    { group: 'Wireless', started_at: wall(3 * HOUR), ended_at: wall(3 * HOUR - 60_000) },
    { group: 'Fibre', started_at: wall(2 * DAY), ended_at: wall(2 * DAY - HOUR) },
  ],
}
const BASE = { statusEnabled: true, statusFeedUrl: 'https://93.184.216.34/status.json', statusBlipRollup: true, statusBlipMinutes: 5 }
const ENDED = [
  ended('just-now', 0),
  ended('yesterday', 20 * HOUR, { services: ['Wireless'] }),
  notice('maint-auto-closed', { category: 'maintenance', kind: 'planned', services: ['Wireless'], scheduledStart: iso(3 * DAY), scheduledEnd: iso(2 * DAY) }),
  notice('maint-cleared', { category: 'maintenance', kind: 'planned', status: 'resolved', resolvedAt: iso(HOUR), scheduledStart: iso(5 * HOUR), scheduledEnd: iso(HOUR) }),
]
const ACTIVE = [
  notice('maint-soon', { category: 'maintenance', kind: 'planned', scheduledStart: iso(-DAY), scheduledEnd: iso(-DAY - HOUR) }),
  notice('maint-now', { category: 'maintenance', kind: 'planned', services: ['Wireless'], scheduledStart: iso(HOUR), scheduledEnd: iso(-HOUR) }),
]

const detail = async () => (await statusGET(new NextRequest('http://localhost/api/public/network-status?detail=1'))).json()
const slim = async () => (await statusGET(new NextRequest('http://localhost/api/public/network-status'))).json()
const still = (body: Record<string, unknown>) => JSON.stringify({ ...body, generatedAt: '', checkedAt: '' })

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(FEED), { status: 200, headers: { 'Content-Type': 'application/json' } })))
  config.value = { ...BASE }
  store.notices = [...ENDED, ...ACTIVE]
  db.calls = 0
})
afterEach(() => vi.unstubAllGlobals())

describe('history off (the default): the status answer is active only', () => {
  it('nothing saved: no ended notice, no resolved feed incident, and the flag says so', async () => {
    const body = await detail()
    expect(body.historyEnabled).toBe(false)
    expect(body.notices.map((n: { id: string }) => n.id)).toEqual(['maint-soon', 'maint-now'])
    expect(body.recentIncidents).toEqual([])
    const sent = JSON.stringify(body)
    for (const gone of ['just-now', 'yesterday', 'maint-auto-closed', 'maint-cleared', 'closing words', ENDED_PHOTO, '"resolved"']) expect(sent, gone).not.toContain(gone)
    // What the page builds from it: no resolved card of any kind.
    const view = buildStatusView(parseNetworkStatus(body))
    expect(view.resolved).toEqual([])
    expect(view.maintenance.map((c) => c.key)).toEqual(['notice-maint-now', 'notice-maint-soon'])
    expect((await slim()).historyEnabled).toBe(false)
    expect(db.calls).toBe(0)
  })

  it('a saved value that is not a real true is off too', async () => {
    for (const value of [false, 'true', 1, 'on', null, {}]) {
      config.value = { ...BASE, statusPublicHistoryEnabled: value, statusPublicHistoryDays: 30 }
      const body = await detail()
      expect([body.historyEnabled, body.recentIncidents.length, body.notices.length], String(value)).toEqual([false, 0, 2])
    }
  })

  it('an ended notice has no effect on the overall state, the services or the website notice', async () => {
    const withEnded = await detail()
    store.notices = [...ACTIVE]
    const without = await detail()
    expect(still(withEnded)).toBe(still(without))
    expect(withEnded.state).toBe('maintenance')
    expect(withEnded.groups).toEqual([{ name: 'Fibre', state: 'operational', since: null }, { name: 'Wireless', state: 'maintenance', since: null }])
    // And with nothing active at all: the all-clear, whatever ended before.
    store.notices = [...ENDED]
    const clear = await detail()
    expect([clear.state, clear.notices, clear.recentIncidents]).toEqual(['operational', [], []])
    expect(clear.groups.every((g: { state: string }) => g.state === 'operational')).toBe(true)
  })

  it('the moment staff resolve a notice it is out of the answer and the service is back to normal', async () => {
    const open = notice('n1')
    store.notices = [open]
    const before = await detail()
    expect([before.state, before.notices.length]).toEqual(['major', 1])
    store.notices = [{ ...open, status: 'resolved', resolvedAt: new Date().toISOString(), entries: [...open.entries, { id: 'e2', text: 'Fixed.', at: new Date().toISOString(), closing: true }] }]
    const after = await detail()
    expect([after.state, after.notices, after.recentIncidents]).toEqual(['operational', [], []])
    expect(JSON.stringify(after)).not.toContain('n1')
  })
})

describe('history off: the resolved list', () => {
  const get = (query = '') => resolvedGET(new NextRequest(`http://localhost/api/public/network-status/resolved${query}`))

  it('is an empty, well-formed, uncached page and the history is never read', async () => {
    for (const query of ['', '?page=3', '?service=Fibre']) {
      const res = await get(query)
      expect(res.status).toBe(200)
      expect(res.headers.get('Cache-Control')).toBe('no-store')
      const body = await res.json()
      expect(body).toMatchObject({ page: 1, pages: 1, total: 0, perPage: 10, days: [] })
      expect(body.unavailable).toBeUndefined()
      expect(parseResolvedPage(body)).toMatchObject({ total: 0, days: [] })
    }
    expect(db.calls).toBe(0)
  })

  it('still refuses a malformed request', async () => {
    expect((await get('?page=0')).status).toBe(400)
  })
})

describe('history on: the answer is what it was before the switch existed', () => {
  it('ended notices and the feed’s resolved incidents are sent, for the saved days', async () => {
    config.value = { ...BASE, statusPublicHistoryEnabled: true }
    const body = await detail()
    expect(body.historyEnabled).toBe(true)
    expect(body.notices.map((n: { id: string }) => n.id)).toEqual([...ENDED, ...ACTIVE].map((n) => n.id))
    expect(body.recentIncidents.map((i: { group: string }) => i.group)).toEqual(['Wireless', 'Fibre'])
    expect(JSON.stringify(body)).toContain(ENDED_PHOTO)
    expect(buildStatusView(parseNetworkStatus(body)).resolved).toHaveLength(6)

    config.value = { ...BASE, statusPublicHistoryEnabled: true, statusPublicHistoryDays: 1 }
    const day = await detail()
    expect(day.notices.map((n: { id: string }) => n.id)).toEqual(['just-now', 'yesterday', 'maint-cleared', 'maint-soon', 'maint-now'])
    expect(day.recentIncidents.map((i: { group: string }) => i.group)).toEqual(['Wireless'])
  })

  it('the states, services and website notice are the same with history on and off', async () => {
    const off = await detail()
    config.value = { ...BASE, statusPublicHistoryEnabled: true }
    const on = await detail()
    const states = (b: Record<string, unknown>) => ({ state: b.state, groups: b.groups, activeIncidents: b.activeIncidents, banner: b.banner, bannerStyle: b.bannerStyle })
    expect(states(on)).toEqual(states(off))
  })
})
