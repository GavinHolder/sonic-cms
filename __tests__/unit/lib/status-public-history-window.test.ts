import { describe, it, expect } from 'vitest'
import {
  mediaOnCurrentNotice,
  publicHistoryWindow,
  publicNoticesWithin,
  toPublicNotices,
  type Notice,
} from '@/lib/status-notices'
import { feedIncidentsWithin, publicFeedIncidents } from '@/lib/status-feed-incidents'
import {
  buildStatusView,
  knownHistoryEnabled,
  mergeNoticesIntoStatus,
  parseNetworkStatus,
  sanitiseStatusFeed,
  shownStatusTab,
  unknownStatus,
  visibleStatusTabs,
} from '@/lib/network-status'
import { defaultNavbarConfig } from '@/lib/navbar-config'

// The public status page shows active incidents only unless the admin switches
// history on (statusPublicHistoryEnabled). One function decides the window.
const NOW = '2026-12-04T12:00:00.000Z'
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const at = (msFromNow: number) => new Date(Date.parse(NOW) + msFromNow).toISOString()
const PHOTO = (id: string) => ({ id, kind: 'image' as const, width: 800, height: 600 })
const OPEN_PHOTO = '11111111-1111-4111-8111-111111111111'
const ENDED_PHOTO = '22222222-2222-4222-8222-222222222222'
const OLD_MAINT_PHOTO = '33333333-3333-4333-8333-333333333333'

function notice(id: string, over: Partial<Notice> = {}): Notice {
  return {
    id, category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] }, status: 'open',
    createdAt: at(-2 * HOUR), resolvedAt: null, scheduledStart: null, scheduledEnd: null,
    entries: [{ id: 'e1', text: 'Down.', at: at(-2 * HOUR) }], ...over,
  }
}
const resolved = (id: string, msAgo: number, over: Partial<Notice> = {}): Notice =>
  notice(id, {
    status: 'resolved', createdAt: at(-msAgo - HOUR), resolvedAt: at(-msAgo),
    entries: [
      { id: 'e1', text: 'Down.', at: at(-msAgo - HOUR), media: [PHOTO(ENDED_PHOTO)] },
      { id: 'e2', text: 'Fixed.', at: at(-msAgo), closing: true },
    ],
    ...over,
  })
const maintenance = (id: string, startMs: number, endMs: number, over: Partial<Notice> = {}): Notice =>
  notice(id, { category: 'maintenance', kind: null, scheduledStart: at(startMs), scheduledEnd: at(endMs), ...over })

const NOTICES: Notice[] = [
  notice('open-outage', { entries: [{ id: 'e1', text: 'Down.', at: at(-2 * HOUR), media: [PHOTO(OPEN_PHOTO)] }] }),
  resolved('just-resolved', 0),
  resolved('resolved-yesterday', DAY, { services: ['Wireless'] }),
  maintenance('maint-upcoming', 2 * DAY, 2 * DAY + HOUR),
  maintenance('maint-now', -HOUR, HOUR),
  maintenance('maint-overdue', -5 * HOUR, -HOUR),
  maintenance('maint-auto-closed', -3 * DAY, -2 * DAY, { entries: [{ id: 'e1', text: 'Work.', at: at(-4 * DAY), media: [PHOTO(OLD_MAINT_PHOTO)] }] }),
  maintenance('maint-cleared', -5 * HOUR, -HOUR, { status: 'resolved', resolvedAt: at(-HOUR) }),
]
const ACTIVE_IDS = ['open-outage', 'maint-upcoming', 'maint-now', 'maint-overdue']

const OFF = publicHistoryWindow({})
const ON = publicHistoryWindow({ statusPublicHistoryEnabled: true })

describe('publicHistoryWindow — the one decision about what visitors see of the past', () => {
  it('is off when nothing was saved (existing installs) and in the defaults', () => {
    expect(publicHistoryWindow({})).toEqual({ enabled: false, days: 0 })
    expect(publicHistoryWindow({ statusPublicHistoryDays: 14 })).toEqual({ enabled: false, days: 0 })
    expect(publicHistoryWindow(null)).toEqual({ enabled: false, days: 0 })
    expect(publicHistoryWindow(undefined)).toEqual({ enabled: false, days: 0 })
    expect(defaultNavbarConfig.statusPublicHistoryEnabled).toBe(false)
    expect(publicHistoryWindow(defaultNavbarConfig)).toEqual({ enabled: false, days: 0 })
  })

  it('is on only for a real true, with the days clamped as before', () => {
    expect(publicHistoryWindow({ statusPublicHistoryEnabled: true })).toEqual({ enabled: true, days: 30 })
    expect(publicHistoryWindow({ statusPublicHistoryEnabled: true, statusPublicHistoryDays: 7 })).toEqual({ enabled: true, days: 7 })
    expect(publicHistoryWindow({ statusPublicHistoryEnabled: true, statusPublicHistoryDays: 0 })).toEqual({ enabled: true, days: 1 })
    expect(publicHistoryWindow({ statusPublicHistoryEnabled: true, statusPublicHistoryDays: 365 })).toEqual({ enabled: true, days: 30 })
    expect(publicHistoryWindow({ statusPublicHistoryEnabled: true, statusPublicHistoryDays: 'abc' })).toEqual({ enabled: true, days: 30 })
  })

  it('treats anything that is not a real boolean true as off', () => {
    for (const value of ['true', 'on', 'yes', 1, 0, {}, [], [true], null, NaN, 'false', false]) {
      expect(publicHistoryWindow({ statusPublicHistoryEnabled: value, statusPublicHistoryDays: 30 }), String(value)).toEqual({ enabled: false, days: 0 })
    }
  })
})

