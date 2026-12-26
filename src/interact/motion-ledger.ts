import type { Rect, ScrollAxis, Stroke, UiNode } from '../adapters/types.js';
import { sameRectWithinPixel, sameSizeWithinPixel } from '../ui-tree/geometry.js';
import { isUntold } from '../ui-tree/scroll-clips.js';
import { listedOnce, nodeIdentity, sameTreeWithinPixel } from '../ui-tree/screen-identity.js';
import { carriedUnder, goesOver, NO_REGION, seeRegion, type CarriedUnder, type MotionShown, type RegionMemory } from './motion-shown.js';
import { FIT_ROOM_PX, SPAN, type Since, type TreeFacts } from './scroll-read.js';
import { sameStroke, type Direction } from './swipe.js';

export type { CarriedUnder, MotionShown } from './motion-shown.js';

/** Each question here keeps its own test of "the same node": unifying them changes behaviour. */

/**
 * Strokes over blank content, which dumps the same tree at every offset: whether they moved it is unknown.
 * docs/bugs/2026-10-16-lab-android-scroll-until-reads-a-list-moving-through-blank-content-as-exhausted.md
 */
export interface UnseenStrokes {
  readonly strokes: number;
  readonly within: Rect;
  readonly toward: Direction;
}

export interface LedgerRead {
  readonly since: Since;
  readonly found: readonly UiNode[];
  readonly judged: UiNode | undefined;
  readonly facts: Pick<TreeFacts, 'scene' | 'tree' | 'fingerprint' | 'loading'>;
  readonly gesture?: Rect;
  readonly blank?: { readonly within: Rect; readonly toward: Direction };
  /** Only after a stroke of the course, on a tree that lists the target where it lies (`listedWhereItLies`). */
  readonly carryToward?: Direction;
  readonly strokes?: StrokePhysics;
}

/**
 * `fling` (iOS): a stroke into a list's end rubber-bands back, and a resting list's frames round a point either way.
 * `drag` (Android): neither, so its unmoved test is exact.
 */
export type StrokePhysics = 'fling' | 'drag';

export interface Streaks {
  readonly judged: number;
  readonly all: number;
  readonly tree: number;
}

export interface CardMove {
  readonly drawn: Stroke;
  readonly along: ScrollAxis;
}

/** By position: a size change alone is no move. */
export function cardMoved(before: Rect, after: Rect): ScrollAxis | undefined {
  const shifted = (axis: ScrollAxis): boolean => Math.abs(after[SPAN[axis].at] - before[SPAN[axis].at]) > FIT_ROOM_PX;
  const x = shifted('horizontal');
  if (x === shifted('vertical')) return undefined;
  return x ? 'horizontal' : 'vertical';
}

export interface Moved {
  readonly unmoved: { readonly judged: boolean; readonly all: boolean; readonly tree: boolean };
  readonly streaks: Streaks;
  readonly slowing: boolean;
  readonly carry: { readonly moved: number; readonly drawn: Stroke } | undefined;
  /**
   * The read may lie inside the bounce at a list's end, so nothing is counted on it.
   * docs/bugs/2026-10-12-ios-scroll-until-never-reads-a-bouncing-list-end-as-exhausted.md
   */
  readonly rebounding: boolean;
  readonly strokeRead: boolean;
}

declare const opaque: unique symbol;

export interface MotionLedger {
  readonly [opaque]: 'motion-ledger';
}

interface Memory {
  readonly rects: readonly Rect[] | undefined;
  readonly judged: { readonly rect: Rect; readonly identity: string } | undefined;
  readonly fingerprint: string | undefined;
  readonly tree: UiNode | undefined;
  readonly rebound: { readonly tree: UiNode; readonly fingerprint: string; readonly rects: readonly Rect[] | undefined } | undefined;
  readonly streaks: Streaks;
  readonly streakDrawn: Stroke | undefined;
  readonly lastDrawn: Stroke | undefined;
  readonly lastMotion: number | undefined;
  readonly treeMoved: boolean;
  readonly unseen: UnseenStrokes | undefined;
  readonly region: RegionMemory;
  readonly moves: readonly CardMove[];
}

