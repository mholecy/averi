import { CHANGED_CELLS, SCROLLED_CELLS } from '../../../scripts/truth/live-changed.js';
import { ANDROID, ANDROID_37, type KnownFile } from './known.js';

// The views family's ratchet (fixtures/apps/cells/views.json, backlog D77): classic Android Views, views-banner
// (rn-banner's native twin) and views-drawn-over (a target drawn over a later-listed control). Captured 2026-11-11 on
// emulator-5554 (averi_lab, API 33). Predicted (tests/ui-tree/draw-order-android-views-twin.test.ts): views-banner's T,
// U and C refused; views-drawn-over's B and B2 refused; its A and A2 `Tapped` ONLY where the eyes see them over B and
// B2 (a screenshot that tells).
// views-banner: as predicted. views-drawn-over: B and B2 refused as predicted; A and A2, refused at capture, are
// tapped since a nested run's later-listed sibling of any kind is an untold peer the eyes lift (ADR 0015's D84
// amendment; tests/verify/eyes-views-drawn-over.test.ts).
// The screen-change cells (backlog A136: views-swap, views-actionbar-swap, views-dialog-swap and their `-two` twins,
// captured 2026-12-02 on the same emulator) have no targets, so no row: each is asked nothing, its count 0, as held's.
// Their pairs are read by tests/ui-tree/screen-identity.test.ts, their live cases by scripts/truth/live-changed.ts.
// views-autocomplete (backlog A83b, captured 2026-12-03 on the same emulator), one AutoCompleteTextView and no
// targets: no row, its count 0. Its field is read by tests/adapters/android-tree-dialect.test.ts, its live case is
// the forms group's ac1 (scripts/truth/live-cases.ts).
// The shared-app-id screen-change cells (backlog A139: views-appcompat-swap, views-chrome-swap and their `-two` twins,
// captured 2026-12-03 on the same emulator): no targets, no row, each count 0. Their pairs' shared ids are read by
// tests/truth/live-changed.test.ts.
// The kept-chrome scroll cells (backlog A141: views-chrome-fling, views-chrome-collapse and their `-two` twins,
// captured 2026-12-03 on the same emulator): no targets, no row, each count 0. Their pairs are read by
// tests/truth/live-changed.test.ts, their live cases are the `scrolled:` ones (scripts/truth/live-changed.ts).
// The edge-to-edge pair (backlog A145: views-edge-collapse, a scroll cell, views-list-swap, a screen-change cell, and
// their `-two` twins, captured 2026-12-03 on the same emulator): no targets, no row, each count 0. Their pairs are read
// by tests/ui-tree/screen-identity.test.ts and tests/truth/live-changed.test.ts.
// The AppCompat-activity pair (backlog A143: views-appcompat-toolbar, views-appcompat-actionmode and their `-two`
// twins, captured 2026-12-03 on the same emulator): no targets, no row, each count 0, and no live case. Their pairs are
// read by tests/ui-tree/screen-identity.test.ts, their app-package ids by tests/adapters/android-tree-dialect.test.ts.
// views-password-reveal (backlog A163, captured 2026-12-11 on the same emulator), six password fields and no targets:
// no row, its count 0. Its fields are read by tests/adapters/android-tree-dialect.test.ts and
// tests/differential/golden-leak.test.ts.
// views-secure (backlog A192) and views-nested (backlog A241), captured 2026-12-25 on the same emulator: no targets, no
// row, each count 0. Read by tests/adapters/android-tree-dialect.test.ts and tests/interact/control-at-centre.test.ts.

const DRAWN_OVER = `${ANDROID}/views-drawn-over.xml`;
/**
 * Each screen-change cell's dump (scripts/truth/live-changed.ts#CHANGED_CELLS) and each scroll cell's
 * (#SCROLLED_CELLS), and its `-two` twin's.
 */
const SWAP_DUMPS = [...CHANGED_CELLS, ...SCROLLED_CELLS].flatMap((cell) => [cell, `${cell}-two`]);
/** The AppCompat-activity cells' dumps (backlog A143), and their `-two` twins': no live case reads them. */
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
