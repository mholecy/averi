import { describe, expect, it } from 'vitest';
import type { UiNode } from '../../src/adapters/types.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { seenOrderOf } from '../../src/ui-tree/seen-order.js';
import { parseDump } from '../helpers/android-dumps.js';
import { byId, tagged } from '../helpers/covers.js';

/**
 * The PREDICTIONS for backlog A232's lab cell rn-rtl (fixtures/apps/rn, Rtl.tsx), pinned before its capture. The dump is
 * SYNTHETIC: the cell's geometry on averi_lab (1080x2220, density 2.75), each slot's children in the order AOSP's
 * ViewGroup.ViewLocationHolder sorts them under the slot's own direction — right to left the larger right edge first,
 * so K's and N's panel (right 1007) before its target (right 953); left to right the smaller left edge, so C (128)
 * before its panel (182). A capture that disagrees is a finding, not a reason to edit these pins.
 */
const PHONE = { x: 0, y: 0, width: 1080, height: 2220 };
const ID = 'lab.rn-rtl';
const view = (tag: string, bounds: string, more = '') => `<node class="android.view.ViewGroup" resource-id="${ID}.${tag}" bounds="${bounds}"${more}/>`;
const slot = (tag: string, bounds: string, kids: string[]) => `<node class="android.view.ViewGroup" resource-id="${ID}.${tag}.slot" bounds="${bounds}">${kids.join('')}</node>`;
const CLICKABLE = ' clickable="true"';
const DUMP = `<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]"><node class="android.view.ViewGroup" bounds="[0,0][1080,2220]">
  ${slot('K', '[28,248][1051,534]', [view('K.cover', '[182,275][1007,418]'), view('K', '[128,303][953,479]', CLICKABLE)])}
  ${slot('N', '[28,743][1051,1029]', [view('N.under', '[182,770][1007,913]'), view('N', '[128,798][953,974]', CLICKABLE)])}
  ${slot('C', '[28,1238][1051,1524]', [view('C', '[128,1293][953,1469]', CLICKABLE), view('C.cover', '[182,1265][1007,1408]')])}
</node></node></hierarchy>`;

const node = (t: UiNode, tag: string) => byId(t, `${ID}.${tag}`);

describe('rn-rtl today: a right-to-left run fails the left-to-right sort check and keeps its order as draw order', () => {
  const t = parseDump(DUMP);

  it('the left-to-right slot is marked, the right-to-left ones are not', () => {
    expect(['K', 'N', 'C'].map((tag) => node(t, `${tag}.slot`).readingOrder)).toEqual([undefined, undefined, true]);
  });

  it('K, under a real cover listed first: no cover told, tapped at its centre, on the cover — the false clear', () => {
    const e = drawOrder(t).exposure(node(t, 'K'), PHONE);
    expect(e.covers).toEqual([]);
    expect(e.tapAt).toEqual({ point: { x: 541, y: 391 }, moved: false });
  });

  it('C, the same cover in a left-to-right slot: refused', () => {
    const e = drawOrder(t).exposure(node(t, 'C'), PHONE);
    expect(tagged(e.covers).map((c) => c.node)).toEqual([node(t, 'C.cover')]);
    expect(e.tapAt).toBeUndefined();
  });
});

describe('rn-rtl once its right-to-left slots are marked (set by hand here): the eyes are asked', () => {
  const t = parseDump(DUMP);
  for (const tag of ['K', 'N']) node(t, `${tag}.slot`).readingOrder = true;
  const seen = (tag: string, panel: string, as: 'over' | 'under') => seenOrderOf(node(t, tag), [{ peer: node(t, panel), as: 'order', seen: as, overlap: '#000001', own: '#000001', other: '#263238' }]);

  it.each([['K', 'K.cover'], ['N', 'N.under']])('%s, no screenshot: %s an untold cover, refused', (tag, panel) => {
    const e = drawOrder(t).exposure(node(t, tag), PHONE);
    expect(tagged(e.covers)).toEqual([{ node: node(t, panel), order: 'untold', presented: false }]);
    expect(e.tapAt).toBeUndefined();
  });

  it('K, the eyes seeing the cover over it: refused', () => {
    expect(drawOrder(t, seen('K', 'K.cover', 'under')).exposure(node(t, 'K'), PHONE).tapAt).toBeUndefined();
  });

  it('N, the eyes seeing it over the panel: tapped at its centre, no refusal for the mark', () => {
    const e = drawOrder(t, seen('N', 'N.under', 'over')).exposure(node(t, 'N'), PHONE);
    expect(e.tapAt).toEqual({ point: { x: 541, y: 886 }, moved: false });
  });
});
