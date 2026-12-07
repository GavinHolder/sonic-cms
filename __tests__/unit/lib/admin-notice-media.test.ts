/**
 * Admin photo composer for status notices: the pure parts.
 * - noticeMediaRules: limits, pre-checks, error copy, mediaIds in a request body
 * - noticeMediaQueue: the list of photos being added (reducer)
 * - noticeMediaClient: one upload, with the session refresh and the busy retry
 */
import { describe, it, expect, vi } from 'vitest'
import { MAX_MEDIA_PER_ENTRY, NOTICE_PHOTO_MAX_BYTES, NOTICE_PHOTO_TYPES } from '@/lib/status-notices-media-model'
import { DECODER_FORMAT, isPhotoType } from '@/lib/media/image'
import {
  LIMIT_REACHED_MESSAGE,
  formatBytes,
  mediaIdsField,
  photoAlt,
  precheckFile,
  readUploadOutcome,
  uploadErrorFor,
  uploadNameHeader,
  waitingReason,
} from '@/components/admin/network-status/noticeMediaRules'
import {
  EMPTY_QUEUE,
  nextQueued,
  pendingCount,
  queueMediaIds,
  queueMediaIdsField,
  queueReducer,
  slotsLeft,
  unpostedCount,
  type PhotoQueue,
  type QueueAction,
} from '@/components/admin/network-status/noticeMediaQueue'
import { uploadNoticePhoto, type SendPhoto, type SendResult } from '@/components/admin/network-status/noticeMediaClient'

vi.mock('@/lib/prisma', () => ({ prisma: {}, default: {} }))

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const file = (name: string, size = 1000, type = 'image/jpeg') => ({ name, size, type })
const run = (actions: QueueAction[], from: PhotoQueue = EMPTY_QUEUE) => actions.reduce(queueReducer, from)
const add = (...files: Array<ReturnType<typeof file>>): QueueAction => ({
  type: 'add',
  files: files.map((f) => ({ key: f.name, file: f, preview: `blob:${f.name}` })),
})

describe('one set of limits for the server and the composer', () => {
  it('is 8 MB, and the upload route reads the same number', async () => {
    const server = await import('@/lib/status-notices-media-upload')
    expect(NOTICE_PHOTO_MAX_BYTES).toBe(8 * 1024 * 1024)
    expect(server.NOTICE_UPLOAD_MAX_BYTES).toBe(NOTICE_PHOTO_MAX_BYTES)
  })

  it('is JPG, PNG and WebP, and the server converts exactly those', () => {
    expect([...NOTICE_PHOTO_TYPES].sort()).toEqual(['image/jpeg', 'image/png', 'image/webp'])
    expect(Object.keys(DECODER_FORMAT).sort()).toEqual([...NOTICE_PHOTO_TYPES].sort())
    for (const type of NOTICE_PHOTO_TYPES) expect(isPhotoType(type)).toBe(true)
    for (const type of ['image/gif', 'image/heic', 'image/svg+xml', 'video/mp4']) expect(precheckFile(file('x', 10, type))).not.toBeNull()
  })
})

describe('precheckFile', () => {
  it('passes a JPG, PNG or WebP within the size cap', () => {
    expect(precheckFile(file('a.jpg'))).toBeNull()
    expect(precheckFile(file('a.png', NOTICE_PHOTO_MAX_BYTES, 'image/png'))).toBeNull()
    expect(precheckFile(file('a.webp', 1, 'image/webp'))).toBeNull()
  })

  it('falls back to the extension when the browser gives no type', () => {
    expect(precheckFile(file('A.JPEG', 10, ''))).toBeNull()
    expect(precheckFile(file('notes.txt', 10, ''))).toMatch(/JPG, PNG or WebP/)
    expect(precheckFile(file('noextension', 10, ''))).toMatch(/JPG, PNG or WebP/)
  })

  it('refuses other types, with its own words for video', () => {
    expect(precheckFile(file('a.heic', 10, 'image/heic'))).toMatch(/cannot be shown on the website/)
    expect(precheckFile(file('a.mp4', 10, 'video/mp4'))).toMatch(/Video is not supported yet/)
  })

  it('refuses an empty file and one byte over the cap', () => {
    expect(precheckFile(file('a.jpg', 0))).toMatch(/empty/)
    expect(precheckFile(file('a.jpg', NOTICE_PHOTO_MAX_BYTES + 1))).toMatch(/larger than 8 MB/)
    expect(precheckFile(file('a.jpg', Number.NaN))).toMatch(/empty/)
  })
})

