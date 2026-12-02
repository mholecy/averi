import type { KnownFile } from './known.js';

// The keypad family's ratchet (fixtures/apps/cells/keypad.json, backlog A105a): an app's own PIN pad, for the live
// golden's keypad cases (scripts/truth/live-keypad.ts) — no targets and no form, so no row. capture-run.ts captures
// them on Android as any cell (catalog.ts#captureRefusal refuses by platform alone); none is in the corpus yet, and a
// capture that lands is asked nothing: its count goes here as 0, `${ANDROID}/keypad-static.xml` and so on, as held's.

export const keypad: KnownFile = {
  family: 'keypad',
  known: {},
  counts: {},
};
