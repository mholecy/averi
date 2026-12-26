import { rectIntersection, type Point, type Rect, type UiNode } from '../adapters/types.js';
import { axisOfEdge, EDGES, rectWithin, sameRectWithinPixel, type Edge } from './geometry.js';
import { isUntold } from './scroll-clips.js';
import { marginText, MARGIN_BESIDE_MIN } from './cover.js';
import { linkOnRow, ownWrapper, type OwnWrapper } from './listed-beside.js';
import { lookTold, type Look, type LookReading } from './look.js';
import { seenOrderOf, type OrderSeen, type SeenOrder } from './seen-order.js';
import type { FlushNeighbour } from './later-edges.js';
import type { PixelStanding, Scene, Standing } from './standing.js';
import { judgedScreen, type UsableScreen } from './usable-screen.js';

export const CLIP_LINE = 'clip line';
export type ClipLine = typeof CLIP_LINE;

export interface EyesEdge {
  readonly edge: Edge;
  readonly by: UiNode | ClipLine;
}

export interface EyesQuestion {
  readonly tree: UiNode;
  readonly node: UiNode;
  readonly region: Rect;
  readonly edges: readonly EyesEdge[];
}

/** A clip line is looked for, not suspected, so only a flush neighbour's edge is ever `unjudged`. */
export type EyesAnswer =
  | { readonly sees: 'own' }
  | { readonly sees: 'surface'; readonly edge: Edge; readonly by: UiNode | ClipLine; readonly depth: number; readonly surface: string; readonly own: string }
  | { readonly sees: 'unjudged'; readonly edge: Edge; readonly by: UiNode; readonly why: string };

export interface Eyes {
  readonly fully: (question: EyesQuestion) => Promise<EyesAnswer>;
  readonly order: (question: PairQuestion) => Promise<readonly OrderSeen[]>;
}

/**
 * A neighbour spanning the screen leaves nothing beside it to read its surface's colour from, so it is not asked about
 * (docs/adr/0013).
 */
export function eyesQuestion(scene: Scene, tree: UiNode, node: UiNode, screen: UsableScreen | undefined, claim: 'stop' | 'fully'): EyesQuestion | undefined {
  const box = judgedScreen(screen, tree).oriented;
  const flush: readonly EyesEdge[] = scene.flushNeighbours(node).filter((f) => !spansScreen(f, box));
  const clipLines = claim === 'fully' && isUntold(scene.clips.drawnIn(node)) ? EDGES.map((edge): EyesEdge => ({ edge, by: CLIP_LINE })) : [];
  const edges = [...flush, ...clipLines];
  if (edges.length === 0) return undefined;
  return { tree, node, region: scene.pixelRegion(node, screen), edges };
}

export function unseen(question: EyesQuestion, why: string): EyesAnswer {
  const first = question.edges.find((e): e is EyesEdge & { readonly by: UiNode } => e.by !== CLIP_LINE);
  return first === undefined ? { sees: 'own' } : { sees: 'unjudged', edge: first.edge, by: first.by, why };
}

function spansScreen({ edge, by }: FlushNeighbour, box: Rect): boolean {
  const r = by.rect;
  return axisOfEdge(edge) === 'vertical' ? r.x <= box.x && r.x + r.width >= box.x + box.width : r.y <= box.y && r.y + r.height >= box.y + box.height;
}

export type EyesFinding = Exclude<EyesAnswer, { readonly sees: 'own' }>;

export type SurfaceFinding = Extract<EyesAnswer, { readonly sees: 'surface' }>;

export interface EyesAsked {
  readonly region: Rect;
  readonly edges: readonly { readonly edge: Edge; readonly by: Rect | ClipLine }[];
}

export const askedOf = (question: EyesQuestion): EyesAsked => ({
  region: { ...question.region },
  edges: question.edges.map(({ edge, by }) => ({ edge, by: by === CLIP_LINE ? CLIP_LINE : { ...by.rect } })),
});

export const sameQuestion = (asked: EyesAsked, question: EyesQuestion): boolean =>
  sameRectWithinPixel(asked.region, question.region) &&
  asked.edges.length === question.edges.length &&
  question.edges.every(({ edge, by }, i) => {
    const was = asked.edges[i]!;
    if (was.edge !== edge) return false;
    return by === CLIP_LINE || was.by === CLIP_LINE ? by === was.by : sameRectWithinPixel(was.by, by.rect);
  });

export function reachesPoint({ edge, depth }: SurfaceFinding, region: Rect, point: Point): boolean {
  switch (edge) {
    case 'bottom':
      return region.y + region.height - depth <= point.y;
    case 'top':
      return region.y + depth > point.y;
    case 'right':
      return region.x + region.width - depth <= point.x;
    case 'left':
      return region.x + depth > point.x;
  }
}

