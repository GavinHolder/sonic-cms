/**
 * Photos on status messages: who may put which photo on which message, and what
 * every reader of the notices then sees. The real store on the in-memory
 * stand-in for Prisma (the claim's SQL itself is proven in the real-DB lane).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import os from 'os'
import path from 'path'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'
import type { CreateNoticeInput, Notice, NoticeChange } from '@/lib/status-notices'

vi.mock('@/lib/prisma', async () => {
  const { fakeDb } = await import('../../helpers/fake-status-db')
  return { prisma: fakeDb.client, default: fakeDb.client }
})
vi.mock('@/lib/network-status-fetch', () => ({
  getKnownStatusServices: vi.fn(async () => ({ names: ['Core', 'Fibre'], complete: true })),
}))
vi.mock('@/lib/audit-log', () => ({ auditLog: vi.fn(async () => undefined) }))

import { fakeDb, resetNoticeMemory } from '../../helpers/fake-status-db'
import { applyNoticeOp, readStatusNotices } from '@/lib/status-notices-server'
import { noticeState } from '@/lib/status-notices-state'
import { lastGoodFile } from '@/lib/status-notices-lastgood'
import { parseStoredNotices, toPublicNotices } from '@/lib/status-notices'
import { legacyExport, type NoticeRow } from '@/lib/status-notices-rows'
import { isKnownLiveMedia, isLiveNoticeMedia } from '@/lib/status-notices-media-live'
import { MEDIA_NOT_ALLOWED_MESSAGE, MEDIA_TOO_MANY_MESSAGE, MEDIA_UNAVAILABLE_MESSAGE } from '@/lib/status-notices-media-model'
import { POST as createPOST } from '@/app/api/status-notices/route'
import { POST as entryPOST } from '@/app/api/status-notices/[id]/entries/route'
import { PATCH as entryPATCH } from '@/app/api/status-notices/[id]/entries/[entryId]/route'

const STORE_ERROR = { name: 'NoticeStoreError' }
const INPUT: CreateNoticeInput = { category: 'outage', kind: 'full', services: ['Fibre'], area: '', text: 'Fibre is down.', scheduledStart: null, scheduledEnd: null }
const SAM = { ref: 'user:7', name: 'sam' }
const KIM = { ref: 'user:8', name: 'kim' }
const HOUR = 60 * 60 * 1000
const mid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, C, D, E] = [1, 2, 3, 4, 5].map(mid)

let root: string

/** An uploaded photo that is on no message yet. */
async function pending(id: string, over: Record<string, unknown> = {}): Promise<void> {
  await fakeDb.client.statusNoticeMedia.create({
    data: { id, kind: 'image', state: 'ready', bytes: 1000, width: 800, height: 600, sha256: 'x'.repeat(64), originalName: 'secret-name.jpg', uploadedByRef: SAM.ref, uploadedByName: 'sam', ...over },
  })
}
const row = (id: string) => fakeDb.state.media.find((m) => m.id === id) as Record<string, unknown>
const ok = (change: NoticeChange): Notice => {
  if (!change.ok) throw new Error(`${change.code}: ${change.message}`)
  return change.notice
}
const create = async (mediaIds?: string[], actor = SAM) => ok(await applyNoticeOp({ kind: 'create', input: INPUT, ...(mediaIds ? { mediaIds } : {}) }, actor))
const edit = (notice: Notice, entryId: string, text: string, mediaIds?: string[], actor = SAM) =>
  applyNoticeOp({ kind: 'edit_entry', noticeId: notice.id, entryId, text, ...(mediaIds ? { mediaIds } : {}) }, actor)
const idsOf = (notice: Notice, entry = 0) => (notice.entries[entry].media ?? []).map((m) => m.id)
const stored = async (id: string) => (await readStatusNotices()).find((n) => n.id === id) as Notice

function request(method: string, body: unknown): NextRequest {
  const token = generateAccessToken({ userId: '7', email: 'sam@example.com', username: 'sam', role: UserRole.EDITOR })
  return new NextRequest('http://localhost/api/status-notices', { method, headers: { 'Content-Type': 'application/json', cookie: `access_token=${token}` }, body: JSON.stringify(body) })
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'status-notices-media-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fakeDb.reset()
  resetNoticeMemory()
  fakeDb.addUser('7')
  fakeDb.addUser('8')
})

