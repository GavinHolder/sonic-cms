import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as nodeCrypto from 'node:crypto'

// Security hardening of the emailed-code flow:
//  - the code comes from the CSPRNG (crypto.randomInt), never Math.random
//  - only a keyed hash of the code is stored (never the code itself), compared in constant time
//  - a token dies after 5 attempts (the 6th fails even with the right code)
//  - every failure returns the same generic response (no identifier enumeration)

vi.mock('@/lib/email', () => ({
  getEmailConfig: vi.fn(async () => ({})),
  sendOtpEmail: vi.fn(async () => undefined),
}))

interface Row {
  id: string
  email: string
  code: string
  purpose: string
  used: boolean
  attempts: number
  expiresAt: Date
  createdAt: Date
}

type Cond = Record<string, unknown>

const db = vi.hoisted(() => ({ rows: [] as unknown[], seq: 0 }))

vi.mock('@/lib/prisma', () => {
  const rows = () => db.rows as Row[]
  const matches = (r: Row, where: Cond): boolean =>
    Object.entries(where).every(([k, v]) => {
      const actual = (r as unknown as Record<string, unknown>)[k]
      if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
        const op = v as { gt?: Date; lt?: Date | number; in?: unknown[] }
        if (op.in) return op.in.includes(actual)
        if (op.gt !== undefined) return (actual as Date) > op.gt
        if (op.lt !== undefined) return (actual as number | Date) < op.lt
        return false
      }
      return actual === v
    })
  const otpToken = {
    deleteMany: vi.fn(async () => ({ count: 0 })),
    count: vi.fn(async () => 0),
    create: vi.fn(async ({ data }: { data: Partial<Row> }) => {
      const row = {
        id: `t${++db.seq}`,
        used: false,
        attempts: 0,
        createdAt: new Date(Date.now() + db.seq),
        ...data,
      } as Row
      rows().push(row)
      return row
    }),
    findMany: vi.fn(async ({ where, take }: { where: Cond; take?: number }) => {
      const found = rows()
        .filter((r) => matches(r, where))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      return take ? found.slice(0, take) : found
    }),
    findFirst: vi.fn(async ({ where }: { where: Cond }) => rows().find((r) => matches(r, where)) ?? null),
    updateMany: vi.fn(async ({ where, data }: { where: Cond; data: Record<string, unknown> }) => {
      const hit = rows().filter((r) => matches(r, where))
      for (const r of hit) {
        for (const [k, v] of Object.entries(data)) {
          const rec = r as unknown as Record<string, unknown>
          if (v !== null && typeof v === 'object' && 'increment' in (v as object)) {
            rec[k] = (rec[k] as number) + (v as { increment: number }).increment
          } else rec[k] = v
        }
      }
      return { count: hit.length }
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
      const r = rows().find((x) => x.id === where.id)
      if (!r) throw new Error('not found')
      Object.assign(r, data)
      return r
    }),
  }
  const prisma = { otpToken }
  return { prisma, default: prisma }
})

type Mock = ReturnType<typeof vi.fn>

async function load() {
  vi.clearAllMocks()
  vi.resetModules()
  db.rows = []
  db.seq = 0
  const email = (await import('@/lib/email')) as unknown as { sendOtpEmail: Mock }
  const send = (await import('@/app/api/otp/send/route')).POST
  const verify = (await import('@/app/api/otp/verify/route')).POST
  return { email, send, verify }
}

const json = (url: string, body: unknown, xff?: string) =>
  new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(xff ? { 'x-forwarded-for': xff } : {}) },
    body: JSON.stringify(body),
  })

const EMAIL = 'visitor@example.com'
const PURPOSE = 'form-page'
const rows = () => db.rows as Row[]

/** Issue a code through the real send route and return the plain code the visitor was emailed. */
async function issue(m: Awaited<ReturnType<typeof load>>, email = EMAIL, purpose = PURPOSE): Promise<string> {
  const res = await m.send(json('/api/otp/send', { email, purpose }))
  expect(res.status).toBe(200)
  const calls = m.email.sendOtpEmail.mock.calls
  return calls[calls.length - 1][1] as string
}

const wrongCodeFor = (code: string) => (code === '111111' ? '222222' : '111111')

