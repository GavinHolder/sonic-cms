import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'
import { NoticeStoreError, type Notice } from '@/lib/status-notices'
import type { NoticeActor, NoticeOp } from '@/lib/status-notices-ops'

// Storage is mocked: the routes must never touch the real data/status-notices.json in a test.
// The fake keeps the list in memory and applies the same pure change functions the real store does.
const store = vi.hoisted(() => ({ notices: [] as unknown[], writes: 0, seq: 0, actors: [] as unknown[], failWith: null as Error | null }))
vi.mock('@/lib/status-notices-server', () => ({
  readStatusNotices: vi.fn(async () => store.notices),
  // Same contract as the real store: one explicit operation plus who made it.
  applyNoticeOp: vi.fn(async (op: NoticeOp, actor: NoticeActor) => {
    if (store.failWith) throw store.failWith
    const { runNoticeOp } = await import('@/lib/status-notices-ops')
    const result = runNoticeOp(store.notices as Notice[], op, { now: '2026-12-03T10:00:00.000Z', newId: () => `id-${++store.seq}` })
    if (result.ok) { store.notices = result.notices; store.writes += 1; store.actors.push(actor) }
    return result
  }),
}))

// The known services come from the feed and the navbar settings: neither is touched in a test.
const known = vi.hoisted(() => ({ names: ['Core', 'Fibre', 'Wireless', 'Voice'], complete: true }))
vi.mock('@/lib/network-status-fetch', () => ({
  getKnownStatusServices: vi.fn(async () => ({ names: known.names, complete: known.complete })),
}))

// The coverage map list comes from the database: none is needed here (no places are picked).
vi.mock('@/lib/coverage-areas', () => ({
  listCoverageAreaOptions: vi.fn(async () => ({ fibre: [], towers: [], coverageEnabled: false })),
}))

// The audit log writes to the database: recorded here instead.
const audit = vi.hoisted(() => ({ calls: [] as Array<{ user: { userId: string; role: string } | null; entry: Record<string, unknown> }> }))
vi.mock('@/lib/audit-log', () => ({
  auditLog: vi.fn(async (_request: unknown, user: { userId: string; role: string } | null, entry: Record<string, unknown>) => {
    audit.calls.push({ user, entry })
  }),
}))

import { GET as listGET, POST as createPOST } from '@/app/api/status-notices/route'
import { PATCH as noticePATCH, DELETE as noticeDELETE } from '@/app/api/status-notices/[id]/route'
import { POST as entryPOST } from '@/app/api/status-notices/[id]/entries/route'
import { PATCH as entryPATCH } from '@/app/api/status-notices/[id]/entries/[entryId]/route'

const BASE = 'http://localhost/api/status-notices'
const NUL = String.fromCharCode(0)

function cookieFor(role: UserRole): string {
  const token = generateAccessToken({ userId: 'user-1', email: 'test@example.com', username: 'testuser', role })
  return `access_token=${token}`
}

function req(method: string, url: string, body?: unknown, role?: UserRole, raw?: string): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(role ? { cookie: cookieFor(role) } : {}) },
    ...(method === 'GET' ? {} : { body: raw ?? JSON.stringify(body ?? {}) }),
  })
}

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) })

function seed(overrides: Partial<Notice> = {}): Notice {
  const notice: Notice = {
    id: 'n1', category: 'outage', kind: 'full', services: ['Fibre'], area: '', status: 'open',
    createdAt: '2026-12-03T09:00:00.000Z', resolvedAt: null, scheduledStart: null, scheduledEnd: null,
    entries: [{ id: 'e1', text: 'Fibre is down.', at: '2026-12-03T09:00:00.000Z' }],
    ...overrides,
  }
  store.notices = [notice]
  return notice
}

const VALID = { category: 'outage', kind: 'full', services: ['Fibre'], area: 'Northfield', text: 'We are investigating.' }
const PLANNED = { category: 'maintenance', kind: 'planned', services: ['Core'], text: 'Upgrade.', scheduledStart: '2026-12-04T22:00:00+02:00', scheduledEnd: '2026-12-05T02:00:00+02:00' }
const CLOSE = { status: 'resolved', message: 'This issue has been resolved. Services are back to normal.' }

const patch = (id: string, body: unknown, role?: UserRole) => noticePATCH(req('PATCH', `${BASE}/${id}`, body, role), ctx({ id }))

