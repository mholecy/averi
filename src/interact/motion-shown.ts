import { rectIntersection, type Rect, type ScrollAxis, type Stroke, type UiNode } from '../adapters/types.js';
import { type Edge } from '../ui-tree/geometry.js';
import { quoted, type QuotedNode } from '../ui-tree/node-words.js';
import { listedOnce, nodeIdentity } from '../ui-tree/screen-identity.js';
import { SIDES } from '../ui-tree/sides.js';
import { EDGE_TOWARD, OPPOSITE, swipeVector, type Direction } from './swipe.js';

/**
 * For a tree that tells no scroll view (idb's flat list): docs/adr/0010-pixel-assert-keyboard-first.md, residual 6.
 * docs/bugs/2026-10-16-lab-ios-scroll-until-turn-back-stroke-touches-down-above-the-list-and-moves-nothing.md
 */

export interface MotionShown {
  readonly rect: Rect;
  readonly axis: ScrollAxis;
  /** The first sample's, not the latest: a bounce or a jitter flips the latest. */
  readonly way: Edge;
  readonly still: readonly QuotedNode[];
}

export type CarriedUnder = HeldBand | HeldStill;

interface HeldStop {
  readonly edge: Edge;
  readonly region: Rect;
  readonly part: boolean;
}

/**
 * idb lists a row carried under a header where it would lie, so a stop is trusted only past the `line` where a stroke
 * over the region touches down.
 */
export interface HeldBand extends HeldStop {
  readonly by: 'band';
  readonly line: number;
  readonly band: Rect;
}

/** Any still node, not only the chrome `chromeOf` picks: the broader set can only refuse more stops. */
export interface HeldStill extends HeldStop {
  readonly by: 'still';
  readonly still: QuotedNode;
}

/**
 * Only back over the way the content came: forward strokes over the region gave false stops
 * (docs/adr/0010-pixel-assert-keyboard-first.md, residual 6).
 */
export const goesOver = (shown: MotionShown, toward: Direction): boolean => EDGE_TOWARD[OPPOSITE[toward]] !== shown.way;

export function carriedUnder(moved: MotionShown | undefined, target: Rect, of: 'stop' | 'fully', drawn?: Stroke): CarriedUnder | undefined {
  if (moved === undefined) return undefined;
  const { rect: region, axis, way, still } = moved;
  const vertical = axis === 'vertical';
  const span = (r: Rect): [number, number] => alongOf(r, axis);
  const across = (r: Rect): [number, number] => acrossOf(r, axis);
  const [lo, hi] = span(region);
  const [t0, t1] = span(target);
  const centre = (t0 + t1) / 2;
  const [from, to] = of === 'fully' ? [t0, t1] : [centre, centre];
  const [before, after]: [Edge, Edge] = vertical ? ['top', 'bottom'] : ['left', 'right'];
  const banded = (edge: Edge): boolean => edge === way || (drawn !== undefined && pushedBy(drawn) === edge);
  const line = (edge: Edge): number => {
    const touchDown = swipeVector(region, SIDES[edge].reveals, 'content').from;
    return vertical ? touchDown.y : touchDown.x;
  };
  const band = (a: number, b: number): Rect => (vertical ? { ...region, y: a, height: b - a } : { ...region, x: a, width: b - a });
  const l0 = line(before);
  const l1 = line(after);
  if (banded(before) && from < l0) return { by: 'band', edge: before, region: { ...region }, line: l0, band: band(lo, l0), part: centre >= l0 };
  if (banded(after) && to > l1) return { by: 'band', edge: after, region: { ...region }, line: l1, band: band(l1, hi), part: centre <= l1 };
  const facing = still.filter(({ rect: r }) => across(r)[0] < across(region)[1] && across(region)[0] < across(r)[1]);
  const nearBefore = from < lo ? facing.filter(({ rect: r }) => span(r)[1] <= lo + SAME_WITHIN).sort((a, b) => span(b.rect)[1] - span(a.rect)[1])[0] : undefined;
  if (nearBefore !== undefined) return { by: 'still', edge: before, region: { ...region }, still: quoted(nearBefore), part: centre >= lo };
  const nearAfter = to > hi ? facing.filter(({ rect: r }) => span(r)[0] >= hi - SAME_WITHIN).sort((a, b) => span(a.rect)[0] - span(b.rect)[0])[0] : undefined;
  if (nearAfter !== undefined) return { by: 'still', edge: after, region: { ...region }, still: quoted(nearAfter), part: centre <= hi };
  return undefined;
}

function pushedBy({ from, to }: Stroke): Edge {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  return Math.abs(dy) >= Math.abs(dx) ? (dy > 0 ? 'bottom' : 'top') : dx > 0 ? 'right' : 'left';
}

export interface RegionMemory {
  readonly shown: MotionShown | undefined;
  readonly listing: Listing | undefined;
}

export const NO_REGION: RegionMemory = { shown: undefined, listing: undefined };

export function seeRegion(memory: RegionMemory, tree: UiNode, target: UiNode, gesture: Rect | undefined): RegionMemory {
  const listing = listingOf(tree, target, gesture);
  return { shown: motionShown(memory.shown, memory.listing, listing), listing: listing.nodes.has(listing.target) ? listing : memory.listing };
}

interface Listing {
  readonly target: string;
  readonly nodes: ReadonlyMap<string, QuotedNode>;
  readonly gesture: Rect | undefined;
}

