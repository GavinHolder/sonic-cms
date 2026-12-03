import { describe, it, expect } from 'vitest'
import { parseStoredNotices, type Notice } from '@/lib/status-notices'
import { entryRowData, legacyExport, noticeFromRowStrict, noticeRowData, noticesFromRows, rowToRawNotice, type NoticeRow } from '@/lib/status-notices-rows'
import { runNoticeOp, type NoticeOp } from '@/lib/status-notices-ops'

const T = (minute: number) => `2026-12-03T09:${String(minute).padStart(2, '0')}:00.000Z`

/** A legacy file as the old store wrote it (newest first). */
const FILE: unknown[] = [
  {
    id: 'm1', category: 'maintenance', kind: 'planned', services: ['Fibre', 'Wireless'], area: 'North',
    places: { fibre: [{ id: 'r1', name: 'Northfield' }], towers: [{ id: 't1', name: 'Hill Tower' }] },
    entries: [{ id: 'e1', text: 'Planned work.', at: T(5) }],
    status: 'open', createdAt: T(5), resolvedAt: null, scheduledStart: T(30), scheduledEnd: T(50),
  },
  {
    id: 'o1', category: 'outage', kind: 'full', services: ['Fibre'], area: '',
    places: { fibre: [], towers: [] },
    entries: [{ id: 'e1', text: 'Fibre is down.', at: T(1) }, { id: 'e2', text: 'Line one\nline two.', at: T(2) }, { id: 'e3', text: 'Fixed.', at: T(3), closing: true }],
    status: 'resolved', createdAt: T(1), resolvedAt: T(3), scheduledStart: null, scheduledEnd: null,
  },
  // Stored before places existed, and reopened since: it still carries its closing entry.
  {
    id: 'i1', category: 'info', kind: null, services: ['General'], area: '',
    entries: [{ id: 'a', text: 'Notice.', at: T(0) }, { id: 'b', text: 'Done.', at: T(1), closing: true }, { id: 'c', text: 'More.', at: T(2) }],
    status: 'open', createdAt: T(0), resolvedAt: null, scheduledStart: null, scheduledEnd: null,
  },
]

/** What the import stores for a notice read from the file. */
function toRow(notice: Notice): NoticeRow {
  return { ...noticeRowData(notice, null), entries: notice.entries.map((e, seq) => ({ ...entryRowData(notice.id, e, seq, null), supersededAt: null })) }
}

