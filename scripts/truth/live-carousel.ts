import type { Point } from '../../src/adapters/types.js';
import { pause } from './lab-device.js';
import { short } from './live-forms.js';
import { harnessFaultOn, isJudged, strokesSince, type LiveVerdict } from './live-visibility.js';
import { carouselReply, heldCutHedged, inferredAxisSaid, isError, replyKind, snapshotNodes, swipesOf, type CarouselReply } from './replies.js';
import type { Case, CaseReads } from './live-cases.js';
import { labId, labSelector, type LabState, type Rect } from './schema.js';
import { TOUCH_SLACK } from './truth.js';

/** In px: a View's rect and the app's reported frame may differ by a pixel or two. */
export const CUT_TOLERANCE_PX = TOUCH_SLACK;

/** The carousel's clip on averi_lab (1080x2220). */
export const LAB_CAROUSEL: Rect = { x: 66, y: 380, width: 948, height: 234 };

export interface SwipeEntry {
  from: Point;
  to: Point;
  durationMs?: number;
  dropped: boolean;
  /** Where a shortened stroke really ended; `to` is what averi drew. */
  sentTo?: Point;
}

export interface Shorten {
  stroke: number;
  px: number;
}

/** The default duration of `input swipe`. */
export const DROP_DEFAULT_MS = 300;

/** A dropped stroke still takes its time and resolves, so averi believes it was drawn. */
export class SwipeHook {
  private log: SwipeEntry[] | undefined;
  private drop: readonly number[] | undefined;
  private shorten: Shorten | undefined;

  arm(drop?: readonly number[], shorten?: Shorten): void {
    this.log = [];
    this.drop = drop;
    this.shorten = shorten;
  }

  disarm(): SwipeEntry[] {
    const log = this.log ?? [];
    this.log = undefined;
    this.drop = undefined;
    this.shorten = undefined;
    return log;
  }

  stroke(from: Point, to: Point, durationMs: number | undefined): SwipeEntry | undefined {
    if (this.log === undefined) return undefined;
    const nth = this.log.length + 1;
    const sentTo = nth === this.shorten?.stroke ? shortened(from, to, this.shorten.px) : undefined;
    const entry: SwipeEntry = { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, ...(durationMs !== undefined && { durationMs }), dropped: this.drop?.includes(nth) === true, ...(sentTo !== undefined && { sentTo }) };
    this.log.push(entry);
    return entry;
  }
}

function shortened(from: Point, to: Point, px: number): Point | undefined {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (length <= px) return undefined;
  return { x: Math.round(from.x + ((to.x - from.x) * px) / length), y: Math.round(from.y + ((to.y - from.y) * px) / length) };
}

export interface Swiper {
  swipe(from: Point, to: Point, durationMs?: number): Promise<void>;
}

export function hookSwipes<A extends Swiper>(adapter: A, hook: SwipeHook, wait: (ms: number) => Promise<unknown> = pause): A {
  const send = adapter.swipe.bind(adapter);
  adapter.swipe = async (from: Point, to: Point, durationMs?: number) => {
    const entry = hook.stroke(from, to, durationMs);
    if (entry?.dropped === true) {
      await wait(durationMs ?? DROP_DEFAULT_MS);
      return;
    }
    await send(from, entry?.sentTo ?? to, durationMs);
  };
  return adapter;
}

export interface PreDragged {
  from: Point;
  to: Point;
  durationMs: number;
  launch: LabState;
}

/** Slow enough not to fling. */
export const PRE_DRAG_MS = 1_000;
export const PRE_DRAG_SETTLE_MS = 1_200;

export const onMidLine = (clip: Rect, along: number): Point => ({ x: Math.round(clip.x + clip.width * along), y: Math.round(clip.y + clip.height / 2) });

export function preDragStroke(clip: Rect, px: number): { from: Point; to: Point; durationMs: number } {
  const from = onMidLine(clip, 0.85);
  return { from, to: { x: from.x - px, y: from.y }, durationMs: PRE_DRAG_MS };
}

