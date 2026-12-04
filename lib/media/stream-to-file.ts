/**
 * Write a request body to a new file while counting what actually arrives.
 *
 * Server only. The caller decides what the bytes are afterwards (from `head`);
 * nothing here trusts a header beyond using the declared length as an upper bound.
 *
 * INVARIANTS:
 * 1. Never more than `maxBytes` (and never more than the declared length) is
 *    written: the first byte over either limit stops the read.
 * 2. Every failure removes the file. A file exists afterwards only for `ok: true`.
 * 3. The file is created new (`wx`): an existing path is never overwritten.
 * 4. It always settles: a body that stops sending is given up on (`deadlineMs`
 *    for the whole body, `stallMinBytes` per `stallWindowMs`).
 */

import { open, unlink } from "fs/promises";

export type StreamFailure = "EMPTY" | "TOO_LARGE" | "TIMEOUT" | "STALLED" | "FAILED";

export interface StreamLimits {
  /** Hard cap on the bytes accepted. */
  maxBytes: number;
  /** The request's Content-Length. More than this arriving is refused. */
  declaredBytes: number;
  /** The whole body must arrive within this long. */
  deadlineMs: number;
  /** Fewer than `stallMinBytes` in one window of this length is a stalled sender. */
  stallWindowMs: number;
  stallMinBytes: number;
  /** How many leading bytes to hand back for type detection. */
  headBytes: number;
}

export type StreamResult = { ok: true; bytes: number; head: Uint8Array } | { ok: false; reason: StreamFailure };

/**
 * ASSUMPTIONS:
 * 1. `filePath` is a server-made path inside a directory that exists; it never
 *    contains anything a client sent.
 * 2. `body` is the untouched request stream (null = no body at all).
 *
 * FAILURE MODES:
 * - No body, or a body of zero bytes → EMPTY.
 * - More than `maxBytes`, or more than was declared → TOO_LARGE; reading stops at once.
 * - The deadline passes → TIMEOUT. Too little arrives in a window → STALLED.
 * - The client goes away, or the disk refuses the write → FAILED.
 * In every one of these the partly written file is removed.
 */
export async function streamToFile(body: ReadableStream<Uint8Array> | null, filePath: string, limits: StreamLimits): Promise<StreamResult> {
  if (body === null) return { ok: false, reason: "EMPTY" };
  const reader = body.getReader();
  const handle = await open(filePath, "wx", 0o640).catch(() => null);
  if (handle === null) {
    await reader.cancel().catch(() => undefined);
    return { ok: false, reason: "FAILED" };
  }

  let bytes = 0;
  let windowBytes = 0;
  let stopped: StreamFailure | null = null;
  const stop = (reason: StreamFailure) => {
    stopped ??= reason;
    void reader.cancel().catch(() => undefined);
  };
  const deadline = setTimeout(() => stop("TIMEOUT"), limits.deadlineMs);
  const stall = setInterval(() => {
    if (windowBytes < limits.stallMinBytes) stop("STALLED");
    windowBytes = 0;
  }, limits.stallWindowMs);

  const head: Uint8Array[] = [];
  let headLength = 0;
  let failure: StreamFailure | null = null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (stopped !== null || done) break;
      bytes += value.byteLength;
      windowBytes += value.byteLength;
      if (bytes > limits.maxBytes || bytes > limits.declaredBytes) {
        stop("TOO_LARGE");
        break;
      }
      if (headLength < limits.headBytes) {
        const part = value.subarray(0, limits.headBytes - headLength);
        head.push(part);
        headLength += part.byteLength;
      }
      await handle.write(value);
    }
  } catch {
    failure = "FAILED";
  } finally {
    clearTimeout(deadline);
    clearInterval(stall);
    await handle.close().catch(() => undefined);
  }

  failure = stopped ?? failure ?? (bytes === 0 ? "EMPTY" : null);
  if (failure !== null) {
    await unlink(filePath).catch(() => undefined);
    return { ok: false, reason: failure };
  }
  return { ok: true, bytes, head: Buffer.concat(head) };
}
