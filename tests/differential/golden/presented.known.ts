import { ANDROID, IDB_STROKE, idbUnmarkedTap, IOS, keys, NO_CLOSE_IT_FIRST, NOT_YET_IN_TREE, twice, type KnownFile } from './known.js';

const BLUR = 'residual:ADR 0018 residual 9 — an in-window overlay idb or a reading-order run does not show is not seen';
const CHOOSER = 'residual:ADR 0024 residual 1 — alike looks (two white rows): untold, refused';
const SLOT_TAP: Record<string, string> = { A: 'idb ui tap 201 142', B: 'idb ui tap 201 322', C: 'idb ui tap 201 502', D: 'idb ui tap 201 682' };
const BLURRED: Record<string, string> = { A: '#AC2B28', B: '#1766AC', C: '#00897B', D: '#BC6900' };
const NO_NODE = 'nothing in the tree shows the blur backdrop over it';
const beneathTheBlur = (file: string, tags: readonly string[], backdrop = NO_NODE) =>
  tags.flatMap((t) => [
    ...keys(file, [t], ['tap'], { cls: 'Tapped', kind: 'Tapped', calls: [SLOT_TAP[t]], note: `${backdrop}: tapped through it`, as: BLUR }),
    ...keys(file, [t], ['colour'], { cls: `passed on ${BLURRED[t]}`, kind: 'PASS', calls: [], note: `${backdrop}: the blurred colour measured as the target`, as: BLUR }),
    ...keys(file, [t], ['scroll_until'], { cls: 'no "close it first"', kind: 'visible', calls: [], note: `${backdrop}: fully visible beneath it`, as: BLUR }),
  ]);

