import { everyNode, type Rect, type UiNode } from './types.js';

export type LayoutDirection = 'ltr' | 'rtl';

/**
 * AOSP's stripe comparator (ViewGroup.ViewLocationHolder#compareBoundsOfTree), the order uiautomator lists a classic
 * ViewGroup's children in: negative lists `a` first, 0 is a tie. The dump cuts each rect to `within`, so two equal
 * edges on the parent's edge decide nothing. docs/adr/0015-flat-list-reading-order-break.md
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
 * Marks nodes whose children are listed by location, not in draw order
 * (docs/adr/0015-flat-list-reading-order-break.md). One direction must fit the whole run: AOSP never sorts by both. A
 * node provider (Compose) lists children in its own order, so `provided` nodes are skipped unless the dump names a
 * drawing order; its virtual nodes carry drawing order 0.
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