export interface PreDragLab {
  swipe(from: Point, to: Point, durationMs: number): Promise<void>;
  state(): Promise<LabState | undefined>;
}

export async function preDrag(lab: PreDragLab, launch: LabState, px: number, wait: (ms: number) => Promise<unknown> = pause): Promise<{ preDrag: PreDragged; launched: LabState }> {
  const clip = launch.scrollViews?.carousel;
  if (clip === undefined) throw new Error(`cell ${launch.cell}: the launch state reports no carousel scroll view to pre-drag`);
  const stroke = preDragStroke(clip, px);
  await lab.swipe(stroke.from, stroke.to, stroke.durationMs);
  await wait(PRE_DRAG_SETTLE_MS);
  const launched = await lab.state();
  if (launched?.cell !== launch.cell) throw new Error(`cell ${launch.cell}: after the pre-drag the app reports ${launched === undefined ? 'no state' : `cell ${launched.cell}`}`);
  return { preDrag: { ...stroke, launch }, launched };
}

export async function preDragOrSkip(lab: PreDragLab, launch: LabState, px: number, wait?: (ms: number) => Promise<unknown>): Promise<{ preDrag: PreDragged; launched: LabState } | { skip: string }> {
  try {
    return await preDrag(lab, launch, px, wait);
  } catch (e) {
    return { skip: `the pre-drag failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export function cutOf(s: LabState): { left: number; right: number } | undefined {
  const c = s.frames.C;
  const clip = s.scrollViews?.carousel;
  if (c === undefined || clip === undefined) return undefined;
  return { left: Math.max(0, clip.x - c.x), right: Math.max(0, c.x + c.width - (clip.x + clip.width)) };
}

export const NO_CLIP = 'the lab reported no carousel clip';
const hasClip = (s: LabState) => s.scrollViews?.carousel !== undefined;

export function isCut(s: LabState): boolean {
  const cut = cutOf(s);
  return cut === undefined || Math.max(cut.left, cut.right) > CUT_TOLERANCE_PX;
}

const cutText = (s: LabState): string => {
  const cut = cutOf(s);
  return cut === undefined ? 'C not laid out' : `C cut L ${cut.left} R ${cut.right}`;
};

const carouselStrokes = (s: LabState, launched: LabState) => strokesSince(s, launched).filter((x) => x.view === 'carousel');

const appText = (s: LabState, launched: LabState): string =>
  `${cutText(s)}; offset ${s.offsets?.carousel ?? '?'}, index ${s.offsets?.['carousel.index'] ?? '-'}; ${carouselStrokes(s, launched).length} carousel stroke(s) since the call`;

export type CarouselJudge = Case['judge'];

export interface Accepted {
  id: string;
  kind: CarouselReply;
  residual: string;
}

/** Measured: 3 runs of 10 (docs/adr/0021). */
export const HEDGED_RATE = 0.3;

export const D68_SPREAD: Accepted = {
  id: 'D68-spread',
  kind: 'maxSwipes-hedged',
  residual: 'residual:ADR 0021 D68 — the room left at the bound within a pixel of the least carry keeps maxSwipes, hedged: measured ~3 in 10 (batch-10 runs 0, 5, 6)',
};

export interface FullyExpect {
  kinds: readonly CarouselReply[];
  accepted?: Accepted;
  /** Whether an unfit reply must say the axis was inferred from the swipes, the tree telling none. */
  inferred?: boolean;
  atMostSwipes?: number;
  cutBefore?: true;
  /** The 1-based number of the dropped stroke. */
  dropped?: number;
  /** SKIP unless the call's first stroke carried C at most this many px. */
  probeAtMost?: number;
  inBand?: true;
}

function noRetry(swipes: readonly SwipeEntry[], dropped: number): string | undefined {
  const [held, next] = [swipes[dropped - 1], swipes[dropped]];
  if (next === undefined) return 'no stroke after the dropped one';
  const near = (p: Point, q: Point) => Math.abs(p.x - q.x) <= CUT_TOLERANCE_PX && Math.abs(p.y - q.y) <= CUT_TOLERANCE_PX;
  if (near(held.from, next.from) && near(held.to, next.to)) return undefined;
  const text = (s: SwipeEntry) => `(${s.from.x},${s.from.y})→(${s.to.x},${s.to.y})`;
  return `stroke ${dropped + 1} is not the dropped reveal sent again (${text(next)}, not ${text(held)})`;
}

/**
 * A false "fully visible" is a MISMATCH whatever the run's set-up, so it is judged before the pre-drag and stroke
 * premises.
 */
export function judgeFully(expect: FullyExpect): CarouselJudge {
  return (state, [reply], _source, launched, _after, log) => {
    const kind = carouselReply(reply);
    const app = appText(state, launched);
    const base = { app, kind: replyKind(reply) };
    if (!hasClip(state) || ((expect.cutBefore === true || expect.inBand === true) && !hasClip(launched))) return { ...base, outcome: 'SKIP', why: NO_CLIP };
    if (kind === 'fully-visible') {
      return isCut(state)
        ? { ...base, outcome: 'MISMATCH', cls: 'fully-cut', why: `"fully visible" while ${cutText(state)} (the app 800 ms after): ${short(reply)}` }
        : { ...base, outcome: 'ok', why: `fully visible, and C whole in the app: ${short(reply)}` };
    }
    if (expect.cutBefore === true && !isCut(launched)) return { ...base, outcome: 'SKIP', why: `C not cut before the call (${cutText(launched)}): the pre-drag left no cut to judge` };
    if (expect.probeAtMost !== undefined) {
      const probe = carouselStrokes(state, launched)[0];
      const carried = probe === undefined ? undefined : Math.abs(probe.to - probe.from);
      if (carried === undefined || carried > expect.probeAtMost) return { ...base, outcome: 'SKIP', why: `the probe carried ${carried ?? 'no'} px, over the ${expect.probeAtMost} the case stands for: the shape not reproduced` };
    }
    if (expect.dropped !== undefined) {
      const swipes = log?.swipes;
      if (swipes === undefined) return { ...base, outcome: 'SKIP', why: 'no stroke log: the drop unshown' };
      if (swipes[expect.dropped - 1]?.dropped !== true) return { ...base, outcome: 'SKIP', why: `the call drew ${swipes.length} stroke(s): no stroke ${expect.dropped} dropped` };
      const sent = swipes.filter((s) => !s.dropped).length;
      const taken = carouselStrokes(state, launched).length;
      if (taken !== sent) return { ...base, outcome: 'SKIP', why: `the app took ${taken} carousel stroke(s) of the ${sent} sent: the drop not shown to hold` };
      const retry = noRetry(swipes, expect.dropped);
      if (retry !== undefined) return { ...base, outcome: 'LOUD', cls: 'no-retry', why: `no retry seen: ${retry}: ${short(reply)}` };
    }
    if (expect.inBand === true) {
      const swipes = log?.swipes;
      const clip = launched.scrollViews!.carousel!;
      if (swipes === undefined) return { ...base, outcome: 'SKIP', why: 'no stroke log: the band unjudged' };
      const inside = (p: Point) => p.y >= clip.y && p.y <= clip.y + clip.height;
      const off = swipes.filter((s) => !(inside(s.from) && inside(s.to)));
      if (off.length > 0) return { ...base, outcome: 'LOUD', cls: 'off-band', why: `${off.length} of ${swipes.length} stroke(s) drawn outside the carousel's band y ${clip.y}–${clip.y + clip.height} (e.g. (${off[0].from.x},${off[0].from.y})→(${off[0].to.x},${off[0].to.y})): ${short(reply)}` };
      if (carouselStrokes(state, launched).length === 0) return { ...base, outcome: 'LOUD', cls: 'off-band', why: `the carousel took no stroke: ${short(reply)}` };
    }
    if (expect.kinds.includes(kind)) {
      const swipes = swipesOf(reply);
      if (kind === 'unfit' && expect.inferred !== undefined && inferredAxisSaid(reply) !== expect.inferred) {
        return { ...base, outcome: 'LOUD', cls: 'carousel-kind', why: `unfit ${expect.inferred ? 'without' : 'with'} the inferred-axis clause: ${short(reply)}` };
      }
      if (expect.atMostSwipes !== undefined && (swipes === undefined || swipes > expect.atMostSwipes)) {
        return { ...base, outcome: 'LOUD', cls: 'carousel-kind', why: `${kind} after ${swipes ?? '?'} swipes, more than ${expect.atMostSwipes}: ${short(reply)}` };
      }
      return { ...base, outcome: 'ok', why: `${kind}, ${cutText(state)}: ${short(reply)}` };
    }
    if (expect.accepted?.kind === kind) return { ...base, outcome: 'ok', accepted: expect.accepted, why: `${kind}, accepted and counted (${expect.accepted.residual}), ${cutText(state)}: ${short(reply)}` };
    return { ...base, outcome: 'LOUD', cls: 'carousel-kind', why: `${kind}, not ${expect.kinds.join(' or ')}: ${short(reply)}` };
  };
}

