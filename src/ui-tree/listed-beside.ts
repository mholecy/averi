import { everyNode, STRUCTURAL_ROLES, type Rect, type UiNode } from '../adapters/types.js';
import type { Cover } from './cover.js';
import { dialectOf } from './dialect.js';
import { containsPoint } from './geometry.js';
import { nodeText, type QuotedNode } from './node-words.js';
import { fillsScreen, wrapsSibling } from './placed.js';
import { listsNestedReadingOrder } from './reading-order.js';
import type { OrderSeen, SeenAs } from './seen-order.js';
import { tapPoint } from './selectors.js';

/**
 * LISTED BESIDE: what an app laid out as one inside the other, and the tree lists as siblings, so that a target's own
 * wrapper, or a row's own link, reads as a node drawn over it. Why React Native's tree does, and what was measured:
 * docs/adr/0015-flat-list-reading-order-break.md, its A230 amendment. Two shapes, each the tree's SUSPICION alone, asked
 * only in a nested run in reading order (reading-order.ts#listsNestedReadingOrder) of a source measured to list that shape
 * so (dialect.ts#TreeDialect: `listsWrappersBeside`, `listsLinksBeside`); a real cover can have either, so neither excuses anything: the eyes are
 * asked (ui-tree/eyes.ts#pairQuestion) and judge the pixels (verify/listed-beside.ts), and with no screenshot the
 * refusal stands.
 *
 * - `ownWrapper`: a bare childless frame that holds the target — a pair whose order the listing does not tell;
 * - `linkOnRow`: a later sibling lying on a childless row — a cover whose order the listing does tell.
 *
 * Also how the replies name what was read as content (`ownContent`, `ownContentText`), and when a refusal says that the
 * cover may be a wrapper (`mayBeWrapper`).
 */

/**
 * How far a view mounted beside its layout parent may end past it by rounding alone, in tree units. Measured on the lab's rn-wrapper: 1 px (H, L), 2 px
 * through three more Views (D), all on Android. Under WDA frame-shown.ts reads a frame's size and what lies over it as
 * near, in points, though no such overrun was measured there: the captures of rn-wrapper and rn-row list whole points and
 * every wrapper ends where its content does. WDA rounds each origin and size on its own, a point's difference
 * (adapters/types.ts#sameRectWithinPixel); the second point is an allowance.
 */
export const ROUNDING = 2;

/**
 * How far a link may reach past its row above, and below, as a share of the screen's shorter side: 6 dp of a phone 360
 * dp wide (18 px of 1080) — a 44-dp touch target centred on a 32-dp row, the lab's rn-row T (16 and 17 px at 2.75 px
 * per dp). A share, the density being untold (as draw-order.ts's label overhang).
 */
const LINK_OVERHANG = 6 / 360;

/**
 * And as a share of the link's own height, for a screen a phone's share is too much of (a tablet 800 dp wide: 13 dp):
 * 7 dp of a 44-dp link.
 */
const LINK_OVERHANG_OF_LINK = 1 / 6;

/**
 * The nested run in reading order that lists `node`, in `tree` (its root), of a source that lists the shape asked about
 * (`lists`) beside; undefined when what lists it is none.
 */
