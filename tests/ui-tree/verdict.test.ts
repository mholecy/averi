import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import type { UiNode } from '../../src/adapters/types.js';
import { absenceVerdict, bareTimeoutNote, presenceVerdict } from '../../src/ui-tree/verdict.js';
import { emptyDialog, spinnerDialog, spinnerSheet } from '../helpers/bare-presented.js';
import { node } from '../helpers/fake.js';

/**
 * ui-tree/verdict.ts#absenceVerdict judges "visible" on the usable screen
 * (usable-screen.ts#usableScreenOf), not on the device's panel as built: a
 * phone held sideways reports its portrait size, and the tree's window says
 * which way up the screen stands.
 */

const PORTRAIT = { width: 402, height: 874 };
const box = (width: number, height: number) => ({ x: 0, y: 0, width, height });
/** A rendered text at `x`,`y` (100x40): what the selector found. */
const text = (x: number, y: number, label = 'Saved'): UiNode => node({ role: 'text', label, rect: { x, y, width: 100, height: 40 } });
/** WDA's landscape root, 874x402 on the 402x874 panel — a window that witnesses the turn — over `children`. */
const wdaLandscape = (...children: UiNode[]): UiNode => node({ role: 'container', rect: box(874, 402), children });
/** idb's landscape window, made unreliable by a card straddling its right edge — a turn suggested, not witnessed. */
const idbLandscape = (...children: UiNode[]): UiNode =>
  node({
    role: 'container',
    rect: box(0, 0),
    children: [node({ role: 'other', rect: box(874, 402), children: [...children, node({ role: 'other', rect: { x: 820, y: 50, width: 300, height: 200 } })] })],
  });

describe('absenceVerdict — judged on the usable screen, turned as the tree\'s window says', () => {
  it('witnessed landscape: a node at x 700 (past the portrait width) is visible — no fail-open PASS', () => {
    const shown = text(700, 100);
    expect(absenceVerdict([shown], PORTRAIT, wdaLandscape(shown))).toBe('no');
  });

  it('witnessed landscape: a node below the landscape bottom (y 500 of 402) is off the screen — absent, not "still visible"', () => {
    const below = text(0, 500);
    expect(absenceVerdict([below], PORTRAIT, wdaLandscape(text(0, 100, 'Title'), below))).toBe('yes');
  });

  it('a turn suggested but not witnessed: visible on either box counts, so x 700 and y 500 are both visible', () => {
    const right = text(700, 100);
    const low = text(0, 500);
    const tree = idbLandscape(text(0, 100, 'Title'), right, low);
    expect(absenceVerdict([right], PORTRAIT, tree)).toBe('no');
    expect(absenceVerdict([low], PORTRAIT, tree)).toBe('no');
  });

  it('a turn suggested but not witnessed: off both boxes (x 900, y 500) is absent', () => {
    const off = text(900, 500);
    expect(absenceVerdict([off], PORTRAIT, idbLandscape(text(0, 100, 'Title'), off))).toBe('yes');
  });

  it('portrait as before: a node at x 450 of 402 is off the screen, one at x 300 is on it', () => {
    const off = text(450, 100);
    const on = text(300, 100, 'Title');
    const tree = node({ role: 'container', rect: box(402, 874), children: [off, on] });
    expect(absenceVerdict([off], PORTRAIT, tree)).toBe('yes');
    expect(absenceVerdict([on], PORTRAIT, tree)).toBe('no');
  });

  it('a device of no size and a window the tree vouches for: judged on the window', () => {
    const below = text(0, 900);
    const tree = node({ role: 'container', rect: box(402, 874), children: [text(0, 100, 'Title'), below] });
    expect(absenceVerdict([text(0, 100)], { width: 0, height: 0 }, tree)).toBe('no');
    expect(absenceVerdict([below], { width: 0, height: 0 }, tree)).toBe('yes');
  });

  it('a tree that cannot be sized (inferScreenSize throws): judged on the raw viewport, never a throw', () => {
    const shown = text(0, 100);
    const malformed = { ...node({ role: 'container', rect: box(0, 0) }), children: undefined } as unknown as UiNode;
    expect(absenceVerdict([shown], PORTRAIT, malformed)).toBe('no');
  });
});

/**
 * idb's read of a medium-detent sheet presented over a scrolled host lists
 * the Application and the sheet's two dismiss regions alone, nothing of the
 * sheet's or the host's
 * (tests/fixtures/truth/ios-iphone17-ios27/sheet-medium-edges.idb.json): a
 * bare tree (ui-tree/bare-tree.ts#isBareTree), so neither question is
 * answered.
 */
/** The bare note of an unmarked tree, or of a presented layer still loading, around `shape`. */
const loading = (shape: string): string =>
  `the last UI tree read was bare, ${shape} holding nothing of the app's (only wrappers, unlabeled decoration, ` +
  "or iOS's status bar and launch icon), so it could not decide this — the screen had not rendered by the deadline; compare with screenshot, " +
  'and a longer timeout may be all it needs';

describe('presenceVerdict and absenceVerdict on an empty medium sheet', () => {
  const tree = parseIdbDescribeAll(readFileSync(new URL('../fixtures/truth/ios-iphone17-ios27/sheet-medium-edges.idb.json', import.meta.url), 'utf8'));

  it('the fail-closed answer for a host target under an empty medium sheet: unknown, present or absent', () => {
    expect(presenceVerdict([], tree)).toBe('unknown');
    expect(absenceVerdict([], PORTRAIT, tree)).toBe('unknown');
  });

  // Its root is marked presented (adapters/ios-tree-source.ts#listsPresentedLayer): the screen is rendered, and no
  // longer poll brings in what lies beneath the sheet — so the timeout's note says the layer, not "had not rendered".
  it('a poll that timed out on it: the note says the presented layer listed alone and to close it — not "a longer timeout may be all it needs"', () => {
    expect(bareTimeoutNote(tree)).toBe(
      'the last UI tree read was bare, 4 nodes (roles: other ×3, container ×1) holding only a presented layer, listed alone and listing nothing ' +
        'of its own (the screen beneath it is not in this read), so it could not decide this — the screen is rendered and no longer timeout ' +
        'changes this read: close the layer, or compare with screenshot',
    );
  });

  it('the same on Android: an empty floating dialog window, marked dialog, says the presented layer', () => {
    expect(bareTimeoutNote(emptyDialog())).toMatch(/^the last UI tree read was bare, 2 nodes \(roles: container ×1, other ×1\) holding only a presented layer, .* close the layer, or compare with screenshot$/);
  });

  it('a presented layer holding a spinner is still loading: the idb sheet and the Android dialog keep the "had not rendered" note', () => {
    expect(bareTimeoutNote(spinnerSheet())).toBe(loading('5 nodes (roles: other ×3, container ×1, progress ×1)'));
    expect(bareTimeoutNote(spinnerDialog())).toBe(loading('3 nodes (roles: container ×2, progress ×1)'));
  });

  it('the root\'s mark is the switch: the same read unmarked keeps the bare note byte for byte', () => {
    const { presentation: _mark, ...unmarked } = tree;
    expect(bareTimeoutNote(unmarked)).toBe(loading('4 nodes (roles: other ×3, container ×1)'));
  });
});
