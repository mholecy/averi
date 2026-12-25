import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { everyNode, sameRect, type Point, type Rect, type UiNode, type ScrollAxis } from '../../src/adapters/types.js';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { acrossUnstroked, MIN_PRESS_LANE, MIN_STROKE_BOX, nameScrollView, planProbe, planStroke, roomAlong, seeRead, startStrokes, strokedAcross, strokedBeside, strokeSent, touchedOn, TOUCH_DOWN_CUT_FLOOR, type AcrossOnly, type NamedNoRoom, type PlannedStroke, type ProbePlan, type RoomMeasure, type StrokeMemory, type StrokePlan } from '../../src/interact/stroke-plan.js';
import { shortenStroke, SWIPE_REACH_FRACTION, swipeVector, swipeVectorAbove, TOUCH_SLOP, type Direction } from '../../src/interact/swipe.js';
import { clearForStrokes, clearOfSystemBands, containsPoint, rectText } from '../../src/ui-tree/geometry.js';
import { mainScrollerOf } from '../../src/interact/scroll-read.js';
import { keyboardSideNodes, type KeyboardRemedy } from '../../src/ui-tree/soft-keyboard.js';
import { sceneOf } from '../../src/ui-tree/standing.js';
import { parseDump } from '../helpers/android-dumps.js';
import { node } from '../helpers/fake.js';
import { refusal, sends } from '../helpers/rounds.js';
import { stackedLayers } from '../helpers/stacked-layers.js';

/**
 * `scroll_until`'s stroke plan through its interface (interact/stroke-plan.ts):
 * a read's facts and the course's direction in, the stroke as the driver sends it out — its scroll view, box, cover
 * and points — with the presented surface at its touch-down and the node a sent stroke touched down on. The stroke
 * decisions of a single read are asked here of the plan; what spans reads and the course (a turn, a failed read, a
 * remembered scroll view across the round's own reads) stays the round's to test
 * (tests/interact/scroll-rounds.test.ts).
 */

/** The Pixel_3a's screen, the gesture box the tests stroke in. */
const BOX: Rect = { x: 0, y: 0, width: 1080, height: 2220 };
/** BOX clear of the Pixel_3a's system bands: status [0,66), navigation [2154,2220) (card-tall.displays.txt). */
const BANDED: Rect = { x: 0, y: 66, width: 1080, height: 2088 };
/** Settings' list, measured: [0,737][1080,2154]. */
const SETTINGS: Rect = { x: 0, y: 737, width: 1080, height: 1417 };
/** mp-native Account Detail's transaction list, CLIP, running under the floating tab bar to the screen's bottom. */
const LIST: Rect = { x: 0, y: 825, width: 1080, height: 1395 };
/** The bar's host, measured: 66,1840 948x248, drawn after the list. */
const BAR: Rect = { x: 66, y: 1840, width: 948, height: 248 };

/** A clipping scroll container (Android's dialect) at `rect`, holding `children`. */
const scroller = (rect: Rect, children: UiNode[] = []): UiNode => node({ role: 'container', rect: { ...rect }, clipsDescendants: true, children });
/** A node drawn over what lies before it in the tree, at `rect`. */
const cover = (rect: Rect, label = 'cover'): UiNode => node({ role: 'other', label, rect: { ...rect } });
/** A screen of `children` in draw order. */
const screenOf = (children: UiNode[], extra: Partial<UiNode> = {}): UiNode => node({ role: 'container', rect: { ...BOX }, ...extra, children });
/** What the keyboard in these memories is hidden with: the back key. */
const BACK: KeyboardRemedy = { dismissal: 'back' };

/** A tree's facts as the round derives them (scroll-read.ts#TreeFacts): its scene and its largest scroller. */
const factsOf = (tree: UiNode) => {
  const scene = sceneOf(tree);
  const ofKeyboard = (n: UiNode): boolean => keyboardSideNodes(tree).has(n);
  return { tree, scene, mainScroller: (along: ScrollAxis) => mainScrollerOf(tree, scene, ofKeyboard, along), reading: { ofKeyboard } };
};

/**
 * `tree`'s facts on a scene whose every point lies on a presented layer's surface — a sheet over the whole screen, as
 * ui-tree/standing.ts#Scene.presentedAt would answer for it: wherever a stroke would touch down, it would hold.
 */
const sheetedFactsOf = (tree: UiNode) => {
  const scene = sceneOf(tree);
  const press = { surface: node({ role: 'other', rect: { ...BOX } }), reach: { ...BOX } };
  return { ...factsOf(tree), scene: new Proxy(scene, { get: (target, key, receiver) => (key === 'presentedAt' ? () => press : Reflect.get(target, key, receiver)) }) };
};

/** The memory after one read of `tree`: its keyboard up from `keyboardTop`, and the target when it found one. */
const after = (tree: UiNode, { target, keyboardTop }: { target?: UiNode; keyboardTop?: number } = {}): StrokeMemory =>
  seeRead(startStrokes(), { facts: factsOf(tree), keyboard: keyboardTop === undefined ? undefined : { lineY: keyboardTop, remedy: BACK }, target });

/** The plan of one read of `tree` for a stroke `toward`, at `reach`, over `gesture`: its answer (`StrokePlan`). */
function planOn(tree: UiNode, toward: Direction, opts: { target?: UiNode; keyboardTop?: number; reach?: number; gesture?: Rect; usable?: Rect; gestureTop?: number } = {}) {
  return planStroke(after(tree, opts), { kind: 'full', toward, reach: opts.reach ?? 1, gesture: opts.gesture ?? BOX, read: { facts: factsOf(tree), target: opts.target }, ...(opts.usable !== undefined && { usable: opts.usable }), ...(opts.gestureTop !== undefined && { gestureTop: opts.gestureTop }) });
}

/**
 * The stroke a read target's plan refused to draw across a scroll view (`StrokeRefusal`'s `across`), its facts —
 * failing the test when it refused none.
 */
function acrossOf(plan: StrokePlan): AcrossOnly {
  const refused = refusal(plan);
  if (refused?.of !== 'across') throw new Error(`the plan answered ${plan.of}, no stroke across`);
  const { of: _across, ...across } = refused;
  return across;
}

/** The list alone, with `over` drawn after it — the screen's largest scroller, the target not read yet. */
const listUnder = (list: Rect, over: Rect[] = []): UiNode => screenOf([scroller(list), ...over.map((r) => cover(r))]);

describe('the points — the stroke the driver sends, made once by the plan', () => {
  it('over the screen box (no scroll view): the box\'s own stroke — swipeVector, swipeVectorAbove under a keyboard, shortenStroke at a reach', () => {
    const bare = screenOf([]);
    expect(sends(planOn(bare, 'down'))).toEqual({ kind: 'full', toward: 'down', reach: 1, box: BOX, points: swipeVector(BOX, 'down', 'content') });
    expect(sends(planOn(bare, 'down', { keyboardTop: 1398 }))).toEqual({ kind: 'full', toward: 'down', reach: 1, coverTop: 1398, box: BOX, points: swipeVectorAbove(BOX, 1398, 'down', 'content') });
    expect(sends(planOn(bare, 'down', { reach: 0.5 })).points).toEqual(shortenStroke(swipeVector(BOX, 'down', 'content'), 0.5, 2220));
  });

  it('over a scroll view\'s box: a content-up stroke touches down inside the list (1021), not on the header above it (444) — its length the list\'s', () => {
    expect(sends(planOn(screenOf([]), 'up')).points.from.y).toBe(444);
    const settings = listUnder(SETTINGS);
    expect(sends(planOn(settings, 'up'))).toEqual({ kind: 'full', toward: 'up', reach: 1, box: SETTINGS, points: { from: { x: 540, y: 1021 }, to: { x: 540, y: 1871 } } });
    expect(sends(planOn(settings, 'up', { reach: 0.25 })).points).toEqual({ from: { x: 540, y: 1021 }, to: { x: 540, y: 1234 } });
    expect(sends(planOn(settings, 'down', { keyboardTop: 1398 })).points).toEqual(swipeVectorAbove(SETTINGS, 1398, 'down', 'content'));
  });

  it('no gesture box (swipe.ts#screenBox threw): no stroke to send — its own answer, `noBox`, no box, no points, no touch-down to ask about', () => {
    const plan = planStroke(startStrokes(), { kind: 'full', toward: 'down', reach: 1, gesture: undefined, read: { facts: factsOf(listUnder(LIST)), target: undefined } });
    expect(plan).toEqual({ of: 'noBox', memory: plan.memory });
  });
});

describe('room — a box under MIN_STROKE_BOX along the stroke is no stroke box: 60 % of it is under twice TOUCH_SLOP', () => {
  it(`a 30-px strip has none (MIN_STROKE_BOX ${MIN_STROKE_BOX}): the stroke goes over the screen box; 80 px is enough; a sideways stroke has the strip's 1080`, () => {
    expect(MIN_STROKE_BOX).toBe(80);
    const strip: Rect = { x: 0, y: 1948, width: 1080, height: 30 };
    expect(sends(planOn(listUnder(strip), 'down')).box).toEqual(BOX);
    expect(sends(planOn(listUnder({ ...strip, y: 1898, height: 80 }), 'down')).box).toEqual({ ...strip, y: 1898, height: 80 });
    expect(sends(planOn(listUnder(strip), 'left')).box).toEqual(strip);
    // Above a keyboard, only the part above it counts: 50 px of this one.
    expect(sends(planOn(listUnder({ x: 0, y: 1300, width: 1080, height: 600 }), 'down', { keyboardTop: 1350 }))).toMatchObject({ box: BOX, coverTop: 1350 });
  });

  it('met with the gesture box: a scroll view reaching past the screen is stroked in what of it the screen shows; one off the screen has no room', () => {
    expect(sends(planOn(listUnder({ x: 0, y: 242, width: 1080, height: 5000 }), 'down')).box).toEqual({ x: 0, y: 242, width: 1080, height: 1978 });
    expect(sends(planOn(listUnder(SETTINGS), 'down', { keyboardTop: 1398 }))).toMatchObject({ box: SETTINGS, coverTop: 1398 }); // the box is the scroll view's; the stroke keeps clear of the cover
    expect(sends(planOn(listUnder({ x: 0, y: 3000, width: 1080, height: 100 }), 'down')).box).toEqual(BOX);
    expect(sends(planOn(listUnder(SETTINGS), 'down', { keyboardTop: 700 })).box).toEqual(BOX);
  });

  it('the FIRST of the target\'s scroll views with room, nearest first: the list around a 30-px strip; a list running on under the IME from 58 px above it has room on the screen, none above the keyboard', () => {
    const row = node({ role: 'button', identifier: 'row', rect: { x: 66, y: 1950, width: 948, height: 20 } });
    const nested = screenOf([scroller({ x: 0, y: 242, width: 1080, height: 5000 }, [scroller({ x: 0, y: 1948, width: 1080, height: 30 }, [row])])]);
    expect(sends(planOn(nested, 'down', { target: row })).box).toEqual({ x: 0, y: 242, width: 1080, height: 1978 });
    const under: Rect = { x: 0, y: 1340, width: 1080, height: 800 };
    const inner = node({ role: 'button', identifier: 'inner', rect: { x: 66, y: 1500, width: 948, height: 40 } });
    const underTree = screenOf([scroller(SETTINGS, [scroller(under, [inner])])]);
    expect(sends(planOn(underTree, 'up', { target: inner })).box).toEqual(under);
    expect(sends(planOn(underTree, 'up', { target: inner, keyboardTop: 1398 }))).toMatchObject({ box: SETTINGS, coverTop: 1398 }); // the cover the stroke keeps clear of, with the box
  });
});

// A152: the room a box has for a stroke, and the floor it is held to, measured in one place — the judgement of room
// (`roomIn`) and a named scroll view's lack of it (the plan's `noRoom` refusal, said by scroll-text.ts) both take it
// whole.
describe('the measure — a box\'s room along a stroke above a line: the side measured, its length, the floor it needs, the line when it is the reason', () => {
  const KEYS = { lineY: 0, remedy: BACK };
  const keysAt = (lineY: number) => ({ ...KEYS, lineY });
  const TALL: Rect = { x: 0, y: 1000, width: 1080, height: 400 };
  const NARROW: Rect = { x: 500, y: 400, width: 60, height: 600 };

  it('a vertical stroke: the height, above a line that cuts it — said with the line; one at or below its bottom does not cut it', () => {
    expect(roomAlong(TALL, 'down', undefined)).toEqual({ side: 'height', room: 400, floor: 80 });
    expect(roomAlong(TALL, 'up', keysAt(1500))).toEqual({ side: 'height', room: 400, floor: 80 });
    expect(roomAlong(TALL, 'down', keysAt(1400))).toEqual({ side: 'height', room: 400, floor: 80 });
    expect(roomAlong(TALL, 'down', keysAt(1100))).toEqual({ side: 'height', room: 100, floor: 80, line: keysAt(1100) });
    expect(roomAlong(TALL, 'up', keysAt(1060))).toEqual({ side: 'height', room: 60, floor: 80, line: keysAt(1060) });
    // A line above its top leaves none — 0, not a negative length.
    expect(roomAlong(TALL, 'down', keysAt(900))).toEqual({ side: 'height', room: 0, floor: 80, line: keysAt(900) });
  });

  it('a sideways stroke: the width while 24 of the box lies above a line that cuts or touches it; under that, the height above the line, its floor 24', () => {
    expect(roomAlong(NARROW, 'right', undefined)).toEqual({ side: 'width', room: 60, floor: 80 });
    expect(roomAlong(TALL, 'left', undefined)).toEqual({ side: 'width', room: 1080, floor: 80 });
    expect(roomAlong(NARROW, 'right', keysAt(1100))).toEqual({ side: 'width', room: 60, floor: 80 });
    expect(roomAlong(NARROW, 'right', keysAt(424))).toEqual({ side: 'width', room: 60, floor: 80 });
    expect(roomAlong(NARROW, 'left', keysAt(423))).toEqual({ side: 'height above the line', room: 23, floor: 24, line: keysAt(423) });
    // Wholly below the line: none of it above.
    expect(roomAlong(TALL, 'left', keysAt(700))).toEqual({ side: 'height above the line', room: 0, floor: 24, line: keysAt(700) });
    // A line touching a thin box's bottom cuts it — 20 above it, under 24; with no line the thin box keeps its width.
    const THIN: Rect = { x: 0, y: 1700, width: 1080, height: 20 };
    expect(roomAlong(THIN, 'right', keysAt(1720))).toEqual({ side: 'height above the line', room: 20, floor: 24, line: keysAt(1720) });
    expect(roomAlong(THIN, 'right', keysAt(1721))).toEqual({ side: 'width', room: 1080, floor: 80 });
    // A box with no height holds no line, whatever lies below it — and a line below it is no reason: said as the
    // width, 0 of it, as no box is (below), never a height above a line there is none of. No caller hands roomAlong one
    // (adapters/types.ts#rectIntersection meets boxes only with area, and a sideways stroke's lane keeps the box's
    // height): this pins the measure's own choice, so the flat box can never be judged roomy.
    const FLAT: Rect = { x: 0, y: 1700, width: 1080, height: 0 };
    expect(roomAlong(FLAT, 'right', keysAt(1800))).toEqual({ side: 'width', room: 0, floor: 80 });
    expect(roomAlong(FLAT, 'right', undefined)).toEqual({ side: 'width', room: 0, floor: 80 });
    // A line cutting it at its top still is the reason.
    expect(roomAlong(FLAT, 'right', keysAt(1700))).toEqual({ side: 'height above the line', room: 0, floor: 24, line: keysAt(1700) });
  });

  // A155: the floor follows from the side, so a measure (and the refusal that carries it whole) cannot pair them
  // otherwise — the type says it, each floor a literal.
  it('the floor follows from the side: MIN_STROKE_BOX (80) along the stroke, TOUCH_SLOP (24) for a sideways stroke\'s line — no other pairing is a measure', () => {
    // 60 % of a side under 80 is under twice TOUCH_SLOP: the literal is the derivation's.
    expect(MIN_STROKE_BOX).toBe(Math.ceil((2 * TOUCH_SLOP) / (2 * SWIPE_REACH_FRACTION)));
    // @ts-expect-error — the width's floor is MIN_STROKE_BOX, never TOUCH_SLOP
    const width: RoomMeasure = { side: 'width', room: 60, floor: TOUCH_SLOP };
    // @ts-expect-error — the line's floor is TOUCH_SLOP, never MIN_STROKE_BOX
    const line: NamedNoRoom = { side: 'height above the line', room: 0, floor: MIN_STROKE_BOX, rect: TALL, toward: 'left', keyboard: KEYS };
    // @ts-expect-error — a floor is one of the two, never a number
    const height: RoomMeasure = { side: 'height', room: 0, floor: 79 };
    // @ts-expect-error — the height above the line is measured above one: its line is the reason, always there
    const lineless: RoomMeasure = { side: 'height above the line', room: 0, floor: TOUCH_SLOP };
    // @ts-expect-error — and a refusal's, the keyboard
    const keyless: NamedNoRoom = { side: 'height above the line', room: 0, floor: TOUCH_SLOP, rect: TALL, toward: 'left' };
    expect([width, line, height, lineless, keyless].map(({ side, floor }) => [side, floor])).toEqual([
      ['width', 24],
      ['height above the line', 80],
      ['height', 79],
      ['height above the line', 24],
      ['height above the line', 24],
    ]);
  });

  it('no box (none of it on the gesture box): 0 of the side along the stroke, whatever the line — it is not the reason', () => {
    expect(roomAlong(undefined, 'down', keysAt(1100))).toEqual({ side: 'height', room: 0, floor: 80 });
    expect(roomAlong(undefined, 'left', keysAt(1100))).toEqual({ side: 'width', room: 0, floor: 80 });
  });
});

