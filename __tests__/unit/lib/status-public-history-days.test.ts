import { describe, it, expect } from 'vitest'
import { daysLabel, publicHistoryDays, toPublicNotices, type Notice } from '@/lib/status-notices'
import { emptyResolvedPage, parseResolvedPage, resolvedPageUrl, resolvedRowCard } from '@/lib/status-history-public'

const NOW = '2026-12-04T12:00:00.000Z'
const DAY = 24 * 60 * 60 * 1000
const ago = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString()

function ended(id: string, msAgo: number): Notice {
  return {
    id, category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] }, status: 'resolved',
    createdAt: ago(msAgo + 60_000), resolvedAt: ago(msAgo), scheduledStart: null, scheduledEnd: null,
    entries: [{ id: 'e1', text: 'Down.', at: ago(msAgo + 60_000) }, { id: 'e2', text: 'Fixed.', at: ago(msAgo), closing: true }],
  }
}

describe('publicHistoryDays — the admin setting, on write and on read', () => {
  it('defaults to 30 when missing or not a number', () => {
    for (const value of [undefined, null, NaN, Infinity, -Infinity, '', 'abc', 'thirty', '12 days', {}, [], true]) expect(publicHistoryDays(value), String(value)).toBe(30)
  })

  it('keeps a whole number from 1 to 30', () => {
    expect(publicHistoryDays(1)).toBe(1)
    expect(publicHistoryDays(14)).toBe(14)
    expect(publicHistoryDays(30)).toBe(30)
    expect(publicHistoryDays('21')).toBe(21)
    expect(publicHistoryDays(' 7 ')).toBe(7)
  })

  it('brings a number outside the range to the nearest end and drops fractions', () => {
    expect(publicHistoryDays(0)).toBe(1)
    expect(publicHistoryDays(-5)).toBe(1)
    expect(publicHistoryDays(31)).toBe(30)
    expect(publicHistoryDays(365)).toBe(30)
    expect(publicHistoryDays(1e9)).toBe(30)
    expect(publicHistoryDays('0')).toBe(1)
    expect(publicHistoryDays('31')).toBe(30)
    expect(publicHistoryDays(7.9)).toBe(7)
  })

  it('writes the day count in words', () => {
    expect(daysLabel(1)).toBe('1 day')
    expect(daysLabel(30)).toBe('30 days')
  })
})

describe('toPublicNotices — the cut-off follows the setting', () => {
  const notices = [ended('d1', DAY), ended('d7', 7 * DAY), ended('d7plus', 7 * DAY + 1), ended('d30', 30 * DAY), ended('d30plus', 30 * DAY + 1), ended('d365', 365 * DAY)]
  const ids = (days?: number) => toPublicNotices(notices, NOW, days).map((n) => n.id)

  it('is 30 days when no setting is passed (unchanged)', () => {
    expect(ids()).toEqual(['d1', 'd7', 'd7plus', 'd30'])
  })

  it('includes a notice that ended exactly N days ago and leaves out one a moment older', () => {
    expect(ids(7)).toEqual(['d1', 'd7'])
    expect(ids(1)).toEqual(['d1'])
    expect(ids(30)).toEqual(['d1', 'd7', 'd7plus', 'd30'])
  })

  it('can never be widened past 30 days or narrowed below 1', () => {
    expect(ids(31)).toEqual(ids(30))
    expect(ids(100000)).toEqual(ids(30))
    expect(ids(0)).toEqual(ids(1))
    expect(ids(NaN)).toEqual(ids(30))
  })
})

describe('the public resolved page on the wire', () => {
  it('an empty page carries the window, clamped', () => {
    expect(emptyResolvedPage(NOW)).toEqual({ page: 1, pages: 1, total: 0, perPage: 10, windowDays: 30, generatedAt: NOW, days: [] })
    expect(emptyResolvedPage(NOW, true, 7)).toMatchObject({ windowDays: 7, unavailable: true })
    expect(emptyResolvedPage(NOW, false, 9999).windowDays).toBe(30)
  })

  it('builds the address of a page', () => {
    expect(resolvedPageUrl(1, null)).toBe('/api/public/network-status/resolved?page=1')
    expect(resolvedPageUrl(3, 'Fibre & Voice')).toBe('/api/public/network-status/resolved?page=3&service=Fibre+%26+Voice')
  })

  it('reads a page again before it is drawn: bad rows and unknown row types are left out', () => {
    const notice = toPublicNotices([ended('n1', DAY)], NOW)[0]
    const page = parseResolvedPage({
      page: 2, pages: 4, total: 31, perPage: 10, windowDays: 14, generatedAt: NOW,
      days: [
        { day: '2026-12-03', rows: [
          { type: 'notice', notice: { ...notice, authorName: 'sam' } },
          { type: 'incident', id: 'f1', service: 'Fibre', startedAt: '2026-12-03 09:00:00', endedAt: '2026-12-03 09:10:00' },
          { type: 'incident', id: 'f2', service: 'Fibre', startedAt: 'yesterday', endedAt: '2026-12-03 09:10:00' },
          { type: 'blips', service: 'Fibre', items: [] },
          { type: 'notice', notice: { id: 'broken' } },
          'nonsense',
        ] },
        { day: '2026-12-02', rows: [] },
        null,
      ],
    })
    expect(page).toMatchObject({ page: 2, pages: 4, total: 31, perPage: 10, windowDays: 14, generatedAt: NOW })
    expect(page?.days).toHaveLength(1)
    expect(page?.days[0].rows.map((r) => r.type)).toEqual(['notice', 'incident'])
    expect(JSON.stringify(page)).not.toContain('sam')
  })

  it('refuses an answer that is not a page', () => {
    for (const bad of [null, 'x', [], {}, { days: [] }, { page: 1, pages: 1, total: 0, perPage: 10, generatedAt: 'never', days: [] }, { page: -1, pages: 1, total: 0, perPage: 10, generatedAt: NOW, days: [] }]) {
      expect(parseResolvedPage(bad)).toBeNull()
    }
    expect(parseResolvedPage({ page: 1, pages: 1, total: 0, perPage: 10, generatedAt: NOW, windowDays: 'x', days: [] })?.windowDays).toBe(30)
  })

  it('draws a row with the same card builder as the rest of the status page', () => {
    const notice = toPublicNotices([ended('n1', DAY)], NOW)[0]
    const card = resolvedRowCard({ type: 'notice', notice }, NOW)
    expect(card).toMatchObject({ key: 'notice-n1', source: 'notice', stateLine: 'Resolved • Fibre', tone: 'ok' })
    expect(card?.thread?.updates.at(-1)).toMatchObject({ label: 'RESOLVED', text: 'Fixed.' })

    const feed = resolvedRowCard({ type: 'incident', id: 'f1', service: 'Core', startedAt: '2026-12-03 09:00:00', endedAt: '2026-12-03 09:10:00' }, NOW)
    expect(feed).toMatchObject({ key: 'incident-f1', source: 'feed', title: 'Core', stateLine: 'Resolved • Core', thread: null })
    expect(feed?.entries[0].text).toBe('Resolved after 10 minutes. Service was restored at 09:10.')

    // Reopened since the server answered: it is not a resolved card any more.
    expect(resolvedRowCard({ type: 'notice', notice: { ...notice, status: 'open', resolvedAt: null } }, NOW)).toBeNull()
  })
})
