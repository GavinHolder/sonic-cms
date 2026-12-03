import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { UserRole } from '@prisma/client'
import { generateAccessToken } from '@/lib/auth'

// ── Fakes: no database and no Telegram ───────────────────────────────────────
const db = vi.hoisted(() => ({ rows: new Map<string, string>() }))
vi.mock('@/lib/prisma', () => ({
  default: {
    systemSettings: {
      findMany: vi.fn(async ({ where }: { where: { key: { in: string[] } } }) =>
        where.key.in.filter((key) => db.rows.has(key)).map((key) => ({ key, value: db.rows.get(key) as string }))),
      upsert: vi.fn(async ({ where, create }: { where: { key: string }; create: { value: string } }) => { db.rows.set(where.key, create.value) }),
      deleteMany: vi.fn(async ({ where }: { where: { key: { in: string[] } } }) => { where.key.in.forEach((key) => db.rows.delete(key)) }),
    },
    siteConfig: { findUnique: vi.fn(async () => ({ companyName: 'Example ISP' })) },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
}))

const plugin = vi.hoisted(() => ({ enabled: true, config: {} as Record<string, unknown> }))
vi.mock('@/lib/plugins/registry', () => ({
  getPlugin: vi.fn(async () => ({ slug: 'telegram-status-bot', enabled: plugin.enabled, config: plugin.config })),
  updatePluginConfig: vi.fn(async (_slug: string, config: Record<string, unknown>) => { plugin.config = { ...plugin.config, ...config } }),
}))

const telegram = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; args: unknown[] }>,
  botId: 42,
  fail: {} as Record<string, { code: number; message: string } | undefined>,
}))
vi.mock('@/lib/telegram/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/telegram/client')>()
  const record = <T,>(method: string, result: () => T) => vi.fn(async (...args: unknown[]) => {
    telegram.calls.push({ method, args })
    const failure = telegram.fail[method]
    if (failure) throw new real.TelegramError('api', failure.message, failure.code)
    return result()
  })
  return {
    ...real,
    getMe: record('getMe', () => ({ id: telegram.botId, name: 'Example Status', username: 'example_status_bot' })),
    setWebhook: record('setWebhook', () => undefined),
    deleteWebhook: record('deleteWebhook', () => undefined),
    setMyCommands: record('setMyCommands', () => undefined),
    sendMessage: record('sendMessage', () => undefined),
    getWebhookInfo: record('getWebhookInfo', () => ({ url: 'https://www.example.com/api/plugins/telegram-status-bot/webhook', pendingUpdates: 0, lastErrorAt: null, lastError: null })),
  }
})

const audit = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }))
vi.mock('@/lib/audit-log', () => ({
  auditLog: vi.fn(async (_request: unknown, _user: unknown, entry: Record<string, unknown>) => { audit.calls.push(entry) }),
}))

import { GET as statusGET } from '@/app/api/plugins/telegram-status-bot/status/route'
import { POST as setupPOST, PATCH as setupPATCH, DELETE as setupDELETE } from '@/app/api/plugins/telegram-status-bot/setup/route'
import { POST as linksPOST, DELETE as linksDELETE } from '@/app/api/plugins/telegram-status-bot/links/route'
import { POST as testPOST } from '@/app/api/plugins/telegram-status-bot/test/route'
import { SECRET_KEY, STATE_KEY, TOKEN_KEY, loadBot, parseBotState } from '@/lib/telegram/store'
import { webhookAddress } from '@/lib/telegram/setup'
import { hashLinkCode } from '@/lib/telegram/link-codes'

const TOKEN = '123456789:AAExampleExampleExampleExampleExample'
const BASE = 'http://0.0.0.0:3000/api/plugins/telegram-status-bot' // what the app sees behind the proxy
const WEBHOOK = 'https://www.example.com/api/plugins/telegram-status-bot/webhook'
const PUBLIC_HEADERS = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'www.example.com' }

