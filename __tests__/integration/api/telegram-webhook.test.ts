import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import type { Notice } from '@/lib/status-notices'
import type { NoticeActor, NoticeOp } from '@/lib/status-notices-ops'

// ── Fakes: no database, no notices file, no Telegram ─────────────────────────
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

const plugin = vi.hoisted(() => ({ enabled: true }))
vi.mock('@/lib/plugins/registry', () => ({
  getPlugin: vi.fn(async () => ({ slug: 'telegram-status-bot', enabled: plugin.enabled, config: {} })),
  updatePluginConfig: vi.fn(async () => undefined),
}))

const telegram = vi.hoisted(() => ({
  sent: [] as Array<{ token: string; chatId: number; text: string; keyboard?: Array<Array<{ text: string; callback_data: string }>> }>,
  answered: [] as string[],
}))
vi.mock('@/lib/telegram/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/telegram/client')>()),
  sendMessage: vi.fn(async (token: string, chatId: number, text: string, keyboard?: Array<Array<{ text: string; callback_data: string }>>) => {
    telegram.sent.push({ token, chatId, text, keyboard })
  }),
  answerCallbackQuery: vi.fn(async (_token: string, id: string) => { telegram.answered.push(id) }),
}))

const SERVER_NOW = '2026-12-03T10:00:00.000Z'
const store = vi.hoisted(() => ({ notices: [] as unknown[], writes: 0, reads: 0, seq: 0, actors: [] as unknown[] }))
vi.mock('@/lib/status-notices-server', () => ({
  readStatusNotices: vi.fn(async () => { store.reads += 1; return store.notices }),
  // Same contract as the real store: one explicit operation plus who made it.
  applyNoticeOp: vi.fn(async (op: NoticeOp, actor: NoticeActor) => {
    const { runNoticeOp } = await import('@/lib/status-notices-ops')
    const result = runNoticeOp(store.notices as Notice[], op, { now: '2026-12-03T10:00:00.000Z', newId: () => `id-${++store.seq}` })
    if (result.ok) { store.notices = result.notices; store.writes += 1; store.actors.push(actor) }
    return result
  }),
}))
vi.mock('@/lib/network-status-fetch', () => ({
  getKnownStatusServices: vi.fn(async () => ({ names: ['Fibre', 'Wireless'], complete: true })),
}))
// The coverage map list (lib/coverage-areas.ts). Empty by default, so the bot offers no pick step.
const coverage = vi.hoisted(() => ({
  fibre: [] as Array<{ id: string; name: string; group: string }>,
  towers: [] as Array<{ id: string; name: string }>,
  fail: false,
  reads: 0,
}))
vi.mock('@/lib/coverage-areas', () => ({
  listCoverageAreaOptions: vi.fn(async () => {
    coverage.reads += 1
    if (coverage.fail) throw new Error('database unreachable')
    return { fibre: coverage.fibre, towers: coverage.towers, coverageEnabled: true }
  }),
}))
const audit = vi.hoisted(() => ({ calls: [] as Array<{ user: unknown; entry: Record<string, unknown> }> }))
vi.mock('@/lib/audit-log', () => ({
  auditLog: vi.fn(async (_request: unknown, user: unknown, entry: Record<string, unknown>) => { audit.calls.push({ user, entry }) }),
}))

import { POST } from '@/app/api/plugins/telegram-status-bot/webhook/route'
import { COOLDOWN_REPLY, GROUP_REPLY, LINKED_REPLY, PRIVATE_REPLY, resetBotMemory, secretMatches, parseUpdate } from '@/lib/telegram/bot'
import { STATE_KEY, loadBot, saveBotConnection, wipeBot, type BotState } from '@/lib/telegram/store'
import { issueLinkCode } from '@/lib/telegram/link-codes'

