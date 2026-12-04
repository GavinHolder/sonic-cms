import { describe, it, expect } from 'vitest'
import { parseStoredNotices, parseStoredNoticesStrict, toPublicNotices, type Notice } from '@/lib/status-notices'
import { legacyExport, noticeFromRowStrict, noticesFromRows, rowToRawNotice, rowToRawNoticeBase, type NoticeRow } from '@/lib/status-notices-rows'
import {
  MAX_MEDIA_PER_ENTRY, NOTICE_MEDIA_VARIANTS, entryMediaReadsClean, isNoticeMediaVariant, isNoticeMediaId, publicMediaField, readEntryMedia, sameMediaIds, withEntryMedia,
} from '@/lib/status-notices-media-model'
import { buildStatusView, type NetworkStatus } from '@/lib/network-status'
import { adminNoticeMediaUrl, noticeMediaUrl } from '@/lib/status-notices-media-urls'
import { noticePhotoHeaders } from '@/lib/media/serve-headers'

const mid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const photo = (n: number) => ({ id: mid(n), kind: 'image' as const, width: 800, height: 600 })
const AT = '2026-12-03T09:00:00.000Z'

const raw = (entries: unknown[], over: Record<string, unknown> = {}) => ({
  id: 'n1', category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] },
  entries, status: 'open', createdAt: AT, resolvedAt: null, scheduledStart: null, scheduledEnd: null, ...over,
})
const row = (media: unknown): NoticeRow => ({
  id: 'n1', category: 'outage', kind: 'full', services: ['Fibre'], area: '', places: { fibre: [], towers: [] }, status: 'open',
  createdAt: new Date(AT), resolvedAt: null, scheduledStart: null, scheduledEnd: null,
  entries: [
    { id: 'e1', seq: 0, text: 'Fibre is down.', at: new Date(AT), closing: false, supersededAt: null, ...(media === undefined ? {} : { media }) },
    { id: 'e2', seq: 1, text: 'Engineers on site.', at: new Date(AT), closing: false, supersededAt: null, ...(media === undefined ? {} : { media: [] }) },
  ],
} as unknown as NoticeRow)

describe('the photo model — an allow-list reader', () => {
  it('isNoticeMediaId: a lower-case UUID and nothing else', () => {
    expect(isNoticeMediaId(mid(1))).toBe(true)
    for (const bad of [mid(1).toUpperCase().replace('0000-4', 'ABCD-4'), `${mid(1)}/../x`, ` ${mid(1)}`, 'e1', '', null, 5, mid(1).replace('-4', '-0')]) expect(isNoticeMediaId(bad), String(bad)).toBe(false)
  })

  it('readEntryMedia keeps well-formed items, drops the rest, keeps a repeated id once, and stops at 4', () => {
    expect(readEntryMedia(undefined)).toEqual([])
    expect(readEntryMedia('nope')).toEqual([])
    expect(readEntryMedia([
      { ...photo(1), fileKey: '/data/x', uploadedByRef: 'user:7', sha256: 'abc' }, // extra fields never pass through
      photo(1),
      { ...photo(2), kind: 'video' }, { ...photo(3), width: 0 }, { ...photo(4), height: 20_001 }, { ...photo(5), width: 1.5 }, { id: 'x', kind: 'image', width: 1, height: 1 }, null, 'text',
      photo(6),
    ])).toEqual([photo(1), photo(6)])
    expect(readEntryMedia([1, 2, 3, 4, 5, 6].map(photo))).toHaveLength(MAX_MEDIA_PER_ENTRY)
  })

  it('withEntryMedia / publicMediaField (I3): no photos = no key; photos = the last key', () => {
    const entry = { id: 'e1', text: 'Hello.', at: AT }
    expect(withEntryMedia(entry, undefined)).toBe(entry)
    expect(JSON.stringify(withEntryMedia({ ...entry, media: [photo(1)] }, []))).toBe(JSON.stringify(entry))
    expect(Object.keys(withEntryMedia({ media: [photo(9)], ...entry }, [photo(1)]))).toEqual(['id', 'text', 'at', 'media'])
    expect(publicMediaField(undefined)).toEqual({})
    expect(publicMediaField([])).toEqual({})
    expect(publicMediaField([{ ...photo(1), secret: 'x' } as never])).toEqual({ media: [photo(1)] })
    expect(sameMediaIds([mid(1), mid(2)], [mid(1), mid(2)])).toBe(true)
    expect(sameMediaIds([mid(1), mid(2)], [mid(2), mid(1)])).toBe(false)
  })
})

