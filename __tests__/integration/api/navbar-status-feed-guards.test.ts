import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'
import { defaultNavbarConfig, type NavbarConfig } from '@/lib/navbar-config'

// The route must never touch the real data/navbar-config.json in a test.
const { readMock, writeMock } = vi.hoisted(() => ({ readMock: vi.fn(), writeMock: vi.fn() }))
vi.mock('@/lib/navbar-config-server', () => ({
  readNavbarConfig: readMock,
  writeNavbarConfig: writeMock,
}))

import { GET, PATCH } from '@/app/api/navbar/route'

const URL_ = 'http://localhost/api/navbar'
const STORED_FEED = 'https://status.example.com/api/public/status'
const NEW_FEED = 'https://monitor.example.org/status.json'

function stored(): NavbarConfig {
  return { ...defaultNavbarConfig, statusEnabled: true, statusStyle: 'tag', statusFeedUrl: STORED_FEED }
}

function cookieFor(role: UserRole): string {
  const token = generateAccessToken({ userId: 'user-1', email: 'test@example.com', username: 'testuser', role })
  return `access_token=${token}`
}

function get(role?: UserRole): NextRequest {
  return new NextRequest(URL_, { headers: role ? { cookie: cookieFor(role) } : {} })
}

function patch(body: unknown, role?: UserRole): NextRequest {
  return new NextRequest(URL_, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(role ? { cookie: cookieFor(role) } : {}) },
    body: JSON.stringify(body),
  })
}

function written(): Record<string, unknown> {
  expect(writeMock).toHaveBeenCalledTimes(1)
  return writeMock.mock.calls[0][0] as Record<string, unknown>
}

beforeEach(() => {
  vi.clearAllMocks()
  readMock.mockResolvedValue(stored())
  writeMock.mockResolvedValue(undefined)
})

describe('GET /api/navbar — status feed address visibility', () => {
  it('is blank for an anonymous visitor', async () => {
    const json = await (await GET(get())).json()
    expect(json.data.statusFeedUrl).toBe('')
    expect(JSON.stringify(json)).not.toContain('status.example.com')
    expect(json.data.statusEnabled).toBe(true)
  })

  it('is blank for a VIEWER', async () => {
    const json = await (await GET(get(UserRole.VIEWER))).json()
    expect(json.data.statusFeedUrl).toBe('')
  })

  it.each([UserRole.EDITOR, UserRole.PUBLISHER, UserRole.SUPER_ADMIN])('is returned to %s', async (role) => {
    const json = await (await GET(get(role))).json()
    expect(json.data.statusFeedUrl).toBe(STORED_FEED)
  })
})

describe('PATCH /api/navbar — status feed address', () => {
  it('untouched blank value from an EDITOR saves the rest and keeps the stored address', async () => {
    // What the editor posts after loading with an expired session: blanked address, not touched.
    const res = await PATCH(patch({ ...stored(), statusFeedUrl: '', logoAlt: 'New alt', statusStyle: 'pill', statusFeedUrlTouched: false }, UserRole.EDITOR))
    expect(res.status).toBe(200)
    const saved = written()
    expect(saved.statusFeedUrl).toBe(STORED_FEED)
    expect(saved.logoAlt).toBe('New alt')
    expect(saved.statusStyle).toBe('pill')
  })

  it('untouched blank value from a SUPER_ADMIN does not wipe the stored address', async () => {
    const res = await PATCH(patch({ ...stored(), statusFeedUrl: '' }, UserRole.SUPER_ADMIN))
    expect(res.status).toBe(200)
    expect(written().statusFeedUrl).toBe(STORED_FEED)
  })

  it('a different value without the touched flag is ignored, even from an EDITOR', async () => {
    const res = await PATCH(patch({ statusFeedUrl: NEW_FEED }, UserRole.EDITOR))
    expect(res.status).toBe(200)
    expect(written().statusFeedUrl).toBe(STORED_FEED)
  })

  it.each([UserRole.EDITOR, UserRole.PUBLISHER])('touched by %s is refused with 403 and nothing is written', async (role) => {
    const res = await PATCH(patch({ statusFeedUrl: NEW_FEED, statusFeedUrlTouched: true, logoAlt: 'New alt' }, role))
    expect(res.status).toBe(403)
    expect((await res.json()).error.message).toBe('Only a Super Admin can change the status feed address.')
    expect(writeMock).not.toHaveBeenCalled()
  })

  it('touched by a SUPER_ADMIN with a valid https address saves it', async () => {
    const res = await PATCH(patch({ statusFeedUrl: `  ${NEW_FEED} `, statusFeedUrlTouched: true }, UserRole.SUPER_ADMIN))
    expect(res.status).toBe(200)
    expect(written().statusFeedUrl).toBe(NEW_FEED)
  })

  it('touched by a SUPER_ADMIN with a blank value clears it', async () => {
    const res = await PATCH(patch({ statusFeedUrl: '', statusFeedUrlTouched: true }, UserRole.SUPER_ADMIN))
    expect(res.status).toBe(200)
    expect(written().statusFeedUrl).toBe('')
  })

  it.each([
    'http://status.example.com/feed',
    'https://localhost/feed',
    'https://169.254.169.254/latest/meta-data',
    'https://192.168.1.10/feed',
    'https://status.example.com:8443/feed',
    'not a url',
  ])('touched by a SUPER_ADMIN with %s is refused with 400 and nothing is written', async (bad) => {
    const res = await PATCH(patch({ statusFeedUrl: bad, statusFeedUrlTouched: true }, UserRole.SUPER_ADMIN))
    expect(res.status).toBe(400)
    expect(writeMock).not.toHaveBeenCalled()
  })

  it('never writes the touched flag to the config', async () => {
    await PATCH(patch({ statusFeedUrl: NEW_FEED, statusFeedUrlTouched: true }, UserRole.SUPER_ADMIN))
    expect(Object.keys(written())).not.toContain('statusFeedUrlTouched')
  })

  it('anonymous and VIEWER cannot save at all', async () => {
    expect((await PATCH(patch({ statusEnabled: false }))).status).toBe(401)
    expect((await PATCH(patch({ statusEnabled: false }, UserRole.VIEWER))).status).toBe(403)
    expect(writeMock).not.toHaveBeenCalled()
  })
})

