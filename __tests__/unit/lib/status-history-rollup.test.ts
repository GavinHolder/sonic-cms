import { describe, it, expect } from 'vitest'
import {
  BLIP_MINUTES,
  NO_ROLLUP,
  buildResolvedRows,
  dayKeyOf,
  historySettings,
  historyTimezone,
  isBlipMinutes,
  monthRange,
  pageByDay,
  type BlipRule,
  type FeedIncidentRef,
  type ResolvedRow,
} from '@/lib/status-history'

const pad = (n: number) => String(n).padStart(2, '0')
const wall = (ms: number) => {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
}

/** A feed incident that ended at `ended` (wall-clock text read as UTC) after `seconds`. */
function feed(id: string, ended: string, seconds: number, service = 'Fibre'): FeedIncidentRef {
  const endMs = Date.parse(`${ended.replace(' ', 'T')}Z`)
  const startedAt = wall(endMs - seconds * 1000)
  return { id, service, startedAt, endedAt: ended, endedUtc: new Date(endMs).toISOString(), seconds, startDay: startedAt.slice(0, 10) }
}

const on = (minutes: BlipRule['minutes']): BlipRule => ({ enabled: true, minutes })
const keys = (rows: ResolvedRow[]) => rows.map((row) => row.key)
const blips = (rows: ResolvedRow[]) => rows.filter((row): row is Extract<ResolvedRow, { type: 'blips' }> => row.type === 'blips')

describe('the roll-up settings', () => {
  it('only 2, 5, 10 and 15 minutes are limits', () => {
    expect([...BLIP_MINUTES]).toEqual([2, 5, 10, 15])
    for (const ok of [2, 5, 10, 15]) expect(isBlipMinutes(ok)).toBe(true)
    for (const bad of [3, 0, -5, 5.5, 20, '5', null, undefined, NaN, Infinity, [5], {}]) expect(isBlipMinutes(bad)).toBe(false)
  })

  it('a timezone must be one this server knows; anything else is UTC', () => {
    expect(historyTimezone('Africa/Johannesburg')).toBe('Africa/Johannesburg')
    expect(historyTimezone('America/New_York')).toBe('America/New_York')
    expect(historyTimezone('UTC')).toBe('UTC')
    for (const bad of ['Mars/Phobos', 'Africa/Johannesburg; DROP', '', ' ', 'utc+2', '+02:00', 42, null, undefined, {}, 'x'.repeat(200)]) expect(historyTimezone(bad)).toBe('UTC')
  })

  it('missing or wrong saved values give today\'s behaviour: roll-up off, UTC', () => {
    expect(historySettings({})).toEqual({ rule: { enabled: false, minutes: 5 }, timezone: 'UTC' })
    expect(historySettings(null)).toEqual({ rule: { enabled: false, minutes: 5 }, timezone: 'UTC' })
    expect(historySettings({ statusBlipRollup: 'yes', statusBlipMinutes: 3, statusTimezone: 'Nowhere/Land' })).toEqual({ rule: { enabled: false, minutes: 5 }, timezone: 'UTC' })
    expect(historySettings({ statusBlipRollup: 1, statusBlipMinutes: '10' })).toEqual({ rule: { enabled: false, minutes: 5 }, timezone: 'UTC' })
    expect(NO_ROLLUP).toEqual({ enabled: false, minutes: 5 })
  })

  it('reads valid saved values as they are', () => {
    expect(historySettings({ statusBlipRollup: true, statusBlipMinutes: 15, statusTimezone: 'Europe/London' })).toEqual({ rule: { enabled: true, minutes: 15 }, timezone: 'Europe/London' })
    expect(historySettings({ statusBlipRollup: true })).toEqual({ rule: { enabled: true, minutes: 5 }, timezone: 'UTC' })
  })
})

