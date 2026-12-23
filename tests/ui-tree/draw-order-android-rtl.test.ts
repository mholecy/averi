import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { UiNode } from '../../src/adapters/types.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { seenOrderOf } from '../../src/ui-tree/seen-order.js';
import { parseDump } from '../helpers/android-dumps.js';
import { byId, tagged } from '../helpers/covers.js';

/**
 * Backlog A232's lab cell rn-rtl (fixtures/apps/rn, Rtl.tsx) as captured on averi_lab. AOSP's ViewGroup.ViewLocationHolder
 * sorts each slot's children under the slot's own direction: right to left the larger right edge first, so K's and N's
 * panel (right 1008) before its target (right 953); left to right the smaller left edge, so C (128) before its panel
 * (183). These expectations were pinned on a synthetic dump before the capture, which gave the same order and bounds.
 */
const PHONE = { x: 0, y: 0, width: 1080, height: 2220 };
const ID = 'lab.rn-rtl';
const DUMP = readFileSync(new URL('../fixtures/truth/android-rn-averi_lab-api33/rn-rtl.xml', import.meta.url), 'utf8');

const node = (t: UiNode, tag: string) => byId(t, `${ID}.${tag}`);

/** The eyes' answer for `tag` against its panel, from the target's side. */
const seen = (t: UiNode, tag: string, panel: string, as: 'over' | 'under') => seenOrderOf(node(t, tag), [{ peer: node(t, panel), as: 'order', seen: as, overlap: '#000001', own: '#000001', other: '#263238' }]);

describe('rn-rtl: each slot is sorted by its own direction, so each is marked and its panel asked about', () => {
  const t = parseDump(DUMP);

  it('right to left the panel is listed before its target, left to right after it', () => {
    const listed = (tag: string) => node(t, `${tag}.slot`).children.map((c) => c.identifier);
    expect(['K', 'N', 'C'].map(listed)).toEqual([[`${ID}.K.cover`, `${ID}.K`], [`${ID}.N.under`, `${ID}.N`], [`${ID}.C`, `${ID}.C.cover`]]);
  });

  it('the right-to-left slots are marked as the left-to-right one is', () => {
    expect(['K', 'N', 'C'].map((tag) => node(t, `${tag}.slot`).readingOrder)).toEqual([true, true, true]);
  });

  it.each([['K', 'K.cover'], ['N', 'N.under'], ['C', 'C.cover']])('%s, no screenshot: %s an untold cover, refused', (tag, panel) => {
    const e = drawOrder(t).exposure(node(t, tag), PHONE);
    expect(tagged(e.covers)).toEqual([{ node: node(t, panel), order: 'untold', presented: false }]);
    expect(e.tapAt).toBeUndefined();
  });

  it.each([['K', 'K.cover'], ['C', 'C.cover']])('%s, the eyes seeing %s over it: refused', (tag, panel) => {
    const e = drawOrder(t, seen(t, tag, panel, 'under')).exposure(node(t, tag), PHONE);
    expect(tagged(e.covers)).toEqual([{ node: node(t, panel), order: 'seenOver', presented: false }]);
    expect(e.tapAt).toBeUndefined();
  });

  it('N, the eyes seeing it over the panel: tapped at its centre', () => {
    const e = drawOrder(t, seen(t, 'N', 'N.under', 'over')).exposure(node(t, 'N'), PHONE);
    expect(e.tapAt).toEqual({ point: { x: 541, y: 886 }, moved: false });
  });
});
