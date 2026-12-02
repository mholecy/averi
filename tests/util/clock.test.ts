import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import { monotonicNow } from '../../src/util/clock.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('monotonicNow: elapsed time, which a wall clock set under the process does not move', () => {
  it('follows the host\'s monotonic clock, not the wall clock: set back an hour or forward a day, it reads the same', () => {
    useVirtualTime();
    const before = monotonicNow();
    vi.setSystemTime(Date.now() - 3_600_000);
    expect(monotonicNow()).toBe(before);
    vi.setSystemTime(Date.now() + 86_400_000);
    expect(monotonicNow()).toBe(before);
    vi.advanceTimersByTime(250);
    expect(monotonicNow() - before).toBe(250);
  });
});
