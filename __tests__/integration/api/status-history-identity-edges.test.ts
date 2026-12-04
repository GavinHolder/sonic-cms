import { describe, it, expect } from 'vitest'
import { buildResolvedRows, historySettings, pageByDay, NO_ROLLUP, type EndedNoticeRef, type FeedIncidentRef } from '@/lib/status-history'
import { defaultNavbarConfig } from '@/lib/navbar-config'

// Edge cases for the promise in status-history-identity.test.ts: with the roll-up
// off and the timezone on UTC, the Resolved rows are exactly those of v1.85.0.
//
// The three RECORDED strings below are the output of v1.85.0's own
// lib/status-history.ts (taken with `git show origin/main:lib/status-history.ts`
// at 2028dfb "chore: v1.85.0", which has no imports) run under Node on exactly
// these fixtures: buildResolvedRows(notices, incidents), then pageByDay of the
// result. They must never be re-recorded from a later version.
//
// Covered: (a) a staff notice and feed incidents ending at the same instant;
// (b) an incident that starts before UTC midnight and ends after it, and rows
// ending exactly at midnight; (c) rows whose time cannot be read.

const notices: EndedNoticeRef[] = [
  { id: 'n-same', endedAt: '2026-12-03T10:00:00.000Z' },
  { id: 'n-unreadable', endedAt: 'not a time' },
  { id: 'n-midnight', endedAt: '2026-12-04T00:00:00.000Z' },
  { id: 'n-offset', endedAt: '2026-12-03T23:30:00-02:00' },
]
const incidents: FeedIncidentRef[] = [
  { id: 'i-early', service: 'Wireless', startedAt: '2026-12-03 08:00:00', endedAt: '2026-12-03 08:20:00', endedUtc: '2026-12-03T08:20:00.000Z', seconds: 1200, startDay: '2026-12-03' },
  { id: 'i-same', service: 'Fibre', startedAt: '2026-12-03 09:50:00', endedAt: '2026-12-03 10:00:00', endedUtc: '2026-12-03T10:00:00.000Z', seconds: 600, startDay: '2026-12-03' },
  { id: 'i-unreadable-text', service: 'Fibre', startedAt: 'soon', endedAt: 'later', endedUtc: 'not a time', seconds: 60 },
  { id: 'i-crosses-midnight', service: 'Fibre', startedAt: '2026-12-03 23:58:00', endedAt: '2026-12-04 00:03:00', endedUtc: new Date('2026-12-04T00:03:00.000Z'), seconds: 300, startDay: '2026-12-03' },
  { id: 'i-unreadable-date', service: 'Core', startedAt: '2026-12-03 07:00:00', endedAt: '', endedUtc: new Date(NaN), seconds: 30, startDay: '2026-12-03' },
  { id: 'i-same-too', service: 'Core', startedAt: '2026-12-03 09:59:30', endedAt: '2026-12-03 10:00:00', endedUtc: new Date('2026-12-03T10:00:00.000Z'), seconds: 30, startDay: '2026-12-03' },
  { id: 'i-ends-at-midnight', service: 'Wireless', startedAt: '2026-12-03 23:59:00', endedAt: '2026-12-04 00:00:00', endedUtc: '2026-12-04T00:00:00.000Z', seconds: 60, startDay: '2026-12-03' },
]