export type OrderEyes = Pick<Eyes, 'order'>;

export async function pairsSeenBy(eyes: OrderEyes | undefined, question: PairQuestion): Promise<readonly OrderSeen[]> {
  return eyes === undefined ? [] : eyes.order(question);
}

export async function orderSeenBy(eyes: OrderEyes | undefined, question: PairQuestion): Promise<SeenOrder> {
  return seenOrderOf(question.node, await pairsSeenBy(eyes, question));
}

export async function judgedWithOrder<R extends LookReading, S extends Standing | PixelStanding>(
  look: Look<R>,
  node: UiNode,
  eyes: OrderEyes | undefined,
  judge: (look: Look<R>) => S | Promise<S>,
): Promise<S> {
  const first = await judge(look);
  const question = eyes === undefined ? undefined : pairQuestion(look.tree, node, first);
  return question === undefined ? first : judge(lookTold(look, await orderSeenBy(eyes, question)));
}

export interface OrderPair {
  readonly peer: UiNode;
  readonly overlap: Rect;
  /** Strips of the target beside the overlap that no other cover meets. */
  readonly nodeBands: readonly Rect[];
  readonly peerBands: readonly Rect[];
  /** The screen just outside the target by each band: a surface that runs on past the edge is not the target's own. */
  readonly nodeAround: readonly AroundStrip[];
  readonly peerAround: readonly AroundStrip[];
  /** The screen left and right of both, on the overlap's rows. */
  readonly beside: readonly Rect[];
  readonly wrapper?: OwnWrapper;
}

/** With `link`, `overlap` and `beside` are the whole link's box against the row, for its text too. */
export interface ClearPair {
  readonly peer: UiNode;
  readonly overlap: Rect;
  readonly beside: readonly Rect[];
  readonly link?: { readonly past: readonly PastStrip[] };
}

export interface PastStrip {
  readonly strip: Rect;
  readonly outside: readonly Rect[];
}

export type PairQuestion = OrderQuestion | ClearQuestion;

/** docs/adr/0024 */
export interface OrderQuestion {
  readonly asks: 'order';
  readonly tree: UiNode;
  readonly node: UiNode;
  readonly pairs: readonly OrderPair[];
}

/** docs/adr/0026; for a `link`, docs/adr/0024 */
export interface ClearQuestion {
  readonly asks: 'clear';
  readonly tree: UiNode;
  readonly node: UiNode;
  readonly pairs: readonly ClearPair[];
}

export function pairQuestion(tree: UiNode, node: UiNode, standing: Standing | PixelStanding): PairQuestion | undefined {
  if (standing.kind === 'covered' && standing.remedy.of === 'scroll') return clearQuestion(tree, node, standing.facts);
  if (standing.kind !== 'covered' || standing.remedy.of !== 'unordered' || standing.remedy.why !== undefined) return undefined;
  const { facts } = standing;
  const frame = facts.screen;
  const pairs = facts.covers.filter((c) => c.order.kind === 'untold').flatMap(({ node: peer }): OrderPair[] => {
    const both = rectIntersection(node.rect, peer.rect);
    const overlap = both === undefined ? undefined : rectIntersection(both, frame);
    if (overlap === undefined) return [];
    // A band another cover meets shows that cover.
    const others = facts.covers.filter((c) => c.node !== peer);
    const clear = (bands: readonly BandBeside[]): BandBeside[] =>
      bands.flatMap(({ band, around }) => {
        const on = rectIntersection(band, frame);
        return on === undefined || others.some((c) => rectIntersection(c.node.rect, on) !== undefined) ? [] : [{ band: on, around }];
      });
    const aroundOf = (bands: readonly BandBeside[]): AroundStrip[] =>
      bands.flatMap(({ around }) => around.flatMap(({ rect, against }) => {
        const on = rectIntersection(rect, frame);
        return on === undefined ? [] : [{ rect: on, against }];
      }));
    const nodeBands = clear(bandsBeside(node.rect, overlap));
    const peerBands = clear(bandsBeside(peer.rect, overlap));
    const left = Math.min(node.rect.x, peer.rect.x);
    const right = Math.max(node.rect.x + node.rect.width, peer.rect.x + peer.rect.width);
    const beside = [
      { x: frame.x, y: overlap.y, width: left - frame.x, height: overlap.height },
      { x: right, y: overlap.y, width: frame.x + frame.width - right, height: overlap.height },
    ].filter((r) => r.width > 0 && r.height > 0);
    const wrapper = ownWrapper(tree, node, peer);
    return [{ ...(wrapper !== undefined && { wrapper }), peer, overlap, nodeBands: nodeBands.map((b) => b.band), peerBands: peerBands.map((b) => b.band), nodeAround: aroundOf(nodeBands), peerAround: aroundOf(peerBands), beside }];
  });
  // Under a peer holding it whole, no band of the target shows for the eyes to know it by.
  if (pairs.length === 0 || pairs.some((p) => rectWithin(node.rect, p.peer.rect))) return undefined;
  return { tree, node, asks: 'order', pairs };
}