// A89: a sideways stroke's room was judged on the width alone, so a told carousel wholly below the keyboard line had
// room, and swipe.ts#swipeVectorAbove was handed a keyboard top above the box: the stroke ran 320 px into the IME, where
// it may swipe-type into the focused field. A sideways stroke's line needs TOUCH_SLOP of the box above the keyboard.
describe('room above the keyboard for a SIDEWAYS stroke — the stroke\'s line needs TOUCH_SLOP of the box above the keyboard line', () => {
  const carousel = (rect: Rect): UiNode => screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...rect } })]);
  const BELOW: Rect = { x: 0, y: 1700, width: 1080, height: 180 };

  it('a told carousel wholly below the keyboard (0,1700 1080x180, the keyboard at 1300) has none: the screen box above the keys, not (864,1620) → (216,1620) on them', () => {
    const plan = planOn(carousel(BELOW), 'right', { keyboardTop: 1300 });
    expect(sends(plan)).toEqual({ kind: 'full', toward: 'right', reach: 1, coverTop: 1300, box: BOX, points: swipeVectorAbove(BOX, 1300, 'right', 'content') });
    expect(sends(plan).points.from.y).toBeLessThan(1300);
  });

  it(`one the keyboard cuts keeps its room while TOUCH_SLOP (${TOUCH_SLOP}) of it lies above the line: stroked inside it, above the keys; under that, the screen box`, () => {
    const cut: Rect = { x: 0, y: 1200, width: 1080, height: 180 };
    expect(sends(planOn(carousel(cut), 'left', { keyboardTop: 1200 + TOUCH_SLOP }))).toMatchObject({ box: cut, coverTop: 1224, points: swipeVectorAbove(cut, 1224, 'left', 'content') });
    expect(sends(planOn(carousel(cut), 'left', { keyboardTop: 1200 + TOUCH_SLOP - 1 }))).toMatchObject({ box: BOX, coverTop: 1223 });
    // A keyboard below it, or none, leaves it whole — however thin: its line lies inside it.
    const thin: Rect = { x: 0, y: 1200, width: 1080, height: 10 };
    expect(sends(planOn(carousel(thin), 'left', { keyboardTop: 1300 })).box).toEqual(thin);
    expect(sends(planOn(carousel(thin), 'left')).box).toEqual(thin);
  });

  it('the flush probe over a carousel wholly below the keyboard is none — never a probe on the keys', () => {
    expect(planProbe(startStrokes(), { toward: 'left', reach: 0.25, maxTravel: 177, gesture: BOX, facts: factsOf(carousel(BELOW)), scrollViews: [BELOW], keyboardTop: 1300 })).toEqual({ of: 'refuse', why: 'room' });
  });

  it('every stroke with a cover touches down above it, inside its box: told scroll views of either axis around the keyboard line, every direction — the plan\'s, the flush probe\'s and a named one\'s', () => {
    const views: Array<{ rect: Rect; axis: 'horizontal' | 'vertical' }> = [
      { rect: { x: 0, y: 200, width: 1080, height: 180 }, axis: 'horizontal' },
      { rect: { x: 0, y: 1150, width: 1080, height: 180 }, axis: 'horizontal' },
      { rect: { x: 0, y: 1290, width: 1080, height: 180 }, axis: 'horizontal' },
      { rect: BELOW, axis: 'horizontal' },
      { rect: { x: 0, y: 1250, width: 1080, height: 900 }, axis: 'vertical' },
    ];
    for (const { rect, axis } of views) {
      const tree = screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: axis, rect: { ...rect } })]);
      for (const keyboardTop of [1000, 1300, 1310, 1314, 1500, 2000]) {
        for (const toward of ['up', 'down', 'left', 'right'] as const) {
          const said = `${axis} ${rectText(rect)}, keyboard ${keyboardTop}, ${toward}`;
          const bounded = (stroke: PlannedStroke, who: string): void => {
            expect(stroke.coverTop, `${who}: ${said}`).toBeDefined();
            expect(stroke.points.from.y, `${who}: ${said}`).toBeLessThan(stroke.coverTop!);
            expect(stroke.points.from.y, `${who}: ${said}`).toBeGreaterThanOrEqual(stroke.box.y);
          };
          // A view told across the stroke with room is no stroke (D90: refused, the target read or not).
          const plan = planOn(tree, toward, { keyboardTop });
          if (plan.of === 'refuse') expect(refusal(plan), `plan: ${said}`).toMatchObject({ of: 'across', axis });
          else bounded(sends(plan), 'plan');
          const probe = planProbe(startStrokes(), { toward, reach: 0.25, maxTravel: 177, gesture: BOX, facts: factsOf(tree), scrollViews: [rect], keyboardTop });
          if (probe.of === 'send') bounded(probe.stroke, 'probe');
          const named = seeRead(nameScrollView(startStrokes(), factsOf(tree), rect), { facts: factsOf(tree), keyboard: { lineY: keyboardTop, remedy: BACK }, target: undefined });
          const within = planStroke(named, { kind: 'full', toward, reach: 1, gesture: BOX, read: { facts: factsOf(tree), target: undefined } });
          if (within.of === 'send') bounded(within.stroke, 'named');
        }
      }
    }
  });
});

describe('a node drawn over the scroll view (docs/bugs/2026-10-09-android-scroll-stroke-touches-down-on-floating-tab-bar.md)', () => {
  it('measured: the list under the floating tab bar — a content-down stroke is cut above the bar\'s host and touches down at 1638, not at 1942 on the bar; the uncut stroke is the list\'s own', () => {
    const cut = sends(planOn(listUnder(LIST, [BAR]), 'down'));
    expect(cut).toEqual({ kind: 'full', toward: 'down', reach: 1, coverTop: 1840, box: LIST, points: { from: { x: 540, y: 1638 }, to: { x: 540, y: 1028 } } });
    const uncut = sends(planOn(listUnder(LIST), 'down')).points;
    expect(uncut).toEqual({ from: { x: 540, y: 1942 }, to: { x: 540, y: 1104 } });
    expect(uncut !== undefined && containsPoint(BAR, uncut.from)).toBe(true);
    // The second measured shape: the page scrolled, the list 0,401 1080x1753, the bar still shown — the shim's 1857 was on the bar.
    expect(sends(planOn(listUnder({ x: 0, y: 401, width: 1080, height: 1753 }, [BAR]), 'down')).points.from).toEqual({ x: 540, y: 1553 });
  });

  it('only a CONTENT-DOWN stroke is cut: a content-up one touches down at 0.2 of the list, above the bar, keeping its reach; a sideways one is not cut either', () => {
    expect(sends(planOn(listUnder(LIST, [BAR]), 'up'))).toEqual({ kind: 'full', toward: 'up', reach: 1, box: LIST, points: { from: { x: 540, y: 1104 }, to: { x: 540, y: 1942 } } });
    expect(sends(planOn(listUnder(LIST, [BAR]), 'left')).coverTop).toBeUndefined();
  });

  it('with a keyboard the higher of the two tops; a node off the stroke\'s line (a FAB) or in the upper half (a header) is not cut for; one below the gesture box cuts nothing; of several, the highest', () => {
    expect(sends(planOn(listUnder(LIST, [BAR]), 'down', { keyboardTop: 1398 })).coverTop).toBe(1398);
    expect(sends(planOn(listUnder(LIST, [BAR]), 'down', { keyboardTop: 2000 })).coverTop).toBe(1840);
    expect(sends(planOn(listUnder(LIST, [{ x: 880, y: 1900, width: 160, height: 160 }]), 'down')).coverTop).toBeUndefined();
    expect(sends(planOn(listUnder(LIST, [{ x: 0, y: 825, width: 1080, height: 200 }]), 'down')).coverTop).toBeUndefined();
    const low = sends(planOn(listUnder(LIST, [BAR]), 'down', { gesture: { x: 0, y: 0, width: 1080, height: 1800 } }));
    expect([low.box, low.coverTop]).toEqual([{ ...LIST, height: 975 }, undefined]);
    expect(sends(planOn(listUnder(LIST, [BAR, { x: 0, y: 1700, width: 1080, height: 100 }]), 'down')).coverTop).toBe(1700);
  });

  it('the lower half the cut looks in is the box\'s ABOVE the keyboard: a bar sitting on the keyboard is cut for, the touch-down kept off it', () => {
    const onKeyboard = listUnder(LIST, [{ x: 0, y: 1150, width: 1080, height: 150 }]);
    const cut = sends(planOn(onKeyboard, 'down', { keyboardTop: 1300 }));
    expect(cut).toMatchObject({ box: LIST, coverTop: 1150 });
    expect(cut.points.from.y).toBeLessThan(1150);
    expect(sends(planOn(listUnder(LIST), 'down', { keyboardTop: 1300 })).points.from).toEqual({ x: 540, y: 1206 });
    // Without the keyboard the same bar lies in the list's upper half: not cut.
    expect(sends(planOn(onKeyboard, 'down')).coverTop).toBeUndefined();
  });

  it('a node over the TOUCH-DOWN is cut for wherever its top lies (D3): a short list under the measured bar — 1782, not 2086 on the host; all or nothing, never under a third of the box', () => {
    const SHORT: Rect = { x: 0, y: 1550, width: 1080, height: 670 };
    expect(sends(planOn(listUnder(SHORT), 'down')).points.from).toEqual({ x: 540, y: 2086 });
    expect(sends(planOn(listUnder(SHORT, [BAR]), 'down'))).toMatchObject({ box: SHORT, coverTop: 1840, points: { from: { x: 540, y: 1782 } } });
    // The cut moves the touch-down onto another node drawn over the list: cut above that one too, while a third of the box is left.
    expect(sends(planOn(listUnder(SHORT, [BAR, { x: 0, y: 1780, width: 1080, height: 20 }]), 'down'))).toMatchObject({ coverTop: 1780, points: { from: { x: 540, y: 1734 } } });
    // All or nothing: the next cut would leave under a third — none is made, not the bar's alone, which still lands on the node.
    expect(sends(planOn(listUnder(SHORT, [BAR, { x: 0, y: 1600, width: 1080, height: 200 }]), 'down')).coverTop).toBeUndefined();
    // A node over most of the box (a sheet) is not cut for; nor a wrapper over the measured list from near its top (TOUCH_DOWN_CUT_FLOOR).
    expect(sends(planOn(listUnder(SHORT, [{ x: 0, y: 1600, width: 1080, height: 620 }]), 'down')).coverTop).toBeUndefined();
    expect(TOUCH_DOWN_CUT_FLOOR).toBe(1 / 3);
    expect(sends(planOn(listUnder(LIST, [{ x: 0, y: 940, width: 1080, height: 1280 }]), 'down')).coverTop).toBeUndefined();
    // …while the lower-half rule's cut stands under it.
    expect(sends(planOn(listUnder(LIST, [BAR, { x: 0, y: 940, width: 1080, height: 1280 }]), 'down')).coverTop).toBe(1840);
    // The floor is a third of the box ABOVE the keyboard: 215 of 573 is enough, though not of the whole 1395.
    expect(sends(planOn(listUnder(LIST, [{ x: 0, y: 1040, width: 1080, height: 300 }]), 'down', { keyboardTop: 1398 })).coverTop).toBe(1040);
    // The HIGHEST node over the touch-down is judged: one from 300 over a 670-px box leaves 200, under the floor — uncut.
    expect(sends(planOn(listUnder({ x: 0, y: 100, width: 1080, height: 670 }, [{ x: 0, y: 300, width: 1080, height: 600 }, { x: 0, y: 340, width: 1080, height: 400 }]), 'down')).coverTop).toBeUndefined();
    // Off the touch-down (beside the line, or below the touch-down): no cut; and a content-up stroke never.
    expect(sends(planOn(listUnder(SHORT, [{ x: 600, y: 1840, width: 480, height: 248 }]), 'down')).coverTop).toBeUndefined();
    expect(sends(planOn(listUnder(SHORT, [{ x: 0, y: 1600, width: 1080, height: 100 }]), 'down')).coverTop).toBeUndefined();
    expect(sends(planOn(listUnder(SHORT, [BAR]), 'up')).coverTop).toBeUndefined();
  });

  it('the list\'s own rows are not drawn over it: a row in its lower half cuts nothing', () => {
    const row = node({ role: 'button', identifier: 'row', rect: { x: 66, y: 2150, width: 948, height: 73 } });
    expect(sends(planOn(screenOf([scroller(LIST, [row])]), 'down', { target: row }))).toEqual({ kind: 'full', toward: 'down', reach: 1, box: LIST, points: { from: { x: 540, y: 1942 }, to: { x: 540, y: 1104 } } });
  });
});

describe('which scroll view — the target\'s own, nearest first; the screen\'s largest before the target is read; never a stranger', () => {
  it('before a read finds the target: the screen\'s largest scroller; a target found in NO scroll view: the screen box, not the largest scroller beside it', () => {
    expect(sends(planOn(listUnder(LIST), 'down')).box).toEqual(LIST);
    const loose = node({ role: 'button', identifier: 'row', rect: { x: 66, y: 2300, width: 948, height: 40 } });
    expect(sends(planOn(screenOf([scroller(LIST), loose]), 'down', { target: loose })).box).toEqual(BOX);
  });

  it('WDA (no node clips; the scroll views are its scrolling ancestors): scroll-bounded\'s O below the bounded `lower` is stroked inside `lower`, not over the screen below it', () => {
    // Lab note LE4.
    const LOWER: Rect = { x: 0, y: 380, width: 402, height: 180 };
    const PHONE: Rect = { x: 0, y: 0, width: 402, height: 874 };
    const o = node({ role: 'button', identifier: 'O', rect: { x: 51, y: 620, width: 300, height: 64 } });
    const tree = node({
      role: 'container',
      unclippedFrames: true,
      rect: PHONE,
      children: [
        node({ role: 'scrollable', identifier: 'upper', rect: { x: 0, y: 110, width: 402, height: 220 }, children: [node({ role: 'button', identifier: 'W', rect: { x: 51, y: 130, width: 300, height: 64 } })] }),
        node({ role: 'scrollable', identifier: 'lower', rect: LOWER, children: [node({ role: 'button', identifier: 'S', rect: { x: 51, y: 400, width: 300, height: 64 } }), o] }),
      ],
    });
    const stroke = sends(planOn(tree, 'down', { target: o, gesture: PHONE }));
    expect(stroke.box).toEqual(LOWER);
    expect(containsPoint(LOWER, stroke.points.from)).toBe(true);
  });

  it('WDA: a floating bar drawn over the scroll view cuts the stroke above it, as on Android', () => {
    const LIST_WDA: Rect = { x: 0, y: 300, width: 402, height: 574 };
    const TABS: Rect = { x: 37, y: 743, width: 328, height: 87 };
    const r = node({ role: 'button', identifier: 'R', rect: { x: 24, y: 1400, width: 354, height: 52 } });
    const tree = node({
      role: 'container',
      unclippedFrames: true,
      rect: { x: 0, y: 0, width: 402, height: 874 },
      children: [node({ role: 'scrollable', identifier: 'list', rect: LIST_WDA, children: [r] }), node({ role: 'tabbar', label: 'Tab Bar', rect: TABS, children: [node({ role: 'button', label: 'home', rect: { x: 37, y: 755, width: 82, height: 64 } })] })],
    });
    const stroke = sends(planOn(tree, 'down', { target: r, gesture: { x: 0, y: 0, width: 402, height: 874 } }));
    expect(stroke).toMatchObject({ box: LIST_WDA, coverTop: TABS.y });
    expect(containsPoint(LIST_WDA, stroke.points.from) && !containsPoint(TABS, stroke.points.from)).toBe(true);
  });

});

/** The iPhone 17's screen, the gesture box of the WDA trees below. */
const PHONE: Rect = { x: 0, y: 0, width: 402, height: 874 };
/** A WDA scroll view (unclipped frames: its axis read from its content's extent past its frame) at `rect`. */
const wdaScroll = (rect: Rect, children: UiNode[], identifier: string | null = null): UiNode => node({ role: 'scrollable', identifier, rect: { ...rect }, children });
/** A WDA tree of `children` on the phone's screen. */
const wdaScreen = (children: UiNode[]): UiNode => node({ role: 'container', unclippedFrames: true, rect: { ...PHONE }, children });
/** A card of a carousel at `rect`, the next one laid out past its right edge (the carousel's content reaches past its frame across). */
const cards = (rect: Rect): UiNode[] => [node({ role: 'button', label: 'Card 1', rect: { ...rect } }), node({ role: 'button', label: 'Card 2', rect: { ...rect, x: rect.x + rect.width } })];
/** A vertical page holding `children`, its last row laid out below the screen (its content reaches past its frame down). */
const PAGE: Rect = { x: 0, y: 180, width: 402, height: 694 };
const ROW = (): UiNode => node({ role: 'button', identifier: 'row', rect: { x: 24, y: 1400, width: 354, height: 52 } });
/** Is `p` inside `r`, its edges included as the driver's points are whole units. */
const on = (r: Rect, p: Point): boolean => containsPoint(r, p);

