import { rectArea, sameRectWithinPixel, SCREEN_SIZED_FRACTION, type UiNode } from '../adapters/types.js';
import { containsPoint, overlapsPastSlack, rectWithin, rectWithinSlack } from './geometry.js';
import type { Placed } from './placed.js';
import { isInteractive, tapPoint } from './selectors.js';
import type { SeenOrder } from './seen-order.js';

/**
 * iOS lists a container's elements by their tops, AOSP a classic ViewGroup's children by location, so a node drawn on
 * top may be listed before what it covers.
 * docs/adr/0015-flat-list-reading-order-break.md
 */

export interface ReadingOrderAbout {
  readonly target: Placed;
  readonly ancestry: boolean;
  readonly contentFrom: number;
  readonly bottomChrome: ReadonlySet<Placed>;
  readonly drawn: (p: Placed) => boolean;
  readonly hiding: ReadonlySet<Placed>;
}

type ListingAbout = Omit<ReadingOrderAbout, 'drawn' | 'hiding'>;

function listsInReadingOrder(parent: UiNode): boolean {
  return parent.readingOrder === true;
}

export const listsOrderUntold = (parent: UiNode | undefined): boolean => parent !== undefined && listsInReadingOrder(parent) && parent.drawOrderTold !== true;

export function listsNestedReadingOrder(parent: Pick<Placed, 'node'>, ancestry: boolean): boolean {
  return ancestry && listsInReadingOrder(parent.node);
}

export interface ReadingOrder {
  readonly before: readonly Placed[];
  readonly unordered: ReadonlySet<Placed>;
  readonly seenOver: ReadonlySet<Placed>;
  readonly seenUnder: ReadonlySet<Placed>;
  readonly listedBefore: readonly Placed[];
  readonly coversAfter: ReadonlySet<Placed>;
}

export const NO_READING_ORDER: ReadingOrder = {
  before: [],
  unordered: new Set<Placed>(),
  seenOver: new Set<Placed>(),
  seenUnder: new Set<Placed>(),
  listedBefore: [],
  coversAfter: new Set<Placed>(),
};

/**
 * Where the source does not tell the draw order, a target pinned at the screen's bottom has none: it is drawn over
 * what scrolls under it, wherever listed.
 */
export function readingOrderOf(
  order: readonly Placed[],
  about: ReadingOrderAbout,
  pinnedTargets: () => ReadonlyMap<Placed, number>,
  seen: SeenOrder | undefined,
): ReadingOrder {
  const { target } = about;
  if (target.parent === undefined || !listsInReadingOrder(target.parent.node)) return NO_READING_ORDER;
  if (target.parent.node.drawOrderTold === true) return { ...NO_READING_ORDER, before: toldOver(order, target, target.parent.node) };
  const headings = headingsOver(order, target);
  const peers = peersOf(order, about, pinnedTargets, seen, new Set(headings));
  if ((headings.length === 0 && peers === NO_READING_ORDER) || pinnedTargets().has(target)) return NO_READING_ORDER;
  return { ...peers, before: [...headings, ...peers.before].sort((a, b) => a.at - b.at) };
}

/** `run.children` is in listed order, `at` in drawn order: listed before the target, drawn after it. */
function toldOver(order: readonly Placed[], target: Placed, run: UiNode): Placed[] {
  const listedBefore = new Set(run.children.slice(0, run.children.indexOf(target.node)));
  return order.filter((p) => p.at > target.at && p.parent === target.parent && listedBefore.has(p.node) && overlapsApart(p, target));
}

/** Which of the two is on top is not told, so this only names a control in a reply and is no cover (ADR 0015). */
export function controlBeneath(order: readonly Placed[], on: Placed, { ancestry, contentFrom, bottomChrome }: Omit<ListingAbout, 'target'>, screenArea: number): Placed | undefined {
  if (ancestry || !isInteractive(on.node) || on.at < contentFrom || bottomChrome.has(on)) return undefined;
  const liesOn = (p: Placed, under: Placed): boolean => rectWithin(p.node.rect, under.node.rect) && p.node.rect.y > under.node.rect.y;
  const under = order.slice(on.at + 1).find((p) => liesOn(on, p));
  if (under === undefined || !isInteractive(under.node) || bottomChrome.has(under) || rectArea(under.node.rect) >= screenArea * SCREEN_SIZED_FRACTION) return undefined;
  return order.slice(on.at + 1, under.at).every((p) => liesOn(p, under)) ? under : undefined;
}

const flatListChrome = ({ target, ancestry, contentFrom, bottomChrome }: ListingAbout): boolean =>
  !ancestry && (target.at < contentFrom || bottomChrome.has(target));