describe('buildResolvedRows — what counts as a blip', () => {
  it('rolls nothing up while the setting is off, whatever the limit', () => {
    const incidents = [feed('a', '2026-12-03 10:00:00', 5), feed('b', '2026-12-03 09:00:00', 30)]
    const off = buildResolvedRows([], incidents, { enabled: false, minutes: 15 })
    expect(off).toEqual(buildResolvedRows([], incidents))
    expect(keys(off)).toEqual(['incident-a', 'incident-b'])
  })

  it.each([
    [5, 299, true], [5, 300, false], [5, 301, false],
    [2, 119, true], [2, 120, false],
    [10, 599, true], [10, 600, false],
    [15, 899, true], [15, 900, false],
  ] as const)('limit %i min: %i seconds is a blip = %s (exactly the limit is not)', (minutes, seconds, isBlip) => {
    const rows = buildResolvedRows([], [feed('x', '2026-12-03 10:00:00', seconds)], on(minutes))
    expect(rows.map((row) => row.type)).toEqual([isBlip ? 'blips' : 'incident'])
  })

  it('goes by seconds, never by the rounded minutes shown on a card', () => {
    // 270 s and 299 s both round to "5 minutes", and both are under a 5 minute limit.
    // 150 s rounds to "3 minutes" but is not under a 2 minute limit.
    expect(buildResolvedRows([], [feed('a', '2026-12-03 10:00:00', 270)], on(5))[0].type).toBe('blips')
    expect(buildResolvedRows([], [feed('a', '2026-12-03 10:00:00', 299)], on(5))[0].type).toBe('blips')
    expect(buildResolvedRows([], [feed('a', '2026-12-03 10:00:00', 150)], on(2))[0].type).toBe('incident')
    // 119.6 s is under 120 s even though it rounds to 120.
    expect(buildResolvedRows([], [{ ...feed('a', '2026-12-03 10:00:00', 119), seconds: 119.6 }], on(2))[0].type).toBe('blips')
  })

  it('a length of zero is a blip; a length that cannot be read is not', () => {
    expect(buildResolvedRows([], [feed('zero', '2026-12-03 10:00:00', 0)], on(2))[0].type).toBe('blips')
    for (const seconds of [-1, NaN, Infinity]) {
      expect(buildResolvedRows([], [{ ...feed('odd', '2026-12-03 10:00:00', 30), seconds }], on(15))[0].type).toBe('incident')
    }
  })

  it('never groups a staff notice, however short it was', () => {
    const rows = buildResolvedRows([{ id: 'n1', endedAt: '2026-12-03T10:00:30.000Z' }], [feed('b', '2026-12-03 09:00:00', 20)], on(15))
    expect(keys(rows)).toEqual(['notice-n1', 'blips-2026-12-03|fibre'])
  })

  it('a rule with a limit that is not allowed rolls nothing up', () => {
    const rule = { enabled: true, minutes: 3 } as unknown as BlipRule
    expect(buildResolvedRows([], [feed('a', '2026-12-03 10:00:00', 10)], rule).map((row) => row.type)).toEqual(['incident'])
  })
})