function req(method: string, path: string, role?: UserRole, body?: unknown, headers: Record<string, string> = PUBLIC_HEADERS): NextRequest {
  const cookie = role ? { cookie: `access_token=${generateAccessToken({ userId: 'user-1', email: 'test@example.com', username: 'testadmin', role })}` } : {}
  return new NextRequest(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers, ...cookie },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  })
}

const admin = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => req(method, path, UserRole.SUPER_ADMIN, body, headers)
const connectBody = (overrides: Record<string, unknown> = {}) => ({ action: 'connect', token: TOKEN, timezone: 'Africa/Johannesburg', webhookUrl: WEBHOOK, ...overrides })
const connect = () => setupPOST(admin('POST', '/setup', connectBody()))
const called = (method: string) => telegram.calls.filter((c) => c.method === method)

/** Link one chat directly in the stored state. */
function addLinks(...chatIds: number[]) {
  const state = parseBotState(db.rows.get(STATE_KEY))
  if (!state) throw new Error('no bot connected')
  db.rows.set(STATE_KEY, JSON.stringify({ ...state, links: chatIds.map((chatId) => ({ chatId, name: `Person ${chatId}`, username: null, linkedAt: '2026-12-03T10:00:00.000Z', linkedBy: 'testadmin' })) }))
}

const ROUTES: Array<{ name: string; call: (role?: UserRole) => Promise<Response> }> = [
  { name: 'GET status', call: (role) => statusGET(req('GET', '/status?health=1', role)) },
  { name: 'POST setup (check)', call: (role) => setupPOST(req('POST', '/setup', role, { action: 'check', token: TOKEN })) },
  { name: 'POST setup (connect)', call: (role) => setupPOST(req('POST', '/setup', role, connectBody())) },
  { name: 'PATCH setup (timezone)', call: (role) => setupPATCH(req('PATCH', '/setup', role, { timezone: 'UTC' })) },
  { name: 'DELETE setup (disconnect)', call: (role) => setupDELETE(req('DELETE', '/setup', role)) },
  { name: 'POST links (new code)', call: (role) => linksPOST(req('POST', '/links', role)) },
  { name: 'DELETE links (remove)', call: (role) => linksDELETE(req('DELETE', '/links', role, { chatId: 5001 })) },
  { name: 'POST test', call: (role) => testPOST(req('POST', '/test', role)) },
]

