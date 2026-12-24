import { INPUT_ROLE, KEYBOARD_ROLE, rectArea, SCREEN_SIZED_FRACTION, STRUCTURAL_ROLES, type Rect, type UiNode } from '../adapters/types.js';
import { rectWithin } from './geometry.js';
import { listsNestedReadingOrder, takesTap } from './reading-order.js';
import { scrolls } from './scroll-containers.js';
import { isInteractive } from './selectors.js';

/**
 * WHERE A NODE LIES in the one pre-order walk of a tree (`walkOf`, `Placed`), and the predicates asked of it both by
 * draw order's rows (draw-order.ts#NOT_DRAWN) and by the presentation module's shape adapter (presentation.ts#byShape):
 * the frame predicates (`fillsScreen`, `screenSized`, `CONTENT_FRAMED_ROLES`, `emptyFrame`, `framesOnly`, `itemless`,
 * and the three frame excuses of draw order's `target` column, `FRAME_EXCUSES`) and the layer ones (`within`,
 * `holderOf`, `stackedScreens`). It owns the frame excuses both readers share, but no row table (draw order's
 * `NOT_DRAWN`) and no presented layer; one home for both readers, so neither imports the other for a node's place — and the shape adapter asks the frame excuses here, not through a callback draw order
 * hands it.
 */

/** One node in pre-order, with what a row may ask of where it is. */
export interface Placed {
  readonly node: UiNode;
  /** Its index in the walk's order. */
  readonly at: number;
  /** The index just past its subtree in the walk's order. */
  end: number;
  /**
   * It or an ancestor is the keyboard's own UI (`UiNode.ofKeyboard`) or its band (`KEYBOARD_ROLE`, the tree source's
   * mark — inside the keyboard's Window on WDA).
   */
  readonly inKeyboard: boolean;
  /** Its nearest ancestor that scrolls (scroll-containers.ts#scrolls), if any. */
  readonly scroller: Placed | undefined;
  /** Its parent; undefined for the root. */
  readonly parent: Placed | undefined;
}

/** `children` first drawn to last: by the source's word (`UiNode.drawnAt`), else as listed. */
const asDrawn = (children: readonly UiNode[]): readonly UiNode[] =>
  children.some((c) => c.drawnAt === undefined) ? children : [...children].sort((a, b) => a.drawnAt! - b.drawnAt!);

/**
 * THE walk of `tree`, in pre-order, read as paint order (draw-order.ts#DrawOrder's doc says why), the children of a
 * node taken as it draws them where the source says so (`asDrawn`): each node once per place it holds, with its index, the end of its subtree, its nearest scrolling ancestor (scroll-containers.ts#scrolls),
 * its parent, and whether it or an ancestor is the keyboard's own (`UiNode.ofKeyboard`, `KEYBOARD_ROLE`). Draw order
 * walks once and hands its walk to the presentation module (presentation.ts#presentationOf), which asks of the same
 * places.
 */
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

/**
 * Every place of each node in the walk `order` (`walkOf`), in walk order — the same node object may sit at several, and
 * a node not in the walk has none (no entry). Built once beside the walk, so a question about one node looks its places
 * up instead of filtering the whole walk: draw order hands it to the presentation module (presentation.ts
 * #presentationOf) with the walk, and both read a node's places here.
 */
export function placesBy(order: readonly Placed[]): ReadonlyMap<UiNode, readonly Placed[]> {
  const places = new Map<UiNode, Placed[]>();
  for (const placed of order) {
    const found = places.get(placed.node);
    if (found === undefined) places.set(placed.node, [placed]);
    else found.push(placed);
  }
  return places;
}

/** A rect whose area reaches SCREEN_SIZED_FRACTION of the screen's (`screenOf`); children or none, the caller asks. */
export const fillsScreen = (r: Rect, screenArea: number): boolean => rectArea(r) >= screenArea * SCREEN_SIZED_FRACTION;

/** `inner` lies in `outer`'s subtree (or is it). */
export const within = (inner: Placed, outer: Placed): boolean => inner.at >= outer.at && inner.at < outer.end;

/**
 * Some node from `from` up to, not including, `above` `fillsScreen`: a screen-sized layer around `from` below
 * `above`.
 */
const screenLayerBelow = (from: Placed | undefined, above: Placed, screenArea: number): boolean => {
  for (let p = from; p !== undefined && p !== above; p = p.parent) if (fillsScreen(p.node.rect, screenArea)) return true;
  return false;
};

/** The nearest node holding both `later` (above it) and `target`; undefined when none does. */
export const holderOf = (later: Placed, target: Placed): Placed | undefined => {
  let both = later.parent;
  while (both !== undefined && !within(target, both)) both = both.parent;
  return both;
};

