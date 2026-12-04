import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'
import { defaultNavbarConfig, type NavbarConfig } from '@/lib/navbar-config'
import { historySettings } from '@/lib/status-history'

// The route must never touch the real data/navbar-config.json in a test.
const { readMock, writeMock } = vi.hoisted(() => ({ readMock: vi.fn(), writeMock: vi.fn() }))
vi.mock('@/lib/navbar-config-server', () => ({
  readNavbarConfig: readMock,
  writeNavbarConfig: writeMock,
}))

import { GET, PATCH } from '@/app/api/navbar/route'

const URL_ = 'http://localhost/api/navbar'

function patch(body: unknown, role: UserRole | null = UserRole.EDITOR): NextRequest {
  const cookie = role ? `access_token=${generateAccessToken({ userId: 'user-1', email: 'test@example.com', username: 'testuser', role })}` : null
  return new NextRequest(URL_, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  })
}

function written(): Record<string, unknown> {
  expect(writeMock).toHaveBeenCalledTimes(1)
  return writeMock.mock.calls[0][0] as Record<string, unknown>
}

async function refused(body: unknown, field: string): Promise<void> {
  const res = await PATCH(patch(body))
  expect(res.status).toBe(400)
  const json = await res.json()
  expect(json.success).toBe(false)
  expect(JSON.stringify(json)).toContain(field)
  expect(writeMock).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  readMock.mockResolvedValue({ ...defaultNavbarConfig, statusEnabled: true } satisfies NavbarConfig)
  writeMock.mockResolvedValue(undefined)
})

describe('status history settings — defaults keep today\'s behaviour', () => {
  it('a new or older config has the roll-up off, a 5 minute limit and UTC', () => {
    expect(defaultNavbarConfig.statusBlipRollup).toBe(false)
    expect(defaultNavbarConfig.statusBlipMinutes).toBe(5)
    expect(defaultNavbarConfig.statusTimezone).toBe('UTC')
    expect(historySettings(defaultNavbarConfig)).toEqual({ rule: { enabled: false, minutes: 5 }, timezone: 'UTC' })
  })

  it('leaves the saved values alone when the fields are not sent', async () => {
    readMock.mockResolvedValue({ ...defaultNavbarConfig, statusBlipRollup: true, statusBlipMinutes: 10, statusTimezone: 'Africa/Johannesburg' })
    expect((await PATCH(patch({ statusStyle: 'pill' }))).status).toBe(200)
    expect(written()).toMatchObject({ statusBlipRollup: true, statusBlipMinutes: 10, statusTimezone: 'Africa/Johannesburg', statusStyle: 'pill' })
  })

  it('sends the three settings to the editor', async () => {
    readMock.mockResolvedValue({ ...defaultNavbarConfig, statusBlipRollup: true, statusBlipMinutes: 2, statusTimezone: 'Europe/London' })
    const json = await (await GET(new NextRequest(URL_))).json()
    expect(json.data).toMatchObject({ statusBlipRollup: true, statusBlipMinutes: 2, statusTimezone: 'Europe/London' })
  })
})

