import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import type { UiNode } from '../../src/adapters/types.js';
import { OPPOSITE_EDGE, PIXEL_OVERLAP_SLACK, rectWithinSlack } from '../../src/ui-tree/geometry.js';
import {
  absentFromViewport,
  containsPoint,
  flushEdges,
  inferScreenSize,
  intersectsViewport,
  rectArea,
  rectIntersection,
  rectsOverlap,
  rectWithin,
  sameRect,
  sameRectWithinPixel,
  largestRect,
  rectCentre,
  subtract,
} from '../../src/ui-tree/geometry.js';

const node = (rect: UiNode['rect'], identifier: string | null = null, children: UiNode[] = []): UiNode => ({
  role: 'other',
  label: null,
  identifier,
  value: null,
  rect,
  children,
});

const SCREEN = { x: 0, y: 0, width: 402, height: 874 };
const APPLY = { x: 208, y: 791, width: 176, height: 44 };

const treeWith = (...extra: UiNode[]): UiNode =>
  node(SCREEN, null, [node(APPLY, 'transactions.filter.apply_button'), ...extra]);

describe('inferScreenSize', () => {
  it('takes the root window, not the widest rect in the tree', () => {
    expect(inferScreenSize(treeWith())).toEqual({
      width: 402,
      height: 874,
      reliable: true,
      trustworthyHeight: true,
      windowLeg: 'root',
    });
  });

  // The whole answer is asserted: `width` alone still passes when `reliable` goes false, which fails every png scale
  // closed.
  it('ignores an off-viewport sibling parked at x = screen width', () => {
    const tree = treeWith(node({ x: 402, y: 0, width: 402, height: 874 }));
    expect(inferScreenSize(tree)).toEqual({ width: 402, height: 874, reliable: true, trustworthyHeight: true, windowLeg: 'root' });
  });

  it('ignores an oversized node anchored at x=0 — the variant `reliable` cannot see', () => {
    const tree = treeWith(node({ x: 0, y: 0, width: 804, height: 874 }));
    expect(inferScreenSize(tree)).toEqual({ width: 402, height: 874, reliable: true, trustworthyHeight: true, windowLeg: 'root' });
  });

  it('lets a root keep its window when content straddles the edge (carousel, list cell mid-swipe)', () => {
    const tree = treeWith(node({ x: 364, y: 200, width: 340, height: 300 }));
    expect(inferScreenSize(tree)).toMatchObject({ width: 402, reliable: true });
  });

  it('refuses a walked width that the tree\'s own screen-shaped rects contradict', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [
      node({ x: 0, y: 0, width: 804, height: 150 }),
      node({ x: 16, y: 60, width: 370, height: 800 }),
    ]);
    expect(inferScreenSize(tree)).toMatchObject({ width: 804, reliable: false });
  });

  it('…but a REAL status bar is corroborated by the window below it', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [
      node({ x: 0, y: 0, width: 1080, height: 80 }),
      node({ x: 0, y: 80, width: 1080, height: 2200 }),
    ]);
    expect(inferScreenSize(tree)).toMatchObject({ width: 1080, reliable: true });
  });

  it('keeps the weaker answer when NOTHING in the tree is screen-shaped (a flat list of rows)', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [
      node({ x: 0, y: 0, width: 402, height: 44 }),
      node({ x: 0, y: 44, width: 402, height: 44 }),
    ]);
    expect(inferScreenSize(tree)).toMatchObject({ width: 402, reliable: true });
  });

  it('ignores tall scroll content when the root supplies the height', () => {
    const tree = treeWith(node({ x: 0, y: 0, width: 402, height: 6000 }));
    expect(inferScreenSize(tree)).toMatchObject({ height: 874, trustworthyHeight: true });
  });

  it('marks a WALKED height untrustworthy — it is the CONTENT height', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [node({ x: 16, y: 0, width: 370, height: 6000 })]);
    expect(inferScreenSize(tree)).toMatchObject({ height: 6000, trustworthyHeight: false });
  });

  it('takes the window one level down when the root carries no rect (idb, multi-root dumps, WDA sheets)', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [node(SCREEN), node(APPLY, 'apply')]);
    expect(inferScreenSize(tree)).toEqual({ width: 402, height: 874, reliable: true, trustworthyHeight: true, windowLeg: 'child' });
  });

  it('keeps a tall scroll container out of the running — a screen is not that shape', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [
      node(SCREEN),
      node({ x: 0, y: 0, width: 402, height: 6000 }),
    ]);
    expect(inferScreenSize(tree)).toMatchObject({ width: 402, height: 874, trustworthyHeight: true });
  });

  it('refuses to resolve a child the layout inside it contradicts, rather than crowning a sub-view', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [
      node({ x: 0, y: 0, width: 201, height: 437 }),
      node({ x: 16, y: 0, width: 370, height: 800 }),
    ]);
    expect(inferScreenSize(tree)).toMatchObject({ reliable: false, trustworthyHeight: false });
  });

  it('tolerates content PEEKING off the right edge — a carousel card is not a contradiction', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [
      node(SCREEN),
      node({ x: 380, y: 200, width: 60, height: 120 }),
    ]);
    expect(inferScreenSize(tree)).toMatchObject({ width: 402, reliable: true });
  });

  it('ignores a sibling parked AT the right edge — the original 2026-08-26 inflator', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [
      node(SCREEN),
      node({ x: 402, y: 0, width: 402, height: 874 }),
    ]);
    expect(inferScreenSize(tree)).toMatchObject({ width: 402, reliable: true, trustworthyHeight: true });
  });

  it('refuses a BAR — a candidate the content towers over — and walks instead', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [
      node({ x: 0, y: 0, width: 1080, height: 80 }),
      node({ x: 0, y: 80, width: 1080, height: 2200 }),
      node({ x: 0, y: 2280, width: 1080, height: 120 }),
    ]);
    expect(inferScreenSize(tree)).toMatchObject({ width: 1080, height: 2400, trustworthyHeight: false });
  });

  it('takes the child leg for a PARTIAL root rect too — half a rect is no rect', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 874 }, null, [node(SCREEN)]);
    expect(inferScreenSize(tree)).toMatchObject({ width: 402, height: 874, trustworthyHeight: true });
  });

  it('prefers the WIDEST origin-anchored child, so an oversized one stays visible to the axis check', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [
      node(SCREEN),
      node({ x: 0, y: 0, width: 804, height: 874 }),
    ]);
    expect(inferScreenSize(tree)).toMatchObject({ width: 804, trustworthyHeight: true });
  });

  it('skips off-screen scrims in the walk — they are hit regions, not layout', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [
      node({ x: 16, y: 0, width: 370, height: 800 }),
      node({ x: -402, y: -874, width: 1206, height: 2622 }),
    ]);
    expect(inferScreenSize(tree)).toMatchObject({ width: 386, height: 800 });
  });

  it('holds the root to the same rule — an off-screen root is no more a screen than a scrim', () => {
    const tree = node({ x: -402, y: -874, width: 1206, height: 2622 }, null, [
      node({ x: 16, y: 0, width: 370, height: 800 }),
    ]);
    expect(inferScreenSize(tree)).toMatchObject({ width: 386, reliable: false });
  });

  it('flags a filtered tree in the fallback path', () => {
    const tree = node({ x: 0, y: 0, width: 0, height: 0 }, null, [node({ x: 16, y: 0, width: 370, height: 800 })]);
    expect(inferScreenSize(tree).reliable).toBe(false);
  });
});