// LE4's residual, the cross-axis stroke (docs/bugs/2026-10-16-lab-ios-wda-scroll-until-strokes-beside-the-targets-scroll-view.md):
// the geometry is mp-native Account Detail's — its card carousel 24,138 354x85 (cards 354 wide, the next laid out past
// its right edge) and its transactions list 0,180 402x694 — the carousel moved into the list, as the note's `down`
// stroke would meet it on a page that scrolls under the cards (no lab cell holds one yet).
describe('the axis — a stroke goes over a scroll view that scrolls along it, and its path keeps off a nested one that scrolls only across it', () => {
  /** The carousel nested in the page, across the page's centre line, its top above the page's content-down touch-down (735). */
  const CAROUSEL: Rect = { x: 24, y: 700, width: 354, height: 85 };

  it('a row of a page holding a horizontal carousel, stroked for `down`: the page\'s stroke would touch down ON the carousel (201,735); drawn over the longest stretch of the page clear of it, above it — touch-down and lift-off both off the carousel', () => {
    const row = ROW();
    const tree = wdaScreen([wdaScroll(PAGE, [wdaScroll(CAROUSEL, cards(CAROUSEL)), row], 'page')]);
    expect(swipeVector(PAGE, 'down', 'content').from).toEqual({ x: 201, y: 735 });
    const stroke = sends(planOn(tree, 'down', { target: row, gesture: PHONE }));
    expect(stroke.box).toEqual({ ...PAGE, height: 700 - 180 });
    expect(stroke.points).toEqual({ from: { x: 201, y: 596 }, to: { x: 201, y: 284 } });
    expect(on(CAROUSEL, stroke.points.from) || on(CAROUSEL, stroke.points.to)).toBe(false);
  });

  it('the LONGEST clear stretch, not the first: a carousel high on the page (300–385) leaves 120 above it and 489 below — the stroke is drawn below', () => {
    const row = ROW();
    const high: Rect = { ...CAROUSEL, y: 300 };
    const tree = wdaScreen([wdaScroll(PAGE, [wdaScroll(high, cards(high)), row])]);
    const stroke = sends(planOn(tree, 'down', { target: row, gesture: PHONE }));
    expect(stroke.box).toEqual({ ...PAGE, y: 385, height: 874 - 385 });
    expect(on(high, stroke.points.from) || on(high, stroke.points.to)).toBe(false);
  });

  it('the stretch ends at the keyboard: a carousel at 400–485 under a keyboard at 700 leaves 220 above it and 215 between it and the keyboard (389 to the page\'s bottom, which the keyboard covers) — the stroke is drawn above it, clear of the keyboard', () => {
    const row = ROW();
    const mid: Rect = { ...CAROUSEL, y: 400 };
    const tree = wdaScreen([wdaScroll(PAGE, [wdaScroll(mid, cards(mid)), row])]);
    const stroke = sends(planOn(tree, 'down', { target: row, gesture: PHONE, keyboardTop: 700 }));
    expect(stroke).toMatchObject({ box: { ...PAGE, height: 400 - 180 }, coverTop: 700 });
    expect(on(mid, stroke.points.from) || on(mid, stroke.points.to)).toBe(false);
    expect(Math.max(stroke.points.from.y, stroke.points.to.y)).toBeLessThan(400);
  });

  it('a nested scroll view whose axis the tree cannot tell (its cards fit its frame: no content past it) is not kept off — the stroke is the page\'s', () => {
    const row = ROW();
    const tree = wdaScreen([wdaScroll(PAGE, [wdaScroll(CAROUSEL, [node({ role: 'button', rect: { ...CAROUSEL } })]), row])]);
    expect(sends(planOn(tree, 'down', { target: row, gesture: PHONE }))).toMatchObject({ box: PAGE, points: swipeVector(PAGE, 'down', 'content') });
  });

  it('a carousel the path does not cross is no cut: one at the page\'s top, above the content-down lift-off (319), leaves the page\'s whole stroke', () => {
    const row = ROW();
    const top: Rect = { ...CAROUSEL, y: 190 };
    const tree = wdaScreen([wdaScroll(PAGE, [wdaScroll(top, cards(top)), row])]);
    expect(sends(planOn(tree, 'down', { target: row, gesture: PHONE }))).toMatchObject({ box: PAGE, points: swipeVector(PAGE, 'down', 'content') });
  });

  it('no stretch clear of it with room (a full-width carousel across a short page, 50 px either side): the fallback — the page\'s stroke, over the carousel', () => {
    const short: Rect = { x: 0, y: 180, width: 402, height: 200 };
    const wide: Rect = { x: 0, y: 230, width: 402, height: 100 };
    const row = node({ role: 'button', identifier: 'row', rect: { x: 24, y: 900, width: 354, height: 52 } });
    const tree = wdaScreen([wdaScroll(short, [wdaScroll(wide, cards(wide)), row])]);
    expect(sends(planOn(tree, 'down', { target: row, gesture: PHONE }))).toMatchObject({ box: short, points: swipeVector(short, 'down', 'content') });
  });

  it('a clear stretch the cut for what is drawn over it leaves without room (a bar over the stretch above a carousel filling the page below): the fallback — the page\'s stroke, over the carousel — never the screen box', () => {
    const row = ROW();
    const low: Rect = { x: 0, y: 280, width: 402, height: 594 };
    const bar = node({ role: 'other', label: 'bar', rect: { x: 0, y: 240, width: 402, height: 30 } });
    const tree = wdaScreen([wdaScroll(PAGE, [wdaScroll(low, cards(low)), row]), bar]);
    const plan = planOn(tree, 'down', { target: row, gesture: PHONE });
    expect(sends(plan)).toMatchObject({ box: PAGE, points: swipeVector(PAGE, 'down', 'content') });
    // The page is the scroll view the stroke went over: a touch-down on a node drawn over it is named.
    expect(touchedOn(strokeSent(plan.memory), factsOf(tree), { from: { x: 201, y: 250 }, to: { x: 201, y: 200 } })?.container).toEqual(PAGE);
  });

  it('a card of that carousel, stroked for `down`: the carousel scrolls only across, so the stroke goes over the page — the outer scroll view — clear of the carousel', () => {
    const [first, card] = cards(CAROUSEL);
    const tree = wdaScreen([wdaScroll(PAGE, [wdaScroll(CAROUSEL, [first, card]), ROW()])]);
    const stroke = sends(planOn(tree, 'down', { target: card, gesture: PHONE }));
    expect(stroke.box).toEqual({ ...PAGE, height: 700 - 180 });
    expect(on(CAROUSEL, stroke.points.from) || on(CAROUSEL, stroke.points.to)).toBe(false);
  });

  it('the same card stroked for `right` (a card off the carousel\'s right edge): over the carousel, its own axis, along its centre row', () => {
    const [first, card] = cards(CAROUSEL);
    const tree = wdaScreen([wdaScroll(PAGE, [wdaScroll(CAROUSEL, [first, card]), ROW()])]);
    expect(sends(planOn(tree, 'right', { target: card, gesture: PHONE }))).toMatchObject({ box: CAROUSEL, points: swipeVector(CAROUSEL, 'right', 'content') });
  });

  it('a sideways stroke keeps off a nested VERTICAL list its line crosses: a pager\'s page holding a list over its left 250 — drawn over the stretch right of the list', () => {
    const PAGER: Rect = { x: 0, y: 100, width: 402, height: 700 };
    const list: Rect = { x: 0, y: 300, width: 250, height: 300 };
    const next = node({ role: 'other', label: 'Page 2', rect: { ...PAGER, x: 402 } });
    const tree = wdaScreen([wdaScroll(PAGER, [wdaScroll(list, [node({ role: 'button', rect: { x: 0, y: 300, width: 250, height: 900 } })]), next])]);
    const stroke = sends(planOn(tree, 'right', { target: next, gesture: PHONE }));
    expect(stroke.box).toEqual({ ...PAGER, x: 250, width: 152 });
    expect(stroke.points).toEqual({ from: { x: 372, y: 450 }, to: { x: 280, y: 450 } });
  });

  it('mp-native Account Detail as captured: the carousel is no child of the list — a card right of it, read, stroked for `down`, has no scroll view along the stroke, so NO stroke: the plan says the carousel it would have gone across (a vertical drag on a card presses it, measured on dialog-carousel-cut); for `right`, the carousel', async () => {
    const tree = parseWdaSource(await readFile(new URL('../fixtures/wda-capture-account-detail-bar-shown.json', import.meta.url), 'utf8'));
    const card = [...everyNode(tree)].find((x) => x.identifier === 'accounts.detail.header' && x.rect.x === 378)!;
    const carousel: Rect = { x: 24, y: 138, width: 354, height: 85 };
    const down = planOn(tree, 'down', { target: card, gesture: PHONE });
    expect(down).toEqual({ of: 'refuse', refused: { of: 'across', rect: carousel, axis: 'horizontal', toward: 'down', roomless: [] }, memory: down.memory });
    const right = planOn(tree, 'right', { target: card, gesture: PHONE });
    expect(right).toMatchObject({ of: 'send', stroke: { box: carousel, points: swipeVector(carousel, 'right', 'content') } });
  });

  // D90 (measured on the lab's dialog-carousel-cut with no target read, ADR 0010's D89 amendment, path 1): the vertical
  // strokes inside the carousel pressed its card as they had with C read.
  it('before a read has found the target as after it (D90): the page that scrolls only across a sideways stroke is NOT stroked — the across fact, said `unfound`', () => {
    const tree = screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { ...LIST } })]);
    const plan = planOn(tree, 'right');
    expect(plan).toEqual({ of: 'refuse', refused: { of: 'across', rect: LIST, axis: 'vertical', toward: 'right', roomless: [], unfound: true }, memory: plan.memory });
    // Nothing chosen, nothing touched down on: the stop's sentences ask the memory.
    expect(strokedAcross(strokeSent(plan.memory), factsOf(tree), 'right', BOX)).toBeUndefined();
  });

  it('…and an axis the tree does not tell is never across, the target read or not: a clipping list of no told axis is stroked sideways as before', () => {
    const tree = screenOf([scroller(LIST)]);
    expect(planOn(tree, 'right')).toMatchObject({ of: 'send', stroke: { box: LIST } });
  });

  it('Android: the class says the axis — a HorizontalScrollView under the list\'s touch-down is kept off; a lazy row (a View with the flag) is not', () => {
    const r = node({ role: 'button', identifier: 'row', rect: { x: 66, y: 2400, width: 948, height: 73 } });
    const strip: Rect = { x: 0, y: 1800, width: 1080, height: 300 };
    const list = (carousel: UiNode) => screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { ...LIST }, children: [carousel, r] })]);
    const known = list(node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...strip } }));
    expect(swipeVector(LIST, 'down', 'content').from.y).toBe(1942);
    expect(sends(planOn(known, 'down', { target: r })).box).toEqual({ ...LIST, height: 1800 - 825 });
    const lazy = list(node({ role: 'container', clipsDescendants: true, rect: { ...strip } }));
    expect(sends(planOn(lazy, 'down', { target: r })).box).toEqual(LIST);
  });

  it('a round whose tree did not read strokes in the lane the last plan judged', () => {
    const row = ROW();
    const tree = wdaScreen([wdaScroll(PAGE, [wdaScroll(CAROUSEL, cards(CAROUSEL)), row])]);
    const first = planOn(tree, 'down', { target: row, gesture: PHONE });
    expect(sends(planStroke(strokeSent(first.memory), { kind: 'full', toward: 'down', reach: 1, gesture: PHONE, read: undefined }))).toEqual(sends(first));
  });

  it('the probe never goes over a scroll view that scrolls only across it: flush with a carousel\'s bottom, over the page outward — the carousel alone is no room (unchecked), never a probe that moves nothing', () => {
    const tree = wdaScreen([wdaScroll(PAGE, [wdaScroll(CAROUSEL, cards(CAROUSEL)), ROW()])]);
    const probe = (scrollViews: Rect[]) => planProbe(startStrokes(), { toward: 'down', reach: 0.25, maxTravel: 177, gesture: PHONE, facts: factsOf(tree), scrollViews, keyboardTop: undefined });
    expect(probe([CAROUSEL])).toEqual({ of: 'refuse', why: 'axis' });
    expect(probe([CAROUSEL, PAGE])).toMatchObject({ of: 'send', stroke: { box: { ...PAGE, height: 700 - 180 } } });
  });
});

