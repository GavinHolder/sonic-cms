import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => {
  const prisma = {
    coverageRegion: { findMany: vi.fn() },
    coverageTower: { findMany: vi.fn() },
    clientFeature: { findUnique: vi.fn() },
  }
  return { prisma, default: prisma }
})

import { prisma } from '@/lib/prisma'
import {
  buildCoverageAreaLists,
  isCoverageMapEnabled,
  listCoverageAreaOptions,
  resetCoverageAreaCache,
  type FibreRegionRow,
} from '@/lib/coverage-areas'
import { COVERAGE_READ_TIMEOUT_MS } from '@/lib/coverage-timeout'

type Mock = ReturnType<typeof vi.fn>
const db = prisma as unknown as {
  coverageRegion: { findMany: Mock }
  coverageTower: { findMany: Mock }
  clientFeature: { findUnique: Mock }
}

const NUL = String.fromCharCode(0)

function region(id: string, name: string, overrides: Partial<FibreRegionRow> = {}): FibreRegionRow {
  return { id, name, order: 0, fnoProvider: null, network: null, ...overrides }
}

beforeEach(() => {
  vi.clearAllMocks()
  resetCoverageAreaCache()
  db.coverageRegion.findMany.mockResolvedValue([])
  db.coverageTower.findMany.mockResolvedValue([])
  db.clientFeature.findUnique.mockResolvedValue(null)
})

describe('buildCoverageAreaLists — grouping, ordering and duplicates', () => {
  it('groups by provider, then the linked network name, then no group', () => {
    const { fibre } = buildCoverageAreaLists([
      region('a', 'Northfield', { fnoProvider: '  Provider B ' }),
      region('b', 'Southgate', { network: { name: 'Provider A' } }),
      region('c', 'Eastside', { fnoProvider: 'Provider B', network: { name: 'Provider A' } }),
      region('d', 'Westbank'),
      region('e', 'Midtown', { fnoProvider: '   ', network: { name: 'Provider A' } }),
    ], [])
    expect(fibre).toEqual([
      { id: 'd', name: 'Westbank', group: '' },
      { id: 'e', name: 'Midtown', group: 'Provider A' },
      { id: 'b', name: 'Southgate', group: 'Provider A' },
      { id: 'c', name: 'Eastside', group: 'Provider B' },
      { id: 'a', name: 'Northfield', group: 'Provider B' },
    ])
  })

  it('orders inside a group by the saved order, then by name', () => {
    const { fibre } = buildCoverageAreaLists([
      region('a', 'Zulu', { order: 1 }),
      region('b', 'Bravo', { order: 2 }),
      region('c', 'Alpha', { order: 2 }),
      region('d', 'Mike', { order: 0 }),
    ], [])
    expect(fibre.map((f) => f.name)).toEqual(['Mike', 'Zulu', 'Alpha', 'Bravo'])
  })

  it('keeps the first of two identical names in one group, but the same name in another group stays', () => {
    const { fibre } = buildCoverageAreaLists([
      region('first', 'Northfield', { fnoProvider: 'Provider A', order: 1 }),
      region('second', 'northfield ', { fnoProvider: 'Provider A', order: 2 }),
      region('other', 'Northfield', { fnoProvider: 'Provider B' }),
    ], [])
    expect(fibre.map((f) => f.id)).toEqual(['first', 'other'])
  })

  it('towers are ordered by name and identical names are listed once', () => {
    const { towers } = buildCoverageAreaLists([], [
      { id: 't2', name: 'Ridge tower' },
      { id: 't1', name: 'Hilltop tower' },
      { id: 't3', name: 'hilltop tower' },
    ])
    expect(towers).toEqual([{ id: 't1', name: 'Hilltop tower' }, { id: 't2', name: 'Ridge tower' }])
  })

  it('cleans names, caps them at 120 characters and leaves out empty ones', () => {
    const { fibre, towers } = buildCoverageAreaLists(
      [region('a', ` North${NUL}field\n East `), region('b', `${NUL} `), region('c', 'x'.repeat(300))],
      [{ id: 't', name: '   ' }],
    )
    expect(fibre.map((f) => f.name)).toEqual(['North field East', 'x'.repeat(120)])
    expect(towers).toEqual([])
  })

  it('empty tables give two empty lists', () => {
    expect(buildCoverageAreaLists([], [])).toEqual({ fibre: [], towers: [] })
  })
})