describe('status notice rows — file → rows → notices', () => {
  const fromFile = parseStoredNotices(FILE)
  const rows = fromFile.map(toRow)

  it('gives back exactly what the file reader gives, byte for byte', () => {
    const fromRows = noticesFromRows(rows)
    expect(fromRows).toEqual(fromFile)
    expect(JSON.stringify(fromRows)).toBe(JSON.stringify(fromFile))
  })

  it('writes the legacy shape: legacy key order, ISO times, closing only when true', () => {
    const raw = rowToRawNotice(rows[1])
    expect(Object.keys(raw)).toEqual(['id', 'category', 'kind', 'services', 'area', 'places', 'status', 'createdAt', 'resolvedAt', 'scheduledStart', 'scheduledEnd', 'entries'])
    expect(raw.createdAt).toBe(T(1))
    expect(raw.entries).toEqual([
      { id: 'e1', text: 'Fibre is down.', at: T(1) },
      { id: 'e2', text: 'Line one\nline two.', at: T(2) },
      { id: 'e3', text: 'Fixed.', at: T(3), closing: true },
    ])
    expect(legacyExport(rows)).toEqual(rows.map(rowToRawNotice))
  })

  it('keeps the places key order whatever order the database returns the keys in', () => {
    const shuffled = { ...rows[0], places: { towers: [{ name: 'Hill Tower', id: 't1' }], fibre: [{ name: 'Northfield', id: 'r1' }] } }
    expect(JSON.stringify(noticesFromRows([shuffled])[0].places)).toBe('{"fibre":[{"id":"r1","name":"Northfield"}],"towers":[{"id":"t1","name":"Hill Tower"}]}')
  })

  it('the closing flag survives a reopen', () => {
    const reopened = noticesFromRows([rows[2]])[0]
    expect(reopened.status).toBe('open')
    expect(reopened.entries.map((e) => e.closing ?? false)).toEqual([false, true, false])
  })

  it('a superseded closing entry is never shown, and entries come out in seq order', () => {
    const at = new Date(T(9))
    const row: NoticeRow = {
      ...rows[1],
      entries: [
        { id: 'new', seq: 3, text: 'Fixed again.', at, closing: true, supersededAt: null },
        { id: 'e2', seq: 1, text: 'Second.', at: new Date(T(2)), closing: false, supersededAt: null },
        { id: 'old', seq: 2, text: 'Fixed.', at: new Date(T(3)), closing: true, supersededAt: at },
        { id: 'e1', seq: 0, text: 'First.', at: new Date(T(1)), closing: false, supersededAt: null },
      ],
    }
    expect(noticesFromRows([row])[0].entries.map((e) => e.id)).toEqual(['e1', 'e2', 'new'])
    expect(noticeFromRowStrict(row).entries.at(-1)).toEqual({ id: 'new', text: 'Fixed again.', at: T(9), closing: true })
  })

  it('the strict reader refuses a row that does not read cleanly', () => {
    expect(() => noticeFromRowStrict({ ...rows[0], category: 'nonsense' })).toThrow(expect.objectContaining({ name: 'NoticeStoreError' }))
    expect(() => noticeFromRowStrict({ ...rows[0], entries: [] })).toThrow(expect.objectContaining({ name: 'NoticeStoreError' }))
  })

  it('applies the same 200 cap as the file reader: the oldest resolved notices are left out', () => {
    const many = Array.from({ length: 205 }, (_, i) => toRow({ ...fromFile[1], id: `n${i}` }))
    const shown = noticesFromRows(many)
    expect(shown).toHaveLength(200)
    expect(shown.at(-1)?.id).toBe('n199')
  })

  it('row data: times become dates, an actor is recorded, no actor is "not recorded"', () => {
    const data = noticeRowData(fromFile[0], { ref: 'user:7', name: 'sam' })
    expect(data.createdAt).toEqual(new Date(T(5)))
    expect(data.scheduledEnd).toEqual(new Date(T(50)))
    expect(data.resolvedAt).toBeNull()
    expect([data.authorRef, data.authorName]).toEqual(['user:7', 'sam'])
    expect(entryRowData('m1', { id: 'e9', text: 'x', at: T(6), closing: true }, 4, null)).toEqual({
      noticeId: 'm1', id: 'e9', seq: 4, text: 'x', at: new Date(T(6)), closing: true, authorRef: null, authorName: null,
    })
  })
})

describe('runNoticeOp — one explicit operation at a time', () => {
  const tools = { now: T(20), newId: (() => { let n = 0; return () => `new-${++n}` })() }
  const list = parseStoredNotices(FILE)
  const run = (op: NoticeOp) => runNoticeOp(list, op, tools)

  it('dispatches every kind to the existing pure function', () => {
    const created = run({ kind: 'create', input: { category: 'outage', kind: 'partial', services: ['Fibre'], area: '', text: 'Slow.', scheduledStart: null, scheduledEnd: null } })
    expect(created.ok && created.notice.entries[0].text).toBe('Slow.')
    const added = run({ kind: 'add_entry', noticeId: 'm1', text: 'Still on track.' })
    expect(added.ok && added.notice.entries).toHaveLength(2)
    const edited = run({ kind: 'edit_entry', noticeId: 'o1', entryId: 'e2', text: 'Corrected.' })
    expect(edited.ok && edited.notice.entries[1].text).toBe('Corrected.')
    const closed = run({ kind: 'close', noticeId: 'i1', message: 'All done.' })
    expect(closed.ok && closed.notice.entries.map((e) => e.text)).toEqual(['Notice.', 'More.', 'All done.'])
    const reopened = run({ kind: 'reopen', noticeId: 'o1' })
    expect(reopened.ok && reopened.notice.status).toBe('open')
    const scheduled = run({ kind: 'schedule', noticeId: 'm1', start: T(40), end: T(55) })
    expect(scheduled.ok && scheduled.notice.scheduledStart).toBe(T(40))
    const deleted = run({ kind: 'delete', noticeId: 'o1' })
    expect(deleted.ok && deleted.notices.map((n) => n.id)).toEqual(['m1', 'i1'])
  })

  it('keeps the refusals: unknown id, closed notice', () => {
    expect(run({ kind: 'delete', noticeId: 'nope' })).toEqual({ ok: false, code: 'NOT_FOUND', message: 'That update no longer exists.' })
    expect(run({ kind: 'add_entry', noticeId: 'o1', text: 'x' })).toMatchObject({ ok: false, code: 'INVALID' })
  })
})
