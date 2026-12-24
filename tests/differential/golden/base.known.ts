import { ANDROID, ANDROID_37, IOS, type KnownFile } from './known.js';

// The base family's ratchet (fixtures/apps/cells/base.json): the open control — no known mismatch; card-tall (D89), one
// tall target in no scroll view — none either (captured on Android, iOS idb and iOS WDA). open-disabled
// (D66): no targets, no row — what each source says of its disabled buttons is pinned in
// tests/adapters/uiautomator-lab-disabled-spinner.test.ts (uiautomator) and tests/adapters/ios-lab-disabled-spinner.test.ts
// (idb, WDA).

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
