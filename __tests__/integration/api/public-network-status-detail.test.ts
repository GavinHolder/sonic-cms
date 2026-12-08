import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import type { Notice } from '@/lib/status-notices'
import { buildStatusView, parseNetworkStatus } from '@/lib/network-status'

// No feed address is set, so nothing is fetched: the states come from the notices alone.
const config = vi.hoisted(() => ({ value: { statusEnabled: true, statusPublicHistoryEnabled: true, statusFeedUrl: '', statusExtraServices: ['Voice'] } as Record<string, unknown> }))
vi.mock('@/lib/navbar-config-server', () => ({
  readNavbarConfig: vi.fn(async () => config.value),
  writeNavbarConfig: vi.fn(),
}))
const store = vi.hoisted(() => ({ notices: [] as unknown[] }))
vi.mock('@/lib/status-notices-server', () => ({
  readStatusNotices: vi.fn(async () => store.notices),
  applyNoticeOp: vi.fn(),
}))

// The status endpoint must never read the coverage map: any database call fails the test.
const db = vi.hoisted(() => ({ calls: 0 }))
vi.mock('@/lib/prisma', () => {
  const prisma = new Proxy({}, { get: () => { db.calls += 1; throw new Error('the status endpoint must not read the database') } })
  return { prisma, default: prisma }
})

import { GET } from '@/app/api/public/network-status/route'

const URL_ = 'http://localhost/api/public/network-status'
const recent = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString()

function notice(id: string, overrides: Partial<Notice> = {}): Notice {
  return {
    id, category: 'outage', kind: 'full', services: ['Voice'], area: '', status: 'open',
    createdAt: recent(2), resolvedAt: null, scheduledStart: null, scheduledEnd: null,
    entries: [{ id: 'e1', text: 'Voice is down.', at: recent(2) }],
    ...overrides,
  }
}

beforeEach(() => {
  config.value = { statusEnabled: true, statusPublicHistoryEnabled: true, statusFeedUrl: '', statusExtraServices: ['Voice'] }
  store.notices = [notice('open'), notice('done', { status: 'resolved', resolvedAt: recent(1) })]
  db.calls = 0
})

