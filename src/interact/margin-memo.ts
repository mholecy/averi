import type { Rect, UiNode } from '../adapters/types.js';
import { sameRectWithinPixel, sameSizeWithinPixel } from '../ui-tree/geometry.js';
import { quoted, type QuotedNode } from '../ui-tree/node-words.js';
import type { ClearQuestion } from '../ui-tree/eyes.js';
import type { OrderSeen, PairSeen } from '../ui-tree/seen-order.js';
import type { Judged, TreeFacts } from './scroll-read.js';

/** docs/adr/0026-a-text-in-a-controls-touch-margin-is-judged-by-the-eyes.md, rules 6 and 8. */

declare const opaque: unique symbol;

export interface MarginMemo {
  readonly [opaque]: 'margin-memo';
}

const open = (memo: MarginMemo): readonly MarginAnswer[] => memo as unknown as readonly MarginAnswer[];
const close = (answers: readonly MarginAnswer[]): MarginMemo => answers as unknown as MarginMemo;

export function startMargin(): MarginMemo {
  return close([]);
}

interface PairAt {
  readonly target: Rect;
  readonly peer: Rect;
  readonly scrollView: Rect | undefined;
}

export interface Offset {
  readonly dx: number;
  readonly dy: number;
}

interface MarginAnswer {
  readonly peer: QuotedNode;
  readonly where: PairAt;
  readonly seen: PairSeen;
}

export type MarginKnown = { readonly ask: ClearQuestion } | { readonly told: readonly OrderSeen[]; readonly memo: MarginMemo };

export function seeMargin(memo: MarginMemo, question: ClearQuestion, answered: readonly OrderSeen[] | undefined, facts: TreeFacts): MarginKnown {
  const { node } = question;
  const scrollView = facts.scene.clips.cutChain(node)[0];
  const kept = question.pairs.flatMap(({ peer }): OrderSeen[] => {
    const seen = recall(memo, peer, { target: node.rect, peer: peer.rect, scrollView });
    return seen === undefined ? [] : [{ peer, ...seen }];
  });
  const unasked = question.pairs.filter(({ peer }) => !kept.some((k) => k.peer === peer));
  if (answered === undefined && unasked.length > 0 && !kept.some((k) => k.seen !== 'clear')) return { ask: { ...question, pairs: unasked } };
  const now = answered ?? [];
  return { told: [...kept, ...now], memo: remember(memo, now, node.rect, scrollView) };
}

/**
 * Undefined for a pair that has not moved: it may lie at the end of the content, which the strokes' own failures name.
 */
export function carriedCover(memo: MarginMemo, best: Judged, facts: TreeFacts): Offset | undefined {
  if (best.standing.kind !== 'covered') return undefined;
  const cover = best.standing.cover.node;
  const found = open(memo).find((kept) => about(kept, cover));
  return found === undefined ? undefined : carriedSince(found, { target: best.node.rect, peer: cover.rect, scrollView: facts.scene.clips.cutChain(best.node)[0] });
}

function about(kept: MarginAnswer, peer: UiNode): boolean {
  return kept.peer.identifier === peer.identifier && kept.peer.label === peer.label && sameSizeWithinPixel(kept.peer.rect, peer.rect);
}

function carriedSince(found: MarginAnswer, now: PairAt): Offset | undefined {
  return found.seen.seen === 'under' ? movedTogether(found.where, now) : undefined;
}

/**
 * The scroll view must have stayed put: one that moved itself also carries a text pinned over it, which the next stroke
 * may leave behind.
 */
function movedTogether(seen: PairAt, now: PairAt): Offset | undefined {
  if (seen.scrollView === undefined || now.scrollView === undefined || !sameRectWithinPixel(seen.scrollView, now.scrollView)) return undefined;
  const dx = now.target.x - seen.target.x;
  const dy = now.target.y - seen.target.y;
  if (Math.max(Math.abs(dx), Math.abs(dy)) <= 1) return undefined;
  const peerAlong = Math.abs(now.peer.x - seen.peer.x - dx) <= 1 && Math.abs(now.peer.y - seen.peer.y - dy) <= 1;
  return peerAlong && sameSizeWithinPixel(seen.target, now.target) && sameSizeWithinPixel(seen.peer, now.peer) ? { dx, dy } : undefined;
}

function recall(memo: MarginMemo, peer: UiNode, now: PairAt): PairSeen | undefined {
  const found = open(memo).find((kept) => about(kept, peer));
  if (found === undefined) return undefined;
  const where = sameRectWithinPixel(found.where.peer, now.peer) && sameRectWithinPixel(found.where.target, now.target);
  return where || carriedSince(found, now) !== undefined ? found.seen : undefined;
}

function remember(memo: MarginMemo, answered: readonly OrderSeen[], target: Rect, scrollView: Rect | undefined): MarginMemo {
  const now = answered.map(({ peer, ...seen }): MarginAnswer => ({ peer: quoted(peer), where: { target: { ...target }, peer: { ...peer.rect }, scrollView }, seen }));
  const before = open(memo).filter((kept) => !answered.some(({ peer }) => about(kept, peer)));
  return close([...before, ...now]);
}