// D59b (batch-11, the averi_lab emulator): scroll_until right for the card C of a carousel nested in a vertical page,
// from a fresh launch — C not laid out, so no read finds it. Every stroke went over the page's centre row,
// (864,1110)→(216,1110), 496 px below the carousel's band (y 380–614), and moved nothing; a raw stroke in the band moved
// it. The trees are DERIVED from the committed capture (the fixture headers say how; the batches kept no dump).
describe('before a read finds the target, a sideways stroke goes inside a nested scroll view when the page scrolls across it (D59b)', () => {
  const PAGE: Rect = { x: 0, y: 0, width: 1080, height: 2220 };
  const CAROUSEL: Rect = { x: 66, y: 380, width: 948, height: 234 };
  const derived = (name: string): UiNode => parseDump(readFileSync(new URL(`../fixtures/uiautomator-lab-carousel-${name}-launch.xml`, import.meta.url), 'utf8'));
  const lazy = derived('lazy-free');
  const recycler = derived('recycler-free');
  /** batch-11's d59b-measure records, trimmed (tests/fixtures/d59b-b11-strokes.json). */
  const b11 = JSON.parse(readFileSync(new URL('../fixtures/d59b-b11-strokes.json', import.meta.url), 'utf8')) as {
    records: { leg: string; clip: Rect; swipes?: { from: Point; to: Point }[]; stroke?: { from: Point; to: Point } }[];
  };
  const inBand = (p: Point): boolean => p.y >= CAROUSEL.y && p.y < CAROUSEL.y + CAROUSEL.height;
  /** A vertical page (a ScrollView: its class tells the axis) at PAGE holding `children`. */
  const page = (...children: UiNode[]): UiNode => screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { ...PAGE }, children })]);
  const unknown = (rect: Rect): UiNode => node({ role: 'other', clipsDescendants: true, rect: { ...rect } });

  it('the derived lab trees read as batch-10 read the device: the page told vertical, the carousel nested in it of no told axis — the largest scroller the page', () => {
    for (const tree of [lazy, recycler]) {
      expect(factsOf(tree).mainScroller('vertical')).toEqual(PAGE);
      expect(sceneOf(tree).clips.axesOf(PAGE)).toEqual({ axis: 'vertical', nested: [{ rect: CAROUSEL, axis: undefined }] });
    }
  });

  it('lazy-free, `right`: inside the carousel, (824,497)→(256,497) on its centre row — not the page\'s centre row, (864,1110)→(216,1110), where every batch-11 stroke lay', () => {
    const averi = b11.records.filter((r) => r.leg === 'averi');
    expect(averi).toHaveLength(6);
    for (const r of averi) {
      expect(r.clip).toEqual(CAROUSEL);
      for (const { from, to } of r.swipes!) expect({ from, to }).toEqual(swipeVector(PAGE, 'right', 'content'));
      for (const s of r.swipes!) expect(inBand(s.from) || inBand(s.to)).toBe(false);
    }
    // The control's raw stroke in the band moved the carousel every time.
    for (const r of b11.records.filter((x) => x.leg === 'control')) expect(inBand(r.stroke!.from) && inBand(r.stroke!.to)).toBe(true);
    const stroke = sends(planOn(lazy, 'right'));
    expect(stroke).toEqual({ kind: 'full', toward: 'right', reach: 1, box: CAROUSEL, points: { from: { x: 824, y: 497 }, to: { x: 256, y: 497 } } });
    expect(inBand(stroke.points.from) && inBand(stroke.points.to)).toBe(true);
  });

  it('recycler-free, `right` and `left`: inside the carousel too', () => {
    expect(sends(planOn(recycler, 'right'))).toMatchObject({ box: CAROUSEL, points: swipeVector(CAROUSEL, 'right', 'content') });
    expect(sends(planOn(recycler, 'left'))).toMatchObject({ box: CAROUSEL, points: swipeVector(CAROUSEL, 'left', 'content') });
  });

  it('`down` and `up` over the same trees stroke the page — the page first, along its axis', () => {
    for (const tree of [lazy, recycler]) {
      for (const toward of ['down', 'up'] as const) expect(sends(planOn(tree, toward))).toMatchObject({ box: PAGE, points: swipeVector(PAGE, toward, 'content') });
    }
  });

  it('a nested carousel told horizontal (a HorizontalScrollView), C absent: inside it, along its axis', () => {
    const tree = page(node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...CAROUSEL } }));
    expect(sends(planOn(tree, 'right'))).toMatchObject({ box: CAROUSEL, points: swipeVector(CAROUSEL, 'right', 'content') });
  });

  it('no nested scroll view along the stroke or of unknown axis — only a told-vertical list, or none: no stroke, the page refused `across` before any read (D90)', () => {
    const list: Rect = { x: 0, y: 800, width: 1080, height: 900 };
    const refused = { of: 'across', rect: PAGE, axis: 'vertical', toward: 'right', roomless: [], unfound: true };
    expect(refusal(planOn(page(node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { ...list } })), 'right'))).toEqual(refused);
    expect(refusal(planOn(page(), 'right'))).toEqual(refused);
  });

  it('a page of no told axis is stroked whole — first, and along (unknown is not across)', () => {
    const tree = screenOf([scroller(PAGE, [unknown(CAROUSEL)])]);
    expect(sends(planOn(tree, 'right'))).toMatchObject({ box: PAGE, points: swipeVector(PAGE, 'right', 'content') });
  });

  it('a nested one TOLD along the stroke outranks a larger one of unknown axis: a chips row (a HorizontalScrollView) above a feed (a RecyclerView) — the chips row', () => {
    const chips: Rect = { x: 0, y: 200, width: 1080, height: 150 };
    const feed: Rect = { x: 0, y: 400, width: 1080, height: 1800 };
    const tree = page(node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...chips } }), node({ role: 'scrollable', clipsDescendants: true, rect: { ...feed } }));
    expect(sends(planOn(tree, 'right')).box).toEqual(chips);
  });

  it('two nested of unknown axis: the larger first; one off the gesture box is passed for the next', () => {
    const small: Rect = { x: 66, y: 1200, width: 948, height: 150 };
    expect(sends(planOn(page(unknown(small), unknown(CAROUSEL)), 'right')).box).toEqual(CAROUSEL);
    expect(sends(planOn(page(unknown(CAROUSEL), unknown(small)), 'right')).box).toEqual(CAROUSEL);
    const gesture: Rect = { x: 0, y: 1000, width: 1080, height: 1220 };
    expect(sends(planOn(page(unknown(CAROUSEL), unknown(small)), 'right', { gesture })).box).toEqual(small);
  });

  it('a form page whose only nested "scroll view" is a Compose text field (role textfield, it clips): never chosen — the page alone, told across, refused (D90)', () => {
    const field = node({ role: 'textfield', identifier: 'username', clipsDescendants: true, rect: { x: 66, y: 600, width: 948, height: 160 } });
    expect(refusal(planOn(page(field), 'right'))).toMatchObject({ of: 'across', rect: PAGE, unfound: true });
  });

  it('the same rule the other way: a horizontal page (a pager) holding a list of unknown axis, stroked for `down` — inside the list, cut above a bar drawn over it as any stroke', () => {
    const pager = (...children: UiNode[]): UiNode => node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...PAGE }, children });
    const list: Rect = { x: 0, y: 400, width: 1080, height: 1500 };
    const bar: Rect = { x: 0, y: 1700, width: 1080, height: 150 };
    expect(sends(planOn(screenOf([pager(unknown(list)), cover(bar)]), 'down'))).toMatchObject({ box: list, coverTop: 1700 });
  });

  it('inside the nested scroll view taken, its own nested ones are kept off as in any candidate: a vertical list over the carousel\'s left part — the stroke right of it', () => {
    const inner: Rect = { x: 66, y: 380, width: 334, height: 234 };
    const carousel = node({ role: 'other', clipsDescendants: true, rect: { ...CAROUSEL }, children: [node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { ...inner } })] });
    expect(sends(planOn(page(carousel), 'right')).box).toEqual({ ...CAROUSEL, x: 400, width: 614 });
  });

  it('iOS: WDA marks no node clipping, but its largest drawn scroll view is the page (A178) — so a sideways stroke for a card goes inside the carousel nested in it, as on Android; idb\'s flat list tells none: the screen box', async () => {
    const wda = parseWdaSource(await readFile(new URL('../fixtures/wda-capture-lab-carousel-in-list.json', import.meta.url), 'utf8'));
    expect([...everyNode(wda)].some((n) => n.clipsDescendants === true)).toBe(false);
    expect(factsOf(wda).mainScroller('vertical')).toEqual(PHONE);
    const carousel: Rect = { x: 24, y: 138, width: 354, height: 85 };
    expect(sends(planOn(wda, 'right', { gesture: PHONE }))).toMatchObject({ box: carousel, points: swipeVector(carousel, 'right', 'content') });
    const flat = node({ role: 'container', flatList: true, rect: { x: 0, y: 0, width: 0, height: 0 }, children: [node({ role: 'other', rect: { ...PHONE } })] });
    expect(sends(planOn(flat, 'right', { gesture: PHONE }))).toMatchObject({ box: PHONE, points: swipeVector(PHONE, 'right', 'content') });
  });

  it('iOS WDA tabbar-floating, a target not in the tree (A178): over its list below the 200-pt header — the up stroke touches down at y 335, inside it, not at 175 in the header as over the screen box; the down stroke stays above the floating bar drawn over it', async () => {
    const tree = parseWdaSource(await readFile(new URL('../fixtures/truth/ios-iphone17-ios27/tabbar-floating.wda.json', import.meta.url), 'utf8'));
    const list: Rect = { x: 0, y: 200, width: 402, height: 674 };
    const up = sends(planOn(tree, 'up', { gesture: PHONE }));
    expect(up).toMatchObject({ box: list, points: { from: { x: 201, y: 335 } } });
    expect(containsPoint(list, up.points.from)).toBe(true);
    // The screen box's would have touched down in the header.
    expect(swipeVector(PHONE, 'up', 'content').from).toEqual({ x: 201, y: 175 });
    const down = sends(planOn(tree, 'down', { gesture: PHONE }));
    expect(down).toMatchObject({ box: list, coverTop: 755 });
    expect(down.points.from.y).toBeLessThan(755);
    expect(down.points.from.y).toBeGreaterThanOrEqual(200);
  });

  /**
   * The memory of a stroke `toward` SENT over the page while the read that planned it told no axis of it (a WDA scroll
   * view whose content then fitted its frame): no stroke is sent across a page TOLD across it (D90), so `strokedAcross`
   * meets one only when a later read tells what the plan's did not.
   */
  const sentUntold = (told: UiNode, toward: Direction): StrokeMemory => {
    const untold = structuredClone(told);
    for (const n of everyNode(untold)) if (sameRect(n.rect, PAGE)) delete n.scrollAxis;
    return strokeSent(planOn(untold, toward).memory);
  };

  it('strokedAcross: the page a SENT stroke went over when its told axis is across the stroke; nothing along it, of unknown axis, over the screen box, or not sent', () => {
    const bare = page();
    const sent = sentUntold(bare, 'right');
    expect(strokedAcross(sent, factsOf(bare), 'right', BOX)).toEqual({ rect: PAGE, axis: 'vertical' });
    expect(strokedAcross(sent, factsOf(bare), 'down', BOX)).toBeUndefined();
    expect(strokedAcross(planOn(bare, 'right').memory, factsOf(bare), 'right', BOX)).toBeUndefined();
    expect(strokedAcross(strokeSent(planOn(lazy, 'right').memory), factsOf(lazy), 'right', BOX)).toBeUndefined();
    const none = screenOf([]);
    expect(strokedAcross(strokeSent(planOn(none, 'right').memory), factsOf(none), 'right', BOX)).toBeUndefined();
  });

  it('strokedAcross asks the WHOLE tree for a scroll view told along the stroke: a chips row beside the page, never a candidate, is named — the swipes did not go over it', () => {
    const chips = node({ role: 'scrollable', identifier: 'feed.chips', clipsDescendants: true, scrollAxis: 'horizontal', rect: { x: 0, y: 2000, width: 1080, height: 150 } });
    const small = node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { x: 0, y: 2160, width: 500, height: 60 } });
    const tree = screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { ...PAGE } }), small, chips]);
    const sent = sentUntold(tree, 'right');
    expect(strokedAcross(sent, factsOf(tree), 'right', BOX)).toEqual({ rect: PAGE, axis: 'vertical', along: { view: { role: 'scrollable', label: null, identifier: 'feed.chips', rect: chips.rect } } });
  });

  it('…but only one that meets the usable screen: a chips row below the screen is not named; on a screen tall enough to show it, it is', () => {
    const below = node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { x: 0, y: 2300, width: 1080, height: 150 } });
    const tree = screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { ...PAGE } }), below]);
    const sent = sentUntold(tree, 'right');
    expect(strokedAcross(sent, factsOf(tree), 'right', BOX)).toEqual({ rect: PAGE, axis: 'vertical' });
    expect(strokedAcross(sent, factsOf(tree), 'right', { ...BOX, height: 2400 })?.along?.view.rect).toEqual(below.rect);
  });

  it('…nor the keyboard\'s own scroll view (WDA: its suggestion strip under the keyboard\'s band), as the reading marks the keyboard\'s own (UiNode.ofKeyboard, soft-keyboard.ts#keyboardSideNodes)', () => {
    const row = node({ role: 'button', identifier: 'row', rect: { x: 24, y: 300, width: 354, height: 52 } });
    const page = wdaScroll({ x: 0, y: 100, width: 402, height: 400 }, [row, node({ role: 'other', rect: { x: 24, y: 450, width: 354, height: 400 } })]);
    const strip: Rect = { x: 0, y: 560, width: 402, height: 44 };
    const suggestions = wdaScroll(strip, cards({ x: 0, y: 560, width: 300, height: 44 }));
    const keyboard = node({ role: 'keyboard', ofKeyboard: true, rect: { x: 0, y: 560, width: 402, height: 314 }, children: [suggestions] });
    const tree = wdaScreen([page, keyboard]);
    // The target read: no stroke across the page (`StrokeRefusal`'s `across`), its sentence's `along` asked the same
    // way.
    const across = acrossOf(planOn(tree, 'right', { target: row, gesture: PHONE }));
    expect(acrossUnstroked(across, factsOf(tree), PHONE)).toEqual({ rect: page.rect, axis: 'vertical' });
    // The same strip outside the keyboard is named.
    const loose = wdaScreen([page, wdaScroll(strip, cards({ x: 0, y: 560, width: 300, height: 44 }))]);
    expect(acrossUnstroked(acrossOf(planOn(loose, 'right', { target: row, gesture: PHONE })), factsOf(loose), PHONE).along?.view.rect).toEqual(strip);
  });

  it('…said to be named once a read found the target (`targetRead`, D78): its own scroll views were the candidates, so a `within` naming the one along would be ignored — the strokes sent across before the read, or none sent after it', () => {
    const row = node({ role: 'button', identifier: 'row', rect: { x: 0, y: 300, width: 1080, height: 100 } });
    const chips = node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { x: 0, y: 2000, width: 1080, height: 150 } });
    const tree = screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { ...PAGE }, children: [row] }), chips]);
    const view = { role: 'scrollable', label: null, identifier: null, rect: chips.rect };
    const sentUnread = sentUntold(tree, 'right');
    expect(strokedAcross(sentUnread, factsOf(tree), 'right', BOX)?.along).toEqual({ view });
    const readAfter = seeRead(sentUnread, { facts: factsOf(tree), keyboard: undefined, target: row });
    expect(strokedAcross(readAfter, factsOf(tree), 'right', BOX)?.along).toEqual({ view, targetRead: true });
    expect(acrossUnstroked(acrossOf(planOn(tree, 'right', { target: row })), factsOf(tree), BOX)).toEqual({ rect: PAGE, axis: 'vertical', along: { view, targetRead: true } });
  });

  it('acrossUnstroked: a candidate along the stroke judged without room before the across one (a 60-px-wide strip holding the target, in the page) is named with that', () => {
    const card = node({ role: 'button', identifier: 'card', rect: { x: 0, y: 900, width: 60, height: 200 } });
    const strip = node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { x: 0, y: 900, width: 60, height: 200 }, children: [card] });
    const tree = page(strip);
    const across = acrossOf(planOn(tree, 'right', { target: card }));
    expect(across).toEqual({ rect: PAGE, axis: 'vertical', toward: 'right', roomless: [strip.rect] });
    expect(acrossUnstroked(across, factsOf(tree), BOX)).toEqual({ rect: PAGE, axis: 'vertical', along: { view: { role: 'scrollable', label: null, identifier: null, rect: strip.rect }, noRoom: true, targetRead: true } });
  });

  it('a refusal wins over a hold: the stroke across the page for a read card, its touch-down on a presented layer, is still refused `across` — no stroke either way', () => {
    const card = node({ role: 'button', identifier: 'card', rect: { x: 0, y: 900, width: 60, height: 200 } });
    const strip = node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { x: 0, y: 900, width: 60, height: 200 }, children: [card] });
    const tree = page(strip);
    const facts = sheetedFactsOf(tree);
    const onSheet = (toward: Direction) => planStroke(seeRead(startStrokes(), { facts, keyboard: undefined, target: card }), { kind: 'full', toward, reach: 1, gesture: BOX, read: { facts, target: card } });
    // Along the page, the stroke's touch-down is asked, and holds.
    expect(onSheet('down').of).toBe('hold');
    // Across it: refused, the hold never asked.
    expect(onSheet('right')).toMatchObject({ of: 'refuse', refused: { of: 'across', rect: PAGE, axis: 'vertical', toward: 'right', roomless: [strip.rect] } });
  });

  it('before a read (D90): a candidate along the stroke judged without room (a 60-px-wide strip nested in the page) is named with that, the refusal `unfound` — and so not `targetRead`: a `within` naming it would be followed', () => {
    const strip = node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { x: 0, y: 900, width: 60, height: 200 } });
    const tree = page(strip);
    const across = acrossOf(planOn(tree, 'right'));
    expect(across).toEqual({ rect: PAGE, axis: 'vertical', toward: 'right', roomless: [strip.rect], unfound: true });
    expect(acrossUnstroked(across, factsOf(tree), BOX)).toEqual({ rect: PAGE, axis: 'vertical', along: { view: { role: 'scrollable', label: null, identifier: null, rect: strip.rect }, noRoom: true } });
  });
});

describe('strokedBeside — the listed scroll views along the stroke the swipes did not go over, before a read found the target (D76)', () => {
  /** android scroll-bounded's two vertical lists, as uiautomator dumps them: `upper` the larger, `lower` below it. */
  const UPPER: Rect = { x: 0, y: 303, width: 1080, height: 605 };
  const LOWER: Rect = { x: 0, y: 1046, width: 1080, height: 495 };
  const list = (rect: Rect, extra: Partial<UiNode> = {}): UiNode => node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { ...rect }, ...extra });
  const bounded = (...more: UiNode[]): UiNode => screenOf([list(UPPER), list(LOWER, { identifier: 'lower' }), ...more]);
  /** One stroke `toward` planned and sent over `tree`'s read: its memory and the points as drawn. */
  const sentOn = (tree: UiNode, toward: Direction, target?: UiNode) => {
    const plan = planOn(tree, toward, { target });
    return { memory: strokeSent(plan.memory), drawn: sends(plan).points };
  };

  it('names the sibling list the strokes never went over: they went over the largest, `upper`', () => {
    const tree = bounded();
    const { memory, drawn } = sentOn(tree, 'down');
    expect(drawn !== undefined && containsPoint(UPPER, drawn.from)).toBe(true);
    expect(strokedBeside(memory, factsOf(tree), 'down', BOX)).toEqual({ axis: 'vertical', strokedOver: UPPER, others: [{ role: 'scrollable', label: null, identifier: 'lower', rect: LOWER }] });
    // No other list along the stroke: nothing to name.
    const alone = screenOf([list(UPPER)]);
    const one = sentOn(alone, 'down');
    expect(strokedBeside(one.memory, factsOf(alone), 'down', BOX)).toBeUndefined();
  });

  /**
   * `tree`'s facts with no main scroller (scroll-read.ts#mainScrollerOf's undefined: every list beneath a typed layer
   * or hidden), so a stroke for no target goes over the screen box whatever lists the tree holds.
   */
  const boxFactsOf = (tree: UiNode) => ({ ...factsOf(tree), mainScroller: () => undefined });
  const planOnBox = (tree: UiNode, toward: Direction) =>
    planStroke(seeRead(startStrokes(), { facts: boxFactsOf(tree), keyboard: undefined, target: undefined }), { kind: 'full', toward, reach: 1, gesture: BOX, read: { facts: boxFactsOf(tree), target: undefined } });
  const sentOnBox = (tree: UiNode, toward: Direction) => {
    const plan = planOnBox(tree, toward);
    return { memory: strokeSent(plan.memory), drawn: sends(plan).points };
  };

  it('leaves out the one holding the last touch-down: over the screen box (no main scroller: a read whose every list lies beneath a typed layer, or hidden) the list the finger landed in is not named, the other is', () => {
    const loose = (rect: Rect, identifier: string): UiNode => node({ role: 'scrollable', identifier, scrollAxis: 'vertical', rect: { ...rect } });
    const tree = screenOf([loose(UPPER, 'upper'), loose({ x: 0, y: 1300, width: 1080, height: 495 }, 'lower')]);
    const { memory, drawn } = sentOnBox(tree, 'up');
    expect(drawn !== undefined && containsPoint(UPPER, drawn.from)).toBe(true);
    // Over the screen box the touch-down is said, and the list it lies in.
    expect(strokedBeside(memory, boxFactsOf(tree), 'up', BOX)).toEqual({ axis: 'vertical', at: drawn?.from, landed: UPPER, others: [{ role: 'scrollable', label: null, identifier: 'lower', rect: { x: 0, y: 1300, width: 1080, height: 495 } }] });
    // No stroke sent yet (the plan held): no touch-down to leave out or to say.
    const held = planOnBox(tree, 'up').memory;
    expect(strokedBeside(held, boxFactsOf(tree), 'up', BOX)?.others.map((o) => o.identifier)).toEqual(['upper', 'lower']);
    expect(strokedBeside(held, boxFactsOf(tree), 'up', BOX)).not.toHaveProperty('at');
    // After a turn the touch-down said is the LAST stroke's (the content-down one, low on the screen), each one's list left out.
    const three = screenOf([loose(UPPER, 'upper'), loose({ x: 0, y: 1300, width: 1080, height: 300 }, 'mid'), loose({ x: 0, y: 1850, width: 1080, height: 300 }, 'low')]);
    const up = sentOnBox(three, 'up');
    const turned = planStroke(up.memory, { kind: 'full', toward: 'down', reach: 1, gesture: BOX, read: { facts: boxFactsOf(three), target: undefined } });
    expect(sends(turned).points.from).toEqual({ x: 540, y: 1776 });
    const said = strokedBeside(strokeSent(turned.memory), boxFactsOf(three), 'down', BOX);
    expect(said).toMatchObject({ at: { x: 540, y: 1776 } });
    expect(said?.others.map((o) => o.identifier)).toEqual(['mid', 'low']);
    // A touch-down in no list: the point alone; of two lists holding it, the inner one.
    const apart = screenOf([loose({ x: 0, y: 1300, width: 1080, height: 300 }, 'a'), loose({ x: 0, y: 1700, width: 1080, height: 300 }, 'b')]);
    const off = sentOnBox(apart, 'up');
    expect(strokedBeside(off.memory, boxFactsOf(apart), 'up', BOX)).toMatchObject({ at: { x: 540, y: 444 }, others: [{ identifier: 'a' }, { identifier: 'b' }] });
    expect(strokedBeside(off.memory, boxFactsOf(apart), 'up', BOX)).not.toHaveProperty('landed');
    const inner: Rect = { x: 0, y: 400, width: 1080, height: 100 };
    const nested = screenOf([loose(UPPER, 'outer'), loose(inner, 'inner'), loose({ x: 0, y: 1300, width: 1080, height: 300 }, 'a')]);
    const into = sentOnBox(nested, 'up');
    expect(strokedBeside(into.memory, boxFactsOf(nested), 'up', BOX)).toMatchObject({ landed: inner, others: [{ identifier: 'a' }] });
  });

  it('leaves out a list ANY swipe of the call touched down in, not only the last: an earlier swipe inside a nested list, the last over the page holding it', () => {
    const PAGE: Rect = { x: 0, y: 0, width: 1080, height: 1800 };
    const NESTED: Rect = { x: 0, y: 200, width: 1080, height: 400 };
    const SIBLING: Rect = { x: 0, y: 1850, width: 1080, height: 300 };
    // The first read tells the page horizontal (a pager): a `down` stroke goes inside the nested list (D59b).
    const as = (axis: 'horizontal' | 'vertical') => screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: axis, rect: { ...PAGE }, children: [list(NESTED, { identifier: 'nested' })] }), list(SIBLING, { identifier: 'sibling' })]);
    const first = planOn(as('horizontal'), 'down');
    expect(sends(first).box).toEqual(NESTED);
    // The next read tells it vertical: the stroke goes over the page, touching down below the nested list.
    const page = as('vertical');
    const second = planStroke(strokeSent(first.memory), { kind: 'full', toward: 'down', reach: 1, gesture: BOX, read: { facts: factsOf(page), target: undefined } });
    expect(sends(second).box).toEqual(PAGE);
    const { points } = sends(second);
    expect(containsPoint(NESTED, points.from)).toBe(false);
    expect(strokedBeside(strokeSent(second.memory), factsOf(page), 'down', BOX)?.others.map((o) => o.identifier)).toEqual(['sibling']);
  });

  it('leaves out one across the axis: a carousel beside the lists is no scroll view a vertical stroke could have tried', () => {
    const tree = bounded(node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', identifier: 'chips', rect: { x: 0, y: 1600, width: 1080, height: 300 } }));
    const { memory } = sentOn(tree, 'down');
    expect(strokedBeside(memory, factsOf(tree), 'down', BOX)?.others.map((o) => o.identifier)).toEqual(['lower']);
  });

  it('undefined once a read found the target: its own scroll views are the candidates', () => {
    const row = node({ role: 'button', identifier: 'row', rect: { x: 0, y: 1600, width: 1080, height: 100 } });
    const tree = screenOf([list(UPPER), list(LOWER, { identifier: 'lower', children: [row] })]);
    const { memory } = sentOn(tree, 'down', row);
    expect(strokedBeside(memory, factsOf(tree), 'down', BOX)).toBeUndefined();
  });

  it('undefined when the last stroke went ACROSS the scroll view it was drawn over (D59b\'s `across` says that): sent while its axis was untold, told at the stop', () => {
    const tree = screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...UPPER } }), list(LOWER, { identifier: 'lower' })]);
    const untold = screenOf([node({ role: 'scrollable', clipsDescendants: true, rect: { ...UPPER } }), list(LOWER, { identifier: 'lower' })]);
    const { memory } = sentOn(untold, 'down');
    expect(strokedAcross(memory, factsOf(tree), 'down', BOX)).toMatchObject({ rect: UPPER, axis: 'horizontal' });
    expect(strokedBeside(memory, factsOf(tree), 'down', BOX)).toBeUndefined();
  });

  it('orders several largest first, whatever their order in the tree', () => {
    const tree = bounded(list({ x: 0, y: 1600, width: 1080, height: 100 }, { identifier: 'small' }), list({ x: 0, y: 1750, width: 1080, height: 400 }, { identifier: 'mid' }));
    const { memory } = sentOn(tree, 'down');
    expect(strokedBeside(memory, factsOf(tree), 'down', BOX)?.others.map((o) => o.identifier)).toEqual(['lower', 'mid', 'small']);
  });

  it('leaves out text inputs and the keyboard\'s own scroll views', () => {
    const field = node({ role: 'textfield', clipsDescendants: true, scrollAxis: 'vertical', identifier: 'field', rect: { x: 0, y: 1600, width: 1080, height: 200 } });
    const keyboard = node({ role: 'keyboard', ofKeyboard: true, rect: { x: 0, y: 1850, width: 1080, height: 370 }, children: [list({ x: 0, y: 1850, width: 1080, height: 120 }, { identifier: 'strip', ofKeyboard: true })] });
    const tree = bounded(field, keyboard);
    const { memory } = sentOn(tree, 'down');
    expect(strokedBeside(memory, factsOf(tree), 'down', BOX)?.others.map((o) => o.identifier)).toEqual(['lower']);
  });
});

