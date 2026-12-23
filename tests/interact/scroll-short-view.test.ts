import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { everyNode, type Rect, type UiNode, type ScrollAxis } from '../../src/adapters/types.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { round, startRounds, type RoundRules, type RoundSeen, type ScrollOutcome } from '../../src/interact/scroll-rounds.js';
import { CARRY_CEILING, carried, planStroke, seeRead, startStrokes, strokeSent, UNMEASURED_CARRY, UNMEASURED_MIN_DRAG, type StrokeMemory } from '../../src/interact/stroke-plan.js';
import { mainScrollerOf } from '../../src/interact/scroll-read.js';
import { sceneOf } from '../../src/ui-tree/standing.js';
import { node } from '../helpers/fake.js';
import { play, sends, type Row } from '../helpers/rounds.js';
import type { UsableScreen } from '../../src/ui-tree/usable-screen.js';

/**
 * What the target still needs (interact/course.ts#stillNeeds, lab note LV5,
 * docs/bugs/2026-10-17-lab-ios-wda-scroll-until-overshoots-a-row-of-a-short-scroll-view-and-spends-its-budget.md): a
 * stroke's reach no further than the target still needs, at what a stroke of this scroll was measured to carry it. The
 * rounds are driven against a model of the measured physics over the lab app's real `scroll-bounded` WDA capture:
 * each stroke moves `lower` (0,380 402x180) by its drag × a fling factor (measured: a 108-pt drag moved it about 259 pt,
 * ≈ 2.4 ×; the three runs spread 226–263 pt a stroke), clamped to its content (0–1120); F (content y 1380, 64 tall) is
 * whole in `lower` for offsets 884–1000 only. A read finds `lower` where the last stroke left it.
 */

const CAPTURE = parseWdaSource(readFileSync(new URL('../fixtures/wda-capture-lab-scroll-bounded.json', import.meta.url), 'utf8'));
const LOWER: Rect = { x: 0, y: 380, width: 402, height: 180 };
const F = 'lab.scroll-bounded.F';
const BOX: Rect = { x: 0, y: 0, width: 402, height: 874 };
const SCREEN: UsableScreen = { box: BOX, boxes: [BOX], oriented: BOX, from: 'device' };
const RULES: RoundRules = { direction: 'down', fully: false, maxSwipes: 6, timeoutMs: 15_000 };
/** F whole in `lower`: the window of its offsets. */
const WINDOW = { from: 884, to: 1000 };

function scrolled(offset: number, tall?: number): UiNode {
  const shift = (n: UiNode): UiNode => ({ ...n, rect: { ...n.rect, y: n.rect.y - offset, ...(tall !== undefined && n.identifier === F && { height: tall }) }, children: n.children.map(shift) });
  const walk = (n: UiNode): UiNode =>
    n.role === 'scrollable' && n.rect.y === LOWER.y && n.rect.height === LOWER.height ? { ...n, children: n.children.map(shift) } : { ...n, children: n.children.map(walk) };
  return walk(CAPTURE);
}

/**
 * How the model departs from the capture: F `tall` points tall instead of 64; `lower` at offset `start` before the
 * first stroke; and a read that lands mid-fling, showing only `lag` of the last stroke's carry (the rest lands before
 * the next stroke, as WDA's read does on the long list: ADR 0021's A200 amendment).
 */
type Model = { tall?: number; start?: number; lag?: number };

