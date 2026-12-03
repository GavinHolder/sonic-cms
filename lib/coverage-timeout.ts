/**
 * One time limit for reading the coverage map list, shared by every caller that
 * must not wait on a slow database (the public status page and posting a notice).
 */

export const COVERAGE_READ_TIMEOUT_MS = 2000;

/**
 * `pending`, or a rejection once COVERAGE_READ_TIMEOUT_MS has passed.
 * If the time limit wins, `pending` may still fail later: that is swallowed here,
 * so it is never an unhandled rejection.
 */
export async function withinCoverageTimeout<T>(pending: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  pending.catch(() => undefined);
  try {
    const slow = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Coverage map read timed out")), COVERAGE_READ_TIMEOUT_MS);
    });
    return await Promise.race([pending, slow]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
