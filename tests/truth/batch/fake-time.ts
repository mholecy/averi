import { vi } from 'vitest';

// The batch tests' fake time (T2c): a budget or a bound raced against a wait is decided by the times the test gives,
// never by a stall of the machine. setTimeout, clearTimeout, Date and performance are faked — the abort's judging
// budget is elapsed time, read off src/util/clock.ts#monotonicNow — and advanceUntil advances them 1 ms at a time, so
// it stops at the first moment its condition holds. `vi.setSystemTime` steps the wall clock alone: a wall clock set
// under the run, which no budget may see. Each test file restores real timers in an afterEach too: a test hung past
// vitest's timeout leaves none faked.

/** An abort's longest fake wait in these tests: a 300 ms budget, a 400 ms restore or end, kill graces — under 1 s. */
export const ABORT_FAKE_MS = 1000;
/** A whole fake batch's longest: a 400 ms late end beside a 120 ms judge, and its steps — under 2 s. */
export const BATCH_FAKE_MS = 2000;

/** `body` with setTimeout, clearTimeout, Date and performance faked; real timers back when it returns. */
export async function onFakeTime<T>(body: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  const value = await body();
  vi.useRealTimers();
  return value;
}

/** Fake time advanced 1 ms at a time until `done()`; still not done after `capMs`: throws `what` and the cap. */
export async function advanceUntil(done: () => boolean, capMs: number, what: string): Promise<void> {
  for (let ms = 0; ms < capMs && !done(); ms++) await vi.advanceTimersByTimeAsync(1);
  if (!done()) throw new Error(`${what} within ${capMs} ms of fake time`);
}