/** Every write route, callable with any role and a valid body. */
const WRITES: Array<[string, (role?: UserRole) => Promise<Response>]> = [
  ['POST /api/status-notices', (role) => createPOST(req('POST', BASE, VALID, role))],
  ['PATCH /api/status-notices/[id] (close)', (role) => patch('n1', CLOSE, role)],
  ['PATCH /api/status-notices/[id] (reopen)', (role) => { seed({ status: 'resolved', resolvedAt: '2026-12-03T09:30:00.000Z' }); return patch('n1', { status: 'open' }, role) }],
  ['PATCH /api/status-notices/[id] (times)', (role) => { seed({ category: 'maintenance', kind: 'planned', scheduledStart: '2026-12-04T20:00:00.000Z' }); return patch('n1', { scheduledStart: '2026-12-04T21:00:00Z', scheduledEnd: null }, role) }],
  ['DELETE /api/status-notices/[id]', (role) => noticeDELETE(req('DELETE', `${BASE}/n1`, undefined, role), ctx({ id: 'n1' }))],
  ['POST /api/status-notices/[id]/entries', (role) => entryPOST(req('POST', `${BASE}/n1/entries`, { text: 'Update.' }, role), ctx({ id: 'n1' }))],
  ['PATCH /api/status-notices/[id]/entries/[entryId]', (role) => entryPATCH(req('PATCH', `${BASE}/n1/entries/e1`, { text: 'Fixed text.' }, role), ctx({ id: 'n1', entryId: 'e1' }))],
]

beforeEach(() => {
  store.notices = []
  store.writes = 0
  store.actors = []
  store.seq = 0
  store.failWith = null
  audit.calls = []
  known.names = ['Core', 'Fibre', 'Wireless', 'Voice']
  known.complete = true
  seed()
})

describe('status notices — who may write', () => {
  it.each(WRITES)('%s: anonymous → 401, nothing written', async (_name, call) => {
    const res = await call()
    expect(res.status).toBe(401)
    expect(store.writes).toBe(0)
  })

  it.each(WRITES)('%s: VIEWER → 403, nothing written', async (_name, call) => {
    const res = await call(UserRole.VIEWER)
    expect(res.status).toBe(403)
    expect(store.writes).toBe(0)
  })

  it.each(WRITES)('%s: EDITOR is allowed', async (_name, call) => {
    const res = await call(UserRole.EDITOR)
    expect([200, 201]).toContain(res.status)
    expect(store.writes).toBe(1)
  })

  it('the list is for EDITOR and above only, and comes with the services to pick from', async () => {
    expect((await listGET(req('GET', BASE))).status).toBe(401)
    expect((await listGET(req('GET', BASE, undefined, UserRole.VIEWER))).status).toBe(403)
    const res = await listGET(req('GET', BASE, undefined, UserRole.EDITOR))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data).toHaveLength(1)
    expect(json.services).toEqual(['Core', 'Fibre', 'Wireless', 'Voice'])
  })
})

