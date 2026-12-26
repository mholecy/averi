import { everyNode, rectArea, rectCentre, rectIntersection, rectsOverlap, rectWithin, rectText, sameRect, sameRectWithinPixel, sameSizeWithinPixel, usableSize, zeroRect, type ClippedSide as Edge, type DeviceScreen, type Point, type Rect, type ScrollAxis, type UiNode, type GestureBand } from '../adapters/types.js';

interface ScreenWidth {
  width: number;
  /** False when the width may be a content width; true is still the tree's best candidate, not a measured screen. */
  reliable: boolean;
}

export interface ScreenSize extends ScreenWidth {
  /** `child` is a guess among the children of a rectless root. */
  windowLeg?: 'root' | 'child';
  /** Without `trustworthyHeight` this is the lowest content edge, which a scroll view inflates without limit. */
  height: number;
  trustworthyHeight: boolean;
  /**
   * An Android app window beside a side navigation bar or a cutout starts inset; the tree alone cannot tell it from
   * filtered content.
   */
  insetWindow?: Rect;
}

const ORIGIN_SLACK = 1.0;

/**
 * Content peeking past the right edge (a carousel's next card) is ordinary; a reach past this contradicts the window.
 */
const MAX_OVERHANG = 1.1;

/** Phones in landscape reach about 2.2:1, a status bar is 13:1. */
const MAX_SCREEN_ASPECT = 3;

export function inferScreenSize(tree: UiNode): ScreenSize {
  const window = windowRect(tree);
  if (window !== undefined) {
    // A root rect is the window by construction: a carousel's card straddling its edge must not make it unreliable.
    const settled = window.leg === 'root' || !overhangs(tree, window.rect);
    return {
      width: window.rect.width,
      height: window.rect.height,
      reliable: settled,
      trustworthyHeight: settled,
      windowLeg: window.leg,
    };
  }
  const walked = walkExtent(tree);
  const inset = insetWindowRect(tree);
  return {
    width: walked.width,
    height: walked.height,
    reliable: walked.reliable,
    trustworthyHeight: false,
    ...(inset !== undefined && { insetWindow: inset }),
  };
}

interface Extent {
  width: number;
  height: number;
  reliable: boolean;
}

/** WDA lists a sheet's dismiss scrims at negative origins, in pixel scale: rects starting off-screen are no layout. */
function walkExtent(tree: UiNode): Extent {
  let widest: Rect = zeroRect();
  let tallest: Rect = widest;
  let screenShaped = 0;
  let sawScreenShaped = false;
  // A rectless root lists its windows in no meaningful order, so a tie goes to the origin. A root with area is visited
  // first and must keep the tie.
  const tieGoesToOrigin = !hasArea(tree.rect);
  const walk = (n: UiNode): void => {
    if (onLayout(n.rect)) {
      const reach = n.rect.x + n.rect.width;
      const widestReach = widest.x + widest.width;
      const winsTie = tieGoesToOrigin && reach === widestReach && Math.abs(n.rect.x) < ORIGIN_SLACK;
      if (reach > widestReach || winsTie) widest = n.rect;
      if (n.rect.y + n.rect.height > tallest.y + tallest.height) tallest = n.rect;
      if (isScreenShaped(n.rect) && n.rect.width > 0) {
        sawScreenShaped = true;
        screenShaped = Math.max(screenShaped, n.rect.x + n.rect.width);
      }
    }
    n.children.forEach(walk);
  };
  walk(tree);
  const width = widest.x + widest.width;
  // A pixel-scale bar in a point-scale tree would pass for the screen's width, so anything screen-shaped must
  // corroborate it.
  const corroborated = !sawScreenShaped || screenShaped * MAX_OVERHANG >= width;
  return {
    width,
    height: tallest.y + tallest.height,
    reliable: Math.abs(widest.x) < ORIGIN_SLACK && corroborated,
  };
}

const hasArea = (rect: Rect): boolean => rect.width > 0 && rect.height > 0;

const onLayout = (rect: Rect): boolean => rect.x > -ORIGIN_SLACK && rect.y > -ORIGIN_SLACK;

const isWindow = (rect: Rect): boolean =>
  rect.width > 0 && rect.height > 0 && Math.abs(rect.x) < ORIGIN_SLACK && Math.abs(rect.y) < ORIGIN_SLACK;

const isScreenShaped = (rect: Rect): boolean =>
  Math.max(rect.width, rect.height) <= Math.min(rect.width, rect.height) * MAX_SCREEN_ASPECT;

