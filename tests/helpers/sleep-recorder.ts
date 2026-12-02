import { vi } from 'vitest';

/**
 * The one sleep owner (util/sleep.ts), recorded and not waited on. A test
 * file installs it with
 *   vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
 * and pins the DELAY SEQUENCE (`sleeps`) rather than a wall clock — a wall
 * clock is a flake, and the real budgets cost whole seconds. Yields a
 * macrotask so a poll that never leaves the microtask queue cannot starve a
 * fake that reacts on a real timer. Under virtual time
 * (tests/helpers/virtual-time.ts: the clocks faked, never setTimeout, which
 * would hang the yield) each sleep moves both clocks by its own length, so a
 * deadline plays out in virtual time, deterministically. fill.test.ts,
 * keyboard-window.test.ts and keyboard-in-tree.test.ts keep a no-yield
 * recorder of their own on purpose (their fakes never react on a timer), but
 * share this clock rule: every test there runs on virtual time and their
 * recorders advance it, so a fake read takes
 * exactly 0 ms and pollTree's pause after it
 * (ui-tree/read-tree.ts#pauseAfterRead, ADR 0029) is exact.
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
