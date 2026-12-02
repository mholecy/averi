import { vi } from 'vitest';

/**
 * The suite's virtual time is a faked Date: a test fakes it (vi.useFakeTimers with `toFake: ['Date']`) and its sleeps
 * move it (sleep-recorder.ts), so a deadline plays out in milliseconds. src/util/clock.ts#monotonicNow, the host's
 * monotonic clock in production, follows that Date in every test file here (a setup file of vitest.config.ts and
 * vitest.mutation.config.ts), so the deadlines and elapsed times measured on it play out the same. A test of what the
 * monotonic clock is FOR — a wall clock set back or forward under a poll or a hand-off — unmocks it
 * (`vi.unmock('../../src/util/clock.js')`) and fakes `performance` beside Date: tests/ui-tree/read-tree.test.ts,
 * tests/ui-tree/read-handoff.test.ts, tests/util/clock.test.ts.
 */
vi.mock('../../src/util/clock.js', () => ({ monotonicNow: () => Date.now() }));
