import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'

// Mock prisma before importing the routes. Every method is a vi.fn() so a test can prove that a
// rejected (401/403) request never touched the database.
vi.mock('@/lib/prisma', () => ({
  default: {
    systemSettings: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
  },
}))

// The test-send route must never open a real SMTP connection.
const { verifyMock, sendMailMock, createTransportMock } = vi.hoisted(() => {
  const verifyMock = vi.fn()
  const sendMailMock = vi.fn()
  const createTransportMock = vi.fn(() => ({ verify: verifyMock, sendMail: sendMailMock }))
  return { verifyMock, sendMailMock, createTransportMock }
})
vi.mock('nodemailer', () => ({ default: { createTransport: createTransportMock } }))
vi.mock('@/lib/email/assets', () => ({
  resolveEmailLogo: () => ({ src: '', attachment: null }),
}))

import { GET as emailGET, POST as emailPOST } from '@/app/api/settings/email/route'
import { POST as emailTestPOST } from '@/app/api/settings/email/test/route'
import prisma from '@/lib/prisma'

type Fn = ReturnType<typeof vi.fn>
const db = prisma as unknown as { systemSettings: Record<'findMany' | 'findUnique' | 'upsert', Fn> }

const LOWER_ROLES: UserRole[] = [UserRole.PUBLISHER, UserRole.EDITOR, UserRole.VIEWER]

const SMTP_KEYS = {
  smtp_host: 'smtp.example.com',
  smtp_port: '587',
  smtp_user: 'mailer@example.com',
  smtp_pass: 'app-password',
  smtp_from: 'noreply@example.com',
  smtp_secure: 'false',
  admin_email: 'owner@example.com',
  seo_alert_email: 'dev@example.com',
  forms_require_email_code: 'true',
}

function cookieFor(role: UserRole): string {
  const token = generateAccessToken({
    userId: 'user-1',
    email: 'test@example.com',
    username: 'testuser',
    role,
  })
  return `access_token=${token}`
}

function post(url: string, body: unknown, role?: UserRole): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(role ? { cookie: cookieFor(role) } : {}),
    },
    body: JSON.stringify(body),
  })
}

function expectDbUntouched() {
  for (const fn of Object.values(db.systemSettings)) expect(fn).not.toHaveBeenCalled()
}

const SAVE_URL = 'http://localhost/api/settings/email'
const TEST_URL = 'http://localhost/api/settings/email/test'

beforeEach(() => {
  vi.clearAllMocks()
  db.systemSettings.findMany.mockResolvedValue([])
  db.systemSettings.findUnique.mockResolvedValue(null)
  db.systemSettings.upsert.mockResolvedValue({})
  verifyMock.mockResolvedValue(true)
  sendMailMock.mockResolvedValue({})
})

describe('POST /api/settings/email (save)', () => {
  it('SUPER_ADMIN still saves every existing key and the appearance', async () => {
    const res = await emailPOST(
      post(SAVE_URL, { ...SMTP_KEYS, emailAppearance: { footerText: 'Bye' } }, UserRole.SUPER_ADMIN)
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })

    const written = Object.fromEntries(
      db.systemSettings.upsert.mock.calls.map(([arg]) => [arg.where.key, arg.update.value])
    )
    for (const [key, value] of Object.entries(SMTP_KEYS)) expect(written[key]).toBe(value)
    // 9 keys + 1 appearance row
    expect(db.systemSettings.upsert).toHaveBeenCalledTimes(Object.keys(SMTP_KEYS).length + 1)
  })

  it('SUPER_ADMIN: the masked password placeholder is still skipped', async () => {
    const res = await emailPOST(
      post(SAVE_URL, { smtp_host: 'smtp.example.com', smtp_pass: '••••••••' }, UserRole.SUPER_ADMIN)
    )
    expect(res.status).toBe(200)
    const keys = db.systemSettings.upsert.mock.calls.map(([arg]) => arg.where.key)
    expect(keys).toEqual(['smtp_host'])
  })

  it.each(LOWER_ROLES)('%s gets 403 and nothing is written', async (role) => {
    const res = await emailPOST(
      post(SAVE_URL, { ...SMTP_KEYS, emailAppearance: { footerText: 'Bye' } }, role)
    )
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Insufficient permissions' },
    })
    expectDbUntouched()
  })

  it('unauthenticated stays 401 and nothing is written', async () => {
    const res = await emailPOST(post(SAVE_URL, SMTP_KEYS))
    expect(res.status).toBe(401)
    expect((await res.json()).error.code).toBe('UNAUTHORIZED')
    expectDbUntouched()
  })
})

describe('GET /api/settings/email (unchanged: any signed-in role, password masked)', () => {
  it.each([UserRole.SUPER_ADMIN, ...LOWER_ROLES])('%s can load the tab; password is masked', async (role) => {
    db.systemSettings.findMany.mockResolvedValue([
      { key: 'smtp_host', value: 'smtp.example.com' },
      { key: 'smtp_pass', value: 'app-password' },
    ])
    const res = await emailGET(
      new NextRequest(SAVE_URL, { headers: { cookie: cookieFor(role) } })
    )
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.settings.smtp_host).toBe('smtp.example.com')
    expect(data.settings.smtp_pass).toBe('••••••••')
    expect(JSON.stringify(data)).not.toContain('app-password')
  })

  it('unauthenticated stays 401', async () => {
    const res = await emailGET(new NextRequest(SAVE_URL))
    expect(res.status).toBe(401)
  })
})

describe('POST /api/settings/email/test (send test email)', () => {
  const body = { ...SMTP_KEYS, smtp_pass: '••••••••' }

  it('SUPER_ADMIN still sends the test using the stored password', async () => {
    db.systemSettings.findUnique.mockImplementation(async ({ where }: { where: { key: string } }) =>
      where.key === 'smtp_pass' ? { key: 'smtp_pass', value: 'stored-pass' } : null
    )
    const res = await emailTestPOST(post(TEST_URL, body, UserRole.SUPER_ADMIN))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(createTransportMock).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.example.com',
        auth: { user: 'mailer@example.com', pass: 'stored-pass' },
      })
    )
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({ to: 'owner@example.com' }))
  })

  it.each(LOWER_ROLES)('%s gets 403; no stored password read, nothing sent', async (role) => {
    const res = await emailTestPOST(post(TEST_URL, body, role))
    expect(res.status).toBe(403)
    expect((await res.json()).error).toEqual({ code: 'FORBIDDEN', message: 'Insufficient permissions' })
    expectDbUntouched()
    expect(createTransportMock).not.toHaveBeenCalled()
    expect(sendMailMock).not.toHaveBeenCalled()
  })

  it('unauthenticated stays 401; nothing sent', async () => {
    const res = await emailTestPOST(post(TEST_URL, body))
    expect(res.status).toBe(401)
    expectDbUntouched()
    expect(createTransportMock).not.toHaveBeenCalled()
  })
})