describe('status notices — an EDITOR can run the whole life cycle', () => {
  it('create, add a follow-up, correct it, resolve with a closing message, reopen and delete', async () => {
    store.notices = []

    const created = await createPOST(req('POST', BASE, { ...VALID, services: ['fibre', 'Voice'], id: 'evil', status: 'resolved', createdAt: '2000-01-01T00:00:00Z', postedBy: 'x' }, UserRole.EDITOR))
    expect(created.status).toBe(201)
    const notice = (await created.json()).data
    expect(notice).toEqual({
      id: 'id-1', category: 'outage', kind: 'full', services: ['Fibre', 'Voice'], area: 'Northfield', places: { fibre: [], towers: [] }, status: 'open',
      createdAt: '2026-12-03T10:00:00.000Z', resolvedAt: null, scheduledStart: null, scheduledEnd: null,
      entries: [{ id: 'id-2', text: 'We are investigating.', at: '2026-12-03T10:00:00.000Z' }],
    })

    const added = await entryPOST(req('POST', `${BASE}/id-1/entries`, { text: 'Engineers on site.' }, UserRole.EDITOR), ctx({ id: 'id-1' }))
    expect(added.status).toBe(201)
    expect((await added.json()).data.entries).toHaveLength(2)

    const edited = await entryPATCH(req('PATCH', `${BASE}/id-1/entries/id-3`, { text: 'Engineers are on site.' }, UserRole.EDITOR), ctx({ id: 'id-1', entryId: 'id-3' }))
    expect(edited.status).toBe(200)
    expect((await edited.json()).data.entries[1].text).toBe('Engineers are on site.')

    const resolved = (await (await patch('id-1', CLOSE, UserRole.EDITOR)).json()).data
    expect(resolved).toMatchObject({ status: 'resolved', resolvedAt: '2026-12-03T10:00:00.000Z' })
    expect(resolved.entries).toHaveLength(3)
    expect(resolved.entries[2]).toEqual({ id: 'id-4', text: CLOSE.message, at: '2026-12-03T10:00:00.000Z', closing: true })

    const reopened = (await (await patch('id-1', { status: 'open' }, UserRole.EDITOR)).json()).data
    expect(reopened).toMatchObject({ status: 'open', resolvedAt: null })
    expect(reopened.entries).toHaveLength(3)

    const deleted = await noticeDELETE(req('DELETE', `${BASE}/id-1`, undefined, UserRole.EDITOR), ctx({ id: 'id-1' }))
    expect(deleted.status).toBe(200)
    expect(store.notices).toEqual([])
  })

  it('maintenance: window stored as ISO UTC, marked completed with the given message, times can be changed while open', async () => {
    store.notices = []
    const made = (await (await createPOST(req('POST', BASE, PLANNED, UserRole.EDITOR))).json()).data
    expect(made).toMatchObject({ category: 'maintenance', kind: 'planned', scheduledStart: '2026-12-04T20:00:00.000Z', scheduledEnd: '2026-12-05T00:00:00.000Z' })

    const moved = await patch('id-1', { scheduledStart: '2026-12-04T20:00:00Z', scheduledEnd: '2026-12-05T04:00:00Z' }, UserRole.EDITOR)
    expect(moved.status).toBe(200)
    const movedData = (await moved.json()).data
    expect(movedData.scheduledEnd).toBe('2026-12-05T04:00:00.000Z')
    expect(movedData.entries).toHaveLength(1)

    const done = (await (await patch('id-1', { status: 'resolved', message: 'Maintenance completed. All services are back to normal.' }, UserRole.EDITOR)).json()).data
    expect(done.status).toBe('resolved')
    expect(done.entries.map((e: { text: string }) => e.text)).toEqual(['Upgrade.', 'Maintenance completed. All services are back to normal.'])

    expect((await patch('id-1', { scheduledStart: '2026-12-04T20:00:00Z', scheduledEnd: null }, UserRole.EDITOR)).status).toBe(400)
    expect((await patch('id-1', CLOSE, UserRole.EDITOR)).status).toBe(400)
  })

  it('drops a window on other categories and strips control characters before storing', async () => {
    const outage = await createPOST(req('POST', BASE, { ...VALID, scheduledStart: '2026-12-04T20:00:00Z' }, UserRole.EDITOR))
    expect((await outage.json()).data).toMatchObject({ scheduledStart: null, scheduledEnd: null })
    const res = await createPOST(req('POST', BASE, { category: 'info', services: [`Fibre${NUL}`], area: `North${NUL}\nfield`, text: `Line one${NUL}\r\nLine two` }, UserRole.EDITOR))
    expect((await res.json()).data).toMatchObject({ kind: null, services: ['Fibre'], area: 'North field', entries: [{ text: 'Line one\nLine two' }] })
  })

  it('while the feed names cannot be read, any well-formed service is accepted', async () => {
    known.names = ['Voice']
    known.complete = false
    const ok = await createPOST(req('POST', BASE, { ...VALID, services: ['Satellite'] }, UserRole.EDITOR))
    expect(ok.status).toBe(201)
    expect((await createPOST(req('POST', BASE, { ...VALID, services: [] }, UserRole.EDITOR))).status).toBe(400)
  })
})

