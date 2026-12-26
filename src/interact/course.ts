import type { ClippedSide, Rect } from '../adapters/types.js';
import { drawOrderFound } from '../ui-tree/cover.js';
import { axisOfEdge, distanceInside, rectIntersection, type Edge } from '../ui-tree/geometry.js';
import { type QuotedNode } from '../ui-tree/node-words.js';
import { SIDES } from '../ui-tree/sides.js';
import type { Judged, Since } from './scroll-read.js';
import { axisOf, OPPOSITE, TOUCH_SLOP, type Direction } from './swipe.js';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** The one turn at a proven end of the content: docs/adr/0021. Provable on WDA's trees only. */
export interface EndTurn extends EndProof {
  /** The way the strokes went after the turn: the opposite of `way`. */
  to: Direction;
  /** Swipes sent before the turn. */
  after: number;
}

export interface EndProof {
  /** The way the strokes went, where the content is exhausted. */
  way: Direction;
  scrollView: QuotedNode;
  /** How many of the last strokes moved nothing. */
  unmoved: number;
}

export interface PastSide {
  side: Edge;
  clippedOut: boolean;
}

/** A quarter stroke: short, so the probe cannot carry the row out of its container. */
const PROBE_REACH = 0.25;

/** `room`: px the content may move before the match's uncut edge leaves the container. */
export interface Revealing {
  readonly room: number;
}

/**
 * Half the room: a stroke was measured to carry the content up to 1.25x its travel, and the uncut edge must stay
 * inside.
 */
const REVEAL_ROOM_FRACTION = 0.5;

/**
 * Of the screen's long side. A probe toward a top edge at the top of a list is a pull-to-refresh, which starts at 128
 * dp (SwipeRefreshLayout) or 160 dp (Compose); 0.08 of a 1400-dp tablet is 112 dp.
 */
const PROBE_MAX_TRAVEL_FRACTION = 0.08;

/** `far`: the edge a scroll moves content out through; `near`: the one it comes in by. */
const FAR_EDGE: Readonly<Record<Direction, { readonly far: Edge; readonly near: Edge }>> = {
  down: { far: 'top', near: 'bottom' },
  up: { far: 'bottom', near: 'top' },
  right: { far: 'left', near: 'right' },
  left: { far: 'right', near: 'left' },
};

/** Not when past both edges: turning back could not help a target taller than the frame. */
function beyondFarEdge(rect: Rect, direction: Direction, frame: Rect): boolean {
  const past = (edge: Edge): boolean => distanceInside(rect, frame, edge) < 0;
  const { far, near } = FAR_EDGE[direction];
  return past(far) && !past(near);
}

/** A node clipped out, or cut to a sliver, has its rect clamped inside the frame, so its marks are asked too. */
function beyondFarEdgeIn(found: FarFacts, direction: Direction, frames: readonly Rect[]): boolean {
  const { far } = FAR_EDGE[direction];
  const cut = (f: Rect): Rect => (found.drawn === undefined ? f : (rectIntersection(f, found.drawn) ?? f));
  return found.clippedOut === far || found.slicedAt === far || frames.every((f) => beyondFarEdge(found.rect, direction, cut(f)));
}

interface FarFacts {
  readonly rect: Rect;
  readonly clippedOut?: ClippedSide;
  readonly slicedAt?: Edge;
  readonly drawn?: Rect;
  readonly listedWhereItLies?: true;
}

const farFacts = ({ node, standing: { facts } }: Judged): FarFacts => ({
  rect: { ...node.rect },
  ...(node.clippedOut !== undefined && { clippedOut: node.clippedOut }),
  // A container's cut only: the rest of a node cut by one drawn after it lies under that node, not past the far edge.
  ...(facts.sliver !== undefined && facts.sliver.by === undefined && { slicedAt: facts.sliver.edge }),
  ...(facts.drawn !== undefined && { drawn: { ...facts.drawn } }),
  ...(facts.listedWhereItLies === true && { listedWhereItLies: true as const }),
});

/**
 * Only a cover in the frame's far half: a row coming in under a bottom bar has the bar over its far edge too, and must
 * not be turned away from it.
 */
