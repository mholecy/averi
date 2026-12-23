import type { Point, Rect, UiNode } from '../adapters/types.js';
import { dialectOf } from './dialect.js';
import { containsPoint, type Edge } from './geometry.js';
import { coverText, nodeText, type QuotedNode } from './node-words.js';
import { isInteractive, tapPoint } from './selectors.js';

/**
 * A COVER: one node drawn over a target — as the draw order found it (draw-order.ts#DrawOrder.exposure), or, where it
 * found none, as the tree's source shows it only by the cut it left at the target's edge (`overlaidCover`) — the one
 * record every reader of a target's covers asks, instead of a list per tag joined by membership. draw-order.ts builds
 * the found ones, standing.ts the overlaid one; the standing carries them (standing.ts#StandingFacts.covers) and names
 * the one it judged the target under by its record (standing.ts#Standing's and #PixelStanding's `covered`, the tap's
 * `moved`). This module owns the record, its few queries and how a sentence says it (`coverClause`).
 *
 * - `reach`: where it presses over the target — its rect, a pinned bar's reach run down to the screen's bottom, a
 *   floating tab bar's item raised by its bar's lift, or the whole screen for a presented layer's cover
 *   (draw-order.ts#Exposure.covers). What the target's `shows`, `largest` and `coverAtPoint` are judged against.
 * - `order`: what the tree tells of its order against the target (`CoverOrder`) — what a sentence names it as.
 * - `presented`: it is the SURFACE of a screen presented over the target's own (presentation.ts#PresentedOver: a
 *   dimming leaf, a sheet's form by shape, a marked presented layer's cover or a node of a marked `screen` layer) — no
 *   scroll moves the target out from under it (standing.ts#Remedy's `presented`). A flag beside the order, not an
 *   order of its own: it is asked of every cover, the order of the reading-order peers alone, and nothing keeps one
 *   node from being both; the remedy asks `presented` first, the sentence asks the order.
 */
export interface Cover {
  readonly node: UiNode;
  readonly reach: Rect;
  readonly order: CoverOrder;
  readonly presented: boolean;
  /** Set when it may be the target's own wrapper, listed beside it (listed-beside.ts#offsetWrapper): the sentence says so. */
  readonly mayBeWrapper?: true;
}

/**
 * What the tree tells of a cover's order against the target — the sentence's choice (`coverClause`), and the remedy's
 * for an order the listing does not give (standing.ts#Remedy's `unordered` and `seenOver`):
 * - `drawn`: drawn over it by the draw order — listed after it, a floating tab bar's item, a presented layer's cover, a heading
 *   listed before it in a run given in reading order (reading-order.ts#readingOrderOf);
 * - `untold`: one of the two controls of a run listed in READING order (`UiNode.readingOrder`) that overlap it, which
 *   of the two is on top not told (reading-order.ts#ReadingOrder's `unordered`);
 *   docs/bugs/2026-10-16-lab-ios-swiftui-menu-row-listed-in-reading-order-reads-covered-by-the-row-beneath.md
 * - `seenOver`: such a peer whose order a screenshot told, seen drawn over it (ui-tree/seen-order.ts);
 *   docs/adr/0024-the-eyes-tell-the-order-of-two-controls-listed-in-reading-order.md
 * - `overlaid`: drawn after it, laid flush across its top or bottom `edge`, where the tree's source cut its bounds
 *   (later-edges.ts#OverlaidEdge, Compose's dialect) — known by that cut alone, so a sentence says how far the target may
 *   run on under it is not told, never how much of it shows. Made only where the judgement found no cover of its
 *   own (`overlaidCover`): the `fully` stop where the exposure found none; the pixel assert where no cover paints a
 *   pixel it reads (draw-order.ts#paintsOver) — so there its node may also be among the exposure's covers, as one that
 *   paints none. Not a cover the draw order found (`drawOrderFound`).
 *   docs/bugs/2026-10-16-lab-android-fully-calls-a-row-under-a-pinned-button-fully-visible.md
 */