export const takesTap = (node: UiNode): boolean => node.clickable === true || isInteractive(node);

/**
 * Pinned is told by place alone, so a list's last row counts as pinned: a control lying whole on it still takes its
 * tap.
 */
export function controlsOn(order: readonly Placed[], about: ListingAbout, pinnedTargets: () => ReadonlyMap<Placed, number>): readonly Placed[] {
  const { target } = about;
  if (target.parent === undefined || !listsInReadingOrder(target.parent.node)) return [];
  const drawnOver = flatListChrome(about) || pinnedTargets().has(target);
  const on = (p: Placed): boolean => overlapsUnwrapped(p, target) && (!drawnOver || rectWithinSlack(p.node.rect, target.node.rect));
  const mayLieOver = (p: Placed): boolean => target.parent?.node.drawOrderTold !== true || p.at > target.at;
  return order.filter((p) => p.parent === target.parent && takesTap(p.node) && mayLieOver(p) && on(p));
}

function overlapsUnwrapped(p: Placed, target: Placed): boolean {
  const [a, t] = [p.node.rect, target.node.rect];
  return overlapsPastSlack(a, t) && !rectWithin(t, a) && !sameRectWithinPixel(a, t);
}

function overlapsApart(p: Placed, target: Placed): boolean {
  return overlapsUnwrapped(p, target) && !rectWithin(p.node.rect, target.node.rect);
}

/** SwiftUI lists a pinned section header before the rows it is drawn over. */
function headingsOver(order: readonly Placed[], target: Placed): Placed[] {
  return order.slice(0, target.at).filter((p) => p.parent === target.parent && p.node.heading === true && overlapsApart(p, target));
}

/**
 * Peers listed before the target count only when one of them holds its centre: siblings that merely touch its edges (a
 * shadow, a badge) would else cover it.
 * docs/adr/0024-the-eyes-tell-the-order-of-two-controls-listed-in-reading-order.md
 */
function peersOf(
  order: readonly Placed[],
  about: ReadingOrderAbout,
  pinnedTargets: () => ReadonlyMap<Placed, number>,
  seen: SeenOrder | undefined,
  headings: ReadonlySet<Placed>,
): ReadingOrder {
  const { target, ancestry, contentFrom, bottomChrome, drawn, hiding } = about;
  const t = target.node;
  if (flatListChrome(about)) return NO_READING_ORDER;
  // In idb's flat list controls only: it lists a modal, frame and all, before the screen beneath it.
  const nested = target.parent !== undefined && listsNestedReadingOrder(target.parent, ancestry);
  const peerOf = (p: Placed): boolean => (isInteractive(t) && isInteractive(p.node)) || (nested && drawn(p));
  const peers = order.filter(
    (p) =>
      p !== target &&
      p.parent === target.parent &&
      !headings.has(p) &&
      (ancestry ? !pinnedTargets().has(p) : p.at >= contentFrom && !bottomChrome.has(p)) &&
      (overlapsApart(p, target) || hiding.has(p)) &&
      peerOf(p),
  );
  if (peers.length === 0) return NO_READING_ORDER;
  const centre = tapPoint(t);
  const holdsCentre = (p: Placed): boolean => containsPoint(p.node.rect, centre);
  const peerSeen = (p: Placed): 'over' | 'under' | undefined => {
    const pair = seen?.between(p.node, t);
    return pair === undefined || pair.seen === 'untold' || pair.seen === 'clear' ? undefined : pair.seen;
  };
  const overIt = (p: Placed): boolean => peerSeen(p) === 'over';
  // A peer seen under the target still opens the gate: the eyes dropped that one pair, not the peers beside it.
  const listedBeforeAll = peers.filter((p) => p.at < target.at);
  const beforeInPlay = listedBeforeAll.some(holdsCentre) ? listedBeforeAll : [];
  const kept = peers.filter((p) => peerSeen(p) !== 'under');
  const listedBefore = kept.filter((p) => p.at < target.at);
  const before = beforeInPlay.length > 0 ? listedBefore : [];
  const after = kept.filter((p) => p.at > target.at && holdsCentre(p));
  const overlapping = [...before, ...after];
  // A peer clear of the centre stays the draw order's to judge, whatever was seen of it.
  const inPlay = [...beforeInPlay, ...peers.filter((p) => p.at > target.at && holdsCentre(p))];
  return {
    before,
    unordered: new Set(overlapping.filter((p) => !overIt(p))),
    seenOver: new Set(overlapping.filter(overIt)),
    seenUnder: new Set(inPlay.filter((p) => peerSeen(p) === 'under')),
    listedBefore,
    coversAfter: new Set(after),
  };
}
