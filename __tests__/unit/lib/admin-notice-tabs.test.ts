import { describe, it, expect } from 'vitest'
import { parseStoredNotices, type Notice } from '@/lib/status-notices'
import {
  NO_ACTIVE_FILTER,
  activeCountLabel,
  activeFilterChoices,
  activeNotices,
  hasActiveFilter,
  isCurrentNotice,
  lastUpdateAt,
  matchesActiveFilter,
  noticeMessageRows,
  openRowId,
  searchForTab,
  tabAfterKey,
  tabFromSearch,
  tabLabel,
  toggleCategory,
  toggleRow,
} from '@/components/admin/network-status/noticeTabs'
import { NO_FILTERS, historyUrl, historyVersion, resolvedCountLabel, shownHistoryLoad, type HistoryAnswer, type HistoryResult } from '@/components/admin/network-status/historyClient'
import { noticeEndedAt } from '@/lib/status-notices'

const T = (hour: number, minute = 0) => `2026-12-03T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`
const NOW = Date.parse(T(12))

const NOTICES: Notice[] = parseStoredNotices([
  {
    id: 'out-old', category: 'outage', kind: 'full', services: ['Fibre'], area: '',
    places: { fibre: [{ id: 'r1', name: 'Northfield' }], towers: [] },
    entries: [{ id: 'e1', text: 'Fibre is down.', at: T(6) }],
    status: 'open', createdAt: T(6), resolvedAt: null, scheduledStart: null, scheduledEnd: null,
  },
  {
    id: 'out-new', category: 'outage', kind: 'partial', services: ['Wireless', 'Fibre'], area: 'Quarry road',
    places: { fibre: [], towers: [{ id: 't1', name: 'Hill Tower' }] },
    entries: [{ id: 'e1', text: 'Tower offline.', at: T(5) }, { id: 'e2', text: 'Generator connected.', at: T(9) }],
    status: 'open', createdAt: T(5), resolvedAt: null, scheduledStart: null, scheduledEnd: null,
  },
  {
    id: 'mnt-soon', category: 'maintenance', kind: 'planned', services: ['Core'], area: '',
    places: { fibre: [], towers: [] },
    entries: [{ id: 'e1', text: 'Router software update.', at: T(7) }],
    status: 'open', createdAt: T(7), resolvedAt: null, scheduledStart: T(20), scheduledEnd: T(22),
  },
  // Open in storage, but more than 24 hours past its planned end: visitors already see it as completed.
  {
    id: 'mnt-lapsed', category: 'maintenance', kind: 'planned', services: ['Core'], area: '',
    places: { fibre: [], towers: [] },
    entries: [{ id: 'e1', text: 'Old work.', at: '2026-11-30T08:00:00.000Z' }],
    status: 'open', createdAt: '2026-11-30T08:00:00.000Z', resolvedAt: null, scheduledStart: '2026-11-30T20:00:00.000Z', scheduledEnd: '2026-11-30T22:00:00.000Z',
  },
  {
    id: 'done', category: 'outage', kind: 'full', services: ['Fibre'], area: '',
    places: { fibre: [], towers: [] },
    entries: [{ id: 'e1', text: 'Down.', at: T(1) }, { id: 'e2', text: 'Fixed.', at: T(11), closing: true }],
    status: 'resolved', createdAt: T(1), resolvedAt: T(11), scheduledStart: null, scheduledEnd: null,
  },
  {
    id: 'inf', category: 'info', kind: null, services: ['General'], area: '',
    places: { fibre: [], towers: [] },
    entries: [{ id: 'e1', text: 'Office closed on the public holiday.', at: T(7) }],
    status: 'open', createdAt: T(7), resolvedAt: null, scheduledStart: null, scheduledEnd: null,
  },
])
const byId = (id: string) => NOTICES.find((n) => n.id === id) as Notice

