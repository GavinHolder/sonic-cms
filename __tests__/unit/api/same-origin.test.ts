import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NextRequest, NextResponse } from 'next/server'
import { allowedAdminOrigins, requireSameOrigin } from '@/lib/api-middleware'
import { checkRateLimit, checkRateLimitWith, isRateLimited, resetRateLimit } from '@/lib/rate-limit'
import { scanRoutes, SAME_ORIGIN_REQUIRED } from '../../../scripts/check-route-guards.mjs'

// The standalone server sees its bind address in request.url: the check must never use it.
const URL_ = 'http://0.0.0.0:3000/api/media/upload/notice'
const req = (headers: Record<string, string>) => new NextRequest(URL_, { method: 'POST', headers })
const refused = async (headers: Record<string, string>) => {
  const result = requireSameOrigin(req(headers))
  if (result === true) return false
  expect(result.status).toBe(403)
  expect((await result.json()).error.code).toBe('FORBIDDEN_ORIGIN')
  return true
}

beforeEach(() => {
  vi.stubEnv('ADMIN_ALLOWED_ORIGINS', 'https://www.example.com, https://backend.example.com')
  vi.stubEnv('NODE_ENV', 'production')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('requireSameOrigin — the upload must come from the admin site itself', () => {
  it('accepts an allowed origin whose Host matches, with or without Sec-Fetch-Site', () => {
    expect(requireSameOrigin(req({ origin: 'https://backend.example.com', host: 'backend.example.com' }))).toBe(true)
    expect(requireSameOrigin(req({ origin: 'https://www.example.com', host: 'www.example.com', 'sec-fetch-site': 'same-origin' }))).toBe(true)
    expect(requireSameOrigin(req({ origin: 'https://BACKEND.example.com', host: 'Backend.Example.com' }))).toBe(true)
  })

  it('test_origin_missing_403', async () => {
    expect(await refused({ host: 'backend.example.com' })).toBe(true)
    expect(await refused({ origin: 'null', host: 'backend.example.com' })).toBe(true)
    expect(await refused({ origin: 'https://backend.example.com' })).toBe(true) // no Host
  })

  it('test_origin_mismatch_403: a foreign site, a sibling subdomain, another scheme or port', async () => {
    for (const origin of ['https://evil.example', 'https://shop.example.com', 'https://example.com', 'http://backend.example.com', 'https://backend.example.com:8443', 'https://backend.example.com.evil.example']) {
      expect(await refused({ origin, host: 'backend.example.com' }), origin).toBe(true)
      expect(await refused({ origin, host: new URL(origin).host }), `${origin} with its own host`).toBe(true)
    }
    // An allowed origin sent to a different allowed host is not same-origin either.
    expect(await refused({ origin: 'https://www.example.com', host: 'backend.example.com' })).toBe(true)
  })

  it('test_sec_fetch_site_cross_403: anything but same-origin is refused', async () => {
    for (const site of ['cross-site', 'same-site', 'none']) {
      expect(await refused({ origin: 'https://backend.example.com', host: 'backend.example.com', 'sec-fetch-site': site }), site).toBe(true)
    }
  })

  it('never trusts request.url or X-Forwarded-Host', async () => {
    expect(await refused({ origin: 'http://0.0.0.0:3000', host: '0.0.0.0:3000' })).toBe(true)
    expect(await refused({ origin: 'https://evil.example', host: 'evil.example', 'x-forwarded-host': 'backend.example.com' })).toBe(true)
  })

  it('fails closed in production when the list is unset or unusable, and logs the configuration error once', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const value of ['', '   ', 'not a url, ftp://files.example.com']) {
      vi.stubEnv('ADMIN_ALLOWED_ORIGINS', value)
      expect(await refused({ origin: 'https://backend.example.com', host: 'backend.example.com' }), JSON.stringify(value)).toBe(true)
      expect(await refused({ origin: 'http://localhost:3000', host: 'localhost:3000' })).toBe(true)
    }
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls[0][0])).toContain('ADMIN_ALLOWED_ORIGINS')
  })

  it('outside production with nothing set, only a loopback origin is accepted', async () => {
    vi.stubEnv('ADMIN_ALLOWED_ORIGINS', '')
    vi.stubEnv('NODE_ENV', 'development')
    expect(requireSameOrigin(req({ origin: 'http://localhost:3000', host: 'localhost:3000' }))).toBe(true)
    expect(requireSameOrigin(req({ origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }))).toBe(true)
    expect(await refused({ origin: 'http://localhost:3000', host: 'localhost:4000' })).toBe(true)
    expect(await refused({ origin: 'https://backend.example.com', host: 'backend.example.com' })).toBe(true)
  })

  it('reads the list as origins only: paths are dropped, junk is ignored', () => {
    expect(allowedAdminOrigins('https://a.example/admin/  http://b.example:8080,nope')?.map((u) => u.origin)).toEqual(['https://a.example', 'http://b.example:8080'])
    expect(allowedAdminOrigins('')).toBeNull()
  })

  it('returns a NextResponse the route guard idiom can return as it is', () => {
    expect(requireSameOrigin(req({ host: 'backend.example.com' }))).toBeInstanceOf(NextResponse)
  })
})

