/**
 * In-memory stand-in for the Prisma client, covering only the calls the status
 * notices store makes (lib/status-notices-server.ts, -import.ts, status-feed-incidents.ts).
 *
 * It keeps the behaviour the store relies on: `ord` is handed out in insertion
 * order, the entry keys (noticeId+id, noticeId+seq) are unique, and a transaction
 * that throws leaves nothing behind. Use it with:
 *
 *   vi.mock('@/lib/prisma', async () => {
 *     const { fakeDb } = await import('<path>/helpers/fake-status-db')
 *     return { prisma: fakeDb.client, default: fakeDb.client }
 *   })
 */

type Row = Record<string, unknown>
type Where = Record<string, unknown>

const comparable = (value: unknown): unknown => (value instanceof Date ? value.getTime() : value)
const same = (have: unknown, want: unknown): boolean =>
  want === null ? have === null || have === undefined : comparable(have) === comparable(want)

/** `contains` as PostgreSQL runs it (LIKE '%...%'): % and _ are wildcards unless a backslash comes first. */
function likeContains(have: string, pattern: string): boolean {
  const literal = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let source = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\' && i + 1 < pattern.length) source += literal(pattern[++i])
    else if (c === '%') source += '[\\s\\S]*'
    else if (c === '_') source += '[\\s\\S]'
    else source += literal(c)
  }
  return new RegExp(source).test(have)
}

/** The operators the store uses: in, not, gte, gt, lte, lt, has (lists), contains (text), and OR / AND lists. */
function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([key, want]) => {
    if (want === undefined) return true
    if (key === 'OR') return (want as Where[]).some((w) => matches(row, w))
    if (key === 'AND') return (want as Where[]).every((w) => matches(row, w))
    const have = row[key]
    if (want === null) return have === null || have === undefined
    if (typeof want === 'object' && !(want instanceof Date)) {
      const rule = want as { in?: unknown[]; not?: unknown; gte?: unknown; gt?: unknown; lte?: unknown; lt?: unknown; has?: unknown; contains?: string }
      const checks: boolean[] = []
      const number = (value: unknown) => comparable(value) as number
      const ordered = have !== null && have !== undefined
      if (Array.isArray(rule.in)) checks.push(rule.in.includes(have))
      if ('not' in rule) checks.push(!same(have, rule.not))
      if ('gte' in rule) checks.push(ordered && number(have) >= number(rule.gte))
      if ('gt' in rule) checks.push(ordered && number(have) > number(rule.gt))
      if ('lte' in rule) checks.push(ordered && number(have) <= number(rule.lte))
      if ('lt' in rule) checks.push(ordered && number(have) < number(rule.lt))
      if ('has' in rule) checks.push(Array.isArray(have) && have.includes(rule.has))
      if (typeof rule.contains === 'string') checks.push(typeof have === 'string' && likeContains(have, rule.contains))
      if (checks.length > 0) return checks.every(Boolean)
    }
    return same(have, want)
  })
}

type OrderBy = Record<string, 'asc' | 'desc'> | Array<Record<string, 'asc' | 'desc'>>

