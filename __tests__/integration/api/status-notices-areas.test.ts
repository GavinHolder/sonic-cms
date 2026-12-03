import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'
import type { Notice } from '@/lib/status-notices'
import type { NoticeActor, NoticeOp } from '@/lib/status-notices-ops'

// Storage is mocked: the routes must never touch the real data/status-notices.json in a test.
const store = vi.hoisted(() => ({ notices: [] as unknown[], writes: 0, seq: 0, actors: [] as unknown[] }))
vi.mock('@/lib/status-notices-server', () => ({
  readStatusNotices: vi.fn(async () => store.notices),
  // Same contract as the real store: one explicit operation plus who made it.
  applyNoticeOp: vi.fn(async (op: NoticeOp, actor: NoticeActor) => {
    const { runNoticeOp } = await import('@/lib/status-notices-ops')
    const result = runNoticeOp(store.notices as Notice[], op, { now: '2026-12-03T10:00:00.000Z', newId: () => `id-${++store.seq}` })
    if (result.ok) { store.notices = result.notices; store.writes += 1; store.actors.push(actor) }
    return result
  }),
}))

vi.mock('@/lib/network-status-fetch', () => ({
  getKnownStatusServices: vi.fn(async () => ({ names: ['Core', 'Fibre', 'Wireless'], complete: true })),
}))

vi.mock('@/lib/audit-log', () => ({ auditLog: vi.fn(async () => undefined) }))

// The coverage map list comes from the database: a fixed list (or a failure) here.
const coverage = vi.hoisted(() => ({
  fail: false,
  hang: false,
  options: {
    fibre: [{ id: 'r1', name: 'Northfield', group: 'Provider A' }, { id: 'r2', name: 'Southgate', group: '' }],
    towers: [{ id: 't1', name: 'Hilltop tower' }],
    coverageEnabled: true,
  },
}))
vi.mock('@/lib/coverage-areas', () => ({
  listCoverageAreaOptions: vi.fn(async () => {
    if (coverage.hang) return new Promise<never>(() => undefined)
    if (coverage.fail) throw new Error('db down: secret-connection-string')
    return coverage.options
  }),
}))

import { GET as areasGET } from '@/app/api/status-notices/areas/route'
import { POST as createPOST } from '@/app/api/status-notices/route'
import { listCoverageAreaOptions } from '@/lib/coverage-areas'
import { COVERAGE_READ_TIMEOUT_MS } from '@/lib/coverage-timeout'

const BASE = 'http://localhost/api/status-notices'

function req(method: string, url: string, body?: unknown, role?: UserRole): NextRequest {
  const cookie = role
    ? { cookie: `access_token=${generateAccessToken({ userId: 'user-1', email: 'test@example.com', username: 'testuser', role })}` }
    : {}
  return new NextRequest(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...cookie },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  })
}

const VALID = { category: 'outage', kind: 'full', services: ['Fibre', 'Wireless'], text: 'We are investigating.' }
const post = (body: unknown) => createPOST(req('POST', BASE, body, UserRole.EDITOR))

beforeEach(() => {
  store.notices = []
  store.writes = 0
  store.actors = []
  store.seq = 0
  coverage.fail = false
  coverage.hang = false
  vi.mocked(listCoverageAreaOptions).mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /api/status-notices/areas', () => {
  it('anonymous → 401', async () => {
    expect((await areasGET(req('GET', `${BASE}/areas`))).status).toBe(401)
  })

  it('VIEWER → 403', async () => {
    expect((await areasGET(req('GET', `${BASE}/areas`, undefined, UserRole.VIEWER))).status).toBe(403)
  })

  it.each([UserRole.EDITOR, UserRole.PUBLISHER, UserRole.SUPER_ADMIN])('%s gets the lists, never cached', async (role) => {
    const res = await areasGET(req('GET', `${BASE}/areas`, undefined, role))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({ success: true, data: coverage.options })
  })

  it('a database failure is a 500 that does not leak the error', async () => {
    coverage.fail = true
    const res = await areasGET(req('GET', `${BASE}/areas`, undefined, UserRole.EDITOR))
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('secret-connection-string')
  })
})

