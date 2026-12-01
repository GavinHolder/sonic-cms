import { describe, it, expect, vi, afterEach } from 'vitest'

// Site-wide "Require emailed code on all forms" switch (system_settings key
// forms_require_email_code, DEFAULT OFF).
//  OFF -> /api/forms/submit behaves exactly as before and never looks at `proof`.
//  ON  -> a submission needs a valid, unexpired, unused proof from /api/otp/verify whose email
//         matches the submitted email; every failure gets ONE generic refusal.
// The real send -> verify -> submit routes run against an in-memory otp_tokens table.

vi.mock('@/lib/email', () => ({
  getEmailConfig: vi.fn(async () => ({ admin_email: 'admin@example.com' })),
  sendOtpEmail: vi.fn(async () => undefined),
  sendSubmissionEmail: vi.fn(async () => undefined),
}))

vi.mock('@/lib/safe-webhook', () => ({ postWebhook: vi.fn(async () => ({ status: 200 })) }))

interface Row {
  id: string
  email: string
  code: string
  purpose: string
  used: boolean
  attempts: number
  proofUsedAt: Date | null
  expiresAt: Date
  createdAt: Date
}
type Cond = Record<string, unknown>

/** setting: undefined = row missing, 'throw' = settings table unreadable, otherwise the stored value. */
const db = vi.hoisted(() => ({ rows: [] as unknown[], seq: 0, setting: undefined as string | undefined }))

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
        proofUsedAt: null,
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
    updateMany: vi.fn(async ({ where, data }: { where: Cond; data: Record<string, unknown> }) => {
      const hit = rows().filter((r) => matches(r, where))
      for (const r of hit) {
        for (const [k, v] of Object.entries(data)) {
          const rec = r as unknown as Record<string, unknown>
          if (v !== null && typeof v === 'object' && !(v instanceof Date) && 'increment' in (v as object)) {
            rec[k] = (rec[k] as number) + (v as { increment: number }).increment
          } else rec[k] = v
        }
      }
      return { count: hit.length }
    }),
  }
  const systemSettings = {
    findUnique: vi.fn(async ({ where }: { where: { key: string } }) => {
      if (db.setting === 'throw') throw new Error('settings table unavailable')
      if (where.key !== 'forms_require_email_code' || db.setting === undefined) return null
      return { key: where.key, value: db.setting }
    }),
  }
  const prisma = {
    otpToken,
    systemSettings,
    page: {
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => [] as unknown[]),
    },
    section: { findMany: vi.fn(async () => [] as unknown[]) },
    formSubmission: { create: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({})) },
    clientFeature: { findMany: vi.fn(async () => [{ slug: 'coverage-map', name: 'Coverage Map' }]) },
  }
  return { prisma, default: prisma }
})

type Mock = ReturnType<typeof vi.fn>

async function load(setting: string | undefined) {
  vi.clearAllMocks()
  vi.resetModules()
  db.rows = []
  db.seq = 0
  db.setting = setting
  const email = (await import('@/lib/email')) as unknown as { sendOtpEmail: Mock; sendSubmissionEmail: Mock }
  const prismaMod = (await import('@/lib/prisma')) as unknown as {
    prisma: { otpToken: { updateMany: Mock; findMany: Mock }; systemSettings: { findUnique: Mock } }
  }
  const send = (await import('@/app/api/otp/send/route')).POST
  const verify = (await import('@/app/api/otp/verify/route')).POST
  const submit = (await import('@/app/api/forms/submit/route')).POST
  const publicFeatures = (await import('@/app/api/features/public/route')).GET
  const otp = await import('@/lib/otp-code')
  return { email, prisma: prismaMod.prisma, send, verify, submit, publicFeatures, otp }
}
type Loaded = Awaited<ReturnType<typeof load>>

const post = (url: string, body: unknown) =>
  new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const EMAIL = 'visitor@example.com'
const FIELDS = [{ label: 'Name', value: 'Lead' }]
const rows = () => db.rows as Row[]

/** Run the real send + verify routes and return the verify response body. */
async function verifyBody(m: Loaded, email = EMAIL, purpose = 'form-page'): Promise<{ ok?: boolean; proof?: string }> {
  const sent = await m.send(post('/api/otp/send', { email, purpose }))
  expect(sent.status).toBe(200)
  const calls = m.email.sendOtpEmail.mock.calls
  const code = calls[calls.length - 1][1] as string
  const res = await m.verify(post('/api/otp/verify', { email, code, purpose }))
  expect(res.status).toBe(200)
  return res.json()
}