describe('publicNoticesWithin — staff notices visitors are sent', () => {
  it('history off: only what is happening now or still to come; nothing that has ended', () => {
    expect(publicNoticesWithin(NOTICES, NOW, OFF).map((n) => n.id)).toEqual(ACTIVE_IDS)
  })

  it('history off: a notice is gone the moment it is resolved (no grace period)', () => {
    const open = notice('n')
    expect(publicNoticesWithin([open], NOW, OFF).map((n) => n.id)).toEqual(['n'])
    const closed: Notice = { ...open, status: 'resolved', resolvedAt: NOW, entries: [...open.entries, { id: 'e2', text: 'Fixed.', at: NOW, closing: true }] }
    expect(publicNoticesWithin([closed], NOW, OFF)).toEqual([])
    // Also when the resolved time is unreadable or in the future: status alone decides.
    expect(publicNoticesWithin([{ ...closed, resolvedAt: null }], NOW, OFF)).toEqual([])
    expect(publicNoticesWithin([{ ...closed, resolvedAt: at(HOUR) }], NOW, OFF)).toEqual([])
  })

  it('history off: no photo of an ended notice is in the answer, and no closing message', () => {
    const sent = JSON.stringify(publicNoticesWithin(NOTICES, NOW, OFF))
    expect(sent).toContain(OPEN_PHOTO)
    expect(sent).not.toContain(ENDED_PHOTO)
    expect(sent).not.toContain(OLD_MAINT_PHOTO)
    expect(sent).not.toContain('Fixed.')
    expect(sent).not.toContain('"resolved"')
  })

  it('history off: maintenance past its end stays while staff have not cleared it, until the 24-hour safety net', () => {
    const late = maintenance('m', -30 * HOUR, -24 * HOUR)
    expect(publicNoticesWithin([late], NOW, OFF).map((n) => n.id)).toEqual(['m'])
    expect(publicNoticesWithin([maintenance('m', -30 * HOUR, -24 * HOUR - 1)], NOW, OFF)).toEqual([])
  })

  it('history on: exactly what toPublicNotices gives for the saved days', () => {
    expect(publicNoticesWithin(NOTICES, NOW, ON)).toEqual(toPublicNotices(NOTICES, NOW, 30))
    const week = publicHistoryWindow({ statusPublicHistoryEnabled: true, statusPublicHistoryDays: 1 })
    expect(publicNoticesWithin(NOTICES, NOW, week)).toEqual(toPublicNotices(NOTICES, NOW, 1))
    expect(publicNoticesWithin(NOTICES, NOW, ON).map((n) => n.id)).toEqual(NOTICES.map((n) => n.id))
  })

  it('never changes the list it was given', () => {
    const copy = JSON.stringify(NOTICES)
    publicNoticesWithin(NOTICES, NOW, OFF)
    expect(JSON.stringify(NOTICES)).toBe(copy)
  })

  it('an empty list is an empty answer either way', () => {
    expect(publicNoticesWithin([], NOW, OFF)).toEqual([])
    expect(publicNoticesWithin([], NOW, ON)).toEqual([])
  })
})

describe('publicFeedIncidents — the monitoring feed’s ended incidents', () => {
  const recent = [
    { group: 'Fibre', startedAt: '2026-12-04 11:50:00', endedAt: '2026-12-04 11:59:59' },
    { group: 'Core', startedAt: '2026-11-20 10:00:00', endedAt: '2026-11-20 10:01:00' },
    { group: 'Voice', startedAt: null, endedAt: null },
  ]

  it('history off: none, not even one that ended a second ago or cannot be dated', () => {
    expect(publicFeedIncidents(recent, NOW, OFF)).toEqual([])
  })

  it('history on: exactly what feedIncidentsWithin gives for the saved days', () => {
    expect(publicFeedIncidents(recent, NOW, ON)).toBe(recent)
    const week = publicHistoryWindow({ statusPublicHistoryEnabled: true, statusPublicHistoryDays: 7 })
    expect(publicFeedIncidents(recent, NOW, week)).toEqual(feedIncidentsWithin(recent, NOW, 7))
    expect(publicFeedIncidents(recent, NOW, week).map((i) => i.group)).toEqual(['Fibre', 'Voice'])
  })
})