export const presented: KnownFile = {
  family: 'presented',
  known: Object.fromEntries([
    ...keys(`${IOS}/alert-dim.idb.json`, ['A', 'B', 'C', 'D'], ['tap'], idbUnmarkedTap('idb lists only the presented layer: the tap times out')),
    ...keys(`${IOS}/alert-dim.idb.json`, ['A', 'B', 'C', 'D'], ['scroll_until'], { cls: 'swiped 2× beneath a presented layer', kind: 'not found', calls: twice(IDB_STROKE), note: 'idb lists only the presented layer: scroll_until swipes twice beneath it', as: NOT_YET_IN_TREE }),
    ...['sheet-background', 'dim-cover'].flatMap((cell) => {
      const tags = ['A', 'B', 'C', 'D'];
      return [
        ...keys(`${IOS}/${cell}.idb.json`, tags, ['tap'], idbUnmarkedTap('idb lists only the presented layer: the tap times out')),
        ...keys(`${IOS}/${cell}.idb.json`, tags, ['scroll_until'], { cls: 'swiped 2× beneath a presented layer', kind: 'not found', calls: twice(IDB_STROKE), note: 'idb lists only the presented layer: scroll_until swipes twice beneath it', as: NOT_YET_IN_TREE }),
      ];
    }),
    ...beneathTheBlur(`${IOS}/blur-menu.idb.json`, ['A', 'B', 'D']),
    ...beneathTheBlur(`${IOS}/blur-menu.wda.json`, ['A', 'B', 'D']),
    ...beneathTheBlur(`${IOS}/blur-menu-grouped.idb.json`, ['A', 'B', 'D']),
    ...beneathTheBlur(`${IOS}/blur-menu-stacked.idb.json`, ['A', 'B', 'D']),
    ...[
      [`${IOS}/blur-menu.idb.json`, NO_NODE],
      [`${IOS}/blur-menu.wda.json`, NO_NODE],
      [`${IOS}/blur-menu-grouped.idb.json`, NO_NODE],
      [`${IOS}/blur-menu-stacked.idb.json`, NO_NODE],
    ].flatMap(([file, backdrop]) => [
      ...keys(file, ['C'], ['tap'], { cls: NO_CLOSE_IT_FIRST, kind: 'refused', calls: [], note: `refused under the menu row W, seen drawn over it on the screenshot; ${backdrop}`, as: BLUR }),
      ...keys(file, ['C'], ['colour'], { cls: 'failed without "close it first"', kind: 'FAIL', calls: [], note: `fails under the menu row W, seen drawn over it on the screenshot; ${backdrop}`, as: BLUR }),
      ...keys(file, ['C'], ['scroll_until'], { cls: 'no "close it first"', kind: 'refused', calls: [], note: `stops before any swipe, under the menu row W seen drawn over it on the screenshot; ${backdrop}`, as: BLUR }),
    ]),
    ...keys(`${IOS}/chooser-over-list.idb.json`, ['S'], ['tap'], { cls: 'not tapped', kind: 'refused', calls: [], note: 'untold under R, which holds its centre; the screenshot cannot tell (white on white)', as: CHOOSER }),
    ...keys(`${IOS}/chooser-over-list.idb.json`, ['S'], ['colour'], { cls: 'failed', kind: 'FAIL', calls: [], note: 'untold under R, which holds its centre; the screenshot cannot tell (white on white)', as: CHOOSER }),
    ...keys(`${IOS}/chooser-over-list.idb.json`, ['S'], ['scroll_until'], { cls: 'stopped', kind: 'refused', calls: [], note: 'stops before any swipe, untold under R; the screenshot cannot tell (white on white)', as: CHOOSER }),
    ...keys(`${IOS}/chooser-over-list.idb.json`, ['R'], ['tap'], { cls: NO_CLOSE_IT_FIRST, kind: 'refused', calls: [], note: 'refused under the card row S; the dim has no node', as: BLUR }),
    ...keys(`${IOS}/chooser-over-list.idb.json`, ['R'], ['colour'], { cls: 'failed without "close it first"', kind: 'FAIL', calls: [], note: 'fails under the card row S; the dim has no node', as: BLUR }),
    ...keys(`${IOS}/chooser-over-list.idb.json`, ['R'], ['scroll_until'], { cls: 'no "close it first"', kind: 'refused', calls: [], note: 'stops before any swipe, untold under the card row S; the dim has no node', as: BLUR }),
  ]),
  counts: {
    [`${ANDROID}/alert-dim.xml`]: 12,
    [`${ANDROID}/sheet-medium.xml`]: 15,
    [`${ANDROID}/bottom-sheet-dialog.xml`]: 15,
    [`${ANDROID}/dialog-fullscreen.xml`]: 15,
    [`${ANDROID}/dialog-views-fullscreen.xml`]: 15,
    [`${ANDROID}/dialog-carousel-cut.xml`]: 2,
    [`${ANDROID}/dialog-carousel-lazy.xml`]: 2,
    [`${IOS}/alert-dim.idb.json`]: 12,
    [`${IOS}/alert-dim.wda.json`]: 12,
    [`${IOS}/sheet-medium.idb.json`]: 15,
    [`${IOS}/sheet-medium.wda.json`]: 15,
    [`${IOS}/sheet-medium-edges.idb.json`]: 15,
    [`${IOS}/sheet-medium-edges.wda.json`]: 15,
    [`${IOS}/sheet-background.idb.json`]: 15,
    [`${IOS}/sheet-background.wda.json`]: 15,
    [`${IOS}/sheet-long-list.idb.json`]: 9,
    [`${IOS}/sheet-long-list.wda.json`]: 9,
    [`${IOS}/sheet-long-list-short.idb.json`]: 6,
    [`${IOS}/sheet-long-list-short.wda.json`]: 6,
    [`${IOS}/dim-cover.idb.json`]: 15,
    [`${IOS}/dim-cover.wda.json`]: 15,
    [`${IOS}/blur-menu.idb.json`]: 18,
    [`${IOS}/blur-menu.wda.json`]: 18,
    [`${IOS}/blur-menu-grouped.idb.json`]: 18,
    [`${IOS}/blur-menu-grouped.wda.json`]: 18,
    [`${IOS}/blur-menu-stacked.idb.json`]: 18,
    [`${IOS}/blur-menu-stacked.wda.json`]: 18,
    [`${IOS}/blur-menu-unhidden.idb.json`]: 18,
    [`${IOS}/blur-menu-unhidden.wda.json`]: 18,
    [`${IOS}/chooser-over-list.idb.json`]: 9,
    [`${IOS}/chooser-over-list.wda.json`]: 9,
  },
};
