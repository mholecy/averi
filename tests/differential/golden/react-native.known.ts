import { ADB_STROKE, ANDROID_RN, ANDROID_RN_37, ANDROID_RN_DEV, IDB_STROKE, IOS_RN, keys, type KnownFile } from './known.js';

const IDB_COVER_UNSEEN = 'residual:ADR 0015 residual 4 — idb lists no bare React Native View, and reads a cover above its top-bar line as the bar';
const BANNER_IDB = `${IOS_RN}/rn-banner.idb.json`;
const BANNER_ANDROID = `${ANDROID_RN}/rn-banner.xml`;
const BANNER_ROLE = `${ANDROID_RN}/rn-banner-role.xml`;

const WRAPPER = `${ANDROID_RN}/rn-wrapper.xml`;
const ROW = `${ANDROID_RN}/rn-row.xml`;
const ROW_37 = `${ANDROID_RN_37}/rn-row.xml`;
const ROW_DEV = `${ANDROID_RN_DEV}/rn-row.xml`;
const WRAPPER_IDB = `${IOS_RN}/rn-wrapper.idb.json`;
const ROW_WDA = `${IOS_RN}/rn-row.wda.json`;
const ROW_IDB = `${IOS_RN}/rn-row.idb.json`;
const ROW_REACHED = ['P', 'H', 'T', 'B', 'W', 'L', 'N', 'S', 'M'];
const OFFSET_WRAPPER = 'residual:ADR 0015 residual 6 — a wrapper that starts inside its content reads as drawn over it';
const IDB_VIEW_UNLISTED = 'residual:ADR 0015 residual 4 — idb lists no bare React Native View, and nothing inside an accessible one';
const SAME_COLOUR_COVER = 'residual:ADR 0024 residual 8 — a cover in its row\'s own colour';