describe('inferScreenSize on the real iOS filter-sheet shape', () => {
  it('reads the window through a rect-less root and past two off-screen scrims', async () => {
    const payload = JSON.parse(
      await readFile(new URL('../fixtures/wda-source-filter-sheet.json', import.meta.url), 'utf8'),
    ) as unknown;
    expect(inferScreenSize(parseWdaSourceValue(payload))).toEqual({
      width: 402,
      height: 874,
      reliable: true,
      trustworthyHeight: true,
      windowLeg: 'child',
    });
  });
});

describe('absentFromViewport — the one meaning of "gone", shared by state detects and absent asserts', () => {
  const vp = { width: 400, height: 800 };
  it('nothing matched is absent; a match on screen is not; a match pushed off-viewport (iOS keeps it) is', () => {
    expect(absentFromViewport([], vp)).toBe(true);
    expect(absentFromViewport([node({ x: 10, y: 10, width: 50, height: 50 })], vp)).toBe(false);
    expect(absentFromViewport([node({ x: 0, y: -300, width: 100, height: 100 })], vp)).toBe(true);
    expect(
      absentFromViewport(
        [node({ x: 0, y: -300, width: 100, height: 100 }), node({ x: 10, y: 10, width: 50, height: 50 })],
        vp,
      ),
    ).toBe(false);
  });
});

