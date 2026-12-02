import { vi } from 'vitest';

type Faked = NonNullable<NonNullable<Parameters<typeof vi.useFakeTimers>[0]>['toFake']>;

/**
 * VIRTUAL TIME for a test whose code measures elapsed time: fakes the wall clock (`Date`) and the elapsed clock
 * (`performance`, which src/util/clock.ts#monotonicNow reads) together, with whatever timers the file needs besides.
 * Move both with `vi.advanceTimersByTime` (tests/helpers/sleep-recorder.ts does it for every sleep), and stamp a
 * deadline or a handed read with `performance.now()`. `vi.setSystemTime` moves the wall clock alone: a step of it is
 * a wall clock set under the process, which no elapsed time may see.
 *
 * The two start far apart — `performance` at 0, `Date` at the epoch's milliseconds — so code that mixes them (a stamp
 * on one, a reading on the other) is out by decades and fails its test at once.
 */
export function useVirtualTime(...also: Faked): void {
  vi.useFakeTimers({ toFake: [...also, 'Date', 'performance'] });
}
