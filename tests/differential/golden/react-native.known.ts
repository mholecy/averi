import { ADB_STROKE, ANDROID_RN, ANDROID_RN_37, IDB_STROKE, IOS_RN, keys, type KnownFile } from './known.js';

// The react-native family's ratchet (fixtures/apps/cells/react-native.json, round 7): rn-field, captured from the
// React Native lab app (fixtures/apps/rn) on both platforms — calibration.json #18's field half. No known mismatch:
// N's and M's labels, refused as under their own field under WDA (an input in an unnamed wrapper of its rect, LR1) and
// on Android (a label overhanging its EditText by 3 px, LR2), are their own field's (src/ui-tree/draw-order.ts;
// docs/adr/0014-a-text-input-is-no-cover-of-its-own-label.md).
// rn-banner (round 9, lab note LR3): each target under a later sibling drawn over its centre (`declared: covered`) —
// green under WDA (ADR 0015's amendment of 2026-10-25); under idb its residual: idb lists no bare View (U's and C's
// covers), and T's toast above the flat list's top-bar line is read as its bar — every tap Tapped, every colour assert
// passing on the cover. Captured on Android by T6 (2026-11-09; the React Native app's run): lab note LR4
// (docs/bugs/2026-11-09-lab-android-uiautomator-lists-a-react-native-cover-before-its-target-so-it-is-tapped-and-measured.md,
// calibration.json LR4, backlog D75) — uiautomator lists each cover (T's `Saved`, U's and C's bare `.cover` Views)
// BEFORE its target, though the JSX draws it over the target as its later sibling: AOSP sorts a classic ViewGroup's
// children by location. The parser marks such a run `readingOrder`; the eyes tell each cover over its target: every
// tap refused, every colour assert failing closed (ADR 0015's amendment "Android Views list children by location").
// rn-banner-role (backlog D77, sub-case b; captured 2026-11-11): rn-banner with each target and its cover in a slot View
// of role `toolbar` (slot left 72.5 px, dumped 73). The slot (`android.view.View`) lists React Native's ViewGroups as
// its children, so it is no node provider's host (android-tree-dialect.ts#providesNodes) and its run is marked — every
// tap refused, every colour assert failing closed (ADR 0015's residual 5, narrowed).

const IDB_COVER_UNSEEN = 'residual:ADR 0015 residual 4 — idb lists no bare React Native View, and reads a cover above its top-bar line as the bar';
const BANNER_IDB = `${IOS_RN}/rn-banner.idb.json`;
const BANNER_ANDROID = `${ANDROID_RN}/rn-banner.xml`;
const BANNER_ROLE = `${ANDROID_RN}/rn-banner-role.xml`;

// rn-wrapper and rn-row (backlog A230, captured 2026-12-22): a target in its own `testID` wrapper, and a `testID` row
// with its own link, which React Native mounts beside each other (ADR 0015's A230 amendment). H, L, D and B of the
// wrapper and H, T, B, W and L of the row are the eyes' to tell, green on the captured frame; K of each and the wrapper's
// V and I, real covers, refused.
// Red by decision: O, whose wrapper starts inside the header and so lies whole in it, is asked no question; S, a real
// cover in its row's own colour, is refused on its colour, which truth measures as the row's.
// rn-wrapper on iOS (captured 2026-12-23 by the owner's `npm run truth:measure:ios`): green under WDA — its visibility
// tells K, V and I, held whole by a cover, from the wrappers (src/ui-tree/frame-shown.ts). Under idb nine rows stay red by
// decision, the source's limit: idb lists no bare View, so K's, V's and I's covers are not there to see, nor A, whose
// wrapper is one accessibility element. rn-row on iOS (captured by the owner, 2026-12-24): under WDA S's colour alone is
// red, as on Android; under idb all 29 rows are, each target a bare View idb lists nothing of, only its title and link.
// rn-rtl (backlog A232, captured 2026-12-23): a target and an opaque panel in a slot sorted right to left (K, N) or left to
// right (C); the eyes tell K's and C's panel over its target and N's beneath. No known mismatch.
const WRAPPER = `${ANDROID_RN}/rn-wrapper.xml`;
const ROW = `${ANDROID_RN}/rn-row.xml`;
const ROW_37 = `${ANDROID_RN_37}/rn-row.xml`;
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
    // rn-spinner and rn-disabled (D37/D50, D66): no targets, no row — what each source spells is pinned in
    // tests/adapters/uiautomator-lab-disabled-spinner.test.ts (uiautomator) and
    // tests/adapters/ios-lab-disabled-spinner.test.ts (idb, WDA).
    [`${ANDROID_RN}/rn-spinner.xml`]: 0,
    [`${ANDROID_RN}/rn-disabled.xml`]: 0,
    [`${IOS_RN}/rn-spinner.idb.json`]: 0,
    [`${IOS_RN}/rn-spinner.wda.json`]: 0,
    [`${IOS_RN}/rn-disabled.idb.json`]: 0,
    [`${IOS_RN}/rn-disabled.wda.json`]: 0,
  },
};
