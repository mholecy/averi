import { vi } from 'vitest';

// `performance` is faked with the timers because budgets read src/util/clock.ts#monotonicNow; `vi.setSystemTime` moves
// the wall clock alone.

export const ABORT_FAKE_MS = 1000;
export const BATCH_FAKE_MS = 2000;

export async function onFakeTime<T>(body: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  const value = await body();
  vi.useRealTimers();
  return value;
}

export async function advanceUntil(done: () => boolean, capMs: number, what: string): Promise<void> {
  for (let ms = 0; ms < capMs && !done(); ms++) await vi.advanceTimersByTimeAsync(1);
  if (!done()) throw new Error(`${what} within ${capMs} ms of fake time`);
}