describe('rate limiter — testable with its own limits and clock', () => {
  const config = { max: 2, windowSec: 60 }
  let clock = 1_000_000
  const now = () => clock
  beforeEach(() => {
    clock = 1_000_000
    resetRateLimit('noticeMedia')
    resetRateLimit('noticeMedia404')
  })

  it('checkRateLimit stays off under test, checkRateLimitWith is never off', () => {
    vi.stubEnv('NODE_ENV', 'test')
    for (let i = 0; i < 100; i += 1) expect(checkRateLimit('u1', 'noticeMedia')).toEqual({ allowed: true })
    expect(checkRateLimitWith('u1', 'noticeMedia', { config, now })).toEqual({ allowed: true })
    expect(checkRateLimitWith('u1', 'noticeMedia', { config, now })).toEqual({ allowed: true })
    expect(checkRateLimitWith('u1', 'noticeMedia', { config, now })).toEqual({ allowed: false, retryAfterSec: 60 })
    expect(checkRateLimitWith('u2', 'noticeMedia', { config, now })).toEqual({ allowed: true }) // per key
    clock += 61_000
    expect(checkRateLimitWith('u1', 'noticeMedia', { config, now })).toEqual({ allowed: true })
  })

  it('isRateLimited looks without counting', () => {
    expect(isRateLimited('ip', 'noticeMedia404', { config, now })).toBe(false)
    checkRateLimitWith('ip', 'noticeMedia404', { config, now })
    expect(isRateLimited('ip', 'noticeMedia404', { config, now })).toBe(false)
    checkRateLimitWith('ip', 'noticeMedia404', { config, now })
    for (let i = 0; i < 5; i += 1) expect(isRateLimited('ip', 'noticeMedia404', { config, now })).toBe(true)
    clock += 61_000
    expect(isRateLimited('ip', 'noticeMedia404', { config, now })).toBe(false)
  })

  it('the shipped limits: 40 uploads per 10 minutes per user, 60 misses a minute per IP', () => {
    for (let i = 0; i < 40; i += 1) expect(checkRateLimitWith('u9', 'noticeMedia', { now }).allowed).toBe(true)
    expect(checkRateLimitWith('u9', 'noticeMedia', { now })).toEqual({ allowed: false, retryAfterSec: 600 })
    for (let i = 0; i < 60; i += 1) expect(checkRateLimitWith('1.2.3.4', 'noticeMedia404', { now }).allowed).toBe(true)
    expect(checkRateLimitWith('1.2.3.4', 'noticeMedia404', { now }).allowed).toBe(false)
  })
})