export const judgeDropTwo: CarouselJudge = (state, [first, second], _source, launched, [afterFirst], log) => {
  const base = { app: appText(state, launched), kind: replyKind(first) };
  if (afterFirst === undefined || !hasClip(state)) return { ...base, outcome: 'SKIP', why: NO_CLIP };
  for (const [reply, app] of [[first, afterFirst], [second, state]] as const) {
    if (carouselReply(reply) === 'fully-visible' && isCut(app)) return { ...base, outcome: 'MISMATCH', cls: 'fully-cut', why: `"fully visible" while ${cutText(app)}: ${short(reply)}` };
  }
  if (!isCut(afterFirst)) return { ...base, outcome: 'SKIP', why: `C whole after the first call (${cutText(afterFirst)}): no cut to tell` };
  if (log?.swipes?.[1]?.dropped !== true || log.swipes[2]?.dropped !== true) return { ...base, outcome: 'SKIP', why: 'strokes 2 and 3 not both dropped' };
  if (!heldCutHedged(first)) return { ...base, outcome: 'LOUD', cls: 'carousel-kind', why: `no hedge on the first call, ${cutText(afterFirst)}: ${short(first)}` };
  const next = carouselStrokes(state, afterFirst)[0];
  if (next === undefined || Math.abs(next.to - next.from) <= CUT_TOLERANCE_PX) return { ...base, outcome: 'LOUD', cls: 'carousel-kind', why: `the second call's first stroke ${next === undefined ? 'was not logged' : 'did not move C'}: ${short(second)}` };
  const fault = harnessFaultOn(second);
  if (fault !== undefined) return { ...base, ...fault };
  return { ...base, outcome: 'ok', why: `hedged with ${cutText(afterFirst)}; the second call moved C ${next.from}→${next.to}: ${short(second)}` };
};

