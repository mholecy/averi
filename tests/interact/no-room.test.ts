import { describe, expect, it } from 'vitest';
import type { Rect, UiNode, ScrollAxis } from '../../src/adapters/types.js';
import { nameScrollView, planStroke, seeRead, startStrokes } from '../../src/interact/stroke-plan.js';
import { scrollFailure } from '../../src/interact/scroll-text.js';
import { axisOf, type Direction } from '../../src/interact/swipe.js';
import { mainScrollerOf } from '../../src/interact/scroll-read.js';
import { keyboardSideNodes, type KeyboardRemedy } from '../../src/ui-tree/soft-keyboard.js';
import { sceneOf } from '../../src/ui-tree/standing.js';
import { node } from '../helpers/fake.js';
import { BACK, NO_BACK, refusal } from '../helpers/rounds.js';

/**
 * D80's `noRoom` from the plan to the words: a named scroll view's room as interact/stroke-plan.ts#planStroke
 * measures it (its refusal, `StrokeRefusal`'s `noRoom`), handed on whole as interact/scroll-rounds.ts hands it
 * (`refused`), and said by interact/scroll-text.ts#scrollFailure — each sentence
 * whole, one for each way the measure can go: a vertical stroke's height, the keyboard cutting it or not, too short or
 * cut by what is drawn over it; a sideways stroke's width, or, where the keyboard line leaves its line under
 * TOUCH_SLOP, its height above the keyboard.
 */

const BOX: Rect = { x: 0, y: 0, width: 1080, height: 2220 };
const factsOf = (tree: UiNode) => {
  const scene = sceneOf(tree);
  const ofKeyboard = (n: UiNode): boolean => keyboardSideNodes(tree).has(n);
  return { tree, scene, mainScroller: (along: ScrollAxis) => mainScrollerOf(tree, scene, ofKeyboard, along), reading: { ofKeyboard } };
};
const sideways = (toward: Direction): boolean => axisOf(toward) === 'horizontal';

/**
 * The sentence `scroll_until` stops with when `named` — on a screen with `over` drawn after it — has no room for a
 * stroke `toward`.
 */
function said(named: Rect, toward: Direction, { over = [], keyboardTop, remedy = BACK, gesture = BOX }: { over?: Rect[]; keyboardTop?: number; remedy?: KeyboardRemedy; gesture?: Rect } = {}): string {
  const view = node({ role: 'scrollable', clipsDescendants: true, ...(sideways(toward) && { scrollAxis: 'horizontal' as const }), rect: { ...named } });
  const tree = node({ role: 'container', rect: { ...BOX }, children: [view, ...over.map((rect) => node({ role: 'other', label: 'bar', rect: { ...rect } }))] });
  const facts = factsOf(tree);
  const memory = seeRead(nameScrollView(startStrokes(), facts, named), { facts, keyboard: keyboardTop === undefined ? undefined : { lineY: keyboardTop, remedy }, target: undefined });
  const plan = planStroke(memory, { kind: 'full', toward, reach: 1, gesture, read: { facts, target: undefined } });
  const refused = refusal(plan);
  if (refused?.of !== 'noRoom') throw new Error('the plan found room');
  return scrollFailure({ kind: 'within', swipes: 0, within: named, refused }, 'id:x').message;
}

const LOWER: Rect = { x: 0, y: 1046, width: 1080, height: 495 };
const SHORT: Rect = { x: 0, y: 1000, width: 1080, height: 120 };
const TALL: Rect = { x: 0, y: 1000, width: 1080, height: 400 };
const STRIP: Rect = { x: 500, y: 400, width: 60, height: 600 };
const CAROUSEL: Rect = { x: 0, y: 1700, width: 1080, height: 180 };
const LOW_STRIP: Rect = { x: 500, y: 1700, width: 60, height: 180 };
/** A bar drawn over SHORT's lower half (and over the lower half of TALL's part above a keyboard at 1120). */
const LOW_BAR: Rect = { x: 0, y: 1070, width: 1080, height: 50 };
/** The gesture box cut at 1100 — a system band, say. */
const CUT: Rect = { x: 0, y: 0, width: 1080, height: 1100 };

const HIDE = 'swipe the screen so more of the scroll view shows, or hide the keyboard first (press_key back), then scroll_until it again';
const SHOW = 'swipe the screen so more of the scroll view shows, then scroll_until it again';