const RECORDED_ROWS = '[{"type":"notice","key":"notice-n-offset","id":"n-offset","at":"2026-12-04T01:30:00.000Z","day":"2026-12-04"},{"type":"incident","key":"incident-i-crosses-midnight","id":"i-crosses-midnight","service":"Fibre","startedAt":"2026-12-03 23:58:00","endedAt":"2026-12-04 00:03:00","seconds":300,"at":"2026-12-04T00:03:00.000Z","day":"2026-12-04"},{"type":"notice","key":"notice-n-midnight","id":"n-midnight","at":"2026-12-04T00:00:00.000Z","day":"2026-12-04"},{"type":"incident","key":"incident-i-ends-at-midnight","id":"i-ends-at-midnight","service":"Wireless","startedAt":"2026-12-03 23:59:00","endedAt":"2026-12-04 00:00:00","seconds":60,"at":"2026-12-04T00:00:00.000Z","day":"2026-12-04"},{"type":"notice","key":"notice-n-same","id":"n-same","at":"2026-12-03T10:00:00.000Z","day":"2026-12-03"},{"type":"incident","key":"incident-i-same","id":"i-same","service":"Fibre","startedAt":"2026-12-03 09:50:00","endedAt":"2026-12-03 10:00:00","seconds":600,"at":"2026-12-03T10:00:00.000Z","day":"2026-12-03"},{"type":"incident","key":"incident-i-same-too","id":"i-same-too","service":"Core","startedAt":"2026-12-03 09:59:30","endedAt":"2026-12-03 10:00:00","seconds":30,"at":"2026-12-03T10:00:00.000Z","day":"2026-12-03"},{"type":"incident","key":"incident-i-early","id":"i-early","service":"Wireless","startedAt":"2026-12-03 08:00:00","endedAt":"2026-12-03 08:20:00","seconds":1200,"at":"2026-12-03T08:20:00.000Z","day":"2026-12-03"}]'
const RECORDED_PAGE_1_OF_10 = '{"page":1,"pages":1,"total":8,"perPage":10,"days":[{"day":"2026-12-04","rows":[{"type":"notice","key":"notice-n-offset","id":"n-offset","at":"2026-12-04T01:30:00.000Z","day":"2026-12-04"},{"type":"incident","key":"incident-i-crosses-midnight","id":"i-crosses-midnight","service":"Fibre","startedAt":"2026-12-03 23:58:00","endedAt":"2026-12-04 00:03:00","seconds":300,"at":"2026-12-04T00:03:00.000Z","day":"2026-12-04"},{"type":"notice","key":"notice-n-midnight","id":"n-midnight","at":"2026-12-04T00:00:00.000Z","day":"2026-12-04"},{"type":"incident","key":"incident-i-ends-at-midnight","id":"i-ends-at-midnight","service":"Wireless","startedAt":"2026-12-03 23:59:00","endedAt":"2026-12-04 00:00:00","seconds":60,"at":"2026-12-04T00:00:00.000Z","day":"2026-12-04"}]},{"day":"2026-12-03","rows":[{"type":"notice","key":"notice-n-same","id":"n-same","at":"2026-12-03T10:00:00.000Z","day":"2026-12-03"},{"type":"incident","key":"incident-i-same","id":"i-same","service":"Fibre","startedAt":"2026-12-03 09:50:00","endedAt":"2026-12-03 10:00:00","seconds":600,"at":"2026-12-03T10:00:00.000Z","day":"2026-12-03"},{"type":"incident","key":"incident-i-same-too","id":"i-same-too","service":"Core","startedAt":"2026-12-03 09:59:30","endedAt":"2026-12-03 10:00:00","seconds":30,"at":"2026-12-03T10:00:00.000Z","day":"2026-12-03"},{"type":"incident","key":"incident-i-early","id":"i-early","service":"Wireless","startedAt":"2026-12-03 08:00:00","endedAt":"2026-12-03 08:20:00","seconds":1200,"at":"2026-12-03T08:20:00.000Z","day":"2026-12-03"}]}]}'
const RECORDED_PAGE_2_OF_3 = '{"page":2,"pages":3,"total":8,"perPage":3,"days":[{"day":"2026-12-04","rows":[{"type":"incident","key":"incident-i-ends-at-midnight","id":"i-ends-at-midnight","service":"Wireless","startedAt":"2026-12-03 23:59:00","endedAt":"2026-12-04 00:00:00","seconds":60,"at":"2026-12-04T00:00:00.000Z","day":"2026-12-04"}]},{"day":"2026-12-03","rows":[{"type":"notice","key":"notice-n-same","id":"n-same","at":"2026-12-03T10:00:00.000Z","day":"2026-12-03"},{"type":"incident","key":"incident-i-same","id":"i-same","service":"Fibre","startedAt":"2026-12-03 09:50:00","endedAt":"2026-12-03 10:00:00","seconds":600,"at":"2026-12-03T10:00:00.000Z","day":"2026-12-03"}]}]}'

describe('roll-up off, timezone UTC: edge cases identical to v1.85.0', () => {
  it('the rows are byte for byte the v1.85.0 rows', () => {
    expect(JSON.stringify(buildResolvedRows(notices, incidents))).toBe(RECORDED_ROWS)
  })

  it('the default settings, given outright, give the same rows', () => {
    const { rule, timezone } = historySettings(defaultNavbarConfig)
    expect(JSON.stringify(buildResolvedRows(notices, incidents, rule, timezone))).toBe(RECORDED_ROWS)
    expect(JSON.stringify(buildResolvedRows(notices, incidents, NO_ROLLUP, 'UTC'))).toBe(RECORDED_ROWS)
    // Roll-up off with another limit, and a timezone that is not known, are the same again.
    expect(JSON.stringify(buildResolvedRows(notices, incidents, { enabled: false, minutes: 15 }, 'Mars/Phobos'))).toBe(RECORDED_ROWS)
  })

  it('the pages and their day groups are byte for byte those of v1.85.0', () => {
    const rows = buildResolvedRows(notices, incidents)
    expect(JSON.stringify(pageByDay(rows, 1, 10))).toBe(RECORDED_PAGE_1_OF_10)
    expect(JSON.stringify(pageByDay(rows, 2, 3))).toBe(RECORDED_PAGE_2_OF_3)
  })

  it('(a) at the same instant the staff notice comes first, then feed incidents in the order given', () => {
    const keys = buildResolvedRows(notices, incidents).filter((row) => row.at === '2026-12-03T10:00:00.000Z').map((row) => row.key)
    expect(keys).toEqual(['notice-n-same', 'incident-i-same', 'incident-i-same-too'])
  })

  it('(b) an incident that crosses UTC midnight is listed on the day it ended', () => {
    const rows = buildResolvedRows(notices, incidents)
    expect(rows.find((row) => row.key === 'incident-i-crosses-midnight')?.day).toBe('2026-12-04')
    expect(rows.find((row) => row.key === 'incident-i-ends-at-midnight')?.day).toBe('2026-12-04')
    expect(rows.find((row) => row.key === 'notice-n-midnight')?.day).toBe('2026-12-04')
  })

  it('(c) a row with an unreadable time is left out', () => {
    const keys = buildResolvedRows(notices, incidents).map((row) => row.key)
    expect(keys).toHaveLength(8)
    for (const gone of ['notice-n-unreadable', 'incident-i-unreadable-text', 'incident-i-unreadable-date']) expect(keys).not.toContain(gone)
  })
})