describe('listCoverageAreaOptions — what is read', () => {
  it('asks only for active FIBRE regions and active towers, both on an active map', async () => {
    await listCoverageAreaOptions()
    expect(db.coverageRegion.findMany.mock.calls[0][0].where).toEqual({ isActive: true, regionType: 'FIBRE', map: { isActive: true } })
    expect(db.coverageTower.findMany.mock.calls[0][0].where).toEqual({ isActive: true, map: { isActive: true } })
    expect(db.clientFeature.findUnique.mock.calls[0][0].where).toEqual({ slug: 'coverage-maps' })
  })

  it('empty tables and the feature off still give lists', async () => {
    expect(await listCoverageAreaOptions()).toEqual({ fibre: [], towers: [], coverageEnabled: false })
  })

  it('returns the lists with coverageEnabled from the feature switch', async () => {
    db.coverageRegion.findMany.mockResolvedValue([region('a', 'Northfield', { fnoProvider: 'Provider A' })])
    db.coverageTower.findMany.mockResolvedValue([{ id: 't1', name: 'Hilltop tower' }])
    db.clientFeature.findUnique.mockResolvedValue({ enabled: true })
    expect(await listCoverageAreaOptions()).toEqual({
      fibre: [{ id: 'a', name: 'Northfield', group: 'Provider A' }],
      towers: [{ id: 't1', name: 'Hilltop tower' }],
      coverageEnabled: true,
    })
  })

  it('a disabled feature row reads as off', async () => {
    db.clientFeature.findUnique.mockResolvedValue({ enabled: false })
    expect((await listCoverageAreaOptions()).coverageEnabled).toBe(false)
  })

  it('is cached for a short time, and a failure is never cached', async () => {
    db.coverageRegion.findMany.mockRejectedValueOnce(new Error('db down'))
    await expect(listCoverageAreaOptions()).rejects.toThrow('db down')
    await listCoverageAreaOptions()
    await listCoverageAreaOptions()
    expect(db.coverageRegion.findMany).toHaveBeenCalledTimes(2)
  })
})

describe('isCoverageMapEnabled — never throws', () => {
  it('follows the feature switch', async () => {
    db.clientFeature.findUnique.mockResolvedValue({ enabled: true })
    expect(await isCoverageMapEnabled()).toBe(true)
  })

  it('a database failure reads as off and is not retried straight away', async () => {
    db.clientFeature.findUnique.mockRejectedValue(new Error('db down'))
    expect(await isCoverageMapEnabled()).toBe(false)
    expect(await isCoverageMapEnabled()).toBe(false)
    expect(db.clientFeature.findUnique).toHaveBeenCalledTimes(1)
  })

  it('a slow read that succeeds after the time limit clears the failure mark', async () => {
    vi.useFakeTimers()
    try {
      let finish: (row: { enabled: boolean }) => void = () => undefined
      db.clientFeature.findUnique.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
      const first = isCoverageMapEnabled()
      await vi.advanceTimersByTimeAsync(COVERAGE_READ_TIMEOUT_MS)
      expect(await first).toBe(false)

      finish({ enabled: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(await isCoverageMapEnabled()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a read that times out and never finishes stays off for the cache time', async () => {
    vi.useFakeTimers()
    try {
      db.clientFeature.findUnique.mockReturnValueOnce(new Promise(() => undefined))
      const first = isCoverageMapEnabled()
      await vi.advanceTimersByTimeAsync(COVERAGE_READ_TIMEOUT_MS)
      expect(await first).toBe(false)
      expect(await isCoverageMapEnabled()).toBe(false)
      expect(db.clientFeature.findUnique).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
