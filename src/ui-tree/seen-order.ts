import type { UiNode } from '../adapters/types.js';

/**
 * THE ORDER SEEN: what one screenshot showed of a node against a peer it overlaps — which of two controls a listing in
 * READING order does not order is drawn on top in their overlap (cover.ts#CoverOrder's `untold`;
 * docs/adr/0015-flat-list-reading-order-break.md, amended), or whether a text laid in a control's touch margin paints
 * anything over it there (cover.ts#marginText; docs/adr/0026-a-text-in-a-controls-touch-margin-is-judged-by-the-eyes.md),
 * or whether a link lying on a row is its own content (listed-beside.ts#linkOnRow; ADR 0024, its A230 amendment).
 * The eyes' second question answers all three (ui-tree/eyes.ts#Eyes.order, judged by verify/eyes.ts#judgeOrder); this module
 * holds the answer as the draw order takes it — an INPUT of the pure draw order (draw-order.ts#drawOrder's `orderSeen`),
 * so the draw order stays synchronous and replayable, and a tree-only caller, which hands in none, keeps the listing's
 * order.
 *
 * Why: SwiftUI lists a container's elements in reading order, by their tops — the lab's menu row W (`51,448 300x64`,
 * drawn on top by `zIndex`) listed before the row C (`51,470`) it is drawn over. The tree has no tell of which is on
 * top; the screenshot has: W's colour fills the overlap and W's own clear band, C's band beside it is another colour.
 * docs/bugs/2026-10-16-lab-ios-swiftui-menu-row-listed-in-reading-order-reads-covered-by-the-row-beneath.md
 * docs/adr/0024-the-eyes-tell-the-order-of-two-controls-listed-in-reading-order.md
 */

/**
 * What the screenshot showed of a node against ONE peer it overlaps, from the node's side:
 * - `over`: the node is drawn over the peer — the overlap shows the node's own colour (`own`), not the peer's (`other`);
 * - `under`: the peer is drawn over the node — the overlap shows the peer's colour;
 * - `clear`: the peer paints nothing over the node where they overlap — every pixel of the overlap is the colour of the
 *   node's own rows beside the peer (`beside`; `overlap` the overlap's): a text in the node's touch margin, drawn past
 *   what the node draws (draw-order.ts's `seenClear` row excuses it) — or, of a `link`, the node's own colour runs on
 *   under the peer's ink, and the peer shows no surface of its own past the node's edge;
 * - `untold`: the screenshot could not tell (`why`: the two look alike, a band shows the screen's own colour, no
 *   screenshot…) — the listing's order stands, and the sentence says why.
 * The colours are hexes, as the sentences and tests quote them.
 */
export type Seen =
  | { readonly seen: 'over' | 'under'; readonly overlap: string; readonly own: string; readonly other: string }
  | { readonly seen: 'clear'; readonly overlap: string; readonly beside: string }
  | { readonly seen: 'untold'; readonly why: string };

/**
 * What the peer was judged AS, which the sentences name it by:
 * - `order`: one of two controls the listing does not order (ui-tree/eyes.ts#OrderPair);
 * - `wrapper`: the node's own wrapper, painting nothing (verify/listed-beside.ts#judgeWrapper), said only with `over` —
 *   some covers pass that rule too, so the replies name the peer;
 * - `margin`: a text in the node's touch margin (cover.ts#marginText);
 * - `link`: a row's link (listed-beside.ts#linkOnRow).
 */
export type SeenAs = 'order' | 'wrapper' | 'margin' | 'link';

/** What was seen of a pair (`Seen`), and as what the peer was judged. */
export type PairSeen = Seen & { readonly as: SeenAs };

/** One answer of the eyes' order question: the peer, and what was seen of the node against it (`PairSeen`). */
export type OrderSeen = { readonly peer: UiNode } & PairSeen;

/** The order seen, as the draw order asks it: what was seen of `node` against `other`, from `node`'s side — undefined for a pair not looked at. */
export interface SeenOrder {
  between(node: UiNode, other: UiNode): PairSeen | undefined;
  /** The peers read as `node`'s own wrapper (`SeenAs`): no cover, but what a reply names. */
  ownWrappers(node: UiNode): readonly OrderSeen[];
}

/** `seen` (the eyes' answers about `node`, one per peer) as the draw order asks it — either way round, by node identity of ONE tree. */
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

/**
 * What was seen of a pair, from the other side: `untold` as it is; `clear` nothing — that the peer paints nothing over
 * the node says nothing of what the node paints over the peer, and read the other way it would excuse the node as a
 * cover of the peer.
 */
const flipped = (s: PairSeen | undefined): PairSeen | undefined => {
  if (s === undefined || s.seen === 'untold') return s;
  if (s.seen === 'clear') return undefined;
  return { as: 'order', seen: s.seen === 'over' ? 'under' : 'over', overlap: s.overlap, own: s.other, other: s.own };
};