/** Sort by Prisma's orderBy (one object or a list of them). */
function ordered(rows: Row[], orderBy: OrderBy): Row[] {
  const keys = (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap((o) => Object.entries(o))
  const value = (v: unknown): number | string => (v instanceof Date ? v.getTime() : typeof v === 'bigint' ? Number(v) : (v as number | string))
  return [...rows].sort((a, b) => {
    for (const [key, direction] of keys) {
      const [x, y] = [value(a[key]), value(b[key])]
      if (x === y) continue
      return (x < y ? -1 : 1) * (direction === 'desc' ? -1 : 1)
    }
    return 0
  })
}

const window = (rows: Row[], skip?: number, take?: number): Row[] => rows.slice(skip ?? 0, take === undefined ? undefined : (skip ?? 0) + take)

interface State {
  notices: Row[]
  entries: Row[]
  settings: Row[]
  audit: Row[]
  conflicts: Row[]
  feed: Row[]
  ord: number
}

const emptyState = (): State => ({ notices: [], entries: [], settings: [], audit: [], conflicts: [], feed: [], ord: 0 })

class FakeDb {
  state: State = emptyState()
  /** Every raw statement, in order: the store's advisory lock shows up here. */
  raw: Array<{ sql: string; values: unknown[] }> = []
  /** Options of every $transaction call. */
  transactions: Array<Record<string, unknown> | undefined> = []
  /** Options of every batch-form $transaction([...]) call (the reads). */
  batches: Array<Record<string, unknown> | undefined> = []
  /** Every model call as "model.method", in order. */
  calls: string[] = []
  /** Return an error to make that call fail (for example a missing table). */
  failOn: ((call: string) => Error | null) | null = null
  /** When set, every notice query waits for it (a database that hangs). */
  hold: Promise<unknown> | null = null
  /** The arguments of every statusNotice.findMany call (paging, ordering and filters show up here). */
  finds: Array<Record<string, unknown>> = []

  reset(): void {
    this.state = emptyState()
    this.raw = []
    this.transactions = []
    this.batches = []
    this.calls = []
    this.failOn = null
    this.hold = null
    this.finds = []
  }

  private async enter(call: string): Promise<void> {
    this.calls.push(call)
    const error = this.failOn?.(call)
    if (error) throw error
    if (this.hold && call.startsWith('statusNotice.find')) await this.hold
  }

  private withEntries(notice: Row, include: unknown): Row {
    const copy = { ...notice }
    if (include && (include as { entries?: unknown }).entries) {
      copy.entries = this.state.entries.filter((e) => e.noticeId === notice.id).map((e) => ({ ...e }))
    }
    return copy
  }

  private addEntry(data: Row, skipDuplicates = false): boolean {
    const clash = this.state.entries.some((e) => e.noticeId === data.noticeId && (e.id === data.id || e.seq === data.seq))
    if (clash) {
      if (skipDuplicates) return false
      throw Object.assign(new Error('Unique constraint failed on status_notice_entries'), { code: 'P2002' })
    }
    if (!this.state.notices.some((n) => n.id === data.noticeId)) {
      throw Object.assign(new Error('Foreign key constraint failed'), { code: 'P2003' })
    }
    this.state.entries.push({ closing: false, supersededAt: null, revisions: [], authorRef: null, authorName: null, ...data })
    return true
  }

  client = {
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      await this.enter('$executeRaw')
      this.raw.push({ sql: strings.join('?'), values })
      return 1
    },
    $transaction: async <T>(run: ((tx: FakeDb['client']) => Promise<T>) | Array<Promise<unknown>>, options?: Record<string, unknown>): Promise<T> => {
      if (Array.isArray(run)) {
        // The batch form (one snapshot for several reads): recorded apart from the write transactions.
        const all = Promise.all(run)
        all.catch(() => undefined)
        this.calls.push('$transaction.batch')
        this.batches.push(options)
        return (await all) as T
      }
      await this.enter('$transaction')
      this.transactions.push(options)
      const before = structuredClone(this.state)
      try {
        return await run(this.client)
      } catch (error) {
        this.state = before
        throw error
      }
    },
    statusNotice: {
      findMany: async (args: { where?: Where; include?: unknown; orderBy?: OrderBy; skip?: number; take?: number } = {}) => {
        await this.enter('statusNotice.findMany')
        this.finds.push(args as Record<string, unknown>)
        const found = this.state.notices.filter((n) => matches(n, args.where))
        const rows = args.orderBy ? ordered(found, args.orderBy) : found.sort((a, b) => Number((b.ord as bigint) - (a.ord as bigint)))
        return window(rows, args.skip, args.take).map((n) => this.withEntries(n, args.include))
      },
      findFirst: async (args: { where?: Where; include?: unknown }) => {
        await this.enter('statusNotice.findFirst')
        const found = this.state.notices.find((n) => matches(n, args.where))
        return found ? this.withEntries(found, args.include) : null
      },
      count: async (args: { where?: Where } = {}) => {
        await this.enter('statusNotice.count')
        return this.state.notices.filter((n) => matches(n, args.where)).length
      },
      create: async (args: { data: Row }) => {
        await this.enter('statusNotice.create')
        if (this.state.notices.some((n) => n.id === args.data.id)) {
          throw Object.assign(new Error('Unique constraint failed on status_notices'), { code: 'P2002' })
        }
        this.state.ord += 1
        const row = { authorRef: null, authorName: null, deletedAt: null, deletedBy: null, searchText: '', ...args.data, ord: BigInt(this.state.ord) }
        this.state.notices.push(row)
        return { ...row }
      },
      update: async (args: { where: { id: string }; data: Row }) => {
        await this.enter('statusNotice.update')
        const found = this.state.notices.find((n) => n.id === args.where.id)
        if (!found) throw Object.assign(new Error('Record to update not found'), { code: 'P2025' })
        Object.assign(found, args.data)
        return { ...found }
      },
      updateMany: async (args: { where?: Where; data: Row }) => {
        await this.enter('statusNotice.updateMany')
        const rows = this.state.notices.filter((n) => matches(n, args.where))
        rows.forEach((n) => Object.assign(n, args.data))
        return { count: rows.length }
      },
    },
    statusNoticeEntry: {
      create: async (args: { data: Row }) => {
        await this.enter('statusNoticeEntry.create')
        this.addEntry(args.data)
        return { ...args.data }
      },
      createMany: async (args: { data: Row[]; skipDuplicates?: boolean }) => {
        await this.enter('statusNoticeEntry.createMany')
        return { count: args.data.filter((row) => this.addEntry(row, args.skipDuplicates)).length }
      },
      update: async (args: { where: { noticeId_id: { noticeId: string; id: string } }; data: Row }) => {
        await this.enter('statusNoticeEntry.update')
        const key = args.where.noticeId_id
        const found = this.state.entries.find((e) => e.noticeId === key.noticeId && e.id === key.id)
        if (!found) throw Object.assign(new Error('Record to update not found'), { code: 'P2025' })
        Object.assign(found, args.data)
        return { ...found }
      },
      updateMany: async (args: { where?: Where; data: Row }) => {
        await this.enter('statusNoticeEntry.updateMany')
        const rows = this.state.entries.filter((e) => matches(e, args.where))
        rows.forEach((e) => Object.assign(e, args.data))
        return { count: rows.length }
      },
    },
    statusNoticeImportConflict: {
      createMany: async (args: { data: Row[] }) => {
        await this.enter('statusNoticeImportConflict.createMany')
        this.state.conflicts.push(...args.data.map((row) => ({ ...row })))
        return { count: args.data.length }
      },
    },
    statusFeedIncident: {
      createMany: async (args: { data: Row[]; skipDuplicates?: boolean }) => {
        await this.enter('statusFeedIncident.createMany')
        const fresh = args.data.filter((row) => !this.state.feed.some((f) => f.serviceKey === row.serviceKey && f.startedAt === row.startedAt))
        this.state.feed.push(...fresh.map((row) => ({ id: `feed-${this.state.feed.length + 1}-${String(row.serviceKey)}`, ...row })))
        return { count: fresh.length }
      },
      findMany: async (args: { where?: Where; orderBy?: OrderBy; take?: number } = {}) => {
        await this.enter('statusFeedIncident.findMany')
        const found = this.state.feed.filter((f) => matches(f, args.where))
        return window(args.orderBy ? ordered(found, args.orderBy) : found, 0, args.take).map((f) => ({ ...f }))
      },
    },
    systemSettings: {
      findUnique: async (args: { where: { key: string } }) => {
        await this.enter('systemSettings.findUnique')
        const found = this.state.settings.find((s) => s.key === args.where.key)
        return found ? { ...found } : null
      },
      upsert: async (args: { where: { key: string }; update: Row; create: Row }) => {
        await this.enter('systemSettings.upsert')
        const found = this.state.settings.find((s) => s.key === args.where.key)
        if (found) Object.assign(found, args.update)
        else this.state.settings.push({ ...args.create })
        return { ...(found ?? args.create) }
      },
    },
    auditLog: {
      findMany: async (args: { where?: Where } = {}) => {
        await this.enter('auditLog.findMany')
        return this.state.audit
          .filter((a) => matches(a, args.where))
          .sort((a, b) => (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime())
          .map((a) => ({ ...a }))
      },
    },
  }

  /** The stored entries of one notice, superseded ones included, in seq order. */
  entriesOf(noticeId: string): Row[] {
    return this.state.entries.filter((e) => e.noticeId === noticeId).sort((a, b) => (a.seq as number) - (b.seq as number))
  }

  /** The import marker as the store wrote it, or null. */
  marker(): Record<string, unknown> | null {
    const found = this.state.settings.find((s) => s.key === 'status_notices_import')
    return found ? JSON.parse(found.value as string) : null
  }
}

export const fakeDb = new FakeDb()

/** Forget everything the store keeps in memory between requests (cache, last good copy, import memo). */
export function resetNoticeMemory(): void {
  delete (globalThis as { __statusNotices?: unknown }).__statusNotices
  delete (globalThis as { __statusHistory?: unknown }).__statusHistory
}
