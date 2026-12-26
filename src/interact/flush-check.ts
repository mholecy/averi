import type { Rect, Stroke } from '../adapters/types.js';
import { axisOfEdge, EDGES, flushEdges, sameRectWithinPixel, type Edge } from '../ui-tree/geometry.js';
import { quoted, type QuotedNode } from '../ui-tree/node-words.js';
import type { PinnedEdge } from '../ui-tree/later-edges.js';
import { aimFloor, type Overshoot, type StrokeCarry } from './aim-floor.js';
import { probeOf } from './course.js';
import { strokeLine, type AppliedKeyboard, type Judged, type TreeFacts } from './scroll-read.js';
import { planProbe, type PlannedStroke, type StrokeMemory, type StrokeToSend } from './stroke-plan.js';
import { axisOf, strokeLength, TOUCH_SLOP, type Direction } from './swipe.js';

/**
 * Android cuts a node's bounds at its clipping container, so a match flush with that edge may be cut there and the tree
 * cannot say. One short stroke toward revealing the edge asks the device (ADR 0013).
 */

export type Flush =
  | (FlushPlace & ({ checked: true } | { checked: false; why: 'budget' | 'room' | 'axis' | 'tap' } | { checked: false; why: 'held'; revealed: number }))
  | { edges: readonly [Edge, Edge]; container: Rect; pinned?: QuotedNode; checked: false; why: 'fills' };

export interface FlushPlace {
  edge: Edge;
  container: Rect;
  pinned?: QuotedNode;
}

export interface FlushCut extends FlushPlace {
  of: 'flushCut';
  judged: Judged;
  revealed: number;
  why: 'budget' | 'room' | 'axis' | 'tap';
}

export interface FlushAim extends FlushPlace {
  of: 'flushAim';
  judged: Judged;
  revealed: number;
  overshoot: Overshoot;
}

interface ProvenCut {
  readonly edge: Edge;
  readonly container: Rect;
  readonly revealed: number;
  /** A reveal held on this proof and was sent again: the next that holds ends the call. */
  readonly doubted: boolean;
}

/**
 * A stroke the app did not take leaves the tree as content that ended does, so one hold proves nothing. Not tunable:
 * `Memory.heldFirst` is one slot.
 */
export const CHECKED_AFTER_HOLDS = 2;

declare const opaque: unique symbol;

export interface FlushCheck {
  readonly [opaque]: 'flush-check';
}

interface SentProbe {
  readonly rect: Rect;
  readonly edge: Edge;
}

interface Memory {
  readonly probe: SentProbe | undefined;
  readonly proven: ProvenCut | undefined;
  readonly direction: Direction;
  readonly measured: readonly MeasuredStroke[];
  readonly heldFirst: SentProbe | undefined;
}

interface MeasuredStroke extends StrokeCarry {
  readonly edge: Edge;
  readonly container: Rect;
}

const open = (check: FlushCheck): Memory => check as unknown as Memory;
const close = (m: Memory): FlushCheck => m as unknown as FlushCheck;

export function startFlush(direction: Direction): FlushCheck {
  return close({ probe: undefined, proven: undefined, direction, measured: [], heldFirst: undefined });
}

export const probing = (check: FlushCheck): boolean => open(check).probe !== undefined;

export interface FlushStop {
  readonly judged: Judged;
  readonly facts: TreeFacts;
  readonly drawn: Stroke | undefined;
  readonly means: ProbeMeans;
}

export interface ProbeMeans {
  readonly screen: Rect;
  readonly gesture: Rect | undefined;
  readonly gestureTop?: number;
  readonly usable?: Rect;
  readonly strokes: StrokeMemory;
  readonly cover: AppliedKeyboard | undefined;
  readonly offered: AppliedKeyboard | undefined;
  readonly corroborated: boolean | undefined;
  readonly budget: boolean;
}

export type FlushVerdict =
  | { readonly of: 'none' }
  | { readonly of: 'flush'; readonly flush: Flush }
  | { readonly of: 'cut'; readonly cut: FlushCut }
  | { readonly of: 'aim'; readonly aim: FlushAim }
  | { readonly of: 'witness' }
  | { readonly of: 'probe'; readonly toward: Direction; readonly stroke: PlannedStroke; readonly memory: StrokeMemory; readonly check: FlushCheck };

export interface FlushSeen {
  readonly check: FlushCheck;
  readonly settles: boolean;
  readonly waits: boolean;
  readonly verdict: FlushVerdict;
}

