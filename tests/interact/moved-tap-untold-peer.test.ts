import { describe, expect, it } from 'vitest';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { CoveredRefusal, judgeTap, type Aim } from '../../src/interact/tap-judgement.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import type { OrderEyes } from '../../src/ui-tree/eyes.js';
import { lookAt } from '../../src/ui-tree/look.js';
import { seenOrderOf } from '../../src/ui-tree/seen-order.js';
import { parseDump } from '../helpers/android-dumps.js';
import { byId } from '../helpers/covers.js';

/**
 * A tap moved off a covered centre keeps off a sibling in the target that takes a tap of its own (backlog A235, ADR
 * 0015's amendment). SYNTHETIC: classic runs in AOSP's location order, left to right and, mirrored, right to left. X
 * holds T's centre; B, a clickable ViewGroup (a React Native Pressable with no role), lies whole in T clear of it.
 */
type Sibling = readonly [id: string, bounds: string, attributes?: string];
const CLICKABLE = 'class="android.view.ViewGroup" clickable="true"';
const dump = (siblings: readonly Sibling[]): UiNode =>
  parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]"><node class="android.view.ViewGroup" resource-id="run" bounds="[0,200][1080,1200]">
  ${siblings.map(([id, bounds, attributes = CLICKABLE]) => `<node ${attributes} resource-id="${id}" bounds="${bounds}"/>`).join('\n  ')}