afterEach(async () => {
  await noticeState().saving
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('putting photos on a new message', () => {
  it('create with mediaIds claims them in order, at positions 0..n-1 (I7), and every reader sees them', async () => {
    await pending(A); await pending(B)
    const notice = await create([B, A])
    expect(notice.entries[0].media).toEqual([{ id: B, kind: 'image', width: 800, height: 600 }, { id: A, kind: 'image', width: 800, height: 600 }])
    expect(Object.keys(notice.entries[0]).at(-1)).toBe('media')
    expect([row(B).position, row(A).position]).toEqual([0, 1])
    expect(row(A)).toMatchObject({ noticeId: notice.id, entryId: notice.entries[0].id, attachedByRef: SAM.ref, detachedAt: null })
    expect(row(A).attachedAt).toBeInstanceOf(Date)
    expect(idsOf(await stored(notice.id))).toEqual([B, A])
    expect(isKnownLiveMedia(A) && isKnownLiveMedia(B)).toBe(true)
  })

  it('an update (add_entry) carries its own photos; the first message keeps its own', async () => {
    await pending(A); await pending(B)
    const notice = await create([A])
    const after = ok(await applyNoticeOp({ kind: 'add_entry', noticeId: notice.id, text: 'Engineers on site.', mediaIds: [B] }, SAM))
    expect(after.entries.map((e) => (e.media ?? []).map((m) => m.id))).toEqual([[A], [B]])
    expect(row(B).entryId).toBe(after.entries[1].id)
  })

  it('I2: the public copy carries id, kind, width, height and nothing else, as the LAST key (I3)', async () => {
    await pending(A)
    const notice = await create([A])
    const [publicNotice] = toPublicNotices([notice], new Date().toISOString())
    expect(publicNotice.entries[0]).toEqual({ text: 'Fibre is down.', at: notice.entries[0].at, media: [{ id: A, kind: 'image', width: 800, height: 600 }] })
    expect(Object.keys(publicNotice.entries[0]).at(-1)).toBe('media')
    const json = JSON.stringify([publicNotice, await stored(notice.id)])
    for (const secret of ['secret-name', 'sha256', 'x'.repeat(64), 'uploadedBy', 'originalName', '"bytes"']) expect(json).not.toContain(secret)
  })

  it('test_media_attach_state_consistent (I11): noticeId and entryId are always both set or both empty', async () => {
    await pending(A); await pending(B); await pending(C)
    const notice = await create([A, B])
    ok(await edit(notice, notice.entries[0].id, 'Fibre is down.', [B]))
    for (const media of fakeDb.state.media) expect(media.noticeId === null, String(media.id)).toBe(media.entryId === null)
    expect(row(C)).toMatchObject({ noticeId: null, entryId: null, position: null })
  })
})

describe('I8: a photo can be claimed only by the person who uploaded it, once, while it is fresh', () => {
  const refused = async (mediaIds: string[], code: string, message: string, actor = SAM) => {
    const change = await applyNoticeOp({ kind: 'create', input: INPUT, mediaIds }, actor)
    expect(change).toMatchObject({ ok: false, code, message })
    expect(fakeDb.state.notices).toHaveLength(0)
  }

  it('test_claim_other_users_media_refused, with the same answer as an id that does not exist', async () => {
    await pending(A, { uploadedByRef: KIM.ref })
    await refused([A], 'INVALID', MEDIA_UNAVAILABLE_MESSAGE)
    await refused([E], 'INVALID', MEDIA_UNAVAILABLE_MESSAGE)
    expect(row(A).noticeId).toBeNull()
  })

  it('test_claim_expired_refused: older than 23 hours, or already cleaned up', async () => {
    await pending(A, { createdAt: new Date(Date.now() - 23 * HOUR - 60_000) })
    await pending(B, { expiredAt: new Date() })
    await pending(C, { state: 'processing' })
    for (const id of [A, B, C]) await refused([id], 'INVALID', MEDIA_UNAVAILABLE_MESSAGE)
    await pending(D, { createdAt: new Date(Date.now() - 22 * HOUR) })
    expect(idsOf(await create([D]))).toEqual([D])
  })

  it('test_detached_not_reclaimable: a photo taken off a message can never be put on one again', async () => {
    await pending(A)
    const notice = await create([A])
    ok(await edit(notice, notice.entries[0].id, 'Fibre is down.', []))
    expect(row(A)).toMatchObject({ position: null, detachedByRef: SAM.ref, noticeId: notice.id })
    const again = await edit(notice, notice.entries[0].id, 'Fibre is down.', [A])
    expect(again).toMatchObject({ ok: false, code: 'INVALID', message: MEDIA_UNAVAILABLE_MESSAGE })
    const elsewhere = await applyNoticeOp({ kind: 'create', input: INPUT, mediaIds: [A] }, SAM)
    expect(elsewhere).toMatchObject({ ok: false, code: 'INVALID' })
  })

  it('test_reference_other_entry_media_refused: a photo already on another message', async () => {
    await pending(A)
    const first = await create([A])
    const second = await applyNoticeOp({ kind: 'create', input: INPUT, mediaIds: [A] }, SAM)
    expect(second).toMatchObject({ ok: false, code: 'MEDIA_NOT_ALLOWED', message: MEDIA_NOT_ALLOWED_MESSAGE })
    const update = await applyNoticeOp({ kind: 'add_entry', noticeId: first.id, text: 'More.', mediaIds: [A] }, SAM)
    expect(update).toMatchObject({ ok: false, code: 'MEDIA_NOT_ALLOWED' })
    expect(fakeDb.state.notices).toHaveLength(1)
    expect(fakeDb.entriesOf(first.id)).toHaveLength(1)
  })

  it('test_more_than_4_refused and test_duplicate_media_id, by the store even when the request check is bypassed', async () => {
    for (const id of [A, B, C, D, E]) await pending(id)
    await refused([A, B, C, D, E], 'INVALID', MEDIA_TOO_MANY_MESSAGE)
    await refused([A, A], 'INVALID', MEDIA_UNAVAILABLE_MESSAGE)
    expect(idsOf(await create([A, B, C, D]))).toEqual([A, B, C, D])
  })

  it('the routes refuse 5 ids, a repeated id and a non-UUID with 400 before the store is asked', async () => {
    for (const id of [A, B, C, D, E]) await pending(id)
    for (const mediaIds of [[A, B, C, D, E], [A, A], ['../../etc/passwd'], 'nope']) {
      const response = await createPOST(request('POST', { ...INPUT, mediaIds }))
      expect(response.status, JSON.stringify(mediaIds)).toBe(400)
    }
    expect(fakeDb.state.notices).toHaveLength(0)
    expect(fakeDb.state.media.every((m) => m.noticeId === null)).toBe(true)
  })

  it('one photo, two messages: the second one is refused (true concurrency is test_concurrent_claim_one_wins in the real-database lane)', async () => {
    await pending(A)
    const first = await applyNoticeOp({ kind: 'create', input: INPUT, mediaIds: [A] }, SAM)
    const second = await applyNoticeOp({ kind: 'create', input: INPUT, mediaIds: [A] }, SAM)
    expect([first.ok, second.ok]).toEqual([true, false])
    expect(fakeDb.state.media.filter((m) => m.id === A && m.noticeId !== null)).toHaveLength(1)
  })

  it('a claim that does not change exactly one row (the clean-up got there first) rolls the whole change back', async () => {
    await pending(A, { expiredAt: new Date() })
    const real = fakeDb.client.statusNoticeMedia.findMany
    vi.spyOn(fakeDb.client.statusNoticeMedia, 'findMany').mockImplementationOnce(async (args) => (await real(args)).map((m) => ({ ...m, expiredAt: null })))
    await expect(applyNoticeOp({ kind: 'create', input: INPUT, mediaIds: [A] }, SAM)).rejects.toMatchObject(STORE_ERROR)
    expect(fakeDb.state.notices).toHaveLength(0)
    expect(fakeDb.state.entries).toHaveLength(0)
    expect(row(A).noticeId).toBeNull()
  })

  it('test_demoted_user_claim_refused (F14): the account is asked again at claim time', async () => {
    await pending(A)
    for (const change of [{ isActive: false }, { role: 'VIEWER' }]) {
      Object.assign(fakeDb.state.users.find((u) => u.id === '7') as object, { isActive: true, role: 'EDITOR' }, change)
      await refused([A], 'MEDIA_NOT_ALLOWED', 'Your account can no longer add photos. Sign in again or ask an administrator.')
    }
    fakeDb.state.users = fakeDb.state.users.filter((u) => u.id !== '7')
    await refused([A], 'MEDIA_NOT_ALLOWED', 'Your account can no longer add photos. Sign in again or ask an administrator.')
    // Not a signed-in person at all (the Telegram bot), or nobody.
    await refused([A], 'MEDIA_NOT_ALLOWED', 'Your account can no longer add photos. Sign in again or ask an administrator.', { ref: 'telegram:42', name: 'bot' })
    // Without photos nothing is asked, and the notice is posted as before.
    expect(fakeDb.calls.filter((c) => c === 'user.findUnique').length).toBeGreaterThan(0)
    fakeDb.calls = []
    expect((await applyNoticeOp({ kind: 'create', input: INPUT }, { ref: 'telegram:42', name: 'bot' })).ok).toBe(true)
    expect(fakeDb.calls).not.toContain('user.findUnique')
    expect(fakeDb.calls).not.toContain('statusNoticeMedia.findMany')
  })
})

describe('correcting a message (edit_entry)', () => {
  it('test_patch_without_mediaIds_keeps_media (F9): an old client that sends only text changes only text', async () => {
    await pending(A); await pending(B)
    const notice = await create([A, B])
    const entryId = notice.entries[0].id
    const response = await entryPATCH(request('PATCH', { text: 'Fibre is down in the north.' }), { params: Promise.resolve({ id: notice.id, entryId }) })
    expect(response.status).toBe(200)
    const after = await stored(notice.id)
    expect(after.entries[0].text).toBe('Fibre is down in the north.')
    expect(idsOf(after)).toEqual([A, B])
    expect(fakeDb.entriesOf(notice.id)[0].revisions).toEqual([expect.not.objectContaining({ priorMediaIds: expect.anything() })])
  })

  it('test_edit_entry_media_only_change_persists (F8) and test_media_only_edit_no_empty_text_revision', async () => {
    await pending(A); await pending(B)
    const notice = await create([A])
    const entryId = notice.entries[0].id
    const response = await entryPATCH(request('PATCH', { text: 'Fibre is down.', mediaIds: [A, B] }), { params: Promise.resolve({ id: notice.id, entryId }) })
    expect(response.status).toBe(200)
    expect(idsOf(await stored(notice.id))).toEqual([A, B])
    const revisions = fakeDb.entriesOf(notice.id)[0].revisions as Array<Record<string, unknown>>
    expect(revisions).toHaveLength(1)
    expect(revisions[0]).toMatchObject({ authorRef: SAM.ref, priorMediaIds: [A] })
    expect('text' in revisions[0]).toBe(false)
  })

  it('the same text and the same photos in the same order records nothing', async () => {
    await pending(A)
    const notice = await create([A])
    ok(await edit(notice, notice.entries[0].id, 'Fibre is down.', [A]))
    expect(fakeDb.entriesOf(notice.id)[0].revisions).toEqual([])
    expect(row(A)).toMatchObject({ position: 0, detachedAt: null })
  })

  it('text and photos changed together: one revision with both', async () => {
    await pending(A); await pending(B)
    const notice = await create([A])
    ok(await edit(notice, notice.entries[0].id, 'Fibre is down everywhere.', [B]))
    expect(fakeDb.entriesOf(notice.id)[0].revisions).toEqual([expect.objectContaining({ text: 'Fibre is down.', priorMediaIds: [A] })])
  })

  it('test_detach_on_edit: a removed photo keeps its row, loses its place and stops being live at once', async () => {
    await pending(A); await pending(B)
    const notice = await create([A, B])
    const after = ok(await edit(notice, notice.entries[0].id, 'Fibre is down.', [B]))
    expect(idsOf(after)).toEqual([B])
    expect(row(A)).toMatchObject({ noticeId: notice.id, position: null, detachedByRef: SAM.ref })
    expect(row(A).detachedAt).toBeInstanceOf(Date)
    expect(row(B)).toMatchObject({ position: 0, detachedAt: null })
    expect(isKnownLiveMedia(A)).toBe(false)
    expect(await isLiveNoticeMedia(A)).toBe(false)
    expect(await isLiveNoticeMedia(B)).toBe(true)
    expect(fakeDb.state.media).toHaveLength(2) // I6: never deleted
  })

  it('reorders, and swaps one photo for a new one, without a gap or a clash of positions', async () => {
    await pending(A); await pending(B); await pending(C)
    const notice = await create([A, B])
    const entryId = notice.entries[0].id
    expect(idsOf(ok(await edit(notice, entryId, 'Fibre is down.', [B, A])))).toEqual([B, A])
    expect([row(B).position, row(A).position]).toEqual([0, 1])
    expect(idsOf(ok(await edit(notice, entryId, 'Fibre is down.', [C, B])))).toEqual([C, B])
    expect([row(C).position, row(B).position, row(A).position]).toEqual([0, 1, null])
    expect(idsOf(await stored(notice.id))).toEqual([C, B])
  })

  it('test_media_on_closing_refused (I10, F13): the closing message never takes photos, on close or by correction', async () => {
    await pending(A)
    const notice = await create()
    const closed = ok(await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Fixed.' }, SAM))
    const closing = closed.entries.find((e) => e.closing) as Notice['entries'][number]
    expect(await edit(closed, closing.id, 'Fixed.', [A])).toMatchObject({ ok: false, code: 'MEDIA_NOT_ALLOWED', message: MEDIA_NOT_ALLOWED_MESSAGE })
    const response = await entryPATCH(request('PATCH', { text: 'Fixed.', mediaIds: [A] }), { params: Promise.resolve({ id: notice.id, entryId: closing.id }) })
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe('MEDIA_NOT_ALLOWED')
    expect(row(A).noticeId).toBeNull()
    // Its text can still be corrected, also by a client that always sends `mediaIds: []` (R1).
    expect((await edit(closed, closing.id, 'Fixed at 10:00.')).ok).toBe(true)
    const patched = await entryPATCH(request('PATCH', { text: 'Fixed at 10:05.', mediaIds: [] }), { params: Promise.resolve({ id: notice.id, entryId: closing.id }) })
    expect(patched.status).toBe(200)
    expect((await stored(notice.id)).entries.find((e) => e.closing)?.text).toBe('Fixed at 10:05.')
    expect(fakeDb.entriesOf(notice.id).find((e) => e.id === closing.id)?.revisions).toEqual([expect.not.objectContaining({ priorMediaIds: expect.anything() }), expect.not.objectContaining({ priorMediaIds: expect.anything() })])
  })

  it('test_superseded_entry_media_hidden: a replaced closing message cannot be given photos', async () => {
    await pending(A)
    const notice = await create()
    const closed = ok(await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Fixed.' }, SAM))
    const firstClosing = (closed.entries.find((e) => e.closing) as Notice['entries'][number]).id
    ok(await applyNoticeOp({ kind: 'reopen', noticeId: notice.id }, SAM))
    ok(await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Fixed for good.' }, SAM))
    expect(fakeDb.entriesOf(notice.id).find((e) => e.id === firstClosing)?.supersededAt).toBeInstanceOf(Date)
    const change = await applyNoticeOp({ kind: 'edit_entry', noticeId: notice.id, entryId: firstClosing, text: 'Fixed.', mediaIds: [A] }, SAM)
    expect(change).toMatchObject({ ok: false, code: 'MEDIA_NOT_ALLOWED' })
    expect(row(A).noticeId).toBeNull()
  })

  it('R1: `mediaIds: []` for a message without photos is the same as not mentioning photos: no account or photo lookup', async () => {
    const notice = await create()
    fakeDb.calls = []
    ok(await edit(notice, notice.entries[0].id, 'Fibre is down in the north.', []))
    ok(await applyNoticeOp({ kind: 'add_entry', noticeId: notice.id, text: 'Engineers on site.', mediaIds: [] }, SAM))
    ok(await applyNoticeOp({ kind: 'create', input: INPUT, mediaIds: [] }, { ref: 'telegram:42', name: 'bot' }))
    expect(fakeDb.calls).not.toContain('user.findUnique')
    expect(fakeDb.calls.filter((c) => c.startsWith('statusNoticeMedia.'))).toEqual([])
    expect(fakeDb.entriesOf(notice.id)[0].revisions).toEqual([{ text: 'Fibre is down.', at: expect.any(String), authorRef: SAM.ref, authorName: SAM.name }])
    expect(JSON.stringify(await readStatusNotices())).not.toContain('media')
    // Taking the photos OFF a message that has some is a photo change, and is still checked.
    await pending(A)
    const withPhoto = await create([A])
    Object.assign(fakeDb.state.users.find((u) => u.id === '7') as object, { isActive: false })
    expect(await edit(withPhoto, withPhoto.entries[0].id, 'Fibre is down.', [])).toMatchObject({ ok: false, code: 'MEDIA_NOT_ALLOWED' })
    expect(row(A).detachedAt).toBeNull()
  })

  it('a notice that does not exist is still "not found", and nothing is claimed', async () => {
    await pending(A)
    const change = await applyNoticeOp({ kind: 'add_entry', noticeId: 'nope', text: 'Hello.', mediaIds: [A] }, SAM)
    expect(change).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(row(A).noticeId).toBeNull()
  })

  it('the entries route takes mediaIds on a new update', async () => {
    await pending(A)
    const notice = await create()
    const response = await entryPOST(request('POST', { text: 'Photo of the damage.', mediaIds: [A] }), { params: Promise.resolve({ id: notice.id }) })
    expect(response.status).toBeLessThan(300)
    expect(idsOf(await stored(notice.id), 1)).toEqual([A])
  })
})

describe('the life of a notice does not disturb its photos', () => {
  it('test_reopen_keeps_media: close, reopen and close again', async () => {
    await pending(A)
    const notice = await create([A])
    ok(await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Fixed.' }, SAM))
    expect(await isLiveNoticeMedia(A)).toBe(true)
    ok(await applyNoticeOp({ kind: 'reopen', noticeId: notice.id }, SAM))
    const again = ok(await applyNoticeOp({ kind: 'close', noticeId: notice.id, message: 'Fixed again.' }, SAM))
    expect(idsOf(again)).toEqual([A])
    expect(again.entries.filter((e) => e.closing).every((e) => e.media === undefined)).toBe(true)
    expect(row(A)).toMatchObject({ position: 0, detachedAt: null })
    expect(isKnownLiveMedia(A)).toBe(true)
  })

  it('test_deleted_notice_media: the rows are untouched, and the photo stops being live with the commit', async () => {
    await pending(A)
    const notice = await create([A])
    const before = { ...row(A) }
    ok(await applyNoticeOp({ kind: 'delete', noticeId: notice.id }, SAM))
    expect(row(A)).toEqual(before)
    expect(isKnownLiveMedia(A)).toBe(false)
    expect(await isLiveNoticeMedia(A)).toBe(false) // the database agrees: the notice is removed
  })
})

describe('every other reader of the notices', () => {
  it('test_public_payload_unchanged_without_media (I3): no photos, no key, anywhere', async () => {
    await pending(A)
    const plain = await create()
    const withPhoto = await create([A])
    ok(await edit(withPhoto, withPhoto.entries[0].id, 'Fibre is down.', []))
    const notices = await readStatusNotices()
    const json = JSON.stringify([notices, toPublicNotices(notices, new Date().toISOString())])
    expect(json).not.toContain('media')
    expect(Object.keys(plain.entries[0])).not.toContain('media')
  })

  it('the last good copy on disk lists the photos (ids and sizes only), and an old reader loses nothing but them', async () => {
    await pending(A)
    await readStatusNotices() // the first read is what starts the last good copy
    const notice = await create([A])
    await noticeState().saving
    const text = readFileSync(lastGoodFile(), 'utf8')
    expect(text).toContain(A)
    for (const secret of ['secret-name', 'sha256', 'uploadedBy']) expect(text).not.toContain(secret)
    // test_old_parser_reads_new_data: a reader that knows nothing of `media` (it ignores unknown keys) sees the notice as before.
    const withoutMedia = JSON.parse(text, (key, value) => (key === 'media' ? undefined : value))
    const stripped = { ...notice, entries: notice.entries.map((entry) => Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'media'))) }
    expect(parseStoredNotices(Array.isArray(withoutMedia) ? withoutMedia : withoutMedia.notices)).toEqual([stripped])
  })

  it('I9: the legacy export never contains photos', async () => {
    await pending(A)
    const notice = await create([A])
    const rows = await fakeDb.client.statusNotice.findMany({ include: { entries: { include: { media: true } } } })
    const exported = JSON.stringify(legacyExport(rows as unknown as NoticeRow[]))
    expect(exported).toContain(notice.id)
    expect(exported).not.toContain('media')
    expect(exported).not.toContain(A)
  })
})
