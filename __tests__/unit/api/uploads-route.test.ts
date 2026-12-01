import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NextRequest } from 'next/server'

// /uploads/[...path] serves public site images with no auth (by design). It must never serve
// anything outside public/uploads, and must keep serving valid paths exactly as before.

let root: string
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const SECRET = 'TOP-SECRET-OUTSIDE-UPLOADS'

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'uploads-route-'))
  mkdirSync(join(root, 'public', 'uploads', 'images', '2026'), { recursive: true })
  writeFileSync(join(root, 'public', 'uploads', 'top.png'), PNG)
  writeFileSync(join(root, 'public', 'uploads', 'images', '2026', 'photo-1.webp'), PNG)
  writeFileSync(join(root, 'public', 'secret.txt'), SECRET)
  writeFileSync(join(root, 'secret.env'), SECRET)
  vi.spyOn(process, 'cwd').mockReturnValue(root)
})

afterAll(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

async function get(segments: string[]) {
  const { GET } = await import('@/app/uploads/[...path]/route')
  const req = new Request('http://localhost/uploads/x') as unknown as NextRequest
  return GET(req, { params: Promise.resolve({ path: segments }) })
}

async function expectBlocked(segments: string[]) {
  const res = await get(segments)
  expect([400, 404]).toContain(res.status)
  const body = Buffer.from(await res.arrayBuffer()).toString('utf8')
  expect(body).not.toContain(SECRET)
}

describe('GET /uploads/[...path]', () => {
  it('serves a valid top-level file byte-for-byte with the same headers as before', async () => {
    const res = await get(['top.png'])
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(res.headers.get('Content-Length')).toBe(String(PNG.length))
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable')
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
  })

  it('serves a valid nested file', async () => {
    const res = await get(['images', '2026', 'photo-1.webp'])
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/webp')
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
  })

  it('still 404s for a missing file and for a directory', async () => {
    expect((await get(['nope.png'])).status).toBe(404)
    expect((await get(['images'])).status).toBe(404)
  })

  it('blocks ".." traversal out of the uploads root', async () => {
    await expectBlocked(['..', 'secret.txt'])
    await expectBlocked(['..', '..', 'secret.env'])
    await expectBlocked(['images', '..', '..', 'secret.txt'])
    await expectBlocked(['images', '..', '..', '..', 'secret.env'])
  })

  it('blocks traversal smuggled inside one decoded segment (%2e%2e%2f)', async () => {
    await expectBlocked(['../secret.txt'])
    await expectBlocked(['../../secret.env'])
    await expectBlocked(['images/../../secret.txt'])
  })

  it('does not treat a still-encoded %2e%2e as traversal (and serves nothing)', async () => {
    await expectBlocked(['%2e%2e', 'secret.txt'])
    await expectBlocked(['%2e%2e%2fsecret.txt'])
  })

  it('blocks backslash traversal', async () => {
    await expectBlocked(['..\\secret.txt'])
    await expectBlocked(['..\\..\\secret.env'])
    await expectBlocked(['images\\..\\..\\secret.txt'])
    expect((await get(['..\\secret.txt'])).status).toBe(400)
  })

  it('blocks null bytes', async () => {
    expect((await get(['top.png\0.txt'])).status).toBe(400)
    expect((await get(['images', '\0'])).status).toBe(400)
  })

  it('blocks absolute segments', async () => {
    await expectBlocked([join(root, 'secret.env')])
    await expectBlocked(['/etc/passwd'])
    await expectBlocked(['C:\\Windows\\win.ini'])
    await expectBlocked(['C:/Windows/win.ini'])
    expect((await get(['/etc/passwd'])).status).toBe(400)
  })

  it('a path that resolves back inside the root is still served (unchanged)', async () => {
    const res = await get(['images', '..', 'top.png'])
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
  })
})
