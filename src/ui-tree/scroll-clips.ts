import { clips, contentAxis, isScrollViewOf, scrollAxis, scrolls } from './scroll-containers.js';
import { emptyFrame, isScrollIndicator } from './placed.js';
import { across, axisOfEdge, distanceInside, EDGES, flushEdges, screenOf, type Edge } from './geometry.js';
import { everyNode, INPUT_ROLE, rectArea, rectIntersection, sameRect, type Rect, type ScrollAxis, type UiNode } from '../adapters/types.js';

interface ListedScrollView {
  readonly node: UiNode;
  readonly axis: ScrollAxis | undefined;
}

export interface Clips {
  /** Nearest first; empty on iOS, whose frames no source cuts. */
  cutChain(node: UiNode): readonly Rect[];
  /**
   * A cut may be inherited: a leaf flush with the edge its ancestor is cut at has no content to show the cut by.
   * docs/bugs/2026-10-09-android-tap-on-a-sliver-at-scroll-container-edge-reports-tapped-and-does-nothing.md
   */
  cutSliver(node: UiNode, minPiece: number): Cut | undefined;
  /** Undefined: the tree lists no ancestry, or does not hold the node. */
  inScroller(node: UiNode): boolean | undefined;
  /**
   * Undefined: nothing that scrolls lies above it. uiautomator, like WDA, may list content past its scroll view.
   * docs/bugs/2026-10-16-lab-android-uiautomator-bounds-past-the-scroll-container-read-as-drawn.md
   */
  drawnIn(node: UiNode): Drawn | undefined;
  /**
   * Clipping ancestors alone when there are any: on Android a scroll view that does not clip has content that fits, and
   * no stroke moves it.
   */
  scrollViewsOf(node: UiNode): ScrollViewsOf;
  axesOf(container: Rect): ScrollAxes | undefined;
  toldOn(axis: ScrollAxis, screen: Rect, ofKeyboard: (node: UiNode) => boolean): readonly UiNode[];
  scrollViewsOn(screen: Rect, ofKeyboard: (node: UiNode) => boolean): readonly ListedScrollView[];
  mainScrollViews(screen: Rect, ofKeyboard: (node: UiNode) => boolean): MainScrollViews;
  contentToward(scroller: Rect, edge: Edge): ListedContent | undefined;
}

export type ScrollViewsOf = { readonly told: true; readonly views: readonly UiNode[] } | { readonly told: false };

export type MainScrollViews =
  | { readonly kind: 'clipping'; readonly view: UiNode }
  | { readonly kind: 'none' }
  | { readonly kind: 'drawn'; readonly views: readonly UiNode[]; readonly bare: readonly { readonly node: UiNode; readonly axis: ScrollAxis }[] }
  | { readonly kind: 'untold' };

export const nearestOf = (views: ScrollViewsOf): UiNode | undefined => (views.told ? views.views[0] : undefined);

/** `blank`: nothing listed would show the content moving, so an unchanged read proves nothing. */
export type ListedContent = { readonly kind: 'ends'; readonly view: UiNode } | { readonly kind: 'listed' } | { readonly kind: 'blank'; readonly view: UiNode };

export interface ScrollAxes {
  readonly axis: ScrollAxis | undefined;
  readonly nested: readonly NestedScrollView[];
}

export interface NestedScrollView {
  readonly rect: Rect;
  readonly axis: ScrollAxis | undefined;
}

export function drawnPart(rect: Rect, drawn: Drawn | undefined): Rect | undefined {
  if (drawn === undefined || !drawn.told) return rect;
  return drawn.frame === undefined ? undefined : rectIntersection(rect, drawn.frame);
}

export const isUntold = (drawn: Drawn | undefined): drawn is DrawnUntold => drawn?.told === false;

export const toldFrame = (drawn: Drawn | undefined): DrawnFrame | undefined => (drawn?.told === true ? drawn : undefined);

