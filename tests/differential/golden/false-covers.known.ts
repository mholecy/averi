import { ANDROID, IOS, type KnownFile } from './known.js';

export const falseCovers: KnownFile = {
  family: 'false-covers',
  known: {},
  counts: {
    [`${ANDROID}/own-parts.xml`]: 11,
    [`${IOS}/own-parts.idb.json`]: 11,
    [`${IOS}/own-parts.wda.json`]: 11,
    [`${IOS}/toolbar-dismiss.idb.json`]: 35,
    [`${IOS}/toolbar-dismiss.wda.json`]: 35,
    [`${IOS}/toolbar-dismiss-bar.idb.json`]: 35,
    [`${IOS}/toolbar-dismiss-bar.wda.json`]: 35,
    [`${IOS}/toolbar-dismiss-short.idb.json`]: 35,
    [`${IOS}/toolbar-dismiss-short.wda.json`]: 35,
    [`${IOS}/tap-catcher-beneath.idb.json`]: 12,
    [`${IOS}/tap-catcher-beneath.wda.json`]: 12,
    [`${IOS}/tap-catcher-stacked.idb.json`]: 12,
    [`${IOS}/tap-catcher-stacked.wda.json`]: 12,
    [`${IOS}/tap-catcher-beneath-flat.idb.json`]: 12,
    [`${IOS}/tap-catcher-beneath-flat.wda.json`]: 12,
  },
};