describe('PATCH /api/navbar — status history settings', () => {
  it('needs an editor', async () => {
    expect((await PATCH(patch({ statusBlipRollup: true }, null))).status).toBe(401)
    expect((await PATCH(patch({ statusBlipRollup: true }, UserRole.VIEWER))).status).toBe(403)
    expect(writeMock).not.toHaveBeenCalled()
  })

  it('saves the roll-up switch, the limit and the timezone', async () => {
    const res = await PATCH(patch({ statusBlipRollup: true, statusBlipMinutes: 15, statusTimezone: 'Africa/Johannesburg' }))
    expect(res.status).toBe(200)
    expect(written()).toMatchObject({ statusBlipRollup: true, statusBlipMinutes: 15, statusTimezone: 'Africa/Johannesburg' })
  })

  it.each([2, 5, 10, 15])('accepts a limit of %i minutes', async (minutes) => {
    expect((await PATCH(patch({ statusBlipMinutes: minutes }))).status).toBe(200)
    expect(written().statusBlipMinutes).toBe(minutes)
  })

  it.each([3, 0, 1, 4, 20, -5, 5.5, '10', null, [5], true])('refuses a limit of %j', async (minutes) => {
    await refused({ statusBlipMinutes: minutes }, 'statusBlipMinutes')
  })

  it.each(['yes', 1, 0, 'true', null, {}])('refuses %j for the roll-up switch', async (value) => {
    await refused({ statusBlipRollup: value }, 'statusBlipRollup')
  })

  it.each(['UTC', 'Africa/Johannesburg', 'America/Argentina/Buenos_Aires', 'Asia/Kolkata', 'Australia/Sydney'])('accepts the timezone %s', async (zone) => {
    expect((await PATCH(patch({ statusTimezone: zone }))).status).toBe(200)
    expect(written().statusTimezone).toBe(zone)
  })

  it.each(['Mars/Phobos', 'Africa/Johanesburg', '', ' ', 'GMT+2', '+02:00', 'Europe/London; rm -rf', '<script>', 'x'.repeat(100), 42, null, ['UTC']])('refuses the timezone %j', async (zone) => {
    await refused({ statusTimezone: zone }, 'statusTimezone')
  })

  it('one wrong value refuses the whole save: nothing else is written either', async () => {
    await refused({ statusStyle: 'pill', statusBlipRollup: true, statusBlipMinutes: 3 }, 'statusBlipMinutes')
  })

  it('a wrong value already in the file does not block other saves, and is read as off / UTC', async () => {
    const broken = { ...defaultNavbarConfig, statusBlipRollup: 'on', statusBlipMinutes: 7, statusTimezone: 'Nowhere/Land' } as unknown as NavbarConfig
    readMock.mockResolvedValue(broken)
    expect(historySettings(broken)).toEqual({ rule: { enabled: false, minutes: 5 }, timezone: 'UTC' })
    // The editor posts back exactly what it loaded, plus the field that was edited.
    expect((await PATCH(patch({ ...broken, statusStyle: 'icon' }))).status).toBe(200)
    expect(written().statusStyle).toBe('icon')
    writeMock.mockClear()
    // Changing the wrong value to another wrong one is still refused.
    await refused({ ...broken, statusTimezone: 'Still/Wrong' }, 'statusTimezone')
  })

  it('a wrong stored value that is sent back unchanged is saved as the default, not written again', async () => {
    const broken = { ...defaultNavbarConfig, statusBlipRollup: 'on', statusBlipMinutes: 7, statusTimezone: 'Nowhere/Land' } as unknown as NavbarConfig
    readMock.mockResolvedValue(broken)
    expect((await PATCH(patch({ ...broken, statusStyle: 'icon' }))).status).toBe(200)
    expect(written()).toMatchObject({ statusBlipRollup: false, statusBlipMinutes: 5, statusTimezone: 'UTC', statusStyle: 'icon' })
  })

  it('each wrong stored value is put right on its own, and a new valid value sent with it is kept', async () => {
    const broken = { ...defaultNavbarConfig, statusBlipRollup: true, statusBlipMinutes: 10, statusTimezone: 'Nowhere/Land' } as unknown as NavbarConfig
    readMock.mockResolvedValue(broken)
    expect((await PATCH(patch({ ...broken, statusBlipMinutes: 15 }))).status).toBe(200)
    expect(written()).toMatchObject({ statusBlipRollup: true, statusBlipMinutes: 15, statusTimezone: 'UTC' })
  })

  it('a wrong stored value is left as it is when the field is not sent', async () => {
    const broken = { ...defaultNavbarConfig, statusBlipMinutes: 7, statusTimezone: 'Nowhere/Land' } as unknown as NavbarConfig
    readMock.mockResolvedValue(broken)
    expect((await PATCH(patch({ statusStyle: 'pill' }))).status).toBe(200)
    expect(written()).toMatchObject({ statusBlipMinutes: 7, statusTimezone: 'Nowhere/Land', statusStyle: 'pill' })
  })

  it('valid stored values sent back unchanged are written exactly as they were', async () => {
    const saved = { ...defaultNavbarConfig, statusBlipRollup: true, statusBlipMinutes: 2, statusTimezone: 'Europe/London' } satisfies NavbarConfig
    readMock.mockResolvedValue(saved)
    expect((await PATCH(patch({ ...saved, statusStyle: 'icon' }))).status).toBe(200)
    const { updatedAt: _updatedAt, ...rest } = written()
    const { updatedAt: _before, ...expected } = { ...saved, statusStyle: 'icon' } as Record<string, unknown>
    expect(rest).toEqual(expected)
  })
})