function listingOf(tree: UiNode, target: UiNode, gesture: Rect | undefined): Listing {
  const nodes = new Map([...listedOnce(tree)].map(([key, n]) => [key, quoted(n)] as const));
  return { target: nodeIdentity(target), nodes, gesture: gesture === undefined ? undefined : { ...gesture } };
}

/** Points: the rounding of the source's frames. */
const SAME_WITHIN = 1;
const near = (a: number, b: number, within = SAME_WITHIN): boolean => Math.abs(a - b) <= within;

/** idb reads a list in mid-fling node by node, so nodes carried together differ slightly (measured: 8 pt of 895). */
const CARRIED_SHARE = 1 / 20;

/** One node's travel is its own, not a scroll view's. */
const CARRIED_TOGETHER = 2;

function motionShown(shown: MotionShown | undefined, before: Listing | undefined, now: Listing): MotionShown | undefined {
  if (before === undefined || before.gesture === undefined || now.gesture === undefined || before.target !== now.target) return shown;
  const from = before.nodes.get(before.target)?.rect;
  const to = now.nodes.get(now.target)?.rect;
  if (from === undefined || to === undefined || !near(from.width, to.width) || !near(from.height, to.height)) return shown;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.max(Math.abs(dx), Math.abs(dy)) <= SAME_WITHIN) return shown;
  const axis: ScrollAxis = Math.abs(dy) >= Math.abs(dx) ? 'vertical' : 'horizontal';
  const carriedWithin = Math.max(SAME_WITHIN, Math.hypot(dx, dy) * CARRIED_SHARE);
  const seen: Rect[] = [];
  let shownNodes = 0;
  for (const [key, { rect: a }] of before.nodes) {
    const b = now.nodes.get(key)?.rect;
    if (b === undefined || !near(b.x - a.x, dx, carriedWithin) || !near(b.y - a.y, dy, carriedWithin) || !near(a.width, b.width) || !near(a.height, b.height)) continue;
    const parts = [rectIntersection(a, before.gesture), rectIntersection(b, now.gesture)].filter((r): r is Rect => r !== undefined);
    seen.push(...parts);
    if (parts.length > 0) shownNodes++;
  }
  if (shownNodes < CARRIED_TOGETHER) return shown;
  const same = shown !== undefined && shown.axis === axis ? shown : undefined;
  const kept = same === undefined ? [] : [same.rect];
  // The size may change: a large title that collapses in place is chrome too.
  const still: QuotedNode[] = [];
  for (const [key, a] of before.nodes) {
    const b = now.nodes.get(key);
    if (b !== undefined && near(a.rect.x, b.rect.x) && near(a.rect.y, b.rect.y) && rectIntersection(b.rect, now.gesture) !== undefined) still.push(b);
  }
  const way: Edge = same?.way ?? (axis === 'vertical' ? (dy < 0 ? 'top' : 'bottom') : dx < 0 ? 'left' : 'right');
  // Cut only what this sample adds: a still node that appears later must not cut what already showed as scrolling.
  return { rect: boundsOf([...kept, stillCut(boundsOf([...kept, ...seen]), still.map((n) => n.rect), axis)]), axis, way, still };
}

/**
 * A node alone beside the rows (a floating button) or reaching across the region's middle (a section index) is no
 * chrome.
 */
function chromeOf(still: readonly Rect[], region: Rect, axis: ScrollAxis): Rect[] {
  const across = (r: Rect): [number, number] => acrossOf(r, axis);
  const along = (r: Rect): [number, number] => alongOf(r, axis);
  const [c0, c1] = across(region);
  const line = (c0 + c1) / 2;
  const [m0, m1] = along(region);
  const mid = (m0 + m1) / 2;
  const nodes = still.filter((r) => !(along(r)[0] <= mid && mid < along(r)[1]));
  const covered = (band: readonly Rect[]): number => {
    let total = 0;
    let reach = c0;
    for (const [a, b] of band.map(across).sort((p, q) => p[0] - q[0])) {
      const from = Math.max(a, reach);
      const to = Math.min(b, c1);
      if (to > from) total += to - from;
      reach = Math.max(reach, to);
    }
    return total;
  };
  return nodes.filter((r) => {
    const band = nodes.filter((o) => along(o)[0] < along(r)[1] && along(r)[0] < along(o)[1]);
    return band.some((o) => across(o)[0] <= line && line <= across(o)[1]) || covered(band) * 2 > c1 - c0;
  });
}

function stillCut(region: Rect, still: readonly Rect[], axis: ScrollAxis): Rect {
  const [start, end] = alongOf(region, axis);
  let lo = start;
  let hi = end;
  for (const r of chromeOf(still, region, axis)) {
    const [from, to] = alongOf(r, axis);
    if ((from + to) / 2 < (start + end) / 2) lo = Math.max(lo, to);
    else hi = Math.min(hi, from);
  }
  return axis === 'vertical' ? { ...region, y: lo, height: hi - lo } : { ...region, x: lo, width: hi - lo };
}

const alongOf = (r: Rect, axis: ScrollAxis): [number, number] => (axis === 'vertical' ? [r.y, r.y + r.height] : [r.x, r.x + r.width]);
const acrossOf = (r: Rect, axis: ScrollAxis): [number, number] => (axis === 'vertical' ? [r.x, r.x + r.width] : [r.y, r.y + r.height]);

function boundsOf(rects: readonly Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return { x, y, width: Math.max(...rects.map((r) => r.x + r.width)) - x, height: Math.max(...rects.map((r) => r.y + r.height)) - y };
}
