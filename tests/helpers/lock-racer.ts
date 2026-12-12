import { join } from 'node:path';
import { acquireLock } from '../../scripts/mutation/lock.js';

/**
 * One of two processes racing for scripts/mutation/lock.ts#acquireLock (tests/mutation/lock.test.ts): for each trial
 * it spins until that trial's wall-clock start, so both processes ask for the lock in the same millisecond, then holds
 * what it got for `holdMs` and releases it. Trial i's lock is `lock-<i>` in `dir`, which the test may have filled with
 * a stale lock beforehand (a take-over race). Prints one JSON array: per trial, `held` or `refused`.
 *
 *   node --import tsx tests/helpers/lock-racer.ts <dir> <first start, wall ms> <trials> <every ms> <hold ms>
 */
const [dir, firstStart, trials, everyMs, holdMs] = process.argv.slice(2);
const results: string[] = [];
const spinUntil = (at: number): void => {
  while (Date.now() < at) {
    // The start is a wall-clock date both processes share.
  }
};
for (let i = 0; i < Number(trials); i++) {
  const start = Number(firstStart) + i * Number(everyMs);
  spinUntil(start);
  const got = acquireLock(join(dir, `lock-${i}`), { checkout: `/racer${process.pid}`, groups: ['core'] }, {
    wallNow: () => Date.now(),
    pid: process.pid,
    every: () => () => {},
    warn: () => {},
  });
  results.push('lock' in got ? 'held' : 'refused');
  spinUntil(start + Number(holdMs));
  if ('lock' in got) got.lock.release();
}
console.log(JSON.stringify(results));