const submitWith = (m: Loaded, extra: Record<string, unknown>, userEmail: unknown = EMAIL) =>
  m.submit(post('/api/forms/submit', { fields: FIELDS, userEmail, source: 'x', ...extra }))

const GENERIC = { status: 403, body: { error: 'Verification required. Please verify your email address and try again.', code: 'VERIFICATION_REQUIRED' } }

async function expectRefused(m: Loaded, res: Response) {
  expect(res.status).toBe(GENERIC.status)
  expect(await res.json()).toEqual(GENERIC.body)
  expect(m.email.sendSubmissionEmail).not.toHaveBeenCalled()
}

describe('/api/otp/verify — proof is additive', () => {
  it('still returns ok: true, now with a proof string next to it', async () => {
    const m = await load(undefined)
    const body = await verifyBody(m)
    expect(body.ok).toBe(true)
    expect(typeof body.proof).toBe('string')
    expect(Object.keys(body).sort()).toEqual(['ok', 'proof'])
    expect(m.otp.readOtpProof(body.proof)).toMatchObject({ tokenId: rows()[0].id, email: EMAIL, purpose: 'form-page' })
  })
})

describe('switch OFF (default) — /api/forms/submit is unchanged', () => {
  it.each([
    ['setting row missing', undefined],
    ['setting stored as "false"', 'false'],
    ['setting holds an unexpected value', 'yes'],
    ['settings table unreadable', 'throw'],
  ])('%s -> a submission with no proof is accepted with the same response as before', async (_n, setting) => {
    const m = await load(setting)
    const res = await submitWith(m, {})
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(m.email.sendSubmissionEmail).toHaveBeenCalledTimes(1)
    expect(m.email.sendSubmissionEmail.mock.calls[0][1]).toBe(EMAIL)
  })

  it('accepts the embedded-form placeholder address with no proof (form without an email field)', async () => {
    const m = await load(undefined)
    const res = await submitWith(m, { submitAction: 'email' }, 'no-reply@standalone')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })

  it('ignores the proof entirely: garbage is accepted, a real one is not consumed, otp_tokens is never touched', async () => {
    const m = await load('false')
    const { proof } = await verifyBody(m)
    m.prisma.otpToken.updateMany.mockClear()
    m.prisma.otpToken.findMany.mockClear()

    for (const p of ['garbage', 12345, { a: 1 }, proof, proof]) {
      const res = await submitWith(m, { proof: p })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: true })
    }
    expect(m.prisma.otpToken.updateMany).not.toHaveBeenCalled()
    expect(m.prisma.otpToken.findMany).not.toHaveBeenCalled()
    expect(rows()[0].proofUsedAt).toBeNull()
  })

  it('keeps the existing missing-field response', async () => {
    const m = await load(undefined)
    const res = await m.submit(post('/api/forms/submit', { fields: FIELDS }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Missing fields or userEmail' })
  })

  it('public flag payload reports false and keeps the slugs list', async () => {
    const m = await load(undefined)
    expect(await (await m.publicFeatures()).json()).toEqual({ slugs: ['coverage-map'], requireEmailCode: false })
  })
})

