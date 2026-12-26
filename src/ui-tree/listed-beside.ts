import { everyNode, STRUCTURAL_ROLES, type Rect, type UiNode } from '../adapters/types.js';
import type { Cover } from './cover.js';
import { dialectOf } from './dialect.js';
import { containsPoint } from './geometry.js';
import { nodeText, type QuotedNode } from './node-words.js';
import { fillsScreen, wrapsSibling } from './placed.js';
import { listsNestedReadingOrder } from './reading-order.js';
import type { OrderSeen, SeenAs } from './seen-order.js';
import { tapPoint } from './selectors.js';

/** Tree units: React Native's wrappers overrun their content by up to 2 px of rounding. */
export const ROUNDING = 2;

/** 6 dp of a phone 360 dp wide, as a share of the shorter side: the tree does not tell its density. */
const LINK_OVERHANG = 6 / 360;

/** A share of the link's own height, for a tablet, where a share of the screen is too much. */
const LINK_OVERHANG_OF_LINK = 1 / 6;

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

export const bareFrame = (n: UiNode): boolean => STRUCTURAL_ROLES.has(n.role) && n.children.length === 0;

/** `others`: the run's other nodes, whose ink in the overlap is not the target's. */
export interface OwnWrapper {
  readonly others: readonly Rect[];
  readonly texts: readonly Rect[];
}

/** A suspicion only: a real cover can have this shape, so the eyes judge the pixels (docs/adr/0015). */
export function ownWrapper(tree: UiNode, node: UiNode, peer: UiNode): OwnWrapper | undefined {
  if (!bareFrame(peer) || !holds(peer, node)) return undefined;
  const run = nestedRunOf(tree, node, 'listsWrappersBeside');
  if (run === undefined || !run.children.includes(peer)) return undefined;
  const texts = [...everyNode(node)].filter((n) => n !== node && n.role === 'text' && Boolean(n.label?.trim()));
  const others = run.children.filter((c) => c !== node && c !== peer);
  return { others: others.map((o) => o.rect), texts: texts.map((t) => t.rect) };
}

/** A suspicion only, as `ownWrapper`. A link holding the row's centre is refused: a tap on the row would press it. */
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

function liesOnRow(link: Rect, row: Rect, overhang: number): boolean {
  const [linkBottom, rowBottom] = [link.y + link.height, row.y + row.height];
  const inColumns = link.x >= row.x && link.x + link.width <= row.x + row.width;
  return inColumns && row.y - link.y <= overhang && linkBottom - rowBottom <= overhang;
}

export interface OwnContent<N = UiNode> {
  readonly node: N;
  readonly as: Extract<SeenAs, 'link' | 'wrapper'>;
}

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

export const ownContentText = ({ node, as }: OwnContent<QuotedNode>): string => `${nodeText(node)} lies on it, read as ${READ_AS[as]}`;

/** Also a named frame on the node's columns: a header pulled past its wrapper's edge by a negative margin. */
export const mayBeWrapper = (run: UiNode, besideListed: boolean, node: UiNode, peer: UiNode, screenArea: number): boolean =>
  listsNestedReadingOrder({ node: run }, besideListed) && run.drawOrderTold !== true && bareFrame(peer) && !fillsScreen(peer.rect, screenArea) && (holds(peer, node) || (Boolean(peer.identifier) && onColumnsOf(peer, node)));

const holds = (wrapper: UiNode, node: UiNode): boolean => wrapsSibling(wrapper, node, ROUNDING);

const onColumnsOf = ({ rect: a }: UiNode, { rect: b }: UiNode): boolean => Math.abs(a.x - b.x) <= ROUNDING && Math.abs(a.x + a.width - b.x - b.width) <= ROUNDING;
