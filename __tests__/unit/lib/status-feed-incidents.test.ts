import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/prisma', async () => {
  const { fakeDb } = await import('../../helpers/fake-status-db')
  return { prisma: fakeDb.client, default: fakeDb.client }
})

import { fakeDb } from '../../helpers/fake-status-db'
import { feedIncidentRows, persistFeedIncidents } from '@/lib/status-feed-incidents'

const incident = (group: string, startedAt: string | null, endedAt: string | null) => ({ group, startedAt, endedAt })
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  fakeDb.reset()
  delete (globalThis as { __statusFeedIncidents?: unknown }).__statusFeedIncidents
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

describe('feedIncidentRows', () => {
  it('keeps the feed text as sent and works out the length, end and day', () => {
    expect(feedIncidentRows([incident('Fibre', '2026-12-03 23:59:30', '2026-12-04 00:01:00')])).toEqual([{
      service: 'Fibre', serviceKey: 'fibre', startedAt: '2026-12-03 23:59:30', endedAt: '2026-12-04 00:01:00',
      endedUtc: new Date('2026-12-04T00:01:00.000Z'), seconds: 90, dayKey: '2026-12-03',
    }])
  })

  it('leaves out what cannot be read, an end before the start, and repeats', () => {
    const rows = feedIncidentRows([
      incident('Fibre', null, '2026-12-03 10:00:00'),
      incident('Fibre', '2026-12-03 10:00:00', null),
      incident('Fibre', 'yesterday', '2026-12-03 10:00:00'),
      incident('Fibre', '2026-12-03 10:00:00', '2026-12-03 09:00:00'),
      incident('Voice', '2026-12-03 10:00:00', '2026-12-03 10:00:00'),
      incident('VOICE', '2026-12-03 10:00:00', '2026-12-03 10:05:00'),
    ])
    expect(rows.map((r) => [r.serviceKey, r.seconds])).toEqual([['voice', 300]])
  })
})

describe('persistFeedIncidents', () => {
  const status = { recentIncidents: [incident('Fibre', '2026-12-03 10:00:00', '2026-12-03 10:02:00')] }

  it('stores a new incident once, however often the feed repeats it', async () => {
    persistFeedIncidents(status)
    await settle()
    persistFeedIncidents(status)
    persistFeedIncidents({ recentIncidents: [...status.recentIncidents, incident('Voice', '2026-12-03 11:00:00', '2026-12-03 11:30:00')] })
    await settle()
    expect(fakeDb.state.feed.map((f) => f.serviceKey)).toEqual(['fibre', 'voice'])
    expect(fakeDb.calls.filter((c) => c === 'statusFeedIncident.createMany')).toHaveLength(2)
  })

  it('does nothing at all when there is nothing new', () => {
    persistFeedIncidents({ recentIncidents: [] })
    expect(fakeDb.calls).toEqual([])
  })

  it('a database failure never reaches the caller, and the incident is tried again next time', async () => {
    fakeDb.failOn = () => Object.assign(new Error('missing table'), { code: 'P2021' })
    expect(() => persistFeedIncidents(status)).not.toThrow()
    await settle()
    expect(fakeDb.state.feed).toEqual([])
    expect(console.error).toHaveBeenCalledTimes(1)
    fakeDb.failOn = null
    persistFeedIncidents(status)
    await settle()
    expect(fakeDb.state.feed).toHaveLength(1)
  })

  it('a client that throws as soon as it is touched is survived too', () => {
    const spy = vi.spyOn(fakeDb.client.statusFeedIncident, 'createMany').mockImplementation(() => { throw new Error('no database here') })
    expect(() => persistFeedIncidents(status)).not.toThrow()
    expect(spy).toHaveBeenCalled()
  })
})