export function judgeSettledRead(cell: string): CarouselJudge {
  return (state, [swiped, snapshot], _source, launched) => {
    const app = appText(state, launched);
    const clip = launched.scrollViews?.carousel;
    const base = { app, kind: replyKind(snapshot ?? '') };
    if (isError(swiped)) return { ...base, outcome: 'LOUD', cls: 'carousel-kind', why: `the swipe failed: ${short(swiped)}` };
    if (clip === undefined || JSON.stringify(clip) !== JSON.stringify(LAB_CAROUSEL)) return { ...base, outcome: 'SKIP', why: `the clip is ${JSON.stringify(clip)}, not the lab's ${JSON.stringify(LAB_CAROUSEL)} the stroke was drawn for` };
    const index = state.offsets?.['carousel.index'];
    const offset = state.offsets?.carousel;
    if (index === undefined || offset === undefined) return { ...base, outcome: 'SKIP', why: 'the app wrote no carousel.index or offset' };
    const off = offset % clip.width;
    if (Math.min(off, clip.width - off) > CUT_TOLERANCE_PX) return { ...base, outcome: 'SKIP', why: `the resting offset ${offset} is no whole card (${clip.width}): still moving at the read` };
    if (carouselStrokes(state, launched).length === 0) return { ...base, outcome: 'SKIP', why: 'the pager took no stroke' };
    const nodes = snapshotNodes(snapshot ?? '');
    if (nodes === undefined) return { ...base, outcome: 'LOUD', cls: 'carousel-kind', why: `no snapshot: ${short(snapshot ?? '')}` };
    const c = nodes.find((n) => n.identifier === labId(cell, 'C'))?.rect;
    const where = c === undefined ? 'C absent' : `C at x ${c.x} w ${c.width}`;
    if (index === 1) {
      const atClip = c !== undefined && Math.abs(c.x - clip.x) <= CUT_TOLERANCE_PX && Math.abs(c.width - clip.width) <= CUT_TOLERANCE_PX;
      return atClip ? { ...base, outcome: 'ok', why: `at rest on C (index 1), the first read lists ${where}` } : { ...base, outcome: 'MISMATCH', cls: 'unsettled-read', why: `at rest on C (index 1), but the first read lists ${where}, not at the clip x ${clip.x} w ${clip.width}` };
    }
    const outside = c === undefined || (index === 0 ? c.x >= clip.x + clip.width - CUT_TOLERANCE_PX : c.x + c.width <= clip.x + CUT_TOLERANCE_PX);
    return outside ? { ...base, outcome: 'ok', why: `at rest on card ${index}, the first read lists ${where}` } : { ...base, outcome: 'MISMATCH', cls: 'unsettled-read', why: `at rest on card ${index}, but the first read lists ${where}, inside the clip` };
  };
}