function nestedRunOf(tree: UiNode, node: UiNode, lists: 'listsWrappersBeside' | 'listsLinksBeside'): UiNode | undefined {
  const beside = dialectOf(tree)[lists];
  const listing = (n: UiNode): UiNode | undefined => {
    if (n.children.includes(node)) return n;
    for (const c of n.children) {
      const found = listing(c);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const parent = listing(tree);
  return parent !== undefined && listsNestedReadingOrder({ node: parent }, beside) ? parent : undefined;
}

/** A frame that draws through nothing the tree lists: structural (labelled or not), and childless. */
export const bareFrame = (n: UiNode): boolean => STRUCTURAL_ROLES.has(n.role) && n.children.length === 0;

/**
 * What the judge reads the ink of a target in its own wrapper by: `others`, the rects of the run's other nodes, whose
 * ink in the overlap is not the target's, and `texts`, those of the target's own listed texts.
 */
export interface OwnWrapper {
  readonly others: readonly Rect[];
  readonly texts: readonly Rect[];
}

/**
 * `peer` may be `node`'s OWN WRAPPER: a bare frame of the same nested run that holds it to within ROUNDING. Undefined
 * when it is none.
 */
export function ownWrapper(tree: UiNode, node: UiNode, peer: UiNode): OwnWrapper | undefined {
  if (!bareFrame(peer) || !holds(peer, node)) return undefined;
  const run = nestedRunOf(tree, node, 'listsWrappersBeside');
  if (run === undefined || !run.children.includes(peer)) return undefined;
  const texts = [...everyNode(node)].filter((n) => n !== node && n.role === 'text' && Boolean(n.label?.trim()));
  const others = run.children.filter((c) => c !== node && c !== peer);
  return { others: others.map((o) => o.rect), texts: texts.map((t) => t.rect) };
}

/**
 * The link of `row` that `cover` is, or is the text of — undefined when the shape is not that. All of:
 * 1. the row is childless and lies in a nested run in reading order, which lists the link AFTER it; the cover is that
 *    link or its own text leaf; its order is `drawn`, and it is the surface of no presented screen;
 * 2. the link is a structural frame or a text: no control (a button over a row keeps today's refusal), no picture;
 * 3. it lies in the row's columns, and past the row, above and below, by at most LINK_OVERHANG of the screen and
 *    LINK_OVERHANG_OF_LINK of itself — so two thirds of it at least lie on the row;
 * 4. it does not hold the row's centre (selectors.ts#tapPoint) — so what a tap on the row presses never changes.
 * `screen` is the frame the standing was judged in.
 */
export function linkOnRow(tree: UiNode, row: UiNode, cover: Cover, screen: Rect): UiNode | undefined {
  if (cover.order.kind !== 'drawn' || cover.presented || row.children.length > 0) return undefined;
  const siblings = nestedRunOf(tree, row, 'listsLinksBeside')?.children ?? [];
  const isIt = (c: UiNode): boolean => c === cover.node || (c.children.includes(cover.node) && isTextLeaf(cover.node));
  const link = siblings.slice(siblings.indexOf(row) + 1).find(isIt);
  if (link === undefined || !(STRUCTURAL_ROLES.has(link.role) || isTextLeaf(link))) return undefined;
  const overhang = Math.min(LINK_OVERHANG * Math.min(screen.width, screen.height), LINK_OVERHANG_OF_LINK * link.rect.height);
  return liesOnRow(link.rect, row.rect, overhang) && !containsPoint(link.rect, tapPoint(row)) ? link : undefined;
}

const isTextLeaf = (n: UiNode): boolean => n.role === 'text' && n.children.length === 0;

/** `linkOnRow`'s rule 3: `link` lies on `row`, reaching past it by `overhang` at most above and below. */
function liesOnRow(link: Rect, row: Rect, overhang: number): boolean {
  const [linkBottom, rowBottom] = [link.y + link.height, row.y + row.height];
  const inColumns = link.x >= row.x && link.x + link.width <= row.x + row.width;
  return inColumns && row.y - link.y <= overhang && linkBottom - rowBottom <= overhang;
}

/**
 * A node on the target that the eyes read as the target's own — its row's link, or its wrapper — as a reply names it
 * (`N`: the node, or its quote).
 */
export interface OwnContent<N = UiNode> {
  readonly node: N;
  readonly as: Extract<SeenAs, 'link' | 'wrapper'>;
}

/**
 * What of `seen` was read as the target's own (seen-order.ts#SeenAs), a misread being possible: a link seen `clear`,
 * with its text once, by the text; a wrapper.
 */
export function ownContent(seen: readonly OrderSeen[]): OwnContent[] {
  const links = seen.filter((s) => s.as === 'link' && s.seen === 'clear').map((s) => s.peer);
  const wrappers = seen.filter((s) => s.as === 'wrapper').map((s) => s.peer);
  return [
    ...links.filter((l) => !links.some((other) => l.children.includes(other))).map((node) => ({ node, as: 'link' as const })),
    ...wrappers.map((node) => ({ node, as: 'wrapper' as const })),
  ];
}

const READ_AS: Readonly<Record<OwnContent['as'], string>> = {
  link: "its own content (React Native lists a row's link beside the row)",
  wrapper: "its own wrapper (React Native lists a View's wrapper beside it)",
};

/**
 * How a reply names a node read as the target's own, so that a misread shows:
 * `text "Clear" (800,636 175x49) lies on it, read as its own content (…)`.
 */
export const ownContentText = ({ node, as }: OwnContent<QuotedNode>): string => `${nodeText(node)} lies on it, read as ${READ_AS[as]}`;

/**
 * `peer` may be `node`'s own wrapper, for the refusal to say so (cover.ts#Cover.mayBeWrapper): a bare frame of the same
 * nested run (`run`, their parent) that holds it (`ownWrapper`'s shape, asked of the eyes, or refused for want of a
 * screenshot), or that the app NAMED and that lies on its columns to within ROUNDING — a header pulled up past its
 * wrapper's edge by a negative margin (the lab's rn-wrapper O), of which nothing is asked. Never one that fills the
 * screen (`screenArea`, placed.ts#fillsScreen): a loading layer, say. `besideListed`: the tree's `listsWrappersBeside`.
 */
export const mayBeWrapper = (run: UiNode, besideListed: boolean, node: UiNode, peer: UiNode, screenArea: number): boolean =>
  listsNestedReadingOrder({ node: run }, besideListed) && run.drawOrderTold !== true && bareFrame(peer) && !fillsScreen(peer.rect, screenArea) && (holds(peer, node) || (Boolean(peer.identifier) && onColumnsOf(peer, node)));

/** `wrapper` holds `node` to within ROUNDING. */
const holds = (wrapper: UiNode, node: UiNode): boolean => wrapsSibling(wrapper, node, ROUNDING);

const onColumnsOf = ({ rect: a }: UiNode, { rect: b }: UiNode): boolean => Math.abs(a.x - b.x) <= ROUNDING && Math.abs(a.x + a.width - b.x - b.width) <= ROUNDING;
