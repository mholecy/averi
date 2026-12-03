import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import type { UiNode } from '../../src/adapters/types.js';
import { absenceVerdict, isBareTreeMemo, presenceVerdict } from '../../src/ui-tree/verdict.js';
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

  it('no usable screen (a device size that is not usable, an unbounded height) and a window the tree does not vouch for: judged on the raw viewport', () => {
    // usableScreenOf answers undefined (types.ts#usableSize refuses the device, the idb window is unreliable), so the
    // raw viewport is the one box — a match inside its width is visible, not absent for want of a box.
    const shown = text(0, 100);
    expect(absenceVerdict([shown], { width: 402, height: Number.POSITIVE_INFINITY }, idbLandscape(text(0, 300, 'Title'), shown))).toBe('no');
  });

  it('no match: absent with the tree not sized — nothing of it is read once its bareness is known', () => {
    const tree = node({ role: 'container', rect: box(402, 874), children: [text(0, 100, 'Title')] });
    expect(isBareTreeMemo(tree)).toBe(false);
    const reads = readsOf(tree);
    expect(absenceVerdict([], PORTRAIT, tree)).toBe('yes');
    expect(reads()).toBe(0);
  });
});

/**
 * Counts reads of `tree`'s rect and children from now on: what any walk of it (isBareTree, inferScreenSize) touches
 * first.
 */
function readsOf(tree: UiNode): () => number {
  let reads = 0;
  for (const key of ['rect', 'children'] as const) {
    const value = tree[key];
    Object.defineProperty(tree, key, { get: () => (reads++, value) });
  }
  return () => reads;
}

describe('isBareTreeMemo — asked once per tree object', () => {
  it('a second ask of the same tree answers from the memo and walks nothing', () => {
    const tree = node({ role: 'container', rect: box(402, 874), children: [] });
    expect(isBareTreeMemo(tree)).toBe(true);
    const reads = readsOf(tree);
    expect(isBareTreeMemo(tree)).toBe(true);
    expect(presenceVerdict([], tree)).toBe('unknown');
    expect(reads()).toBe(0);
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
describe('presenceVerdict and absenceVerdict on an empty medium sheet', () => {
  const tree = parseIdbDescribeAll(readFileSync(new URL('../fixtures/truth/ios-iphone17-ios27/sheet-medium-edges.idb.json', import.meta.url), 'utf8'));

  it('the fail-closed answer for a host target under an empty medium sheet: unknown, present or absent', () => {
    expect(presenceVerdict([], tree)).toBe('unknown');
    expect(absenceVerdict([], PORTRAIT, tree)).toBe('unknown');
  });
});