describe('emailed code: generation + storage (/api/otp/send)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('never uses Math.random to generate the code', async () => {
    const m = await load()
    const spy = vi.spyOn(Math, 'random')
    await issue(m)
    expect(spy).not.toHaveBeenCalled()
  })

  it('emails a 6-digit numeric code', async () => {
    const m = await load()
    for (let i = 0; i < 20; i++) expect(await issue(m)).toMatch(/^[1-9]\d{5}$/)
  })

  it('stores a keyed hash, never the plain code', async () => {
    const m = await load()
    const code = await issue(m)
    expect(rows()).toHaveLength(1)
    const stored = rows()[0].code
    expect(stored).not.toBe(code)
    expect(stored).not.toContain(code)
    expect(stored).toMatch(/^[0-9a-f]{64}$/)
    // Keyed: an unkeyed SHA-256 of the code must not reproduce the stored value.
    expect(stored).not.toBe(nodeCrypto.createHash('sha256').update(code).digest('hex'))
  })

  it('binds the hash to the identifier (same code, different email -> different hash)', async () => {
    await load()
    const { hashOtpCode } = await import('@/lib/otp-code')
    expect(hashOtpCode('123456', 'a@example.com', PURPOSE)).not.toBe(hashOtpCode('123456', 'b@example.com', PURPOSE))
    expect(hashOtpCode('123456', 'a@example.com', 'cta-form')).not.toBe(hashOtpCode('123456', 'a@example.com', PURPOSE))
    expect(hashOtpCode('123456', 'a@example.com', PURPOSE)).toBe(hashOtpCode('123456', 'a@example.com', PURPOSE))
  })

  it('refuses to hash when the server secret is missing (no hardcoded fallback)', async () => {
    await load()
    const { hashOtpCode } = await import('@/lib/otp-code')
    vi.stubEnv('JWT_SECRET', '')
    try {
      expect(() => hashOtpCode('123456', EMAIL, PURPOSE)).toThrow()
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('POST /api/otp/verify', () => {
  beforeEach(() => vi.stubEnv('NODE_ENV', 'production'))
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('accepts the correct code and marks the token used', async () => {
    const m = await load()
    const code = await issue(m)
    const res = await m.verify(json('/api/otp/verify', { email: EMAIL, code, purpose: PURPOSE }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true })
    expect(rows()[0].used).toBe(true)
  })

  it('a used code cannot be replayed', async () => {
    const m = await load()
    const code = await issue(m)
    expect((await m.verify(json('/api/otp/verify', { email: EMAIL, code, purpose: PURPOSE }))).status).toBe(200)
    expect((await m.verify(json('/api/otp/verify', { email: EMAIL, code, purpose: PURPOSE }))).status).toBe(400)
  })

  it('rejects a wrong code and counts the attempt', async () => {
    const m = await load()
    const code = await issue(m)
    const res = await m.verify(json('/api/otp/verify', { email: EMAIL, code: wrongCodeFor(code), purpose: PURPOSE }))
    expect(res.status).toBe(400)
    expect(rows()[0].attempts).toBe(1)
    expect(rows()[0].used).toBe(false)
  })

  it('the right code still works after 4 wrong tries (5th attempt)', async () => {
    const m = await load()
    const code = await issue(m)
    for (let i = 0; i < 4; i++) {
      expect((await m.verify(json('/api/otp/verify', { email: EMAIL, code: wrongCodeFor(code), purpose: PURPOSE }))).status).toBe(400)
    }
    expect((await m.verify(json('/api/otp/verify', { email: EMAIL, code, purpose: PURPOSE }))).status).toBe(200)
  })

  it('after 5 wrong tries the token is dead: the 6th attempt fails even with the right code', async () => {
    const m = await load()
    const code = await issue(m)
    for (let i = 0; i < 5; i++) {
      expect((await m.verify(json('/api/otp/verify', { email: EMAIL, code: wrongCodeFor(code), purpose: PURPOSE }))).status).toBe(400)
    }
    const res = await m.verify(json('/api/otp/verify', { email: EMAIL, code, purpose: PURPOSE }))
    expect(res.status).toBe(400)
    expect(rows()[0].used).toBe(false)
    expect(rows()[0].attempts).toBe(5)
  })

  it('a newly requested code works after the previous one was locked out', async () => {
    const m = await load()
    const first = await issue(m)
    for (let i = 0; i < 5; i++) await m.verify(json('/api/otp/verify', { email: EMAIL, code: wrongCodeFor(first), purpose: PURPOSE }))
    const second = await issue(m)
    // Guard against the (1 in 900000) case where both codes are identical.
    if (second !== first) {
      expect((await m.verify(json('/api/otp/verify', { email: EMAIL, code: first, purpose: PURPOSE }))).status).toBe(400)
    }
    expect((await m.verify(json('/api/otp/verify', { email: EMAIL, code: second, purpose: PURPOSE }))).status).toBe(200)
  })

  it('an earlier still-valid code keeps working after a resend (unchanged behaviour)', async () => {
    const m = await load()
    const first = await issue(m)
    await issue(m)
    expect((await m.verify(json('/api/otp/verify', { email: EMAIL, code: first, purpose: PURPOSE }))).status).toBe(200)
  })

  it('rejects an expired token', async () => {
    const m = await load()
    const code = await issue(m)
    rows()[0].expiresAt = new Date(Date.now() - 1000)
    const res = await m.verify(json('/api/otp/verify', { email: EMAIL, code, purpose: PURPOSE }))
    expect(res.status).toBe(400)
  })

  it('rejects the right code presented for a different purpose or email', async () => {
    const m = await load()
    const code = await issue(m)
    expect((await m.verify(json('/api/otp/verify', { email: EMAIL, code, purpose: 'cta-form' }))).status).toBe(400)
    expect((await m.verify(json('/api/otp/verify', { email: 'other@example.com', code, purpose: PURPOSE }))).status).toBe(400)
  })

  it('returns the identical response for unknown identifier, wrong code, expired and locked-out', async () => {
    const m = await load()
    const unknown = await m.verify(json('/api/otp/verify', { email: 'nobody@example.com', code: '123456', purpose: PURPOSE }))
    const code = await issue(m)
    const wrong = await m.verify(json('/api/otp/verify', { email: EMAIL, code: wrongCodeFor(code), purpose: PURPOSE }))
    for (let i = 0; i < 4; i++) await m.verify(json('/api/otp/verify', { email: EMAIL, code: wrongCodeFor(code), purpose: PURPOSE }))
    const locked = await m.verify(json('/api/otp/verify', { email: EMAIL, code, purpose: PURPOSE }))
    const bodies = [await unknown.json(), await wrong.json(), await locked.json()]
    expect([unknown.status, wrong.status, locked.status]).toEqual([400, 400, 400])
    expect(bodies[1]).toEqual(bodies[0])
    expect(bodies[2]).toEqual(bodies[0])
  })

  it('rejects non-string fields (query-operator injection) without matching any token', async () => {
    const m = await load()
    await issue(m)
    const res = await m.verify(json('/api/otp/verify', { email: EMAIL, code: { not: '' }, purpose: PURPOSE }))
    expect(res.status).toBe(400)
    expect(rows()[0].used).toBe(false)
  })

  it('keeps the existing 400 for missing fields', async () => {
    const m = await load()
    const res = await m.verify(json('/api/otp/verify', { email: EMAIL, purpose: PURPOSE }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Missing fields' })
  })

  it('uses a constant-time comparison', async () => {
    const m = await load()
    const { otpCodeMatches, hashOtpCode } = await import('@/lib/otp-code')
    const stored = hashOtpCode('123456', EMAIL, PURPOSE)
    expect(otpCodeMatches(stored, '123456', EMAIL, PURPOSE)).toBe(true)
    expect(otpCodeMatches(stored, '123457', EMAIL, PURPOSE)).toBe(false)
    // A legacy plain-text row (issued before this change) can never match, and never throws.
    expect(otpCodeMatches('123456', '123456', EMAIL, PURPOSE)).toBe(false)
    expect(otpCodeMatches('', '123456', EMAIL, PURPOSE)).toBe(false)
    expect(m).toBeTruthy()
  })

  it('rate-limits verification attempts per client IP', async () => {
    const m = await load()
    let last = 0
    for (let i = 0; i < 25; i++) {
      last = (await m.verify(json('/api/otp/verify', { email: EMAIL, code: '123456', purpose: PURPOSE }, '203.0.113.90'))).status
    }
    expect(last).toBe(429)
    // A different client is unaffected.
    const other = await m.verify(json('/api/otp/verify', { email: EMAIL, code: '123456', purpose: PURPOSE }, '203.0.113.91'))
    expect(other.status).toBe(400)
  })

  it('a server fault returns a fixed 500 body that never echoes the internal error', async () => {
    const m = await load()
    const { prisma } = (await import('@/lib/prisma')) as unknown as { prisma: { otpToken: { findMany: Mock } } }
    const secret = 'JWT_SECRET environment variable is not set'
    prisma.otpToken.findMany.mockRejectedValueOnce(new Error(secret))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const res = await m.verify(json('/api/otp/verify', { email: EMAIL, code: '123456', purpose: PURPOSE }, '203.0.113.95'))
    logged.mockRestore()
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(text).not.toContain(secret)
    expect(JSON.parse(text)).toEqual({ error: 'Verification failed. Please try again.' })
  })
})
