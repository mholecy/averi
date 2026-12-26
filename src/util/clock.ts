/** For deadlines and elapsed time: `Date.now()` can step under a running process. A reading is no date. */
export const monotonicNow = (): number => performance.now();