export type CoverOrder =
  | { readonly kind: 'drawn' }
  | { readonly kind: 'untold' }
  | { readonly kind: 'seenOver' }
  | { readonly kind: 'overlaid'; readonly edge: 'top' | 'bottom' };

/** The cover the tree shows only by the cut at the target's overlaid edge (`CoverOrder`'s `overlaid`, later-edges.ts#OverlaidEdge): `by`, pressing where it lies, the surface of no presented screen. */
export const overlaidCover = ({ by, edge }: { readonly by: UiNode; readonly edge: 'top' | 'bottom' }): Cover => ({ node: by, reach: { ...by.rect }, order: { kind: 'overlaid', edge }, presented: false });

/** Whether `cover` is one the draw order found (draw-order.ts#Exposure.covers) — every order but `overlaid`, which the cut alone shows. */
export const drawOrderFound = (cover: Cover): boolean => cover.order.kind !== 'overlaid';

/** The cover drawn on top at `point` — the last of `covers` whose reach contains it — or undefined. */
export const coverAtPoint = (covers: readonly Cover[], point: Point): Cover | undefined => covers.filter((c) => containsPoint(c.reach, point)).at(-1);

export const lastPresented = (covers: readonly Cover[]): Cover | undefined => covers.filter((c) => c.presented).at(-1);

/**
 * THE MARGIN TEXT — the suspicion, the tree's alone: `cover` may lie over nothing `target` draws, only over the margin
 * of its touch target. Compose dumps a control's semantics bounds, its touch target grown symmetrically to 48 dp
 * (`touchBoundsInRoot`), not what it draws, and lays the next field's title, or a field's error text, in that margin:
 * on the lab's form-keyboard after `back` phone is `55,1280 970x132` (it draws `55,1296 970x99`) and the next title
 * `vs.title` `55,1406 258x56` overlaps its dumped bottom by 6 px, 11 px below what it draws. The dump has no fact for the
 * drawn extent, so no tree rule can excuse it (ADR 0026: an allowance of 11 px would excuse a text over a Material
 * TextField's indicator line, whose dump is not padded; the 48-dp height needs the density ADR 0014 refused the draw
 * order). The eyes decide (ui-tree/eyes.ts#pairQuestion's `clear` pair, verify/eyes.ts#judgeClear); this only says
 * when to ask. All of:
 * 1. the tree's source pads touch targets (dialect.ts#TreeDialect.padsTouchTargets of `tree`, Compose's dialect) — the one reason a
 *    dumped rect holds an undrawn margin;
 * 2. `target` is a control, and the cover a `text` leaf (a role no control has): glyphs only, no touch;
 * 3. the cover crosses exactly one of the target's horizontal edges, its far end outside the target, and does not hold
 *    the target's centre (selectors.ts#tapPoint) — so what the tap presses never changes;
 * 4. it lies within the target's columns, narrower than it, leaving at least MARGIN_BESIDE_MIN of the target's own rows
 *    beside it on one side — what the eyes compare the overlap with; a cover as wide as the target is the cut and
 *    overlay family's (later-edges.ts), not this one;
 * 5. its order is `drawn`, and it is the surface of no presented screen.
 * Over every Android capture the tests carry it holds of the stacked Compose form cells' next titles and error texts
 * only, each 6–11 px clear of what its field draws (tests/ui-tree/eyes-margin.test.ts).
 * docs/adr/0026-a-text-in-a-controls-touch-margin-is-judged-by-the-eyes.md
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

/** Where a margin text (`marginText`) meets `target`: the horizontal edge it crosses, and how deep it lies over it — the rows the eyes judged (ui-tree/eyes.ts#ClearPair's `overlap`), as a sentence says them. */
export function marginBand(target: Rect, text: Rect): { readonly edge: 'top' | 'bottom'; readonly depth: number } {
  return text.y > target.y ? { edge: 'bottom', depth: target.y + target.height - text.y } : { edge: 'top', depth: text.y + text.height - target.y };
}