/**
 * A node starting at or past the right edge is an off-viewport sibling, which iOS keeps in the tree: no contradiction.
 */
function overhangs(tree: UiNode, window: Rect): boolean {
  const limit = window.width * MAX_OVERHANG;
  let found = false;
  const walk = (n: UiNode): void => {
    if (found) return;
    if (onLayout(n.rect) && n.rect.x < window.width && n.rect.x + n.rect.width > limit) {
      found = true;
      return;
    }
    n.children.forEach(walk);
  };
  walk(tree);
  return found;
}

/**
 * The root has no rect in idb's flat list, a multi-window dump and some WDA sources. The widest child wins, so that a
 * too-large one is caught by verify/scale.ts rather than hidden behind a content width.
 */
function windowRect(tree: UiNode): { rect: Rect; leg: 'root' | 'child' } | undefined {
  if (isWindow(tree.rect)) return { rect: tree.rect, leg: 'root' };
  if (hasArea(tree.rect)) return undefined;
  const candidates = tree.children.map((c) => c.rect).filter((r) => isWindow(r) && isScreenShaped(r));
  if (candidates.length === 0) return undefined;
  const best = candidates.reduce((champion, r) =>
    r.width > champion.width || (r.width === champion.width && r.height > champion.height) ? r : champion,
  );
  return { rect: best, leg: 'child' };
}

function insetWindowRect(tree: UiNode): Rect | undefined {
  const shaped = (r: Rect): boolean => r.width > 0 && r.height > 0 && onLayout(r) && isScreenShaped(r);
  if (hasArea(tree.rect)) return shaped(tree.rect) ? tree.rect : undefined;
  const candidates = tree.children.map((c) => c.rect).filter(shaped);
  if (candidates.length === 0) return undefined;
  const best = candidates.reduce((champion, r) =>
    r.width > champion.width || (r.width === champion.width && r.height > champion.height) ? r : champion,
  );
  const right = best.x + best.width;
  let contradicted = false;
  const walk = (n: UiNode): void => {
    if (contradicted) return;
    if (onLayout(n.rect) && n.rect.x < right && n.rect.x + n.rect.width > best.x + best.width * MAX_OVERHANG) {
      contradicted = true;
      return;
    }
    n.children.forEach(walk);
  };
  walk(tree);
  return contradicted ? undefined : best;
}

export function collectRects(tree: UiNode): Map<string, Rect> {
  const out = new Map<string, Rect>();
  const walk = (n: UiNode): void => {
    if (n.identifier !== null && n.identifier !== '' && !out.has(n.identifier)) {
      out.set(n.identifier, n.rect);
    }
    n.children.forEach(walk);
  };
  walk(tree);
  return out;
}

/** Percent. Slack for rounding to whole units, well below a system bar's inset. */
export const SCREEN_AGREEMENT_PCT = 2;

const FIT_SLACK = 1 + SCREEN_AGREEMENT_PCT / 100;

/**
 * `wm size` and `idb describe` report the panel as built, however it is held. Not fitting it as built is the guard: a
 * top split-screen pane is landscape-shaped yet fits the panel unturned.
 */
export function windowTurnsScreen(size: ScreenSize, screen: DeviceScreen): boolean {
  if (!usableSize(screen)) return false;
  // A walked height is inflated by scroll views and never votes: the width decides alone.
  if (size.reliable && usableSize(size) && !size.trustworthyHeight) {
    return size.width > screen.width * FIT_SLACK && size.width <= screen.height * FIT_SLACK;
  }
  const window: Rect | undefined =
    size.reliable && usableSize(size)
      ? { x: 0, y: 0, width: size.width, height: size.height }
      : screen.windowsBesideSystemBars === true
        ? size.insetWindow
        : undefined;
  if (window === undefined) return false;
  const reach = { width: window.x + window.width, height: window.y + window.height };
  const fits = (s: { width: number; height: number }): boolean =>
    reach.width <= s.width * FIT_SLACK && reach.height <= s.height * FIT_SLACK;
  return fits({ width: screen.height, height: screen.width }) && !fits(screen);
}

export function intersectsViewport(
  rect: Rect,
  viewport: { width: number; height: number },
): boolean {
  const w = Math.min(rect.x + rect.width, viewport.width) - Math.max(rect.x, 0);
  const h = Math.min(rect.y + rect.height, viewport.height) - Math.max(rect.y, 0);
  return w > 0 && h > 0;
}