describe('a named scroll view with no room — measured by the plan, said whole', () => {
  it('a vertical stroke: its height, the keyboard said where it cuts the part on screen — too short, or cut by what is drawn over it', () => {
    expect(said(LOWER, 'down', { keyboardTop: 1100 })).toBe(
      `scroll_until id:x stopped before any swipe — within {"x":0,"y":1046,"width":1080,"height":495} names the scroll view 0,1046 1080x495, which has no room for a swipe down: the keyboard covers it from y 1100, leaving 54 of its height, under the 80 a swipe needs — ${HIDE}`,
    );
    expect(said(LOWER, 'down', { keyboardTop: 1100, remedy: NO_BACK })).toBe(
      'scroll_until id:x stopped before any swipe — within {"x":0,"y":1046,"width":1080,"height":495} names the scroll view 0,1046 1080x495, which has no room for a swipe down: the keyboard covers it from y 1100, leaving 54 of its height, under the 80 a swipe needs — swipe the screen so more of the scroll view shows, or hide the keyboard first (tap a neutral element such as the screen title), then scroll_until it again; this adapter cannot hide it on its own (ADVICE)',
    );
    // Off the screen, no keyboard; a keyboard at the part's very bottom does not cut it, so it is not said either.
    const offScreen = `scroll_until id:x stopped before any swipe — within {"x":0,"y":1046,"width":1080,"height":495} names the scroll view 0,1046 1080x495, which has no room for a swipe down: 54 of its height lies on the screen, under the 80 a swipe needs — ${SHOW}`;
    expect(said(LOWER, 'down', { gesture: CUT })).toBe(offScreen);
    expect(said(LOWER, 'down', { keyboardTop: 1100, gesture: CUT })).toBe(offScreen);
    expect(said(SHORT, 'down', { over: [LOW_BAR] })).toBe(
      `scroll_until id:x stopped before any swipe — within {"x":0,"y":1000,"width":1080,"height":120} names the scroll view 0,1000 1080x120, which has no room for a swipe down: what is drawn over it leaves too little of the 120 of its height on the screen — ${SHOW}`,
    );
    expect(said(TALL, 'down', { keyboardTop: 1120, over: [LOW_BAR] })).toBe(
      `scroll_until id:x stopped before any swipe — within {"x":0,"y":1000,"width":1080,"height":400} names the scroll view 0,1000 1080x400, which has no room for a swipe down: the keyboard covers it from y 1120, and what is drawn over it leaves too little of the 120 of its height left — ${HIDE}`,
    );
  });

  it('a sideways stroke: its width while the keyboard leaves its line TOUCH_SLOP (24), else its height above the keyboard, under the 24 its line needs', () => {
    const narrow = `scroll_until id:x stopped before any swipe — within {"x":500,"y":400,"width":60,"height":600} names the scroll view 500,400 60x600, which has no room for a swipe right: 60 of its width lies on the screen, under the 80 a swipe needs — ${SHOW}`;
    expect(said(STRIP, 'right')).toBe(narrow);
    // The keyboard cuts it 300 below its top, room enough for the line: the width judged, the keyboard not said.
    expect(said(STRIP, 'right', { keyboardTop: 700 })).toBe(narrow);
    expect(said(CAROUSEL, 'right', { keyboardTop: 1300 })).toBe(
      `scroll_until id:x stopped before any swipe — within {"x":0,"y":1700,"width":1080,"height":180} names the scroll view 0,1700 1080x180, which has no room for a swipe right: the keyboard covers it from y 1300, leaving 0 of its height above the keyboard, under the 24 a sideways swipe needs — ${HIDE}`,
    );
    expect(said(CAROUSEL, 'left', { keyboardTop: 1723 })).toBe(
      `scroll_until id:x stopped before any swipe — within {"x":0,"y":1700,"width":1080,"height":180} names the scroll view 0,1700 1080x180, which has no room for a swipe left: the keyboard covers it from y 1723, leaving 23 of its height above the keyboard, under the 24 a sideways swipe needs — ${HIDE}`,
    );
    // Narrow as well as covered: the keyboard said — hiding it is part of the way out.
    expect(said(LOW_STRIP, 'left', { keyboardTop: 1300 })).toBe(
      `scroll_until id:x stopped before any swipe — within {"x":500,"y":1700,"width":60,"height":180} names the scroll view 500,1700 60x180, which has no room for a swipe left: the keyboard covers it from y 1300, leaving 0 of its height above the keyboard, under the 24 a sideways swipe needs — ${HIDE}`,
    );
  });
});