/**
 * `scroller` and `target` lie in two STACKED SCREENS (draw-order.ts's `scrolledContent` row; the shape fallback,
 * presentation.ts#byShape, asks it of any node, inside one window): below the nearest node holding both, each lies in a
 * screen-sized layer of its own — the later one, the scroller's, drawn over the earlier (an RN transparent Modal
 * presented over the screen, a full-screen sheet) — or that node is a root of no area, the parser's holder of several
 * WINDOWS, each drawn over the ones before it. `both`: the node holding both (`holderOf`), when the caller has already
 * found it.
 */
export const stackedScreens = (scroller: Placed, target: Placed, screenArea: number, both = holderOf(scroller, target)): boolean => {
  if (both === undefined) return false;
  if (both.parent === undefined && rectArea(both.node.rect) === 0) return true;
  return screenLayerBelow(scroller, both, screenArea) && screenLayerBelow(target.parent, both, screenArea);
};

/**
 * The roles whose frame is not a surface: a node of one, non-interactive and with children, covers a point only
 * through its content (draw-order.ts's `contentFramed` row). One role, deliberately — see the rejected ones there. A
 * draw rule, not a scroll predicate (scroll-containers.ts says why).
 */
export const CONTENT_FRAMED_ROLES: ReadonlySet<string> = new Set(['scrollable']);

/**
 * AN UNNAMED WRAPPER: a structural role (`STRUCTURAL_ROLES`: `container`, `other`) with no label, identifier or value —
 * nothing of its own a reader could name or read. `emptyFrame` narrows it to the `container` role.
 */
export const isUnnamedWrapper = (n: UiNode): boolean => STRUCTURAL_ROLES.has(n.role) && !n.label && !n.identifier && !n.value;

/**
 * A descendant that cannot be an item, and the wrapper a field's outermost self passes through (draw-order.ts's
 * `nothingBut`): an unnamed wrapper (`isUnnamedWrapper`) of the named wrapper type, `container` — not `other`, the
 * role the sources give a node they know no type for (adapters/android-tree-dialect.ts: a class off the role map with
 * no children; adapters/ios-node.ts: a type off its map), which may be something drawn rather than a wrapper
 * (draw-order.ts's `itemlessToolbar` row).
 */
export const emptyFrame = (n: UiNode): boolean => n.role === 'container' && isUnnamedWrapper(n);

/**
 * Every descendant of `n`, not `n` itself, is an empty frame (`emptyFrame`) — true of a leaf. Answered at the first
 * descendant in pre-order that is none, the rest unwalked: draw order's `structural` frame excuse asks it of every
 * candidate for every target (`FRAME_EXCUSES`).
 */
export const framesOnly = (n: UiNode): boolean => n.children.every((child) => emptyFrame(child) && framesOnly(child));

/**
 * A SCROLL INDICATOR as WDA lists one (draw-order.ts's `scrollIndicator` row, which says why and shows the captures): a
 * `container` child of a node that scrolls (scroll-containers.ts#scrolls) or of a text input (`INPUT_ROLE`), with no
 * identifier, holding nothing but empty frames (`framesOnly`: its bare thumb). Matched by its shape and its parent's
 * role, never by its label, which follows the device's language. Also asked by scroll-clips.ts#clipsOf's
 * `mainScrollViews`: an indicator is no content of its scroll view.
 */
export const isScrollIndicator = (node: UiNode, parent: UiNode | undefined): boolean =>
  parent !== undefined &&
  (scrolls(parent) || parent.role === INPUT_ROLE) &&
  node.role === 'container' &&
  !node.identifier &&
  node.children.length > 0 &&
  framesOnly(node);

/** A `toolbar` none of whose descendants could be an item (draw-order.ts's `itemlessToolbar` row). */
export const itemless = (n: UiNode): boolean => n.role === 'toolbar' && framesOnly(n);

/** A node with children that `fillsScreen`: it draws through its content, which is walked. */
export const screenSized = (n: UiNode, screenArea: number): boolean => n.children.length > 0 && fillsScreen(n.rect, screenArea);

/**
 * The `structural` frame excuse's wrapper rule for a target: `node` holds the target's whole rect, and is the screen's
 * size or holds the target's nearest scroll view whole.
 */
const holdsWhole = (node: UiNode, target: Placed, screenArea: number): boolean =>
  rectWithin(target.node.rect, node.rect) &&
  (fillsScreen(node.rect, screenArea) || (target.scroller !== undefined && rectWithin(target.scroller.node.rect, node.rect)));