/** Run the rounds against the model: the k-th stroke carries `lower` its drag × `fling(k)`; `offset` is where it rests. */
function drive(fling: (k: number) => number, rules: RoundRules = RULES, { tall, start = 0, lag = 1 }: Model = {}): { outcome: ScrollOutcome; offset: number; drags: number[] } {
  let state = startRounds(rules, { width: 402, height: 874 });
  let offset = start;
  let tail = 0;
  const drags: number[] = [];
  let drawn: RoundSeen['drawn'];
  for (let i = 0; i < 40; i++) {
    const tree = scrolled(offset - tail, tall);
    const seen: RoundSeen = {
      read: { tree, found: [...everyNode(tree)].filter((n) => n.identifier === F), ofKeyboard: () => false, remedy: { dismissal: 'none' } },
      screen: SCREEN,
      elapsedMs: 0,
      readMs: 0,
      ...(drawn !== undefined && { drawn }),
    };
    let next = round(state, seen);
    while (next.step.do === 'ask') {
      if (next.step.what === 'witness') seen.corroborated = true;
      else seen.unlocated = false;
      next = round(state, seen);
    }
    state = next.state;
    const { step } = next;
    drawn = undefined;
    if (step.do === 'stop') return { outcome: step.outcome, offset, drags };
    if (step.do === 'stroke') {
      const points = step.points;
      const drag = points.from.y - points.to.y; // content down: the finger moves up
      drags.push(drag);
      const was = offset;
      offset = Math.min(1120, Math.max(0, offset + drag * fling(drags.length)));
      tail = (offset - was) * (1 - lag);
      drawn = points;
    }
  }
  throw new Error('no stop');
}

describe('a stroke no further than the target still needs — a short scroll view\'s strokes do not carry a target past its window (WDA)', () => {
  it('the run that failed (≈ 263 pt a stroke, 2.44 × the drag): three full strokes, then one at what F still needs — whole in `lower`, no turn', () => {
    const { outcome, offset, drags } = drive(() => 263 / 108);
    expect(drags.slice(0, 3)).toEqual([108, 108, 108]);
    // 789 after three; the window's middle is 942: ≈ 153 pt left, ≈ 0.58 of a stroke.
    expect(drags[3]).toBeGreaterThan(55);
    expect(drags[3]).toBeLessThan(70);
    expect(offset).toBeGreaterThanOrEqual(WINDOW.from);
    expect(offset).toBeLessThanOrEqual(WINDOW.to);
    expect(outcome).toMatchObject({ kind: 'visible', swipes: 4 });
  });

  it('across the spread the runs measured (226–263 pt a stroke, constant or varying stroke to stroke) F lands in its window', () => {
    const spreads: ((k: number) => number)[] = [() => 226 / 108, () => 245 / 108, () => 263 / 108, (k) => (k % 2 === 0 ? 226 : 263) / 108, (k) => (k % 2 === 0 ? 263 : 226) / 108];
    for (const fling of spreads) {
      const { outcome, offset } = drive(fling);
      expect(outcome).toMatchObject({ kind: 'visible' });
      expect(offset).toBeGreaterThanOrEqual(WINDOW.from);
      expect(offset).toBeLessThanOrEqual(WINDOW.to);
      expect(outcome.kind === 'visible' && outcome.swipes).toBeLessThanOrEqual(5);
    }
  });

  it('nothing measured yet, or a target already in its window, keeps the full reach: the first stroke is the plan\'s whole stroke', () => {
    const { drags } = drive(() => 263 / 108);
    expect(drags[0]).toBe(108);
  });

  it('A200, a read mid-fling: the sample after the first stroke reads 0.8 of its carry (1.7–2.0 a point, as the long list\'s did) — the final approach, planned under the spread to UNMEASURED_CARRY, rests F in its window; planned over the sample alone it rested 28–40 pt past', () => {
    for (const k of [2.1, 2.3, 2.44]) {
      const { outcome, offset, drags } = drive(() => k, RULES, { start: 600, lag: 0.8 });
      expect(drags).toHaveLength(2);
      expect(offset).toBeGreaterThanOrEqual(WINDOW.from);
      expect(offset).toBeLessThanOrEqual(WINDOW.to);
      expect(outcome).toMatchObject({ kind: 'visible', swipes: 2 });
    }
  });

  it('A200, a window narrower than the spread: F 140–160 pt tall and asked whole (`fully`), whole in `lower` over 20–40 pt of offsets — the fourth stroke lands it on the near edge or past it, never short, and it stops in four', () => {
    for (const tall of [140, 150, 160]) {
      for (const k of [2.3, 2.44]) {
        const { outcome, drags } = drive(() => k, { ...RULES, fully: true, maxSwipes: 8 }, { tall });
        expect(drags.slice(0, 3)).toEqual([108, 108, 108]);
        expect(outcome).toMatchObject({ kind: 'visible', swipes: 4 });
      }
    }
  });

  // The end turn: lab note LV4 (docs/bugs/2026-10-17-lab-ios-scroll-until-never-turns-toward-a-target-past-the-far-edge-when-no-stroke-moved-the-list.md).
  it('with the end turn: F asked `up` — one stroke up proves `lower` at its top, the turn down, three full strokes and one short — within the default six swipes', () => {
    const { outcome, offset, drags } = drive(() => 263 / 108, { ...RULES, direction: 'up' });
    expect(drags[0]).toBe(-108);
    expect(offset).toBeGreaterThanOrEqual(WINDOW.from);
    expect(offset).toBeLessThanOrEqual(WINDOW.to);
    expect(outcome).toMatchObject({ kind: 'visible', swipes: 5, endTurn: { way: 'up', to: 'down', after: 1 } });
  });
});