beforeEach(() => {
  process.env.GSC_ENCRYPTION_KEY = 'ab'.repeat(32)
  db.rows.clear()
  plugin.enabled = true
  plugin.config = {}
  telegram.calls = []
  telegram.botId = 42
  telegram.fail = {}
  audit.calls = []
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

describe('telegram bot admin routes: who may call them', () => {
  it.each(ROUTES)('$name: anonymous 401, EDITOR and PUBLISHER 403, nothing done', async ({ call }) => {
    await connect()
    addLinks(5001)
    const before = new Map(db.rows)
    telegram.calls = []
    audit.calls = []

    expect((await call(undefined)).status).toBe(401)
    for (const role of [UserRole.VIEWER, UserRole.EDITOR, UserRole.PUBLISHER]) {
      const res = await call(role)
      expect(res.status, role).toBe(403)
      const text = await res.text()
      expect(text).not.toContain('example_status_bot')
      expect(text).not.toContain('5001')
    }
    expect(telegram.calls).toEqual([])
    expect(audit.calls).toEqual([])
    expect(new Map(db.rows)).toEqual(before)
  })

  it.each(ROUTES)('$name: no answer ever contains the token or the webhook secret', async ({ call }) => {
    await connect()
    addLinks(5001)
    const secret = (await loadBot())?.secret ?? 'missing'
    const res = await call(UserRole.SUPER_ADMIN)
    const text = await res.text()
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain(TOKEN.split(':')[1])
    expect(text).not.toContain(secret)
  })
})

describe('setup: check and connect', () => {
  it('check asks Telegram who the token belongs to and stores nothing', async () => {
    const res = await setupPOST(admin('POST', '/setup', { action: 'check', token: TOKEN }))
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({ name: 'Example Status', username: 'example_status_bot' })
    expect(called('getMe')).toHaveLength(1)
    expect(db.rows.size).toBe(0)
  })

  it('refuses a value that is not token-shaped without calling Telegram', async () => {
    for (const token of ['', 'hello', `${TOKEN}/../getUpdates`, 12345, null]) {
      const res = await setupPOST(admin('POST', '/setup', { action: 'check', token }))
      expect(res.status).toBe(400)
      expect((await res.json()).error.field).toBe('token')
    }
    expect(telegram.calls).toEqual([])
  })

  it('reports a token Telegram rejects in plain words', async () => {
    telegram.fail.getMe = { code: 401, message: 'Unauthorized' }
    const res = await setupPOST(admin('POST', '/setup', { action: 'check', token: TOKEN }))
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toMatch(/did not accept this token/)
  })

  it('connect registers the webhook with a fresh secret and stores token and secret encrypted', async () => {
    const res = await connect()
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({ name: 'Example Status', username: 'example_status_bot' })

    const [, url, secret] = called('setWebhook')[0].args as [string, string, string]
    expect(url).toBe(WEBHOOK)
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43,}$/) // 32 random bytes, URL-safe
    expect(called('setMyCommands')[0].args[1]).toEqual(expect.arrayContaining([expect.objectContaining({ command: 'status' }), expect.objectContaining({ command: 'new' }), expect.objectContaining({ command: 'cancel' }), expect.objectContaining({ command: 'help' })]))

    // Stored values: encrypted, never plain.
    const stored = [...db.rows.values()].join('\n')
    expect(stored).not.toContain(TOKEN)
    expect(stored).not.toContain(secret)
    expect(db.rows.get(TOKEN_KEY)).toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/)
    expect(db.rows.get(SECRET_KEY)).toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/)
    const bot = await loadBot()
    expect(bot).toMatchObject({ token: TOKEN, secret, state: { botId: 42, botUsername: 'example_status_bot', webhookUrl: WEBHOOK, timezone: 'Africa/Johannesburg', links: [], codes: [] } })

    // Plugin.config (readable by any signed-in role) gets the "configured" hint and nothing else.
    expect(plugin.config).toEqual({ configured: true })
    expect(audit.calls).toEqual([expect.objectContaining({ action: 'connect', resource: 'telegram-status-bot' })])
    expect(JSON.stringify(audit.calls)).not.toContain(TOKEN)
  })

  it('a second connect gets a different secret', async () => {
    await connect()
    await connect()
    const secrets = called('setWebhook').map((c) => c.args[2])
    expect(secrets[0]).not.toBe(secrets[1])
    expect((await loadBot())?.secret).toBe(secrets[1])
  })

  it('refuses to save anything when encryption is not configured, and says why', async () => {
    delete process.env.GSC_ENCRYPTION_KEY
    for (const body of [{ action: 'check', token: TOKEN }, connectBody()]) {
      const res = await setupPOST(admin('POST', '/setup', body))
      expect(res.status).toBe(409)
      expect((await res.json()).error.message).toMatch(/no encryption key/)
    }
    expect(db.rows.size).toBe(0)
    expect(telegram.calls).toEqual([])
    const status = await (await statusGET(admin('GET', '/status'))).json()
    expect(status.data).toMatchObject({ encryptionConfigured: false, configured: false })
  })

  it('refuses a site address Telegram cannot reach: http, localhost, IP addresses', async () => {
    const cases: Array<Record<string, string>> = [
      { 'x-forwarded-proto': 'http', 'x-forwarded-host': 'www.example.com' },
      { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'localhost:3000' },
      { 'x-forwarded-proto': 'https', 'x-forwarded-host': '192.168.1.10' },
      { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'intranet' },
      { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'cms.local' },
      { host: 'localhost:3000' },
      {},
    ]
    for (const headers of cases) {
      const res = await setupPOST(admin('POST', '/setup', connectBody(), headers))
      expect(res.status, JSON.stringify(headers)).toBe(400)
      expect((await res.json()).error.message).toMatch(/public https address|could not be worked out/)
    }
    expect(called('setWebhook')).toEqual([])
    expect(db.rows.size).toBe(0)
  })

  it('works out the webhook address from the proxy headers, first value only', () => {
    const at = (headers: Record<string, string>) => webhookAddress(new Request('http://0.0.0.0:3000/x', { headers }))
    expect(at(PUBLIC_HEADERS)).toEqual({ ok: true, url: WEBHOOK })
    expect(at({ 'x-forwarded-proto': 'https, http', 'x-forwarded-host': 'backend.example.com, internal' })).toEqual({ ok: true, url: 'https://backend.example.com/api/plugins/telegram-status-bot/webhook' })
    expect(at({ 'x-forwarded-proto': 'https', 'x-forwarded-host': 'user:pass@www.example.com' }).ok).toBe(false)
    expect(at({ 'x-forwarded-proto': 'https', 'x-forwarded-host': 'www.example.com/evil' }).ok).toBe(false)
  })

  it('only registers the address the administrator was shown', async () => {
    const res = await setupPOST(admin('POST', '/setup', connectBody({ webhookUrl: 'https://attacker.example.net/api/plugins/telegram-status-bot/webhook' })))
    expect(res.status).toBe(409)
    expect(called('setWebhook')).toEqual([])
    expect(db.rows.size).toBe(0)
  })

  it('refuses an unknown timezone', async () => {
    const res = await setupPOST(admin('POST', '/setup', connectBody({ timezone: 'Mars/Olympus' })))
    expect(res.status).toBe(400)
    expect((await res.json()).error.field).toBe('timezone')
    expect(telegram.calls).toEqual([])
  })

  it('stores nothing when Telegram refuses the webhook', async () => {
    telegram.fail.setWebhook = { code: 400, message: 'Bad Request: bad webhook: HTTPS url must be provided for webhook' }
    const res = await connect()
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toMatch(/^Telegram said: /)
    expect(db.rows.size).toBe(0)
    expect(plugin.config).toEqual({})
  })

  it('replacing the token keeps linked people for the same bot and removes them for a different bot', async () => {
    await connect()
    addLinks(5001, 5002)
    await connect()
    expect((await loadBot())?.state.links.map((l) => l.chatId)).toEqual([5001, 5002])
    telegram.botId = 77
    await connect()
    expect((await loadBot())?.state).toMatchObject({ botId: 77, links: [] })
  })

  it('does nothing while the plugin is disabled', async () => {
    await connect()
    addLinks(5001)
    plugin.enabled = false
    telegram.calls = []
    const before = new Map(db.rows)
    expect((await setupPOST(admin('POST', '/setup', { action: 'check', token: TOKEN }))).status).toBe(409)
    expect((await connect()).status).toBe(409)
    expect((await setupPATCH(admin('PATCH', '/setup', { timezone: 'UTC' }))).status).toBe(409)
    expect((await linksPOST(admin('POST', '/links'))).status).toBe(409)
    expect((await testPOST(admin('POST', '/test'))).status).toBe(409)
    const status = (await (await statusGET(admin('GET', '/status?health=1'))).json()).data
    expect(status).toMatchObject({ enabled: false, configured: false, bot: null, links: [] })
    expect(telegram.calls).toEqual([])
    expect(new Map(db.rows)).toEqual(before)
  })
})

