import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { everyNode, type Rect, type UiNode } from '../../src/adapters/types.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { SETTLE_CONFIRM_READS, type RoundRules } from '../../src/interact/scroll-rounds.js';
import { UNMEASURED_CARRY } from '../../src/interact/stroke-plan.js';
import { describeScrollResult } from '../../src/interact/scroll-text.js';
import { play, resultOf, strokesToward, type Row } from '../helpers/rounds.js';

const CAPTURE = parseWdaSource(readFileSync(new URL('../fixtures/wda-capture-lab-carousel-in-list.json', import.meta.url), 'utf8'));
const CAROUSEL: Rect = { x: 24, y: 138, width: 354, height: 85 };
const C = 'lab.carousel-in-list.C';
const RULES: RoundRules & { screen: { width: number; height: number } } = { direction: 'right', fully: false, maxSwipes: 6, timeoutMs: 15_000, screen: { width: 402, height: 874 } };

function scrolled(offset: number): UiNode {
  const shift = (n: UiNode): UiNode => ({ ...n, rect: { ...n.rect, x: n.rect.x - offset }, children: n.children.map(shift) });
  const walk = (n: UiNode): UiNode =>
    n.role === 'scrollable' && n.rect.x === CAROUSEL.x && n.rect.width === CAROUSEL.width ? { ...n, children: n.children.map(shift) } : { ...n, children: n.children.map(walk) };
  return walk(CAPTURE);
}

const cAt = (cx: number): Row => {
  const tree = scrolled(378 - cx);
  return { tree, found: [...everyNode(tree)].filter((n) => n.identifier === C) };
};

describe('a carousel card a fling carries: the stop judged on the read the fling comes to rest in', () => {
  it('the capture: C wholly right of the carousel at rest', () => {
    expect(cAt(378).found?.[0]?.rect).toEqual({ x: 378, y: 138, width: 354, height: 85 });
    expect(cAt(-76).found?.[0]?.rect.x).toBe(-76);
  });

  it(`a fling slowing read for read is waited out past SETTLE_CONFIRM_READS (${SETTLE_CONFIRM_READS}): the measured run, stopped settled at rest, not "still moving" at −76`, () => {
    const played = play(RULES, [cAt(378), cAt(7), cAt(-47), cAt(-68), cAt(-76), cAt(-76)]);
    expect(played.steps.map((s) => s.do)).toEqual(['stroke', 'confirm', 'confirm', 'confirm', 'confirm', 'stop']);
    expect(played.outcome).toMatchObject({ kind: 'visible', swipes: 1, settled: true });
    expect(describeScrollResult(resultOf(played))).not.toMatch(/still moving/);
  });

  it('the run whose fling carried C\'s centre out of the carousel (at rest at −154): no stop claimed on the reads that still had it inside — the strokes turn back once it rests outside', () => {
    const played = play(RULES, [cAt(378), cAt(10), cAt(-60), cAt(-105), cAt(-133), cAt(-146), cAt(-151), cAt(-154), cAt(40), cAt(40)]);
    expect(played.steps.slice(0, 8).map((s) => s.do)).toEqual(['stroke', 'confirm', 'confirm', 'confirm', 'confirm', 'confirm', 'confirm', 'stroke']);
    expect(strokesToward(played)).toEqual(['right', 'left']);
    expect(played.outcome).toMatchObject({ kind: 'visible', swipes: 2, settled: true });
  });

  it('a target moving as much at every read (an animation, not a fling) still spends the budget: reported after SETTLE_CONFIRM_READS reads, "still moving"', () => {
    const played = play(RULES, [cAt(378), cAt(100), cAt(90), cAt(80), cAt(70)]);
    expect(played.steps.map((s) => s.do)).toEqual(['stroke', 'confirm', 'confirm', 'confirm', 'stop']);
    expect(played.outcome).toMatchObject({ kind: 'visible', settled: false });
  });

  it(`the first stroke is cut to what C needs at UNMEASURED_CARRY (${UNMEASURED_CARRY}) a point — ≈ 126 pt of the full 212 — touching down where the full one does, inside the carousel along its axis`, () => {
    const played = play(RULES, [cAt(378), cAt(100), cAt(100)]);
    const first = played.steps.find((s) => s.do === 'stroke');
    if (first?.do !== 'stroke') throw new Error('no stroke');
    expect(first.box).toEqual(CAROUSEL);
    expect(first.points.from).toEqual({ x: 307, y: 181 });
    const travel = first.points.from.x - first.points.to.x;
    expect(travel).toBeCloseTo(354 / UNMEASURED_CARRY, 0);
    for (const perPoint of [447 / 212, 532 / 212]) expect(travel * perPoint).toBeGreaterThan(177);
    for (const perPoint of [447 / 212, 532 / 212]) expect(travel * perPoint).toBeLessThan(531);
  });
});
