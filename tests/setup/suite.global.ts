import { tempRoot } from './temp-root.js';

/** The suite's run (vitest.config.ts): one temporary root, removed at the end, and a leftover fails the run. */
export default tempRoot({ refuse: true });
