import { vi } from 'vitest';

/**
 * Yields a macrotask, so a poll that never leaves the microtask queue cannot starve a fake that reacts on a real timer.
 */
export const sleeps: number[] = [];

export const sleep = async (ms: number): Promise<void> => {
  sleeps.push(ms);
  if (vi.isFakeTimers()) vi.advanceTimersByTime(ms);
  await new Promise((r) => setTimeout(r, 0));
};

export const resetSleeps = (): void => {
  sleeps.length = 0;
};
