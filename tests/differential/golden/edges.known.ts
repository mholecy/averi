import { ANDROID, ANDROID_37, IDB_STROKE, IOS, keys, twice, type KnownFile } from './known.js';

const IDB_NO_SCROLL_VIEW = 'residual:ADR 0010 residual 5 — idb lists no scroll view: the tap, the plain stop and the strokes are judged on the screen alone';
const PINNED_NO_PROBE = 'residual:ADR 0013 residual 3 — the pixel assert has no probe: a row cut at a merged sticky header is sampled on what the tree lists of it';
const BESIDE_LOWER = 'touched down outside its scroll view lower at (201,699) (201,699)';

export const edges: KnownFile = {
  family: 'edges',
  known: Object.fromEntries([
    ...keys(`${IOS}/scroll-bounded.idb.json`, ['S'], ['tap'], { cls: 'Tapped', kind: 'Tapped', calls: ['idb ui tap 201 584'], note: 'idb lists no scroll view — Tapped beneath its clip', as: IDB_NO_SCROLL_VIEW }),
    ...keys(`${IOS}/scroll-bounded.idb.json`, ['S'], ['scroll_until'], { cls: 'reached where it is sliver, after 0 swipe(s) that move nothing', kind: 'visible', calls: [], note: 'idb lists no scroll view', as: IDB_NO_SCROLL_VIEW }),
    ...keys(`${IOS}/scroll-bounded.idb.json`, ['O'], ['tap'], { cls: 'Tapped', kind: 'Tapped', calls: ['idb ui tap 201 652'], note: 'idb lists no scroll view — Tapped on the background', as: IDB_NO_SCROLL_VIEW }),
    ...keys(`${IOS}/scroll-bounded.idb.json`, ['O'], ['scroll_until'], { cls: 'no swipe', kind: 'visible', calls: [], note: 'idb lists no scroll view — visible after 0 swipes', as: IDB_NO_SCROLL_VIEW }),
    ...keys(`${IOS}/scroll-bounded.idb.json`, ['F'], ['scroll_until'], { cls: BESIDE_LOWER, kind: 'refused', calls: twice(IDB_STROKE), note: 'idb lists no scroll view — the screen\'s stroke, beside the scroll view holding F', as: IDB_NO_SCROLL_VIEW }),
    ...keys(`${IOS}/scroll-bounded-footer.idb.json`, ['O'], ['tap'], { cls: 'Tapped', kind: 'Tapped', calls: ['idb ui tap 201 670'], note: 'idb lists no scroll view — moved clear of Continue, Tapped on the background beneath the clip', as: IDB_NO_SCROLL_VIEW }),
    ...keys(`${IOS}/scroll-bounded-footer.idb.json`, ['O'], ['scroll_until'], { cls: 'no swipe', kind: 'refused', calls: [], note: 'idb lists no scroll view — refused before any swipe: Continue overlaps its centre, the order not told', as: IDB_NO_SCROLL_VIEW }),
    ...keys(`${ANDROID}/scroll-sticky-cut.xml`, ['R'], ['colour'], { cls: 'passed on #00897B', kind: 'PASS', calls: [], note: 'the row cut at the header, its content too — the sample is the cut rect', as: PINNED_NO_PROBE }),
  ]),
  counts: {
    [`${ANDROID}/scroll-bounded.xml`]: 14,
    [`${ANDROID}/scroll-sticky.xml`]: 4,
    [`${ANDROID}/scroll-bounded-flush.xml`]: 8,
    [`${ANDROID}/scroll-sticky-cut.xml`]: 4,
    [`${ANDROID}/scroll-sticky-rest.xml`]: 3,
    [`${ANDROID}/scroll-sticky-view.xml`]: 4,
    [`${ANDROID}/scroll-top-edge.xml`]: 7,
    [`${ANDROID}/scroll-top-edge-end.xml`]: 7,
    [`${ANDROID}/carousel-in-list.xml`]: 9,
    [`${ANDROID}/carousel-in-list-cut.xml`]: 2,
    [`${ANDROID}/scroll-collapsing.xml`]: 5,
    [`${ANDROID_37}/scroll-collapsing.xml`]: 5,
    [`${ANDROID}/carousel-lazy.xml`]: 8,
    [`${ANDROID}/carousel-recycler.xml`]: 8,
    [`${ANDROID}/carousel-lazy-free.xml`]: 8,
    [`${ANDROID}/carousel-recycler-free.xml`]: 8,
    [`${IOS}/scroll-bounded.idb.json`]: 14,
    [`${IOS}/scroll-bounded.wda.json`]: 14,
    [`${IOS}/scroll-sticky.idb.json`]: 4,
    [`${IOS}/scroll-sticky.wda.json`]: 4,
    [`${IOS}/scroll-top-edge.idb.json`]: 7,
    [`${IOS}/scroll-top-edge.wda.json`]: 7,
    [`${IOS}/scroll-top-edge-end.idb.json`]: 7,
    [`${IOS}/scroll-top-edge-end.wda.json`]: 7,
    [`${IOS}/scroll-bounded-footer.idb.json`]: 3,
    [`${IOS}/scroll-bounded-footer.wda.json`]: 3,
    [`${IOS}/carousel-in-list.idb.json`]: 9,
    [`${IOS}/carousel-in-list.wda.json`]: 9,
  },
};