/**
 * The least width of the target's own rows beside a margin text (`marginText`'s rule 4, ui-tree/eyes.ts#ClearPair's
 * `beside`), in tree units: the judge's least readable strip (verify/region-colours.ts's FLANK_MIN_PX, 4 png px) at Android's one
 * png pixel per tree unit — the only source whose trees `marginText` holds of.
 */
export const MARGIN_BESIDE_MIN = 4;

/**
 * The two GRAMMARS a cover is said in (`coverClause`):
 * - `touch` — the target the subject, the clause what it lies under: the tap's refusal and move
 *   (interact/tap-judgement.ts) and `scroll_until`'s covered sentences (interact/scroll-text.ts); `centre` given, the
 *   cover is said to lie over the target's centre there (the point a tap presses).
 * - `pixel` — the cover the subject (`<cover> <clause>`), the pixel assert's covered miss (verify/pixel-text.ts): `at`
 *   the element's parenthetical as that sentence quotes it (`(element 51,470 300x64)`).
 */
export type CoverGrammar = { readonly of: 'touch'; readonly centre?: Point } | { readonly of: 'pixel'; readonly at: string };

/**
 * THE one choice of how a sentence says `cover` lies over the target — one case per order (`CoverOrder`), in each
 * grammar (`CoverGrammar`):
 * - `overlaid`: cut at that edge by it, which may run on under it (`cutAtLaterText`) — `meets the element's bottom
 *   edge (…), drawn after it — …` in the pixel's;
 * - `untold`: overlapping it, which is drawn on top not told (`ORDER_UNTOLD`);
 * - `seenOver`: drawn over it, as a screenshot shows (`SEEN_OVER`);
 * - `drawn`: drawn over it — `under <cover> at its centre (x,y), drawn over it` in the touch's.
 * One that may be the target's own wrapper (`Cover.mayBeWrapper`) is said to, after the clause: `MAY_BE_WRAPPER`.
 * A cover has one order, so the precedence among the orders is each judgement's rule, not this switch's: found first,
 * else overlaid — the `fully` stop names the overlaid cover only where the exposure found none, the pixel assert only
 * where no cover paints a pixel (standing.ts#fullyStanding, #pixelStanding).
 */
export function coverClause(cover: Cover, grammar: CoverGrammar): string {
  return `${orderClause(cover, grammar)}${cover.mayBeWrapper === true ? ` ${MAY_BE_WRAPPER}` : ''}`;
}

/** Why a cover may be none, and how to tell: the tree of React Native (listed-beside.ts) lists the two alike. */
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

/**
 * How a sentence says a node was cut at `edge` by `by`, drawn after it (`mayRunOnUnderText`): `cut at its bottom edge by
 * button id:lab.pinned-bar.continue (66,1956 948x154), drawn after it — the dump (Compose's, on Android) leaves out of a
 * node's bounds what a later node covers, so the rest of it may lie under that button`.
 */
export const cutAtLaterText = (edge: Edge, by: QuotedNode): string => `cut at its ${edge} edge by ${nodeText(by)}, drawn after it — ${mayRunOnUnderText(by, 'it')}`;

/**
 * THE one clause for a node the tree's source cut at a node drawn after it (Compose's dialect): `the dump (Compose's,
 * on Android) leaves out of a node's bounds what a later node covers, so the rest of it may lie under that button` —
 * `what` the node as its sentence names it (`it`, or `the element` in the pixel grammar, whose subject is the cover).
 * "May": the dump cannot say how far, nor tell a cut from a node that ends there. Said wherever that cut is the
 * evidence.
 */
const mayRunOnUnderText = (by: QuotedNode, what: 'it' | 'the element'): string =>
  `the dump (Compose's, on Android) leaves out of a node's bounds what a later node covers, so the rest of ${what} may lie under that ${by.role}`;

/** Why a cover whose order is `seenOver` is said to be drawn over the target though the tree does not order the two. */
const SEEN_OVER = 'as a screenshot shows (the two are listed in reading order)';

/** Why a cover whose order is `untold` is not said to be drawn over the target. */
const ORDER_UNTOLD = 'the two listed in reading order: which is drawn on top is not told';