export type Drawn = DrawnFrame | DrawnUntold;

/** idb's flat list lists no scroll view: not the same as nothing cutting the node. */
interface DrawnUntold {
  readonly told: false;
}

const UNTOLD: DrawnUntold = { told: false };

export interface DrawnFrame {
  readonly told: true;
  /** Undefined: the ancestors share no area, so nothing of the node is drawn. */
  readonly frame: Rect | undefined;
  readonly scrollers: readonly UiNode[];
  readonly listedWhereItLies: boolean;
  /** Sides the source cut at the screen's edge: how far the node runs on past them is unknown. */
  readonly unknownPast?: readonly Edge[];
}

/** A rounding of the source's bounds. */
const SCREEN_EDGE_SLACK = 1;

/** uiautomator cuts a dialog's nodes at the dialog window's edge, the root's rect, not at the display's. */
export function cutAtScreenEdges(rect: Rect, frame: Rect, screen: Rect): Edge[] {
  return EDGES.filter((edge) => Math.abs(distanceInside(rect, screen, edge)) <= SCREEN_EDGE_SLACK && distanceInside(frame, screen, edge) > SCREEN_EDGE_SLACK);
}

const LISTED: ListedContent = { kind: 'listed' };

/** A rounding of the source's bounds. */
const MOTION_EDGE_SLACK = 1;

function showsMotion(rect: Rect, frame: Rect, axis: ScrollAxis): boolean {
  const [f0, f1] = axis === 'vertical' ? [frame.y, frame.y + frame.height] : [frame.x, frame.x + frame.width];
  const [r0, r1] = axis === 'vertical' ? [rect.y, rect.y + rect.height] : [rect.x, rect.x + rect.width];
  const off = (e: number): boolean => Math.abs(e - f0) > MOTION_EDGE_SLACK && Math.abs(e - f1) > MOTION_EDGE_SLACK;
  return off(r0) || off(r1);
}

/** Full-width rows of a vertical list show no edge along a sideways stroke, yet they are content shown. */
function stackedAcross(nodes: readonly UiNode[], axis: ScrollAxis): boolean {
  const span = (r: Rect): [number, number] => (axis === 'vertical' ? [r.x, r.x + r.width] : [r.y, r.y + r.height]);
  const firstEnd = Math.min(...nodes.map((n) => span(n.rect)[1]));
  const lastStart = Math.max(...nodes.map((n) => span(n.rect)[0]));
  return firstEnd <= lastStart + MOTION_EDGE_SLACK;
}