describe('status panel', () => {
  it('shows the bot, the links and the webhook health', async () => {
    await connect()
    addLinks(5001)
    const data = (await (await statusGET(admin('GET', '/status?health=1'))).json()).data
    expect(data).toMatchObject({
      enabled: true, configured: true, encryptionConfigured: true, siteName: 'Example ISP', webhookUrl: WEBHOOK, timezone: 'Africa/Johannesburg',
      bot: { name: 'Example Status', username: 'example_status_bot' },
      webhook: { ok: true, problem: null },
    })
    expect(data.links).toEqual([expect.objectContaining({ chatId: 5001, name: 'Person 5001' })])
    expect(Object.keys(data)).not.toContain('token')
    expect(Object.keys(data)).not.toContain('secret')
    expect(Object.keys(data)).not.toContain('codes')
  })

  it('does not ask Telegram unless health is requested', async () => {
    await connect()
    telegram.calls = []
    const data = (await (await statusGET(admin('GET', '/status'))).json()).data
    expect(data.webhook).toBeUndefined()
    expect(telegram.calls).toEqual([])
  })

  it('reports a webhook that points somewhere else, or a delivery error', async () => {
    await connect()
    const client = await import('@/lib/telegram/client')
    vi.mocked(client.getWebhookInfo).mockResolvedValueOnce({ url: 'https://elsewhere.example.net/hook', pendingUpdates: 0, lastErrorAt: null, lastError: null })
    expect((await (await statusGET(admin('GET', '/status?health=1'))).json()).data.webhook).toMatchObject({ ok: false, problem: expect.stringMatching(/not pointed at this site/) })
    vi.mocked(client.getWebhookInfo).mockResolvedValueOnce({ url: WEBHOOK, pendingUpdates: 4, lastErrorAt: '2026-12-03T09:00:00.000Z', lastError: 'Wrong response from the webhook: 502 Bad Gateway' })
    expect((await (await statusGET(admin('GET', '/status?health=1'))).json()).data.webhook).toMatchObject({ ok: false, pendingUpdates: 4, lastError: 'Wrong response from the webhook: 502 Bad Gateway' })
  })

  it('changes the timezone, and refuses an unknown one', async () => {
    await connect()
    expect((await setupPATCH(admin('PATCH', '/setup', { timezone: 'Nowhere/City' }))).status).toBe(400)
    expect((await setupPATCH(admin('PATCH', '/setup', { timezone: 'America/New_York' }))).status).toBe(200)
    expect((await loadBot())?.state.timezone).toBe('America/New_York')
  })
})

