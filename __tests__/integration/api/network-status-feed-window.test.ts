import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// The live status answer with a monitoring feed: the feed's ended incidents follow
// the "how long visitors see resolved notices" setting, like the staff notices do.
const config = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('@/lib/navbar-config-server', () => ({
  readNavbarConfig: vi.fn(async () => config.value),
  writeNavbarConfig: vi.fn(),
}))
vi.mock('@/lib/status-notices-server', () => ({
  readStatusNotices: vi.fn(async () => []),
  applyNoticeOp: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {}, default: {} }))
// Storing the feed's incidents is not part of this answer.
vi.mock('@/lib/status-feed-incidents', async (original) => ({
  ...(await original<typeof import('@/lib/status-feed-incidents')>()),
  persistFeedIncidents: vi.fn(),
}))

import { getNetworkStatus } from '@/lib/network-status-fetch'

const DAY = 24 * 60 * 60 * 1000
const wall = (msAgo: number) => new Date(Date.now() - msAgo).toISOString().slice(0, 19).replace('T', ' ')
const ended = (group: string, daysAgo: number) => ({ group, started_at: wall(daysAgo * DAY + 600_000), ended_at: wall(daysAgo * DAY) })

const FEED = {
  state: 'up',
  groups: [{ name: 'Fibre', state: 'up', since: null }],
  active_incidents: [],
  recent_incidents: [ended('Fibre', 2), ended('Core', 10), ended('Voice', 40)],
}
const SENT = FEED.recent_incidents.map((i) => ({ group: i.group, startedAt: i.started_at, endedAt: i.ended_at }))

const withDays = (days?: unknown) => ({
  statusEnabled: true, statusPublicHistoryEnabled: true,
  // An address by number, so no name is looked up.
  statusFeedUrl: 'https://93.184.216.34/status.json',
  ...(days === undefined ? {} : { statusPublicHistoryDays: days }),
})

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(FEED), { status: 200, headers: { 'Content-Type': 'application/json' } })))
})
afterEach(() => vi.unstubAllGlobals())

describe('getNetworkStatus — the feed’s ended incidents and the history setting', () => {
  it('at 30 days, and with no setting, the detail answer is the feed list exactly as before', async () => {
    config.value = withDays()
    const unset = (await getNetworkStatus({ detail: true })).status
    expect(JSON.stringify(unset.recentIncidents)).toBe(JSON.stringify(SENT))
    config.value = withDays(30)
    const thirty = (await getNetworkStatus({ detail: true })).status
    expect(JSON.stringify(thirty.recentIncidents)).toBe(JSON.stringify(SENT))
    expect(Object.keys(thirty)).toEqual(Object.keys(unset))
    expect(JSON.stringify({ ...thirty, generatedAt: '' })).toBe(JSON.stringify({ ...unset, generatedAt: '' }))
  })

  it('below 30 days the detail answer leaves out feed incidents that ended before the cut-off', async () => {
    config.value = withDays(7)
    const week = (await getNetworkStatus({ detail: true })).status
    expect(week.recentIncidents.map((i) => i.group)).toEqual(['Fibre'])
    config.value = withDays(14)
    expect((await getNetworkStatus({ detail: true })).status.recentIncidents.map((i) => i.group)).toEqual(['Fibre', 'Core'])
  })

  it('the slim answer and the states do not depend on the setting', async () => {
    config.value = withDays(30)
    const slim30 = (await getNetworkStatus()).status
    const full30 = (await getNetworkStatus({ detail: true })).status
    config.value = withDays(1)
    const slim1 = (await getNetworkStatus()).status
    const full1 = (await getNetworkStatus({ detail: true })).status
    expect(slim1.recentIncidents).toEqual([])
    expect(JSON.stringify({ ...slim1, generatedAt: '' })).toBe(JSON.stringify({ ...slim30, generatedAt: '' }))
    expect({ state: full1.state, groups: full1.groups, banner: full1.banner }).toEqual({ state: full30.state, groups: full30.groups, banner: full30.banner })
    expect(full1.recentIncidents).toEqual([])
  })
})
