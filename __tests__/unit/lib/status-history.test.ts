import { describe, it, expect } from 'vitest'
import {
  buildResolvedRows,
  dayKeyOf,
  dayLabel,
  durationLabel,
  groupByDay,
  monthLabel,
  monthRange,
  pageByDay,
  pageInfo,
  pageNumbers,
  pageRangeLabel,
  type FeedIncidentRef,
} from '@/lib/status-history'

const incident = (id: string, endedUtc: string, service = 'Fibre'): FeedIncidentRef => ({
  id, service, startedAt: '2026-12-03 09:00:00', endedAt: '2026-12-03 09:10:00', endedUtc, seconds: 600,
})

describe('dayKeyOf / dayLabel', () => {
  it('gives the UTC calendar day, on both sides of midnight', () => {
    expect(dayKeyOf('2026-12-02T23:59:59.999Z')).toBe('2026-12-02')
    expect(dayKeyOf('2026-12-03T00:00:00.000Z')).toBe('2026-12-03')
    expect(dayKeyOf(Date.UTC(2026, 0, 1))).toBe('2026-01-01')
    expect(dayKeyOf(new Date('2026-12-31T23:00:00+02:00'))).toBe('2026-12-31')
  })

  it('takes another zone through the same function (the one place a site time zone plugs in)', () => {
    expect(dayKeyOf('2026-12-02T23:30:00.000Z', 'Africa/Johannesburg')).toBe('2026-12-03')
  })

  it('gives "" for a time that cannot be read', () => {
    expect(dayKeyOf('not a time')).toBe('')
    expect(dayKeyOf(NaN)).toBe('')
  })

  it('labels today, yesterday and older days', () => {
    expect(dayLabel('2026-12-03', '2026-12-03')).toBe('Today · Thursday 3 December 2026')
    expect(dayLabel('2026-12-02', '2026-12-03')).toBe('Yesterday · Wednesday 2 December 2026')
    expect(dayLabel('2026-11-30', '2026-12-03')).toBe('Monday 30 November 2026')
    expect(dayLabel('2026-12-31', '2027-01-01')).toBe('Yesterday · Thursday 31 December 2026')
    expect(dayLabel('garbage', '2026-12-03')).toBe('garbage')
  })
})

describe('monthRange / monthLabel', () => {
  it('covers the month from its first instant to the first instant of the next', () => {
    expect(monthRange('2026-12')).toEqual({ from: new Date('2026-12-01T00:00:00.000Z'), to: new Date('2027-01-01T00:00:00.000Z') })
    expect(monthRange('2026-02')).toEqual({ from: new Date('2026-02-01T00:00:00.000Z'), to: new Date('2026-03-01T00:00:00.000Z') })
  })

  it('refuses anything that is not a month', () => {
    for (const bad of ['', '2026', '2026-13', '2026-00', '2026-1', '2026-12-01', "2026-12'; --"]) expect(monthRange(bad)).toBeNull()
  })

  it('names a month', () => {
    expect(monthLabel('2026-12')).toBe('December 2026')
    expect(monthLabel('nope')).toBe('nope')
  })
})

describe('buildResolvedRows', () => {
  it('gives nothing for nothing', () => {
    expect(buildResolvedRows([], [])).toEqual([])
  })

  it('gives a single notice its key, instant and day', () => {
    expect(buildResolvedRows([{ id: 'n1', endedAt: '2026-12-03T10:00:00.000Z' }], [])).toEqual([
      { type: 'notice', key: 'notice-n1', id: 'n1', at: '2026-12-03T10:00:00.000Z', day: '2026-12-03' },
    ])
  })

  it('merges notices and feed incidents, newest first', () => {
    const rows = buildResolvedRows(
      [{ id: 'n1', endedAt: '2026-12-03T10:00:00.000Z' }, { id: 'n2', endedAt: '2026-12-01T08:00:00.000Z' }],
      [incident('f1', '2026-12-02T12:00:00.000Z'), incident('f2', '2026-12-03T11:00:00.000Z')],
    )
    expect(rows.map((r) => r.key)).toEqual(['incident-f2', 'notice-n1', 'incident-f1', 'notice-n2'])
    expect(rows[0]).toMatchObject({ type: 'incident', service: 'Fibre', startedAt: '2026-12-03 09:00:00', endedAt: '2026-12-03 09:10:00', seconds: 600, day: '2026-12-03' })
  })

  it('puts items on either side of midnight on different days', () => {
    const rows = buildResolvedRows(
      [{ id: 'late', endedAt: '2026-12-02T23:59:59.999Z' }, { id: 'early', endedAt: '2026-12-03T00:00:00.000Z' }],
      [],
    )
    expect(rows.map((r) => [r.key, r.day])).toEqual([['notice-early', '2026-12-03'], ['notice-late', '2026-12-02']])
  })

  it('keeps a fixed order for items sharing a timestamp: notices first, then the order given', () => {
    const at = '2026-12-03T10:00:00.000Z'
    const notices = [{ id: 'a', endedAt: at }, { id: 'b', endedAt: at }]
    const incidents = [incident('x', at), incident('y', at)]
    const first = buildResolvedRows(notices, incidents).map((r) => r.key)
    expect(first).toEqual(['notice-a', 'notice-b', 'incident-x', 'incident-y'])
    // Same input, same answer: a row never jumps between pages.
    expect(buildResolvedRows(notices, incidents).map((r) => r.key)).toEqual(first)
  })

  it('accepts a Date for a feed incident and leaves out rows whose time cannot be read', () => {
    const rows = buildResolvedRows(
      [{ id: 'bad', endedAt: 'never' }, { id: 'ok', endedAt: '2026-12-03T10:00:00Z' }],
      [{ ...incident('d', ''), endedUtc: new Date('2026-12-03T09:00:00.000Z') }, incident('bad', 'nope')],
    )
    expect(rows.map((r) => r.key)).toEqual(['notice-ok', 'incident-d'])
    expect(rows[0].at).toBe('2026-12-03T10:00:00.000Z')
  })
})

