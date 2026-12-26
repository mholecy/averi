import { ANDROID, IOS, type KnownFile } from './known.js';

// No targets and no form, so no row.

export const held: KnownFile = {
  family: 'held',
  known: {},
  counts: {
    [`${ANDROID}/held-no.xml`]: 0,
    [`${ANDROID}/held-no-spinner.xml`]: 0,
    [`${IOS}/held-no.idb.json`]: 0,
    [`${IOS}/held-no.wda.json`]: 0,
    [`${IOS}/held-no-spinner.idb.json`]: 0,
    [`${IOS}/held-no-spinner.wda.json`]: 0,
    [`${IOS}/held-spinners.idb.json`]: 0,
    [`${IOS}/held-spinners.wda.json`]: 0,
  },
};