describe('intersectsViewport', () => {
  const vp = { width: 400, height: 800 };
  it('true for on-screen rects, false for off-viewport and zero-area rects', () => {
    expect(intersectsViewport({ x: 10, y: 10, width: 50, height: 50 }, vp)).toBe(true);
    expect(intersectsViewport({ x: 390, y: 790, width: 50, height: 50 }, vp)).toBe(true);
    expect(intersectsViewport({ x: 0, y: 900, width: 50, height: 50 }, vp)).toBe(false);
    expect(intersectsViewport({ x: -60, y: 10, width: 50, height: 50 }, vp)).toBe(false);
    expect(intersectsViewport({ x: 0, y: -100, width: 400, height: 100 }, vp)).toBe(false);
    expect(intersectsViewport({ x: 10, y: 10, width: 0, height: 0 }, vp)).toBe(false);
    expect(intersectsViewport({ x: 500, y: 10, width: 50, height: 50 }, vp)).toBe(false);
    expect(intersectsViewport({ x: 400, y: 10, width: 50, height: 50 }, vp)).toBe(false);
  });
});

describe('rectArea', () => {
  it('is width × height for a real rect and 0 for anything degenerate — including BOTH sides negative, whose product is positive', () => {
    expect(rectArea({ x: 0, y: 0, width: 10, height: 20 })).toBe(200);
    expect(rectArea({ x: 0, y: 0, width: 0, height: 0 })).toBe(0);
    expect(rectArea({ x: 0, y: 0, width: -10, height: 20 })).toBe(0);
    expect(rectArea({ x: 0, y: 0, width: -10, height: -10 })).toBe(0);
    expect(rectArea({ x: 0, y: 0, width: Number.NaN, height: 10 })).toBe(0);
  });
});

describe('rectsOverlap — positive-area overlap only (the pixel poll\'s soft-keyboard check, 2026-10-06)', () => {
  const card = { x: 66, y: 1979, width: 948, height: 132 };
  it('true for any shared area, in either order, including containment', () => {
    const keyboard = { x: 0, y: 1285, width: 1080, height: 935 };
    expect(rectsOverlap(card, keyboard)).toBe(true);
    expect(rectsOverlap(keyboard, card)).toBe(true);
    expect(rectsOverlap(card, { x: 1013, y: 2110, width: 10, height: 10 })).toBe(true);
  });
  it('false for disjoint, edge-touching, corner-touching and zero-area rects', () => {
    expect(rectsOverlap(card, { x: 0, y: 2200, width: 1080, height: 20 })).toBe(false);
    expect(rectsOverlap(card, { x: 0, y: 2111, width: 1080, height: 109 })).toBe(false);
    expect(rectsOverlap(card, { x: 1014, y: 1979, width: 66, height: 132 })).toBe(false);
    expect(rectsOverlap(card, { x: 1014, y: 2111, width: 10, height: 10 })).toBe(false);
    expect(rectsOverlap(card, { x: 100, y: 2000, width: 0, height: 50 })).toBe(false);
  });
});