describe('POST /api/status-notices with places', () => {
  it('stores snapshots looked up by the server and returns them', async () => {
    const res = await post({ ...VALID, area: 'Riverside', placeIds: { fibre: ['r2', 'r1'], towers: ['t1'] } })
    expect(res.status).toBe(201)
    const { data } = await res.json()
    expect(data.places).toEqual({
      fibre: [{ id: 'r2', name: 'Southgate' }, { id: 'r1', name: 'Northfield' }],
      towers: [{ id: 't1', name: 'Hilltop tower' }],
    })
    expect(data.area).toBe('Riverside')
    expect((store.notices[0] as Notice).places).toEqual(data.places)
  })

  it('an unknown id → 400 with a plain message, nothing written', async () => {
    const res = await post({ ...VALID, placeIds: { fibre: ['r1', 'gone'] } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'One of the fibre areas is no longer on the coverage map. Choose again.',
    })
    expect(store.writes).toBe(0)
  })

  it('more than 20 → 400, nothing written', async () => {
    const res = await post({ ...VALID, placeIds: { towers: Array.from({ length: 21 }, (_, i) => `t${i}`) } })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toBe('Choose at most 20 towers.')
    expect(store.writes).toBe(0)
  })

  it('ids for a service that is not ticked are dropped, not refused', async () => {
    const res = await post({ ...VALID, services: ['Core'], placeIds: { fibre: ['r1'], towers: ['gone'] } })
    expect(res.status).toBe(201)
    expect((await res.json()).data.places).toEqual({ fibre: [], towers: [] })
  })

  it('names sent by the client are ignored', async () => {
    const res = await post({ ...VALID, placeIds: { fibre: ['r1'] }, places: { fibre: [{ id: 'r1', name: 'Injected' }], towers: [] } })
    expect((await res.json()).data.places.fibre).toEqual([{ id: 'r1', name: 'Northfield' }])
  })

  it('coverage map unreadable: a notice with only the other area still posts; one with places is refused', async () => {
    coverage.fail = true
    const plain = await post({ ...VALID, area: 'Riverside', placeIds: { fibre: [], towers: [] } })
    expect(plain.status).toBe(201)
    expect((await plain.json()).data).toMatchObject({ area: 'Riverside', places: { fibre: [], towers: [] } })

    const picked = await post({ ...VALID, placeIds: { fibre: ['r1'] } })
    expect(picked.status).toBe(400)
    expect((await picked.json()).error.message).toBe('The coverage map could not be read. Remove the chosen areas and towers, or try again.')
    expect(store.writes).toBe(1)
  })

  it.each([
    ['no placeIds', { ...VALID }],
    ['empty placeIds', { ...VALID, area: 'Riverside', placeIds: { fibre: [], towers: [] } }],
  ])('%s: posts without reading the coverage map at all', async (_label, body) => {
    coverage.hang = true
    const res = await post(body)
    expect(res.status).toBe(201)
    expect(listCoverageAreaOptions).not.toHaveBeenCalled()
    expect(store.writes).toBe(1)
  })

  it('a coverage map read that hangs is refused at the time limit, nothing written', async () => {
    vi.useFakeTimers()
    coverage.hang = true
    let res: Response | undefined
    const pending = post({ ...VALID, placeIds: { fibre: ['r1'] } }).then((r) => { res = r })

    await vi.advanceTimersByTimeAsync(COVERAGE_READ_TIMEOUT_MS - 1)
    expect(res).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await pending

    expect(res?.status).toBe(400)
    expect((await res!.json()).error.message).toBe('The coverage map could not be read. Remove the chosen areas and towers, or try again.')
    expect(listCoverageAreaOptions).toHaveBeenCalledTimes(1)
    expect(store.writes).toBe(0)
  })
})
