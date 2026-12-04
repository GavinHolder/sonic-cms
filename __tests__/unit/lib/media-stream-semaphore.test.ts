import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { QueueFullError, createSemaphore, createSlotPool } from '@/lib/media/semaphore'
import { streamToFile, type StreamLimits } from '@/lib/media/stream-to-file'

const LIMITS: StreamLimits = { maxBytes: 1000, declaredBytes: 1000, deadlineMs: 5_000, stallWindowMs: 5_000, stallMinBytes: 1, headBytes: 16 }

/** A body made of the given chunks; `pauseMs` waits before each chunk after the first; `hang` never ends. */
function body(chunks: Uint8Array[], options: { pauseMs?: number; hang?: boolean } = {}): ReadableStream<Uint8Array> {
  let index = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (index > 0 && options.pauseMs) await new Promise((resolve) => setTimeout(resolve, options.pauseMs))
      if (index < chunks.length) controller.enqueue(chunks[index++])
      else if (!options.hang) controller.close()
      else await new Promise(() => undefined)
    },
  })
}
const bytes = (length: number, fill = 7) => new Uint8Array(length).fill(fill)

let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'stream-to-file-'))
  file = path.join(dir, 'upload')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('streamToFile — counts what actually arrives', () => {
  it('writes the body, reports its real size and hands back the leading bytes', async () => {
    const result = await streamToFile(body([bytes(10, 1), bytes(20, 2), bytes(5, 3)]), file, LIMITS)
    expect(result).toMatchObject({ ok: true, bytes: 35 })
    expect(readFileSync(file)).toHaveLength(35)
    if (result.ok) expect([...result.head]).toEqual([...bytes(10, 1), ...bytes(6, 2)])
  })

  it('test_empty_body: no body, or zero bytes, is EMPTY and leaves no file', async () => {
    expect(await streamToFile(null, file, LIMITS)).toEqual({ ok: false, reason: 'EMPTY' })
    expect(await streamToFile(body([]), file, LIMITS)).toEqual({ ok: false, reason: 'EMPTY' })
    expect(readdirSync(dir)).toEqual([])
  })

  it('test_image_size_cap_streamed: one byte over the cap stops the read and removes the file', async () => {
    const chunks = [bytes(600), bytes(400), bytes(1), bytes(600), bytes(600)]
    let pulled = 0
    const counted = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled < chunks.length) controller.enqueue(chunks[pulled++])
        else controller.close()
      },
    }, { highWaterMark: 0 })
    const result = await streamToFile(counted, file, { ...LIMITS, declaredBytes: 5000 })
    expect(result).toEqual({ ok: false, reason: 'TOO_LARGE' })
    expect(pulled).toBeLessThanOrEqual(4) // stopped early: the rest was never asked for
    expect(existsSync(file)).toBe(false)
  })

  it('exactly the cap is accepted', async () => {
    expect(await streamToFile(body([bytes(1000)]), file, LIMITS)).toMatchObject({ ok: true, bytes: 1000 })
  })

  it('test_body_exceeds_declared_length: more than Content-Length said is refused even under the cap', async () => {
    const result = await streamToFile(body([bytes(50), bytes(51)]), file, { ...LIMITS, declaredBytes: 100 })
    expect(result).toEqual({ ok: false, reason: 'TOO_LARGE' })
    expect(existsSync(file)).toBe(false)
  })

  it('a body that never finishes is given up on at the deadline', async () => {
    const result = await streamToFile(body([bytes(10)], { hang: true }), file, { ...LIMITS, deadlineMs: 60 })
    expect(result).toEqual({ ok: false, reason: 'TIMEOUT' })
    expect(existsSync(file)).toBe(false)
  })

  it('a sender that trickles is given up on as stalled', async () => {
    const result = await streamToFile(body([bytes(4), bytes(4), bytes(4), bytes(4)], { pauseMs: 60 }), file, { ...LIMITS, stallWindowMs: 40, stallMinBytes: 100 })
    expect(result).toEqual({ ok: false, reason: 'STALLED' })
    expect(existsSync(file)).toBe(false)
  })

  it('a stream that errors (the client went away) is FAILED and leaves no file', async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes(10)) },
      pull(controller) { controller.error(new Error('socket closed')) },
    })
    expect(await streamToFile(broken, file, LIMITS)).toEqual({ ok: false, reason: 'FAILED' })
    expect(existsSync(file)).toBe(false)
  })

  it('never overwrites a file that already exists', async () => {
    writeFileSync(file, 'keep me')
    expect(await streamToFile(body([bytes(10)]), file, LIMITS)).toEqual({ ok: false, reason: 'FAILED' })
    expect(readFileSync(file, 'utf8')).toBe('keep me')
  })
})

describe('createSemaphore — one job at a time, a bounded line (F4)', () => {
  const gate = () => {
    let open!: () => void
    const done = new Promise<void>((resolve) => { open = resolve })
    return { open, done }
  }

  it('runs up to the limit, queues up to maxWaiting in order, and refuses the next one', async () => {
    const semaphore = createSemaphore(1, 2)
    const first = gate()
    const order: string[] = []
    const a = semaphore.run(async () => { order.push('a'); await first.done })
    const b = semaphore.run(async () => { order.push('b') })
    const c = semaphore.run(async () => { order.push('c') })
    await Promise.resolve()
    expect([semaphore.active(), semaphore.waiting()]).toEqual([1, 2])
    await expect(semaphore.run(async () => { order.push('refused') })).rejects.toBeInstanceOf(QueueFullError)
    first.open()
    await Promise.all([a, b, c])
    expect(order).toEqual(['a', 'b', 'c'])
    expect([semaphore.active(), semaphore.waiting()]).toEqual([0, 0])
  })

  it('gives the permit back when a job throws', async () => {
    const semaphore = createSemaphore(1, 0)
    await expect(semaphore.run(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(await semaphore.run(async () => 'next')).toBe('next')
  })
})

describe('createSlotPool — test_concurrency_caps', () => {
  it('at most 2 for one user and 3 in all; a slot given back can be taken again', () => {
    const pool = createSlotPool(3, 2)
    const a1 = pool.acquire('user:a')
    const a2 = pool.acquire('user:a')
    expect(a1 && a2).toBeTruthy()
    expect(pool.acquire('user:a')).toBeNull()
    const b1 = pool.acquire('user:b')
    expect(b1).toBeTruthy()
    expect(pool.acquire('user:b')).toBeNull() // the pool is full
    expect(pool.acquire('user:c')).toBeNull()
    a1?.()
    a1?.() // giving back twice counts once
    expect(pool.inUse()).toBe(2)
    expect(pool.acquire('user:c')).toBeTruthy()
    expect(pool.acquire('user:b')).toBeNull()
  })
})