describe('rectIntersection — the rect two rects share', () => {
  const list = { x: 0, y: 200, width: 1080, height: 1800 };
  it('the shared rect, in either order; containment gives the inner rect', () => {
    const carousel = { x: -100, y: 1900, width: 1300, height: 400 };
    expect(rectIntersection(list, carousel)).toEqual({ x: 0, y: 1900, width: 1080, height: 100 });
    expect(rectIntersection(carousel, list)).toEqual({ x: 0, y: 1900, width: 1080, height: 100 });
    const row = { x: 20, y: 300, width: 500, height: 80 };
    expect(rectIntersection(list, row)).toEqual(row);
  });
  it('undefined for disjoint, edge-touching and corner-touching rects — no area shared', () => {
    expect(rectIntersection(list, { x: 0, y: 2100, width: 1080, height: 50 })).toBeUndefined();
    expect(rectIntersection(list, { x: 0, y: 2000, width: 1080, height: 50 })).toBeUndefined();
    expect(rectIntersection(list, { x: 1080, y: 200, width: 10, height: 10 })).toBeUndefined();
    expect(rectIntersection(list, { x: 1080, y: 2000, width: 10, height: 10 })).toBeUndefined();
  });
});

describe('rectWithin — rect-in-rect, edges included (touchedOn\'s wrapper rule)', () => {
  const list = { x: 0, y: 825, width: 1080, height: 1395 };
  it('a rect equal to or inside the outer one is within it; one past any edge is not', () => {
    expect(rectWithin(list, list)).toBe(true);
    expect(rectWithin({ x: 66, y: 1840, width: 948, height: 248 }, list)).toBe(true);
    expect(rectWithin(list, { x: 66, y: 1840, width: 948, height: 248 })).toBe(false);
    expect(rectWithin({ ...list, x: -1 }, list)).toBe(false);
    expect(rectWithin({ ...list, y: 824 }, list)).toBe(false);
    expect(rectWithin({ ...list, width: 1081 }, list)).toBe(false);
    expect(rectWithin({ ...list, height: 1396 }, list)).toBe(false);
  });
});

describe('containsPoint — the tap guard\'s point-in-rect', () => {
  const rect = { x: 10, y: 20, width: 30, height: 40 };
  it('left and top edges inclusive, right and bottom exclusive', () => {
    expect(containsPoint(rect, { x: 10, y: 20 })).toBe(true);
    expect(containsPoint(rect, { x: 39, y: 59 })).toBe(true);
    expect(containsPoint(rect, { x: 25, y: 40 })).toBe(true);
    expect(containsPoint(rect, { x: 40, y: 40 })).toBe(false);
    expect(containsPoint(rect, { x: 25, y: 60 })).toBe(false);
    expect(containsPoint(rect, { x: 9, y: 40 })).toBe(false);
    expect(containsPoint(rect, { x: 25, y: 19 })).toBe(false);
  });
  it('false for a NaN coordinate or rect side, and for a zero-area rect even at its own origin', () => {
    expect(containsPoint(rect, { x: Number.NaN, y: 40 })).toBe(false);
    expect(containsPoint(rect, { x: 25, y: Number.NaN })).toBe(false);
    expect(containsPoint({ ...rect, x: Number.NaN }, { x: 25, y: 40 })).toBe(false);
    expect(containsPoint({ ...rect, height: Number.NaN }, { x: 25, y: 40 })).toBe(false);
    expect(containsPoint({ x: 10, y: 20, width: 0, height: 0 }, { x: 10, y: 20 })).toBe(false);
  });
});

describe('rect equality — one owner, two questions', () => {
  const r = { x: 10, y: 20, width: 30, height: 40 };
  it('sameRect is exact: a one-unit or a sub-unit change is a change', () => {
    expect(sameRect(r, { ...r })).toBe(true);
    expect(sameRect(r, { ...r, y: 21 })).toBe(false);
    expect(sameRect(r, { ...r, height: 40.5 })).toBe(false);
  });
  it('sameRectWithinPixel forgives one unit on every side — a sub-point position WDA rounds to whole points either way — and nothing more', () => {
    expect(sameRectWithinPixel(r, { x: 10.9, y: 19.1, width: 30.5, height: 39.5 })).toBe(true);
    expect(sameRectWithinPixel(r, { x: 11, y: 19, width: 31, height: 39 })).toBe(true);
    expect(sameRectWithinPixel(r, { ...r, x: 11.5 })).toBe(false);
    expect(sameRectWithinPixel(r, { ...r, y: 18 })).toBe(false);
    expect(sameRectWithinPixel(r, { ...r, width: 32 })).toBe(false);
    expect(sameRectWithinPixel(r, { ...r, height: 38.9 })).toBe(false);
  });
});