describe('admin notices — which tab the address asks for', () => {
  it('reads the tab from the query string, and falls back to Active', () => {
    expect(tabFromSearch('?tab=new')).toBe('new')
    expect(tabFromSearch('?tab=history')).toBe('history')
    expect(tabFromSearch('?tab=active')).toBe('active')
    expect(tabFromSearch('')).toBe('active')
    expect(tabFromSearch('?tab=')).toBe('active')
    expect(tabFromSearch('?tab=History')).toBe('active')
    expect(tabFromSearch('?tab=__proto__')).toBe('active')
    expect(tabFromSearch('?other=1&tab=new')).toBe('new')
  })

  it('writes the tab into the query string, keeps other parameters and leaves the default tab out', () => {
    expect(searchForTab('', 'history')).toBe('?tab=history')
    expect(searchForTab('?tab=history', 'new')).toBe('?tab=new')
    expect(searchForTab('?tab=history', 'active')).toBe('')
    expect(searchForTab('?x=1&tab=new', 'active')).toBe('?x=1')
    expect(searchForTab('?x=1', 'new')).toBe('?x=1&tab=new')
  })

  it('round-trips every tab', () => {
    for (const tab of ['new', 'active', 'history'] as const) expect(tabFromSearch(searchForTab('?x=1', tab))).toBe(tab)
  })

  it('moves with the arrow keys (wrapping), Home and End; other keys do nothing', () => {
    expect(tabAfterKey('new', 'ArrowRight')).toBe('active')
    expect(tabAfterKey('history', 'ArrowRight')).toBe('new')
    expect(tabAfterKey('new', 'ArrowLeft')).toBe('history')
    expect(tabAfterKey('active', 'ArrowLeft')).toBe('new')
    expect(tabAfterKey('active', 'Home')).toBe('new')
    expect(tabAfterKey('active', 'End')).toBe('history')
    expect(tabAfterKey('active', 'Enter')).toBeNull()
    expect(tabAfterKey('active', 'a')).toBeNull()
  })

  it('puts a count on Active only, and only once it is known', () => {
    expect(tabLabel('active', 4)).toEqual({ name: 'Active', count: 4 })
    expect(tabLabel('active', 0)).toEqual({ name: 'Active', count: 0 })
    expect(tabLabel('active', null)).toEqual({ name: 'Active', count: null })
    expect(tabLabel('new', 4)).toEqual({ name: 'New notice', count: null })
    expect(tabLabel('history', 4)).toEqual({ name: 'Resolved & history', count: null })
  })
})

describe('admin notices — the Active list', () => {
  it('lists open notices only, and not maintenance the safety net already shows as completed', () => {
    expect(isCurrentNotice(byId('out-old'), NOW)).toBe(true)
    expect(isCurrentNotice(byId('mnt-soon'), NOW)).toBe(true)
    expect(isCurrentNotice(byId('mnt-lapsed'), NOW)).toBe(false)
    expect(isCurrentNotice(byId('done'), NOW)).toBe(false)
  })

  it('is exactly "has not ended" (noticeEndedAt), at the 24-hour edge too', () => {
    const lapsed = byId('mnt-lapsed')
    const end = Date.parse(lapsed.scheduledEnd as string)
    for (const at of [end, end + 24 * 3600_000, end + 24 * 3600_000 + 1, NOW]) {
      for (const notice of NOTICES) expect(isCurrentNotice(notice, at)).toBe(noticeEndedAt(notice, at) === null)
    }
    expect(isCurrentNotice(lapsed, end + 24 * 3600_000)).toBe(true)
    expect(isCurrentNotice(lapsed, end + 24 * 3600_000 + 1)).toBe(false)
  })

  it('puts a notice whose time cannot be read, or that has no message, last', () => {
    const broken = { ...byId('out-old'), id: 'broken', entries: [{ id: 'e1', text: 'x', at: 'not a time' }] }
    const empty = { ...byId('out-old'), id: 'empty', entries: [] }
    expect(activeNotices([broken, empty, ...NOTICES], NOW).map((n) => n.id)).toEqual(['out-new', 'mnt-soon', 'inf', 'out-old', 'broken', 'empty'])
    expect(activeNotices([byId('out-old'), broken, byId('out-new')], NOW).map((n) => n.id)).toEqual(['out-new', 'out-old', 'broken'])
  })

  it('orders by latest update first; equal times keep their stored order', () => {
    expect(activeNotices(NOTICES, NOW).map((n) => n.id)).toEqual(['out-new', 'mnt-soon', 'inf', 'out-old'])
    expect(activeNotices([], NOW)).toEqual([])
  })

  it('does not change the list it is given', () => {
    const before = NOTICES.map((n) => n.id)
    activeNotices(NOTICES, NOW)
    expect(NOTICES.map((n) => n.id)).toEqual(before)
  })

  it('takes the time of the newest message, whatever order the entries are stored in', () => {
    expect(lastUpdateAt(byId('out-new'))).toBe(T(9))
    expect(lastUpdateAt(byId('out-old'))).toBe(T(6))
    expect(lastUpdateAt({ ...byId('out-new'), entries: [...byId('out-new').entries].reverse() })).toBe(T(9))
    expect(lastUpdateAt({ ...byId('out-old'), entries: [] })).toBe('')
  })
})