describe('uploadErrorFor', () => {
  const cases: Array<[number, string | null, RegExp, boolean]> = [
    [400, 'UNSUPPORTED_TYPE', /JPG, PNG or WebP/, false],
    [400, 'INVALID_FILE', /could not be read/, false],
    [400, 'TOO_LARGE_DIMENSIONS', /too many pixels/, false],
    [400, 'EMPTY', /empty/, false],
    [400, 'BAD_NAME', /Rename the file/, false],
    [413, 'TOO_LARGE', /larger than 8 MB/, false],
    [413, null, /larger than 8 MB/, false],
    [429, 'RATE_LIMITED', /Wait a few minutes/, true],
    [429, null, /Wait a few minutes/, true],
    [429, 'QUOTA', /upload limit for today/, false],
    [507, 'STORAGE_FULL', /out of space/, true],
    [503, 'BUSY', /busy/, true],
    [408, 'UPLOAD_TIMEOUT', /took too long/, true],
    [403, 'FORBIDDEN', /account cannot add photos/, false],
    [403, 'FORBIDDEN_ORIGIN', /not set up for photo uploads/, false],
    [403, null, /account cannot add photos/, false],
    [401, 'UNAUTHORIZED', /session has expired/, true],
    [500, 'UPLOAD_FAILED', /could not be saved/, true],
    [502, null, /could not be saved/, true],
    [418, 'SOMETHING_NEW', /could not be saved/, true],
  ]
  it.each(cases)('%i %s', (status, code, copy, retryable) => {
    const error = uploadErrorFor(status, code, null)
    expect(error.message).toMatch(copy)
    expect(error.retryable).toBe(retryable)
  })

  it('uses the server wording where one code has two meanings', () => {
    expect(uploadErrorFor(400, 'UNSUPPORTED_TYPE', 'Video is not supported yet. Use a photo (JPG, PNG or WebP).').message).toMatch(/Video is not supported yet/)
    const pending = uploadErrorFor(429, 'QUOTA', 'You have too many photos waiting to be posted. Post or wait before adding more.')
    expect(pending.message).toMatch(/waiting to be posted/)
    expect(pending.retryable).toBe(false)
  })

  it('never shows server text for other codes, or text that is not a short sentence', () => {
    expect(uploadErrorFor(500, 'UPLOAD_FAILED', 'ENOSPC /app/data/x').message).not.toMatch(/ENOSPC/)
    expect(uploadErrorFor(429, 'QUOTA', 'x'.repeat(400)).message).toMatch(/upload limit for today/)
  })
})

describe('readUploadOutcome', () => {
  it('reads the stored photo from a 201', () => {
    expect(readUploadOutcome(201, { success: true, data: { media: { id: ID(1), kind: 'image', width: 10, height: 10 } } })).toEqual({ ok: true, mediaId: ID(1) })
  })

  it('treats a 201 without a usable id as a failure that can be retried', () => {
    for (const body of [null, {}, { success: true, data: {} }, { success: true, data: { media: { id: 'nope' } } }]) {
      expect(readUploadOutcome(201, body)).toMatchObject({ ok: false, retryable: true })
    }
  })

  it('maps a refusal by its code', () => {
    expect(readUploadOutcome(413, { success: false, error: { code: 'TOO_LARGE', message: 'x' } })).toMatchObject({ ok: false, retryable: false })
    expect(readUploadOutcome(502, '<html>')).toMatchObject({ ok: false, retryable: true })
  })
})

