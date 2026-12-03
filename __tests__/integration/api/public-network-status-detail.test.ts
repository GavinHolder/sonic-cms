import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import type { Notice } from '@/lib/status-notices'

// No feed address is set, so nothing is fetched: the states come from the notices alone.
const config = vi.hoisted(() => ({ value: { statusEnabled: true, statusFeedUrl: '', statusExtraServices: ['Voice'] } as Record<string, unknown> }))
vi.mock('@/lib/navbar-config-server', () => ({
  readNavbarConfig: vi.fn(async () => config.value),
  writeNavbarConfig: vi.fn(),
}))
const store = vi.hoisted(() => ({ notices: [] as unknown[] }))
vi.mock('@/lib/status-notices-server', () => ({
  readStatusNotices: vi.fn(async () => store.notices),
  changeStatusNotices: vi.fn(),
}))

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
  config.value = { statusEnabled: true, statusFeedUrl: '', statusExtraServices: ['Voice'] }
  store.notices = [notice('open'), notice('done', { status: 'resolved', resolvedAt: recent(1) })]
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