describe('a named scroll view (`within`, D78) — the one the strokes go over until the target is read', () => {
  /** android scroll-bounded's real dump (API 33): `upper` [0,303][1080,908] the larger, `lower` [0,1046][1080,1541] beside it. */
  const bounded = parseDump(readFileSync(new URL('../fixtures/truth/android-averi_lab-api33/scroll-bounded.xml', import.meta.url), 'utf8'));
  const UPPER: Rect = { x: 0, y: 303, width: 1080, height: 605 };
  const LOWER: Rect = { x: 0, y: 1046, width: 1080, height: 495 };
  const ask = (tree: UiNode, target?: UiNode) => ({ kind: 'full' as const, toward: 'down' as const, reach: 1, gesture: BOX, read: { facts: factsOf(tree), target } });

  it('in place of the largest scroller: the stroke touches down inside `lower`, not at `upper`\'s centre row (540,788)', () => {
    expect(sends(planStroke(startStrokes(), ask(bounded))).points.from).toEqual({ x: 540, y: 788 });
    const stroke = sends(planStroke(nameScrollView(startStrokes(), factsOf(bounded), LOWER), ask(bounded)));
    expect(stroke.box).toEqual(LOWER);
    expect(containsPoint(LOWER, stroke.points.from)).toBe(true);
  });

  it('the scroll views nested in it stay candidates after it (D59b): a horizontal page named, a `down` stroke goes inside its vertical list', () => {
    const PAGE: Rect = { x: 0, y: 0, width: 1080, height: 1800 };
    const INNER: Rect = { x: 0, y: 400, width: 1080, height: 800 };
    const tree = screenOf([
      node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { x: 0, y: 0, width: 1080, height: 2220 }, identifier: 'largest' }),
      node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...PAGE }, children: [node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { ...INNER } })] }),
    ]);
    expect(sends(planStroke(nameScrollView(startStrokes(), factsOf(tree), PAGE), ask(tree))).box).toEqual(INNER);
  });

  it('kept by a read that lost it (the list moved), with what was drawn over it then; a read that did not read keeps the last candidates', () => {
    const named = nameScrollView(startStrokes(), factsOf(bounded), LOWER);
    const moved = screenOf([scroller(UPPER)]);
    expect(sends(planStroke(named, ask(moved))).box).toEqual(LOWER);
    const planned = planStroke(named, ask(bounded)).memory;
    expect(sends(planStroke(planned, { ...ask(bounded), read: undefined })).box).toEqual(LOWER);
  });

  it('a read that lost it keeps its axes as named — its nested scroll views still candidates — and the latest cut drawn over it, not the first', () => {
    const PAGE: Rect = { x: 0, y: 0, width: 1080, height: 1800 };
    const INNER: Rect = { x: 0, y: 400, width: 1080, height: 800 };
    const paged = screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...PAGE }, children: [node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'vertical', rect: { ...INNER } })] })]);
    const gone = screenOf([]);
    expect(sends(planStroke(nameScrollView(startStrokes(), factsOf(paged), PAGE), ask(gone))).box).toEqual(INNER);
    // Named on a read with nothing over `lower`; the next read draws a bar over its lower part; the one after lost it.
    const named = nameScrollView(startStrokes(), factsOf(bounded), LOWER);
    const BAR: Rect = { x: 0, y: 1400, width: 1080, height: 141 };
    const barred = screenOf([scroller(UPPER), scroller(LOWER), cover(BAR)]);
    const cut = planStroke(named, ask(barred));
    expect(sends(cut).coverTop).toBe(BAR.y);
    expect(sends(planStroke(cut.memory, ask(gone))).coverTop).toBe(BAR.y);
  });

  it('once a read finds the target, its own scroll views: `within` no longer counts', () => {
    const p = [...everyNode(bounded)].find((n) => n.identifier === 'lab.scroll-bounded.P')!;
    const named = nameScrollView(startStrokes(), factsOf(bounded), LOWER);
    const found = seeRead(named, { facts: factsOf(bounded), keyboard: undefined, target: p });
    expect(sends(planStroke(found, ask(bounded, p))).box).toEqual(UPPER);
  });

  it('strokedBeside names `upper`, the list the named strokes did not go over', () => {
    const plan = planStroke(nameScrollView(startStrokes(), factsOf(bounded), LOWER), ask(bounded));
    expect(strokedBeside(strokeSent(plan.memory), factsOf(bounded), 'down', BOX)).toEqual({ axis: 'vertical', strokedOver: LOWER, others: [{ role: 'scrollable', label: null, identifier: null, rect: UPPER }] });
  });

  // D80: a named scroll view with no room for a stroke — the keyboard over all of `lower` but 54 px of it (a keyboard
  // whose top lies at 1100, `lower` 1046–1541) — is NO stroke: the plan says so (`noRoom`) rather than fall back to the
  // gesture box whole, whose stroke would touch down on `upper` or anything else (ADR 0010's D78 residual 1).
  const keyboardAt = (y: number, memory: StrokeMemory): StrokeMemory => seeRead(memory, { facts: factsOf(bounded), keyboard: { lineY: y, remedy: BACK }, target: undefined });

  it('no room in the named one under the keyboard: `noRoom` names it, the room left and the keyboard (its line and its remedy) — no fallback to the gesture box decided', () => {
    const plan = planStroke(keyboardAt(1100, nameScrollView(startStrokes(), factsOf(bounded), LOWER)), ask(bounded));
    expect(refusal(plan)).toEqual({ of: 'noRoom', rect: LOWER, toward: 'down', side: 'height', room: 54, floor: 80, keyboard: { lineY: 1100, remedy: BACK } });
    // 80 above the keyboard is room: the stroke goes inside `lower`, above it.
    const roomy = planStroke(keyboardAt(1046 + MIN_STROKE_BOX, nameScrollView(startStrokes(), factsOf(bounded), LOWER)), ask(bounded));
    expect(refusal(roomy)).toBeUndefined();
    expect(sends(roomy)).toMatchObject({ box: LOWER, coverTop: 1126 });
  });

  it('…and none named, the same keyboard over the largest scroller leaves the fallback as it was: the gesture box whole, no `noRoom`', () => {
    const plan = planStroke(keyboardAt(305, startStrokes()), ask(bounded));
    expect(refusal(plan)).toBeUndefined();
    expect(sends(plan)).toMatchObject({ box: BOX, coverTop: 305 });
  });

  it('…a keyboard above the named one\'s top leaves it no room at all (0), not a negative one', () => {
    expect(refusal(planStroke(keyboardAt(900, nameScrollView(startStrokes(), factsOf(bounded), LOWER)), ask(bounded)))).toEqual({ of: 'noRoom', rect: LOWER, toward: 'down', side: 'height', room: 0, floor: 80, keyboard: { lineY: 900, remedy: BACK } });
  });

  it('…a round whose tree did not read judges it as the last plan did: still no room (the round holds for a read before it stops on it, scroll-rounds.ts)', () => {
    const first = planStroke(keyboardAt(1100, nameScrollView(startStrokes(), factsOf(bounded), LOWER)), ask(bounded));
    expect(refusal(planStroke(first.memory, { ...ask(bounded), read: undefined }))).toEqual({ of: 'noRoom', rect: LOWER, toward: 'down', side: 'height', room: 54, floor: 80, keyboard: { lineY: 1100, remedy: BACK } });
  });

  it('…a refusal wins over a hold: the gesture box\'s touch-down on a presented layer still answers `noRoom` — no stroke either way, and the stop names the scroll view', () => {
    // Where the fallback over the gesture box would touch down lies on a presented layer.
    const onSheet = { kind: 'full' as const, toward: 'down' as const, reach: 1, gesture: BOX, read: { facts: sheetedFactsOf(bounded), target: undefined } };
    // None named: the fallback's touch-down is asked, and holds.
    expect(planStroke(keyboardAt(1100, startStrokes()), onSheet).of).toBe('hold');
    // `lower` named, no room in it under the keyboard: refused, the hold never asked.
    expect(planStroke(keyboardAt(1100, nameScrollView(startStrokes(), factsOf(bounded), LOWER)), onSheet)).toMatchObject({
      of: 'refuse',
      refused: { of: 'noRoom', rect: LOWER, toward: 'down', side: 'height', room: 54, floor: 80, keyboard: { lineY: 1100, remedy: BACK } },
    });
  });

  it('…once a read has found the target, `within` counts no more, nor its room: the target\'s own scroll views, their fallback', () => {
    const p = [...everyNode(bounded)].find((n) => n.identifier === 'lab.scroll-bounded.P')!;
    const named = nameScrollView(startStrokes(), factsOf(bounded), LOWER);
    const found = seeRead(named, { facts: factsOf(bounded), keyboard: { lineY: 305, remedy: BACK }, target: p });
    const plan = planStroke(found, ask(bounded, p));
    expect(refusal(plan)).toBeUndefined();
    expect(sends(plan).box).toEqual(BOX);
  });

  it('…no room off the screen: one the gesture box does not meet has 0; no keyboard cutting it, none said; a screen-box stroke and no gesture box ask nothing of it', () => {
    const named = nameScrollView(startStrokes(), factsOf(bounded), LOWER);
    const above: Rect = { x: 0, y: 0, width: 1080, height: 1000 };
    expect(refusal(planStroke(named, { ...ask(bounded), gesture: above }))).toEqual({ of: 'noRoom', rect: LOWER, toward: 'down', side: 'height', room: 0, floor: 80 });
    // The gesture box cut at 1100 (a system band, say): 54 of it on screen, no keyboard said.
    expect(refusal(planStroke(named, { ...ask(bounded), gesture: { x: 0, y: 0, width: 1080, height: 1100 } }))).toEqual({ of: 'noRoom', rect: LOWER, toward: 'down', side: 'height', room: 54, floor: 80 });
    // A keyboard below the part on screen, or at its very bottom, does not cut it: not said.
    expect(refusal(planStroke(keyboardAt(1100, named), { ...ask(bounded), gesture: { x: 0, y: 0, width: 1080, height: 1100 } }))).toEqual({ of: 'noRoom', rect: LOWER, toward: 'down', side: 'height', room: 54, floor: 80 });
    expect(refusal(planStroke(keyboardAt(1300, named), { ...ask(bounded), gesture: { x: 0, y: 0, width: 1080, height: 1100 } }))).toEqual({ of: 'noRoom', rect: LOWER, toward: 'down', side: 'height', room: 54, floor: 80 });
    expect(refusal(planStroke(keyboardAt(1100, named), { ...ask(bounded), screenBox: true }))).toBeUndefined();
    expect(refusal(planStroke(keyboardAt(1100, named), { ...ask(bounded), gesture: undefined }))).toBeUndefined();
  });

  it('…a sideways stroke is judged on the width while the keyboard leaves its line room: a 60-wide named strip the keyboard cuts 300 below its top has 60', () => {
    const STRIP: Rect = { x: 500, y: 400, width: 60, height: 600 };
    const tree = screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...STRIP } })]);
    const named = seeRead(nameScrollView(startStrokes(), factsOf(tree), STRIP), { facts: factsOf(tree), keyboard: { lineY: 700, remedy: BACK }, target: undefined });
    expect(refusal(planStroke(named, { kind: 'full', toward: 'right', reach: 1, gesture: BOX, read: { facts: factsOf(tree), target: undefined } }))).toEqual({ of: 'noRoom', rect: STRIP, toward: 'right', side: 'width', room: 60, floor: 80 });
    // One running past the gesture box is judged on its part on it — 30 of its 200.
    const PAST: Rect = { x: 1050, y: 400, width: 200, height: 600 };
    const past = screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...PAST } })]);
    expect(refusal(planStroke(nameScrollView(startStrokes(), factsOf(past), PAST), { kind: 'full', toward: 'right', reach: 1, gesture: BOX, read: { facts: factsOf(past), target: undefined } }))).toEqual({ of: 'noRoom', rect: PAST, toward: 'right', side: 'width', room: 30, floor: 80 });
  });

  it(`…a sideways stroke over one the keyboard leaves under TOUCH_SLOP (${TOUCH_SLOP}) of its height: \`noRoom\` with that height and the keyboard — never a stroke on the keys`, () => {
    const CAROUSEL: Rect = { x: 0, y: 1700, width: 1080, height: 180 };
    const tree = screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...CAROUSEL } })]);
    const sideways = (keyboardTop: number) =>
      planStroke(seeRead(nameScrollView(startStrokes(), factsOf(tree), CAROUSEL), { facts: factsOf(tree), keyboard: { lineY: keyboardTop, remedy: BACK }, target: undefined }), {
        kind: 'full',
        toward: 'right',
        reach: 1,
        gesture: BOX,
        read: { facts: factsOf(tree), target: undefined },
      });
    // Wholly below the keyboard: none of its height above it.
    expect(refusal(sideways(1300))).toEqual({ of: 'noRoom', rect: CAROUSEL, toward: 'right', side: 'height above the line', room: 0, floor: 24, keyboard: { lineY: 1300, remedy: BACK } });
    expect(refusal(sideways(1700 + TOUCH_SLOP - 1))).toEqual({ of: 'noRoom', rect: CAROUSEL, toward: 'right', side: 'height above the line', room: TOUCH_SLOP - 1, floor: 24, keyboard: { lineY: 1723, remedy: BACK } });
    // TOUCH_SLOP above it is room: the stroke inside it, above the keys.
    const roomy = sideways(1700 + TOUCH_SLOP);
    expect(refusal(roomy)).toBeUndefined();
    expect(sends(roomy)).toMatchObject({ box: CAROUSEL, coverTop: 1724 });
    // Narrow as well as covered: the keyboard said first — hiding it is part of the way out.
    const STRIP: Rect = { x: 500, y: 1700, width: 60, height: 180 };
    const strip = screenOf([node({ role: 'scrollable', clipsDescendants: true, scrollAxis: 'horizontal', rect: { ...STRIP } })]);
    const named = seeRead(nameScrollView(startStrokes(), factsOf(strip), STRIP), { facts: factsOf(strip), keyboard: { lineY: 1300, remedy: BACK }, target: undefined });
    expect(refusal(planStroke(named, { kind: 'full', toward: 'left', reach: 1, gesture: BOX, read: { facts: factsOf(strip), target: undefined } }))).toEqual({ of: 'noRoom', rect: STRIP, toward: 'left', side: 'height above the line', room: 0, floor: 24, keyboard: { lineY: 1300, remedy: BACK } });
  });

  it('…room cut by what is drawn over it: the named one\'s 120 above the keyboard is enough by itself, a bar over its lower half leaves too little — `noRoom` with the 120', () => {
    const SHORT: Rect = { x: 0, y: 1000, width: 1080, height: 120 };
    const tree = screenOf([scroller(SHORT), cover({ x: 0, y: 1070, width: 1080, height: 50 })]);
    const plan = planStroke(nameScrollView(startStrokes(), factsOf(tree), SHORT), { kind: 'full', toward: 'down', reach: 1, gesture: BOX, read: { facts: factsOf(tree), target: undefined } });
    expect(refusal(plan)).toEqual({ of: 'noRoom', rect: SHORT, toward: 'down', side: 'height', room: 120, floor: 80 });
  });
});

describe('the memory — what a plan keeps for a round whose tree did not read, and for a read that lost the target', () => {
  const row = (y: number) => node({ role: 'button', identifier: 'row', rect: { x: 66, y, width: 948, height: 73 } });

  it('a round whose tree did not read strokes as the last plan did: its scroll views and the last read\'s keyboard line, judged again over that round\'s gesture box', () => {
    const r = row(2400);
    const tree = screenOf([scroller(LIST, [r]), cover(BAR)]);
    const first = planOn(tree, 'down', { target: r, keyboardTop: 1700 });
    expect(sends(first)).toMatchObject({ box: LIST, coverTop: 1700 });
    const blind = planStroke(strokeSent(first.memory), { kind: 'full', toward: 'down', reach: 1, gesture: BOX, read: undefined });
    expect(sends(blind)).toEqual(sends(first));
  });

  it('a scroll view remembered from the read that found the target keeps its cut when a later read no longer holds a list of that rect (the page moved it, 0,825 → 0,401); the cut it keeps is the LATEST read that held the list', () => {
    const r = row(-300);
    const found = after(screenOf([scroller(LIST, [r]), cover(BAR)]), { target: r });
    const moved = factsOf(listUnder({ x: 0, y: 401, width: 1080, height: 1753 }, [BAR]));
    expect(sends(planStroke(found, { kind: 'full', toward: 'down', reach: 1, gesture: BOX, read: { facts: moved, target: undefined } }))).toMatchObject({ box: LIST, coverTop: 1840 });
    const banner = planStroke(found, { kind: 'full', toward: 'down', reach: 1, gesture: BOX, read: { facts: factsOf(listUnder(LIST, [{ x: 0, y: 1700, width: 1080, height: 100 }])), target: undefined } });
    expect(sends(banner).coverTop).toBe(1700);
    for (const kept of [banner.memory, strokeSent(banner.memory)]) {
      expect(sends(planStroke(kept, { kind: 'full', toward: 'down', reach: 1, gesture: BOX, read: { facts: moved, target: undefined } })).coverTop).toBe(1700);
    }
  });
});