describe('mediaIdsField', () => {
  it('adds nothing when no photo was touched: the request body is exactly what it was before photos', () => {
    const before = JSON.stringify({ text: 'Power is back.' })
    expect(JSON.stringify({ text: 'Power is back.', ...mediaIdsField([], []) })).toBe(before)
    expect(JSON.stringify({ text: 'Power is back.', ...mediaIdsField([ID(1), ID(2)], [ID(1), ID(2)]) })).toBe(before)
    expect('mediaIds' in mediaIdsField([], [])).toBe(false)
  })

  it('keeps every other key and their order for a new notice', () => {
    const body = { category: 'outage', kind: null, services: ['Fibre'], area: '', placeIds: { fibre: [], towers: [] }, text: 'Down.' }
    expect(JSON.stringify({ ...body, ...mediaIdsField([], []) })).toBe(JSON.stringify(body))
    expect(Object.keys({ ...body, ...mediaIdsField([], [ID(1)]) })).toEqual([...Object.keys(body), 'mediaIds'])
  })

  it('sends the chosen order when the set changed', () => {
    expect(mediaIdsField([], [ID(2), ID(1)])).toEqual({ mediaIds: [ID(2), ID(1)] })
    expect(mediaIdsField([ID(1), ID(2)], [ID(2), ID(1)])).toEqual({ mediaIds: [ID(2), ID(1)] })
    expect(mediaIdsField([ID(1)], [ID(1), ID(3)])).toEqual({ mediaIds: [ID(1), ID(3)] })
  })

  it('sends an empty list when every photo was removed from a message that had some', () => {
    expect(mediaIdsField([ID(1)], [])).toEqual({ mediaIds: [] })
  })
})

describe('uploadNameHeader', () => {
  it('encodes an ordinary name', () => {
    expect(uploadNameHeader('trench damage.jpg')).toBe('trench%20damage.jpg')
    expect(decodeURIComponent(uploadNameHeader('fotó 📷.png'))).toBe('fotó 📷.png')
  })

  it('never throws on a name with half a character in it, and stays decodable', () => {
    for (const name of ['\uD800.jpg', 'a\uDC00b.png', '\uD83D']) {
      const header = uploadNameHeader(name)
      expect(() => decodeURIComponent(header)).not.toThrow()
      expect(header).not.toBe('')
    }
    expect(decodeURIComponent(uploadNameHeader('\uD800.jpg'))).toMatch(/\.jpg$/)
  })

  it('keeps a long name short', () => {
    expect(Array.from(decodeURIComponent(uploadNameHeader('é'.repeat(500)))).length).toBe(200)
  })
})

describe('small copy helpers', () => {
  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('1 KB')
    expect(formatBytes(340 * 1024)).toBe('340 KB')
    expect(formatBytes(2.1 * 1024 * 1024)).toBe('2.1 MB')
    expect(formatBytes(8 * 1024 * 1024)).toBe('8.0 MB')
  })

  it('writes a neutral alt text', () => {
    expect(photoAlt(0, 3)).toBe('Photo 1 of 3 attached to this update')
    expect(photoAlt(0, 1)).toBe('Photo attached to this update')
  })

  it('says why posting has to wait', () => {
    expect(waitingReason(0)).toBeNull()
    expect(waitingReason(1)).toBe('Waiting for 1 upload to finish.')
    expect(waitingReason(3)).toBe('Waiting for 3 uploads to finish.')
  })
})