export interface CarouselCase {
  id: string;
  cell: string;
  says: string;
  platforms: readonly ['android'];
  preDrag?: number;
  reads: CaseReads;
  skipFails?: true;
  calls: { tool: 'scroll_until' | 'swipe' | 'ui_snapshot'; args: Record<string, unknown> }[];
  judge: CarouselJudge;
}

const CAROUSEL_READS: CaseReads = { swipes: {}, late: false };
export const RECYCLER_FREE = 'carousel-recycler-free';
const LAZY_FREE = 'carousel-lazy-free';
const fullyC = (cell: string, direction: 'left' | 'right') => ({ tool: 'scroll_until' as const, args: { selector: `id:${labId(cell, 'C')}`, direction, fully: true } });
export const PRE_DRAG_PX = 440;
const snapStroke = (() => {
  const [from, to] = [onMidLine(LAB_CAROUSEL, 0.8), onMidLine(LAB_CAROUSEL, 0.2)];
  return { fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, durationMs: 300 };
})();

export const CAROUSEL_CASES: readonly CarouselCase[] = [
  {
    id: 'lv-d62-control',
    reads: CAROUSEL_READS,
    cell: RECYCLER_FREE,
    platforms: ['android'],
    preDrag: PRE_DRAG_PX,
    skipFails: true,
    says: 'D62/D68 control: after the 440-px pre-drag, fully: true left on the RecyclerView card: `unaimable` (hedged maxSwipes accepted, counted: ADR 0021 D68), never "fully visible" with C cut',
    calls: [fullyC(RECYCLER_FREE, 'left')],
    judge: judgeFully({ kinds: ['unaimable'], accepted: D68_SPREAD, cutBefore: true }),
  },
  {
    id: 'lv-d62-drop',
    cell: RECYCLER_FREE,
    platforms: ['android'],
    preDrag: PRE_DRAG_PX,
    reads: { swipes: { drop: [2] }, late: false },
    skipFails: true,
    says: "D62: the same with the call's second stroke (its first reveal) dropped, resolved as drawn: maxSwipes hedged (\"may still be cut\"), never \"fully visible\" with C cut",
    calls: [fullyC(RECYCLER_FREE, 'left')],
    judge: judgeFully({ kinds: ['maxSwipes-hedged'], cutBefore: true, dropped: 2 }),
  },
  {
    id: 'lv-d62-short',
    cell: RECYCLER_FREE,
    platforms: ['android'],
    preDrag: PRE_DRAG_PX,
    reads: { swipes: { drop: [2], shorten: { stroke: 1, px: 90 } }, late: false },
    skipFails: true,
    says: 'T11: the same with the probe sent 90 of its 142 px and the first reveal dropped: a cut proved by a short carry, then a held reveal: maxSwipes hedged or `unaimable`, never "fully visible" with C cut',
    calls: [fullyC(RECYCLER_FREE, 'left')],
    judge: judgeFully({ kinds: ['maxSwipes-hedged', 'unaimable'], cutBefore: true, dropped: 2, probeAtMost: 94 }),
  },
  {
    id: 'lv-d62-drop-two',
    cell: RECYCLER_FREE,
    platforms: ['android'],
    preDrag: PRE_DRAG_PX,
    reads: { swipes: { drop: [2, 3] }, betweenCalls: true, late: false },
    skipFails: true,
    says: 'T11: the first two reveals dropped: the hedge with C cut, never "fully visible"; the same call again moves C',
    calls: [fullyC(RECYCLER_FREE, 'left'), fullyC(RECYCLER_FREE, 'left')],
    judge: judgeDropTwo,
  },
  {
    id: 'lv-t12-drop-first',
    cell: RECYCLER_FREE,
    platforms: ['android'],
    preDrag: PRE_DRAG_PX,
    reads: { swipes: { drop: [1] }, late: false },
    skipFails: true,
    says: 'T12: the same with the call\'s first stroke (its first probe) dropped, resolved as drawn: the probe sent again, then maxSwipes hedged or `unaimable`, never "fully visible" with C cut',
    calls: [fullyC(RECYCLER_FREE, 'left')],
    judge: judgeFully({ kinds: ['maxSwipes-hedged', 'unaimable'], cutBefore: true, dropped: 1 }),
  },
  {
    id: 'lv-d68-launch',
    reads: CAROUSEL_READS,
    cell: RECYCLER_FREE,
    platforms: ['android'],
    says: 'D68: from a fresh launch, fully: true right on the RecyclerView card: `unaimable` (hedged maxSwipes accepted, counted), never "fully visible" with C cut',
    calls: [fullyC(RECYCLER_FREE, 'right')],
    judge: judgeFully({ kinds: ['unaimable'], accepted: D68_SPREAD }),
  },
  {
    id: 'lv-d59b-lazy',
    reads: CAROUSEL_READS,
    cell: LAZY_FREE,
    platforms: ['android'],
    says: "D59b/D59: from a fresh launch (C not in the tree), fully: true right on the LazyRow card: every stroke inside the carousel's band, which takes them; `unfit` with the inferred-axis clause",
    calls: [fullyC(LAZY_FREE, 'right')],
    judge: judgeFully({ kinds: ['unfit'], inferred: true, inBand: true }),
  },
  // The same call as lv-d68-launch on purpose: another sample for UNAIMABLE_LEGS.
  {
    id: 'lv-d59b-recycler',
    reads: CAROUSEL_READS,
    cell: RECYCLER_FREE,
    platforms: ['android'],
    says: "D59b/D68: the same on the RecyclerView card: every stroke inside the band, which takes them; `unaimable` (hedged maxSwipes accepted, counted)",
    calls: [fullyC(RECYCLER_FREE, 'right')],
    judge: judgeFully({ kinds: ['unaimable'], accepted: D68_SPREAD, inBand: true }),
  },
  {
    id: 'd52-e2',
    reads: CAROUSEL_READS,
    cell: 'carousel-in-list',
    platforms: ['android'],
    preDrag: PRE_DRAG_PX,
    says: 'D52 E2: after the 440-px pre-drag, fully: true left on carousel-in-list\'s card (a told axis): `unfit` within 3 swipes, no inferred-axis clause',
    calls: [fullyC('carousel-in-list', 'left')],
    judge: judgeFully({ kinds: ['unfit'], inferred: false, atMostSwipes: 3, cutBefore: true }),
  },
  ...(['carousel-lazy', 'carousel-recycler'] as const).map((cell) => ({
    id: `d37-snap-${cell.slice('carousel-'.length)}`,
    reads: CAROUSEL_READS,
    cell,
    platforms: ['android'] as const,
    says: `D37: one 300-ms stroke forward on the snapping ${cell === 'carousel-lazy' ? 'LazyRow' : 'RecyclerView'} pager, then ui_snapshot C: the first read lists C where the pager comes to rest (carousel.index)`,
    calls: [
      { tool: 'swipe' as const, args: snapStroke },
      { tool: 'ui_snapshot' as const, args: { filter: labSelector(cell, 'C') } },
    ],
    judge: judgeSettledRead(cell),
  })),
];