export function seeFlush(check: FlushCheck, stop: FlushStop | undefined): FlushSeen {
  const m = open(check);
  if (stop === undefined) return { check: close({ ...m, probe: undefined }), settles: false, waits: true, verdict: { of: 'none' } };
  const probed = m.probe;
  const rect = stop.judged.node.rect;
  const held = probed !== undefined && sameRectWithinPixel(probed.rect, rect);
  // Drawn shorter than twice the slop it may have been a tap, which moves nothing whatever lies beyond the edge.
  const stroked = held && stop.drawn !== undefined && strokeLength(stop.drawn) >= 2 * TOUCH_SLOP;
  const at = flushOf(stop.judged, stop.facts, m.direction);
  const fresh = probed !== undefined && !held ? revealedBy(probed, rect, at) : undefined;
  const proof = fresh ?? stillProven(m.proven, at);
  const doubted = stroked && proof !== undefined && !proof.doubted;
  const proven = doubted ? { ...proof, doubted: true } : proof;
  const doubtedFirst = stroked && proof === undefined && !heldBefore(m.heldFirst, probed);
  const measured = fresh !== undefined && stop.drawn !== undefined ? [...m.measured, { drawn: strokeLength(stop.drawn), moved: fresh.revealed, edge: fresh.edge, container: fresh.container }] : m.measured;
  const after: Memory = { ...m, probe: undefined, proven, measured, heldFirst: doubtedFirst ? probed : held ? m.heldFirst : undefined };
  const came: Came = !held ? 'moved' : !stroked ? 'tap' : doubted || doubtedFirst ? 'doubted' : 'held';
  return { check: close(after), settles: held, waits: proven === undefined, verdict: verdictOf(after, stop, at, came) };
}

type Came = 'moved' | 'held' | 'tap' | 'doubted';

function heldBefore(first: SentProbe | undefined, probed: SentProbe | undefined): boolean {
  return first !== undefined && probed !== undefined && first.edge === probed.edge && sameRectWithinPixel(first.rect, probed.rect);
}

interface FlushEdge {
  readonly edge: Edge;
  readonly pinned?: QuotedNode;
}

type Flushed = (FlushEdge & { at: number }) | { fills: readonly [Edge, Edge]; pinned?: QuotedNode } | undefined;

interface FlushAt {
  readonly chain: readonly Rect[];
  readonly flushed: Flushed;
}

/** A match that fills its nearest container is reported, never probed: one stroke cannot tell which side is cut. */
function flushWith(rect: Rect, chain: readonly Rect[], pinned: readonly PinnedEdge[], direction: Direction): Flushed {
  const axis = axisOf(direction);
  const edgesAt = (at: number): FlushEdge[] => {
    const own: FlushEdge[] = flushEdges(rect, chain[at], axis).map((edge) => ({ edge }));
    if (at !== 0) return own;
    const under = pinned.filter((p) => axisOfEdge(p.edge) === axis && !own.some((o) => o.edge === p.edge)).map((p) => ({ edge: p.edge, pinned: quoted(p.by) }));
    return [...own, ...under].sort((a, b) => EDGES.indexOf(a.edge) - EDGES.indexOf(b.edge));
  };
  for (const at of chain.keys()) {
    const edges = edgesAt(at);
    if (edges.length === 1) return { ...edges[0], at };
  }
  const nearest = chain.length === 0 ? [] : edgesAt(0);
  if (nearest.length !== 2) return undefined;
  const under = nearest.find((e) => e.pinned !== undefined)?.pinned;
  return { fills: [nearest[0].edge, nearest[1].edge], ...(under !== undefined && { pinned: under }) };
}

function flushOf(best: Judged, facts: TreeFacts, direction: Direction): FlushAt {
  const chain = facts.scene.clips.cutChain(best.node);
  return { chain, flushed: flushWith(best.node.rect, chain, facts.scene.pinnedEdges(best.node), direction) };
}

/** Growth alone proves no cut (the container may have grown): the uncut edge must have moved by as much. */
function revealedBy(probed: SentProbe, now: Rect, { chain, flushed }: FlushAt): ProvenCut | undefined {
  if (flushed === undefined || 'fills' in flushed || flushed.edge !== probed.edge) return undefined;
  const was = probed.rect;
  const grown = axisOfEdge(probed.edge) === 'vertical' ? now.height - was.height : now.width - was.width;
  const uncutMoved = uncutToward(now, probed.edge) - uncutToward(was, probed.edge);
  return grown > 1 && Math.abs(uncutMoved - grown) <= 1 ? { edge: probed.edge, container: chain[flushed.at], revealed: grown, doubted: false } : undefined;
}