describe('touchedOn — the node drawn over the scroll view a SENT stroke touched down on', () => {
  const TITLE = node({ role: 'text', label: 'Account', identifier: 'account.title', rect: { x: 0, y: 1050, width: 1080, height: 100 } });
  const HEADER = node({ role: 'container', rect: { x: 0, y: 825, width: 1080, height: 400 }, children: [TITLE] });
  const tree = screenOf([scroller(LIST), HEADER]);

  it('a content-up stroke over the list touches down in a floating header (which the cut does not model): its node drawn on top is named, with the point and the list', () => {
    const plan = planOn(tree, 'up');
    expect(sends(plan).points.from).toEqual({ x: 540, y: 1104 });
    expect(touchedOn(strokeSent(plan.memory), factsOf(tree), sends(plan).points)).toEqual({
      at: { x: 540, y: 1104 },
      on: { role: 'text', label: 'Account', identifier: 'account.title', rect: TITLE.rect },
      container: LIST,
    });
  });

  it('nothing for a stroke not sent (held — the memory as planned), for one over the screen box, or for no stroke drawn', () => {
    const plan = planOn(tree, 'up');
    expect(touchedOn(plan.memory, factsOf(tree), sends(plan).points)).toBeUndefined();
    const bare = planOn(screenOf([HEADER]), 'up');
    expect(touchedOn(strokeSent(bare.memory), factsOf(screenOf([HEADER])), sends(bare).points)).toBeUndefined();
    expect(touchedOn(strokeSent(plan.memory), factsOf(tree), undefined)).toBeUndefined();
  });
});

describe('planProbe — the fully: true flush check\'s probe, over a scroll view with room or not at all', () => {
  const STRIP: Rect = { x: 0, y: 1948, width: 1080, height: 30 };
  const probeOver = (tree: UiNode, scrollViews: Rect[], toward: Direction, keyboardTop?: number, maxTravel = 177) =>
    planProbe(startStrokes(), { toward, reach: 0.25, maxTravel, gesture: BOX, facts: factsOf(tree), scrollViews, keyboardTop });
  /** The probe the plan sends — failing the test when it refused one. */
  const probeSent = (plan: ProbePlan) => {
    if (plan.of !== 'send') throw new Error(`the probe was refused: ${plan.why}`);
    return plan;
  };

  it('no scroll view with room (a lone 30-px strip): no probe — never the screen box; from the strip outward, the first with room', () => {
    const tree = screenOf([scroller(LIST, [scroller(STRIP)])]);
    expect(probeOver(tree, [STRIP], 'down')).toEqual({ of: 'refuse', why: 'room' });
    expect(probeSent(probeOver(tree, [STRIP, LIST], 'down')).stroke).toMatchObject({ box: LIST, reach: 0.25, maxTravel: 177 });
  });

  it('room judged ABOVE the keyboard the probe keeps clear of: a list running on under the IME has room on the screen, none above it', () => {
    const under: Rect = { x: 0, y: 1340, width: 1080, height: 800 };
    const tree = screenOf([scroller(under)]);
    expect(probeSent(probeOver(tree, [under], 'up')).stroke.box).toEqual(under);
    expect(probeOver(tree, [under], 'up', 1398)).toEqual({ of: 'refuse', why: 'room' });
  });

  it('the probe toward a bottom edge keeps clear of what is drawn over the list, by the same rule as every stroke', () => {
    const { stroke } = probeSent(probeOver(listUnder(LIST, [BAR]), [LIST], 'down'));
    expect(stroke).toMatchObject({ toward: 'down', coverTop: 1840, box: LIST });
    expect(stroke.points.from.y).toBeLessThan(1840);
  });

  it('maxTravel caps the finger\'s travel, the touch-down kept, never under the 3 %-of-side floor', () => {
    const list: Rect = { x: 0, y: 242, width: 1080, height: 1736 };
    expect(probeSent(probeOver(listUnder(list), [list], 'up')).stroke.points).toEqual({ from: { x: 540, y: 589 }, to: { x: 540, y: 766 } });
    expect(probeSent(probeOver(listUnder(list), [list], 'up', undefined, 10)).stroke.points.to.y).toBe(589 + 52);
  });

  it('a sent probe is remembered as a stroke over its scroll view: a touch-down it made on a node drawn over the list is named', () => {
    const TITLE = node({ role: 'text', label: 'Account', rect: { x: 0, y: 1050, width: 1080, height: 100 } });
    const tree = screenOf([scroller(LIST), TITLE]);
    const planned = probeSent(probeOver(tree, [LIST], 'up'));
    expect(touchedOn(strokeSent(planned.memory), factsOf(tree), { from: { x: 540, y: 1100 }, to: { x: 540, y: 1300 } })?.on.label).toBe('Account');
  });
});

describe('the presented touch-down — asked of the scene at the points as sent', () => {
  it('Contacts\' discard popover, keyboard down: the stroke for the sheet\'s cell "add instant message" would touch down on the action sheet WDA types in the popover\'s layer — at the very point the driver would send', async () => {
    const tree = parseWdaSource(await readFile(new URL('../fixtures/wda-capture-contacts-discard-popover.json', import.meta.url), 'utf8'));
    const cell = [...everyNode(tree)].find((x) => x.role === 'container' && x.label === 'add instant message')!;
    const plan = planOn(tree, 'down', { target: cell, gesture: { x: 0, y: 0, width: 402, height: 874 } });
    expect(plan).toMatchObject({ of: 'hold', presented: { touchDown: { x: 201, y: 712 } } });
    expect(plan).not.toHaveProperty('stroke');
  });

  it('the SWIFT form under the Fees half sheet: the stroke for `payee_city_input` below the fold goes over the form\'s own scroll view and touches down at (201,329), on the sheet\'s dim — not at the screen box\'s (201,699)', async () => {
    const tree = (await stackedLayers()).swiftFeesSheet;
    const field = [...everyNode(tree)].find((x) => x.identifier === 'swift_payment.form.payee_city_input')!;
    const plan = planOn(tree, 'down', { target: field, gesture: { x: 0, y: 0, width: 402, height: 874 } });
    expect(plan).toMatchObject({ of: 'hold', presented: { touchDown: { x: 201, y: 329 } } });
    // The scene is asked ONCE, at exactly the point the driver sends — not a point near it, not the screen box's.
    const scene = sceneOf(tree);
    const asked: Point[] = [];
    const recording = new Proxy(scene, {
      get: (target, key, receiver) =>
        key === 'presentedAt' ? (point: Point, on?: UiNode) => (asked.push({ ...point }), target.presentedAt(point, on)) : Reflect.get(target, key, receiver),
    });
    const facts = { tree, scene: recording, mainScroller: (along: ScrollAxis) => mainScrollerOf(tree, scene, () => false, along) };
    const recorded = planStroke(seeRead(startStrokes(), { facts, keyboard: undefined, target: field }), { kind: 'full', toward: 'down', reach: 1, gesture: { x: 0, y: 0, width: 402, height: 874 }, read: { facts, target: field } });
    expect(asked).toEqual([{ x: 201, y: 329 }]);
    expect(recorded.of).toBe('hold');
    // With nothing presented there, the same plan sends its stroke — from the very point it asked about.
    const bare = new Proxy(scene, { get: (target, key, receiver) => (key === 'presentedAt' ? () => undefined : Reflect.get(target, key, receiver)) });
    const clear = { tree, scene: bare, mainScroller: (along: ScrollAxis) => mainScrollerOf(tree, scene, () => false, along) };
    const sent = planStroke(seeRead(startStrokes(), { facts: clear, keyboard: undefined, target: field }), { kind: 'full', toward: 'down', reach: 1, gesture: { x: 0, y: 0, width: 402, height: 874 }, read: { facts: clear, target: field } });
    expect(sends(sent).points.from).toEqual({ x: 201, y: 329 });
  });

  it('a row of the presented sheet itself, below the sheet\'s fold (the New Contact sheet\'s "add url"): its stroke touches down on its own screen\'s form — nothing presented there', async () => {
    const tree = (await stackedLayers()).contactsSheet;
    const cell = [...everyNode(tree)].find((x) => x.role === 'container' && x.label === 'add url')!;
    const plan = planOn(tree, 'down', { target: cell, gesture: { x: 0, y: 0, width: 402, height: 874 } });
    expect(sends(plan).points).toBeDefined();
  });
});

// A38b: idb lists no scroll view, so before its motion is seen a sideways stroke for a target it lists went over the
// screen box — on the lab's carousel-in-list, C (378,138 354x85, past the carousel's right clip) was stroked at y 437,
// 256 pt below the carousel, and nothing moved. Any horizontal scroller holding C spans C's row: the stroke goes there.
describe('the target\'s row — on a tree that tells no scroll view, a sideways stroke for a listed target goes over its own row', () => {
  const idb = (): UiNode => parseIdbDescribeAll(readFileSync(new URL('../fixtures/truth/ios-iphone17-ios27/carousel-in-list.idb.json', import.meta.url), 'utf8'));
  const byId = (tree: UiNode, id: string): UiNode => {
    const found = [...everyNode(tree)].find((n) => n.identifier === id);
    if (found === undefined) throw new Error(`no ${id}`);
    return found;
  };
  const ROW: Rect = { x: 0, y: 138, width: 402, height: 85 };

  it('carousel-in-list under idb, C stroked `right`: over the screen box cut to C\'s row — 322,181 → 80,181, not 322,437', () => {
    const tree = idb();
    const plan = planOn(tree, 'right', { target: byId(tree, 'lab.carousel-in-list.C'), gesture: PHONE });
    expect(sends(plan)).toMatchObject({ box: ROW, points: { from: { x: 322, y: 181 }, to: { x: 80, y: 181 } } });
    expect(sends(planOn(tree, 'left', { target: byId(tree, 'lab.carousel-in-list.C'), gesture: PHONE }))).toMatchObject({ box: ROW, points: swipeVector(ROW, 'left', 'content') });
  });

  it('only sideways, only with the target read, only on the screen: a vertical stroke, no target, or a target off the screen keeps the screen box', () => {
    const tree = idb();
    const c = byId(tree, 'lab.carousel-in-list.C');
    expect(sends(planOn(tree, 'down', { target: c, gesture: PHONE }))).toMatchObject({ box: PHONE, points: swipeVector(PHONE, 'down', 'content') });
    expect(sends(planOn(tree, 'right', { gesture: PHONE }))).toMatchObject({ box: PHONE, points: swipeVector(PHONE, 'right', 'content') });
    expect(sends(planOn(tree, 'right', { target: byId(tree, 'lab.carousel-in-list.U'), gesture: PHONE }))).toMatchObject({ box: PHONE, points: swipeVector(PHONE, 'right', 'content') });
  });

  it('the keyboard line: a row at or below it is no row — the screen box above the keyboard; one it cuts is stroked above it; one it leaves under TOUCH_SLOP is none', () => {
    const tree = idb();
    const c = byId(tree, 'lab.carousel-in-list.C');
    const right = (keyboardTop: number) => sends(planOn(tree, 'right', { target: c, gesture: PHONE, keyboardTop }));
    // Above the row (138): the screen box's stroke, above the keys — never on them.
    expect(right(100)).toMatchObject({ box: PHONE, points: swipeVectorAbove(PHONE, 100, 'right', 'content') });
    expect(right(138)).toMatchObject({ box: PHONE, points: swipeVectorAbove(PHONE, 138, 'right', 'content') });
    // Inside it: the row cut at the line, 138..180, its stroke at 159, above the keys.
    expect(right(180)).toMatchObject({ box: { ...ROW, height: 42 }, points: { from: { x: 322, y: 159 }, to: { x: 80, y: 159 } } });
    // Inside it, 12 pt left (under TOUCH_SLOP 24): too thin for the stroke's line — the screen box above the keys.
    expect(right(150)).toMatchObject({ box: PHONE, points: swipeVectorAbove(PHONE, 150, 'right', 'content') });
    // Below it: the row whole, as with no keyboard.
    expect(right(400)).toMatchObject({ box: ROW, points: { from: { x: 322, y: 181 }, to: { x: 80, y: 181 } } });
  });

  it('the floor is the keyboard\'s alone: a thin target with no keyboard up, or one no keyboard cuts, gets its row whole — its centre line lies inside its scroller', () => {
    const thin = node({ role: 'button', identifier: 'thin', rect: { x: 378, y: 300, width: 354, height: 20 } });
    const flat = node({ role: 'container', flatList: true, readingOrder: true, rect: { x: 0, y: 0, width: 0, height: 0 }, children: [node({ role: 'other', rect: { ...PHONE } }), thin] });
    const row: Rect = { x: 0, y: 300, width: 402, height: 20 };
    expect(sends(planOn(flat, 'right', { target: thin, gesture: PHONE }))).toMatchObject({ box: row, points: swipeVector(row, 'right', 'content') });
    expect(sends(planOn(flat, 'right', { target: thin, gesture: PHONE, keyboardTop: 500 })).box).toEqual(row);
  });

  it('a row whose bottom touches the keyboard top is cut there: 1 pt left, under TOUCH_SLOP — the screen box above the keys', () => {
    const thin = node({ role: 'button', identifier: 'thin', rect: { x: 378, y: 300, width: 354, height: 1 } });
    const flat = node({ role: 'container', flatList: true, readingOrder: true, rect: { x: 0, y: 0, width: 0, height: 0 }, children: [node({ role: 'other', rect: { ...PHONE } }), thin] });
    expect(sends(planOn(flat, 'right', { target: thin, gesture: PHONE, keyboardTop: 301 }))).toMatchObject({ box: PHONE, points: swipeVectorAbove(PHONE, 301, 'right', 'content') });
  });

  it('a later read that does not find the target keeps the row, as it keeps the target\'s scroll views', () => {
    const tree = idb();
    const memory = seeRead(after(tree, { target: byId(tree, 'lab.carousel-in-list.C') }), { facts: factsOf(tree), keyboard: undefined, target: undefined });
    expect(sends(planStroke(memory, { kind: 'full', toward: 'right', reach: 1, gesture: PHONE, read: undefined })).box).toEqual(ROW);
  });

  it('once the motion shows a region: a stroke carrying content back goes over the region; one the region does not take (`screenBox`) over the row, not the screen box', () => {
    const tree = idb();
    const c = byId(tree, 'lab.carousel-in-list.C');
    const region: Rect = { x: 24, y: 140, width: 354, height: 80 };
    const memory = seeRead(startStrokes(), { facts: factsOf(tree), keyboard: undefined, target: c, region: { rect: region, axis: 'horizontal' } });
    const ask = { kind: 'full', toward: 'left', reach: 1, gesture: PHONE, read: { facts: factsOf(tree), target: c } } as const;
    expect(sends(planStroke(memory, ask)).box).toEqual(region);
    expect(sends(planStroke(memory, { ...ask, toward: 'right', screenBox: true })).box).toEqual(ROW);
  });

  it('a region the motion showed moving sideways, the target read, stroked for `down`: no across fact — its axis is the strokes\', not the tree\'s (idb tells none) — so the stroke goes over the region as before', () => {
    const tree = idb();
    const c = byId(tree, 'lab.carousel-in-list.C');
    const region: Rect = { x: 24, y: 140, width: 354, height: 80 };
    const memory = seeRead(startStrokes(), { facts: factsOf(tree), keyboard: undefined, target: c, region: { rect: region, axis: 'horizontal' } });
    const plan = planStroke(memory, { kind: 'full', toward: 'down', reach: 1, gesture: PHONE, read: { facts: factsOf(tree), target: c } });
    expect(sends(plan).box).toEqual(region);
  });

  it('a region lying below the keyboard line has no room for a sideways stroke (A89): the row above the keys takes it, never the region on them', () => {
    const tree = idb();
    const c = byId(tree, 'lab.carousel-in-list.C');
    const region: Rect = { x: 24, y: 600, width: 354, height: 80 };
    const memory = seeRead(startStrokes(), { facts: factsOf(tree), keyboard: { lineY: 500, remedy: BACK }, target: c, region: { rect: region, axis: 'horizontal' } });
    const plan = planStroke(memory, { kind: 'full', toward: 'left', reach: 1, gesture: PHONE, read: { facts: factsOf(tree), target: c } });
    expect(sends(plan)).toMatchObject({ box: ROW, coverTop: 500, points: swipeVectorAbove(ROW, 500, 'left', 'content') });
    expect(sends(plan).points.from.y).toBeLessThan(500);
  });

  it('a tree that tells the target\'s scroll view is untouched: WDA\'s carousel-in-list strokes inside the carousel', async () => {
    const wda = parseWdaSource(await readFile(new URL('../fixtures/wda-capture-lab-carousel-in-list.json', import.meta.url), 'utf8'));
    const c = [...everyNode(wda)].find((n) => n.identifier === 'lab.carousel-in-list.C');
    expect(c).toBeDefined();
    expect(sends(planOn(wda, 'right', { target: c, gesture: PHONE })).box).toEqual({ x: 24, y: 138, width: 354, height: 85 });
  });
});