describe('PATCH /api/navbar — extra status services', () => {
  it('an EDITOR can set them, and they are stored cleaned, de-duplicated and capped', async () => {
    const res = await PATCH(patch({ statusExtraServices: [' Voice ', 'voice', '', 'General', 7, 'x'.repeat(60), ...Array.from({ length: 20 }, (_, i) => `Extra ${i}`)] }, UserRole.EDITOR))
    expect(res.status).toBe(200)
    const saved = written().statusExtraServices as string[]
    expect(saved.slice(0, 3)).toEqual(['Voice', 'x'.repeat(40), 'Extra 0'])
    expect(saved).toHaveLength(8)
  })

  it('accepts text with one per line or comma separated, and anything unreadable becomes an empty list', async () => {
    await PATCH(patch({ statusExtraServices: 'Voice\nHosting, Email' }, UserRole.EDITOR))
    expect(written().statusExtraServices).toEqual(['Voice', 'Hosting', 'Email'])
    writeMock.mockClear()
    await PATCH(patch({ statusExtraServices: { a: 1 } }, UserRole.EDITOR))
    expect(written().statusExtraServices).toEqual([])
  })

  it('is left alone when the save does not mention it', async () => {
    readMock.mockResolvedValue({ ...stored(), statusExtraServices: ['Voice'] })
    await PATCH(patch({ statusEnabled: true }, UserRole.EDITOR))
    expect(written().statusExtraServices).toEqual(['Voice'])
  })
})

describe('PATCH /api/navbar — website notice settings', () => {
  const SWITCHES = ['noticeShowOutages', 'noticeShowMaintenanceInProgress', 'noticeShowMaintenanceUpcoming'] as const

  it('an EDITOR can switch each kind on and choose the style', async () => {
    const res = await PATCH(patch({ noticeShowOutages: true, noticeShowMaintenanceInProgress: true, noticeShowMaintenanceUpcoming: false, noticeStyle: 'popup' }, UserRole.EDITOR))
    expect(res.status).toBe(200)
    expect(written()).toMatchObject({ noticeShowOutages: true, noticeShowMaintenanceInProgress: true, noticeShowMaintenanceUpcoming: false, noticeStyle: 'popup' })
  })

  it.each(SWITCHES.flatMap((key) => ['yes', 1, 'true', null, {}].map((bad) => [key, bad] as const)))(
    '%s = %j is refused with 400 and nothing is written',
    async (key, bad) => {
      const res = await PATCH(patch({ [key]: bad }, UserRole.EDITOR))
      expect(res.status).toBe(400)
      expect((await res.json()).error.field).toBe(key)
      expect(writeMock).not.toHaveBeenCalled()
    },
  )

  it.each(['banner', 'Bar', 'modal', '', 7, null, ['bar']])('noticeStyle = %j is refused with 400 and nothing is written', async (bad) => {
    const res = await PATCH(patch({ noticeStyle: bad }, UserRole.EDITOR))
    expect(res.status).toBe(400)
    expect((await res.json()).error.field).toBe('noticeStyle')
    expect(writeMock).not.toHaveBeenCalled()
  })

  it('are left alone when the save does not mention them', async () => {
    readMock.mockResolvedValue({ ...stored(), noticeShowOutages: true, noticeStyle: 'popup' })
    await PATCH(patch({ statusEnabled: true }, UserRole.EDITOR))
    expect(written()).toMatchObject({ noticeShowOutages: true, noticeStyle: 'popup' })
  })

  it('anonymous and VIEWER cannot change them', async () => {
    expect((await PATCH(patch({ noticeShowOutages: true }))).status).toBe(401)
    expect((await PATCH(patch({ noticeShowOutages: true }, UserRole.VIEWER))).status).toBe(403)
    expect(writeMock).not.toHaveBeenCalled()
  })
})

