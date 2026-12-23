import { describe, expect, it } from 'vitest';
import type { UiNode } from '../../src/adapters/types.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { seenOrderOf } from '../../src/ui-tree/seen-order.js';
import { parseDump } from '../helpers/android-dumps.js';
import { byId, tagged } from '../helpers/covers.js';

/**
 * The PREDICTIONS for backlog A232's lab cell rn-rtl (fixtures/apps/rn, Rtl.tsx), pinned before its capture (not
 * captured yet). The dump is SYNTHETIC: the cell's geometry on averi_lab (1080x2220, density 2.75), each view's offset in
 * its parent rounded half up, as React Native rounds it (slot left 28.5 px, so 29; panel 27.5 px down its slot, so 28);
 * each slot's children in the order AOSP's
 * ViewGroup.ViewLocationHolder sorts them under the slot's own direction — right to left the larger right edge first,
 * so K's and N's panel (right 1008) before its target (right 953); left to right the smaller left edge, so C (128)
 * before its panel (183). A capture whose order, marks or verdicts disagree is a finding, not a reason to edit these
 * pins; a bound 1 px off is rounding.
 */
const PHONE = { x: 0, y: 0, width: 1080, height: 2220 };
const ID = 'lab.rn-rtl';
const view = (tag: string, bounds: string, more = '') => `<node class="android.view.ViewGroup" resource-id="${ID}.${tag}" bounds="${bounds}"${more}/>`;
const slot = (tag: string, bounds: string, kids: string[]) => `<node class="android.view.ViewGroup" resource-id="${ID}.${tag}.slot" bounds="${bounds}">${kids.join('')}</node>`;
const CLICKABLE = ' clickable="true"';
const DUMP = `<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]"><node class="android.view.ViewGroup" bounds="[0,0][1080,2220]">
  ${slot('K', '[29,248][1052,534]', [view('K.cover', '[183,276][1008,419]'), view('K', '[128,303][953,479]', CLICKABLE)])}
  ${slot('N', '[29,743][1052,1029]', [view('N.under', '[183,771][1008,914]'), view('N', '[128,798][953,974]', CLICKABLE)])}
  ${slot('C', '[29,1238][1052,1524]', [view('C', '[128,1293][953,1469]', CLICKABLE), view('C.cover', '[183,1266][1008,1409]')])}
</node></node></hierarchy>`;

const node = (t: UiNode, tag: string) => byId(t, `${ID}.${tag}`);

/** The eyes' answer for `tag` against its panel, from the target's side. */
const seen = (t: UiNode, tag: string, panel: string, as: 'over' | 'under') => seenOrderOf(node(t, tag), [{ peer: node(t, panel), as: 'order', seen: as, overlap: '#000001', own: '#000001', other: '#263238' }]);

describe('rn-rtl: each slot is sorted by its own direction, so each is marked and its panel asked about', () => {
  const t = parseDump(DUMP);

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