describe('buildResolvedRows — groups', () => {
  it('a single blip is still a group, with its limit and its one time', () => {
    const blip = feed('b1', '2026-12-03 10:00:00', 45)
    expect(buildResolvedRows([], [blip], on(5))).toEqual([{
      type: 'blips', key: 'blips-2026-12-03|fibre', service: 'Fibre', limitMinutes: 5, day: '2026-12-03', at: '2026-12-03T10:00:00.000Z',
      items: [{ id: 'b1', startedAt: '2026-12-03 09:59:15', endedAt: '2026-12-03 10:00:00', seconds: 45 }],
    }])
  })

  it('makes one group per service and day, the newest blip first inside it', () => {
    const rows = buildResolvedRows([], [
      feed('f-old', '2026-12-03 08:00:00', 30), feed('f-new', '2026-12-03 11:00:00', 40), feed('w', '2026-12-03 09:00:00', 20, 'Wireless'),
      feed('f-yesterday', '2026-12-02 11:00:00', 10), feed('f-case', '2026-12-03 10:00:00', 15, ' fibre '),
    ], on(5))
    expect(keys(rows)).toEqual(['blips-2026-12-03|fibre', 'blips-2026-12-03|wireless', 'blips-2026-12-02|fibre'])
    expect(blips(rows)[0].items.map((item) => item.id)).toEqual(['f-new', 'f-case', 'f-old'])
    // The name shown is the one on the newest blip.
    expect(blips(rows)[0].service).toBe('Fibre')
  })

  it('a group sorts last within its day, after every notice and longer incident', () => {
    const rows = buildResolvedRows(
      [{ id: 'n-early', endedAt: '2026-12-03T01:00:00.000Z' }, { id: 'n-before', endedAt: '2026-12-02T20:00:00.000Z' }],
      [feed('blip-late', '2026-12-03 23:00:00', 30), feed('long', '2026-12-03 02:00:00', 3600), feed('blip-w', '2026-12-03 22:00:00', 30, 'Wireless')],
      on(5),
    )
    expect(rows.map((row) => [row.key, row.day])).toEqual([
      ['incident-long', '2026-12-03'],
      ['notice-n-early', '2026-12-03'],
      ['blips-2026-12-03|fibre', '2026-12-03'],
      ['blips-2026-12-03|wireless', '2026-12-03'],
      ['notice-n-before', '2026-12-02'],
    ])
  })

  it('a blip that spans midnight is listed on the day it started', () => {
    const over = feed('over', '2026-12-03 00:00:20', 30)
    expect(over.startedAt).toBe('2026-12-02 23:59:50')
    const rows = buildResolvedRows([{ id: 'n', endedAt: '2026-12-02T12:00:00.000Z' }], [over, feed('same-day', '2026-12-02 08:00:00', 30)], on(2))
    expect(rows.map((row) => [row.key, row.day])).toEqual([['notice-n', '2026-12-02'], ['blips-2026-12-02|fibre', '2026-12-02']])
    expect(blips(rows)[0].items.map((item) => item.id)).toEqual(['over', 'same-day'])
  })

  it('reads the start day from the start time when the stored day is missing', () => {
    const bare: FeedIncidentRef = { ...feed('over', '2026-12-03 00:00:20', 30), startDay: undefined }
    expect(buildResolvedRows([], [bare], on(2))[0].day).toBe('2026-12-02')
    expect(buildResolvedRows([], [{ ...bare, startedAt: 'unreadable' }], on(2))[0].day).toBe('2026-12-02')
  })

  it('gives the same answer for the same input, in any input order', () => {
    const incidents = [feed('a', '2026-12-03 10:00:00', 30), feed('b', '2026-12-03 10:00:00', 30, 'Wireless'), feed('c', '2026-12-03 10:00:00', 30)]
    const first = buildResolvedRows([], incidents, on(5))
    expect(buildResolvedRows([], incidents, on(5))).toEqual(first)
    expect(keys(first)).toEqual(['blips-2026-12-03|fibre', 'blips-2026-12-03|wireless'])
    expect(blips(first)[0].items.map((item) => item.id)).toEqual(['a', 'c'])
  })
})

describe('paging with groups', () => {
  const notices = Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, endedAt: new Date(Date.UTC(2026, 11, 3, 20 - i)).toISOString() }))
  const many = Array.from({ length: 12 }, (_, i) => feed(`b${i}`, `2026-12-03 ${pad(23 - i)}:30:00`, 20))

  it('a group is one row: 12 blips and 10 notices are 11 rows on 2 pages', () => {
    const rows = buildResolvedRows(notices, many, on(5))
    expect(rows).toHaveLength(11)
    const first = pageByDay(rows, 1, 10)
    expect(first).toMatchObject({ page: 1, pages: 2, total: 11, perPage: 10 })
    expect(first.days.map((day) => day.rows.length)).toEqual([10])
    const second = pageByDay(rows, 2, 10)
    expect(second.days).toHaveLength(1)
    expect(second.days[0].rows.map((row) => row.type)).toEqual(['blips'])
    expect(blips(second.days[0].rows)[0].items).toHaveLength(12)
  })

  it('with the roll-up off the same input is 22 rows on 3 pages', () => {
    expect(pageByDay(buildResolvedRows(notices, many, NO_ROLLUP), 1, 10)).toMatchObject({ pages: 3, total: 22 })
  })

  it('a group is never split across pages', () => {
    const rows = buildResolvedRows(notices.slice(0, 9), [...many, ...many.map((b) => ({ ...b, id: `w-${b.id}`, service: 'Wireless' }))], on(5))
    expect(rows).toHaveLength(11)
    const all = [1, 2].flatMap((page) => pageByDay(rows, page, 10).days.flatMap((day) => day.rows))
    expect(blips(all).map((row) => [row.key, row.items.length])).toEqual([['blips-2026-12-03|fibre', 12], ['blips-2026-12-03|wireless', 12]])
  })
})

