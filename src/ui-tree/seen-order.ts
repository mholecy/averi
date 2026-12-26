import type { UiNode } from '../adapters/types.js';

/**
 * From the node's side; `clear`: the peer paints nothing over the node where they overlap. Colours are hexes.
 * docs/adr/0024-the-eyes-tell-the-order-of-two-controls-listed-in-reading-order.md
 */
export type Seen =
  | { readonly seen: 'over' | 'under'; readonly overlap: string; readonly own: string; readonly other: string }
  | { readonly seen: 'clear'; readonly overlap: string; readonly beside: string }
  | { readonly seen: 'untold'; readonly why: string };

export type SeenAs = 'order' | 'wrapper' | 'margin' | 'link';

export type PairSeen = Seen & { readonly as: SeenAs };

export type OrderSeen = { readonly peer: UiNode } & PairSeen;

export interface SeenOrder {
  between(node: UiNode, other: UiNode): PairSeen | undefined;
  ownWrappers(node: UiNode): readonly OrderSeen[];
}

export function seenOrderOf(node: UiNode, seen: readonly OrderSeen[]): SeenOrder {
  return {
    between(a, b) {
      if (a === node) return withoutPeer(seen.find((s) => s.peer === b));
      if (b === node) return flipped(withoutPeer(seen.find((s) => s.peer === a)));
      return undefined;
    },
    ownWrappers: (asked) => (asked === node ? seen.filter((s) => s.as === 'wrapper') : []),
  };
}

const withoutPeer = (s: OrderSeen | undefined): PairSeen | undefined => {
  if (s === undefined) return undefined;
  const { peer: _, ...pair } = s;
  return pair;
};

/** `clear` says nothing the other way round: flipped, it would excuse the node as a cover of the peer. */
const flipped = (s: PairSeen | undefined): PairSeen | undefined => {
  if (s === undefined || s.seen === 'untold') return s;
  if (s.seen === 'clear') return undefined;
  return { as: 'order', seen: s.seen === 'over' ? 'under' : 'over', overlap: s.overlap, own: s.other, other: s.own };
};