</node></node></hierarchy>`);

const X: Sibling = ['X', '[120,550][570,610]'];
const T: Sibling = ['T', '[270,450][720,710]'];
const B: Sibling = ['B', '[320,450][720,560]'];

const cannotTell: OrderEyes = { order: async ({ pairs }) => pairs.map(({ peer }) => ({ peer, as: 'order', seen: 'untold', why: 'the two look alike' })) };
const SCREEN = { width: 1080, height: 2220 };
const BOX = { x: 0, y: 0, ...SCREEN };
const aimAt = async (tree: UiNode, eyes?: OrderEyes): Promise<Aim> => {
  const look = lookAt(tree, { ofKeyboard: () => false, remedy: { dismissal: 'none' } } as never);
  return (await judgeTap({ viewport: async () => SCREEN }, { id: 'T' }, { node: byId(tree, 'T'), look }, undefined, eyes && { eyes })).aim();
};
/** T's largest clear part above X, where B lies, and the one below X, which is as large. */
const [ABOVE, BELOW] = [500, 660];

describe('a tap moved off a covered centre keeps off a sibling in the target that takes a tap of its own', () => {
  it.each([
    ['left to right', [X, T, B], 495],
    ['right to left', [['X', '[510,550][960,610]'], ['T', '[360,450][810,710]'], ['B', '[360,450][760,560]']], 585],
  ] as const)('%s: T is tapped below X, not on B', async (_, siblings, x) => {
    const tree = dump(siblings);
    expect(byId(tree, 'run').readingOrder).toBe(true);
    expect((await aimAt(tree)).point).toEqual({ x, y: BELOW });
    expect((await aimAt(tree, cannotTell)).point).toEqual({ x, y: BELOW });
  });

  it('one poking out of T sideways, clear of its centre: kept off too', async () => {
    expect((await aimAt(dump([X, T, ['B', '[500,450][800,540]']]))).point).toEqual({ x: 495, y: BELOW });
  });

  it.each([
    ['clickable', true],
    ['a control by its role alone, as WDA lists it (it gives no clickable flag)', false],
  ])('one listed before T at a tied place, %s: kept off too', async (_, clickable) => {
    const tree = dump([X, T, B]);
    const b = byId(tree, 'B');
    if (!clickable) {
      delete b.clickable;
      b.role = 'button';
    }
    byId(tree, 'run').children = [byId(tree, 'X'), b, byId(tree, 'T')];
    expect((await aimAt(tree)).point).toEqual({ x: 495, y: BELOW });
  });

  it('a clickable peer the eyes see under T, X seen over it: moved onto that peer\'s part of T', () => {
    const tree = dump([X, ['Y', '[250,440][730,560]'], T]);
    const [t, x, y] = ['T', 'X', 'Y'].map((id) => byId(tree, id));
    const seen = (peer: UiNode, as: 'over' | 'under') => ({ peer, as: 'order', seen: as, overlap: '#1', own: '#1', other: '#2' }) as const;
    const e = drawOrder(tree, seenOrderOf(t!, [seen(x!, 'under'), seen(y!, 'over')])).exposure(t!, BOX);
    expect(e.tapAt?.point).toEqual({ x: 495, y: ABOVE });
  });

  it('a clickable peer listed before T is named once, as one listed before it', () => {
    const tree = dump([['Y', '[250,440][730,560]'], T, ['X', '[280,550][600,610]', 'class="android.widget.Button" text="X"']]);
    const e = drawOrder(tree).exposure(byId(tree, 'T'), BOX);
    expect(e.aimedClearOf).toEqual([byId(tree, 'Y')]);
    expect(e.aimedOffControls).toEqual([]);
  });

  it('no clear part left: refused, naming X as the cover and what would take the tap', async () => {
    const aim = aimAt(dump([X, T, B, ['C', '[320,600][720,710]']]));
    await expect(aim).rejects.toThrow(CoveredRefusal);
    await expect(aim).rejects.toThrow(
      'id:"T" is overlapped by other id:X (120,550 450x60) at its centre (495,580), the two listed in reading order: which is drawn on top is not told; only a 150x40 part of it shows clear of other id:B (320,450 400x110) and other id:C (320,600 400x110), which would take the tap, under the 65x65 a tap may be moved to',
    );
  });

  it.each([
    ['a text', 'class="android.widget.TextView" text="Label"'],
    ['a View that takes no click', 'class="android.view.ViewGroup"'],
  ])('%s in T is its content: moved onto it as before', async (_, attributes) => {
    expect((await aimAt(dump([X, T, ['B', B[1], attributes]]))).point).toEqual({ x: 495, y: ABOVE });
  });

  it('a clickable child of T, listed in it and not beside it: moved onto it as before', async () => {
    const tree = dump([X, T, B]);
    const run = byId(tree, 'run');
    const b = byId(tree, 'B');
    run.children = run.children.filter((n) => n !== b);
    byId(tree, 'T').children.push(b);
    expect((await aimAt(tree)).point).toEqual({ x: 495, y: ABOVE });
  });

  it('T\'s centre outside the box, cut above a keyboard line: kept off B too', () => {
    const tree = dump([T, B]);
    const e = drawOrder(tree).exposure(byId(tree, 'T'), { ...BOX, height: 570 });
    expect(e.aimedOffControls).toEqual([byId(tree, 'B')]);
    expect(e.largest).toEqual({ x: 270, y: 450, width: 50, height: 110 });
    expect(e.tapAt).toBeUndefined();
  });

  it('nothing in T: moved as before', async () => {
    expect((await aimAt(dump([X, T]))).point).toEqual({ x: 495, y: ABOVE });
  });

  it('a clickable sibling holding T whole, or of its frame, leaves the move as before', async () => {
    for (const bounds of ['[270,440][730,720]', '[271,450][720,710]']) {
      const tree = dump([X, T]);
      const other = byId(dump([['O', bounds], T]), 'O');
      byId(tree, 'run').children.push(other);
      expect((await aimAt(tree)).point.y).toBe(ABOVE);
    }
  });

  it('a run not marked in reading order: moved onto B as before', async () => {
    const tree = dump([T, B, ['X', X[1], 'class="android.widget.Button" text="X"']]);
    for (const n of everyNode(tree)) delete n.readingOrder;
    expect((await aimAt(tree)).point).toEqual({ x: 495, y: ABOVE });
  });

  it('T\'s centre clear: tapped there, B or not', async () => {
    const tree = dump([T, B]);
    expect(await aimAt(tree)).toEqual({ point: { x: 495, y: 580 } });
    expect(drawOrder(tree).exposure(byId(tree, 'T'), BOX).aimedOffControls).toEqual([]);
  });
});