describe('queueReducer', () => {
  it('starts empty', () => {
    expect(EMPTY_QUEUE.items).toEqual([])
    expect(slotsLeft(EMPTY_QUEUE)).toBe(MAX_MEDIA_PER_ENTRY)
    expect(pendingCount(EMPTY_QUEUE)).toBe(0)
    expect(queueMediaIds(EMPTY_QUEUE)).toEqual([])
    expect(nextQueued(EMPTY_QUEUE)).toBeNull()
  })

  it('queues good files in the order given and never mutates the previous state', () => {
    const first = run([add(file('a.jpg'), file('b.png', 10, 'image/png'))])
    const frozen = JSON.stringify(first)
    const second = run([add(file('c.webp', 10, 'image/webp'))], first)
    expect(JSON.stringify(first)).toBe(frozen)
    expect(second.items.map((i) => [i.name, i.status])).toEqual([['a.jpg', 'queued'], ['b.png', 'queued'], ['c.webp', 'queued']])
    expect(pendingCount(second)).toBe(3)
    expect(nextQueued(second)?.key).toBe('a.jpg')
  })

  it('shows a refused file as a failed row that cannot be retried and takes no slot', () => {
    const q = run([add(file('a.heic', 10, 'image/heic'), file('big.jpg', NOTICE_PHOTO_MAX_BYTES + 1))])
    expect(q.items.map((i) => [i.status, i.retryable, i.file, i.preview])).toEqual([['failed', false, null, null], ['failed', false, null, null]])
    expect(q.items[0].error).toMatch(/JPG, PNG or WebP/)
    expect(slotsLeft(q)).toBe(MAX_MEDIA_PER_ENTRY)
    expect(pendingCount(q)).toBe(0)
  })

  it('takes four and tells the user about the fifth', () => {
    const q = run([add(file('1.jpg'), file('2.jpg'), file('3.jpg'), file('4.jpg'), file('5.jpg'))])
    expect(q.items.map((i) => i.name)).toEqual(['1.jpg', '2.jpg', '3.jpg', '4.jpg'])
    expect(q.notice).toBe(LIMIT_REACHED_MESSAGE)
    expect(slotsLeft(q)).toBe(0)
    const more = run([add(file('6.jpg'))], q)
    expect(more.items).toHaveLength(4)
    expect(more.notice).toBe(LIMIT_REACHED_MESSAGE)
  })

  it('counts the photos already on the message towards the four', () => {
    const q = run([{ type: 'reset', existingIds: [ID(1), ID(2), ID(3)] }, add(file('a.jpg'), file('b.jpg'))])
    expect(q.items.map((i) => [i.existing, i.status, i.mediaId ?? i.name])).toEqual([[true, 'ready', ID(1)], [true, 'ready', ID(2)], [true, 'ready', ID(3)], [false, 'queued', 'a.jpg']])
    expect(q.notice).toBe(LIMIT_REACHED_MESSAGE)
    expect(queueMediaIds(q)).toEqual([ID(1), ID(2), ID(3)])
  })

  it('uploads one at a time: start is refused while another is uploading', () => {
    const q = run([add(file('a.jpg'), file('b.jpg')), { type: 'start', key: 'a.jpg' }, { type: 'start', key: 'b.jpg' }])
    expect(q.items.map((i) => i.status)).toEqual(['uploading', 'queued'])
    expect(nextQueued(q)).toBeNull()
  })

  it('tracks progress, clamped, only for the row that is uploading', () => {
    const q = run([add(file('a.jpg'), file('b.jpg')), { type: 'start', key: 'a.jpg' }, { type: 'progress', key: 'a.jpg', percent: 64.4 }, { type: 'progress', key: 'b.jpg', percent: 50 }])
    expect(q.items.map((i) => i.progress)).toEqual([64, 0])
    expect(run([{ type: 'progress', key: 'a.jpg', percent: 250 }], q).items[0].progress).toBe(100)
    expect(run([{ type: 'progress', key: 'a.jpg', percent: -5 }], q).items[0].progress).toBe(0)
  })

  it('marks an upload ready, drops its local preview and offers the next one', () => {
    const q = run([add(file('a.jpg'), file('b.jpg')), { type: 'start', key: 'a.jpg' }, { type: 'uploaded', key: 'a.jpg', mediaId: ID(1) }])
    expect(q.items[0]).toMatchObject({ status: 'ready', mediaId: ID(1), preview: null, progress: 100, error: null })
    expect(nextQueued(q)?.key).toBe('b.jpg')
    expect(queueMediaIds(q)).toEqual([ID(1)])
    expect(pendingCount(q)).toBe(1)
  })

  it('a failed upload keeps its file for Retry, is not sent, and does not block the next', () => {
    const q = run([add(file('a.jpg'), file('b.jpg')), { type: 'start', key: 'a.jpg' }, { type: 'failed', key: 'a.jpg', message: 'The upload was interrupted.', retryable: true }])
    expect(q.items[0]).toMatchObject({ status: 'failed', error: 'The upload was interrupted.', retryable: true })
    expect(q.items[0].file).not.toBeNull()
    expect(nextQueued(q)?.key).toBe('b.jpg')
    expect(pendingCount(q)).toBe(1)
    const done = run([{ type: 'start', key: 'b.jpg' }, { type: 'uploaded', key: 'b.jpg', mediaId: ID(2) }], q)
    expect(pendingCount(done)).toBe(0)
    expect(queueMediaIds(done)).toEqual([ID(2)])
  })

  it('Retry puts the row back in line in its place, so the order is kept', () => {
    const failed = run([
      add(file('a.jpg'), file('b.jpg')),
      { type: 'start', key: 'a.jpg' },
      { type: 'failed', key: 'a.jpg', message: 'x', retryable: true },
      { type: 'start', key: 'b.jpg' },
      { type: 'uploaded', key: 'b.jpg', mediaId: ID(2) },
    ])
    const again = run([{ type: 'retry', key: 'a.jpg' }, { type: 'start', key: 'a.jpg' }, { type: 'uploaded', key: 'a.jpg', mediaId: ID(1) }], failed)
    expect(queueMediaIds(again)).toEqual([ID(1), ID(2)])
  })

  it('Retry does nothing for a row that cannot be retried, and is refused when the four are taken', () => {
    const refused = run([add(file('a.heic', 10, 'image/heic'))])
    expect(run([{ type: 'retry', key: 'a.heic' }], refused)).toBe(refused)

    const full = run([
      add(file('a.jpg')),
      { type: 'start', key: 'a.jpg' },
      { type: 'failed', key: 'a.jpg', message: 'x', retryable: true },
      add(file('1.jpg'), file('2.jpg'), file('3.jpg'), file('4.jpg')),
      { type: 'retry', key: 'a.jpg' },
    ])
    expect(full.items.find((i) => i.key === 'a.jpg')?.status).toBe('failed')
    expect(full.notice).toBe(LIMIT_REACHED_MESSAGE)
  })

  it('remove takes a row out in any state, frees its slot and clears the limit notice', () => {
    const full = run([add(file('1.jpg'), file('2.jpg'), file('3.jpg'), file('4.jpg'), file('5.jpg')), { type: 'start', key: '1.jpg' }])
    const q = run([{ type: 'remove', key: '1.jpg' }], full)
    expect(q.items.map((i) => i.name)).toEqual(['2.jpg', '3.jpg', '4.jpg'])
    expect(q.notice).toBeNull()
    expect(slotsLeft(q)).toBe(1)
    expect(nextQueued(q)?.key).toBe('2.jpg')
  })

  it('ignores news about a row that was removed (same state object back)', () => {
    const q = run([add(file('a.jpg'))])
    for (const action of [
      { type: 'start', key: 'gone' },
      { type: 'progress', key: 'gone', percent: 10 },
      { type: 'uploaded', key: 'gone', mediaId: ID(1) },
      { type: 'failed', key: 'gone', message: 'x', retryable: true },
      { type: 'remove', key: 'gone' },
    ] satisfies QueueAction[]) {
      expect(queueReducer(q, action)).toBe(q)
    }
  })

  it('removing a photo that was already on the message changes what is sent', () => {
    const q = run([{ type: 'reset', existingIds: [ID(1), ID(2)] }, { type: 'remove', key: `existing:${ID(1)}` }])
    expect(queueMediaIds(q)).toEqual([ID(2)])
    expect(mediaIdsField([ID(1), ID(2)], queueMediaIds(q))).toEqual({ mediaIds: [ID(2)] })
  })

  it('remembers the photos the message had when the box opened, whatever the message becomes later', () => {
    // Opened with two photos. Someone else then changes the message; this box is not told and must not care.
    const opened = run([{ type: 'reset', existingIds: [ID(1), ID(2)] }])
    expect(opened.baseline).toEqual([ID(1), ID(2)])
    // A text-only save: no `mediaIds`, so the server keeps whatever the message has now.
    expect(queueMediaIdsField(opened)).toEqual({})
    expect(JSON.stringify({ text: 'Corrected.', ...queueMediaIdsField(opened) })).toBe(JSON.stringify({ text: 'Corrected.' }))
    // A real change in this box is still sent.
    expect(queueMediaIdsField(run([{ type: 'remove', key: `existing:${ID(2)}` }], opened))).toEqual({ mediaIds: [ID(1)] })
    const added = run([add(file('a.jpg')), { type: 'start', key: 'a.jpg' }, { type: 'uploaded', key: 'a.jpg', mediaId: ID(3) }], opened)
    expect(queueMediaIdsField(added)).toEqual({ mediaIds: [ID(1), ID(2), ID(3)] })
    // While the new photo is still uploading nothing has changed yet.
    expect(queueMediaIdsField(run([add(file('a.jpg'))], opened))).toEqual({})
  })

  it('normalises the remembered photos the way it lists them (no repeats, at most four)', () => {
    const opened = run([{ type: 'reset', existingIds: [ID(1), ID(1), ID(2), ID(3), ID(4), ID(5)] }])
    expect(opened.baseline).toEqual([ID(1), ID(2), ID(3), ID(4)])
    expect(queueMediaIdsField(opened)).toEqual({})
  })

  it('a new message has nothing remembered: no photos, no key', () => {
    expect(queueMediaIdsField(EMPTY_QUEUE)).toEqual({})
    expect(queueMediaIdsField(run([add(file('a.jpg')), { type: 'start', key: 'a.jpg' }, { type: 'uploaded', key: 'a.jpg', mediaId: ID(1) }]))).toEqual({ mediaIds: [ID(1)] })
  })

  it('counts the photos added in this box that would be lost if it closed', () => {
    expect(unpostedCount(run([{ type: 'reset', existingIds: [ID(1)] }]))).toBe(0)
    const q = run([
      { type: 'reset', existingIds: [ID(1)] },
      add(file('a.jpg'), file('b.jpg'), file('c.heic', 10, 'image/heic')),
      { type: 'start', key: 'a.jpg' },
      { type: 'uploaded', key: 'a.jpg', mediaId: ID(2) },
    ])
    expect(unpostedCount(q)).toBe(2)
  })

  it('reset clears everything, keeps at most four existing photos and drops repeats', () => {
    const q = run([add(file('a.jpg')), { type: 'reset', existingIds: [ID(1), ID(1), ID(2), ID(3), ID(4), ID(5)] }])
    expect(queueMediaIds(q)).toEqual([ID(1), ID(2), ID(3), ID(4)])
    expect(run([{ type: 'reset', existingIds: [] }], q)).toEqual(EMPTY_QUEUE)
  })

  it('keeps the list short: old refused rows make room for new ones', () => {
    const many = Array.from({ length: 12 }, (_, i) => file(`bad${i}.gif`, 10, 'image/gif'))
    const q = run([add(file('ok.jpg')), add(...many)])
    expect(q.items.filter((i) => i.status === 'failed').length).toBeLessThanOrEqual(MAX_MEDIA_PER_ENTRY)
    expect(q.items[0].name).toBe('ok.jpg')
    expect(q.items[q.items.length - 1].name).toBe('bad11.gif')
  })
})

