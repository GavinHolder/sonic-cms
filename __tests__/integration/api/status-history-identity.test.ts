import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// With the roll-up off and the timezone on UTC (the defaults), the public
// "Resolved" answer and what the page draws from it must be exactly what
// v1.85.0 gave. Both snapshots below were recorded on v1.85.0 itself, before
// the roll-up existed, and must never be re-recorded.
vi.mock('@/lib/prisma', async () => {
  const { fakeDb } = await import('../../helpers/fake-status-db')
  return { prisma: fakeDb.client, default: fakeDb.client }
})

import { fakeDb, resetNoticeMemory } from '../../helpers/fake-status-db'
import { readResolvedPage } from '@/lib/status-history-server'
import { parseResolvedPage } from '@/lib/status-history-public'
import type { StatusCard } from '@/lib/network-status'
import ResolvedHistory from '@/app/network-status/ResolvedHistory'
import { defaultNavbarConfig } from '@/lib/navbar-config'
import { historySettings } from '@/lib/status-history'

const NOW = new Date('2026-12-04T12:00:00.000Z')
const HOUR = 60 * 60 * 1000
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const wall = (date: Date) => date.toISOString().slice(0, 19).replace('T', ' ')

async function resolved(id: string, msAgo: number): Promise<void> {
  const createdAt = ago(msAgo + HOUR)
  await fakeDb.client.statusNotice.create({
    data: {
      id, category: 'outage', kind: 'full', services: ['Fibre'], area: 'North', places: { fibre: [], towers: [] }, status: 'resolved',
      createdAt, resolvedAt: ago(msAgo), scheduledStart: null, scheduledEnd: null,
    },
  })
  await fakeDb.client.statusNoticeEntry.create({ data: { noticeId: id, id: 'e0', seq: 0, text: `${id} is down.`, at: createdAt, closing: false, supersededAt: null } })
  await fakeDb.client.statusNoticeEntry.create({ data: { noticeId: id, id: 'e1', seq: 1, text: 'Fixed.', at: ago(msAgo), closing: true, supersededAt: null } })
}

async function feed(service: string, endedMsAgo: number, seconds: number): Promise<void> {
  const ended = ago(endedMsAgo)
  const started = new Date(ended.getTime() - seconds * 1000)
  await fakeDb.client.statusFeedIncident.createMany({
    data: [{ service, serviceKey: service.toLowerCase(), startedAt: wall(started), endedAt: wall(ended), endedUtc: ended, seconds, dayKey: wall(started).slice(0, 10) }],
  })
}

/** Staff notices, long incidents and short blips over three days, two services. */
async function seed(): Promise<void> {
  await resolved('n-today', 2 * HOUR)
  await resolved('n-yesterday', 26 * HOUR)
  await feed('Fibre', 1 * HOUR, 45)
  await feed('Fibre', 3 * HOUR, 110)
  await feed('Wireless', 4 * HOUR, 30)
  await feed('Fibre', 5 * HOUR, 1800)
  await feed('Fibre', 25 * HOUR, 60)
  await feed('Core', 50 * HOUR, 299)
}

const drawCard = (card: StatusCard) =>
  createElement('article', { key: card.key, 'data-key': card.key }, `${card.title} | ${card.entries.map((entry) => entry.text).join(' / ')}`)

function draw(data: NonNullable<ReturnType<typeof parseResolvedPage>>): string {
  return renderToStaticMarkup(createElement(ResolvedHistory, {
    query: { data, last: data, isLoading: false, isError: false, retry: () => undefined },
    service: null,
    onPage: () => undefined,
    renderCard: drawCard,
    fallbackCards: [],
  }))
}

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fakeDb.reset()
  resetNoticeMemory()
  await seed()
})
afterEach(() => vi.restoreAllMocks())

