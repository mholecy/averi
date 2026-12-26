import { join } from 'node:path';
import { acquireLock } from '../../scripts/mutation/lock.js';

/**
 * What it takes is never released: on a busy host the other process may ask late, and would rightly get a lock let go
 * by then.
 * node --import tsx tests/helpers/lock-racer.ts <dir> <first start, wall ms> <trials> <every ms>
 */
const [dir, firstStart, trials, everyMs] = process.argv.slice(2);
const results: string[] = [];
const spinUntil = (at: number): void => {
  while (Date.now() < at) {
  }
};
for (let i = 0; i < Number(trials); i++) {
  spinUntil(Number(firstStart) + i * Number(everyMs));
  const got = acquireLock(join(dir, `lock-${i}`), { checkout: `/racer${process.pid}`, groups: ['core'] }, {
    wallNow: () => Date.now(),
    pid: process.pid,
    every: () => () => {},
    warn: () => {},
  });
  results.push('lock' in got ? 'held' : 'refused');
}
console.log(JSON.stringify(results));
