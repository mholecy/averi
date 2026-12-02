import { tempRoot } from './temp-root.js';

/** The mutation run (vitest.mutation.config.ts): one temporary root, removed at the end; a leftover is not refused. */
export default tempRoot({ refuse: false });