describe('switch ON — /api/forms/submit needs a valid proof', () => {
  afterEach(() => vi.useRealTimers())

  it('public flag payload reports true', async () => {
    const m = await load('true')
    expect(await (await m.publicFeatures()).json()).toEqual({ slugs: ['coverage-map'], requireEmailCode: true })
  })

  it('refuses a submission with no proof', async () => {
    const m = await load('true')
    await expectRefused(m, await submitWith(m, {}))
  })

  it('refuses the embedded-form placeholder address with no proof', async () => {
    const m = await load('true')
    await expectRefused(m, await submitWith(m, { submitAction: 'email' }, 'no-reply@standalone'))
  })

  it.each([
    ['empty string', ''],
    ['plain text', 'not-a-proof'],
    ['number', 123456],
    ['object', { $ne: null }],
    ['array', ['x']],
    ['null', null],
    ['true', true],
  ])('refuses a malformed proof (%s)', async (_n, bad) => {
    const m = await load('true')
    await verifyBody(m)
    await expectRefused(m, await submitWith(m, { proof: bad }))
  })

  it('refuses a tampered proof (payload swapped to another email, signature kept)', async () => {
    const m = await load('true')
    const { proof } = await verifyBody(m)
    const sig = proof!.split('.')[1]
    const read = m.otp.readOtpProof(proof)!
    const forged = Buffer.from(
      JSON.stringify({ v: 1, t: read.tokenId, e: 'attacker@example.com', p: read.purpose, x: read.expiresAt }),
      'utf8'
    ).toString('base64url')
    await expectRefused(m, await submitWith(m, { proof: `${forged}.${sig}` }, 'attacker@example.com'))
  })

  it('refuses a proof with a changed signature', async () => {
    const m = await load('true')
    const { proof } = await verifyBody(m)
    const [payload, sig] = proof!.split('.')
    await expectRefused(m, await submitWith(m, { proof: `${payload}.${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}` }))
  })

  it('refuses an expired proof', async () => {
    const m = await load('true')
    const { proof } = await verifyBody(m)
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + m.otp.OTP_PROOF_TTL_MS + 1000)
    await expectRefused(m, await submitWith(m, { proof }))
    expect(rows()[0].proofUsedAt).toBeNull()
  })

  it('refuses a proof issued for a different email, and does not consume it', async () => {
    const m = await load('true')
    const { proof } = await verifyBody(m)
    await expectRefused(m, await submitWith(m, { proof }, 'someone-else@example.com'))
    expect(rows()[0].proofUsedAt).toBeNull()
  })

  it('refuses a non-string submitted email even with a real proof', async () => {
    const m = await load('true')
    const { proof } = await verifyBody(m)
    await expectRefused(m, await submitWith(m, { proof }, { $ne: '' }))
  })

  it('refuses a proof issued for a purpose the forms do not use', async () => {
    const m = await load('true')
    const { proof } = await verifyBody(m, EMAIL, 'verification')
    await expectRefused(m, await submitWith(m, { proof }))
    expect(rows()[0].proofUsedAt).toBeNull()
  })

  it('refuses a correctly signed proof whose token was never verified', async () => {
    const m = await load('true')
    const sent = await m.send(post('/api/otp/send', { email: EMAIL, purpose: 'form-page' }))
    expect(sent.status).toBe(200)
    const proof = m.otp.createOtpProof({ tokenId: rows()[0].id, email: EMAIL, purpose: 'form-page' })
    await expectRefused(m, await submitWith(m, { proof }))
  })

  it('refuses a correctly signed proof for a token that no longer exists', async () => {
    const m = await load('true')
    const proof = m.otp.createOtpProof({ tokenId: 'gone', email: EMAIL, purpose: 'form-page' })
    await expectRefused(m, await submitWith(m, { proof }))
  })

  it.each(['form-page', 'cta-form'])('accepts a valid %s proof once, then refuses the same proof again', async (purpose) => {
    const m = await load('true')
    const { proof } = await verifyBody(m, EMAIL, purpose)

    const first = await submitWith(m, { proof })
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ ok: true })
    expect(m.email.sendSubmissionEmail).toHaveBeenCalledTimes(1)
    expect(rows()[0].proofUsedAt).toBeInstanceOf(Date)

    m.email.sendSubmissionEmail.mockClear()
    await expectRefused(m, await submitWith(m, { proof }))
  })

  it('two simultaneous submissions with one proof: exactly one is accepted', async () => {
    const m = await load('true')
    const { proof } = await verifyBody(m)
    const [a, b] = await Promise.all([submitWith(m, { proof }), submitWith(m, { proof })])
    expect([a.status, b.status].sort()).toEqual([200, 403])
    expect(m.email.sendSubmissionEmail).toHaveBeenCalledTimes(1)
  })

  it('matches the submitted email after trimming, exactly as the send route normalises it', async () => {
    const m = await load('true')
    const { proof } = await verifyBody(m)
    const res = await submitWith(m, { proof }, `  ${EMAIL} `)
    expect(res.status).toBe(200)
  })

  it('keeps the existing missing-field response ahead of the proof check', async () => {
    const m = await load('true')
    const res = await m.submit(post('/api/forms/submit', { fields: FIELDS }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Missing fields or userEmail' })
  })
})