describe('reading stored notices with photos', () => {
  it('test_old_reader_ignores_media_key (F11): the lenient reader reads a notice with, without, or with broken photos', () => {
    const [notice] = parseStoredNotices([raw([{ id: 'e1', text: 'Fibre is down.', at: AT, media: [photo(1), { id: 'junk' }], futureKey: true }])])
    expect(notice.entries[0]).toEqual({ id: 'e1', text: 'Fibre is down.', at: AT, media: [photo(1)] })
    const [plain] = parseStoredNotices([raw([{ id: 'e1', text: 'Fibre is down.', at: AT, media: 'broken' }])])
    expect(plain.entries[0]).toEqual({ id: 'e1', text: 'Fibre is down.', at: AT })
  })

  it('I10: a closing message never carries photos, whatever is stored', () => {
    const [notice] = parseStoredNotices([raw([{ id: 'e1', text: 'Down.', at: AT }, { id: 'e2', text: 'Fixed.', at: AT, closing: true, media: [photo(1)] }], { status: 'resolved', resolvedAt: AT })])
    expect(notice.entries[1]).not.toHaveProperty('media')
    expect(JSON.stringify(toPublicNotices([notice], AT))).not.toContain('media')
  })

  it('test_strict_reader_media_validation (F12): only a photo whose id is not a UUID stops writes to its notice', () => {
    const strict = (media: unknown) => parseStoredNoticesStrict([raw([{ id: 'e1', text: 'Fibre is down.', at: AT, media }])])
    expect(strict([photo(1), photo(2)])?.[0].entries[0].media).toEqual([photo(1), photo(2)])
    expect(strict([{ ...photo(1), width: 0 }])?.[0].entries[0]).not.toHaveProperty('media') // a bad size: not shown, writes still work
    expect(strict([{ ...photo(1), id: 'not-a-uuid' }])).toBeNull()
    expect(strict('broken')).toBeNull()
    expect(entryMediaReadsClean([{ id: 'e1' }, { id: 'e2', media: [photo(1)] }])).toBe(true)

    const good = row([{ ...photo(2), position: 1 }, { ...photo(1), position: 0 }])
    expect(noticeFromRowStrict(good).entries.map((e) => e.media)).toEqual([[photo(1), photo(2)], undefined]) // by position, not by the order the rows came in
    const bad = row([{ ...photo(1), id: '../../etc/passwd', position: 0 }])
    expect(() => noticeFromRowStrict(bad)).toThrow()
    expect(noticesFromRows([bad])[0].entries[0]).not.toHaveProperty('media') // readers still show the text
  })
})

describe('rows → notices', () => {
  it('a row read with the photo include but without photos (`media: []`) gives exactly what it gave before photos existed', () => {
    const before = row(undefined)
    const empty = row([])
    expect(JSON.stringify(rowToRawNotice(empty))).toBe(JSON.stringify(rowToRawNoticeBase(before)))
    expect(JSON.stringify(noticesFromRows([empty]))).toBe(JSON.stringify(noticesFromRows([before])))
    expect(JSON.stringify(noticesFromRows([empty]))).not.toContain('media')
  })

  it('photos become the last key of their entry, and I9: the legacy export never has them', () => {
    const withPhotos = row([{ ...photo(1), position: 0, sha256: 'abc', originalName: 'secret.jpg' }])
    const [notice] = noticesFromRows([withPhotos])
    expect(Object.keys(notice.entries[0]).at(-1)).toBe('media')
    expect(notice.entries[0].media).toEqual([photo(1)])
    expect(JSON.stringify(notice)).not.toContain('secret')
    expect(JSON.stringify(legacyExport([withPhotos]))).toBe(JSON.stringify(legacyExport([row(undefined)])))
  })
})

describe('the status page cards', () => {
  const status = (notices: Notice[]): NetworkStatus => ({
    state: 'operational', groups: [], activeIncidents: [], recentIncidents: [], checkedAt: AT, generatedAt: AT, notices: toPublicNotices(notices, AT),
  } as unknown as NetworkStatus)

  it('carry photos on the entry, the opening and each update, and no key at all when there are none', () => {
    const [notice] = parseStoredNotices([raw([{ id: 'e1', text: 'Fibre is down.', at: AT, media: [photo(1)] }, { id: 'e2', text: 'Plain update.', at: '2026-12-03T09:05:00.000Z' }, { id: 'e3', text: 'Photo update.', at: '2026-12-03T09:10:00.000Z', media: [photo(2), photo(3)] }])])
    const card = buildStatusView(status([notice]), AT).outages[0]
    expect(card.thread?.opening.media).toEqual([photo(1)])
    expect(card.thread?.updates.map((u) => u.media)).toEqual([undefined, [photo(2), photo(3)]])
    expect(card.thread?.updates[0]).not.toHaveProperty('media')
    expect(card.entries.map((e) => 'media' in e)).toEqual([true, false, true])

    const [plain] = parseStoredNotices([raw([{ id: 'e1', text: 'Fibre is down.', at: AT }])])
    expect(JSON.stringify(buildStatusView(status([plain]), AT))).not.toContain('media')
  })
})

describe('addresses and headers', () => {
  it('noticeMediaUrl is the only URL builder: relative, id escaped, always with ?v=1; one list of variants', () => {
    expect(NOTICE_MEDIA_VARIANTS).toEqual(['full', 'thumb'])
    expect(['full', 'thumb', 'original', '', 'full?v=1', null].map(isNoticeMediaVariant)).toEqual([true, true, false, false, false, false])
    expect(noticeMediaUrl(mid(1), 'thumb')).toBe(`/api/public/notice-media/${mid(1)}/thumb?v=1`)
    expect(adminNoticeMediaUrl(mid(1), 'full')).toBe(`/api/status-notices/media/${mid(1)}/full?v=1`)
    expect(noticeMediaUrl('../x?y', 'full')).toBe('/api/public/notice-media/..%2Fx%3Fy/full?v=1')
  })

  it('noticePhotoHeaders: visitors get a short private cache, staff none; never immutable or public', () => {
    const visitor = noticePhotoHeaders('a-full.webp', 10, { admin: false, etag: '"a-full"' })
    expect(visitor).toEqual({
      'Content-Type': 'image/webp', 'Content-Length': '10', 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline; filename="a-full.webp"', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin', ETag: '"a-full"',
    })
    const staff = noticePhotoHeaders('a-full.webp', null, { admin: true, etag: '"a-full"' })
    expect(staff['Cache-Control']).toBe('private, no-store')
    expect(staff).not.toHaveProperty('Content-Length')
  })
})