function overFarSide(rect: Rect, direction: Direction, cover: Rect, frame: Rect): boolean {
  const over: Record<Edge, boolean> = {
    top: cover.y <= rect.y,
    bottom: cover.y + cover.height >= rect.y + rect.height,
    left: cover.x <= rect.x,
    right: cover.x + cover.width >= rect.x + rect.width,
  };
  // Twice the centre against twice the middle: no rounding at the boundary.
  const vertical = 2 * cover.y + cover.height - (2 * frame.y + frame.height);
  const sideways = 2 * cover.x + cover.width - (2 * frame.x + frame.width);
  const inHalfOf: Record<Edge, boolean> = { top: vertical < 0, bottom: vertical > 0, left: sideways < 0, right: sideways > 0 };
  const { far, near } = FAR_EDGE[direction];
  return inHalfOf[far] && ((over[far] && !over[near]) || showsOnlyPast(rect, far, cover, frame));
}

/**
 * What shows of the target lies only between the frame's far edge and the cover: strokes would push it further under.
 */
function showsOnlyPast(rect: Rect, far: Edge, cover: Rect, frame: Rect): boolean {
  const inFrame = rectIntersection(rect, frame);
  if (inFrame === undefined) return false;
  const vertical = axisOfEdge(far) === 'vertical';
  const [lo, hi] = vertical ? [inFrame.y, inFrame.y + inFrame.height] : [inFrame.x, inFrame.x + inFrame.width];
  const [from, to] = vertical ? [cover.y, cover.y + cover.height] : [cover.x, cover.x + cover.width];
  const across = vertical
    ? cover.x <= inFrame.x && cover.x + cover.width >= inFrame.x + inFrame.width
    : cover.y <= inFrame.y && cover.y + cover.height >= inFrame.y + inFrame.height;
  return across && (far === 'top' || far === 'left' ? lo < from && hi > from && hi <= to : hi > to && lo < to && lo >= from);
}

/** `needs`: px from the target's centre to its window's middle; `slack`: px it may travel while whole in the window. */
export interface StillNeeds {
  readonly needs: number;
  readonly slack: number;
  /** What to plan with while no carry was measured; absent: WDA's fling. */
  readonly unmeasured?: { readonly carry: number; readonly minDrag: number };
}

/**
 * Only on a tree that lists an off-screen row where it lies (WDA's): Android's rects are cut to the container and idb's
 * list is flat.
 */
function stillNeeds(found: FarFacts & { frames: readonly Rect[] }, toward: Direction): StillNeeds | undefined {
  if (found.drawn === undefined || found.listedWhereItLies !== true) return undefined;
  const window = found.frames.reduce<Rect | undefined>((w, f) => (w === undefined ? undefined : rectIntersection(w, f)), found.drawn);
  if (window === undefined) return undefined;
  const { rect } = found;
  const vertical = axisOf(toward) === 'vertical';
  const [lo, len, wLo, wLen] = vertical ? [rect.y, rect.height, window.y, window.height] : [rect.x, rect.width, window.x, window.width];
  const forward = toward === 'down' || toward === 'right';
  const past = forward ? lo + len > wLo + wLen : lo < wLo;
  const needs = (forward ? 1 : -1) * (lo + len / 2 - (wLo + wLen / 2));
  return !past || needs <= 0 ? undefined : { needs, slack: Math.max(0, wLen - len) };
}

/** Px of content per px of an Android drag, the most measured (0.69-1.11): a stroke planned on it lands short. */
export const CUT_EDGE_CARRY = 1.11;

/** Still a drag, never a tap. */
export const CUT_EDGE_MIN_DRAG = 2 * TOUCH_SLOP;

/** So that even the shortest stroke cannot push the known side past the frame's far edge. */
export const UNKNOWN_CENTRE_MIN_GAP = Math.ceil(CUT_EDGE_MIN_DRAG * CUT_EDGE_CARRY);

/**
 * The source cut the target's incoming side at the screen's edge, so its centre is unknown: the stroke may carry its
 * known far side up to the frame's far edge and no further. docs/adr/0021
 */
export function unknownCentreNeeds({ node, standing: { facts } }: Pick<Judged, 'node' | 'standing'>, toward: Direction): StillNeeds | undefined {
  const { far, near } = FAR_EDGE[toward];
  if (facts.unknownPast === undefined || !facts.unknownPast.includes(near)) return undefined;
  const gap = distanceInside(node.rect, facts.screen, far);
  return gap < UNKNOWN_CENTRE_MIN_GAP ? undefined : { needs: gap, slack: 0, unmeasured: { carry: CUT_EDGE_CARRY, minDrag: CUT_EDGE_MIN_DRAG } };
}

declare const opaque: unique symbol;

export interface Course {
  readonly [opaque]: 'course';
}