const open = (l: MotionLedger): Memory => l as unknown as Memory;
const close = (m: Memory): MotionLedger => m as unknown as MotionLedger;

export function startLedger(): MotionLedger {
  return close({
    rects: undefined,
    judged: undefined,
    fingerprint: undefined,
    tree: undefined,
    rebound: undefined,
    streaks: { judged: 0, all: 0, tree: 0 },
    streakDrawn: undefined,
    lastDrawn: undefined,
    lastMotion: undefined,
    treeMoved: false,
    unseen: undefined,
    region: NO_REGION,
    moves: [],
  });
}

export function seeMotion(ledger: MotionLedger, { drawn, read }: { readonly drawn: Stroke | undefined; readonly read?: LedgerRead }): { ledger: MotionLedger; moved: Moved | undefined } {
  const m = open(ledger);
  const lastDrawn = drawn ?? m.lastDrawn;
  if (read === undefined) return { ledger: close({ ...m, lastDrawn }), moved: undefined };
  const { since, found, judged, facts, gesture, blank, carryToward, strokes = 'drag' } = read;
  const rects = found.map((n) => ({ ...n.rect }));
  const before = m.judged;
  const now = judged === undefined ? undefined : { rect: { ...judged.rect }, identity: nodeIdentity(judged) };
  const sameNode = before !== undefined && before.identity === now?.identity;
  const judgedUnmoved = judged !== undefined && before !== undefined && sameRectWithinPixel(before.rect, judged.rect);
  const motion = since === 'settle' && judged !== undefined && before !== undefined && sameNode ? motionOf(before.rect, judged.rect) : undefined;
  const slowing = motion !== undefined && m.lastMotion !== undefined && motion < m.lastMotion;
  let { streaks, streakDrawn, treeMoved, unseen } = m;
  let allUnmoved = false;
  let treeUnmoved = false;
  const rebounding =
    since === 'stroke' && strokes === 'fling' && blank === undefined && found.length === 0 && m.tree !== undefined && m.fingerprint !== undefined && m.fingerprint !== facts.fingerprint && lastDrawn !== undefined && carriedShort(m.tree, facts.tree, lastDrawn);
  const rebound = rebounding && m.tree !== undefined && m.fingerprint !== undefined ? { tree: m.tree, fingerprint: m.fingerprint, rects: m.rects } : undefined;
  const settled = since === 'settle' ? m.rebound : undefined;
  const strokeRead = (since === 'stroke' && !rebounding) || settled !== undefined;
  // A blank read is no evidence either way, so the tree's streak starts again.
  if (since === 'stroke') unseen = blank === undefined ? undefined : unseenAfter(unseen, blank.within, blank.toward);
  if (strokeRead) {
    const was = settled ?? { tree: m.tree, fingerprint: m.fingerprint, rects: m.rects };
    // iOS rounds a resting list's frames a point either way, which the exact fingerprint reads as motion.
    const sameTree = was.fingerprint === facts.fingerprint || (strokes === 'fling' && was.tree !== undefined && sameTreeWithinPixel(was.tree, facts.tree));
    treeUnmoved = sameTree && !facts.loading && unseen === undefined;
    if (was.fingerprint !== undefined && !sameTree) treeMoved = true;
    // Every match: the judged one can be a static duplicate while the real one moved.
    allUnmoved = was.rects !== undefined && sameRects(was.rects, rects);
    const again = streakDrawn !== undefined && lastDrawn !== undefined && sameStroke(streakDrawn, lastDrawn);
    const after = (n: number, unmoved: boolean): number => (!unmoved ? 0 : n > 0 && again ? n + 1 : 1);
    streaks = { judged: after(streaks.judged, judgedUnmoved), all: after(streaks.all, allUnmoved), tree: after(streaks.tree, treeUnmoved) };
    streakDrawn = lastDrawn;
  }
  const carry =
    since === 'stroke' && carryToward !== undefined && judged !== undefined && before !== undefined && sameNode && sameSizeWithinPixel(before.rect, judged.rect) && lastDrawn !== undefined
      ? { moved: motionToward(before.rect, judged.rect, carryToward), drawn: lastDrawn }
      : undefined;
  const along = since === 'stroke' && judged !== undefined && before !== undefined && sameNode && lastDrawn !== undefined ? cardMoved(before.rect, judged.rect) : undefined;
  const moves = along === undefined || lastDrawn === undefined ? m.moves : [...m.moves, { drawn: lastDrawn, along }];
  const region = judged === undefined ? m.region : isUntold(facts.scene.clips.drawnIn(judged)) ? seeRegion(m.region, facts.tree, judged, gesture) : NO_REGION;
  const next: Memory = {
    rects,
    judged: now ?? before,
    fingerprint: facts.fingerprint,
    tree: facts.tree,
    rebound,
    streaks,
    streakDrawn,
    lastDrawn,
    lastMotion: motion,
    treeMoved,
    unseen,
    region,
    moves,
  };
  return { ledger: close(next), moved: { unmoved: { judged: judgedUnmoved, all: allUnmoved, tree: treeUnmoved }, streaks, slowing, carry, rebounding, strokeRead } };
}