describe('the status answer with history off — an ended notice changes nothing', () => {
  const feed = sanitiseStatusFeed({ state: 'up', groups: [{ name: 'Fibre', state: 'up' }, { name: 'Wireless', state: 'up' }], active_incidents: [], recent_incidents: [] }, NOW)
  const ended = [resolved('just-resolved', 0), resolved('resolved-yesterday', DAY, { services: ['Wireless'] }), maintenance('maint-auto-closed', -3 * DAY, -2 * DAY)]

  it('services and the overall state are the same with and without the ended notices', () => {
    const without = mergeNoticesIntoStatus(feed, publicNoticesWithin([], NOW, OFF), NOW, ['Voice'])
    const withEnded = mergeNoticesIntoStatus(feed, publicNoticesWithin(ended, NOW, OFF), NOW, ['Voice'])
    expect(withEnded).toEqual(without)
    expect(withEnded.notices).toEqual([])
  })

  it('the page’s lists hold no resolved card', () => {
    const status = mergeNoticesIntoStatus(feed, publicNoticesWithin(NOTICES, NOW, OFF), NOW)
    const view = buildStatusView({ ...status, recentIncidents: publicFeedIncidents(status.recentIncidents, NOW, OFF) })
    expect(view.resolved).toEqual([])
    expect([...view.outages, ...view.maintenance].map((c) => c.key).sort()).toEqual(ACTIVE_IDS.map((id) => `notice-${id}`).sort())
    expect([...view.outages, ...view.maintenance].every((c) => c.tone !== 'ok')).toBe(true)
  })
})

describe('the flag on the wire (historyEnabled)', () => {
  it('is false unless the answer says true', () => {
    expect(unknownStatus(NOW).historyEnabled).toBe(false)
    expect(sanitiseStatusFeed({ state: 'up', groups: [], historyEnabled: true }, NOW).historyEnabled).toBe(false)
    expect(parseNetworkStatus({ state: 'operational', groups: [], checkedAt: NOW }).historyEnabled).toBe(false)
    for (const value of ['true', 1, {}, null]) expect(parseNetworkStatus({ state: 'operational', groups: [], checkedAt: NOW, historyEnabled: value }).historyEnabled).toBe(false)
    expect(parseNetworkStatus({ state: 'operational', groups: [], checkedAt: NOW, historyEnabled: true }).historyEnabled).toBe(true)
    expect(parseNetworkStatus(null).historyEnabled).toBe(false)
  })

  it('is carried through the merge', () => {
    const feed = sanitiseStatusFeed({ state: 'up', groups: [] }, NOW)
    expect(mergeNoticesIntoStatus({ ...feed, historyEnabled: true }, [], NOW).historyEnabled).toBe(true)
  })
})

describe('the tabs of the public page', () => {
  it('history off: no Resolved tab; history on: the three tabs as before', () => {
    expect(visibleStatusTabs(false)).toEqual(['outages', 'maintenance'])
    expect(visibleStatusTabs(true)).toEqual(['outages', 'maintenance', 'resolved'])
  })

  it('a visitor left on Resolved when it goes away is shown the default tab', () => {
    expect(shownStatusTab('resolved', false)).toBe('outages')
    expect(shownStatusTab('resolved', true)).toBe('resolved')
    expect(shownStatusTab('maintenance', false)).toBe('maintenance')
    expect(shownStatusTab('outages', false)).toBe('outages')
  })
})

describe('knownHistoryEnabled — a failed refresh never changes which tabs there are', () => {
  it('follows every answer that arrives', () => {
    expect(knownHistoryEnabled({ historyEnabled: true }, false)).toBe(true)
    expect(knownHistoryEnabled({ historyEnabled: false }, true)).toBe(false)
  })

  it('keeps the last known value while there is no answer', () => {
    expect(knownHistoryEnabled(null, true)).toBe(true)
    expect(knownHistoryEnabled(null, false)).toBe(false)
    // The fallback status drawn after a failed refresh says "off"; it is not an answer and must not be used for this.
    expect(shownStatusTab('resolved', knownHistoryEnabled(null, true))).toBe('resolved')
    expect(visibleStatusTabs(knownHistoryEnabled(null, true))).toContain('resolved')
  })
})

describe('mediaOnCurrentNotice — whose photos visitors may still open with history off', () => {
  it('a photo on a notice that is still current', () => {
    expect(mediaOnCurrentNotice(NOTICES, OPEN_PHOTO, NOW)).toBe(true)
  })

  it('not a photo of a resolved notice, of maintenance closed by the safety net, or one nobody knows', () => {
    expect(mediaOnCurrentNotice(NOTICES, ENDED_PHOTO, NOW)).toBe(false)
    expect(mediaOnCurrentNotice(NOTICES, OLD_MAINT_PHOTO, NOW)).toBe(false)
    expect(mediaOnCurrentNotice(NOTICES, '44444444-4444-4444-8444-444444444444', NOW)).toBe(false)
    expect(mediaOnCurrentNotice([], OPEN_PHOTO, NOW)).toBe(false)
  })

  it('not a photo on a closing message', () => {
    const odd = notice('n', { entries: [{ id: 'e1', text: 'Down.', at: NOW }, { id: 'e2', text: 'Fixed.', at: NOW, closing: true, media: [PHOTO(OPEN_PHOTO)] }] })
    expect(mediaOnCurrentNotice([odd], OPEN_PHOTO, NOW)).toBe(false)
  })
})