export function clipsOf(tree: UiNode, { ancestry, unclipped = false, cutAtScreen = false }: { readonly ancestry: boolean; readonly unclipped?: boolean; readonly cutAtScreen?: boolean }): Clips {
  const chains = new Map<UiNode, readonly Rect[]>();
  const parents = new Map<UiNode, UiNode>();
  const walk = (n: UiNode, chain: readonly Rect[]): void => {
    if (chain.length > 0) chains.set(n, chain);
    const below = clips(n) ? [n.rect, ...chain] : chain;
    for (const child of n.children) {
      if (below.length > 0) parents.set(child, n);
      walk(child, below);
    }
  };
  walk(tree, []);
  const cutChain = (node: UiNode): readonly Rect[] => chains.get(node) ?? [];
  const kept = new Map<number, Map<UiNode, Cut | undefined>>();
  const cutSliver = (node: UiNode, minPiece: number): Cut | undefined => {
    const byNode = kept.get(minPiece) ?? new Map<UiNode, Cut | undefined>();
    kept.set(minPiece, byNode);
    if (byNode.has(node)) return byNode.get(node);
    const cut = judged(node, minPiece);
    byNode.set(node, cut);
    return cut;
  };
  const judged = (node: UiNode, minPiece: number): Cut | undefined => {
    const chain = cutChain(node);
    const own = evidentCut(node, chain);
    if (own !== undefined && own.depth < minPiece) return own;
    const flush = chain.flatMap((container) => flushEdges(node.rect, container).map((edge) => ({ container, edge }))).filter(({ edge }) => across(node.rect, edge) < minPiece);
    if (flush.length === 0) return undefined;
    for (let a = parents.get(node); a !== undefined && cutChain(a).length > 0; a = parents.get(a)) {
      const ancestor = a;
      if (!flush.some(({ edge }) => across(ancestor.rect, edge) < minPiece)) continue;
      const cut = cutSliver(ancestor, minPiece);
      const on = cut === undefined ? undefined : flush.find(({ container, edge }) => edge === cut.edge && sameRect(container, cut.container));
      if (cut !== undefined && on !== undefined) return { edge: cut.edge, container: { ...cut.container }, depth: across(node.rect, cut.edge), within: { ...ancestor.rect } };
    }
    return undefined;
  };
  let scrolled: Map<UiNode, boolean> | undefined;
  const inScroller = (node: UiNode): boolean | undefined => {
    if (!ancestry) return undefined;
    if (scrolled === undefined) {
      const found = new Map<UiNode, boolean>();
      const mark = (n: UiNode, under: boolean): void => {
        if (!found.has(n)) found.set(n, under);
        const below = under || scrolls(n);
        for (const child of n.children) mark(child, below);
      };
      mark(tree, false);
      scrolled = found;
    }
    return scrolled.get(node);
  };
  type Within = Pick<DrawnFrame, 'frame' | 'scrollers'>;
  let drawn: Map<UiNode, Within> | undefined;
  const withinOf = (node: UiNode): Within | undefined => {
    if (drawn === undefined) {
      const found = new Map<UiNode, Within>();
      const mark = (n: UiNode, within: Within | undefined): void => {
        if (within !== undefined) found.set(n, within);
        const below = !scrolls(n) || rectArea(n.rect) === 0
          ? within
          : within === undefined
            ? { frame: { ...n.rect }, scrollers: [n] }
            : { frame: within.frame === undefined ? undefined : rectIntersection(within.frame, n.rect), scrollers: [n, ...within.scrollers] };
        for (const child of n.children) mark(child, below);
      };
      mark(tree, undefined);
      drawn = found;
    }
    return drawn.get(node);
  };
  const scrollViewsOf = (node: UiNode): ScrollViewsOf => {
    if (!ancestry) return { told: false };
    const scrollers = withinOf(node)?.scrollers ?? [];
    const clipping = scrollers.filter(clips);
    return { told: true, views: clipping.length > 0 ? clipping : scrollers };
  };
  const drawnIn = (node: UiNode): Drawn | undefined => {
    if (!ancestry) return UNTOLD;
    const within = withinOf(node);
    if (within === undefined) return undefined;
    const frame = within.frame === undefined ? undefined : overhangAsFlush(node.rect, within.frame);
    const unknownPast = !cutAtScreen || frame === undefined ? [] : cutAtScreenEdges(node.rect, frame, screenOf(tree));
    return { told: true, frame, scrollers: within.scrollers, listedWhereItLies: unclipped, ...(unknownPast.length > 0 && { unknownPast }) };
  };
  const axes = new Map<UiNode, ScrollAxes>();
  /** A Compose text field dumps as a scrolling view, and no stroke may land in a field. */
  const scrollViewNode = (n: UiNode): boolean => scrolls(n) && n.role !== INPUT_ROLE;
  const axesOf = (container: Rect): ScrollAxes | undefined => {
    const found = [...everyNode(tree)].find((n) => isScrollViewOf(n, container));
    if (found === undefined) return undefined;
    const kept = axes.get(found);
    if (kept !== undefined) return kept;
    const facts: ScrollAxes = {
      axis: scrollAxis(found, unclipped),
      nested: [...everyNode(found)].filter((n) => n !== found && scrollViewNode(n) && !sameRect(n.rect, container)).map((n) => ({ rect: { ...n.rect }, axis: scrollAxis(n, unclipped) })),
    };
    axes.set(found, facts);
    return facts;
  };
  const contentToward = (scroller: Rect, edge: Edge): ListedContent | undefined => {
    if (!ancestry) return undefined;
    const view = [...everyNode(tree)].find((n) => isScrollViewOf(n, scroller));
    if (view === undefined) return undefined;
    const axis = axisOfEdge(edge);
    const scrollsOn = scrollAxis(view, unclipped);
    // A carousel's cards fill its height, so a vertical stroke that moves nothing of it is evidence, not a blank read;
    // a ViewPager over a vertical list is not such a view.
    const subtree = [...everyNode(view)].filter((n) => n !== view);
    if (scrollsOn !== undefined && scrollsOn !== axis && !subtree.some((n) => scrolls(n) && scrollAxis(n, unclipped) !== scrollsOn)) return LISTED;
    const under = subtree.filter((d) => rectArea(d.rect) > 0);
    if (!under.some((d) => showsMotion(d.rect, view.rect, axis)) && !stackedAcross(under, axis)) return { kind: 'blank', view };
    // On cut frames content past the edge reads flush with it or is not listed, so none past it proves no end.
    if (!unclipped || scrollsOn !== axis) return LISTED;
    const r = view.rect;
    const past: Record<Edge, (d: Rect) => boolean> = {
      top: (d) => d.y < r.y - MOTION_EDGE_SLACK,
      bottom: (d) => d.y + d.height > r.y + r.height + MOTION_EDGE_SLACK,
      left: (d) => d.x < r.x - MOTION_EDGE_SLACK,
      right: (d) => d.x + d.width > r.x + r.width + MOTION_EDGE_SLACK,
    };
    return under.some((d) => past[edge](d.rect)) ? LISTED : { kind: 'ends', view };
  };
  const scrollViewsOn = (screen: Rect, ofKeyboard: (node: UiNode) => boolean): readonly ListedScrollView[] =>
    ancestry
      ? [...everyNode(tree)].filter((n) => scrollViewNode(n) && rectIntersection(n.rect, screen) !== undefined && !ofKeyboard(n)).map((node) => ({ node, axis: scrollAxis(node, unclipped) }))
      : [];
  const toldOn = (axis: ScrollAxis, screen: Rect, ofKeyboard: (node: UiNode) => boolean): readonly UiNode[] =>
    scrollViewsOn(screen, ofKeyboard)
      .filter((v) => v.axis === axis)
      .map((v) => v.node);
  const mainScrollViews = (screen: Rect, ofKeyboard: (node: UiNode) => boolean): MainScrollViews => {
    if (!ancestry) return { kind: 'untold' };
    const clipping = largestClipping(tree);
    if (clipping !== undefined) return { kind: 'clipping', view: clipping };
    if (!unclipped) return { kind: 'none' };
    // WDA lists an empty table as a wrapper at its frame and its two scroll indicators.
    const isContent = (n: UiNode, parent: UiNode): boolean =>
      !isScrollIndicator(n, parent) &&
      ((!emptyFrame(n) && rectArea(n.rect) > 0) || n.children.some((c) => isContent(c, n)));
    const listsContent = (view: UiNode): boolean => view.children.some((c) => isContent(c, view));
    // WDA's indicators are labelled; an unlabelled wrapper of bare rows has an indicator's shape otherwise.
    const isNamedIndicator = (n: UiNode, parent: UiNode): boolean => isScrollIndicator(n, parent) && !emptyFrame(n);
    const drawnOn = (n: UiNode): number => {
      const drawnRect = drawnPart(n.rect, drawnIn(n));
      const on = drawnRect === undefined ? undefined : rectIntersection(drawnRect, screen);
      return on === undefined ? 0 : rectArea(on);
    };
    const ranked = scrollViewsOn(screen, ofKeyboard)
      .filter(({ node }) => node.hidden !== true)
      .map((v) => ({ ...v, area: drawnOn(v.node) }))
      .filter(({ area }) => area > 0)
      .sort((a, b) => b.area - a.area);
    const bare = ranked.flatMap(({ node, axis }) => {
      const runsOn = listsContent(node) ? undefined : contentAxis(node, isNamedIndicator);
      return runsOn === undefined ? [] : [{ node, axis: axis ?? runsOn }];
    });
    return { kind: 'drawn', views: ranked.filter(({ node }) => listsContent(node)).map(({ node }) => node), bare };
  };
  return { cutChain, cutSliver, inScroller, drawnIn, scrollViewsOf, axesOf, toldOn, scrollViewsOn, contentToward, mainScrollViews };
}