/**
 * A childless node the app NAMED (an identifier), in a nested run in reading order (reading-order.ts#listsNestedReadingOrder:
 * WDA's top-sorted run, React Native's flattened screen among them), is drawn — lab note LR3: rn-banner's bare cover
 * `lab.rn-banner.C.cover 31,480 340x52`, a View with a testID and nothing in it, drawn over C — unless it holds a sibling
 * of its own whole (this predicate). uiautomator's run in AOSP's location order is one too
 * (adapters/android-accessibility-order.ts, lab note LR4: rn-banner's U.cover and C.cover; and a classic bare overlay
 * with only an id, tests/adapters/android.test.ts). Elsewhere a named leaf stays excused (an Android Snackbar
 * host's icon in a run not so ordered: tests/ui-tree/draw-order.test.ts). WDA's flattening of React
 * Native's tree lists a View's content as the View's siblings — myport's login lists `login_username_field
 * 36,339 330x80`, childless, and after it the field's row `36,367 330x52` it wraps: such a wrapper draws through its
 * content, as any wrapper. A wrapper is drawn before what it holds, so where the order is told (`UiNode.drawOrderTold`)
 * only a sibling drawn after the node counts.
 */
function flattenedWrapper(node: UiNode, parent: Placed | undefined): boolean {
  if (parent === undefined) return false;
  const run = parent.node.children;
  const drawnAt = (c: UiNode): number => c.drawnAt ?? run.indexOf(c);
  return run.some((c) => wrapsSibling(node, c) && (parent.node.drawOrderTold !== true || drawnAt(c) > drawnAt(node)));
}

/**
 * `node` is a sibling that takes a tap (`UiNode.clickable`), over a target that takes one too, and the source tells it is
 * drawn after the target (`UiNode.drawOrderTold`): no wrapper of the target's, which is drawn before what it holds, but
 * what a tap there lands on instead. The frame excuses give way to it, and so does draw-order.ts's own-content rule where
 * it reaches past the target. Over a target that takes no tap, a card's title under the card's own touch layer, the tap
 * was never the target's to lose: the excuses stand, but for a layer of the screen's size (a scrim, a sheet's host),
 * which is no card's.
 */
export const toldTapLayer = ({ node, at, parent }: Placed, target: Placed, screenArea: number): boolean =>
  node.clickable === true && parent !== undefined && parent === target.parent && parent.node.drawOrderTold === true && at > target.at && (takesTap(target.node) || fillsScreen(node.rect, screenArea));

/** `node` holds `sibling`, another node of some area, whole — or, given `slack`, to within that many tree units past each of its edges. */
export const wrapsSibling = (node: UiNode, sibling: UiNode, slack = 0): boolean => {
  const { x, y, width, height } = node.rect;
  return sibling !== node && rectArea(sibling.rect) > 0 && rectWithin(sibling.rect, { x: x - slack, y: y - slack, width: width + 2 * slack, height: height + 2 * slack });
};

/** The three frame rows of draw order's `target` column (`FRAME_EXCUSES`) the shape adapter may take back. */
export type FrameRow = 'structural' | 'screenSizedHost' | 'contentFramed';

/**
 * The `target` column's three FRAME excuses — a node judged to draw nothing by its frame, for a target. Draw order's
 * rows of the same names (draw-order.ts#NOT_DRAWN: `structural`, `screenSizedHost`, `contentFramed`, whose docs have
 * the rules and their measurements) ask them, less what the presentation module takes back over a screen presented
 * over the target's (presentation.ts#PresentedOver.givesWay); the shape adapter (presentation.ts#byShape) asks them
 * too, to name such a screen's surface from the same rows (`presentedSurface`). The tree's `ancestry`
 * (dialect.ts#TreeDialect) is handed in: `structural` asks it of a named leaf.
 */
export const FRAME_EXCUSES = {
  structural: (placed: Placed, target: Placed, screenArea: number, ancestry: boolean): boolean => {
    const { node, parent } = placed;
    return !toldTapLayer(placed, target, screenArea) && STRUCTURAL_ROLES.has(node.role) && !node.label && !node.value && ((node.children.length === 0 && (!node.identifier || parent === undefined || !listsNestedReadingOrder(parent, ancestry) || flattenedWrapper(node, parent))) || holdsWhole(node, target, screenArea) || (!node.identifier && framesOnly(node)));
  },
  screenSizedHost: (placed: Placed, target: Placed, screenArea: number): boolean => !toldTapLayer(placed, target, screenArea) && !isInteractive(placed.node) && screenSized(placed.node, screenArea),
  // `!isInteractive` is moot while `scrollable` is no interactive role (selectors.ts); it guards CONTENT_FRAMED_ROLES
  // growing one.
  contentFramed: (placed: Placed, target: Placed, screenArea: number): boolean => !toldTapLayer(placed, target, screenArea) && !isInteractive(placed.node) && placed.node.children.length > 0 && CONTENT_FRAMED_ROLES.has(placed.node.role),
} as const satisfies Record<FrameRow, (placed: Placed, target: Placed, screenArea: number, ancestry: boolean) => boolean>;