describe('status notices — invalid and oversize input → 400, nothing written', () => {
  const badCreates: Array<[string, unknown]> = [
    ['no message', { ...VALID, text: '' }],
    ['message too long', { ...VALID, text: 'a'.repeat(1001) }],
    ['area too long', { ...VALID, area: 't'.repeat(121) }],
    ['no services', { ...VALID, services: [] }],
    ['services missing', { category: 'outage', kind: 'full', text: 'x' }],
    ['unknown service', { ...VALID, services: ['Satellite'] }],
    ['more than six services', { ...VALID, services: ['Core', 'Fibre', 'Wireless', 'Voice', 'A', 'B', 'C'] }],
    ['General mixed with others', { ...VALID, services: ['General', 'Fibre'] }],
    ['service name too long', { ...VALID, services: ['s'.repeat(41)] }],
    ['unknown category', { ...VALID, category: 'critical' }],
    ['missing category', { services: ['Fibre'], text: 'x' }],
    ['type missing for an outage', { ...VALID, kind: undefined }],
    ['type from another category', { ...VALID, kind: 'planned' }],
    ['type given for information', { ...VALID, category: 'info', kind: 'full' }],
    ['message is not text', { ...VALID, text: { a: 1 } }],
    ['an array body', [VALID]],
    ['planned maintenance without a start', { ...PLANNED, scheduledStart: undefined }],
    ['maintenance end before start', { ...PLANNED, scheduledStart: '2026-12-05T00:00:00Z', scheduledEnd: '2026-12-04T00:00:00Z' }],
    ['maintenance start is not a date', { ...PLANNED, scheduledStart: 'next week' }],
  ]

  it.each(badCreates)('create: %s', async (_name, body) => {
    known.names = ['Core', 'Fibre', 'Wireless', 'Voice', 'A', 'B', 'C']
    const res = await createPOST(req('POST', BASE, body, UserRole.EDITOR))
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe('VALIDATION_ERROR')
    expect(store.writes).toBe(0)
  })

  it('create: a body that is not JSON, or is enormous', async () => {
    expect((await createPOST(req('POST', BASE, undefined, UserRole.EDITOR, '{not json'))).status).toBe(400)
    const huge = JSON.stringify({ ...VALID, text: 'a'.repeat(50_000) })
    expect((await createPOST(req('POST', BASE, undefined, UserRole.EDITOR, huge))).status).toBe(400)
    expect(store.writes).toBe(0)
  })

  it('follow-up: empty, too long, past the entry limit, or on a closed notice', async () => {
    const add = (text: unknown) => entryPOST(req('POST', `${BASE}/n1/entries`, { text }, UserRole.EDITOR), ctx({ id: 'n1' }))
    expect((await add('')).status).toBe(400)
    expect((await add('a'.repeat(1001))).status).toBe(400)
    expect((await add(7)).status).toBe(400)

    const full = seed()
    store.notices = [{ ...full, entries: Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, text: 'x', at: full.createdAt })) }]
    expect((await add('One more')).status).toBe(400)

    seed({ status: 'resolved', resolvedAt: '2026-12-03T09:30:00.000Z' })
    expect((await add('Late')).status).toBe(400)
    expect(store.writes).toBe(0)
  })

  it('entry edit: empty or too long', async () => {
    const edit = (text: string) => entryPATCH(req('PATCH', `${BASE}/n1/entries/e1`, { text }, UserRole.EDITOR), ctx({ id: 'n1', entryId: 'e1' }))
    expect((await edit('  ')).status).toBe(400)
    expect((await edit('a'.repeat(1001))).status).toBe(400)
    expect(store.writes).toBe(0)
  })

  it('closing: an empty, missing or oversize closing message', async () => {
    for (const message of ['', '   ', undefined, null, 'a'.repeat(1001)]) {
      const res = await patch('n1', { status: 'resolved', message }, UserRole.EDITOR)
      expect(res.status).toBe(400)
    }
    expect(store.writes).toBe(0)
  })

  it('status: anything but open or resolved; times: invalid, on an outage, or planned without a start', async () => {
    for (const body of [{ status: 'closed' }, { status: 'Resolved' }, { status: '' }, { status: null }, {}, { scheduledStart: 'soon' }]) {
      expect((await patch('n1', body, UserRole.EDITOR)).status).toBe(400)
    }
    expect((await patch('n1', { scheduledStart: '2026-12-04T20:00:00Z', scheduledEnd: null }, UserRole.EDITOR)).status).toBe(400)
    seed({ category: 'maintenance', kind: 'planned', scheduledStart: '2026-12-04T20:00:00.000Z' })
    expect((await patch('n1', { scheduledStart: null, scheduledEnd: '2026-12-05T00:00:00Z' }, UserRole.EDITOR)).status).toBe(400)
    expect((await patch('n1', { scheduledStart: '2026-12-05T00:00:00Z', scheduledEnd: '2026-12-04T00:00:00Z' }, UserRole.EDITOR)).status).toBe(400)
    expect(store.writes).toBe(0)
  })
})

describe('status notices — unknown ids → 404', () => {
  it('every route that names a notice or an entry', async () => {
    const E = UserRole.EDITOR
    expect((await patch('nope', CLOSE, E)).status).toBe(404)
    expect((await patch('nope', { status: 'open' }, E)).status).toBe(404)
    expect((await noticeDELETE(req('DELETE', `${BASE}/nope`, undefined, E), ctx({ id: 'nope' }))).status).toBe(404)
    expect((await entryPOST(req('POST', `${BASE}/nope/entries`, { text: 'x' }, E), ctx({ id: 'nope' }))).status).toBe(404)
    expect((await entryPATCH(req('PATCH', `${BASE}/n1/entries/nope`, { text: 'x' }, E), ctx({ id: 'n1', entryId: 'nope' }))).status).toBe(404)
    expect(store.writes).toBe(0)
  })
})

