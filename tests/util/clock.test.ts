import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { codeOf, repoFiles, ROOT } from '../helpers/comments.js';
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

/**
 * Every file of src/ and scripts/ whose code (comments left out) reads the wall clock as a number, and why: each a date,
 * or the installer of a virtual clock. A deadline or an elapsed time is on src/util/clock.ts#monotonicNow; a file that
 * needs a date it does not list is added here with its reason.
 */
const WALL_CLOCK_READERS: Readonly<Record<string, string>> = {
  'src/adapters/ios.ts': "the log window's start is a date: `log show --start` reads the host's wall time",
  'scripts/differential/clock.ts': 'driveBothClocks replaces Date.now with the virtual time and puts the real one back; it reads no time off it',
  'scripts/differential/run.ts': "the default out dir's name is stamped with the date",
  'scripts/truth/run-case.ts': "readAt is compared with the device's log epoch, and the date names a kept screenshot",
  'scripts/mutation/mutate.ts': "the mutation lock's heartbeat is a date another process reads (scripts/mutation/lock.ts)",
  'scripts/truth/device-state.ts': 'a device read is dated (its ISO `t`); its strokes are timed on the elapsed clock',
};

/**
 * The wall clock read as a number: `Date.now` (spaced or not), `Date['now']` (any quote), a date's `.getTime()`, and
 * `+new Date`. A `Date[]` type is no read.
 */
const WALL_CLOCK_READ = /\bDate\s*\.\s*now\b|\bDate\s*\[\s*['"`]|\.getTime\s*\(|\+\s*new\s+Date\b/;

describe('the wall clock is read for dates only', () => {
  it('the wall clock is read in the code of src/ and scripts/ only by the files listed with their reason, and each listed file still reads it', () => {
    const readers = repoFiles()
      .filter((f) => /^(src|scripts)\//.test(f) && /\.(ts|mts|js|mjs)$/.test(f))
      .filter((f) => WALL_CLOCK_READ.test(codeOf(f, readFileSync(join(ROOT, f), 'utf8'))));
    expect(readers.sort()).toEqual(Object.keys(WALL_CLOCK_READERS).sort());
  });

  it('the pattern holds every form of a wall-clock read, and not a date built or parsed', () => {
    const reads = ['Date.now()', 'Date . now()', "Date['now']()", 'new Date().getTime()', 'stamp.getTime ()', '+new Date()', '+ new Date'];
    expect(reads.filter((r) => !WALL_CLOCK_READ.test(r))).toEqual([]);
    const dates = ['new Date(ms).toISOString()', "Date.parse('2026-11-10')", 'Date.UTC(2026, 0, 1)', 'now = monotonicNow', 'nowDate.nowhere', 'stamps: readonly Date[]', 'Date [] | undefined'];
    expect(dates.filter((d) => WALL_CLOCK_READ.test(d))).toEqual([]);
  });
});