/**
 * After the last stroke drawn, not only on the read right after it: a fling carries the target on until the confirming
 * read.
 */
export function heldBack(ledger: MotionLedger, target: Rect, of: 'stop' | 'fully'): CarriedUnder | undefined {
  const { region, lastDrawn } = open(ledger);
  return carriedUnder(region.shown, target, of, lastDrawn);
}

export const regionOf = (ledger: MotionLedger): MotionShown | undefined => open(ledger).region.shown;

export function overRegion(ledger: MotionLedger, toward: Direction): boolean {
  const { shown } = open(ledger).region;
  return shown === undefined || goesOver(shown, toward);
}

export const lastDrawn = (ledger: MotionLedger): Stroke | undefined => open(ledger).lastDrawn;

export const cardMoves = (ledger: MotionLedger): readonly CardMove[] => open(ledger).moves;

export const unseenStrokes = (ledger: MotionLedger): UnseenStrokes | undefined => open(ledger).unseen;

export const treeMoved = (ledger: MotionLedger): boolean => open(ledger).treeMoved;

function unseenAfter(unseen: UnseenStrokes | undefined, within: Rect, toward: Direction): UnseenStrokes {
  const goesOn = unseen !== undefined && unseen.toward === toward && sameRectWithinPixel(unseen.within, within);
  return { strokes: goesOn ? unseen.strokes + 1 : 1, within: { ...within }, toward };
}

/** A list's end carries its content less far than the finger drew, a fling farther. */
function carriedShort(before: UiNode, after: UiNode, drawn: Stroke): boolean {
  const dx = Math.abs(drawn.to.x - drawn.from.x);
  const dy = Math.abs(drawn.to.y - drawn.from.y);
  const along = (r: Rect): number => (dy >= dx ? r.y : r.x);
  const was = listedOnce(before);
  let most = 0;
  for (const [identity, n] of listedOnce(after)) {
    const then = was.get(identity);
    if (then !== undefined && sameSizeWithinPixel(then.rect, n.rect)) most = Math.max(most, Math.abs(along(n.rect) - along(then.rect)));
  }
  return most > 1 && most < Math.max(dx, dy);
}

function sameRects(a: readonly Rect[], b: readonly Rect[]): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  const left = [...a];
  return b.every((r) => {
    const i = left.findIndex((l) => sameRectWithinPixel(l, r));
    if (i < 0) return false;
    left.splice(i, 1);
    return true;
  });
}

const motionOf = (from: Rect, to: Rect): number => Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y), Math.abs(to.width - from.width), Math.abs(to.height - from.height));

function motionToward(from: Rect, to: Rect, toward: Direction): number {
  switch (toward) {
    case 'down':
      return from.y - to.y;
    case 'up':
      return to.y - from.y;
    case 'right':
      return from.x - to.x;
    case 'left':
      return to.x - from.x;
  }
}