describe('GET /api/public/network-status — slim by default, full with ?detail=1', () => {
  it('default: the states (already combined with the notices) and no lists', async () => {
    const res = await GET(new NextRequest(URL_))
    const body = await res.json()
    expect(body.state).toBe('major')
    expect(body.groups).toEqual([{ name: 'Voice', state: 'major', since: null }])
    expect(body.notices).toEqual([])
    expect(body.activeIncidents).toEqual([])
    expect(body.recentIncidents).toEqual([])
    expect(JSON.stringify(body)).not.toContain('Voice is down')
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=30')
  })

  it('?detail=1: the same states plus the notices, without entry ids or the closing flag', async () => {
    const res = await GET(new NextRequest(`${URL_}?detail=1`))
    const body = await res.json()
    expect(body.state).toBe('major')
    expect(body.notices.map((n: { id: string }) => n.id)).toEqual(['open', 'done'])
    expect(Object.keys(body.notices[0].entries[0]).sort()).toEqual(['at', 'text'])
    expect(typeof body.generatedAt).toBe('string')
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=30')
  })

  it('?detail=1: a closed notice still travels as plain {text, at} entries, and the page builds its thread from them', async () => {
    store.notices = [
      notice('open', { entries: [{ id: 'e1', text: 'Voice is down.', at: recent(3) }, { id: 'e2', text: 'Engineers on site.', at: recent(2) }] }),
      notice('done', {
        status: 'resolved', resolvedAt: recent(1),
        entries: [{ id: 'e1', text: 'Voice was down.', at: recent(5) }, { id: 'e2', text: 'Restarting.', at: recent(4) }, { id: 'e3', text: 'All fixed.', at: recent(1), closing: true }],
      }),
    ]
    const body = await (await GET(new NextRequest(`${URL_}?detail=1`))).json()
    // The payload is what it always was: no entry ids, no closing flag, no new notice fields.
    expect(Object.keys(body.notices[1]).sort()).toEqual(
      ['area', 'category', 'createdAt', 'entries', 'id', 'kind', 'places', 'resolvedAt', 'scheduledEnd', 'scheduledStart', 'services', 'status'],
    )
    for (const n of body.notices) for (const e of n.entries) expect(Object.keys(e).sort()).toEqual(['at', 'text'])
    expect(JSON.stringify(body)).not.toContain('closing')

    const view = buildStatusView(parseNetworkStatus(body))
    expect(view.outages[0].thread?.opening.text).toBe('Voice is down.')
    expect(view.outages[0].thread?.updates.map((u) => [u.text, u.label])).toEqual([['Engineers on site.', 'UPDATE']])
    expect(view.resolved[0].thread?.opening.text).toBe('Voice was down.')
    expect(view.resolved[0].thread?.updates.map((u) => [u.text, u.label])).toEqual([['Restarting.', 'UPDATE'], ['All fixed.', 'RESOLVED']])
  })

  it('the slim answer has exactly the fields it always had', async () => {
    const body = await (await GET(new NextRequest(URL_))).json()
    expect(Object.keys(body).sort()).toEqual(['activeIncidents', 'banner', 'bannerStyle', 'checkedAt', 'generatedAt', 'groups', 'historyEnabled', 'notices', 'recentIncidents', 'state'])
    expect(JSON.stringify(body)).not.toContain('thread')
  })

  it.each(['?detail=0', '?detail=true', '?detail=', '?other=1'])('%s is the slim answer', async (query) => {
    const body = await (await GET(new NextRequest(`${URL_}${query}`))).json()
    expect(body.notices).toEqual([])
    expect(body.state).toBe('major')
  })

  it('detail sends every open notice but at most the 50 most recently resolved', async () => {
    store.notices = [
      ...Array.from({ length: 60 }, (_, i) => notice(`o${i}`)),
      ...Array.from({ length: 70 }, (_, i) => notice(`r${i}`, { status: 'resolved', resolvedAt: recent(i + 1) })),
    ]
    const body = await (await GET(new NextRequest(`${URL_}?detail=1`))).json()
    const ids: string[] = body.notices.map((n: { id: string }) => n.id)
    expect(ids.filter((id) => id.startsWith('o'))).toHaveLength(60)
    expect(ids.filter((id) => id.startsWith('r'))).toHaveLength(50)
    expect(ids).toContain('r49')
    expect(ids).not.toContain('r50')
  })

  it('the slim answer carries the website notices, filtered by the switches', async () => {
    store.notices = [
      notice('out', { area: 'Northfield' }),
      notice('maint', { category: 'maintenance', kind: 'emergency', services: ['Voice'] }),
      notice('info', { category: 'info', kind: null }),
      notice('done', { status: 'resolved', resolvedAt: recent(1) }),
    ]
    // All switches off (the default): nothing is sent.
    expect((await (await GET(new NextRequest(URL_))).json()).banner).toEqual([])

    config.value = { ...config.value, noticeShowOutages: true }
    const onlyOutages = (await (await GET(new NextRequest(URL_))).json()).banner
    expect(onlyOutages.map((b: { id: string }) => b.id)).toEqual(['out'])
    expect(Object.keys(onlyOutages[0]).sort()).toEqual(
      ['area', 'category', 'id', 'kind', 'phase', 'scheduledEnd', 'scheduledStart', 'services', 'summary', 'updatedAt'],
    )
    expect(onlyOutages[0]).toMatchObject({ category: 'outage', kind: 'full', phase: null, area: 'Northfield', summary: 'Voice is down.' })

    config.value = { ...config.value, noticeShowMaintenanceInProgress: true }
    const both = await (await GET(new NextRequest(URL_))).json()
    expect(both.banner.map((b: { id: string }) => b.id)).toEqual(['out', 'maint'])
    expect(both.notices).toEqual([])
    // The chosen style travels with the list, so a change reaches visitors on their next poll.
    expect(both.bannerStyle).toBe('bar')
    config.value = { ...config.value, noticeStyle: 'popup' }
    expect((await (await GET(new NextRequest(URL_))).json()).bannerStyle).toBe('popup')
    config.value = { ...config.value, noticeStyle: 'modal' }
    expect((await (await GET(new NextRequest(URL_))).json()).bannerStyle).toBe('bar')
    // Same list with ?detail=1.
    expect((await (await GET(new NextRequest(`${URL_}?detail=1`))).json()).banner).toHaveLength(2)
  })

  it('?detail=1 carries the places of each notice but no coverage map flag; the slim answer has neither', async () => {
    const places = { fibre: [{ id: 'r1', name: 'Northfield' }], towers: [{ id: 't1', name: 'Hilltop tower' }] }
    store.notices = [notice('where', { area: 'Riverside', places }), notice('plain')]

    const detail = await (await GET(new NextRequest(`${URL_}?detail=1`))).json()
    expect('coverageEnabled' in detail).toBe(false)
    expect(Object.keys(detail).sort()).toEqual(['activeIncidents', 'banner', 'bannerStyle', 'checkedAt', 'generatedAt', 'groups', 'historyEnabled', 'notices', 'recentIncidents', 'state'])
    expect(detail.notices[0].places).toEqual(places)
    expect(detail.notices[0].area).toBe('Riverside')
    // A notice stored before places existed (no `places` key at all) is sent with two empty lists.
    expect(detail.notices[1].places).toEqual({ fibre: [], towers: [] })

    // The page still builds its "where" block (Fibre areas / Wireless towers / Other) from them.
    const card = buildStatusView(parseNetworkStatus(detail)).outages.find((c) => c.where.length > 0)
    expect(card?.where).toEqual([
      { label: 'Fibre areas', names: ['Northfield'] },
      { label: 'Wireless towers', names: ['Hilltop tower'] },
      { label: 'Other', names: ['Riverside'] },
    ])

    const slim = await (await GET(new NextRequest(URL_))).json()
    expect('coverageEnabled' in slim).toBe(false)
    expect(slim.notices).toEqual([])
    expect(JSON.stringify(slim)).not.toContain('Hilltop')
  })

  it('the database is never read, even when a notice has places to show', async () => {
    store.notices = [notice('where', { places: { fibre: [{ id: 'r1', name: 'Northfield' }], towers: [] } })]
    await GET(new NextRequest(`${URL_}?detail=1`))
    await GET(new NextRequest(URL_))
    expect(db.calls).toBe(0)
  })

  it('the website notice line uses the places, then falls back to the services', async () => {
    config.value = { ...config.value, noticeShowOutages: true }
    store.notices = [notice('where', { places: { fibre: [{ id: 'r1', name: 'Northfield' }], towers: [{ id: 't1', name: 'Hilltop tower' }] } })]
    const [item] = (await (await GET(new NextRequest(URL_))).json()).banner
    expect(item.area).toBe('Northfield, Hilltop tower')
    expect(Object.keys(item).sort()).toEqual(
      ['area', 'category', 'id', 'kind', 'phase', 'scheduledEnd', 'scheduledStart', 'services', 'summary', 'updatedAt'],
    )
  })

  it('no website notices while the status feature itself is off, whatever the switches say', async () => {
    config.value = { statusEnabled: false, statusFeedUrl: '', noticeShowOutages: true, noticeShowMaintenanceInProgress: true, noticeShowMaintenanceUpcoming: true }
    expect((await (await GET(new NextRequest(URL_))).json()).banner).toEqual([])
  })

  it('switched off: unknown, nothing listed and not cached, with or without detail', async () => {
    config.value = { ...config.value, statusEnabled: false }
    for (const query of ['', '?detail=1']) {
      const res = await GET(new NextRequest(`${URL_}${query}`))
      const body = await res.json()
      expect(body.state).toBe('unknown')
      expect(body.notices).toEqual([])
      expect(res.headers.get('Cache-Control')).toBe('no-store')
    }
  })
})