describe('uploadNoticePhoto', () => {
  const ok: SendResult = { kind: 'response', status: 201, body: { success: true, data: { media: { id: ID(1) } } } }
  const refusal = (status: number, code: string): SendResult => ({ kind: 'response', status, body: { success: false, error: { code, message: '' } } })
  const signal = () => new AbortController().signal
  const deps = (send: SendPhoto<ReturnType<typeof file>>, extra: Partial<Parameters<typeof uploadNoticePhoto>[3]> = {}) => ({
    send,
    refresh: vi.fn(async () => true),
    wait: vi.fn(async () => undefined),
    online: () => true,
    ...extra,
  })

  it('returns the photo id and passes progress through', async () => {
    const progress = vi.fn()
    const send = vi.fn<SendPhoto<ReturnType<typeof file>>>(async (_f, onProgress) => { onProgress(40); return ok })
    expect(await uploadNoticePhoto(file('a.jpg'), progress, signal(), deps(send))).toEqual({ ok: true, mediaId: ID(1) })
    expect(progress).toHaveBeenCalledWith(40)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('refreshes an expired session once and sends the photo again', async () => {
    const send = vi.fn<SendPhoto<ReturnType<typeof file>>>().mockResolvedValueOnce(refusal(401, 'UNAUTHORIZED')).mockResolvedValueOnce(ok)
    const d = deps(send)
    expect(await uploadNoticePhoto(file('a.jpg'), vi.fn(), signal(), d)).toEqual({ ok: true, mediaId: ID(1) })
    expect(d.refresh).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('says the session expired when it cannot be refreshed, and never loops', async () => {
    const send = vi.fn<SendPhoto<ReturnType<typeof file>>>().mockResolvedValue(refusal(401, 'UNAUTHORIZED'))
    const failedRefresh = deps(send, { refresh: vi.fn(async () => false) })
    expect(await uploadNoticePhoto(file('a.jpg'), vi.fn(), signal(), failedRefresh)).toMatchObject({ ok: false, retryable: true, message: expect.stringMatching(/session has expired/) })
    expect(send).toHaveBeenCalledTimes(1)

    send.mockClear()
    expect(await uploadNoticePhoto(file('a.jpg'), vi.fn(), signal(), deps(send))).toMatchObject({ ok: false, message: expect.stringMatching(/session has expired/) })
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('waits two seconds and tries once more when the server is busy', async () => {
    const send = vi.fn<SendPhoto<ReturnType<typeof file>>>().mockResolvedValueOnce(refusal(503, 'BUSY')).mockResolvedValueOnce(ok)
    const d = deps(send)
    expect(await uploadNoticePhoto(file('a.jpg'), vi.fn(), signal(), d)).toEqual({ ok: true, mediaId: ID(1) })
    expect(d.wait).toHaveBeenCalledWith(2000, expect.anything())

    const stillBusy = vi.fn<SendPhoto<ReturnType<typeof file>>>().mockResolvedValue(refusal(503, 'BUSY'))
    expect(await uploadNoticePhoto(file('a.jpg'), vi.fn(), signal(), deps(stillBusy))).toMatchObject({ ok: false, retryable: true, message: expect.stringMatching(/busy/) })
    expect(stillBusy).toHaveBeenCalledTimes(2)
  })

  it('does not retry a refusal that will not change', async () => {
    const send = vi.fn<SendPhoto<ReturnType<typeof file>>>().mockResolvedValue(refusal(413, 'TOO_LARGE'))
    expect(await uploadNoticePhoto(file('a.jpg'), vi.fn(), signal(), deps(send))).toMatchObject({ ok: false, retryable: false })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('tells a dropped connection from being offline', async () => {
    const send = vi.fn<SendPhoto<ReturnType<typeof file>>>().mockResolvedValue({ kind: 'network' })
    expect(await uploadNoticePhoto(file('a.jpg'), vi.fn(), signal(), deps(send))).toMatchObject({ ok: false, retryable: true, message: expect.stringMatching(/interrupted/) })
    expect(await uploadNoticePhoto(file('a.jpg'), vi.fn(), signal(), deps(send, { online: () => false }))).toMatchObject({ ok: false, retryable: true, message: expect.stringMatching(/offline/) })
  })

  it('reports an upload that was cancelled as aborted, not as an error to show', async () => {
    const send = vi.fn<SendPhoto<ReturnType<typeof file>>>().mockResolvedValue({ kind: 'aborted' })
    expect(await uploadNoticePhoto(file('a.jpg'), vi.fn(), signal(), deps(send))).toEqual({ ok: false, aborted: true })

    const controller = new AbortController()
    const busy = vi.fn<SendPhoto<ReturnType<typeof file>>>().mockResolvedValue(refusal(503, 'BUSY'))
    const d = deps(busy, { wait: vi.fn(async () => { controller.abort() }) })
    expect(await uploadNoticePhoto(file('a.jpg'), vi.fn(), controller.signal, d)).toEqual({ ok: false, aborted: true })
    expect(busy).toHaveBeenCalledTimes(1)
  })
})
