import { CHANGED_CELLS, SCROLLED_CELLS } from '../../../scripts/truth/live-changed.js';
import { ANDROID, ANDROID_37, type KnownFile } from './known.js';

const DRAWN_OVER = `${ANDROID}/views-drawn-over.xml`;
const SWAP_DUMPS = [...CHANGED_CELLS, ...SCROLLED_CELLS].flatMap((cell) => [cell, `${cell}-two`]);
const APP_COMPAT_ACTIVITY_DUMPS = ['views-appcompat-toolbar', 'views-appcompat-actionmode'].flatMap((cell) => [cell, `${cell}-two`]);

export const views: KnownFile = {
  family: 'views',
  known: {},
  counts: {
    [`${ANDROID}/views-banner.xml`]: 6,
    [DRAWN_OVER]: 10,
    ...Object.fromEntries([...SWAP_DUMPS, ...APP_COMPAT_ACTIVITY_DUMPS].map((dump) => [`${ANDROID}/${dump}.xml`, 0])),
    [`${ANDROID}/views-autocomplete.xml`]: 0,
    [`${ANDROID}/views-password-reveal.xml`]: 0,
    [`${ANDROID}/views-secure.xml`]: 0,
    [`${ANDROID}/views-nested.xml`]: 0,
    [`${ANDROID_37}/views-banner.xml`]: 6,
    [`${ANDROID_37}/views-drawn-over.xml`]: 10,
    ...Object.fromEntries(['views-autocomplete', 'views-secure', 'views-nested'].map((cell) => [`${ANDROID_37}/${cell}.xml`, 0])),
  },
};