describe('admin notices — search and filters on the Active list', () => {
  const open = activeNotices(NOTICES, NOW)
  const ids = (filter: Parameters<typeof matchesActiveFilter>[1]) => open.filter((n) => matchesActiveFilter(n, filter)).map((n) => n.id)

  it('matches everything when nothing is set', () => {
    expect(hasActiveFilter(NO_ACTIVE_FILTER)).toBe(false)
    expect(hasActiveFilter({ ...NO_ACTIVE_FILTER, q: '   ' })).toBe(false)
    expect(ids(NO_ACTIVE_FILTER)).toHaveLength(4)
  })

  it('searches the heading, services, places and every message, ignoring case and outer spaces', () => {
    expect(ids({ ...NO_ACTIVE_FILTER, q: '  GENERATOR ' })).toEqual(['out-new'])
    expect(ids({ ...NO_ACTIVE_FILTER, q: 'northfield' })).toEqual(['out-old'])
    expect(ids({ ...NO_ACTIVE_FILTER, q: 'hill tower' })).toEqual(['out-new'])
    expect(ids({ ...NO_ACTIVE_FILTER, q: 'quarry' })).toEqual(['out-new'])
    expect(ids({ ...NO_ACTIVE_FILTER, q: 'planned maintenance' })).toEqual(['mnt-soon'])
    expect(ids({ ...NO_ACTIVE_FILTER, q: 'no such words' })).toEqual([])
    expect(ids({ ...NO_ACTIVE_FILTER, q: '.*' })).toEqual([])
  })

  it('narrows by service and by category, together with the search', () => {
    expect(hasActiveFilter({ ...NO_ACTIVE_FILTER, service: 'Fibre' })).toBe(true)
    expect(ids({ ...NO_ACTIVE_FILTER, service: 'Fibre' })).toEqual(['out-new', 'out-old'])
    expect(ids({ ...NO_ACTIVE_FILTER, categories: ['maintenance', 'info'] })).toEqual(['mnt-soon', 'inf'])
    expect(ids({ q: 'tower', service: 'Fibre', categories: ['outage'] })).toEqual(['out-new'])
    expect(ids({ q: 'tower', service: 'Core', categories: [] })).toEqual([])
  })

  it('offers "all" then each service on the list, with the number each choice would show', () => {
    const choices = activeFilterChoices(open, NO_ACTIVE_FILTER)
    expect(choices.services).toEqual([
      { service: '', count: 4 }, { service: 'Wireless', count: 1 }, { service: 'Fibre', count: 2 }, { service: 'Core', count: 1 }, { service: 'General', count: 1 },
    ])
    expect(choices.categories).toEqual([{ category: 'outage', count: 2 }, { category: 'maintenance', count: 1 }, { category: 'info', count: 1 }])
    // The numbers follow the other choices already made.
    expect(activeFilterChoices(open, { ...NO_ACTIVE_FILTER, service: 'Core' }).categories).toEqual([
      { category: 'outage', count: 0 }, { category: 'maintenance', count: 1 }, { category: 'info', count: 0 },
    ])
    expect(activeFilterChoices([], NO_ACTIVE_FILTER).services).toEqual([{ service: '', count: 0 }])
  })

  it('ticks and unticks a category without changing the list it was given', () => {
    const start = ['info'] as const
    expect(toggleCategory(start, 'outage')).toEqual(['outage', 'info'])
    expect(toggleCategory(['outage', 'info'], 'info')).toEqual(['outage'])
    expect(start).toEqual(['info'])
  })

  it('words the count line', () => {
    expect(activeCountLabel(3, 3, false)).toBe('3 open notices, latest update first')
    expect(activeCountLabel(1, 1, false)).toBe('1 open notice, latest update first')
    expect(activeCountLabel(1, 3, true)).toBe('Showing 1 of 3 open notices')
    expect(activeCountLabel(0, 1, true)).toBe('Showing 0 of 1 open notice')
  })
})

