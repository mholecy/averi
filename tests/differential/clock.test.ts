import { afterEach, describe, expect, it, vi } from 'vitest';
import { installVirtualClock, resetClock, elapsedNow } from '../../scripts/differential/clock.js';
import { sleep } from '../../src/util/sleep.js';

// Virtual time: averi's one sleep owner moves the clock and returns at once; any other timer stays real.

describe('installVirtualClock', () => {
  it('a 30 s sleep of util/sleep.ts returns at once and moves Date.now and performance.now by 30 s; resetClock starts it over', async () => {
    installVirtualClock();
    resetClock();
    const before = Date.now();
    const elapsed = performance.now();
    const wall = elapsedNow();
    await sleep(30_000);
    expect([Date.now() - before, performance.now() - elapsed, elapsedNow() - wall < 1_000]).toEqual([30_000, 30_000, true]);
    resetClock();
    expect(Date.now()).toBe(before);
  });

  it('a timer set anywhere else is real: it neither moves the clock nor fires early', async () => {
    installVirtualClock();
    resetClock();
    const before = Date.now();
    const elapsed = performance.now();
    const wall = elapsedNow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([Date.now() - before, performance.now() - elapsed, elapsedNow() - wall >= 45]).toEqual([0, 0, true]);
  });
});

describe('elapsedNow: the run\'s own timing, on the real elapsed clock', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a wall clock stepped an hour under the run does not move it; real time does', async () => {
    // Loaded under faked clocks, so the clocks it captures before any virtual clock are the fakes the test moves.
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    vi.resetModules();
    const { elapsedNow: fresh } = await import('../../scripts/differential/clock.js');
    const before = fresh();
    vi.setSystemTime(Date.now() + 3_600_000);
    expect(fresh() - before).toBe(0);
    vi.advanceTimersByTime(250);
    expect(fresh() - before).toBe(250);
  });
});