describe('route guard scan — the same-origin rule', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const KEY = 'app/api/upload/route.ts#POST'
  const IMPORTS = "import { NextRequest, NextResponse } from 'next/server'\nimport { requireRole, requireSameOrigin } from '@/lib/api-middleware'\n"
  let root: string
  const scan = (source: string, allowlist: Record<string, string> = {}) => {
    fs.mkdirSync(path.join(root, 'app/api/upload'), { recursive: true })
    fs.writeFileSync(path.join(root, 'app/api/upload/route.ts'), source)
    const result = scanRoutes(root, { allowlist, sameOriginRequired: { [KEY]: 'test' } })
    return result.handlers.find((h: { key: string }) => h.key === KEY) as { status: string; reason?: string }
  }
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'route-guards-origin-')) })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  const GOOD = `${IMPORTS}export async function POST(request: NextRequest) {
  const user = requireRole(request, 'EDITOR')
  if (user instanceof NextResponse) return user
  const sameOrigin = requireSameOrigin(request)
  if (sameOrigin instanceof NextResponse) return sameOrigin
  return NextResponse.json({ ok: true })
}
`

  it('accepts the guard followed at once by the same-origin check', () => {
    expect(scan(GOOD).status).toBe('guarded')
  })

  it.each([
    ['no same-origin check', GOOD.replace(/  const sameOrigin[\s\S]*?return sameOrigin\n/, '')],
    ['the result is ignored', GOOD.replace('  if (sameOrigin instanceof NextResponse) return sameOrigin\n', '')],
    ['something runs between the guard and the check', GOOD.replace('  const sameOrigin', '  await request.arrayBuffer()\n  const sameOrigin')],
    ['a look-alike that is not from lib/api-middleware', GOOD.replace("requireRole, requireSameOrigin } from '@/lib/api-middleware'", "requireRole } from '@/lib/api-middleware'\nimport { requireSameOrigin } from '@/lib/other'")],
    ['the check comes before the guard', GOOD.replace(/(  const user[\s\S]*?return user\n)(  const sameOrigin[\s\S]*?return sameOrigin\n)/, '$2$1')],
  ])('reports a violation when %s, and the allowlist cannot excuse it', (_name, source) => {
    expect(scan(source).status).toBe('violation')
    expect(scan(source, { [KEY]: 'please let it through' }).status).toBe('violation')
  })

  it('R3: a rule that names no handler (the route moved or was renamed) is reported, and fails the command', () => {
    scan(GOOD)
    const result = scanRoutes(root, { allowlist: {}, sameOriginRequired: { [KEY]: 'test', 'app/api/upload-renamed/route.ts#POST': 'test', 'app/api/upload/route.ts#PUT': 'test' } })
    expect(result.staleSameOrigin.map((s: { key: string }) => s.key)).toEqual(['app/api/upload-renamed/route.ts#POST', 'app/api/upload/route.ts#PUT'])
    expect(scanRoutes(repoRoot).staleSameOrigin).toEqual([])
    // The command itself: exit code 1 and the stale key named, on a tree where the real rule's route does not exist.
    const cli = (...args: string[]) => spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'check-route-guards.mjs'), ...args], { encoding: 'utf8' })
    expect(cli().status).toBe(0) // this repository: the rule's route exists
    const run = cli('--strict-rules', root)
    expect(run.status).toBe(1)
    expect(run.stderr + run.stdout).toContain('STALE same-origin rule app/api/media/upload/notice/route.ts#POST')
    expect(run.stdout).not.toContain('PASS')
  }, 60_000)

  it('the real upload route is under the rule and passes it', () => {
    const key = 'app/api/media/upload/notice/route.ts#POST'
    expect(Object.keys(SAME_ORIGIN_REQUIRED)).toContain(key)
    const handler = scanRoutes(repoRoot).handlers.find((h: { key: string }) => h.key === key)
    expect(handler?.status).toBe('guarded')
  })
})
