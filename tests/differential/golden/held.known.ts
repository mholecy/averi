import { ANDROID, IOS, type KnownFile } from './known.js';

// The held family's ratchet (fixtures/apps/cells/held.json, backlog D30): screens that render late, for the live
// golden's `ensure` group (scripts/truth/live-ensure.ts) — no targets and no form, so no row: held-no and
// held-no-spinner captured by T6 on both platforms (read bare, as the capture finds them at launch) are asked nothing;
// nor is held-spinners (iOS only, D37/D50: its three spinners, as idb and WDA spell them, are pinned in
// tests/adapters/ios-lab-disabled-spinner.test.ts).

export const held: KnownFile = {
  family: 'held',
  known: {},
  counts: {
    [`${ANDROID}/held-no.xml`]: 0,
    [`${ANDROID}/held-no-spinner.xml`]: 0,
    [`${IOS}/held-no.idb.json`]: 0,
    [`${IOS}/held-no.wda.json`]: 0,
    [`${IOS}/held-no-spinner.idb.json`]: 0,
    [`${IOS}/held-no-spinner.wda.json`]: 0,
    [`${IOS}/held-spinners.idb.json`]: 0,
    [`${IOS}/held-spinners.wda.json`]: 0,
  },
};