interface Memory {
  readonly direction: Direction;
  readonly endTurn: EndTurn | undefined;
  /** A later read beyond the far edge then means a fling carried it across. */
  readonly seenShort: boolean;
  /** The next stroke turns. Kept across a read that failed. */
  readonly carriedPast: boolean;
  /**
   * Where the last read that found the target found it wholly beyond the far edge. Kept across reads that do not find
   * it.
   */
  readonly lastPast: PastSide | undefined;
  readonly lastFound: (FarFacts & { frames: readonly Rect[] }) | undefined;
  /**
   * The content's motion took the target out of the tree: the strokes go this way until a read finds it. Not cleared by
   * a read without it.
   */
  readonly dropped: Direction | undefined;
  /**
   * The direction the target was stuck in when one stroke back was drawn. Set once, never cleared; `backPending` until
   * a read after that stroke answers it.
   */
  readonly stuckOn: Direction | undefined;
  readonly backPending: boolean;
  /** A probe's direction is not among them. */
  readonly strokedToward: readonly Direction[];
  /** Set by the end turn too, with no stroke sent, so the stroke after it is no turn and keeps its reach. */
  readonly lastStroke: Direction;
  /** A probe included. */
  readonly lastSent: Direction | undefined;
  readonly turns: number;
  readonly strokesSent: number;
}

const open = (course: Course): Memory => course as unknown as Memory;
const close = (m: Memory): Course => m as unknown as Course;

/** The caller's direction until the end turn, its opposite after. */
const courseOf = (m: Memory): Direction => m.endTurn?.to ?? m.direction;

export function startCourse(direction: Direction): Course {
  return close({
    direction,
    endTurn: undefined,
    seenShort: false,
    carriedPast: false,
    lastPast: undefined,
    lastFound: undefined,
    dropped: undefined,
    stuckOn: undefined,
    backPending: false,
    strokedToward: [],
    lastStroke: direction,
    lastSent: undefined,
    turns: 0,
    strokesSent: 0,
  });
}

export interface Sighting {
  readonly since: Since;
  readonly judged: Judged | undefined;
  readonly frames: readonly Rect[];
  /** Uncut at the navigation band, so a target then pushed wholly into the band was seen short and is turned back. */
  readonly uncutFrames: readonly Rect[];
  readonly heldBackAt?: Edge;
}

/**
 * Call it on every read that read, a stop's included: a target seen short only at a stop the confirming read then lost
 * must still turn the next stroke.
 */
export function seeTarget(course: Course, { since, judged, frames, uncutFrames, heldBackAt }: Sighting): { course: Course; answersBack: boolean } {
  const m: Mutable<Memory> = { ...open(course), carriedPast: false };
  // A lazy list drops a row once it leaves, and Android cuts its bounds to the list, so no read ever finds it beyond
  // the far edge: it can only have left the way the content moved.
  if (judged === undefined && since !== 'start' && m.lastFound !== undefined && m.lastSent !== undefined) {
    if (!beyondFarEdgeIn(m.lastFound, m.lastSent, m.lastFound.frames)) m.dropped = OPPOSITE[m.lastSent];
  }
  m.lastFound = judged === undefined ? undefined : { ...farFacts(judged), frames };
  if (judged !== undefined) {
    const farRead = farFacts(judged);
    m.dropped = undefined;
    const way = courseOf(m);
    const beyond = beyondFarEdgeIn(farRead, way, frames);
    const { far } = FAR_EDGE[way];
    m.lastPast = beyond ? { side: far, clippedOut: judged.node.clippedOut === far } : undefined;
    // In the frame at the far edge, or under a cover there, it turns at once even when no read saw it short: at the end
    // of the content no stroke would ever carry it past.
    const overFar = (cover: Rect) => frames.every((f) => overFarSide(judged.node.rect, way, cover, f));
    // Not an overlaid cover: it lies over a target in no scroll view.
    const { facts } = judged.standing;
    const atFarEdge = facts.visible > 0 && (beyond || heldBackAt === far || facts.covers.some((c) => drawOrderFound(c) && overFar(c.reach)));
    m.carriedPast = (beyond && m.seenShort) || atFarEdge;
    if (!beyondFarEdgeIn(farRead, way, uncutFrames)) m.seenShort = true;
  }
  // Only a read after the stroke was SENT answers it: it may still be held for a confirming read.
  const answersBack = since === 'stroke' && m.backPending;
  if (answersBack) m.backPending = false;
  return { course: close(m), answersBack };
}

