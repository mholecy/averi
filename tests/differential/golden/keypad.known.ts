import type { KnownFile } from './known.js';

// The keypad family's ratchet (fixtures/apps/cells/keypad.json, backlog A105a): an app's own PIN pad, for the live
// golden's keypad cases (scripts/truth/live-keypad.ts) — no targets and no form, and no capture of them: no row, no
// count.

export const keypad: KnownFile = {
  family: 'keypad',
  known: {},
  counts: {},
};