function stillProven(cut: ProvenCut | undefined, { chain, flushed }: FlushAt): ProvenCut | undefined {
  if (cut === undefined || flushed === undefined || 'fills' in flushed) return undefined;
  return flushed.edge === cut.edge && sameRectWithinPixel(chain[flushed.at], cut.container) ? cut : undefined;
}

/** px the content may move toward revealing `edge` before the opposite edge leaves the container. */
const roomPast = (rect: Rect, container: Rect, edge: Edge): number => uncutToward(container, edge) - uncutToward(rect, edge);

function uncutToward(rect: Rect, edge: Edge): number {
  switch (edge) {
    case 'bottom':
      return -rect.y;
    case 'top':
      return rect.y + rect.height;
    case 'right':
      return -rect.x;
    case 'left':
      return rect.x + rect.width;
  }
}

function verdictOf(after: Memory, { judged, facts, means }: FlushStop, { chain, flushed }: FlushAt, came: Came): FlushVerdict {
  if (flushed === undefined) return { of: 'none' };
  const { proven } = after;
  if ('fills' in flushed) return { of: 'flush', flush: { edges: flushed.fills, container: chain[0], ...(flushed.pinned !== undefined && { pinned: flushed.pinned }), checked: false, why: 'fills' } };
  const { edge, at } = flushed;
  const container = chain[at];
  const where = { edge, container, ...(flushed.pinned !== undefined && { pinned: flushed.pinned }) };
  const unchecked = (why: 'budget' | 'room' | 'axis' | 'tap'): FlushVerdict =>
    proven === undefined ? { of: 'flush', flush: { ...where, checked: false, why } } : { of: 'cut', cut: { of: 'flushCut', judged, ...where, revealed: proven.revealed, why } };
  if (came === 'held') return { of: 'flush', flush: proven === undefined ? { ...where, checked: true } : { ...where, checked: false, why: 'held', revealed: proven.revealed } };
  if (came === 'tap') return unchecked('tap');
  const revealing = proven === undefined ? undefined : { room: roomPast(judged.node.rect, container, edge) };
  const way = probeOf(edge, means.screen, revealing);
  const scrollViews = chain.slice(at);
  // First as if no keyboard were up: with no room even then, no witness is asked.
  const probeOver = (keyboardTop: number | undefined) => planProbe(means.strokes, { ...way, gesture: means.gesture, facts, scrollViews, keyboardTop, gestureTop: means.gestureTop, usable: means.usable });
  const keyboardless = probeOver(undefined);
  if (keyboardless.of === 'refuse') return unchecked(keyboardless.why);
  // With less room left than such a stroke carried the match before, another would push its other side out (ADR 0013,
  // D68).
  const aimed = (planned: StrokeToSend): FlushVerdict | undefined => {
    if (proven === undefined) return undefined;
    const strokes = after.measured.filter((c) => c.edge === edge && sameRectWithinPixel(c.container, container));
    const overshoot = aimFloor({ room: roomPast(judged.node.rect, container, edge), next: strokeLength(planned.stroke.points), strokes });
    return overshoot === undefined ? undefined : { of: 'aim', aim: { of: 'flushAim', judged, ...where, revealed: proven.revealed, overshoot } };
  };
  if (!means.budget) {
    const known = means.cover ?? (means.corroborated === true ? means.offered : undefined);
    const atBound = probeOver(strokeLine(known, facts)?.y);
    return (atBound.of === 'send' ? aimed(atBound) : undefined) ?? unchecked('budget');
  }
  // A keyboard nobody asked about yet is asked about now: the probe may touch down under its band.
  let probeCover = means.cover;
  if (probeCover === undefined && means.offered !== undefined) {
    if (means.corroborated === undefined) return { of: 'witness' };
    if (means.corroborated) probeCover = means.offered;
  }
  const planned = probeOver(strokeLine(probeCover, facts)?.y);
  if (planned.of === 'refuse') return unchecked(planned.why);
  const stop = aimed(planned);
  if (stop !== undefined) return stop;
  return { of: 'probe', toward: way.toward, stroke: planned.stroke, memory: planned.memory, check: close({ ...after, probe: { rect: { ...judged.node.rect }, edge } }) };
}
