/**
 * Status notices — the store's in-process memory, kept on globalThis.
 *
 * Next.js can load a module more than once in one process (instrumentation.ts
 * and the route handlers are separate bundles), so a plain module variable may
 * exist twice. Everything the store remembers between requests lives here
 * instead, so every copy of the code shares it.
 *
 * INVARIANT: correctness never depends on this memory. Two writers are kept
 * apart by the database lock (NOTICE_STORE_LOCK) and the import by its marker
 * row; this is only a cache, a last good copy and a "run once" memo.
 */

import type { Notice } from "@/lib/status-notices";

/** The pg_advisory_xact_lock key taken by every notice write and by the legacy import. */
export const NOTICE_STORE_LOCK = BigInt("720311202612030001");

export interface NoticeStoreState {
  /** The last database read, served for a short time. */
  cache: { at: number; notices: Notice[] } | null;
  /** The last list known to be true: served for as long as the database cannot be read. */
  lastGood: Notice[] | null;
  /** The database read in progress, shared by everyone who asks meanwhile. */
  inFlight: Promise<Notice[]> | null;
  /** Counts writes, so a read that started before a write never overwrites what the write left. */
  writes: number;
  /** True once the import marker row has been seen or written: the database is the source of truth. */
  markerSeen: boolean;
  /** The finished import of this process (its marker), or null. */
  importResult: unknown;
  importPromise: Promise<unknown> | null;
  importFailedAt: number | null;
  /** When a failing read was last logged (at most one line a minute). */
  lastLogAt: number;
  /** The last good copy as this process last wrote it to disk (lib/status-notices-lastgood.ts), or null. */
  savedJson: string | null;
  /** The write of the last good copy in progress; the next one runs after it. Never rejects. */
  saving: Promise<void>;
  /** When a failed write of the last good copy was last logged. */
  saveLogAt: number;
}

type Holder = { __statusNotices?: NoticeStoreState };

export function noticeState(): NoticeStoreState {
  const holder = globalThis as Holder;
  holder.__statusNotices ??= {
    cache: null,
    lastGood: null,
    inFlight: null,
    writes: 0,
    markerSeen: false,
    importResult: null,
    importPromise: null,
    importFailedAt: null,
    lastLogAt: 0,
    savedJson: null,
    saving: Promise.resolve(),
    saveLogAt: 0,
  };
  return holder.__statusNotices;
}

/** Resolves with the promise's value, or with `fallback` once `ms` have passed or it rejects. Never rejects. */
export function settleWithin<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(fallback); },
    );
  });
}
