import { describe, it, expect, vi, afterEach } from 'vitest'
import { createOtpProof, readOtpProof, OTP_PROOF_TTL_MS, hashOtpCode } from '@/lib/otp-code'

// The "emailed code was verified" proof handed out by /api/otp/verify and checked by
// /api/forms/submit when the site-wide "require emailed code" switch is on.

const CLAIMS = { tokenId: 'tok-1', email: 'visitor@example.com', purpose: 'form-page' }
const NOW = 1_800_000_000_000

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url')

describe('otp proof helpers', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('round-trips the token id, email, purpose and an expiry of at most 10 minutes', () => {
    const proof = createOtpProof(CLAIMS, NOW)
    expect(proof).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
    const read = readOtpProof(proof, NOW)
    expect(read).toEqual({ ...CLAIMS, expiresAt: NOW + OTP_PROOF_TTL_MS })
    expect(OTP_PROOF_TTL_MS).toBeLessThanOrEqual(10 * 60 * 1000)
    expect(OTP_PROOF_TTL_MS).toBeGreaterThan(0)
  })

  it('is valid just before expiry and rejected at/after expiry', () => {
    const proof = createOtpProof(CLAIMS, NOW)
    expect(readOtpProof(proof, NOW + OTP_PROOF_TTL_MS - 1)).not.toBeNull()
    expect(readOtpProof(proof, NOW + OTP_PROOF_TTL_MS)).toBeNull()
    expect(readOtpProof(proof, NOW + OTP_PROOF_TTL_MS + 60_000)).toBeNull()
  })

  it('rejects a payload that was changed without re-signing', () => {
    const [, sig] = createOtpProof(CLAIMS, NOW).split('.')
    const forged = b64url(JSON.stringify({ v: 1, t: 'tok-1', e: 'attacker@example.com', p: 'form-page', x: NOW + 1000 }))
    expect(readOtpProof(`${forged}.${sig}`, NOW)).toBeNull()
  })

  it('rejects a changed signature', () => {
    const [payload, sig] = createOtpProof(CLAIMS, NOW).split('.')
    const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1)
    expect(readOtpProof(`${payload}.${flipped}`, NOW)).toBeNull()
    expect(readOtpProof(`${payload}.`, NOW)).toBeNull()
    expect(readOtpProof(`${payload}.${sig}x`, NOW)).toBeNull()
  })

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['number', 12345],
    ['object', { $gt: '' }],
    ['array', ['a.b']],
    ['empty string', ''],
    ['no dot', 'abcdef'],
    ['three parts', 'a.b.c'],
    ['not base64url', '!!!.???'],
    ['huge string', 'a'.repeat(5000) + '.' + 'b'.repeat(43)],
  ])('never throws and returns null for a malformed proof (%s)', (_name, value) => {
    expect(readOtpProof(value, NOW)).toBeNull()
  })

  it('rejects a correctly signed payload with the wrong shape', () => {
    // Signed with the code-hash key (a different derived key) -> must not validate as a proof.
    const payload = b64url(JSON.stringify({ v: 1, t: 'tok-1', e: CLAIMS.email, p: CLAIMS.purpose, x: NOW + 1000 }))
    const wrongKeySig = Buffer.from(hashOtpCode('123456', CLAIMS.email, CLAIMS.purpose), 'hex').toString('base64url')
    expect(readOtpProof(`${payload}.${wrongKeySig}`, NOW)).toBeNull()
  })

  it('a proof signed under one server secret does not validate under another', () => {
    const proof = createOtpProof(CLAIMS, NOW)
    vi.stubEnv('JWT_SECRET', 'a-completely-different-secret-value-0123456789')
    expect(readOtpProof(proof, NOW)).toBeNull()
  })

  it('has no fallback key: with the server secret unset nothing is issued and nothing validates', () => {
    const proof = createOtpProof(CLAIMS, NOW)
    vi.stubEnv('JWT_SECRET', '')
    expect(() => createOtpProof(CLAIMS, NOW)).toThrow()
    expect(readOtpProof(proof, NOW)).toBeNull()
  })
})