// D90 (ADR 0010's D89 and D90 amendments): with no scroll view taken, the stroke over the screen box ran inside the
// lab's card-tall T (Android's `clickable`, iOS's Button) from touch-down to lift-off and pressed it every time; with
// one end off the node (`open`), nothing was pressed. The plan keeps the stroke's line off such a node, or refuses it.
describe('the press lane inside a scroll view whose axis the tree does not tell (D91)', () => {
  const VIEW: Rect = { x: 0, y: 400, width: 1080, height: 1000 };
  const view = (children: UiNode[], axis?: ScrollAxis): UiNode => node({ role: 'container', rect: { ...VIEW }, clipsDescendants: true, ...(axis && { scrollAxis: axis }), children });
  const card = (rect: Rect): UiNode => node({ role: 'other', identifier: 'card', rect: { ...rect }, clickable: true });
  const WIDE = card({ x: 0, y: 400, width: 700, height: 1000 });
  const from = (plan: StrokePlan | ProbePlan): Point => {
    if (plan.of !== 'send') throw new Error(`the plan answered ${plan.of}`);
    return plan.stroke.points.from;
  };

  it('untold: a stroke with both ends on one card moves beside it, its ends along unchanged; told along the stroke, or an end off the card, it stands to the pixel', () => {
    expect(sends(planOn(screenOf([view([WIDE])]), 'down', { usable: BANDED })).points).toEqual({ from: { x: 724, y: 1200 }, to: { x: 724, y: 600 } });
    expect(sends(planOn(screenOf([view([WIDE], 'vertical')]), 'down', { usable: BANDED })).points).toEqual({ from: { x: 540, y: 1200 }, to: { x: 540, y: 600 } });
    const half = card({ x: 0, y: 900, width: 700, height: 500 });
    expect(sends(planOn(screenOf([view([half])]), 'down', { usable: BANDED }))).toMatchObject({ box: VIEW, points: { from: { x: 540 } } });
  });

  it('the moved line keeps inside the view and off what is drawn over it: a FAB beside the card at the touch-down leaves no lane, and the stroke stands', () => {
    const fab = node({ role: 'button', label: 'Add', rect: { x: 720, y: 1100, width: 340, height: 200 } });
    expect(from(planOn(screenOf([view([WIDE]), fab]), 'up', { usable: BANDED })).x).toBe(724);
    expect(from(planOn(screenOf([view([WIDE]), { ...fab, rect: { ...fab.rect, y: 500 } }]), 'up', { usable: BANDED })).x).toBe(540);
  });

  it('no lane: the first stroke is sent as drawn; one that moved nothing is not repeated, the node and the scroll view named; with no such evidence it goes on', () => {
    const tree = screenOf([view([card(VIEW)])]);
    const ask = { kind: 'full', toward: 'down', reach: 1, gesture: BOX, usable: BANDED, read: { facts: factsOf(tree), target: undefined } } as const;
    const first = planStroke(after(tree), ask);
    expect(from(first).x).toBe(540);
    const sent = strokeSent(first.memory);
    expect(from(planStroke(sent, { ...ask, unmoved: false })).x).toBe(540);
    expect(refusal(planStroke(sent, { ...ask, unmoved: true }))).toMatchObject({ of: 'clickable', node: { identifier: 'card' }, unmoved: { view: VIEW, toward: 'down' } });
    // Held or refused, not sent: nothing of it to repeat.
    expect(from(planStroke(first.memory, { ...ask, unmoved: true })).x).toBe(540);
  });

  it('a nested scroll view under the touch-down has the drag: of untold axis, the lane lies inside it or the stroke stands; told along the stroke, it stands', () => {
    const OUTER: Rect = { x: 0, y: 200, width: 1080, height: 1900 };
    const PAGER: Rect = { x: 0, y: 800, width: 1080, height: 700 };
    const nest = (page: Rect, axis?: ScrollAxis): UiNode =>
      screenOf([node({ role: 'container', rect: OUTER, clipsDescendants: true, children: [node({ role: 'container', rect: PAGER, clipsDescendants: true, ...(axis && { scrollAxis: axis }), children: [card(page)] })] })]);
    const whole: Rect = { x: 60, y: 800, width: 960, height: 700 };
    for (const toward of ['right', 'left'] as const) {
      const plan = planOn(nest(whole), toward, { usable: BANDED });
      expect(from(plan).y).toBe(1150);
      const again = planStroke(strokeSent(plan.memory), { kind: 'full', toward, reach: 1, gesture: BOX, usable: BANDED, read: { facts: factsOf(nest(whole)), target: undefined }, unmoved: true });
      expect(refusal(again)).toMatchObject({ of: 'clickable', unmoved: { view: PAGER } });
      expect(from(planOn(nest({ ...whole, height: 500 }), toward, { usable: BANDED })).y).toBe(1324);
      expect(from(planOn(nest({ ...whole, height: 500 }, 'horizontal'), toward, { usable: BANDED })).y).toBe(1150);
    }
  });

  it('WDA: a scroll view whose content fits its frame tells no axis — the stroke keeps off a Button in it the same way', () => {
    const PHONE: Rect = { x: 0, y: 0, width: 402, height: 874 };
    const list = (axis?: ScrollAxis) =>
      node({ role: 'container', unclippedFrames: true, rect: PHONE, children: [node({ role: 'scrollable', rect: { x: 0, y: 200, width: 402, height: 500 }, ...(axis && { scrollAxis: axis }), children: [node({ role: 'button', identifier: 'card', rect: { x: 0, y: 200, width: 300, height: 500 } })] })] });
    expect(from(planOn(list(), 'down', { gesture: PHONE })).x).toBe(324);
    expect(from(planOn(list('vertical'), 'down', { gesture: PHONE })).x).toBe(201);
  });

  it('the flush check\'s probe moves beside the card as well', () => {
    const tree = screenOf([view([WIDE])]);
    const probe = (t: UiNode) => from(planProbe(startStrokes(), { toward: 'down', reach: 0.25, maxTravel: 177, gesture: BOX, usable: BANDED, facts: factsOf(t), scrollViews: [VIEW], keyboardTop: undefined })).x;
    expect(probe(tree)).toBe(724);
    expect(probe(screenOf([view([WIDE], 'vertical')]))).toBe(540);
  });

  // idb's half: unit-pinned only, no run on a simulator (backlog D91).
  it('idb: a stroke over the region the target\'s motion showed, and one over the target\'s row, keep off a Button holding both ends', () => {
    const PHONE: Rect = { x: 0, y: 0, width: 402, height: 874 };
    const flat = (button: Rect): UiNode => node({ role: 'container', rect: { x: 0, y: 0, width: 0, height: 0 }, flatList: true, children: [node({ role: 'button', identifier: 'card', rect: button }), node({ role: 'text', identifier: 'row', rect: { x: 0, y: 300, width: 402, height: 200 } })] });
    const plan = (button: Rect, toward: Direction, region?: { rect: Rect; axis: ScrollAxis }) => {
      const tree = flat(button);
      const facts = factsOf(tree);
      const target = tree.children[1]!;
      const memory = seeRead(startStrokes(), { facts, keyboard: undefined, target, ...(region && { region }) });
      return sends(planStroke(memory, { kind: 'full', toward, reach: 1, gesture: PHONE, read: { facts, target } })).points.from;
    };
    const region = { rect: { x: 0, y: 200, width: 402, height: 600 }, axis: 'vertical' } as const;
    expect(plan({ x: 0, y: 200, width: 300, height: 600 }, 'down', region)).toEqual({ x: 324, y: 680 });
    expect(plan({ x: 0, y: 360, width: 402, height: 140 }, 'right')).toEqual({ x: 322, y: 336 });
  });
});

describe('the press lane — a stroke over the screen box whole keeps off a node that takes a click and would hold both its ends (D90)', () => {
  /** The lab's card-tall T on the Pixel_3a, as uiautomator dumps it: a Compose clickable, 127,222 825x1776. */
  const T: Rect = { x: 127, y: 222, width: 825, height: 1776 };
  const clickable = (rect: Rect, extra: Partial<UiNode> = {}): UiNode => node({ role: 'other', identifier: 'T', rect: { ...rect }, clickable: true, ...extra });

  it('card-tall, down: the screen box\'s line, 540, runs inside T from 1776 to 444 — drawn instead in the stretch beside it, 952–1080, TOUCH_SLOP in from T\'s side (976, off the 82-px right-gesture inset), its ends along unchanged', () => {
    const plain = sends(planOn(screenOf([node({ role: 'other', rect: { ...T } })]), 'down'));
    expect(plain.points).toEqual({ from: { x: 540, y: 1776 }, to: { x: 540, y: 444 } });
    const stroke = sends(planOn(screenOf([clickable(T)]), 'down', { usable: BANDED }));
    expect(stroke.points).toEqual({ from: { x: 976, y: 1776 }, to: { x: 976, y: 444 } });
    expect(stroke.points.from.x).toBe(T.x + T.width + TOUCH_SLOP);
    expect(stroke.box).toEqual({ x: 952, y: 0, width: 48, height: 2220 });
    expect(sends(planOn(screenOf([clickable(T)]), 'up')).points).toEqual({ from: { x: 976, y: 444 }, to: { x: 976, y: 1776 } });
  });

  it('a lane between a node and the screen\'s edge has its line TOUCH_SLOP in from the node, on either side', () => {
    const left = clickable({ x: 0, y: 100, width: 700, height: 2000 });
    expect(sends(planOn(screenOf([left]), 'down')).points.from.x).toBe(700 + TOUCH_SLOP);
    const right = clickable({ x: 300, y: 100, width: 780, height: 2000 });
    expect(sends(planOn(screenOf([right]), 'down')).points.from.x).toBe(300 - TOUCH_SLOP);
  });

  it('two lanes as far from the screen\'s edges: the right one for a vertical stroke (iOS\'s back swipe starts at the left edge), the upper one sideways', () => {
    const middle = clickable({ x: 100, y: 100, width: 880, height: 2000 });
    expect(sends(planOn(screenOf([middle]), 'down')).points.from.x).toBe(980 + TOUCH_SLOP);
    // A band bounds a lane as a node does: [66,600) and [1620,2154), their middles 333 from the top and the bottom.
    const band = clickable({ x: 0, y: 600, width: 1080, height: 1020 });
    expect(sends(planOn(screenOf([band]), 'right', { usable: BANDED })).points.from.y).toBe(333);
  });

  it('the line farthest from the screen\'s edges wins over a wider lane nearer one', () => {
    const tree = screenOf([clickable({ x: 0, y: 100, width: 200, height: 2000 }), clickable({ x: 260, y: 100, width: 740, height: 2000 })]);
    expect(sends(planOn(tree, 'down')).points.from.x).toBe(230);
  });

  it('open: a clickable that holds the touch-down but not the lift-off is no reason to move — the stroke stands', () => {
    const stroke = sends(planOn(screenOf([clickable({ x: 0, y: 1000, width: 1080, height: 1000 })]), 'down'));
    expect(stroke.points.from.x).toBe(540);
    expect(stroke.box).toEqual(BOX);
  });

  it('iOS says a click by the role: a Button holding both ends (idb and WDA list no clickable flag) is kept off as well', async () => {
    const at = (name: string) => readFile(new URL(`../fixtures/truth/ios-iphone17-ios27/${name}`, import.meta.url), 'utf8');
    const phone: Rect = { x: 0, y: 0, width: 402, height: 874 };
    for (const tree of [parseIdbDescribeAll(await at('card-tall.idb.json')), parseWdaSource(await at('card-tall.wda.json'))]) {
      const t = [...everyNode(tree)].find((n) => n.identifier === 'lab.card-tall.T')!;
      expect(t).toMatchObject({ role: 'button', rect: { x: 51, width: 300 } });
      expect(t.clickable).toBeUndefined();
      const stroke = sends(planOn(tree, 'down', { gesture: phone }));
      expect(containsPoint(t.rect, stroke.points.from) || containsPoint(t.rect, stroke.points.to)).toBe(false);
      expect(stroke.points.from.x).toBe(t.rect.x + t.rect.width + TOUCH_SLOP);
      expect(stroke.points.from.x).toBe(375);
    }
  });

  it('a clickable as wide as the screen leaves no lane: the plan refuses the stroke, naming the node (`clickable`)', () => {
    const plan = planOn(screenOf([clickable({ x: 0, y: 100, width: 1080, height: 2000 })]), 'down');
    expect(refusal(plan)).toMatchObject({ of: 'clickable', toward: 'down', node: { identifier: 'T' } });
    expect(refusal(plan)).not.toHaveProperty('unsearched');
  });

  it('the narrowest lane is MIN_PRESS_LANE (twice TOUCH_SLOP) — one point less is none', () => {
    const leaving = (gap: number) => planOn(screenOf([clickable({ x: 0, y: 100, width: 1080 - gap, height: 2000 })]), 'down');
    expect(MIN_PRESS_LANE).toBe(2 * TOUCH_SLOP);
    expect(sends(leaving(MIN_PRESS_LANE)).points.from.x).toBe(1080 - MIN_PRESS_LANE / 2);
    expect(refusal(leaving(MIN_PRESS_LANE - 1))?.of).toBe('clickable');
  });

  it('the smallest of several holding both ends is the one named; a lane between two is taken', () => {
    const outer = clickable({ x: 0, y: 100, width: 1080, height: 2000 }, { identifier: 'outer' });
    const inner = clickable({ x: 300, y: 200, width: 500, height: 1800 }, { identifier: 'inner' });
    expect(refusal(planOn(screenOf([outer, inner]), 'down'))).toMatchObject({ of: 'clickable', node: { identifier: 'inner' } });
    const left = clickable({ x: 0, y: 100, width: 400, height: 2000 }, { identifier: 'left' });
    const right = clickable({ x: 500, y: 100, width: 580, height: 2000 }, { identifier: 'right' });
    expect(sends(planOn(screenOf([left, right]), 'down')).points.from.x).toBe(450);
  });

  it('sideways: the lane is a stretch of y, above the keyboard line', () => {
    const row = clickable({ x: 0, y: 1000, width: 1080, height: 300 });
    const stroke = sends(planOn(screenOf([row]), 'right', { usable: BANDED }));
    expect(containsPoint(row.rect, stroke.points.from) && containsPoint(row.rect, stroke.points.to)).toBe(false);
    expect(stroke.points.from.y).toBe(533);
    const upper = screenOf([clickable({ x: 0, y: 66, width: 1080, height: 1134 })]);
    expect(sends(planOn(upper, 'right', { usable: BANDED })).points.from.y).toBe(1677);
    expect(sends(planOn(upper, 'right', { usable: BANDED, keyboardTop: 1400 })).points.from.y).toBe(1300);
  });

  it('a sideways lane is searched clear of the system bands: a clickable over the app area whole, stroked right, is refused — never drawn on the status bar (y 33) or the gesture handle (y 2187)', () => {
    const app = clickable({ x: 0, y: 66, width: 1080, height: 2088 });
    for (const toward of ['right', 'left'] as const) {
      expect(refusal(planOn(screenOf([app]), toward, { usable: BANDED }))).toMatchObject({ of: 'clickable', toward, node: { identifier: 'T' } });
    }
  });

  it('iOS: a sideways lane is searched clear of the home indicator (A201) — a full-width Button 760 pt tall ending at 816–826 on the 402x874 is refused, where without the band the line lay at 840–850, inside the bottom 34 pt; one ending at 793–815 keeps its line TOUCH_SLOP under it, above the band (A223)', () => {
    const phone: Rect = { x: 0, y: 0, width: 402, height: 874 };
    // The bands as the iOS adapter tells them (adapters/ios-screen-bands.ts): status 62, the home indicator's from 840.
    const bands = { statusBand: 62, gestureBand: { upright: 840, sideways: 382 } };
    const button = (bottom: number): UiNode => node({ role: 'button', identifier: 'T', rect: { x: 0, y: bottom - 760, width: 402, height: 760 } });
    // As a round asks it (scroll-rounds.ts#strokeBoxes): the band's line with the box clear of it.
    const plan = (bottom: number, usable: Rect, toward: Direction) =>
      planOn(screenOf([button(bottom)], { rect: { ...phone } }), toward, { gesture: phone, usable, ...(usable.y + usable.height === 840 && { gestureTop: 840 }) });
    for (let bottom = 793; bottom <= 826; bottom++) {
      for (const toward of ['right', 'left'] as const) {
        // Before: the lane below the Button, its line TOUCH_SLOP under it — from a bottom of 816, in the zone, where a
        // drag goes home.
        expect(sends(plan(bottom, clearOfSystemBands(phone, bands), toward)).points.from.y).toBe(bottom + TOUCH_SLOP);
        expect(840 - bottom).toBeLessThan(MIN_PRESS_LANE);
        if (bottom + TOUCH_SLOP < 840) {
          // After, 793–815: [bottom, 840) is under MIN_PRESS_LANE, but the band's line bounds nothing — the line stays
          // TOUCH_SLOP under the Button, above the band, both ends off the Button.
          const kept = sends(plan(bottom, clearForStrokes(phone, bands), toward));
          expect(kept.points.from.y).toBe(bottom + TOUCH_SLOP);
          expect(kept.points.to.y).toBe(bottom + TOUCH_SLOP);
          expect(kept.box.y + kept.box.height).toBeLessThanOrEqual(840);
        } else {
          // After, 816–826: the line would lie at or below the band's, and above the Button the status band leaves
          // none — no stroke.
          expect(refusal(plan(bottom, clearForStrokes(phone, bands), toward))).toMatchObject({ of: 'clickable', toward, node: { identifier: 'T' } });
        }
      }
    }
    // A lane MIN_PRESS_LANE tall above the band holds the line inside it, TOUCH_SLOP under the Button.
    const fits = sends(plan(840 - MIN_PRESS_LANE, clearForStrokes(phone, bands), 'right'));
    expect(fits.points.from.y).toBe(840 - MIN_PRESS_LANE + TOUCH_SLOP);
    expect(fits.box.y + fits.box.height).toBeLessThanOrEqual(840);
    // The band's line ends the lane as the screen's edge does, not as a bound: a Button ending at 560 keeps its line
    // TOUCH_SLOP under it, 584, as untold — not the middle of 560–840, 700, where the box clear of the band alone puts it.
    expect(sends(plan(560, clearForStrokes(phone, bands), 'right')).points.from.y).toBe(584);
    expect(sends(plan(560, clearOfSystemBands(phone, bands), 'right')).points.from.y).toBe(584);
    expect(sends(planOn(screenOf([button(560)], { rect: { ...phone } }), 'right', { gesture: phone, usable: clearForStrokes(phone, bands) })).points.from.y).toBe(700);
    // Without the band's line told, the box clear of the band bounds the lane: under MIN_PRESS_LANE is none.
    expect(refusal(planOn(screenOf([button(815)], { rect: { ...phone } }), 'right', { gesture: phone, usable: clearForStrokes(phone, bands) }))?.of).toBe('clickable');
    // A vertical stroke's lane is a stretch of x: the band does not move it (card-tall's x 375 stands).
    const tall = node({ role: 'button', identifier: 'T', rect: { x: 51, y: 100, width: 300, height: 700 } });
    expect(sends(planOn(screenOf([tall], { rect: { ...phone } }), 'down', { gesture: phone, usable: clearForStrokes(phone, bands) })).points.from.x).toBe(375);
  });

  it('iOS: a lane the band\'s line ends holds its line with more than TOUCH_SLOP above the band (A223) — one a keyboard\'s line ends keeps MIN_PRESS_LANE', () => {
    const phone: Rect = { x: 0, y: 0, width: 402, height: 874 };
    const bands = { statusBand: 62, gestureBand: { upright: 840, sideways: 382 } };
    const usable = clearForStrokes(phone, bands);
    const button = (rect: Rect): UiNode => node({ role: 'button', identifier: 'T', rect });
    const ask = { gesture: phone, usable, gestureTop: 840 };
    // A Button ending at 815 over a keyboard at 838: the keyboard's line bounds the lane, 23 tall — none.
    expect(refusal(planOn(screenOf([button({ x: 0, y: 55, width: 402, height: 760 })], { rect: { ...phone } }), 'right', { ...ask, keyboardTop: 838 }))?.of).toBe('clickable');
    // A Button from the status band's line to the band's leaves no lane at all.
    expect(refusal(planOn(screenOf([button({ x: 0, y: 62, width: 402, height: 778 })], { rect: { ...phone } }), 'right', ask))?.of).toBe('clickable');
    // Ending at 815, 25 above the band: the line at 839, the last point above it.
    expect(sends(planOn(screenOf([button({ x: 0, y: 55, width: 402, height: 760 })], { rect: { ...phone } }), 'left', ask)).points.from.y).toBe(839);
    // Ending at 816: 24 above the band, the line would be 840, in the zone — none.
    expect(refusal(planOn(screenOf([button({ x: 0, y: 56, width: 402, height: 760 })], { rect: { ...phone } }), 'left', ask))?.of).toBe('clickable');
    // A gap between two Buttons above the band is bounded on both sides: 30 tall is none, as ever.
    const two = screenOf([button({ x: 0, y: 40, width: 402, height: 360 }), node({ role: 'button', identifier: 'U', rect: { x: 0, y: 430, width: 402, height: 420 } })], { rect: { ...phone } });
    expect(refusal(planOn(two, 'right', ask))?.of).toBe('clickable');
    // A vertical lane is a stretch of x, never one the band's line ends, even where its x meets the line's y: a lane
    // [355, 380) with the line told at 380 is under MIN_PRESS_LANE — none.
    const columns = screenOf([button({ x: 0, y: 0, width: 355, height: 874 }), node({ role: 'button', identifier: 'U', rect: { x: 380, y: 0, width: 22, height: 874 } })], { rect: { ...phone } });
    expect(refusal(planOn(columns, 'down', { gesture: phone, usable: phone, gestureTop: 380 }))?.of).toBe('clickable');
  });

  it('a node a user cannot click — `disabled` or `hidden` — is no reason to move', () => {
    for (const extra of [{ disabled: true }, { hidden: true }] as const) {
      expect(sends(planOn(screenOf([clickable(T, extra)]), 'down')).points.from.x).toBe(540);
    }
  });

  it('over a scroll view the plan took nothing moves: the scroll view consumes the drag', () => {
    const tree = screenOf([scroller(SETTINGS, [clickable({ x: 0, y: 737, width: 1080, height: 1417 })])]);
    const stroke = sends(planOn(tree, 'down'));
    expect(stroke.points.from.x).toBe(540);
  });

  it('landscape: no lane is searched (the bands are read in portrait only) — a stroke a clickable would take is refused, never drawn on the 3-button bar (x 2112) or the gesture handle (y 1024)', () => {
    const wide: Rect = { x: 0, y: 0, width: 2220, height: 1080 };
    const land = (children: UiNode[]) => screenOf(children, { rect: { ...wide } });
    // Portrait-shaped the same, these would be drawn in the lane beside the node, TOUCH_SLOP off it: x 2112, y 1024.
    for (const toward of ['down', 'up'] as const) {
      expect(refusal(planOn(land([clickable({ x: 0, y: 0, width: 2088, height: 1080 })]), toward, { gesture: wide }))).toMatchObject({ of: 'clickable', toward, node: { identifier: 'T' }, unsearched: { width: 2220, height: 1080 } });
    }
    for (const toward of ['right', 'left'] as const) {
      expect(refusal(planOn(land([clickable({ x: 0, y: 0, width: 2220, height: 1000 })]), toward, { gesture: wide }))).toMatchObject({ of: 'clickable', toward, node: { identifier: 'T' }, unsearched: { width: 2220, height: 1080 } });
    }
    // A stroke that presses nothing stands, as in portrait; a box as wide as tall is not portrait either: refused.
    expect(sends(planOn(land([clickable({ x: 0, y: 0, width: 400, height: 1080 })]), 'down', { gesture: wide })).points.from.x).toBe(1110);
    const square: Rect = { x: 0, y: 0, width: 1080, height: 1080 };
    expect(refusal(planOn(screenOf([clickable({ x: 0, y: 0, width: 952, height: 1080 })], { rect: { ...square } }), 'down', { gesture: square }))).toMatchObject({ of: 'clickable', toward: 'down', node: { identifier: 'T' }, unsearched: { width: 1080, height: 1080 } });
  });

  it('a clickable whose descendant under the touch-down takes the drag is not pressed: a clickable root over a WebView is stroked as if it took no click, all four ways', () => {
    const web = (): UiNode => node({ role: 'webview', rect: { ...BANDED } });
    const plain = screenOf([node({ role: 'other', rect: { ...BOX }, children: [web()] })]);
    const root = screenOf([clickable({ ...BOX }, { children: [web()] })]);
    for (const toward of ['down', 'up', 'left', 'right'] as const) {
      expect(sends(planOn(root, toward, { usable: BANDED })).points).toEqual(sends(planOn(plain, toward, { usable: BANDED })).points);
    }
  });

  it('a clickable card wrapping a WebView: a vertical stroke touching down on the WebView is sent at the centre', () => {
    const card = clickable({ x: 40, y: 200, width: 1000, height: 1900 }, { children: [node({ role: 'webview', rect: { x: 40, y: 260, width: 1000, height: 1800 } })] });
    for (const toward of ['down', 'up'] as const) expect(sends(planOn(screenOf([card]), toward, { usable: BANDED })).points.from.x).toBe(540);
  });

  it('so does one under a descendant that takes a click itself — then that one is the node asked, and a lane may cross the WebView beside it', () => {
    // A clickable root over a WebView, card-tall's T drawn over it: T is kept off (x 976, over the WebView), the root
    // is not — the stretch beside T is the WebView's, which takes the drag.
    const root = clickable({ ...BOX }, { identifier: 'root', children: [node({ role: 'webview', rect: { ...BANDED } }), clickable(T)] });
    expect(sends(planOn(screenOf([root]), 'down', { usable: BANDED })).points.from.x).toBe(976);
    // T wrapping a button that takes the touch-down: T is not pressed, the button is the node asked — and pressed.
    const button = node({ role: 'button', identifier: 'B', rect: { x: 127, y: 222, width: 825, height: 1776 } });
    expect(refusal(planOn(screenOf([clickable({ x: 0, y: 100, width: 1080, height: 2000 }, { children: [button] })]), 'down'))).toMatchObject({ of: 'clickable', node: { identifier: 'B' } });
    // `open`'s shape inside a clickable root: A holds the touch-down, not the lift-off, so neither is pressed.
    const a = clickable({ x: 0, y: 1000, width: 1080, height: 1000 }, { identifier: 'A' });
    expect(sends(planOn(screenOf([clickable({ x: 0, y: 100, width: 1080, height: 2000 }, { identifier: 'root', children: [a] })]), 'down')).points.from.x).toBe(540);
  });

  it('a lane is searched across a clickable\'s scrollers, never across a descendant that takes a click: the line keeps off a toggle inside a field', () => {
    // The field holds both ends of the stroke right (864 → 216 on row 1110); its Show toggle lies below that row.
    const toggle = clickable({ x: 780, y: 1150, width: 200, height: 120 }, { identifier: 'toggle' });
    const field = clickable({ x: 100, y: 1000, width: 880, height: 300 }, { identifier: 'field', children: [toggle] });
    const stroke = sends(planOn(screenOf([field]), 'right'));
    expect(stroke.points.from.y).toBe(1000 - TOUCH_SLOP);
    expect(containsPoint(toggle.rect, stroke.points.from)).toBe(false);
    // Only a scroller lying across the touch-down's row frees a lane: a WebView in the card's upper part, above the
    // touch-down at 1776, does not — the stroke would still touch down and lift off on the card.
    const card = clickable({ x: 0, y: 100, width: 1080, height: 2000 }, { children: [node({ role: 'webview', rect: { x: 300, y: 100, width: 480, height: 600 } })] });
    expect(refusal(planOn(screenOf([card]), 'down'))?.of).toBe('clickable');
    // A clickable its WebView covers across bounds no lane, and neither does a WebView laid past its parent's side: B,
    // holding the centre line, leaves the one stretch [0, 440), its line TOUCH_SLOP short of B.
    const tall = (x: number, width: number): Rect => ({ x, y: 100, width, height: 2000 });
    const a = clickable(tall(0, 200), { identifier: 'A', children: [node({ role: 'webview', rect: tall(250, 50) }), node({ role: 'webview', rect: tall(0, 200) })] });
    expect(sends(planOn(screenOf([a, clickable(tall(440, 640), { identifier: 'B' })]), 'down')).points.from.x).toBe(440 - TOUCH_SLOP);
  });

  it('a clickable holding only plain descendants (text, an image, a WebView no one sees) is pressed as before: moved beside, or refused', () => {
    const texts = (): UiNode[] => [node({ role: 'text', label: 'Title', rect: { x: 127, y: 300, width: 825, height: 1600 } }), node({ role: 'image', rect: { x: 127, y: 1000, width: 825, height: 900 } })];
    expect(sends(planOn(screenOf([clickable(T, { children: texts() })]), 'down', { usable: BANDED })).points.from.x).toBe(976);
    expect(refusal(planOn(screenOf([clickable({ x: 0, y: 100, width: 1080, height: 2000 }, { children: texts() })]), 'down'))?.of).toBe('clickable');
    // A WebView `hidden` takes no drag.
    const web = node({ role: 'webview', rect: { ...T }, hidden: true });
    expect(sends(planOn(screenOf([clickable(T, { children: [web] })]), 'down', { usable: BANDED })).points.from.x).toBe(976);
  });

  it('a round whose tree did not read keeps off the clickables of the last read that read', () => {
    const tree = screenOf([clickable(T)]);
    const first = planOn(tree, 'down');
    if (first.of !== 'send') throw new Error(first.of);
    const unread = planStroke(first.memory, { kind: 'full', toward: 'down', reach: 1, gesture: BOX, read: undefined });
    expect(sends(unread).points.from.x).toBe(976);
  });
});

