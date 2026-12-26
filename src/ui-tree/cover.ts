import type { Point, Rect, UiNode } from '../adapters/types.js';
import { dialectOf } from './dialect.js';
import { containsPoint, type Edge } from './geometry.js';
import { coverText, nodeText, type QuotedNode } from './node-words.js';
import { isInteractive, tapPoint } from './selectors.js';

/**
 * `reach`: where it covers, which may exceed the node's rect (a pinned bar's runs down to the screen's bottom).
 * `presented`: no scroll moves the target out from under it.
 */
export interface Cover {
  readonly node: UiNode;
  readonly reach: Rect;
  readonly order: CoverOrder;
  readonly presented: boolean;
  /** It may be the target's own wrapper, listed beside it. */
  readonly mayBeWrapper?: true;
}

/**
 * `untold`: two controls listed in reading order, which one is on top not told. `seenOver`: such a pair whose order a
 * screenshot told (docs/adr/0024). `overlaid`: known only by the cut it left at the target's `edge`.
 */
export type CoverOrder =
  | { readonly kind: 'drawn' }
  | { readonly kind: 'untold' }
  | { readonly kind: 'seenOver' }
  | { readonly kind: 'overlaid'; readonly edge: 'top' | 'bottom' };

export const overlaidCover = ({ by, edge }: { readonly by: UiNode; readonly edge: 'top' | 'bottom' }): Cover => ({ node: by, reach: { ...by.rect }, order: { kind: 'overlaid', edge }, presented: false });

export const drawOrderFound = (cover: Cover): boolean => cover.order.kind !== 'overlaid';

/** The last one is drawn on top. */
export const coverAtPoint = (covers: readonly Cover[], point: Point): Cover | undefined => covers.filter((c) => containsPoint(c.reach, point)).at(-1);

export const lastPresented = (covers: readonly Cover[]): Cover | undefined => covers.filter((c) => c.presented).at(-1);

/**
 * Compose dumps a control's touch target, padded to 48 dp, not what it draws, so a neighbour's text may overlap only
 * the undrawn margin. This is only the suspicion: the eyes decide. docs/adr/0026
 */
export function marginText(cover: Cover, target: UiNode, tree: UiNode): boolean {
  const c = cover.node.rect;
  const t = target.rect;
  if (!dialectOf(tree).padsTouchTargets || cover.order.kind !== 'drawn' || cover.presented) return false;
  if (!isInteractive(target) || cover.node.role !== 'text' || cover.node.children.length > 0) return false;
  const [cBottom, tBottom] = [c.y + c.height, t.y + t.height];
  const overTop = c.y < t.y && cBottom > t.y && cBottom < tBottom;
  const overBottom = c.y > t.y && c.y < tBottom && cBottom > tBottom;
  if (!(overTop || overBottom) || containsPoint(c, tapPoint(target))) return false;
  const [left, right] = [c.x - t.x, t.x + t.width - (c.x + c.width)];
  return left >= 0 && right >= 0 && Math.max(left, right) >= MARGIN_BESIDE_MIN;
}

export function marginBand(target: Rect, text: Rect): { readonly edge: 'top' | 'bottom'; readonly depth: number } {
  return text.y > target.y ? { edge: 'bottom', depth: target.y + target.height - text.y } : { edge: 'top', depth: text.y + text.height - target.y };
}

/**
 * In tree units: the narrowest strip the eyes can read (verify/region-colours.ts#FLANK_MIN_PX), at Android's one png
 * pixel per unit.
 */
export const MARGIN_BESIDE_MIN = 4;

/** `at`: the element's parenthetical as the sentence quotes it, `(element 51,470 300x64)`. */
export type CoverGrammar = { readonly of: 'touch'; readonly centre?: Point } | { readonly of: 'pixel'; readonly at: string };

export function coverClause(cover: Cover, grammar: CoverGrammar): string {
  return `${orderClause(cover, grammar)}${cover.mayBeWrapper === true ? ` ${MAY_BE_WRAPPER}` : ''}`;
}

const MAY_BE_WRAPPER = "(React Native may list an element's own wrapper beside it: compare the two in ui_snapshot)";

function orderClause(cover: Cover, grammar: CoverGrammar): string {
  const { node, reach, order } = cover;
  const atCentre = grammar.of === 'touch' && grammar.centre !== undefined ? ` at its centre (${grammar.centre.x},${grammar.centre.y})` : '';
  const element = grammar.of === 'pixel' ? `the element ${grammar.at}` : 'it';
  switch (order.kind) {
    case 'overlaid':
      return grammar.of === 'touch'
        ? cutAtLaterText(order.edge, node)
        : `meets the element's ${order.edge} edge ${grammar.at}, drawn after it — ${mayRunOnUnderText(node, 'the element')}`;
    case 'untold':
      return grammar.of === 'touch' ? `overlapped by ${coverText(node, reach)}${atCentre}, ${ORDER_UNTOLD}` : `overlaps ${element}, ${ORDER_UNTOLD}`;
    case 'seenOver':
      return grammar.of === 'touch' ? `under ${coverText(node, reach)}${atCentre}, drawn over it ${SEEN_OVER}` : `is drawn over ${element} ${SEEN_OVER}`;
    case 'drawn':
      return grammar.of === 'touch' ? `under ${coverText(node, reach)}${atCentre}, drawn over it` : `is drawn over ${element}`;
    default: {
      const unhandled: never = order;
      return unhandled;
    }
  }
}

export const cutAtLaterText = (edge: Edge, by: QuotedNode): string => `cut at its ${edge} edge by ${nodeText(by)}, drawn after it — ${mayRunOnUnderText(by, 'it')}`;

const mayRunOnUnderText = (by: QuotedNode, what: 'it' | 'the element'): string =>
  `the dump (Compose's, on Android) leaves out of a node's bounds what a later node covers, so the rest of ${what} may lie under that ${by.role}`;

const SEEN_OVER = 'as a screenshot shows (the two are listed in reading order)';

const ORDER_UNTOLD = 'the two listed in reading order: which is drawn on top is not told';