/** Android prunes off-screen nodes, iOS keeps them with off-viewport rects: both must read as absent. */
export function absentFromViewport(
  found: readonly UiNode[],
  box: { width: number; height: number },
): boolean {
  return !found.some((n) => intersectsViewport(n.rect, box));
}

export function visibleFractionInViewport(
  rect: Rect,
  viewport: { x?: number; y?: number; width: number; height: number },
): number {
  if (rectArea(rect) === 0) return 0;
  const { x = 0, y = 0 } = viewport;
  const w = Math.min(rect.x + rect.width, x + viewport.width) - Math.max(rect.x, x);
  const h = Math.min(rect.y + rect.height, y + viewport.height) - Math.max(rect.y, y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / rectArea(rect);
}

export { rectArea, rectCentre, rectIntersection, rectsOverlap, rectWithin, sameRect, sameRectWithinPixel, sameSizeWithinPixel };

export function containsPoint(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height;
}

export function subtract(from: Rect, cut: Rect): Rect[] {
  const shared = rectIntersection(from, cut);
  if (shared === undefined) return [from];
  const right = from.x + from.width;
  const bottom = from.y + from.height;
  const sharedRight = shared.x + shared.width;
  const sharedBottom = shared.y + shared.height;
  const pieces: Rect[] = [
    { x: from.x, y: from.y, width: from.width, height: shared.y - from.y },
    { x: from.x, y: sharedBottom, width: from.width, height: bottom - sharedBottom },
    { x: from.x, y: shared.y, width: shared.x - from.x, height: shared.height },
    { x: sharedRight, y: shared.y, width: right - sharedRight, height: shared.height },
  ];
  return pieces.filter((r) => rectArea(r) > 0);
}

export const largestRect = (rects: readonly Rect[]): Rect | undefined =>
  rects.reduce<Rect | undefined>((best, r) => (best === undefined || rectArea(r) > rectArea(best) ? r : best), undefined);

export const statusBandOn = (screen: { statusBand?: number; sidewaysStatusBand?: number } | undefined, shape: { width: number; height: number }): number =>
  (shape.height > shape.width ? screen?.statusBand : shape.width > shape.height ? screen?.sidewaysStatusBand : undefined) ?? 0;

/**
 * `shape` is the whole screen box when `box` was cut from it: its aspect, not the cut's, says how the screen is held.
 */
export function belowStatusBand(box: Rect, screen: { statusBand?: number; sidewaysStatusBand?: number } | undefined, shape: { width: number; height: number } = box): Rect {
  const band = statusBandOn(screen, shape);
  if (band <= 0) return box;
  const top = Math.max(box.y, band);
  return { ...box, y: top, height: Math.max(0, box.y + box.height - top) };
}

export function clearOfSystemBands(box: Rect, screen: { statusBand?: number; sidewaysStatusBand?: number; navigationBand?: number } | undefined, shape: { width: number; height: number } = box): Rect {
  return aboveNavigationBand(belowStatusBand(box, screen, shape), screen, shape);
}

/** For strokes only: a tap in the gesture band is the app's, so a point is judged in `clearOfSystemBands`. */
export function clearForStrokes(box: Rect, screen: { statusBand?: number; sidewaysStatusBand?: number; navigationBand?: number; gestureBand?: GestureBand } | undefined, shape: { width: number; height: number } = box): Rect {
  return cutBelow(clearOfSystemBands(box, screen, shape), gestureTopOn(screen, shape));
}

export const gestureTopOn = (screen: { gestureBand?: GestureBand } | undefined, shape: { width: number; height: number }): number | undefined =>
  shape.height > shape.width ? screen?.gestureBand?.upright : shape.width > shape.height ? screen?.gestureBand?.sideways : undefined;

export function gestureLine(box: Rect, screen: { gestureBand?: GestureBand } | undefined, shape: { width: number; height: number } = box): number | undefined {
  const top = gestureTopOn(screen, shape);
  if (top === undefined || top <= box.y || top >= box.y + box.height) return undefined;
  return top;
}

/** Portrait only: Android moves the bar to a side in landscape. */
export function aboveNavigationBand(box: Rect, screen: { navigationBand?: number } | undefined, shape: { width: number; height: number } = box): Rect {
  return shape.height <= shape.width ? box : cutBelow(box, screen?.navigationBand);
}

function cutBelow(box: Rect, top: number | undefined): Rect {
  if (top === undefined || top <= box.y) return box;
  return { ...box, height: Math.max(0, Math.min(box.y + box.height, top) - box.y) };
}

/** Tree units: a neighbour laid flush may share an edge's antialiasing (docs/adr/0002). */
export const PIXEL_OVERLAP_SLACK = 2;

export const rectWithinSlack = (inner: Rect, outer: Rect): boolean => {
  const s = PIXEL_OVERLAP_SLACK;
  return rectWithin(inner, { x: outer.x - s, y: outer.y - s, width: outer.width + 2 * s, height: outer.height + 2 * s });
};

export const overlapsPastSlack = (a: Rect, b: Rect): boolean => {
  const shared = rectIntersection(a, b);
  return shared !== undefined && Math.min(shared.width, shared.height) > PIXEL_OVERLAP_SLACK;
};

export type { Edge };

export const EDGES: readonly Edge[] = ['top', 'bottom', 'left', 'right'];

export const OPPOSITE_EDGE: Readonly<Record<Edge, Edge>> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

export function clippedEdges(
  rect: Rect,
  viewport: { x?: number; y?: number; width: number; height: number },
): Edge[] {
  const { x = 0, y = 0 } = viewport;
  const out: Edge[] = [];
  if (rect.y < y) out.push('top');
  if (rect.y + rect.height > y + viewport.height) out.push('bottom');
  if (rect.x < x) out.push('left');
  if (rect.x + rect.width > x + viewport.width) out.push('right');
  return out;
}

/** A rect with no area is often a placeholder at 0,0, so it lies past no side. */
export function wholePast(rect: Rect, viewport: Rect): Edge | undefined {
  if (rectArea(rect) === 0) return undefined;
  if (rect.y >= viewport.y + viewport.height) return 'bottom';
  if (rect.y + rect.height <= viewport.y) return 'top';
  if (rect.x >= viewport.x + viewport.width) return 'right';
  if (rect.x + rect.width <= viewport.x) return 'left';
  return undefined;
}

/** Positive inside, 0 on the edge, negative past it. */
export function distanceInside(rect: Rect, outer: Rect, edge: Edge): number {
  switch (edge) {
    case 'top':
      return rect.y - outer.y;
    case 'bottom':
      return outer.y + outer.height - (rect.y + rect.height);
    case 'left':
      return rect.x - outer.x;
    case 'right':
      return outer.x + outer.width - (rect.x + rect.width);
  }
}

export function across(rect: Rect, edge: Edge): number {
  return axisOfEdge(edge) === 'vertical' ? rect.height : rect.width;
}

export function axisOfEdge(edge: Edge): ScrollAxis {
  return edge === 'top' || edge === 'bottom' ? 'vertical' : 'horizontal';
}

export function flushEdges(rect: Rect, container: Rect, axis?: 'vertical' | 'horizontal'): Edge[] {
  if (rectArea(container) === 0) return [];
  const on = (a: number, b: number) => Math.abs(a - b) <= 1;
  const flush: Record<Edge, boolean> = {
    top: axis !== 'horizontal' && on(rect.y, container.y),
    bottom: axis !== 'horizontal' && on(rect.y + rect.height, container.y + container.height),
    left: axis !== 'vertical' && on(rect.x, container.x),
    right: axis !== 'vertical' && on(rect.x + rect.width, container.x + container.width),
  };
  return EDGES.filter((e) => flush[e]);
}

export { rectText };

/** The soft keyboard's frame as dumpsys prints it; a node's rect is worded by `rectText`. */
export const frameText = ({ x, y, width, height }: Rect): string => `[${x},${y}][${x + width},${y + height}]`;

/** A share of the screen's height: a large-title bar ends at about 18 %. */
export const FLAT_LIST_TOP_BAR_FRACTION = 0.2;

export const flatListBarLine = (screen: Rect): number => screen.y + screen.height * FLAT_LIST_TOP_BAR_FRACTION;

/** Off-layout rects are skipped: idb lists a sheet's dismiss scrims in pixel scale, larger than the screen. */
export function screenOf(tree: UiNode): Rect {
  if (rectArea(tree.rect) > 0) return tree.rect;
  const sized = [...everyNode(tree)].map((n) => n.rect).filter((r) => rectArea(r) > 0);
  const laidOut = sized.filter(onLayout);
  return largestRect(laidOut.length > 0 ? laidOut : sized) ?? tree.rect;
}