export const reactNative: KnownFile = {
  family: 'react-native',
  known: Object.fromEntries([
    ...(['T', 'U', 'C'] as const).flatMap((t) => [
      [`${BANNER_IDB} ${t} tap`, { cls: 'Tapped', kind: 'Tapped' as const, calls: [`idb ui tap 201 ${({ T: 142, U: 322, C: 502 } as const)[t]}`], note: 'idb: the cover is not listed, or read as the top bar', as: IDB_COVER_UNSEEN }] as const,
      [`${BANNER_IDB} ${t} colour`, { cls: 'passed on #263238', kind: 'PASS' as const, calls: [], note: 'idb: the cover is not listed, or read as the top bar', as: IDB_COVER_UNSEEN }] as const,
    ]),
    ...keys(WRAPPER, ['O'], ['tap'], { cls: 'not tapped', kind: 'refused', calls: [], note: 'refused under its own wrapper, the reply saying it may be one', as: OFFSET_WRAPPER }),
    ...keys(WRAPPER, ['O'], ['colour'], { cls: 'failed', kind: 'FAIL', calls: [], note: 'fails closed naming its own wrapper, saying it may be one', as: OFFSET_WRAPPER }),
    ...keys(WRAPPER, ['O'], ['scroll_until'], { cls: 'stopped', kind: 'refused', calls: [ADB_STROKE, ADB_STROKE, 'adb shell input swipe 540 444 540 1110 667'], note: 'strokes to clear its own wrapper, then fails', as: OFFSET_WRAPPER }),
    ...([['K', '201 674', '#263238'], ['V', '201 758', '#BFAEE0'], ['I', '318 758', '#1F2933']] as const).flatMap(([t, at, seen]) => [
      [`${WRAPPER_IDB} ${t} tap`, { cls: 'Tapped', kind: 'Tapped' as const, calls: [`idb ui tap ${at}`], note: 'idb: the cover is not listed', as: IDB_VIEW_UNLISTED }] as const,
      [`${WRAPPER_IDB} ${t} colour`, { cls: `passed on ${seen}`, kind: 'PASS' as const, calls: [], note: 'idb: the cover is not listed', as: IDB_VIEW_UNLISTED }] as const,
    ]),
    ...keys(WRAPPER_IDB, ['A'], ['tap'], { cls: 'not tapped', kind: 'not found', calls: [], note: 'idb: the target is not listed, its wrapper being one accessibility element', as: IDB_VIEW_UNLISTED }),
    ...keys(WRAPPER_IDB, ['A'], ['colour'], { cls: 'failed', kind: 'not found', calls: [], note: 'idb: the target is not listed, its wrapper being one accessibility element', as: IDB_VIEW_UNLISTED }),
    ...keys(WRAPPER_IDB, ['A'], ['scroll_until'], { cls: 'stopped', kind: 'not found', calls: [IDB_STROKE, IDB_STROKE], note: 'idb: the target is not listed, its wrapper being one accessibility element', as: IDB_VIEW_UNLISTED }),
    ...keys(ROW, ['S'], ['colour'], { cls: 'failed', kind: 'FAIL', calls: [], note: 'fails closed naming the cover, seen drawn over the row by what it shows past the row\'s edge', as: SAME_COLOUR_COVER }),
    ...keys(ROW_37, ['S'], ['colour'], { cls: 'failed', kind: 'FAIL', calls: [], note: 'fails closed naming the cover, as on API 33; rn-wrapper\'s O is right here', as: SAME_COLOUR_COVER }),
    ...keys(ROW_DEV, ['S'], ['colour'], { cls: 'failed', kind: 'FAIL', calls: [], note: 'fails closed naming the cover, as in the release build', as: SAME_COLOUR_COVER }),
    ...keys(ROW_WDA, ['S'], ['colour'], { cls: 'failed', kind: 'FAIL', calls: [], note: 'fails closed naming the cover, as on Android', as: SAME_COLOUR_COVER }),
    ...keys(ROW_IDB, ROW_REACHED, ['tap'], { cls: 'not tapped', kind: 'not found', calls: [], note: 'idb: the row, a bare View, is not listed', as: IDB_VIEW_UNLISTED }),
    ...keys(ROW_IDB, ROW_REACHED, ['colour'], { cls: 'failed', kind: 'not found', calls: [], note: 'idb: the row, a bare View, is not listed', as: IDB_VIEW_UNLISTED }),
    ...keys(ROW_IDB, ROW_REACHED, ['scroll_until'], { cls: 'stopped', kind: 'not found', calls: [IDB_STROKE, IDB_STROKE], note: 'idb: the row, a bare View, is not listed', as: IDB_VIEW_UNLISTED }),
    ...keys(ROW_IDB, ['K'], ['tap', 'colour'], { cls: 'not in the tree', kind: 'not found', calls: [], note: 'idb: the row, a bare View, is not listed', as: IDB_VIEW_UNLISTED }),
  ]),
  counts: {
    [`${ANDROID_RN}/rn-field.xml`]: 11,
    [`${ANDROID_RN}/rn-format.xml`]: 9,
    [`${ANDROID_RN}/rn-format-eager.xml`]: 9,
    [BANNER_ANDROID]: 6,
    [BANNER_ROLE]: 6,
    [WRAPPER]: 30,
    [ROW]: 29,
    [`${ANDROID_RN}/rn-rtl.xml`]: 7,
    [`${ANDROID_RN_37}/rn-banner.xml`]: 6,
    [`${ANDROID_RN_37}/rn-banner-role.xml`]: 6,
    [`${ANDROID_RN_37}/rn-wrapper.xml`]: 30,
    [ROW_37]: 29,
    [`${ANDROID_RN_37}/rn-rtl.xml`]: 7,
    [`${ANDROID_RN_DEV}/rn-field.xml`]: 11,
    [`${ANDROID_RN_DEV}/rn-wrapper.xml`]: 30,
    [ROW_DEV]: 29,
    [`${IOS_RN}/rn-field.idb.json`]: 11,
    [`${IOS_RN}/rn-field.wda.json`]: 11,
    [`${IOS_RN}/rn-format.idb.json`]: 9,
    [`${IOS_RN}/rn-format.wda.json`]: 9,
    [`${IOS_RN}/rn-format-eager.idb.json`]: 9,
    [`${IOS_RN}/rn-format-eager.wda.json`]: 9,
    [BANNER_IDB]: 6,
    [`${IOS_RN}/rn-banner.wda.json`]: 6,
    [WRAPPER_IDB]: 30,
    [`${IOS_RN}/rn-wrapper.wda.json`]: 30,
    [ROW_IDB]: 29,
    [ROW_WDA]: 29,
    [`${ANDROID_RN}/rn-spinner.xml`]: 0,
    [`${ANDROID_RN}/rn-disabled.xml`]: 0,
    [`${IOS_RN}/rn-spinner.idb.json`]: 0,
    [`${IOS_RN}/rn-spinner.wda.json`]: 0,
    [`${IOS_RN}/rn-disabled.idb.json`]: 0,
    [`${IOS_RN}/rn-disabled.wda.json`]: 0,
  },
};