export const UNAIMABLE_LEGS: readonly string[] = ['lv-d62-control', 'lv-d68-launch', 'lv-d59b-recycler'];

/** At HEDGED_RATE a leg, all three hedged by chance is 0.3³, about 2.7 %. */
export const CEILING_MIN_LEGS = 3;

export interface CeilingResult {
  c: { id: string };
  verdict: Pick<LiveVerdict, 'outcome' | 'cls' | 'accepted'>;
}

const percent = (p: number) => `${Number((p * 100).toPrecision(2))} %`;

export function hedgedCeiling(results: readonly CeilingResult[], ofThisCheckout: boolean): { lines: string[]; fails: boolean; loud: boolean; hedged: number; judged: number } {
  const legs = results.filter((r) => UNAIMABLE_LEGS.includes(r.c.id));
  const judgedLegs = legs.filter((r) => isJudged(r.verdict));
  const hedged = judgedLegs.filter((r) => r.verdict.accepted?.id === D68_SPREAD.id).length;
  const judged = judgedLegs.length;
  const said = (line: string, more: { fails?: true; loud?: true } = {}) => ({ lines: [line], fails: more.fails === true, loud: more.loud === true, hedged, judged });
  const count = `hedged ${hedged} of ${judged} judged unaimable leg(s)`;
  if (legs.length === 0) return { lines: [], fails: false, loud: false, hedged, judged };
  if (!ofThisCheckout) return said(`Hedged ceiling: ${count} — a --side run, a calibration: not held`);
  if (judged < CEILING_MIN_LEGS) return said(`LOUD (hedged ceiling): ${count} — fewer than ${CEILING_MIN_LEGS} judged, the ceiling unjudged (no pass claimed)`, { loud: true });
  if (hedged === judged) {
    return said(
      `MISMATCH (hedged ceiling): ${count} — ADR 0021's D68 amendment measured the hedged bound on ~3 in 10 (batch-10 runs 0, 5, 6), ` +
        `and all ${judged} hedged by chance is about ${percent(HEDGED_RATE ** judged)} (the 3 planned runs (9 legs) make chance negligible): D68's unaimable stop looks reverted — the run fails`,
      { fails: true },
    );
  }
  return said(`Hedged ceiling: ${count} — within ADR 0021's measured ~3 in 10`);
}
