import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import type { UiNode } from '../../src/adapters/types.js';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { Verifier, type AssertSpec } from '../../src/verify/assert.js';
import { notFound } from '../../src/verify/poll-verdict.js';
import { missNote } from '../../src/ui-tree/miss.js';
import { parseDump } from '../helpers/android-dumps.js';
import { FakeAdapter } from '../helpers/fake.js';
import { resetSleeps } from '../helpers/sleep-recorder.js';

// EVERY ASSERT'S NOT-FOUND SAYS WHAT THE LAST READ SAW (verify/poll-verdict.ts#notFound, over ui-tree/miss.ts#missOf):
// on a source that lists the active window only, and on a tree whose root is marked presented, the headline carries
// the miss's note — each assert kind's, on the lab's real captures. The headline alone would tell the agent the
// element is missing from a screen the tree never listed.
vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
beforeEach(() => {
  resetSleeps();
  useVirtualTime();
});
afterEach(() => {
  vi.useRealTimers();
});

const ANDROID = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
const IOS = new URL('../fixtures/truth/ios-iphone17-ios27/', import.meta.url);
const dump = (cell: string): UiNode => parseDump(readFileSync(new URL(`${cell}.xml`, ANDROID), 'utf8'));
const idb = (cell: string): UiNode => parseIdbDescribeAll(readFileSync(new URL(`${cell}.idb.json`, IOS), 'utf8'));

const PRESENTED_DIALOG = 'not found within 1 s (a dialog is presented over it, and the tree lists only that window — close it first)';
const PRESENTED_LAYER = 'not found within 1 s (a sheet or modal is presented over it, and the tree lists only that layer — close it first)';

const engine = { recognize: async () => [] };
const ghost = { id: 'ghost' };
/** Every assert kind that can miss its element, with the same absent target. */
const KINDS: Record<string, AssertSpec> = {
  exists: { element: ghost, timeout: '1s' },
  text: { element: ghost, text: 'x', timeout: '1s' },
  match: { element: ghost, match: 'x', timeout: '1s' },
  error: { element: ghost, error: 'x', timeout: '1s' },
  rect: { element: ghost, rect: { x: 100, frameWidth: 1000 }, timeout: '1s' },
  color: { element: ghost, color: { expected: '#FFFFFF' }, timeout: '1s' },
  ocr: { element: ghost, ocr: { text: 'x' }, timeout: '1s' },
};

const detailOn = async (tree: UiNode, spec: AssertSpec): Promise<string | undefined> =>
  (await new Verifier(new FakeAdapter({ s: tree }, 's'), { pollMs: 300, ocr: { engine } }).assert(spec)).detail;

describe("every assert's not-found carries the last read's miss note", () => {
  for (const [kind, spec] of Object.entries(KINDS)) {
    it(`${kind}: on uiautomator's active window (open.xml), the note that the tree lists only the active window`, async () => {
      expect(await detailOn(dump('open'), spec)).toBe(
        'not found within 1 s (the tree lists only the active window: if a sheet or a dialog is open over the screen, close it first)',
      );
    });

    it(`${kind}: on uiautomator's presented dialog (alert-dim.xml), the note that the dialog is presented and alone in the tree`, async () => {
      expect(await detailOn(dump('alert-dim'), spec)).toBe(PRESENTED_DIALOG);
    });

    it(`${kind}: on idb's list marked presented (sheet-medium.idb.json), the note that the layer is presented and alone in the tree`, async () => {
      expect(await detailOn(idb('sheet-medium'), spec)).toBe(PRESENTED_LAYER);
    });

    it(`${kind}: on idb's read that lists no identifier at all (sheet-long-list.idb.json), asked by an id alone, the note that idb lists none`, async () => {
      expect(await detailOn(idb('sheet-long-list'), spec)).toBe(`not found within 1 s (${missNote({ of: 'noIdListed', id: 'ghost' })})`);
    });

    it(`${kind}: on idb's read that lists other ids (sheet-background.idb.json), the note of an id idb leaves unlisted`, async () => {
      expect(await detailOn(idb('sheet-background'), spec)).toBe(`not found within 1 s (${missNote({ of: 'idUnlisted', id: 'ghost' })})`);
    });

    // A bare read decided nothing (ui-tree/miss.ts's `bare`, A150): the bare note, as the flow's `wait:` says it — not
    // the active-window hint on uiautomator, not idb's dialect on an id alone.
    it(`${kind}: on uiautomator's bare launch decor (held-no.xml), the bare note`, async () => {
      expect(await detailOn(dump('held-no'), spec)).toBe(bareHeldNo('6 nodes (roles: container ×5, other ×1)'));
    });

    it(`${kind}: on idb's bare launch read (held-no.idb.json), the bare note`, async () => {
      expect(await detailOn(idb('held-no'), spec)).toBe(bareHeldNo('2 nodes (roles: container ×1, other ×1)'));
    });
  }
});

/** A not-found on a bare read of `shape`, the loading cure. */
const bareHeldNo = (shape: string): string =>
  `not found within 1 s (the last UI tree read was bare, ${shape} holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon), ` +
  'so it could not decide this — the screen had not rendered by the deadline; compare with screenshot, and a longer timeout may be all it needs)';

describe('notFound — asked with the assert\'s element', () => {
  it('the element decides idb\'s dialect fact: an id alone says it, a text selector does not; a failed read is the story', () => {
    const tree = idb('sheet-long-list');
    expect(notFound(1000, { lastTree: tree }, { id: 'lab.sheet-long-list.R' })).toBe(`not found within 1 s (${missNote({ of: 'noIdListed', id: 'lab.sheet-long-list.R' })})`);
    expect(notFound(1000, { lastTree: tree }, { text: 'Nope' })).toBe('not found within 1 s');
    expect(notFound(1000, { readError: new Error('idb gone') }, { id: 'lab.sheet-long-list.R' })).toBe('not found within 1 s (last UI tree read failed: idb gone)');
  });

  it('a read error quoted in the one line is its first line, the cause — never the advice paragraph beneath it', () => {
    const idbEmpty = new Error('idb returned an empty accessibility tree (Application)\nThe app may still be rendered');
    expect(notFound(1000, { readError: idbEmpty }, ghost)).toBe('not found within 1 s (last UI tree read failed: idb returned an empty accessibility tree (Application))');
  });
});
