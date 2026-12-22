import { rectArea, rectIntersection, STRUCTURAL_ROLES, type Rect, type UiNode } from '../adapters/types.js';
import type { Cover } from './cover.js';
import { dialectOf } from './dialect.js';
import { containsPoint } from './geometry.js';
import { nodeText, type QuotedNode } from './node-words.js';
import { wrapsSibling } from './placed.js';
import { listsNestedReadingOrder } from './reading-order.js';
import type { OrderSeen } from './seen-order.js';
import { isInteractive, tapPoint } from './selectors.js';

/**
 * LISTED BESIDE: what an app laid out as one inside the other, and the tree lists as siblings — React Native mounts the
 * children of a View that has a `testID` and no stacking context of its own beside it, so a target's own wrapper, or a
 * row's own link, reads as a node drawn over it (the cause, with React Native's source, and what was measured:
 * docs/adr/0015-flat-list-reading-order-break.md, its A230 amendment). Two shapes, each the tree's SUSPICION alone,
 * asked only in a nested run in reading order (reading-order.ts#listsNestedReadingOrder); a real cover can have either,
 * so neither excuses anything: the eyes are asked (ui-tree/eyes.ts#pairQuestion) and judge the pixels
 * (verify/eyes.ts#judgeOrder), and with no screenshot the refusal stands.
 *
 * - `ownWrapper`: a bare childless frame that holds the target — a pair whose order the listing does not tell;
 * - `linkOnRow`: a later sibling lying on a childless row — a cover whose order the listing does tell.
 *
 * Also how the replies name what was read as content (`ownContent`, `ownContentText`), and the clause for a wrapper no
 * question is asked of (`offsetWrapper`).
 */

/**
 * How far a view mounted beside its layout parent may end past it by rounding alone, in tree units: yoga rounds its
 * position in its parent, and its size between its absolute edges. Measured on the lab's rn-wrapper: 1 px (H, L), 2 px
 * through three more Views (D).
 */
const ROUNDING = 2;

/**
 * How far a link may reach past its row above, and below, as a share of the screen's shorter side: 6 dp of a phone 360
 * dp wide (18 px of 1080) — a 44-dp touch target centred on a 32-dp row, the lab's rn-row T (16 and 17 px at 2.75 px
 * per dp). A share, the density being untold (as draw-order.ts's label overhang).
 */
const LINK_OVERHANG = 6 / 360;

/** The nested run in reading order that lists `node`, in `tree` (its root); undefined when what lists it is none. */
function nestedRunOf(tree: UiNode, node: UiNode): UiNode | undefined {
  const { ancestry } = dialectOf(tree);
  const listing = (n: UiNode): UiNode | undefined => {
    if (n.children.includes(node)) return n;
    for (const c of n.children) {
      const found = listing(c);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const parent = listing(tree);
  return parent !== undefined && listsNestedReadingOrder({ node: parent }, ancestry) ? parent : undefined;
}

/** A frame that draws through nothing the tree lists: structural (labelled or not), and childless. */
const bareFrame = (n: UiNode): boolean => STRUCTURAL_ROLES.has(n.role) && n.children.length === 0;

/**
 * `peer` may be `node`'s OWN WRAPPER: a bare frame of the same nested run that holds it to within ROUNDING. Given with
 * the rects of the run's `others`, whose ink in the overlap is not the node's: a cover drawn in the screen's own colour,
 * its text listed beside it, shows that text there. Undefined when it is none.
 */
export function ownWrapper(tree: UiNode, node: UiNode, peer: UiNode): { readonly others: readonly Rect[] } | undefined {
  if (!bareFrame(peer) || !wrapsSibling(peer, node, ROUNDING)) return undefined;
  const run = nestedRunOf(tree, node);
  if (run === undefined || !run.children.includes(peer)) return undefined;
  return { others: run.children.filter((c) => c !== node && c !== peer).map((c) => c.rect) };
}

/**
 * The link of `row` that `cover` is, or is the text of — undefined when the shape is not that. All of:
 * 1. the row is childless and lies in a nested run in reading order, which lists the link AFTER it; the cover is that
 *    link or its own text leaf; its order is `drawn`, and it is the surface of no presented screen;
 * 2. the link is a structural frame or a text: no control (a button over a row keeps today's refusal), no picture;
 * 3. it lies in the row's columns, narrower than it; more than half of it over the row, so its middle too; at most LINK_OVERHANG past it above, and below;
 * 4. it does not hold the row's centre (selectors.ts#tapPoint) — so what a tap on the row presses never changes.
 * `screen` is the frame the standing was judged in.
 */
export function linkOnRow(tree: UiNode, row: UiNode, cover: Cover, screen: Rect): UiNode | undefined {
  if (cover.order.kind !== 'drawn' || cover.presented || row.children.length > 0) return undefined;
  const siblings = nestedRunOf(tree, row)?.children ?? [];
  const link = siblings.slice(siblings.indexOf(row) + 1).find((c) => c === cover.node || (c.children.includes(cover.node) && isTextLeaf(cover.node)));
  if (link === undefined || !(STRUCTURAL_ROLES.has(link.role) || isTextLeaf(link)) || isInteractive(link)) return undefined;
  return liesOnRow(link.rect, row.rect, LINK_OVERHANG * Math.min(screen.width, screen.height)) && !containsPoint(link.rect, tapPoint(row)) ? link : undefined;
}

const isTextLeaf = (n: UiNode): boolean => n.role === 'text' && n.children.length === 0;

/** `linkOnRow`'s rule 3: `link` lies on `row`, reaching past it by `overhang` at most above and below. */
function liesOnRow(link: Rect, row: Rect, overhang: number): boolean {
  const [linkBottom, rowBottom] = [link.y + link.height, row.y + row.height];
  const inColumns = link.x >= row.x && link.x + link.width <= row.x + row.width && link.width < row.width;
  const both = rectIntersection(link, row);
  return inColumns && both !== undefined && rectArea(both) * 2 > rectArea(link) && row.y - link.y <= overhang && linkBottom - rowBottom <= overhang;
}

/** What of `seen` was read as the target's own content (seen-order.ts#PairSeen's `clear` of a `link`), as a sentence names it: a link and its text once, by the text. */
export function ownContent(seen: readonly OrderSeen[]): UiNode[] {
  const links = seen.filter((s) => s.seen === 'clear' && s.link === true).map((s) => s.peer);
  return links.filter((l) => !links.some((other) => l.children.includes(other)));
}

/** How a reply names a node read as the target's own content, so that a misread shows: `text "Clear" (800,636 175x49) lies on it, read as its own content (…)`. */
export const ownContentText = (n: QuotedNode): string => `${nodeText(n)} lies on it, read as its own content (React Native lists a row's link beside the row)`;

/**
 * `peer` may be `node`'s wrapper though it does not hold it: a bare frame the app NAMED, in the same nested run (`run`,
 * their parent), on the same columns to within ROUNDING — a header pulled up past its wrapper's edge by a negative margin (the lab's
 * rn-wrapper O). No question is asked of it; the sentence says it may be (cover.ts#Cover.mayBeWrapper).
 */
export const offsetWrapper = (run: UiNode, ancestry: boolean, node: UiNode, peer: UiNode): boolean =>
  listsNestedReadingOrder({ node: run }, ancestry) &&
  bareFrame(peer) &&
  peer.identifier !== undefined &&
  Math.abs(peer.rect.x - node.rect.x) <= ROUNDING &&
  Math.abs(peer.rect.x + peer.rect.width - node.rect.x - node.rect.width) <= ROUNDING;