describe('the gesture band (A201) — no stroke touches down in iOS\'s home indicator zone: drawn above its line as above a keyboard, only where it would touch down in it', () => {
  /** The iPhone 17 (402x874), its home indicator zone from y 840 (adapters/ios-screen-bands.ts#iosGestureBand). */
  const PHONE: Rect = { x: 0, y: 0, width: 402, height: 874 };
  const LINE = 840;
  const on = (children: UiNode[]): UiNode => screenOf(children, { rect: { ...PHONE } });
  const plan = (tree: UiNode, toward: Direction, opts: { target?: UiNode; gestureTop?: number; keyboardTop?: number } = {}) => planOn(tree, toward, { gesture: PHONE, usable: clearForStrokes(PHONE, { gestureBand: { upright: LINE, sideways: 382 } }), ...opts });

  it('a horizontal scroll view 0,820 402x54, stroked right: sent at y 847 untold; told, 20 pt above the line is under TOUCH_SLOP — no room in it, so the screen box\'s centre row, 437', () => {
    const strip: Rect = { x: 0, y: 820, width: 402, height: 54 };
    const tree = on([scroller(strip)]);
    expect(sends(plan(tree, 'right')).points).toEqual({ from: { x: 322, y: 847 }, to: { x: 80, y: 847 } });
    const told = sends(plan(tree, 'right', { gestureTop: LINE }));
    expect(told.points).toEqual({ from: { x: 322, y: 437 }, to: { x: 80, y: 437 } });
    expect(told.box).toEqual(PHONE);
  });

  it('a vertical scroll view 0,740 402x134, stroked down: untold it touches down at (201,847) going up — the go-home gesture; told, over its 100 pt above the line, from (201,820)', () => {
    const list: Rect = { x: 0, y: 740, width: 402, height: 134 };
    const tree = on([scroller(list)]);
    expect(sends(plan(tree, 'down')).points).toEqual({ from: { x: 201, y: 847 }, to: { x: 201, y: 767 } });
    const told = sends(plan(tree, 'down', { gestureTop: LINE }));
    expect(told.points).toEqual({ from: { x: 201, y: 820 }, to: { x: 201, y: 760 } });
    expect(told).toMatchObject({ box: list, coverTop: LINE });
    // A keyboard line below the band's (870, set for the test): drawn above the keyboard alone the stroke touches down
    // at 844, in the zone; so drawn again above the higher of the two lines, the band's.
    expect(sends(plan(tree, 'down', { keyboardTop: 870 }))).toMatchObject({ coverTop: 870, points: { from: { x: 201, y: 844 } } });
    expect(sends(plan(tree, 'down', { gestureTop: LINE, keyboardTop: 870 }))).toMatchObject({ box: list, coverTop: LINE, points: { from: { x: 201, y: 820 } } });
  });

  it('a list flush with the bottom, 80–170 pt tall: untold every one touches down at or below 840; told, none — above the line while 80 pt of it lie there, else the screen box', () => {
    for (let height = 80; height <= 170; height += 5) {
      const list: Rect = { x: 0, y: 874 - height, width: 402, height };
      const tree = on([scroller(list)]);
      expect(sends(plan(tree, 'down')).points.from.y).toBeGreaterThanOrEqual(LINE);
      const told = sends(plan(tree, 'down', { gestureTop: LINE }));
      expect(told.points.from.y).toBeLessThan(LINE);
      expect(told.box).toEqual(LINE - list.y >= MIN_STROKE_BOX ? list : PHONE);
    }
  });

  it('only where the touch-down would lie in the zone: the screen box\'s stroke (0.8 at y 699) and a list ending above the line are drawn as untold', () => {
    for (const toward of ['down', 'up', 'left', 'right'] as const) {
      expect(sends(plan(on([]), toward, { gestureTop: LINE }))).toEqual(sends(plan(on([]), toward)));
      const high = on([scroller({ x: 0, y: 100, width: 402, height: 700 })]);
      expect(sends(plan(high, toward, { gestureTop: LINE }))).toEqual(sends(plan(high, toward)));
    }
    expect(sends(plan(on([]), 'down')).points.from.y).toBe(699);
  });

  it('the target\'s row in the zone is no stroke box: the lab\'s bands under idb (a flat list, no scroll view told), N at y 847 stroked sideways — its row\'s middle, 857, untold; told, over the screen box, in a press lane at 264 clear of the zone', () => {
    const tree = parseIdbDescribeAll(readFileSync(new URL('../fixtures/truth/ios-iphone17-ios27/bands.idb.json', import.meta.url), 'utf8'));
    const n = [...everyNode(tree)].find((x) => x.identifier === 'lab.bands.N')!;
    expect(n.rect).toMatchObject({ y: 847, height: 20 });
    for (const toward of ['right', 'left'] as const) {
      expect(sends(plan(tree, toward, { target: n })).points.from.y).toBe(857);
      const told = sends(plan(tree, toward, { target: n, gestureTop: LINE }));
      expect(told.points.from.y).toBe(264);
      expect(told.points.from.y).toBeLessThan(LINE);
    }
  });

  it('a held-back stroke is judged by its touch-down too: Contacts\' popover, the hold at (201,712) — under a line at 700 (a line set for the test) the plan is drawn again above it', async () => {
    const tree = parseWdaSource(await readFile(new URL('../fixtures/wda-capture-contacts-discard-popover.json', import.meta.url), 'utf8'));
    const cell = [...everyNode(tree)].find((x) => x.role === 'container' && x.label === 'add instant message')!;
    expect(plan(tree, 'down', { target: cell })).toMatchObject({ of: 'hold', presented: { touchDown: { x: 201, y: 712 } } });
    const told = plan(tree, 'down', { target: cell, gestureTop: 700 });
    const at = told.of === 'send' ? told.stroke.points.from : told.of === 'hold' ? told.presented.touchDown : undefined;
    expect(at?.y).toBeLessThan(700);
  });

  it('the probe as well: over the list 0,740 402x134 toward the bottom edge, from (201,820) — and refused for room over a strip the line leaves under MIN_STROKE_BOX of', () => {
    const list: Rect = { x: 0, y: 740, width: 402, height: 134 };
    const probe = (rect: Rect, gestureTop?: number) =>
      planProbe(startStrokes(), { toward: 'down', reach: 1, maxTravel: 437, gesture: PHONE, facts: factsOf(on([scroller(rect)])), scrollViews: [rect], keyboardTop: undefined, ...(gestureTop !== undefined && { gestureTop }) });
    const untold = probe(list);
    const told = probe(list, LINE);
    if (untold.of !== 'send' || told.of !== 'send') throw new Error('a probe was refused');
    expect(untold.stroke.points.from).toEqual({ x: 201, y: 847 });
    expect(told.stroke.points.from).toEqual({ x: 201, y: 820 });
    expect(probe({ x: 0, y: 794, width: 402, height: 80 }, LINE)).toEqual({ of: 'refuse', why: 'room' });
  });

  it('a named scroll view the line leaves under MIN_STROKE_BOX of has no room — measured on the gesture box above the line (`noRoom`, 60 of its height)', () => {
    const strip: Rect = { x: 0, y: 780, width: 402, height: 94 };
    const tree = on([scroller(strip)]);
    const named = (gestureTop?: number) =>
      planStroke(nameScrollView(after(tree), factsOf(tree), strip), { kind: 'full', toward: 'down', reach: 1, gesture: PHONE, read: { facts: factsOf(tree), target: undefined }, ...(gestureTop !== undefined && { gestureTop }) });
    // Untold, its 94 pt hold the stroke, touching down at 855; told, the 60 above the line are under MIN_STROKE_BOX.
    expect(sends(named()).points.from.y).toBe(855);
    expect(refusal(named(LINE))).toEqual({ of: 'noRoom', rect: strip, toward: 'down', side: 'height', room: 60, floor: MIN_STROKE_BOX });
  });
});