export interface NextStroke {
  readonly toward: Direction;
  /** 1 until the first turn, halved by each. */
  readonly reach: number;
  readonly turn: boolean;
  readonly still?: StillNeeds;
}

/**
 * The reach is halved by each turn and never restored: a full stroke just carried the target past, and drawing it again
 * would oscillate.
 */
export function nextStroke(course: Course): NextStroke {
  const m = open(course);
  const back = m.backPending && m.stuckOn !== undefined ? OPPOSITE[m.stuckOn] : undefined;
  const toward = m.dropped ?? back ?? (m.carriedPast ? OPPOSITE[courseOf(m)] : courseOf(m));
  // The first stroke is a turn too when drawn back from a target at the far edge, but not when a probe dropped the
  // target: no course stroke went the other way.
  const turn = toward !== m.lastStroke && (m.strokesSent > 0 || m.dropped === undefined);
  const still = m.lastFound === undefined ? undefined : stillNeeds(m.lastFound, toward);
  return { toward, reach: 0.5 ** (turn ? m.turns + 1 : m.turns), turn, ...(still !== undefined && { still }) };
}

export function sent(course: Course, { toward, turn }: Pick<NextStroke, 'toward' | 'turn'>): Course {
  const m = open(course);
  return close({
    ...m,
    turns: turn ? m.turns + 1 : m.turns,
    strokedToward: m.strokedToward.includes(toward) ? m.strokedToward : [...m.strokedToward, toward],
    strokesSent: m.strokesSent + 1,
    lastStroke: toward,
    lastSent: toward,
  });
}

/**
 * Toward the edge, never the caller's way, which could push the row further out. A reveal keeps the cap at a top or
 * left edge only, where a pull may refresh.
 */
export function probeOf(edge: Edge, screen: Rect, revealing?: Revealing): { toward: Direction; reach: number; maxTravel: number } {
  const cap = Math.floor(PROBE_MAX_TRAVEL_FRACTION * Math.max(screen.width, screen.height));
  const toward = SIDES[edge].reveals;
  if (revealing === undefined) return { toward, reach: PROBE_REACH, maxTravel: cap };
  const half = Math.floor(REVEAL_ROOM_FRACTION * revealing.room);
  return { toward, reach: 1, maxTravel: edge === 'top' || edge === 'left' ? Math.min(half, cap) : half };
}

/** Not a step of the course: a probe is no turn and halves no reach. */
export function probeSent(course: Course, toward: Direction): Course {
  return close({ ...open(course), lastSent: toward });
}

export function stuckTurn(
  course: Course,
  { stuck, backUnmoved, outward }: { stuck: boolean; backUnmoved: boolean; outward: (on: Direction) => boolean },
): { on: Direction; otherWay: 'unmoved' | 'outward' | 'stroked' | 'untried' } | undefined {
  const m = open(course);
  const on = backUnmoved ? m.stuckOn : stuck ? m.lastStroke : undefined;
  if (on === undefined) return undefined;
  return { on, otherWay: backUnmoved ? 'unmoved' : outward(on) ? 'outward' : m.strokedToward.includes(OPPOSITE[on]) ? 'stroked' : 'untried' };
}

export function turnBack(course: Course, on: Direction): Course {
  return close({ ...open(course), stuckOn: on, backPending: true });
}

/** `lastStroke` becomes the new course, so the next stroke is no turn and keeps its full reach. */
export function turnAtEnd(course: Course, { target, view, proof, after }: { target: Rect; view: Rect; proof: Omit<EndProof, 'way'>; after: number }): Course | undefined {
  const m = open(course);
  if (m.endTurn !== undefined || !beyondFarEdge(target, courseOf(m), view)) return undefined;
  const from = courseOf(m);
  return close({
    ...m,
    endTurn: { way: from, ...proof, to: OPPOSITE[from], after },
    lastStroke: OPPOSITE[from],
    seenShort: true,
    carriedPast: false,
    lastPast: undefined,
  });
}

export const lastSent = (course: Course): Direction | undefined => open(course).lastSent;

/** `past` only while no stroke was drawn toward revealing it. */
export function courseFacts(course: Course): { turns: number; lastStroke: Direction; far: Edge; past: PastSide | undefined; endTurn: EndTurn | undefined } {
  const m = open(course);
  const past = m.lastPast !== undefined && !m.strokedToward.includes(SIDES[m.lastPast.side].reveals) ? m.lastPast : undefined;
  return { turns: m.turns, lastStroke: m.lastStroke, far: FAR_EDGE[courseOf(m)].far, past, endTurn: m.endTurn };
}
