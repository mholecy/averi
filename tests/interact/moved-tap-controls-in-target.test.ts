import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { everyNode, type Rect, type UiNode } from '../../src/adapters/types.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { CoveredRefusal, judgeTap, type Aim } from '../../src/interact/tap-judgement.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import type { OrderEyes } from '../../src/ui-tree/eyes.js';
import { lookAt } from '../../src/ui-tree/look.js';
import { seenOrderOf } from '../../src/ui-tree/seen-order.js';
import { parseDump } from '../helpers/android-dumps.js';
import { byId } from '../helpers/covers.js';
import { iosTrees } from '../helpers/ios-trees.js';
import { node } from '../helpers/fake.js';

/**
 * A tap moved off a covered centre keeps off a sibling in the target that takes a tap of its own (backlog A235, ADR
 * 0015's amendment). SYNTHETIC: classic runs in AOSP's location order, left to right and, mirrored, right to left. X
 * holds T's centre; B, a clickable ViewGroup (a React Native Pressable with no role), lies whole in T clear of it.
 */
type Sibling = readonly [id: string, bounds: string, attributes?: string];
const CLICKABLE = 'class="android.view.ViewGroup" clickable="true"';
const dump = (siblings: readonly Sibling[], run = '[0,200][1080,1200]'): UiNode =>
  parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]"><node class="android.view.ViewGroup" resource-id="run" bounds="${run}">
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

  it.each([[2, ABOVE], [3, BELOW]])('a clickable sibling overlapping T by %i px (geometry.ts#PIXEL_OVERLAP_SLACK is 2): the tap at y %i', async (px, y) => {
    // Kept off, B narrows the piece above X, so the one below is the larger.
    expect((await aimAt(dump([['B', `[100,450][${270 + px},540]`], X, T]))).point.y).toBe(y);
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

/**
 * The lab's bar cells, a button added over the bar's centre, which leaves a part of Continue clear at its left. A target
 * pinned at the screen's bottom is drawn over what scrolls under it (reading-order.ts#readingOrderOf), so the row under
 * it takes no tap there.
 */
describe('a target pinned at the screen\'s bottom is kept off no row reaching past it, only off a control lying whole on it', () => {
  const SCREEN_IOS = { x: 0, y: 0, width: 402, height: 874 };
  const cell = (file: string): UiNode => {
    const text = readFileSync(new URL(`../fixtures/truth/ios-iphone17-ios27/${file}`, import.meta.url), 'utf8');
    return file.endsWith('.idb.json') ? parseIdbDescribeAll(text) : parseWdaSource(text);
  };
  /** What of `target` a tap may be moved to with a button laid over its centre as its sibling. */
  const under = (tree: UiNode, target: UiNode, cover: Rect) => {
    const run = [...everyNode(tree)].find((n) => n.children.includes(target))!;
    expect(run.readingOrder).toBe(true);
    run.children.push(node({ role: 'button', label: 'Undo', rect: cover }));
    return drawOrder(tree).exposure(target, SCREEN_IOS);
  };

  it.each(['pinned-bar.wda.json', 'pinned-bar.idb.json', 'text-under-bar.wda.json', 'text-under-bar.idb.json'])('%s: Continue, tapped beside the button', (file) => {
    const tree = cell(file);
    const e = under(tree, [...everyNode(tree)].find((n) => n.identifier?.endsWith('.continue') === true)!, { x: 92, y: 779, width: 218, height: 34 });
    expect(e.aimedOffControls).toEqual([]);
    expect(e.tapAt).toEqual({ point: { x: 58, y: 796 }, moved: true, piece: { x: 24, y: 779, width: 68, height: 34 } });
  });

  // A flat list's chrome is told by its place, not by the pin: judged in a box that ends above its centre.
  it('nor a flat list\'s chrome: idb\'s floating tab bar item over Target R, its Back button over a field scrolled up under it', async () => {
    const above = (tree: UiNode, id: string) => {
      const n = byId(tree, id);
      return drawOrder(tree).exposure(n, { ...SCREEN_IOS, height: n.rect.y + n.rect.height / 2 - 2 });
    };
    const scrolled = (await iosTrees()).find(([file]) => file === 'idb-swift-form-scrolled-under-top-bar.json#1')![1];
    expect(above(cell('tabbar-dense.idb.json'), 'lab.tabbar-dense.tab.cards').aimedOffControls).toEqual([]);
    expect(above(scrolled, 'BackButton').aimedOffControls).toEqual([]);
  });

  // The pin goes by shape, so a list's last row in the bottom band reads as pinned too.
  it.each([['in the bottom band', 0], ['higher up', -1020]])('a control lying whole on the target is kept off, %s', async (_, dy) => {
    const at = (l: number, t: number, r: number, b: number) => `[${l},${t + dy}][${r},${b + dy}]`;
    const button = 'class="android.widget.Button" text="x"';
    const tree = dump([['T', at(40, 2020, 1040, 2180), button], ['B', at(60, 2024, 500, 2170)], ['X', at(510, 2026, 800, 2190), button]], '[0,0][1080,2220]');
    expect(byId(tree, 'run').readingOrder).toBe(true);
    expect((await aimAt(tree)).point).toEqual({ x: 920, y: 2103 + dy });
  });

  it.each([['1 px', 39, 2019], ['the slack, 2 px', 38, 2018]])('one lying on it but for %s past its corner is kept off too', async (_, left, top) => {
    const button = 'class="android.widget.Button" text="x"';
    const tree = dump([['B', `[${left},${top}][500,2170]`], ['T', '[40,2020][1040,2180]', button], ['X', '[510,2026][800,2190]', button]], '[0,0][1080,2220]');
    expect(byId(tree, 'run').readingOrder).toBe(true);
    expect((await aimAt(tree)).point).toEqual({ x: 920, y: 2103 });
  });

  it('one reaching past it by more than the slack is what it is drawn over: not kept off', () => {
    const tree = dump([['B', '[37,2024][500,2170]'], ['T', '[40,2020][1040,2180]', 'class="android.widget.Button" text="x"']], '[0,0][1080,2220]');
    expect(drawOrder(tree).exposure(byId(tree, 'T'), { ...BOX, height: 2090 }).aimedOffControls).toEqual([]);
  });

  it('the price: a small control scrolled whole beneath a pinned button moves the tap elsewhere, or refuses it', () => {
    /** Where Continue's tap goes with a 60x50 control beneath it at each of `xs`, listed before it. */
    const tapWith = (...xs: number[]) => {
      const tree = cell('pinned-bar.wda.json');
      const bar = [...everyNode(tree)].find((n) => n.identifier?.endsWith('.continue') === true)!;
      const run = [...everyNode(tree)].find((n) => n.children.includes(bar))!;
      run.children.splice(run.children.indexOf(bar), 0, ...xs.map((x) => node({ role: 'button', label: 'Info', rect: { x, y: 770, width: 60, height: 50 } })));
      return under(tree, bar, { x: 92, y: 779, width: 218, height: 34 }).tapAt;
    };
    expect(tapWith()?.point).toEqual({ x: 58, y: 796 });
    expect(tapWith(26)?.point).toEqual({ x: 344, y: 796 });
    expect(tapWith(26, 312)).toBeUndefined();
  });

  it('a control lying whole on a flat list\'s chrome is kept off too', async () => {
    const scrolled = (await iosTrees()).find(([file]) => file === 'idb-swift-form-scrolled-under-top-bar.json#1')![1];
    const info = node({ role: 'button', label: 'Info', rect: { x: 32, y: 71, width: 12, height: 10 } });
    scrolled.children.push(info);
    expect(drawOrder(scrolled).exposure(byId(scrolled, 'BackButton'), { ...SCREEN_IOS, height: 82 }).aimedOffControls).toEqual([info]);
  });
});
