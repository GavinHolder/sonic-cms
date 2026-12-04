/**
 * Bounded concurrency for heavy media work (image re-encoding, upload slots).
 *
 * Pure in-process helpers: no timers, no I/O.
 *
 * INVARIANTS:
 * 1. A semaphore never runs more than `limit` jobs at once and never holds more
 *    than `maxWaiting` waiting jobs: one more is refused at once (QueueFullError),
 *    it is never queued without bound.
 * 2. A slot or a permit is always given back, whether the job resolves or throws.
 * 3. Waiting jobs start in the order they arrived.
 *
 * ASSUMPTION: one server process. With more than one, every limit here is per
 * process (the same as the in-memory rate limiter).
 */

/** Thrown by Semaphore#run when the waiting line is full. Nothing was started. */
export class QueueFullError extends Error {
  constructor() {
    super("Too much work is waiting already.");
    this.name = "QueueFullError";
  }
}

export interface Semaphore {
  /** Run `job` when a permit is free. Rejects with QueueFullError when `maxWaiting` jobs are already waiting. */
  run<T>(job: () => Promise<T>): Promise<T>;
  active(): number;
  waiting(): number;
}

export function createSemaphore(limit: number, maxWaiting: number): Semaphore {
  let active = 0;
  const queue: Array<() => void> = [];
  const release = () => {
    active -= 1;
    queue.shift()?.();
  };
  return {
    async run<T>(job: () => Promise<T>): Promise<T> {
      if (active >= limit) {
        if (queue.length >= maxWaiting) throw new QueueFullError();
        await new Promise<void>((resolve) => queue.push(resolve));
      }
      active += 1;
      try {
        return await job();
      } finally {
        release();
      }
    },
    active: () => active,
    waiting: () => queue.length,
  };
}

export interface SlotPool {
  /** Take one slot for `key`, or null when the key or the whole pool is full. Call the returned function once to give it back. */
  acquire(key: string): (() => void) | null;
  inUse(): number;
}

/** At most `perKey` slots for one key and `total` for all keys together. Never waits. */
export function createSlotPool(total: number, perKey: number): SlotPool {
  const byKey = new Map<string, number>();
  let inUse = 0;
  return {
    acquire(key: string) {
      const mine = byKey.get(key) ?? 0;
      if (inUse >= total || mine >= perKey) return null;
      inUse += 1;
      byKey.set(key, mine + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        inUse -= 1;
        const left = (byKey.get(key) ?? 1) - 1;
        if (left <= 0) byKey.delete(key);
        else byKey.set(key, left);
      };
    },
    inUse: () => inUse,
  };
}
