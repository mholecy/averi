import { ANDROID, IOS, type KnownFile } from './known.js';

export const text: KnownFile = {
  family: 'text',
  known: Object.fromEntries([
  ]),
  counts: {
    [`${ANDROID}/text-sample.xml`]: 40,
    [`${ANDROID}/text-under-bar.xml`]: 13,
    [`${ANDROID}/text-nav-cut.xml`]: 4,
    [`${IOS}/text-sample.idb.json`]: 40,
    [`${IOS}/text-sample.wda.json`]: 40,
    [`${IOS}/text-under-bar.idb.json`]: 13,
    [`${IOS}/text-under-bar.wda.json`]: 13,
  },
};
