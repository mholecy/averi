import { ANDROID, ANDROID_37, IDB_STROKE, idbUnmarkedTap, IOS, keys, NOT_YET_IN_TREE, twice, type KnownFile } from './known.js';

const EXPANDED_SHEET = 'residual:ADR 0018 residual 18 — a target beneath a fully expanded sheet is stroked for on the sheet\'s own list';
const ADB_SHEET_STROKE = 'adb shell input swipe 540 1768 540 608 1162';

export const forms: KnownFile = {
  family: 'forms',
  known: Object.fromEntries([
    ...keys(`${IOS}/form-picker.idb.json`, ['name', 'country', 'submit'], ['tap'], idbUnmarkedTap('idb lists only the presented sheet: the tap times out')),
    ...keys(`${IOS}/form-picker.idb.json`, ['name', 'country', 'submit'], ['scroll_until'], { cls: 'swiped 2× beneath the sheet', kind: 'not found', calls: twice(IDB_STROKE), note: 'idb lists only the presented sheet: scroll_until swipes twice beneath it', as: NOT_YET_IN_TREE }),
    ...keys(`${ANDROID}/form-picker.xml`, ['name', 'country', 'submit'], ['scroll_until'], { cls: 'swiped 2× beneath the sheet', kind: 'not found', calls: twice(ADB_SHEET_STROKE), note: 'uiautomator lists only the presented sheet, marked by the window manager\'s word: scroll_until strokes the sheet\'s own list twice (a target inside it, not yet composed, reads alike), then "never appeared in the tree" with the presented remedy', as: EXPANDED_SHEET }),
  ]),
  counts: {
    [`${ANDROID}/form-basic.xml`]: 18,
    [`${ANDROID}/form-errors.xml`]: 19,
    [`${ANDROID}/form-keyboard.xml`]: 36,
    [`${ANDROID_37}/form-keyboard.xml`]: 36,
    [`${ANDROID}/form-keyboard-floating.xml`]: 33,
    [`${ANDROID}/form-picker.xml`]: 11,
    [`${ANDROID}/form-prefilled.xml`]: 19,
    [`${ANDROID}/form-shared-id.xml`]: 11,
    [`${ANDROID}/form-format.xml`]: 8,
    [`${ANDROID}/form-grouped.xml`]: 6,
    [`${ANDROID}/form-focus-prefix.xml`]: 6,
    [`${IOS}/form-basic.idb.json`]: 19,
    [`${IOS}/form-basic.wda.json`]: 18,
    [`${IOS}/form-errors.idb.json`]: 20,
    [`${IOS}/form-errors.wda.json`]: 19,
    [`${IOS}/form-keyboard.idb.json`]: 36,
    [`${IOS}/form-keyboard.wda.json`]: 36,
    [`${IOS}/form-picker.idb.json`]: 11,
    [`${IOS}/form-picker.wda.json`]: 12,
    [`${IOS}/form-prefilled.idb.json`]: 19,
    [`${IOS}/form-prefilled.wda.json`]: 19,
    [`${IOS}/form-shared-id.idb.json`]: 11,
    [`${IOS}/form-shared-id.wda.json`]: 11,
    [`${IOS}/form-format.idb.json`]: 13,
    [`${IOS}/form-format.wda.json`]: 12,
    [`${IOS}/form-grouped.idb.json`]: 7,
    [`${IOS}/form-grouped.wda.json`]: 6,
    [`${IOS}/form-focus-prefix.idb.json`]: 6,
    [`${IOS}/form-focus-prefix.wda.json`]: 6,
  },
};
