import { INPUT_ROLE, KEYBOARD_ROLE, rectArea, SCREEN_SIZED_FRACTION, STRUCTURAL_ROLES, type Rect, type UiNode } from '../adapters/types.js';
import { rectWithin } from './geometry.js';
import { listsNestedReadingOrder, takesTap } from './reading-order.js';
import { scrolls } from './scroll-containers.js';
import { isInteractive } from './selectors.js';

export interface Placed {
  readonly node: UiNode;
  readonly at: number;
  /** Exclusive: the index just past its subtree. */
  end: number;
  readonly inKeyboard: boolean;
  readonly scroller: Placed | undefined;
  readonly parent: Placed | undefined;
}

const asDrawn = (children: readonly UiNode[]): readonly UiNode[] =>
  children.some((c) => c.drawnAt === undefined) ? children : [...children].sort((a, b) => a.drawnAt! - b.drawnAt!);

export function walkOf(tree: UiNode): Placed[] {
  const order: Placed[] = [];
  const walk = (node: UiNode, parent: Placed | undefined, scroller: Placed | undefined): void => {
    const inKeyboard = parent?.inKeyboard === true || node.ofKeyboard === true || node.role === KEYBOARD_ROLE;
    const placed: Placed = { node, at: order.length, end: 0, inKeyboard, scroller, parent };
    order.push(placed);
    for (const child of asDrawn(node.children)) walk(child, placed, scrolls(node) ? placed : scroller);
    placed.end = order.length;
  };
  walk(tree, undefined, undefined);
  return order;
}

/** One node object may sit at several places of the walk. */
export function placesBy(order: readonly Placed[]): ReadonlyMap<UiNode, readonly Placed[]> {
  const places = new Map<UiNode, Placed[]>();
  for (const placed of order) {
    const found = places.get(placed.node);
    if (found === undefined) places.set(placed.node, [placed]);
    else found.push(placed);
  }
  return places;
}

export const fillsScreen = (r: Rect, screenArea: number): boolean => rectArea(r) >= screenArea * SCREEN_SIZED_FRACTION;

export const within = (inner: Placed, outer: Placed): boolean => inner.at >= outer.at && inner.at < outer.end;

const screenLayerBelow = (from: Placed | undefined, above: Placed, screenArea: number): boolean => {
  for (let p = from; p !== undefined && p !== above; p = p.parent) if (fillsScreen(p.node.rect, screenArea)) return true;
  return false;
};

export const holderOf = (later: Placed, target: Placed): Placed | undefined => {
  let both = later.parent;
  while (both !== undefined && !within(target, both)) both = both.parent;
  return both;
};

/** A root of no area holds several windows, each drawn over the ones before it. */
export const stackedScreens = (scroller: Placed, target: Placed, screenArea: number, both = holderOf(scroller, target)): boolean => {
  if (both === undefined) return false;
  if (both.parent === undefined && rectArea(both.node.rect) === 0) return true;
  return screenLayerBelow(scroller, both, screenArea) && screenLayerBelow(target.parent, both, screenArea);
};

/** Not `webview`: it scrolls, yet its frame is its drawing surface. */
export const CONTENT_FRAMED_ROLES: ReadonlySet<string> = new Set(['scrollable']);

export const isUnnamedWrapper = (n: UiNode): boolean => STRUCTURAL_ROLES.has(n.role) && !n.label && !n.identifier && !n.value;

/** Not `other`: the sources give that role to a node whose type they do not know, which may draw something. */
export const emptyFrame = (n: UiNode): boolean => n.role === 'container' && isUnnamedWrapper(n);

/** True of a leaf. */
export const framesOnly = (n: UiNode): boolean => n.children.every((child) => emptyFrame(child) && framesOnly(child));

/** Matched by shape, never by label: WDA's label follows the device's language. */
export const isScrollIndicator = (node: UiNode, parent: UiNode | undefined): boolean =>
  parent !== undefined &&
  (scrolls(parent) || parent.role === INPUT_ROLE) &&
  node.role === 'container' &&
  !node.identifier &&
  node.children.length > 0 &&
  framesOnly(node);

export const itemless = (n: UiNode): boolean => n.role === 'toolbar' && framesOnly(n);

export const screenSized = (n: UiNode, screenArea: number): boolean => n.children.length > 0 && fillsScreen(n.rect, screenArea);

const holdsWhole = (node: UiNode, target: Placed, screenArea: number): boolean =>
  rectWithin(target.node.rect, node.rect) &&
  (fillsScreen(node.rect, screenArea) || (target.scroller !== undefined && rectWithin(target.scroller.node.rect, node.rect)));

/**
 * WDA lists the content of a React Native View as the View's siblings, so a childless node holding a sibling whole is a
 * wrapper. A wrapper is drawn before what it holds.
 */
function flattenedWrapper(node: UiNode, parent: Placed | undefined): boolean {
  if (parent === undefined) return false;
  const run = parent.node.children;
  const drawnAt = (c: UiNode): number => c.drawnAt ?? run.indexOf(c);
  return run.some((c) => wrapsSibling(node, c) && (parent.node.drawOrderTold !== true || drawnAt(c) > drawnAt(node)));
}

/**
 * Over a target that takes no tap (a card's title under the card's own touch layer) there is no tap to lose, but for a
 * layer of the screen's size.
 */
export const toldTapLayer = ({ node, at, parent }: Placed, target: Placed, screenArea: number): boolean =>
  node.clickable === true && parent !== undefined && parent === target.parent && parent.node.drawOrderTold === true && at > target.at && (takesTap(target.node) || fillsScreen(node.rect, screenArea));

export const wrapsSibling = (node: UiNode, sibling: UiNode, slack = 0): boolean => {
  const { x, y, width, height } = node.rect;
  return sibling !== node && rectArea(sibling.rect) > 0 && rectWithin(sibling.rect, { x: x - slack, y: y - slack, width: width + 2 * slack, height: height + 2 * slack });
};

export type FrameRow = 'structural' | 'screenSizedHost' | 'contentFramed';

export const FRAME_EXCUSES = {
  structural: (placed: Placed, target: Placed, screenArea: number, ancestry: boolean): boolean => {
    const { node, parent } = placed;
    return !toldTapLayer(placed, target, screenArea) && STRUCTURAL_ROLES.has(node.role) && !node.label && !node.value && ((node.children.length === 0 && (!node.identifier || parent === undefined || !listsNestedReadingOrder(parent, ancestry) || flattenedWrapper(node, parent))) || holdsWhole(node, target, screenArea) || (!node.identifier && framesOnly(node)));
  },
  screenSizedHost: (placed: Placed, target: Placed, screenArea: number): boolean => !toldTapLayer(placed, target, screenArea) && !isInteractive(placed.node) && screenSized(placed.node, screenArea),
  contentFramed: (placed: Placed, target: Placed, screenArea: number): boolean => !toldTapLayer(placed, target, screenArea) && !isInteractive(placed.node) && placed.node.children.length > 0 && CONTENT_FRAMED_ROLES.has(placed.node.role),
} as const satisfies Record<FrameRow, (placed: Placed, target: Placed, screenArea: number, ancestry: boolean) => boolean>;
