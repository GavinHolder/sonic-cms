// Timing for "this runs in linear time" tests.
//
// One wall-clock sample is not a measure of the code: on a busy machine (CI runners, a full
// parallel test run) the thread is descheduled in the middle of the sample and a 5 ms call reads
// as 60–240 ms. Interference only ever ADDS time, so the fastest of a few samples is the honest
// figure for the code itself, and the bound on it does not have to be loosened:
//  - code that is really linear is fast on at least one sample;
//  - code that backtracks (quadratic or worse on these inputs) is slow on EVERY sample, so the
//    fastest one is still over the bound and the test still fails.

/**
 * The fastest wall-clock time, in ms, of up to `attempts` runs of `work`.
 * Stops at the first run under `enoughMs`, so the passing path costs one run.
 */
export function bestTimeMs(work: () => void, enoughMs: number, attempts = 5): number {
  let best = Infinity
  for (let attempt = 0; attempt < attempts && best >= enoughMs; attempt++) {
    const start = performance.now()
    work()
    best = Math.min(best, performance.now() - start)
  }
  return best
}
