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
 * Every file of src/ and scripts/ whose code (comments left out) reads the wall clock's `Date.now`, and why: each a
 * date, or a clock that drives it. A deadline or an elapsed time is on src/util/clock.ts#monotonicNow; a file that
 * needs a date it does not list is added here with its reason.
 */
const WALL_CLOCK_READERS: Readonly<Record<string, string>> = {
  'src/adapters/ios.ts': "the log window's start is a date: `log show --start` reads the host's wall time",
  'scripts/differential/clock.ts': 'the replay harness installs its virtual time over Date.now and puts the real one back',
  'scripts/differential/run.ts': "the default out dir's name is stamped with the date",
  'scripts/truth/run-case.ts': "readAt is compared with the device's log epoch, and the date names a kept screenshot",
  'scripts/truth/device-state.ts': 'a device read is dated (its ISO `t`); its strokes are timed on the elapsed clock',
};

describe('the wall clock is read for dates only', () => {
  it('no Date.now in the code of src/ or scripts/ outside the files listed with their reason, and each listed file still reads it', () => {
    const readers = repoFiles()
      .filter((f) => /^(src|scripts)\//.test(f) && /\.(ts|mts|js|mjs)$/.test(f))
      .filter((f) => /\bDate\.now\b/.test(codeOf(f, readFileSync(join(ROOT, f), 'utf8'))));
    expect(readers.sort()).toEqual(Object.keys(WALL_CLOCK_READERS).sort());
  });
});