describe('the site timezone', () => {
  it('lists a staff notice on its day in the site timezone', () => {
    const notice = [{ id: 'n', endedAt: '2026-12-02T23:30:00.000Z' }]
    expect(buildResolvedRows(notice, [], NO_ROLLUP, 'UTC')[0].day).toBe('2026-12-02')
    expect(buildResolvedRows(notice, [], NO_ROLLUP, 'Africa/Johannesburg')[0].day).toBe('2026-12-03')
    expect(buildResolvedRows(notice, [], NO_ROLLUP, 'America/New_York')[0].day).toBe('2026-12-02')
    // The instant itself is never shifted.
    expect(buildResolvedRows(notice, [], NO_ROLLUP, 'Africa/Johannesburg')[0].at).toBe('2026-12-02T23:30:00.000Z')
  })

  it('a feed incident keeps the date on its own clock, whatever the site timezone', () => {
    for (const zone of ['UTC', 'Africa/Johannesburg', 'America/New_York', 'Pacific/Kiritimati']) {
      expect(buildResolvedRows([], [feed('f', '2026-12-02 23:45:00', 3600)], NO_ROLLUP, zone)[0].day).toBe('2026-12-02')
      expect(buildResolvedRows([], [feed('f', '2026-12-02 23:45:00', 30)], on(5), zone)[0].day).toBe('2026-12-02')
    }
  })

  it('days always come out newest first, and rows inside a day by the clock of the site timezone', () => {
    const rows = buildResolvedRows(
      [{ id: 'n-2330z', endedAt: '2026-12-02T23:30:00.000Z' }, { id: 'n-0800z', endedAt: '2026-12-02T08:00:00.000Z' }],
      [feed('f-2345', '2026-12-02 23:45:00', 3600), feed('f-0900', '2026-12-02 09:00:00', 3600)],
      NO_ROLLUP, 'Africa/Johannesburg',
    )
    // 23:30 UTC is 01:30 on the 3rd in Johannesburg; 08:00 UTC is 10:00 there, after the feed's 09:00.
    expect(rows.map((row) => [row.key, row.day])).toEqual([
      ['notice-n-2330z', '2026-12-03'],
      ['incident-f-2345', '2026-12-02'],
      ['notice-n-0800z', '2026-12-02'],
      ['incident-f-0900', '2026-12-02'],
    ])
  })

  it('an unknown timezone is read as UTC, never an error', () => {
    const notice = [{ id: 'n', endedAt: '2026-12-02T23:30:00.000Z' }]
    expect(buildResolvedRows(notice, [], NO_ROLLUP, 'Mars/Phobos')).toEqual(buildResolvedRows(notice, [], NO_ROLLUP, 'UTC'))
    expect(dayKeyOf('2026-12-02T23:30:00.000Z', 'Mars/Phobos')).toBe('2026-12-02')
    expect(monthRange('2026-12', 'Mars/Phobos')).toEqual(monthRange('2026-12'))
  })

  it('a day when the clocks change is still one day (23 or 25 hours long)', () => {
    const zone = 'America/New_York'
    // Sunday 8 March 2026: clocks go forward at 02:00.
    expect(dayKeyOf('2026-03-08T04:59:59.999Z', zone)).toBe('2026-03-07')
    expect(dayKeyOf('2026-03-08T05:00:00.000Z', zone)).toBe('2026-03-08')
    expect(dayKeyOf('2026-03-09T03:59:59.999Z', zone)).toBe('2026-03-08')
    expect(dayKeyOf('2026-03-09T04:00:00.000Z', zone)).toBe('2026-03-09')
    // Sunday 1 November 2026: clocks go back at 02:00.
    expect(dayKeyOf('2026-11-01T04:00:00.000Z', zone)).toBe('2026-11-01')
    expect(dayKeyOf('2026-11-02T04:59:59.999Z', zone)).toBe('2026-11-01')
    expect(dayKeyOf('2026-11-02T05:00:00.000Z', zone)).toBe('2026-11-02')

    const rows = buildResolvedRows(
      [{ id: 'before', endedAt: '2026-03-08T04:59:59.999Z' }, { id: 'first', endedAt: '2026-03-08T05:00:00.000Z' }, { id: 'last', endedAt: '2026-03-09T03:59:59.999Z' }, { id: 'after', endedAt: '2026-03-09T04:00:00.000Z' }],
      [], NO_ROLLUP, zone,
    )
    expect(rows.map((row) => [row.key, row.day])).toEqual([
      ['notice-after', '2026-03-09'], ['notice-last', '2026-03-08'], ['notice-first', '2026-03-08'], ['notice-before', '2026-03-07'],
    ])
  })
})