describe('flushEdges — a rect\'s edges on its container\'s, within a pixel', () => {
  const form = { x: 0, y: 242, width: 1080, height: 1736 };
  it('both axes by default, in clippedEdges\' order; one axis when asked; none for a container of no area', () => {
    expect(flushEdges({ x: 66, y: 1924, width: 948, height: 55 }, form)).toEqual(['bottom']);
    expect(flushEdges({ x: 0, y: 242, width: 1080, height: 100 }, form)).toEqual(['top', 'left', 'right']);
    expect(flushEdges({ x: 0, y: 242, width: 1080, height: 100 }, form, 'vertical')).toEqual(['top']);
    expect(flushEdges({ x: 0, y: 242, width: 1080, height: 100 }, form, 'horizontal')).toEqual(['left', 'right']);
    expect(flushEdges({ x: 0, y: 1878, width: 1080, height: 100 }, form, 'horizontal')).toEqual(['left', 'right']);
    expect(flushEdges({ x: 0, y: 1878, width: 1080, height: 100 }, form, 'vertical')).toEqual(['bottom']);
    expect(flushEdges({ x: 66, y: 1920, width: 948, height: 56 }, form)).toEqual([]);
    expect(flushEdges({ x: 0, y: 0, width: 0, height: 0 }, { x: 0, y: 0, width: 0, height: 0 })).toEqual([]);
  });
});

describe('subtract, largestRect, rectCentre — the cover arithmetic draw-order.ts#exposure asks', () => {
  const r = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

  it('a rect less a cut inside it: the bands above and below, full width, and the parts beside it between them', () => {
    expect(subtract(r(0, 0, 100, 100), r(40, 40, 20, 20))).toEqual([r(0, 0, 100, 40), r(0, 60, 100, 40), r(0, 40, 40, 20), r(60, 40, 40, 20)]);
  });

  it('a cut over its lower part leaves the band above; one sharing no area leaves it whole; one holding it whole leaves nothing', () => {
    expect(subtract(r(24, 771, 354, 52), r(24, 780, 354, 44))).toEqual([r(24, 771, 354, 9)]);
    const from = r(0, 0, 10, 10);
    expect(subtract(from, r(20, 20, 5, 5))).toEqual([from]);
    expect(subtract(from, r(-5, -5, 30, 30))).toEqual([]);
  });

  it('largestRect: by area, the first of equals; none for none — rectCentre: rounded as a tap is sent', () => {
    expect(largestRect([r(0, 0, 10, 2), r(0, 0, 4, 5), r(5, 5, 2, 10)])).toEqual(r(0, 0, 10, 2));
    expect(largestRect([])).toBeUndefined();
    expect(rectCentre(r(24, 754, 354, 26))).toEqual({ x: 201, y: 767 });
    expect(rectCentre(r(0, 0, 3, 3))).toEqual({ x: 2, y: 2 });
  });
});


describe('OPPOSITE_EDGE: the side across a rect from each edge', () => {
  it('top and bottom, left and right, each the other', () => {
    expect(OPPOSITE_EDGE).toEqual({ top: 'bottom', bottom: 'top', left: 'right', right: 'left' });
  });
});

describe('rectWithinSlack — whole inside, but for what counts as no overlap (ADR 0002)', () => {
  const outer = { x: 100, y: 200, width: 60, height: 40 };
  const past = (by: number) => ({
    left: { ...outer, x: outer.x - by, width: outer.width + by },
    top: { ...outer, y: outer.y - by, height: outer.height + by },
    right: { ...outer, width: outer.width + by },
    bottom: { ...outer, height: outer.height + by },
  });
  it('the outer rect itself is', () => expect(rectWithinSlack(outer, outer)).toBe(true));
  for (const edge of ['left', 'top', 'right', 'bottom'] as const) {
    it(`past the ${edge} edge by the slack is; by a unit more is not`, () => {
      expect(rectWithinSlack(past(PIXEL_OVERLAP_SLACK)[edge], outer)).toBe(true);
      expect(rectWithinSlack(past(PIXEL_OVERLAP_SLACK + 1)[edge], outer)).toBe(false);
    });
  }
});