describe('roll-up off, timezone UTC: identical to v1.85.0', () => {
  it('the public answer is byte for byte the v1.85.0 answer', async () => {
    const page = await readResolvedPage({ page: 1, service: null, now: NOW })
    expect(JSON.stringify(page)).toMatchInlineSnapshot(`"{"page":1,"pages":1,"total":8,"perPage":10,"windowDays":30,"generatedAt":"2026-12-04T12:00:00.000Z","days":[{"day":"2026-12-04","rows":[{"type":"incident","id":"feed-1-fibre","service":"Fibre","startedAt":"2026-12-04 10:59:15","endedAt":"2026-12-04 11:00:00"},{"type":"notice","notice":{"id":"n-today","category":"outage","kind":"full","services":["Fibre"],"area":"North","places":{"fibre":[],"towers":[]},"status":"resolved","createdAt":"2026-12-04T09:00:00.000Z","resolvedAt":"2026-12-04T10:00:00.000Z","scheduledStart":null,"scheduledEnd":null,"entries":[{"text":"n-today is down.","at":"2026-12-04T09:00:00.000Z"},{"text":"Fixed.","at":"2026-12-04T10:00:00.000Z"}]}},{"type":"incident","id":"feed-2-fibre","service":"Fibre","startedAt":"2026-12-04 08:58:10","endedAt":"2026-12-04 09:00:00"},{"type":"incident","id":"feed-3-wireless","service":"Wireless","startedAt":"2026-12-04 07:59:30","endedAt":"2026-12-04 08:00:00"},{"type":"incident","id":"feed-4-fibre","service":"Fibre","startedAt":"2026-12-04 06:30:00","endedAt":"2026-12-04 07:00:00"}]},{"day":"2026-12-03","rows":[{"type":"incident","id":"feed-5-fibre","service":"Fibre","startedAt":"2026-12-03 10:59:00","endedAt":"2026-12-03 11:00:00"},{"type":"notice","notice":{"id":"n-yesterday","category":"outage","kind":"full","services":["Fibre"],"area":"North","places":{"fibre":[],"towers":[]},"status":"resolved","createdAt":"2026-12-03T09:00:00.000Z","resolvedAt":"2026-12-03T10:00:00.000Z","scheduledStart":null,"scheduledEnd":null,"entries":[{"text":"n-yesterday is down.","at":"2026-12-03T09:00:00.000Z"},{"text":"Fixed.","at":"2026-12-03T10:00:00.000Z"}]}}]},{"day":"2026-12-02","rows":[{"type":"incident","id":"feed-6-core","service":"Core","startedAt":"2026-12-02 09:55:01","endedAt":"2026-12-02 10:00:00"}]}]}"`)
  })

  it('the Resolved tab draws byte for byte the v1.85.0 markup', async () => {
    const page = parseResolvedPage(JSON.parse(JSON.stringify(await readResolvedPage({ page: 1, service: null, now: NOW }))))
    expect(page).not.toBeNull()
    expect(draw(page!)).toMatchInlineSnapshot(`"<p class="_historyLine_23a62c" tabindex="-1">Resolved in the last 30 days. Showing 1 to 8 of 8.</p><div aria-busy="false"><div><h3 class="_day_23a62c">Today · Friday 4 December 2026<span class="_dayCount_23a62c">5 entries</span></h3><article data-key="incident-feed-1-fibre">Fibre | Resolved after 1 minute. Service was restored at 11:00.</article><article data-key="notice-n-today">North | Fixed. / n-today is down.</article><article data-key="incident-feed-2-fibre">Fibre | Resolved after 2 minutes. Service was restored at 09:00.</article><article data-key="incident-feed-3-wireless">Wireless | Resolved after 1 minute. Service was restored at 08:00.</article><article data-key="incident-feed-4-fibre">Fibre | Resolved after 30 minutes. Service was restored at 07:00.</article></div><div><h3 class="_day_23a62c">Yesterday · Thursday 3 December 2026<span class="_dayCount_23a62c">2 entries</span></h3><article data-key="incident-feed-5-fibre">Fibre | Resolved after 1 minute. Service was restored at 11:00.</article><article data-key="notice-n-yesterday">North | Fixed. / n-yesterday is down.</article></div><div><h3 class="_day_23a62c">Wednesday 2 December 2026<span class="_dayCount_23a62c">1 entry</span></h3><article data-key="incident-feed-6-core">Core | Resolved after 5 minutes. Service was restored at 10:00.</article></div></div>"`)
  })

  it('the default settings, given outright, change nothing in the answer or on the page', async () => {
    const plain = await readResolvedPage({ page: 1, service: null, now: NOW })
    const settings = historySettings(defaultNavbarConfig)
    expect(settings).toEqual({ rule: { enabled: false, minutes: 5 }, timezone: 'UTC' })
    const withDefaults = await readResolvedPage({ page: 1, service: null, now: NOW, ...settings })
    expect(JSON.stringify(withDefaults)).toBe(JSON.stringify(plain))
    // Roll-up off with any limit, and a timezone that is not known, are the same again.
    const odd = await readResolvedPage({ page: 1, service: null, now: NOW, rule: { enabled: false, minutes: 15 }, timezone: 'Mars/Phobos' })
    expect(JSON.stringify(odd)).toBe(JSON.stringify(plain))
    expect(draw(parseResolvedPage(JSON.parse(JSON.stringify(withDefaults)))!)).toBe(draw(parseResolvedPage(JSON.parse(JSON.stringify(plain)))!))
  })
})

describe('roll-up on: what the Resolved tab draws', () => {
  it('a group is one entry with a closed, keyboard-operable list of its times, and no <section>', async () => {
    const page = parseResolvedPage(JSON.parse(JSON.stringify(await readResolvedPage({ page: 1, service: null, now: NOW, rule: { enabled: true, minutes: 5 } }))))!
    const html = draw(page)
    expect(html).toContain('Resolved in the last 30 days. Showing 1 to 7 of 7.')
    // Today: the notice, the 30 minute incident, and one group each for Fibre and Wireless.
    expect(html).toContain('>4 entries</span>')
    expect(html).toContain('Fibre: 2 brief interruptions')
    expect(html).toContain('Each lasted under 5 minutes.')
    expect(html).not.toContain('by itself')
    expect(html).toContain('Wireless: 1 brief interruption')
    expect(html).toContain('Core: 1 brief interruption')
    // 299 seconds in a group of "under 5 minutes" reads 4 min, not a rounded-up 5.
    expect(html).toContain('<li>09:55 · 4 min</li>')
    expect(html).not.toContain('<section')
    const buttons = html.match(/<button[^>]*>/g) ?? []
    expect(buttons).toHaveLength(4)
    for (const button of buttons) {
      expect(button).toContain('type="button"')
      expect(button).toContain('aria-expanded="false"')
      const controls = /aria-controls="([^"]+)"/.exec(button)?.[1]
      expect(controls).toBeTruthy()
      // The list it opens is in the page, hidden until asked for.
      expect(html).toMatch(new RegExp(`<ul id="${controls}"[^>]*hidden`))
    }
    expect(html).toContain('<li>10:59 · under 1 min</li><li>08:58 · 1 min</li>')
    // The short incidents no longer have a card each; the long one and the notices still do.
    expect(html.match(/<article data-key="incident-/g)).toHaveLength(1)
    expect(html.match(/<article data-key="notice-/g)).toHaveLength(2)
  })
})