describe('groupByDay / pageByDay', () => {
  const row = (key: string, day: string) => ({ key, day })
  const rows = [row('a', '2026-12-03'), row('b', '2026-12-03'), row('c', '2026-12-02'), row('d', '2026-12-01'), row('e', '2026-12-01')]

  it('groups by day, newest day first, keeping the order inside a day', () => {
    expect(groupByDay(rows)).toEqual([
      { day: '2026-12-03', rows: [rows[0], rows[1]] },
      { day: '2026-12-02', rows: [rows[2]] },
      { day: '2026-12-01', rows: [rows[3], rows[4]] },
    ])
    expect(groupByDay([])).toEqual([])
  })

  it('an empty list is one empty page', () => {
    expect(pageByDay([], 1, 10)).toEqual({ page: 1, pages: 1, total: 0, perPage: 10, days: [] })
  })

  it('slices a page and groups only that page (a day may continue on the next page)', () => {
    const first = pageByDay(rows, 1, 2)
    expect(first).toMatchObject({ page: 1, pages: 3, total: 5, perPage: 2 })
    expect(first.days).toEqual([{ day: '2026-12-03', rows: [rows[0], rows[1]] }])
    expect(pageByDay(rows, 2, 2).days.map((d) => [d.day, d.rows.length])).toEqual([['2026-12-02', 1], ['2026-12-01', 1]])
    expect(pageByDay(rows, 3, 2).days).toEqual([{ day: '2026-12-01', rows: [rows[4]] }])
  })

  it('clamps the page: below 1, past the end, not a number', () => {
    expect(pageByDay(rows, 0, 2).page).toBe(1)
    expect(pageByDay(rows, -5, 2).page).toBe(1)
    expect(pageByDay(rows, 99, 2).page).toBe(3)
    expect(pageByDay(rows, 99, 2).days[0].rows).toEqual([rows[4]])
    expect(pageByDay(rows, NaN, 2).page).toBe(1)
  })

  it('page sizes at the edges: exactly full, one over, size below 1', () => {
    expect(pageInfo(10, 1, 10).pages).toBe(1)
    expect(pageInfo(11, 1, 10).pages).toBe(2)
    expect(pageInfo(5000, 1, 10).pages).toBe(500)
    expect(pageInfo(3, 1, 0)).toEqual({ page: 1, pages: 3, total: 3, perPage: 1 })
    expect(pageInfo(-4, 2, 10)).toEqual({ page: 1, pages: 1, total: 0, perPage: 10 })
  })
})

describe('pager helpers', () => {
  it('lists the first, last and nearby pages with gaps', () => {
    expect(pageNumbers(1, 1)).toEqual([1])
    expect(pageNumbers(1, 3)).toEqual([1, 2, 3])
    expect(pageNumbers(5, 12)).toEqual([1, 'gap', 4, 5, 6, 'gap', 12])
    expect(pageNumbers(1, 12)).toEqual([1, 2, 'gap', 12])
    expect(pageNumbers(12, 12)).toEqual([1, 'gap', 11, 12])
  })

  it('says which rows a page shows', () => {
    expect(pageRangeLabel(pageInfo(53, 1, 20))).toBe('Showing 1 to 20 of 53')
    expect(pageRangeLabel(pageInfo(53, 3, 20))).toBe('Showing 41 to 53 of 53')
    expect(pageRangeLabel(pageInfo(0, 1, 20))).toBe('')
  })

  it('writes a duration', () => {
    expect(durationLabel(0)).toBe('0 min')
    expect(durationLabel(59)).toBe('59 min')
    expect(durationLabel(125)).toBe('2 h 5 min')
    expect(durationLabel(-3)).toBe('0 min')
  })
})