describe('PATCH /api/navbar — how long visitors see resolved notices', () => {
  it('saves a whole number of days from 1 to 30', async () => {
    const res = await PATCH(patch({ statusPublicHistoryDays: 14 }, UserRole.SUPER_ADMIN))
    expect(res.status).toBe(200)
    expect(written().statusPublicHistoryDays).toBe(14)
  })

  it.each([[0, 1], [-10, 1], [31, 30], [365, 30], [100000, 30], ['21', 21], [7.9, 7], ['a lot', 30], [null, 30]])('stores %j as %j', async (sent, saved) => {
    await PATCH(patch({ statusPublicHistoryDays: sent }, UserRole.SUPER_ADMIN))
    expect(written().statusPublicHistoryDays).toBe(saved)
  })

  it('leaves the saved value alone when the field is not sent, and defaults to 30', async () => {
    readMock.mockResolvedValue({ ...stored(), statusPublicHistoryDays: 10 })
    await PATCH(patch({ statusStyle: 'pill' }, UserRole.SUPER_ADMIN))
    expect(written().statusPublicHistoryDays).toBe(10)
    expect(defaultNavbarConfig.statusPublicHistoryDays).toBe(30)
  })
})

describe('PATCH /api/navbar — whether visitors see past incidents at all', () => {
  it('is off by default and saves a real true or false', async () => {
    expect(defaultNavbarConfig.statusPublicHistoryEnabled).toBe(false)
    expect((await PATCH(patch({ statusPublicHistoryEnabled: true }, UserRole.EDITOR))).status).toBe(200)
    expect(written().statusPublicHistoryEnabled).toBe(true)
  })

  it('switching it off keeps the saved number of days for when it is switched on again', async () => {
    readMock.mockResolvedValue({ ...stored(), statusPublicHistoryEnabled: true, statusPublicHistoryDays: 10 })
    expect((await PATCH(patch({ statusPublicHistoryEnabled: false }, UserRole.EDITOR))).status).toBe(200)
    expect([written().statusPublicHistoryEnabled, written().statusPublicHistoryDays]).toEqual([false, 10])
  })

  it.each(['true', 'on', 1, 0, null, {}, []])('refuses %j: nothing is saved', async (sent) => {
    const res = await PATCH(patch({ statusPublicHistoryEnabled: sent }, UserRole.SUPER_ADMIN))
    expect(res.status).toBe(400)
    expect((await res.json()).error.field).toBe('statusPublicHistoryEnabled')
    expect(writeMock).not.toHaveBeenCalled()
  })

  it('leaves the saved value alone when the field is not sent', async () => {
    readMock.mockResolvedValue({ ...stored(), statusPublicHistoryEnabled: true })
    await PATCH(patch({ statusStyle: 'pill' }, UserRole.SUPER_ADMIN))
    expect(written().statusPublicHistoryEnabled).toBe(true)
  })

  it('a wrong value already in the file does not block a save, and is put right (off)', async () => {
    readMock.mockResolvedValue({ ...stored(), statusPublicHistoryEnabled: 'yes' })
    const res = await PATCH(patch({ statusPublicHistoryEnabled: 'yes', statusStyle: 'pill' }, UserRole.SUPER_ADMIN))
    expect(res.status).toBe(200)
    expect([written().statusPublicHistoryEnabled, written().statusStyle]).toEqual([false, 'pill'])
  })

  it('needs a signed-in editor', async () => {
    expect((await PATCH(patch({ statusPublicHistoryEnabled: true }))).status).toBe(401)
    expect((await PATCH(patch({ statusPublicHistoryEnabled: true }, UserRole.VIEWER))).status).toBe(403)
    expect(writeMock).not.toHaveBeenCalled()
  })
})