describe('the carry model (interact/stroke-plan.ts#carried): per point of finger travel, the largest sample, bounded', () => {
  const scene = sceneOf(CAPTURE);
  const facts = { tree: CAPTURE, scene, mainScroller: (along: ScrollAxis) => mainScrollerOf(CAPTURE, scene, () => false, along) };
  const f = [...everyNode(CAPTURE)].find((n) => n.identifier === F);
  const read = seeRead(startStrokes(), { facts, keyboard: undefined, target: f });
  /** The memory once a stroke over `lower` was sent: what the read after it measures is `lower`'s carry. */
  const seen = strokeSent(planStroke(read, { kind: 'full', toward: 'down', reach: 1, gesture: BOX, read: { facts, target: f } }).memory);
  /** A stroke of `travel` points straight up the screen. */
  const drag = (travel: number) => ({ from: { x: 201, y: 524 }, to: { x: 201, y: 524 - travel } });
  /** The travel of the stroke the plan draws over `lower` (its full stroke: 108) for what F still needs. */
  const travelFor = (memory: StrokeMemory, needs: number, slack = 116): number => {
    const { points } = sends(planStroke(memory, { kind: 'full', toward: 'down', reach: 1, gesture: BOX, read: { facts, target: f }, still: { needs, slack } }));
    return points.from.y - points.to.y;
  };
  /** Whether a stroke of `travel` lands the target inside its window (`needs` to the middle, `slack` across) at each of `carries` a point. */
  const landsAt = (travel: number, needs: number, carries: number[], slack = 116): boolean => carries.every((carry) => Math.abs(travel * carry - needs) <= slack / 2);

  it(`nothing measured: the stroke at UNMEASURED_CARRY (${UNMEASURED_CARRY}) a point, never under UNMEASURED_MIN_DRAG (${UNMEASURED_MIN_DRAG}) — 153 pt needed over \`lower\`'s 108-pt full stroke is the full stroke (55 pt would carry it 0.9 a point, measured); measured 2.44 a point: ~58 pt, planned over the spread 2.44–2.8`, () => {
    expect(travelFor(seen, 153)).toBe(UNMEASURED_MIN_DRAG);
    expect(travelFor(seen, 30)).toBe(UNMEASURED_MIN_DRAG);
    const travel = travelFor(carried(seen, { moved: 263, drawn: drag(108) }), 153);
    expect(travel).toBeCloseTo(58, 0);
    expect(landsAt(travel, 153, [263 / 108, UNMEASURED_CARRY])).toBe(true);
  });

  it('the LARGEST sample, whichever came last — not the last, not the smallest', () => {
    const bigFirst = carried(carried(seen, { moved: 263, drawn: drag(108) }), { moved: 194, drawn: drag(108) });
    const bigLast = carried(carried(seen, { moved: 194, drawn: drag(108) }), { moved: 263, drawn: drag(108) });
    const high = travelFor(carried(seen, { moved: 263, drawn: drag(108) }), 153);
    expect(high).not.toBe(travelFor(carried(seen, { moved: 194, drawn: drag(108) }), 153));
    expect(travelFor(bigFirst, 153)).toBe(high);
    expect(travelFor(bigLast, 153)).toBe(high);
  });

  it('per point of ACTUAL travel: a stroke drawn at the 48-pt floor that carried 115 pt is 2.4 a point, not 115 per reach factor', () => {
    // The same 2.4 a point measured over the full stroke plans the same stroke.
    expect(travelFor(carried(seen, { moved: 115, drawn: drag(48) }), 130)).toBeCloseTo(travelFor(carried(seen, { moved: (115 / 48) * 108, drawn: drag(108) }), 130), 0);
  });

  it(`a sample past CARRY_CEILING (${CARRY_CEILING}) × the travel, one the wrong way, or one of a tap, is no stroke's: dropped — the stroke is the unmeasured one`, () => {
    const unmeasured = travelFor(seen, 153);
    expect(travelFor(carried(seen, { moved: 760, drawn: drag(108) }), 153)).toBe(unmeasured);
    expect(travelFor(carried(seen, { moved: -200, drawn: drag(108) }), 153)).toBe(unmeasured);
    expect(travelFor(carried(seen, { moved: 30, drawn: drag(20) }), 153)).toBe(unmeasured);
  });

  it('the first measured sample replaces UNMEASURED_CARRY and its floor, smaller or not: 2.1 a point measured, 153 pt needed: ~62 pt over the spread 2.1–2.8', () => {
    const travel = travelFor(carried(seen, { moved: 227, drawn: drag(108) }), 153);
    expect(travel).toBeLessThan(UNMEASURED_MIN_DRAG);
    expect(travel).toBeCloseTo(62, 0);
    expect(landsAt(travel, 153, [227 / 108, UNMEASURED_CARRY])).toBe(true);
  });

  it('kept for the scroll view the stroke went over: one measured over another (here the gesture box whole) is not applied over `lower`, and a sample over `lower` replaces it', () => {
    // No stroke sent yet: the sample is of a stroke over no scroll view of the plan's — the gesture box whole.
    const overBox = carried(read, { moved: 263, drawn: drag(108) });
    expect(travelFor(overBox, 153)).toBe(108);
    // Then a stroke over `lower`, which carried less: its own sample, not the larger one measured over the box.
    const thenLower = carried(strokeSent(planStroke(overBox, { kind: 'full', toward: 'down', reach: 1, gesture: BOX, read: { facts, target: f } }).memory), { moved: 194, drawn: drag(108) });
    expect(travelFor(thenLower, 153)).toBe(travelFor(carried(seen, { moved: 194, drawn: drag(108) }), 153));
    expect(travelFor(thenLower, 153)).not.toBe(travelFor(carried(seen, { moved: 263, drawn: drag(108) }), 153));
  });

  it('only where one stroke could skip the window: a window that lets the target travel further than a full stroke carries it at the spread\'s top keeps the full stroke', () => {
    const measured = carried(seen, { moved: 263, drawn: drag(108) });
    // 108 × 2.8 = 302.4: a 310-pt window keeps the full stroke; a 300-pt one, past the sample's 263 but not the top's, cuts it.
    expect(travelFor(measured, 153, 310)).toBe(108);
    expect(travelFor(measured, 153, 300)).toBeLessThan(108);
  });

  it(`a sample above UNMEASURED_CARRY is the spread's top: 3.5 a point measured, a 340-pt window a full stroke skips at 3.5 (378 pt) but not at ${UNMEASURED_CARRY} (302) is cut, to the window's middle at 3.5`, () => {
    const travel = travelFor(carried(seen, { moved: 3.5 * 108, drawn: drag(108) }), 300, 340);
    expect(travel).toBeLessThan(108);
    expect(travel * 3.5).toBeCloseTo(300, -1);
    expect(landsAt(travel, 300, [3.5], 340)).toBe(true);
  });

  it('A200, the long list\'s plans replayed: every final approach the record shows head planning over a sample is planned the same, the near edge (131–215 pt) under the spread\'s middle (293–328 pt)', () => {
    // docs/truth/live-records/a200-carry/ios-wda-carry-a200.json: L's window 748 pt of slack, the full stroke 488 pt;
    // a plan is a reach of the full stroke, so the needs scaled to `lower`'s 108-pt full stroke plan the same reach.
    type Call = { run: string; plans: [number, number | null, number][] };
    const record = JSON.parse(readFileSync(new URL('../../docs/truth/live-records/a200-carry/ios-wda-carry-a200.json', import.meta.url), 'utf8')) as { batches: { runs: Call[] }[] };
    const scale = 108 / 488;
    const sampled = record.batches.flatMap((b) => b.runs).filter((r) => r.run.startsWith('wda-head') && r.plans[1]?.[1] != null);
    expect(sampled).toHaveLength(11);
    for (const { plans } of sampled) {
      const [needs, sample, travel] = plans[1] as [number, number, number];
      expect(Math.abs(travelFor(carried(seen, { moved: sample * 108, drawn: drag(108) }), needs * scale, 748 * scale) / scale - travel)).toBeLessThanOrEqual(3);
    }
  });

  it('a window narrower than the spread: the stroke lands the target on the window\'s near edge at the sample, not short of it at the spread\'s middle — 150 pt needed, 60 of slack, 1.8 measured: ~67 pt, not ~65', () => {
    const travel = travelFor(carried(seen, { moved: 1.8 * 108, drawn: drag(108) }), 150, 60);
    expect(Math.abs(travel * 1.8 - (150 - 30))).toBeLessThanOrEqual(1);
  });

  it('the rounds offer a sample only of the same node at the same size: a judged match that switched nodes between reads measures nothing', () => {
    // WDA list 0,300 402x200 (content running on below it); the match read as `a` at y 900, then as `b` at y 600 — 300 pt
    // "moved" for a 120-pt stroke (2.5 a point), under the ceiling — then `b` again. Measured, the next stroke would be
    // cut to what `b` still needs over 2.5 (232 pt to the list's middle: 93 pt of the 120-pt full stroke); unmeasured,
    // over UNMEASURED_CARRY, 83 pt, held at UNMEASURED_MIN_DRAG.
    const list: Rect = { x: 0, y: 300, width: 402, height: 200 };
    const rowOf = (label: string, y: number): Row => {
      const m = node({ role: 'button', identifier: 't', label, rect: { x: 0, y, width: 402, height: 64 } });
      const tree = node({ role: 'container', unclippedFrames: true, rect: BOX, children: [node({ role: 'scrollable', rect: list, children: [node({ role: 'other', rect: { x: 0, y: 300, width: 402, height: 1400 } }), m] })] });
      return { tree, found: [m] };
    };
    const played = play({ ...RULES, maxSwipes: 2, screen: { width: 402, height: 874 } }, [rowOf('a', 900), rowOf('b', 600), rowOf('b', 600)]);
    const reaches = played.steps.flatMap((st) => (st.do === 'stroke' ? [st.reach] : []));
    expect(reaches[0]).toBe(1);
    expect(reaches[1]).toBeCloseTo(UNMEASURED_MIN_DRAG / 120, 5);
  });

  it('never on Android\'s tree, though its scroll views now cut what they draw of a row there too (lab note LE1): a row dumped past its list\'s bottom, outside it, is stroked for at the full reach — its rect is no measure of the content\'s motion', () => {
    // The same list as uiautomator lists it (clipping, no unclipped-frames mark), its row dumped 44 px past its bottom
    // (500) as Compose's verticalScroll rows are: on a WDA tree it would still need 112 of a stroke; here nothing.
    const list: Rect = { x: 0, y: 300, width: 402, height: 200 };
    const m = node({ role: 'button', identifier: 't', rect: { x: 0, y: 480, width: 402, height: 64 } });
    const tree = node({ role: 'container', rect: BOX, children: [node({ role: 'scrollable', clipsDescendants: true, rect: list, children: [m] })] });
    const played = play({ ...RULES, maxSwipes: 2, screen: { width: 402, height: 874 } }, [{ tree, found: [m] }, { tree, found: [m] }, { tree, found: [m] }]);
    expect(sceneOf(tree).clips.drawnIn(m)).toMatchObject({ frame: list, listedWhereItLies: false });
    expect(played.steps.flatMap((st) => (st.do === 'stroke' ? [st.reach] : []))).toEqual([1, 1]);
  });
});