/** uiautomator may round a flush node a pixel past its scroll view, which is no cut. */
function overhangAsFlush(rect: Rect, frame: Rect): Rect {
  const flush = new Set(flushEdges(rect, frame));
  const left = flush.has('left') ? Math.min(rect.x, frame.x) : frame.x;
  const top = flush.has('top') ? Math.min(rect.y, frame.y) : frame.y;
  const right = Math.max(frame.x + frame.width, flush.has('right') ? rect.x + rect.width : -Infinity);
  const bottom = Math.max(frame.y + frame.height, flush.has('bottom') ? rect.y + rect.height : -Infinity);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Pixels, as only Android nodes clip: a 2-dp focus line is at most 7 px at density 3.5. */
const MIN_INSIDE_EVIDENCE = 8;

export interface Cut {
  readonly edge: Edge;
  readonly container: Rect;
  readonly depth: number;
  /** The rect of the ancestor whose cut the node inherits. */
  readonly within?: Rect;
  /** The node drawn after it: Compose leaves out of a node's bounds what a later node covers. */
  readonly by?: UiNode;
}

/**
 * Flush alone is no evidence: a whole first row at rest touches the edge too. Content reaching the edge from inside
 * counts at the top and bottom only, as full-bleed rows touch a vertical list's sides.
 */
function evidentCut(node: UiNode, chain: readonly Rect[]): Cut | undefined {
  const n = node.rect;
  // Offsets into the container from that edge.
  const runsOnPast = ({ rect: d, clippedOut }: UiNode, c: Rect, edge: Edge): boolean => {
    const [near, far, nodeFar] = {
      top: [d.y - c.y, d.y + d.height - c.y, n.y + n.height - c.y],
      bottom: [c.y + c.height - (d.y + d.height), c.y + c.height - d.y, c.y + c.height - n.y],
      left: [d.x - c.x, d.x + d.width - c.x, n.x + n.width - c.x],
      right: [c.x + c.width - (d.x + d.width), c.x + c.width - d.x, c.x + c.width - n.x],
    }[edge];
    // uiautomator dumps a node wholly past the edge with inverted bounds, which the parser clamps to no area on it.
    if (rectArea(d) === 0) return clippedOut === edge && Math.abs(near) <= 1;
    const fromInside = axisOfEdge(edge) === 'vertical' && far - near >= MIN_INSIDE_EVIDENCE && near <= 1 && far < nodeFar - 1;
    return near < -1 || fromInside;
  };
  let shallowest: Cut | undefined;
  for (const container of chain) {
    for (const edge of flushEdges(n, container)) {
      const depth = across(n, edge);
      if (shallowest !== undefined && depth >= shallowest.depth) continue;
      for (const d of everyNode(node)) {
        if (d !== node && runsOnPast(d, container, edge)) {
          shallowest = { edge, container: { ...container }, depth };
          break;
        }
      }
    }
  }
  return shallowest;
}

function largestClipping(tree: UiNode): UiNode | undefined {
  let best: UiNode | undefined;
  for (const n of everyNode(tree)) {
    if (clips(n) && rectArea(n.rect) > (best === undefined ? 0 : rectArea(best.rect))) best = n;
  }
  return best;
}
