import { everyNode, type Rect, type UiNode } from './types.js';

/** A ViewGroup's resolved layout direction. The dump names none. */
export type LayoutDirection = 'ltr' | 'rtl';

/**
 * AOSP's ACCESSIBILITY ORDER of a classic ViewGroup's children, read off the dumped bounds: the stripe comparator of
 * `ViewGroup.ViewLocationHolder.compareBoundsOfTree` (COMPARISON_STRATEGY_STRIPE), which `ChildListForAccessibility`
 * sorts the children by before they are handed to accessibility (`ViewGroup.addChildrenForAccessibility`,
 * `onInitializeAccessibilityNodeInfoInternal`; android-36 sources, ViewGroup.java) — so uiautomator lists them by
 * LOCATION, not in the order they are drawn. Negative: `a` is listed first; positive: `b`; 0: a tie the dump cannot
 * break.
 * - `a` wholly above `b` (its bottom at or above `b`'s top) is first, and wholly below it last;
 * - in one STRIPE (their vertical extents overlap) the edge the children's PARENT starts from decides — before the top:
 *   left to right the smaller left edge (rn-banner's C.cover, left 73, top 1321, is listed before C, left 128, top 1293,
 *   though it starts lower), right to left the larger right edge;
 * - then the higher top, then the TALLER, then the WIDER;
 * - AOSP breaks what is left by the children's bounds and the accessibility id, which the dump does not give: a tie.
 * A CUT EDGE: AOSP sorts the children's WHOLE rects (ViewLocationHolder's init: the drawing rect, unclipped), while the
 * dump cuts each to every ancestor (View.java, mapRectFromViewToScreenCoords with clipToParent), so to `within`, the
 * parent's own dumped rect: an edge of a child that lies on the parent's may have been cut there, its true place past
 * it. Two EQUAL edges on the parent's edge therefore decide nothing, and what decided is hidden: 0. Unequal ones still
 * decide: the cut only ever drew them together.
 * docs/bugs/2026-11-09-lab-android-uiautomator-lists-a-react-native-cover-before-its-target-so-it-is-tapped-and-measured.md
 */
export function compareByLocation(a: Rect, b: Rect, within: Rect, direction: LayoutDirection): number {
  const mayBeCutX = (x: number): boolean => x === within.x || x === within.x + within.width;
  const mayBeCutY = (y: number): boolean => y === within.y || y === within.y + within.height;
  const [aEnd, bEnd] = [a.y + a.height, b.y + b.height];
  if (aEnd <= b.y) return aEnd === b.y && mayBeCutY(aEnd) ? 0 : -1;
  if (a.y >= bEnd) return a.y === bEnd && mayBeCutY(a.y) ? 0 : 1;
  const [aSide, bSide] = direction === 'ltr' ? [a.x, b.x] : [a.x + a.width, b.x + b.width];
  if (aSide !== bSide || mayBeCutX(aSide)) return direction === 'ltr' ? aSide - bSide : bSide - aSide;
  if (a.y !== b.y || mayBeCutY(a.y)) return a.y - b.y;
  if (a.height !== b.height || mayBeCutY(aEnd)) return b.height - a.height;
  return b.width - a.width;
}

/**
 * Marks every node whose two or more children are listed in LOCATION order — under one layout direction, either one, each
 * child compares at or before the next (`compareByLocation`, within the node's own rect) — as listed in reading order
 * (UiNode.readingOrder), so the
 * reading-order rules (ui-tree/reading-order.ts: a sibling listed before a target that draws there is a cover whose
 * order the eyes tell; placed.ts's named leaf drawn) judge its overlapping children, not "listed later is drawn over".
 * A SORT CHECK, as the WDA parser's (wda-source.ts#markWdaDialect): a run of classic Views passes it, AOSP having
 * sorted it so, wherever its ancestors cut it (`compareByLocation`'s cut edge). A run that passes by chance is marked
 * too, and its overlaps ask the eyes; one that fails keeps its order as draw order. A run whose drawing order the dump
 * names is not checked at all (the last paragraph but one). The direction is each ViewGroup's
 * own and the dump does not tell it, so either will do, but one for the WHOLE run: AOSP never sorts by both. Two children
 * side by side in one stripe, neither holding the other sideways, pass under one direction or the other however listed.
 * Classic runs that may fail:
 * - one with a child a translation or a scale moved out of its layout order;
 * - one with a child missing from the dump (scrolled off): AOSP's order is not transitive, so the missing child's two
 *   neighbours, each in order with it, may compare the wrong way with each other;
 * - one AOSP sorted by its fallback, COMPARISON_STRATEGY_LOCATION (no stripes), its sort having thrown on the stripe
 *   comparator's intransitivity.
 *
 * Without a drawing order named, never a node in `provided` — the nodes whose children a node provider lists (android-tree-dialect.ts#providesNodes:
 * Compose's, under a plain View with no ViewGroup child), in its own order, not AOSP's sort (AOSP sorts only a
 * ViewGroup with no provider, `addChildrenForAccessibility`): Compose lists its semantics children in composition order
 * — scroll-sticky's R before the header drawn over it, form-shared-id's field before the label drawn over its outline,
 * which happens to be location order — so its order is kept as draw order.
 *
 * Where the dump names the children's DRAWING ORDER (`drawingOrder`: each node's `drawing-order` attribute, from API 34
 * on), the run is a classic View's for certain, sorted or not, and its order is told: UiNode.drawOrderTold beside the
 * mark, and each child its place where the two orders differ (UiNode.drawnAt). AOSP counts it after elevation and a
 * custom child order (`View.populateAccessibilityNodeInfoDrawingOrderInParent`), and a node provider's children carry 0,
 * so a run with a child of none, of 0, or two of the same is not told. Classic Views hosted in Compose (an AndroidView)
 * are told so too, though they lie under a provider.
 *
 * Returns `tree`. docs/adr/0015-flat-list-reading-order-break.md (its amendment "Android Views list children by
 * location" and "a run may be sorted right to left")
 */
export function markLocationSorted<T extends UiNode>(tree: T, provided: ReadonlySet<UiNode>, drawingOrder: ReadonlyMap<UiNode, number> = new Map()): T {
  for (const node of everyNode(tree)) {
    const kids = node.children;
    const drawn = [...new Set(kids.map((kid) => drawingOrder.get(kid) ?? 0))].filter((at) => at > 0).sort((a, b) => a - b);
    if (drawn.length === kids.length) {
      const places = kids.map((kid) => drawn.indexOf(drawingOrder.get(kid)!));
      if (kids.length >= 2) {
        node.readingOrder = true;
        node.drawOrderTold = true;
      }
      if (places.some((at, i) => at !== i)) kids.forEach((kid, i) => (kid.drawnAt = places[i]));
      continue;
    }
    if (provided.has(node)) continue;
    const sorted = (direction: LayoutDirection): boolean =>
      kids.every((child, i) => i === 0 || compareByLocation(kids[i - 1].rect, child.rect, node.rect, direction) <= 0);
    if (kids.length >= 2 && (sorted('ltr') || sorted('rtl'))) node.readingOrder = true;
  }
  return tree;
}
