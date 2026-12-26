import { ANDROID, ANDROID_37, IOS, type KnownFile } from './known.js';

export const base: KnownFile = {
  family: 'base',
  known: {},
  counts: {
    [`${ANDROID}/open.xml`]: 12,
    [`${ANDROID_37}/open.xml`]: 12,
    [`${ANDROID}/card-tall.xml`]: 3,
    [`${ANDROID}/open-disabled.xml`]: 0,
    [`${IOS}/open.idb.json`]: 12,
    [`${IOS}/open.wda.json`]: 12,
    [`${IOS}/card-tall.idb.json`]: 3,
    [`${IOS}/card-tall.wda.json`]: 3,
    [`${IOS}/open-disabled.idb.json`]: 0,
    [`${IOS}/open-disabled.wda.json`]: 0,
  },
};