describe('admin notices — one row open at a time', () => {
  it('opens a row, closes it when pressed again, and swaps to another', () => {
    expect(toggleRow(null, 'a')).toBe('a')
    expect(toggleRow('a', 'a')).toBeNull()
    expect(toggleRow('a', 'b')).toBe('b')
  })

  it('treats a row that is no longer listed as closed', () => {
    const open = activeNotices(NOTICES, NOW)
    expect(openRowId('out-new', open)).toBe('out-new')
    expect(openRowId('done', open)).toBeNull()
    expect(openRowId(null, open)).toBeNull()
    expect(openRowId('out-new', [])).toBeNull()
  })
})

describe('admin notices — a thread reads newest first', () => {
  const entry = (id: string, hour: number, closing = false) => ({ id, text: `text ${id}`, at: T(hour), ...(closing ? { closing: true as const } : {}) })
  const five = { status: 'open' as const, entries: [entry('first', 1), entry('u1', 2), entry('u2', 3), entry('u3', 4), entry('u4', 5)] }
  const ids = (rows: Array<{ entry: { id: string } }>) => rows.map((row) => row.entry.id)

  it('lists every message newest first with the first post last, when nothing folds', () => {
    const rows = noticeMessageRows(five, false, false)
    expect(rows?.hidden).toBe(0)
    expect(ids(rows?.shown ?? [])).toEqual(['u4', 'u3', 'u2', 'u1', 'first'])
    expect(rows?.earlier).toEqual([])
    expect(rows?.shown.map((row) => row.label)).toEqual(['UPDATE', 'UPDATE', 'UPDATE', 'UPDATE', null])
    expect(rows?.shown.map((row) => row.marker)).toEqual(['latest', null, null, null, null])
  })

  it('gives the same order whatever order the entries are stored in', () => {
    expect(ids(noticeMessageRows({ ...five, entries: [...five.entries].reverse() }, false, false)?.shown ?? [])).toEqual(['u4', 'u3', 'u2', 'u1', 'first'])
  })

  it('folds older messages away in a row of the Active tab, by the public page\'s rule', () => {
    const folded = noticeMessageRows(five, true, false)
    expect(folded?.hidden).toBe(2)
    expect(ids(folded?.shown ?? [])).toEqual(['u4', 'u3', 'u2'])
    expect(folded?.earlier).toEqual([])
    const open = noticeMessageRows(five, true, true)
    expect(ids(open?.shown ?? [])).toEqual(['u4', 'u3', 'u2'])
    expect(ids(open?.earlier ?? [])).toEqual(['u1', 'first'])
    // Nothing to fold: a short thread shows whole.
    expect(noticeMessageRows({ status: 'open', entries: [entry('first', 1), entry('u1', 2)] }, true, false)).toMatchObject({ hidden: 0 })
  })

  it('puts the closing message of a closed notice on top, marked RESOLVED', () => {
    const closed = noticeMessageRows({ status: 'resolved', entries: [entry('first', 1), entry('u1', 2), entry('end', 3, true)] }, false, false)
    expect(closed?.shown.map((row) => [row.entry.id, row.label, row.marker])).toEqual([
      ['end', 'RESOLVED', 'resolved'], ['u1', 'UPDATE', null], ['first', null, null],
    ])
  })

  it('handles one message and none', () => {
    expect(noticeMessageRows({ status: 'open', entries: [entry('only', 1)] }, true, false)).toEqual({
      hidden: 0, shown: [{ entry: entry('only', 1), label: null, marker: null }], earlier: [],
    })
    expect(noticeMessageRows({ status: 'open', entries: [] }, false, false)).toBeNull()
  })
})