describe('linking', () => {
  it('gives an 8-digit code once and stores only its keyed hash', async () => {
    await connect()
    const res = await linksPOST(admin('POST', '/links'))
    expect(res.status).toBe(200)
    const { code, expiresAt } = (await res.json()).data
    expect(code).toMatch(/^\d{8}$/)
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(9 * 60 * 1000)
    expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000)
    expect(db.rows.get(STATE_KEY)).not.toContain(code)
    expect((await loadBot())?.state.codes).toEqual([{ hash: hashLinkCode(code), expiresAt, createdBy: 'testadmin' }])
    // The status never lists codes, only how many are waiting.
    const status = await (await statusGET(admin('GET', '/status'))).text()
    expect(status).not.toContain(code)
    expect(JSON.parse(status).data.activeCodes).toBe(1)
  })

  it('refuses a sixth unused code', async () => {
    await connect()
    for (let i = 0; i < 5; i++) expect((await linksPOST(admin('POST', '/links'))).status).toBe(200)
    const res = await linksPOST(admin('POST', '/links'))
    expect(res.status).toBe(409)
    expect((await res.json()).error.message).toMatch(/already 5 unused codes/)
  })

  it('needs a connected bot', async () => {
    expect((await linksPOST(admin('POST', '/links'))).status).toBe(409)
  })

  it('removes a linked person', async () => {
    await connect()
    addLinks(5001, 5002)
    expect((await linksDELETE(admin('DELETE', '/links', { chatId: 5001 }))).status).toBe(200)
    expect((await loadBot())?.state.links.map((l) => l.chatId)).toEqual([5002])
    expect((await linksDELETE(admin('DELETE', '/links', { chatId: 5001 }))).status).toBe(404)
    expect((await linksDELETE(admin('DELETE', '/links', { chatId: '5002' }))).status).toBe(400)
    expect((await loadBot())?.state.links).toHaveLength(1)
  })
})