describe('monthRange in the site timezone', () => {
  it('is unchanged on UTC', () => {
    expect(monthRange('2026-12', 'UTC')).toEqual({ from: new Date('2026-12-01T00:00:00.000Z'), to: new Date('2027-01-01T00:00:00.000Z') })
    expect(monthRange('2026-12')).toEqual(monthRange('2026-12', 'UTC'))
  })

  it('starts and ends at midnight in the zone', () => {
    expect(monthRange('2026-12', 'Africa/Johannesburg')).toEqual({ from: new Date('2026-11-30T22:00:00.000Z'), to: new Date('2026-12-31T22:00:00.000Z') })
    expect(monthRange('2026-06', 'Asia/Kathmandu')).toEqual({ from: new Date('2026-05-31T18:15:00.000Z'), to: new Date('2026-06-30T18:15:00.000Z') })
  })

  it('follows the clock change inside a month', () => {
    // March 2026 in New York starts on winter time (UTC-5) and ends on summer time (UTC-4).
    expect(monthRange('2026-03', 'America/New_York')).toEqual({ from: new Date('2026-03-01T05:00:00.000Z'), to: new Date('2026-04-01T04:00:00.000Z') })
    expect(monthRange('2026-11', 'America/New_York')).toEqual({ from: new Date('2026-11-01T04:00:00.000Z'), to: new Date('2026-12-01T05:00:00.000Z') })
  })

  it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Australia/Lord_Howe', 'America/Sao_Paulo', 'Africa/Cairo', 'Europe/London', 'Asia/Kolkata'])(
    'in %s every month starts at the first instant of its first day and months never overlap',
    (zone) => {
      let previousTo: number | null = null
      for (let month = 1; month <= 12; month++) {
        const key = `2026-${pad(month)}`
        const range = monthRange(key, zone)!
        expect(dayKeyOf(range.from, zone)).toBe(`${key}-01`)
        expect(dayKeyOf(range.from.getTime() - 1, zone) < `${key}-01`).toBe(true)
        expect(dayKeyOf(range.to.getTime() - 1, zone).slice(0, 7)).toBe(key)
        if (previousTo !== null) expect(range.from.getTime()).toBe(previousTo)
        previousTo = range.to.getTime()
      }
    },
  )

  it('still refuses what is not a month', () => {
    for (const bad of ['', '2026', '2026-13', '2026-00', "2026-12'; --"]) expect(monthRange(bad, 'Africa/Johannesburg')).toBeNull()
  })
})