describe('admin history — reading again without blanking the list', () => {
  const answer = { history: { page: 1, pages: 1, total: 0, perPage: 20, days: [] }, services: [], today: '2026-12-03' } as unknown as HistoryAnswer
  const ready: HistoryResult = { key: '/h?page=1#0#0', url: '/h?page=1', load: { state: 'ready', answer, now: 1 } }

  it('shows its own answer once it has arrived', () => {
    expect(shownHistoryLoad(ready, '/h?page=1#0#0', '/h?page=1')).toEqual({ load: ready.load, refreshing: false })
  })

  it('keeps the rows on screen while the same address is read again after a change', () => {
    expect(shownHistoryLoad(ready, '/h?page=1#0#1', '/h?page=1')).toEqual({ load: ready.load, refreshing: true })
  })

  it('shows loading for another page or filter, for the first load, and for a retry after a failure', () => {
    expect(shownHistoryLoad(ready, '/h?page=2#0#0', '/h?page=2')).toEqual({ load: { state: 'loading' }, refreshing: false })
    expect(shownHistoryLoad(null, '/h?page=1#0#0', '/h?page=1')).toEqual({ load: { state: 'loading' }, refreshing: false })
    const failed: HistoryResult = { key: '/h?page=1#0#0', url: '/h?page=1', load: { state: 'error', message: 'No.' } }
    expect(shownHistoryLoad(failed, '/h?page=1#1#0', '/h?page=1')).toEqual({ load: { state: 'loading' }, refreshing: false })
    expect(shownHistoryLoad(failed, '/h?page=1#0#0', '/h?page=1').load).toEqual({ state: 'error', message: 'No.' })
  })

  it('only catches up with changes while the history is on screen', () => {
    expect(historyVersion(0, 3, false)).toBe(0)
    expect(historyVersion(0, 3, true)).toBe(3)
    expect(historyVersion(3, 3, true)).toBe(3)
  })

  it('words the count of resolved notices, with the page range only when there is more than one page', () => {
    expect(resolvedCountLabel({ page: 1, pages: 1, total: 0, perPage: 20 })).toBe('')
    expect(resolvedCountLabel({ page: 1, pages: 1, total: 1, perPage: 20 })).toBe('1 resolved notice, newest first')
    expect(resolvedCountLabel({ page: 1, pages: 1, total: 7, perPage: 20 })).toBe('7 resolved notices, newest first')
    expect(resolvedCountLabel({ page: 2, pages: 3, total: 53, perPage: 20 })).toBe('53 resolved notices, newest first · Showing 21 to 40 of 53')
  })

  it('asks for ended notices only when told to, and leaves the address alone otherwise', () => {
    expect(historyUrl(NO_FILTERS)).toBe('/api/status-notices/history?page=1')
    expect(historyUrl(NO_FILTERS, false)).toBe('/api/status-notices/history?page=1')
    expect(historyUrl(NO_FILTERS, true)).toBe('/api/status-notices/history?page=1&ended=1')
    expect(historyUrl({ ...NO_FILTERS, page: 2, service: 'Fibre' }, true)).toBe('/api/status-notices/history?page=2&service=Fibre&ended=1')
  })
})