/** One cover the eyes cannot be asked about keeps the refusal, so nothing is asked of the rest. */
function clearQuestion(tree: UiNode, node: UiNode, facts: Standing['facts']): ClearQuestion | undefined {
  const pairs: ClearPair[] = [];
  for (const cover of facts.covers) {
    const link = linkOnRow(tree, node, cover, facts.screen);
    if (link === undefined && !marginText(cover, node, tree)) return undefined;
    const over = overlapBeside(node.rect, (link ?? cover.node).rect, facts.screen);
    if (over === undefined) return undefined;
    pairs.push({ peer: cover.node, ...over, ...(link !== undefined && { link: { past: pastRow(node.rect, link.rect, facts.screen) } }) });
  }
  return pairs.length === 0 ? undefined : { tree, node, asks: 'clear', pairs };
}

function overlapBeside(target: Rect, over: Rect, frame: Rect): { readonly overlap: Rect; readonly beside: readonly Rect[] } | undefined {
  const both = rectIntersection(target, over);
  const overlap = both === undefined ? undefined : rectIntersection(both, frame);
  if (overlap === undefined) return undefined;
  const beside = flanks(target, over, overlap, frame).filter((r) => r.width >= MARGIN_BESIDE_MIN);
  return beside.length === 0 ? undefined : { overlap, beside };
}

const flanks = (target: Rect, over: Rect, rows: Rect, frame: Rect): Rect[] =>
  [
    { x: target.x, y: rows.y, width: over.x - target.x, height: rows.height },
    { x: over.x + over.width, y: rows.y, width: target.x + target.width - (over.x + over.width), height: rows.height },
  ].flatMap((r) => rectIntersection(r, frame) ?? []);

function pastRow(row: Rect, link: Rect, frame: Rect): PastStrip[] {
  const rowBottom = row.y + row.height;
  return [
    { ...link, height: row.y - link.y },
    { ...link, y: rowBottom, height: link.y + link.height - rowBottom },
  ].flatMap((r) => {
    const strip = r.height <= 0 ? undefined : rectIntersection(r, frame);
    return strip === undefined ? [] : [{ strip, outside: flanks(row, link, strip, frame) }];
  });
}

/** `against` is the strip's edge that touches the control. */
export interface AroundStrip {
  readonly rect: Rect;
  readonly against: Edge;
}

interface BandBeside {
  readonly band: Rect;
  readonly around: readonly AroundStrip[];
}

function bandsBeside(r: Rect, overlap: Rect): BandBeside[] {
  const bottom = overlap.y + overlap.height;
  const right = overlap.x + overlap.width;
  const top = Math.max(r.y, overlap.y - overlap.height);
  const below = Math.min(r.y + r.height, bottom + overlap.height);
  const leftmost = Math.max(r.x, overlap.x - overlap.width);
  const rightmost = Math.min(r.x + r.width, right + overlap.width);
  const above = overlap.y - top;
  const under = below - bottom;
  const before = overlap.x - leftmost;
  const after = rightmost - right;
  const rows = (band: Rect, ahead: AroundStrip, d: number): BandBeside => ({
    band,
    around: [ahead, { rect: { x: r.x - d, y: band.y, width: d, height: band.height }, against: 'right' }, { rect: { x: r.x + r.width, y: band.y, width: d, height: band.height }, against: 'left' }],
  });
  const columns = (band: Rect, ahead: AroundStrip, d: number): BandBeside => ({
    band,
    around: [ahead, { rect: { x: band.x, y: r.y - d, width: band.width, height: d }, against: 'bottom' }, { rect: { x: band.x, y: r.y + r.height, width: band.width, height: d }, against: 'top' }],
  });
  return [
    rows({ x: overlap.x, y: top, width: overlap.width, height: above }, { rect: { x: overlap.x, y: r.y - above, width: overlap.width, height: above }, against: 'bottom' }, above),
    rows({ x: overlap.x, y: bottom, width: overlap.width, height: under }, { rect: { x: overlap.x, y: r.y + r.height, width: overlap.width, height: under }, against: 'top' }, under),
    columns({ x: leftmost, y: overlap.y, width: before, height: overlap.height }, { rect: { x: r.x - before, y: overlap.y, width: before, height: overlap.height }, against: 'right' }, before),
    columns({ x: right, y: overlap.y, width: after, height: overlap.height }, { rect: { x: r.x + r.width, y: overlap.y, width: after, height: overlap.height }, against: 'left' }, after),
  ].filter(({ band }) => band.width > 0 && band.height > 0);
}