const TOKEN = '123456789:AAExampleExampleExampleExampleExample'
const SECRET = 'webhook-secret-for-tests-0123456789abcdefghij'
const URL_ = 'https://www.example.com/api/plugins/telegram-status-bot/webhook'
const LINKED = 5001
let updateSeq = 1000

function state(overrides: Partial<BotState> = {}): BotState {
  return {
    botId: 42, botName: 'Example Status', botUsername: 'example_status_bot', webhookUrl: URL_, timezone: 'Africa/Johannesburg',
    connectedAt: SERVER_NOW, codes: [],
    links: [{ chatId: LINKED, name: 'Linked Person', username: 'linked', linkedAt: SERVER_NOW, linkedBy: 'admin' }],
    ...overrides,
  }
}

const connect = (overrides: Partial<BotState> = {}) => saveBotConnection({ token: TOKEN, secret: SECRET, state: state(overrides) })

function hook(update: unknown, secret: string | null = SECRET, raw?: string): Promise<Response> {
  return POST(new NextRequest(URL_, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(secret === null ? {} : { 'X-Telegram-Bot-Api-Secret-Token': secret }) },
    body: raw ?? JSON.stringify(update),
  }))
}

const person = (id: number) => ({ id, is_bot: false, first_name: 'Test', last_name: `Person ${id}`, username: `user${id}` })
const textUpdate = (chatId: number, text: string, extra: Record<string, unknown> = {}) => ({
  update_id: ++updateSeq,
  message: { message_id: 1, date: 946684800, chat: { id: chatId, type: 'private' }, from: person(chatId), text },
  ...extra,
})
const buttonUpdate = (chatId: number, token: string) => ({
  update_id: ++updateSeq,
  callback_query: { id: `cb-${updateSeq}`, from: person(chatId), data: token, message: { message_id: 2, chat: { id: chatId, type: 'private' } } },
})

const lastSent = () => telegram.sent[telegram.sent.length - 1]
const tokenFor = (label: string) => {
  const button = (lastSent().keyboard ?? []).flat().find((b) => b.text.startsWith(label))
  if (!button) throw new Error(`No button "${label}" among ${(lastSent().keyboard ?? []).flat().map((b) => b.text).join(' | ')}`)
  return button.callback_data
}
const say = (text: string, chatId = LINKED) => hook(textUpdate(chatId, text))
const press = (label: string, chatId = LINKED) => hook(buttonUpdate(chatId, tokenFor(label)))

function seedNotice(): Notice {
  const notice: Notice = {
    id: 'n1', category: 'outage', kind: 'full', services: ['Fibre'], area: 'Northfield', status: 'open',
    createdAt: '2026-12-03T09:00:00.000Z', resolvedAt: null, scheduledStart: null, scheduledEnd: null,
    entries: [{ id: 'e1', text: 'Secret internal wording.', at: '2026-12-03T09:00:00.000Z' }],
  }
  store.notices = [notice]
  return notice
}