describe('test message', () => {
  it('messages every linked person and reports each failure in plain words', async () => {
    await connect()
    addLinks(5001, 5002)
    let res = await testPOST(admin('POST', '/test'))
    expect((await res.json()).data).toEqual({ sent: 2, failures: [] })
    expect(called('sendMessage').map((c) => c.args.slice(1))).toEqual([[5001, 'Your status bot is connected to Example ISP.'], [5002, 'Your status bot is connected to Example ISP.']])

    telegram.fail.sendMessage = { code: 403, message: 'Forbidden: bot was blocked by the user' }
    res = await testPOST(admin('POST', '/test'))
    const data = (await res.json()).data
    expect(data.sent).toBe(0)
    expect(data.failures).toEqual([
      { name: 'Person 5001', reason: expect.stringMatching(/blocked the bot or has not pressed Start/) },
      { name: 'Person 5002', reason: expect.stringMatching(/blocked the bot or has not pressed Start/) },
    ])
  })

  it('says so when nobody is linked', async () => {
    await connect()
    const res = await testPOST(admin('POST', '/test'))
    expect(res.status).toBe(409)
    expect((await res.json()).error.message).toMatch(/Nobody is linked yet/)
  })
})

describe('disconnect', () => {
  it('removes the webhook, the token, the secret and every link', async () => {
    await connect()
    addLinks(5001, 5002)
    await linksPOST(admin('POST', '/links'))
    const res = await setupDELETE(admin('DELETE', '/setup'))
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({ telegramNotified: true })
    expect(called('deleteWebhook')).toHaveLength(1)
    expect(db.rows.size).toBe(0)
    expect(await loadBot()).toBeNull()
    expect(plugin.config).toEqual({ configured: false })
    const status = (await (await statusGET(admin('GET', '/status'))).json()).data
    expect(status).toMatchObject({ configured: false, bot: null, links: [] })
  })

  it('still wipes everything when Telegram cannot be told', async () => {
    await connect()
    addLinks(5001)
    telegram.fail.deleteWebhook = { code: 500, message: 'Internal Server Error' }
    const res = await setupDELETE(admin('DELETE', '/setup'))
    expect((await res.json()).data).toEqual({ telegramNotified: false })
    expect(db.rows.size).toBe(0)
  })

  it('works while the plugin is disabled, so a switched-off bot can still be cleaned up', async () => {
    await connect()
    plugin.enabled = false
    expect((await setupDELETE(admin('DELETE', '/setup'))).status).toBe(200)
    expect(db.rows.size).toBe(0)
  })
})

describe('damaged stored state fails closed', () => {
  it('reads unusable links and codes as none', () => {
    const state = parseBotState(JSON.stringify({
      botId: 42, botUsername: 'example_status_bot', timezone: 'Nowhere/City',
      links: [{ chatId: '5001' }, { chatId: 1.5 }, null, { chatId: 5003, name: 7 }],
      codes: [{ hash: 'short', expiresAt: '2026-12-03T10:00:00.000Z' }, { hash: 'a'.repeat(64), expiresAt: 'never' }],
    }))
    expect(state?.links).toEqual([{ chatId: 5003, name: '', username: null, linkedAt: '', linkedBy: '' }])
    expect(state?.codes).toEqual([])
    expect(state?.timezone).toBe('UTC')
    for (const bad of [undefined, '', '{', '[]', 'null', '{"botId":"42","botUsername":"x"}']) expect(parseBotState(bad)).toBeNull()
  })
})