describe('status notices — audit line on every successful write', () => {
  const ACTIONS = ['create', 'close', 'reopen', 'edit_times', 'delete', 'add_entry', 'edit_entry']

  it.each(WRITES.map(([name, call], i) => [name, call, ACTIONS[i]] as const))('%s records who did it, never the text', async (_name, call, action) => {
    const res = await call(UserRole.EDITOR)
    expect(audit.calls).toHaveLength(1)
    const [{ user, entry }] = audit.calls
    expect(user).toMatchObject({ userId: 'user-1', role: UserRole.EDITOR })
    expect(entry).toMatchObject({ action, resource: 'status-notice', details: { role: UserRole.EDITOR } })
    expect(typeof entry.resourceId).toBe('string')
    expect(Object.keys(entry.details as object)).toEqual(['role'])
    // The same signed-in user is handed to the store, to be kept with the row.
    expect(store.actors.at(-1)).toEqual({ ref: 'user:user-1', name: 'testuser' })
    const logged = JSON.stringify(entry)
    for (const text of ['investigating', 'Fibre is down', 'Update.', 'Fixed text', 'resolved. Services']) expect(logged).not.toContain(text)
    // The acting user is never part of the answer.
    const answer = JSON.stringify(await res.json())
    for (const who of ['user-1', 'testuser', 'test@example.com']) expect(answer).not.toContain(who)
  })

  it('nothing is recorded when the write is refused', async () => {
    await createPOST(req('POST', BASE, VALID))
    await createPOST(req('POST', BASE, VALID, UserRole.VIEWER))
    await createPOST(req('POST', BASE, { ...VALID, text: '' }, UserRole.EDITOR))
    await patch('nope', CLOSE, UserRole.EDITOR)
    expect(audit.calls).toEqual([])
  })
})

describe('status notices — store problems and limits', () => {
  it.each(WRITES)('%s: a store that cannot be read safely → 500 with a plain message, nothing written or logged', async (_name, call) => {
    store.failWith = new NoticeStoreError()
    const res = await call(UserRole.EDITOR)
    expect(res.status).toBe(500)
    expect((await res.json()).error).toEqual({ code: 'STORE_UNREADABLE', message: 'The updates could not be saved just now. Nothing was changed.' })
    expect(store.writes).toBe(0)
    expect(audit.calls).toEqual([])
  })

  it('too many open updates → 400 and nothing written', async () => {
    const one = seed()
    store.notices = Array.from({ length: 200 }, (_, i) => ({ ...one, id: `n${i}` }))
    const res = await createPOST(req('POST', BASE, VALID, UserRole.EDITOR))
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toBe('Too many open updates. Resolve some first.')
    expect(store.writes).toBe(0)
  })

  it('a declared Content-Length over 16 KB is refused before the body is read', async () => {
    const request = new NextRequest(BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(16 * 1024 + 1), cookie: cookieFor(UserRole.EDITOR) },
      body: JSON.stringify(VALID),
    })
    const read = vi.spyOn(request, 'text')
    const res = await createPOST(request)
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toBe('That is too much text.')
    expect(read).not.toHaveBeenCalled()
    expect(request.bodyUsed).toBe(false)
    expect(store.writes).toBe(0)
  })

  it('a body over 16 KB with no declared length is cut off while streaming', async () => {
    const chunk = new TextEncoder().encode('a'.repeat(4096))
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { sent += 1; controller.enqueue(chunk) },
    })
    const request = new NextRequest(BASE, {
      method: 'POST', body, duplex: 'half',
      headers: { 'Content-Type': 'application/json', cookie: cookieFor(UserRole.EDITOR) },
    } as ConstructorParameters<typeof NextRequest>[1] & { duplex: 'half' })
    const res = await createPOST(request)
    expect(res.status).toBe(400)
    expect(sent).toBeLessThan(20)
    expect(store.writes).toBe(0)
  })

  it('a body just under the limit is still read and validated', async () => {
    const res = await createPOST(req('POST', BASE, { ...VALID, text: 'a'.repeat(1000), padding: 'p'.repeat(14_000) }, UserRole.EDITOR))
    expect(res.status).toBe(201)
  })
})