beforeEach(() => {
  process.env.GSC_ENCRYPTION_KEY = 'ab'.repeat(32)
  db.rows.clear()
  plugin.enabled = true
  telegram.sent = []
  telegram.answered = []
  store.notices = []
  store.writes = 0
  store.actors = []
  store.reads = 0
  audit.calls = []
  coverage.fibre = []
  coverage.towers = []
  coverage.fail = false
  coverage.reads = 0
  resetBotMemory()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const untouched = () => {
  expect(telegram.sent).toEqual([])
  expect(telegram.answered).toEqual([])
  expect(store.reads).toBe(0)
  expect(store.writes).toBe(0)
  expect(audit.calls).toEqual([])
}

describe('webhook: authentication', () => {
  it('rejects a missing or wrong secret with an empty 401 and touches nothing', async () => {
    await connect()
    seedNotice()
    for (const secret of [null, '', 'wrong', SECRET.slice(0, -1), `${SECRET}x`, SECRET.toUpperCase()]) {
      const res = await hook(textUpdate(LINKED, '/status'), secret)
      expect(res.status, String(secret)).toBe(401)
      expect(await res.text()).toBe('')
    }
    untouched()
  })

  it('answers 401 before the body is looked at (an unreadable body makes no difference)', async () => {
    await connect()
    expect((await hook(null, 'wrong', '{not json')).status).toBe(401)
    expect((await hook(null, null, 'x'.repeat(200_000))).status).toBe(401)
    untouched()
  })

  it('compares secrets safely for any length', () => {
    expect(secretMatches(SECRET, SECRET)).toBe(true)
    expect(secretMatches(null, SECRET)).toBe(false)
    expect(secretMatches('', SECRET)).toBe(false)
    expect(secretMatches('', '')).toBe(false)
    expect(secretMatches('a', SECRET)).toBe(false)
    expect(secretMatches(SECRET.repeat(50), SECRET)).toBe(false)
  })

  it('does nothing while the plugin is disabled, even with the right secret', async () => {
    await connect()
    seedNotice()
    plugin.enabled = false
    const res = await hook(textUpdate(LINKED, '/status'))
    expect(res.status).toBe(404)
    untouched()
  })

  it('does nothing when no bot is connected, or the stored token cannot be read', async () => {
    expect((await hook(textUpdate(LINKED, '/status'))).status).toBe(404)
    await connect()
    process.env.GSC_ENCRYPTION_KEY = 'cd'.repeat(32) // key changed: stored values no longer decrypt
    expect((await hook(textUpdate(LINKED, '/status'))).status).toBe(404)
    delete process.env.GSC_ENCRYPTION_KEY
    expect((await hook(textUpdate(LINKED, '/status'))).status).toBe(404)
    untouched()
  })
})

describe('webhook: body handling', () => {
  it('answers 200 and ignores a body that is too large, not JSON, or not a usable update', async () => {
    await connect()
    expect((await hook(null, SECRET, '{not json')).status).toBe(200)
    expect((await hook(null, SECRET, JSON.stringify({ update_id: 1, message: { text: 'x'.repeat(70_000) } }))).status).toBe(200)
    for (const odd of [null, [], 'text', 5, {}, { update_id: 'x' }, { update_id: 7 }, { update_id: 8, message: {} }, { update_id: 9, message: { chat: { id: 'a' }, from: {} } }, { update_id: 10, edited_message: { chat: { id: LINKED, type: 'private' }, from: person(LINKED), text: '/status' } }]) {
      expect((await hook(odd)).status).toBe(200)
    }
    untouched()
  })

  it('ignores messages from other bots', async () => {
    await connect()
    const update = textUpdate(LINKED, '/status')
    update.message.from.is_bot = true
    expect((await hook(update)).status).toBe(200)
    untouched()
  })

  it('reads only the fields it needs', () => {
    const parsed = parseUpdate({ update_id: 5, message: { chat: { id: 9, type: 'private' }, from: { id: 9, first_name: '  A  ', last_name: 'B', username: 'bad name!' }, text: 'hi', entities: [{ type: 'url' }] }, extra: { anything: true } })
    expect(parsed).toEqual({ updateId: 5, chatId: 9, isPrivate: true, name: 'A B', username: null, event: { kind: 'text', text: 'hi' }, callbackQueryId: null })
    expect(parseUpdate({ update_id: 6, callback_query: { id: 'c', from: { id: 9 }, data: 'x'.repeat(65), message: { chat: { id: 9, type: 'private' } } } })?.event).toEqual({ kind: 'button', token: '' })
  })
})

describe('webhook: unlinked chats', () => {
  it('cannot read or change notices and learns nothing', async () => {
    await connect()
    seedNotice()
    for (const text of ['/status', '/new', '/start', 'hello', 'Add update', '12345', '']) {
      expect((await say(text, 7777)).status).toBe(200)
    }
    await hook(buttonUpdate(7777, 'anything'))
    expect(telegram.sent.length).toBeGreaterThan(0)
    for (const message of telegram.sent) {
      expect(message.chatId).toBe(7777)
      expect(message.text).toBe(PRIVATE_REPLY)
      expect(message.keyboard).toBeUndefined()
    }
    expect(JSON.stringify(telegram.sent)).not.toMatch(/Fibre|Northfield|Secret internal|outage/i)
    expect(store.reads).toBe(0)
    expect(store.writes).toBe(0)
    expect(audit.calls).toEqual([])
  })

  it('a wrong code gets the same refusal as any other message', async () => {
    await connect({ codes: issueCode('11112222') })
    await say('99998888', 7778)
    expect(lastSent().text).toBe(PRIVATE_REPLY)
    expect((await loadBot())?.state.links).toHaveLength(1)
    expect((await loadBot())?.state.codes).toHaveLength(1)
  })

  it('a valid code links the chat once; the code cannot be used again', async () => {
    await connect({ codes: issueCode('11112222', 'alice') })
    await say('11112222', 7779)
    expect(lastSent()).toMatchObject({ chatId: 7779, text: LINKED_REPLY })
    const bot = await loadBot()
    expect(bot?.state.codes).toEqual([])
    expect(bot?.state.links.find((l) => l.chatId === 7779)).toMatchObject({ name: 'Test Person 7779', username: 'user7779', linkedBy: 'alice' })
    expect(audit.calls).toHaveLength(1)
    expect(audit.calls[0]).toMatchObject({ user: null, entry: { action: 'telegram_link', resource: 'telegram-status-bot', resourceId: '7779', details: { actor: 'telegram:7779', name: 'Test Person 7779' } } })

    await say('11112222', 7780)
    expect(lastSent()).toMatchObject({ chatId: 7780, text: PRIVATE_REPLY })
    expect((await loadBot())?.state.links.some((l) => l.chatId === 7780)).toBe(false)

    // The newly linked chat can use the bot straight away.
    await say('/status', 7779)
    expect(lastSent().text).toBe('There are no open notices.')
  })

  it('an expired code does not link', async () => {
    await connect({ codes: issueCode('11112222', 'alice', Date.now() - 11 * 60 * 1000) })
    await say('11112222', 7781)
    expect(lastSent().text).toBe(PRIVATE_REPLY)
    expect((await loadBot())?.state.links).toHaveLength(1)
  })

  it('limits code attempts per chat: after 5 tries even the right code is refused', async () => {
    vi.stubEnv('NODE_ENV', 'production') // the shared rate limiter is switched off under test
    await connect({ codes: issueCode('11112222') })
    const chat = 880000 + Math.floor(Math.random() * 100000)
    for (let i = 0; i < 5; i++) await say(`0000000${i}`, chat)
    const refusals = telegram.sent.filter((m) => m.chatId === chat)
    expect(refusals.length).toBeLessThanOrEqual(3) // refusals themselves are rate limited
    expect(refusals.every((m) => m.text === PRIVATE_REPLY)).toBe(true)

    telegram.sent = []
    await say('11112222', chat)
    expect(telegram.sent.map((m) => m.text)).toEqual([COOLDOWN_REPLY])
    await say('11112222', chat)
    expect(telegram.sent).toHaveLength(1) // the cool-down notice is sent once
    expect((await loadBot())?.state.links.some((l) => l.chatId === chat)).toBe(false)
    expect((await loadBot())?.state.codes).toHaveLength(1)
  })

  it('refuses a group chat, even when the sender is a linked person', async () => {
    await connect()
    seedNotice()
    const inGroup = { update_id: ++updateSeq, message: { message_id: 1, chat: { id: -100123, type: 'supergroup' }, from: person(LINKED), text: '/status' } }
    await hook(inGroup)
    expect(telegram.sent).toEqual([{ token: TOKEN, chatId: -100123, text: GROUP_REPLY, keyboard: undefined }])
    // A chat that claims to be private but is not the sender's own chat is treated the same way.
    telegram.sent = []
    await hook({ update_id: ++updateSeq, message: { message_id: 1, chat: { id: LINKED, type: 'private' }, from: person(31337), text: '/status' } })
    expect(telegram.sent.map((m) => m.text)).toEqual([GROUP_REPLY])
    expect(store.reads).toBe(0)
    expect(store.writes).toBe(0)
  })

  it('a link code sent in a group does not link the group', async () => {
    await connect({ codes: issueCode('11112222') })
    await hook({ update_id: ++updateSeq, message: { message_id: 1, chat: { id: -100456, type: 'group' }, from: person(7782), text: '11112222' } })
    expect((await loadBot())?.state.links).toHaveLength(1)
    expect((await loadBot())?.state.codes).toHaveLength(1)
  })
})

describe('webhook: linked chats', () => {
  it('add update creates exactly one entry, with the server time, and audits it without the text', async () => {
    await connect()
    seedNotice()
    await say('/status')
    expect(lastSent().text).toMatch(/^Open notices: 1/)
    await press('Full outage • Fibre • Northfield')
    expect(telegram.answered).toHaveLength(1)
    await press('Add update')
    // message.date in the update (the year 2000) must not be used for the entry's time.
    await say('Technicians are on site.')

    const notice = (store.notices as Notice[])[0]
    expect(notice.entries).toHaveLength(2)
    expect(notice.entries[1]).toEqual({ id: 'id-1', text: 'Technicians are on site.', at: SERVER_NOW })
    expect(store.writes).toBe(1)
    expect(lastSent().text).toMatch(/^Update posted at 3 Dec 2026, 12:00\./)
    expect(audit.calls).toHaveLength(1)
    expect(audit.calls[0]).toMatchObject({
      user: null,
      entry: { action: 'add_entry', resource: 'status-notice', resourceId: 'n1', details: { via: 'telegram', actor: `telegram:${LINKED}`, chatId: LINKED, name: `Test Person ${LINKED}` } },
    })
    expect(JSON.stringify(audit.calls)).not.toContain('Technicians')
    // The linked chat is handed to the store, to be kept with the row.
    expect(store.actors).toEqual([{ ref: `telegram:${LINKED}`, name: `Test Person ${LINKED}` }])
    // Every message went out with the stored token and as plain text arguments only.
    expect(telegram.sent.every((m) => m.token === TOKEN && m.chatId === LINKED)).toBe(true)
  })

  it('processes a repeated update_id once', async () => {
    await connect()
    seedNotice()
    await say('/status')
    await press('Full outage')
    await press('Add update')
    const update = textUpdate(LINKED, 'Only once.')
    expect((await hook(update)).status).toBe(200)
    const sentAfterFirst = telegram.sent.length
    expect((await hook(update)).status).toBe(200)
    expect((await hook(update)).status).toBe(200)
    expect((store.notices as Notice[])[0].entries.filter((e) => e.text === 'Only once.')).toHaveLength(1)
    expect(store.writes).toBe(1)
    expect(telegram.sent).toHaveLength(sentAfterFirst)
  })

  it('closes a notice with the default message through the same close function', async () => {
    await connect()
    seedNotice()
    await say('/status')
    await press('Full outage')
    await press('Mark resolved')
    await press('Use this message')
    const notice = (store.notices as Notice[])[0]
    expect(notice).toMatchObject({ status: 'resolved', resolvedAt: SERVER_NOW })
    expect(notice.entries[1].text).toBe('This issue has been resolved. Services are back to normal.')
    expect(audit.calls.map((c) => c.entry.action)).toEqual(['close'])
    expect(store.actors.at(-1)).toEqual({ ref: `telegram:${LINKED}`, name: `Test Person ${LINKED}` })
  })

  it('posts a new issue through the same validation as the admin API', async () => {
    await connect()
    await say('/new')
    await press('Maintenance')
    await press('Planned')
    await press('Wireless')
    await press('Done')
    await say('Northfield')
    await say('2026-12-05 22:00')
    await say('2026-12-06 02:00')
    await say('  Upgrading the tower.\u0000  ')
    await press('Post')
    expect(store.notices).toHaveLength(1)
    expect((store.notices as Notice[])[0]).toMatchObject({
      category: 'maintenance', kind: 'planned', services: ['Wireless'], area: 'Northfield', status: 'open',
      createdAt: SERVER_NOW, scheduledStart: '2026-12-05T20:00:00.000Z', scheduledEnd: '2026-12-06T00:00:00.000Z',
    })
    expect((store.notices as Notice[])[0].entries[0].text).toBe('Upgrading the tower.') // cleaned by the shared schema
    expect(audit.calls.map((c) => c.entry.action)).toEqual(['create'])
    expect(store.actors).toEqual([{ ref: `telegram:${LINKED}`, name: `Test Person ${LINKED}` }])
    expect(lastSent().text).toMatch(/^Posted at 3 Dec 2026, 12:00\. It is now on the network status page\./)
  })

  it('a removed link stops working on the very next message', async () => {
    await connect()
    seedNotice()
    await say('/status')
    await press('Full outage')
    await press('Add update')
    db.rows.set(STATE_KEY, JSON.stringify(state({ links: [] })))
    telegram.sent = []
    await say('Should not be posted.')
    expect(telegram.sent.map((m) => m.text)).toEqual([PRIVATE_REPLY])
    expect((store.notices as Notice[])[0].entries).toHaveLength(1)
  })

  it('still answers 200 when the action fails, and tells the person', async () => {
    await connect()
    seedNotice()
    await say('/status')
    await press('Full outage')
    await press('Add update')
    const { applyNoticeOp } = await import('@/lib/status-notices-server')
    vi.mocked(applyNoticeOp).mockRejectedValueOnce(new Error('disk full'))
    const res = await say('This will fail.')
    expect(res.status).toBe(200)
    expect(lastSent().text).toMatch(/^Not saved\. The updates could not be saved just now\./)
    expect(lastSent().text).not.toContain('disk full')
    expect(audit.calls).toEqual([])
  })
})

describe('webhook: areas and towers from the coverage map', () => {
  const map = () => {
    coverage.fibre = [{ id: 'region-1', name: 'Northfield', group: 'Openlink' }, { id: 'region-2', name: 'Southgate', group: '' }]
    coverage.towers = [{ id: 'tower-1', name: 'Hill Tower' }]
  }
  const toFibreStep = async () => {
    await connect()
    await say('/new')
    await press('Outage')
    await press('Full outage')
    await press('Fibre')
    await press('Wireless')
    await press('Done')
  }

  it('stores the picked places as snapshots looked up by the server, through the shared create function', async () => {
    map()
    await toFibreStep()
    expect((lastSent().keyboard ?? []).flat().map((b) => b.text)).toEqual(['Openlink: Northfield', 'Southgate', 'Done', 'Skip', 'Back', 'Cancel'])
    // Button data is a random token: no coverage map id ever goes to Telegram.
    for (const button of (lastSent().keyboard ?? []).flat()) {
      expect(button.callback_data).not.toMatch(/region|tower/)
      expect(Buffer.byteLength(button.callback_data, 'utf8')).toBeLessThanOrEqual(64)
    }
    await press('Openlink: Northfield')
    await press('Done')
    await press('Hill Tower')
    await press('Done')
    await press('Skip')
    await say('Fibre and wireless are down.')
    expect(lastSent().text).toContain('Services: Fibre, Wireless\nFibre areas: Northfield\nWireless towers: Hill Tower')
    await press('Post')
    expect(lastSent().text).toMatch(/^Posted at /)
    expect((store.notices as Notice[])[0]).toMatchObject({
      services: ['Fibre', 'Wireless'], area: '',
      places: { fibre: [{ id: 'region-1', name: 'Northfield' }], towers: [{ id: 'tower-1', name: 'Hill Tower' }] },
    })
    expect(audit.calls.map((c) => c.entry.action)).toEqual(['create'])
  })

  it('refuses the notice when a picked place has left the coverage map, and writes nothing', async () => {
    map()
    await toFibreStep()
    await press('Southgate')
    await press('Done')
    await press('Skip')
    await press('Skip')
    await say('Fibre is down.')
    coverage.fibre = [coverage.fibre[0]]
    await press('Post')
    expect(lastSent().text).toMatch(/^Not saved\. One of the fibre areas is no longer on the coverage map\. Choose again\./)
    expect(store.writes).toBe(0)
    expect(audit.calls).toEqual([])
  })

  it('refuses the notice when the coverage map cannot be read at Post, and writes nothing', async () => {
    map()
    await toFibreStep()
    await press('Southgate')
    await press('Done')
    await press('Skip')
    await press('Skip')
    await say('Fibre is down.')
    coverage.fail = true
    await press('Post')
    expect(lastSent().text).toMatch(/^Not saved\. The coverage map could not be read\./)
    expect(store.writes).toBe(0)
  })

  it('falls back to the typed area when the coverage map cannot be read, and still posts', async () => {
    coverage.fail = true
    await toFibreStep()
    expect(lastSent().text).toMatch(/^The coverage map could not be read, so type the area instead\.\n\nOther area \(optional\)/)
    await say('Northfield')
    await say('Fibre is down.')
    const readsBeforePost = coverage.reads
    await press('Post')
    expect(lastSent().text).toMatch(/^Posted at /)
    expect(coverage.reads).toBe(readsBeforePost) // no places picked: the list is not read again
    expect((store.notices as Notice[])[0]).toMatchObject({ area: 'Northfield', places: { fibre: [], towers: [] } })
  })
})

describe('webhook: review fixes', () => {
  it('a double tap on "Post" (two updates at once, same button) posts exactly one notice', async () => {
    await connect()
    await say('/new')
    await press('Maintenance')
    await press('Planned')
    await press('Wireless')
    await press('Done')
    await say('Northfield')
    await say('2026-12-05 22:00')
    await say('2026-12-06 02:00')
    await say('Upgrading the tower.')
    const token = tokenFor('Post')
    const responses = await Promise.all([hook(buttonUpdate(LINKED, token)), hook(buttonUpdate(LINKED, token))])
    expect(responses.map((r) => r.status)).toEqual([200, 200])
    expect(store.notices).toHaveLength(1)
    expect(store.writes).toBe(1)
    expect(audit.calls.map((c) => c.entry.action)).toEqual(['create'])
  })

  it('updates for different chats are not held up by each other, and nothing is left queued', async () => {
    await connect({ links: [...state().links, { chatId: 5002, name: 'Second', username: null, linkedAt: SERVER_NOW, linkedBy: 'admin' }] })
    await Promise.all([say('/status'), say('/status', 5002), say('/status'), say('/status', 5002)])
    expect(telegram.sent.filter((m) => m.chatId === LINKED)).toHaveLength(2)
    expect(telegram.sent.filter((m) => m.chatId === 5002)).toHaveLength(2)
  })

  it('too many wrong codes from many accounts: codes are kept, every attempt is refused until the window passes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const start = Date.now()
      // Issued a little "later" so it is still unexpired once the 10-minute block has passed.
      await connect({ codes: issueCode('11112222', 'alice', start + 9 * 60 * 1000) })
      for (let i = 0; i < 31; i++) await say('99990000', 9000 + i)
      expect((await loadBot())?.state.codes).toHaveLength(1)

      telegram.sent = []
      await say('11112222', 9100)
      expect(telegram.sent.map((m) => m.text)).toEqual([PRIVATE_REPLY]) // the same generic reply, even for the right code
      expect((await loadBot())?.state.links.some((l) => l.chatId === 9100)).toBe(false)
      expect((await loadBot())?.state.codes).toHaveLength(1)

      vi.setSystemTime(start + 10 * 60 * 1000 + 1000)
      await say('11112222', 9100)
      expect(lastSent()).toMatchObject({ chatId: 9100, text: LINKED_REPLY })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a flood of strangers cannot use up the replies meant for linked people', async () => {
    vi.stubEnv('NODE_ENV', 'production') // the shared rate limiter is switched off under test
    await connect()
    const base = 990000 + Math.floor(Math.random() * 100000) * 1000
    for (let i = 0; i < 130; i++) await say('hello', base + i)
    const refusals = telegram.sent.filter((m) => m.text === PRIVATE_REPLY)
    expect(refusals.length).toBeGreaterThan(0)
    expect(refusals.length).toBeLessThanOrEqual(20)

    telegram.sent = []
    await say('/status')
    expect(telegram.sent.map((m) => m.chatId)).toEqual([LINKED])
  })

  it('messages that are not 8 digits do not use up code attempts', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    await connect({ codes: issueCode('11112222') })
    const chat = 770000 + Math.floor(Math.random() * 100000)
    for (const text of ['hello', '/start', '1234567', '123456789', '1111 2222', 'code 11112222', '', 'x', 'y', 'z']) await say(text, chat)
    expect(telegram.sent.filter((m) => m.chatId === chat).every((m) => m.text === PRIVATE_REPLY)).toBe(true)
    await say(' 11112222 ', chat)
    expect(lastSent()).toMatchObject({ chatId: chat, text: LINKED_REPLY })
  })

  it('wrong-secret requests are answered from memory, not from the database', async () => {
    await connect()
    const { default: prisma } = await import('@/lib/prisma')
    const { getPlugin } = await import('@/lib/plugins/registry')
    vi.mocked(prisma.systemSettings.findMany).mockClear()
    vi.mocked(getPlugin).mockClear()
    for (let i = 0; i < 10; i++) expect((await hook(textUpdate(LINKED, '/status'), `wrong-${i}`)).status).toBe(401)
    expect(vi.mocked(prisma.systemSettings.findMany).mock.calls.length).toBeLessThanOrEqual(1)
    expect(vi.mocked(getPlugin).mock.calls.length).toBeLessThanOrEqual(1)
    untouched()
    // The right secret still works straight afterwards.
    await say('/status')
    expect(lastSent()).toMatchObject({ chatId: LINKED, text: 'There are no open notices.' })
  })

  it('a new secret, a disconnect or a disabled plugin takes effect on the very next request', async () => {
    await connect()
    expect((await say('/status')).status).toBe(200)

    const NEW_SECRET = 'another-webhook-secret-0123456789abcdefghijk'
    await saveBotConnection({ token: TOKEN, secret: NEW_SECRET, state: state() })
    expect((await hook(textUpdate(LINKED, '/status'), SECRET)).status).toBe(401)
    expect((await hook(textUpdate(LINKED, '/status'), NEW_SECRET)).status).toBe(200)

    plugin.enabled = false
    telegram.sent = []
    expect((await hook(textUpdate(LINKED, '/status'), NEW_SECRET)).status).toBe(404)
    expect(telegram.sent).toEqual([])
    plugin.enabled = true

    await wipeBot()
    expect((await hook(textUpdate(LINKED, '/status'), NEW_SECRET)).status).toBe(404)
  })
})

function issueCode(code: string, createdBy = 'admin', now = Date.now()) {
  const issued = issueLinkCode([], createdBy, now, () => code)
  if (!issued.ok) throw new Error('expected a code')
  return issued.codes
}
