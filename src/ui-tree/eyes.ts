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

/**
 * THE EYES — two questions a screenshot answers where the tree cannot, one capture each (or one for both, asked of
 * one tree): does a surface the tree does not list lie over a `fully visible` claim's edge, or a clip line cut it
 * (`Eyes.fully`, below), and which of two controls the tree lists in reading order is drawn on top — or whether a
 * text in a control's touch margin, or a link lying on a row, paints a surface over it (`Eyes.order`,
 * `pairQuestion`: ADR 0024 and ADR 0026, after the first question's section). A third is asked only of a frame the
 * colour assert captures anyway — whether its region reads as the screen beside it, on a tree that tells no drawn
 * frame — and lives with its judge (verify/eyes.ts#apartOfFrame).
 *
 * THE EYES CONFIRM A FULLY CLAIM: the question a `fully visible` stop asks of the screenshot before it is claimed, and
 * the answer — the interface of the concept, here below interact/ (which asks) and verify/ (which looks:
 * verify/eyes.ts#eyesOn; the test adapters answer it from a captured png or a table).
 *
 * Why: the tree cannot see a surface that has no node. On the lab's `form-keyboard` (Android) the bar riding on the
 * IME draws 28 px of padding above its `Continue` and dumps no node for it; after one stroke `phone` lay flush with
 * `Continue` and `scroll_until` answered "fully visible after 1 swipe" while the bar's padding covered 18 px of the
 * field (ADR 0013's residual, the owner's decision of 2026-10-18 point 5:
 * docs/adr/0013-refuse-a-tap-on-a-sliver-cut-by-its-scroll-container.md). Pixels can see it.
 *
 * WHEN — the trigger, narrow on purpose (one screenshot, never on every round): only where a `fully visible` claim is
 * about to be made (a clean, settled stop: nothing clipped, nothing listed over it — interact/scroll-rounds.ts#round),
 * and only when the target has a FLUSH NEIGHBOUR (ui-tree/standing.ts#Scene.flushNeighbours): a node drawn after it,
 * outside its scroll view, laid flush against one of its edges, on a tree whose source cuts bounds at a later node
 * (Android's) — the one shape where a node-less surface around that node may lie over the target unseen — and only
 * of a neighbour NARROWER than the screen along its edge (`spansScreen`): a Scaffold's top app bar or bottom bar laid
 * full width beside a row leaves no screen beside it to read its surface's colour from, so the eyes could only answer
 * "could not tell"; there the tree's claim stands unasked (ADR 0013's residual). An ordinary stop asks nothing and
 * costs nothing.
 *
 * WHAT is asked (`EyesQuestion`): whether the target's frame, from each flush edge inward, shows the colour of the
 * surface AROUND that neighbour rather than its own — every edge on ONE screenshot, judged by verify/eyes.ts over THE
 * region a pixel measurement reads (ui-tree/standing.ts#Scene.pixelRegion).
 *
 * AND A CLIP LINE (`ClipLine`), on a tree that cannot tell where the target is drawn (ui-tree/scroll-clips.ts#DrawnUntold:
 * idb's flat list, which lists no scroll view) — only for a `fully: true` claim (`claim`), the one that promises every
 * edge drawn: every edge of the target is asked whether a band of it reads as THE SCREEN BESIDE IT, row for row, where
 * beside its drawn rows the screen reads otherwise — a scroll view's clip, past which what lies beneath shows. The
 * lab's `scroll-bounded` under idb: P `51,290 300x64`, cut at `upper`'s bottom (330), was "fully visible after 0
 * swipes"; its bottom 24 pt show the screen's white across its columns and beside them, above that line its blue
 * beside `upper`'s grey. One screenshot per such claim; the plain stop asks nothing (ADR 0010's residual 5: the tap,
 * the plain stop and the strokes are judged on the screen alone). A clip line is looked for, not suspected: where the
 * screenshot cannot tell (none taken, no plain screen beside the target), the claim stands as the tree's, unremarked —
 * `unseen`.
 * docs/bugs/2026-10-16-lab-ios-idb-lists-no-scroll-view-rows-past-its-clip-read-as-drawn.md
 *
 * One capture, unsettled by design: the stop it checks was settled by its tree reads, and a settled pair would double
 * the cost (ADR 0013, "Refined 2026-10-19", states the residual: a bar or an IME still animating could be misread).
 *
 * WHAT A REFUSAL KEEPS, and what a finding reaches — the module's too, so the round (interact/scroll-rounds.ts#round)
 * spells none of it: `EyesAsked` (`askedOf`), a question as asked, in rects; `sameQuestion`, a later question of the
 * same region and neighbours within a pixel — refused again with no second screenshot, nothing having moved; and
 * `reachesPoint`, whether a band the eyes saw reaches the point the next tap presses.
 */

/** A clip line the eyes look for at an edge of a target whose tree cannot tell where it is drawn (`EyesQuestion`'s doc). */
export const CLIP_LINE = 'clip line';
export type ClipLine = typeof CLIP_LINE;

/** An edge the eyes are asked about, and what lies there: a flush neighbour (later-edges.ts#FlushNeighbour's node), or a clip line looked for (`ClipLine`). */
export interface EyesEdge {
  readonly edge: Edge;
  readonly by: UiNode | ClipLine;
}

/** What the eyes are asked: the target, its region a pixel measurement reads, and the edges to judge — every edge judged, one screenshot. */
export interface EyesQuestion {
  /** The tree the stop was judged on — the png's scale is derived against it (verify/capture.ts#measuredFrameFor). */
  readonly tree: UiNode;
  readonly node: UiNode;
  /** THE region of the node a pixel measurement reads (ui-tree/standing.ts#Scene.pixelRegion). */
  readonly region: Rect;
  /**
   * Its flush neighbours narrower than the screen (ui-tree/standing.ts#Scene.flushNeighbours less `spansScreen`), then
   * — on a tree that cannot tell where it is drawn, for a `fully` claim — a clip line at each of its four edges; at
   * least one edge.
   */
  readonly edges: readonly EyesEdge[];
}

/**
 * What the eyes saw — over every edge of the question, one screenshot:
 * - `own`: the target's own colour runs to every edge (no band of a surface past the pixel slack) — the claim stands;
 * - `surface`: at `edge`, its `depth` tree units inward show `surface`, not `own`, its own — `by` a flush neighbour,
 *   the colour beside it: a surface the tree does not list lies over them; `by` a clip line, the screen's beside the
 *   band: the target is cut there by a scroll view the tree does not list (the deepest such band, when several edges
 *   show one);
 * - `unjudged`: at `edge` (the first edge that could not be told, when no edge showed a band), the screenshot could not
 *   tell (`why`: no screenshot, no plain surface beside the neighbour, the two colours too close to tell apart, the
 *   screen beside the target that surface's colour too…) — the reply says the tree's claim and that it was not checked;
 *   only a flush neighbour's edge is ever unjudged: a clip line is looked for, not suspected, so where it cannot be
 *   told the answer is `own` (verify/eyes.ts#judgeClipLine).
 */
export type EyesAnswer =
  | { readonly sees: 'own' }
  | { readonly sees: 'surface'; readonly edge: Edge; readonly by: UiNode | ClipLine; readonly depth: number; readonly surface: string; readonly own: string }
  | { readonly sees: 'unjudged'; readonly edge: Edge; readonly by: UiNode; readonly why: string };

/**
 * The eyes: two questions, each answered from one screenshot (verify/eyes.ts#eyesOn) — `fully`, a `fully visible`
 * claim's flush edges; `order`, which of two controls listed in reading order is drawn on top (one that may be the
 * other's own wrapper among them), or whether a text in a control's touch margin, or a link lying on a row, covers it
 * (`pairQuestion`), one answer per pair, never throwing (a failed screenshot is every pair `untold`, said why).
 */
export interface Eyes {
  readonly fully: (question: EyesQuestion) => Promise<EyesAnswer>;
  readonly order: (question: PairQuestion) => Promise<readonly OrderSeen[]>;
}

/**
 * The question a `fully visible` claim on `node` asks — `claim`, the stop that would make it: the plain stop's or
 * `fully: true`'s — or undefined when the trigger does not apply: no flush neighbour narrower than the screen, and no
 * clip line to look for (a `fully` claim on a node whose tree cannot tell where it is drawn, scroll-clips.ts#DrawnUntold).
 */
export function eyesQuestion(scene: Scene, tree: UiNode, node: UiNode, screen: UsableScreen | undefined, claim: 'stop' | 'fully'): EyesQuestion | undefined {
  const box = judgedScreen(screen, tree).oriented;
  const flush: readonly EyesEdge[] = scene.flushNeighbours(node).filter((f) => !spansScreen(f, box));
  const clipLines = claim === 'fully' && isUntold(scene.clips.drawnIn(node)) ? EDGES.map((edge): EyesEdge => ({ edge, by: CLIP_LINE })) : [];
  const edges = [...flush, ...clipLines];
  if (edges.length === 0) return undefined;
  return { tree, node, region: scene.pixelRegion(node, screen), edges };
}

/**
 * The answer when no screenshot could be judged (`why`: none taken, it failed, it did not decode): the first flush
 * neighbour's edge `unjudged` — the reply says the tree's claim and that it was not checked; with clip lines alone,
 * `own`: a clip line is looked for, not suspected, and the claim stands as the tree's.
 */
export function unseen(question: EyesQuestion, why: string): EyesAnswer {
  const first = question.edges.find((e): e is EyesEdge & { readonly by: UiNode } => e.by !== CLIP_LINE);
  return first === undefined ? { sees: 'own' } : { sees: 'unjudged', edge: first.edge, by: first.by, why };
}

/** The neighbour reaches both ends of the screen along its edge (across it for a top or bottom edge, down it for a side edge): nothing of the screen beside it. */
function spansScreen({ edge, by }: FlushNeighbour, box: Rect): boolean {
  const r = by.rect;
  return axisOfEdge(edge) === 'vertical' ? r.x <= box.x && r.x + r.width >= box.x + box.width : r.y <= box.y && r.y + r.height >= box.y + box.height;
}

export type EyesFinding = Exclude<EyesAnswer, { readonly sees: 'own' }>;

/** A finding of a band of a surface: what keeps a `fully: true` stop from being claimed, or a plain stop whose centre it reaches. */
export type SurfaceFinding = Extract<EyesAnswer, { readonly sees: 'surface' }>;

/** A question as asked, in rects (`askedOf`): its region and, edge by edge in order, the flush neighbour's rect or the clip line looked for — what a later question is compared with. */
export interface EyesAsked {
  readonly region: Rect;
  readonly edges: readonly { readonly edge: Edge; readonly by: Rect | ClipLine }[];
}

export const askedOf = (question: EyesQuestion): EyesAsked => ({
  region: { ...question.region },
  edges: question.edges.map(({ edge, by }) => ({ edge, by: by === CLIP_LINE ? CLIP_LINE : { ...by.rect } })),
});

/**
 * `question` is the SAME QUESTION as `asked`: its region and its edges, as many — each the same edge, its neighbour's
 * rect within a pixel or the same clip line — nothing moved, so the pixels did not, and the eyes would answer as before
 * (interact/scroll-rounds.ts#round's refused again).
 */
export const sameQuestion = (asked: EyesAsked, question: EyesQuestion): boolean =>
  sameRectWithinPixel(asked.region, question.region) &&
  asked.edges.length === question.edges.length &&
  question.edges.every(({ edge, by }, i) => {
    const was = asked.edges[i]!;
    if (was.edge !== edge) return false;
    return by === CLIP_LINE || was.by === CLIP_LINE ? by === was.by : sameRectWithinPixel(was.by, by.rect);
  });

/**
 * The band the eyes saw REACHES `point` along its edge's axis — measured from the edge of `region` (the question's)
 * inward by its depth. The round asks it of the centre the next tap presses (selectors.ts#tapPoint): the bar's padding
 * over a 42-px label 23 px deep from its bottom (1971–1993 of 1952–1993) reaches its centre at 1973.
 */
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

/**
 * THE EYES TELL THE ORDER OF TWO CONTROLS LISTED IN READING ORDER (ADR 0024): the second question.
 *
 * Why: SwiftUI lists a container's elements in reading order, by their tops, not in draw order, so of two controls of
 * such a run that overlap the tree cannot say which is drawn on top (cover.ts#CoverOrder's `untold`, ADR 0015
 * amended): the lab's menu row W (`51,448 300x64`, drawn on top) and the row C (`51,470`) beneath were BOTH refused, the
 * order not told. The screenshot tells it: W's teal fills the overlap and W's own band above it; C's band below it is
 * the blurred green (ΔE00 17.69 from the overlap, 0.00 between the overlap and W's band).
 * docs/bugs/2026-10-16-lab-ios-swiftui-menu-row-listed-in-reading-order-reads-covered-by-the-row-beneath.md
 *
 * WHEN — narrow, as the first question's trigger: only for a standing `covered` with remedy `unordered` (a cover the
 * listing does not order — ui-tree/standing.ts#Remedy), once per look, by the verbs that may act on the answer (the tap,
 * `scroll_until`'s stop, the pixel assert, which reuses the frame it captures anyway); a tree-only caller (one with no
 * eyes wired) asks nothing and keeps the untold order.
 *
 * AND A TEXT IN A CONTROL'S TOUCH MARGIN (`ClearPair`, ADR 0026): a standing `covered` with remedy `scroll` whose every
 * cover is a text the tree suspects lies in the target's touch margin only (cover.ts#marginText: Compose dumps a
 * control's touch target, past what it draws, and lays the next field's title there) asks, per cover, whether the text
 * paints anything over the target where they overlap. The answer `clear` (verify/eyes.ts#judgeClear: every pixel of the
 * overlap within EYES_SAME_DE of the target's own rows beside the text, at most OWN_PIXELS_MAX points' worth of strays)
 * excuses the cover (draw-order.ts's `seenClear` row); `under` or `untold` keep it — the eyes excuse a cover the tree's
 * order TELLS, so only on that strict match. The tap never asks it: the text holds no part of the target's centre
 * (marginText's rule 3), so no tap standing is covered by one. A LINK LYING ON A ROW is asked likewise
 * (listed-beside.ts#linkOnRow, its rule 4 the centre's), judged by verify/listed-beside.ts#judgeLink. One capture, unsettled for the tap and the stop: a frame
 * mid-animation reads a blend, which the judge cannot tell — the safe side.
 *
 * WHAT is asked (`PairQuestion`): per `unordered` cover of the target (a `peer`), where the two overlap and where each
 * shows ALONE next to that overlap — its clear bands, along the overlap's edges — and the screen beside the two on the
 * overlap's rows. The judge (verify/eyes.ts#judgeOrder) compares colours of the screenshot's own parts only — never a
 * declared colour — and each of its rules answers `untold` (ui-tree/seen-order.ts#PairSeen) wherever its evidence is
 * missing, which keeps the refusal (what one frame cannot tell apart at all: ADR 0024's residuals). The answer re-enters
 * the pure draw order as an input (ui-tree/seen-order.ts#seenOrderOf, draw-order.ts#drawOrder's `orderSeen`, through
 * ui-tree/look.ts#lookTold).
 *
 * ASKED BY ONE CYCLE (`judgedWithOrder`): judge the look, ask the question its standing asks (if any) once, judge again
 * on the look told the answer — the verbs supply only their purpose (the tap's standings, the pixel assert's region).
 * `scroll_until`'s pure reducer cannot await, so it asks by a step and its driver answers with what the eyes saw
 * (`pairsSeenBy`), the read judged again on `lookTold` of `seenOrderOf` (interact/scroll-read.ts#factsOf) — the same
 * conversion and the same told look; the reducer keeps what it saw of texts in the touch margin for the call
 * (interact/scroll-rounds.ts#State.marginKept).
 */

export type OrderEyes = Pick<Eyes, 'order'>;

/** What `eyes` saw of `question`'s pairs, as they answered; no eyes wired, nothing seen. */
export async function pairsSeenBy(eyes: OrderEyes | undefined, question: PairQuestion): Promise<readonly OrderSeen[]> {
  return eyes === undefined ? [] : eyes.order(question);
}

/** What `eyes` saw of `question`, as a look is told it (ui-tree/seen-order.ts#seenOrderOf of the question's node); no eyes wired, nothing seen — the listing's untold order. */
export async function orderSeenBy(eyes: OrderEyes | undefined, question: PairQuestion): Promise<SeenOrder> {
  return seenOrderOf(question.node, await pairsSeenBy(eyes, question));
}

/**
 * THE ORDER QUESTION'S CYCLE: `judge` (the verb's purpose) on `look`; when that standing of `node` asks the order
 * question (`pairQuestion`) and eyes are wired, they are asked ONCE and `judge` runs again on the look told what they
 * saw (ui-tree/look.ts#lookTold) — that standing is the answer. Otherwise the first standing, nothing asked.
 */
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

/** One pair the eyes are asked to order: the target against `peer`, in tree units. */
export interface OrderPair {
  /** The `untold` cover of the target (cover.ts#CoverOrder): its order against the target the listing does not give. */
  readonly peer: UiNode;
  /** Where the two overlap, in the frame the standing was judged in. */
  readonly overlap: Rect;
  /** The target's clear bands: the strips of it beside the overlap, outside the peer, along each edge of the overlap it reaches past (each at most the overlap's own depth on that axis), none meeting another cover of it. Empty: none. */
  readonly nodeBands: readonly Rect[];
  /** The peer's clear bands, likewise: the strips of it beside the overlap, outside the target. */
  readonly peerBands: readonly Rect[];
  /**
   * What lies AROUND the target beside each of its clear bands: the strips of the screen just outside its rect — past
   * the edge the band faces, and on the band's rows (columns) past its two side edges — each as deep as the band
   * (`bandsBeside`): where a control that draws nothing there shows the same surface as in its band (a text-only
   * button over a card: the card runs on past its edge, ahead or sideways). Empty: none on the screen.
   */
  readonly nodeAround: readonly AroundStrip[];
  /** What lies around the peer beside each of its clear bands, likewise. */
  readonly peerAround: readonly AroundStrip[];
  /** The screen beside the two on the overlap's rows — left of both, right of both: what a band showing the screen's own colour is told by (a control that may draw nothing there). */
  readonly beside: readonly Rect[];
  /** Set when the peer may be the target's own wrapper (listed-beside.ts#ownWrapper): the judge first asks whether the peer paints anything at all. */
  readonly wrapper?: OwnWrapper;
}

/**
 * One text the eyes are asked whether it paints anything over the target where they overlap (cover.ts#marginText), in
 * tree units: `overlap` the two's intersection in the standing's frame; `beside` the target's own rows of the overlap,
 * left and right of the text inside the target, each at least MARGIN_BESIDE_MIN wide — what the overlap must match.
 * Or, with `link`, one node of a link lying on a row (listed-beside.ts#linkOnRow): `overlap` and `beside` are the
 * LINK's box against the row, for its text too, and `link` its strips past the row's top and bottom edges.
 */
export interface ClearPair {
  readonly peer: UiNode;
  readonly overlap: Rect;
  readonly beside: readonly Rect[];
  readonly link?: { readonly past: readonly PastStrip[] };
}

/** Where a link reaches past its row's top or bottom edge (`strip`), and the screen beside it there, over the row's own columns (`outside`): a link that paints a surface of its own shows it in the strip. */
export interface PastStrip {
  readonly strip: Rect;
  readonly outside: readonly Rect[];
}

/**
 * The question the eyes are asked of one target's pairs (`Eyes.order`, `pairQuestion`): its tree (the png's scale is
 * derived against it, verify/capture.ts#measuredFrameFor), the target and its pairs — every pair of one kind, as one
 * standing asks it: which of two controls listed in reading order is on top (`OrderQuestion`), or whether the texts in
 * its touch margin and the links lying on it cover it (`ClearQuestion`).
 */
export type PairQuestion = OrderQuestion | ClearQuestion;

/** Which of the target and each peer the listing does not order is drawn on top, a peer that may be the target's own wrapper among them (`OrderPair.wrapper`; ADR 0024). */
export interface OrderQuestion {
  readonly asks: 'order';
  readonly tree: UiNode;
  readonly node: UiNode;
  readonly pairs: readonly OrderPair[];
}

/** Whether each text in the target's touch margin paints anything over it (ADR 0026), and each link lying on it a surface of its own (`ClearPair.link`; ADR 0024, its A230 amendment). */
export interface ClearQuestion {
  readonly asks: 'clear';
  readonly tree: UiNode;
  readonly node: UiNode;
  readonly pairs: readonly ClearPair[];
}

/**
 * The question `standing` of `node` asks the eyes — when it is `covered` with remedy `unordered` (a cover the listing
 * does not order, ui-tree/standing.ts#Remedy) and not yet looked at (no `why`), the order pairs, unless one such cover
 * holds the target whole, which no screenshot tells; when it is `covered`
 * with remedy `scroll` and every cover is a margin text or a link on a row (`clearQuestion`), the clear pairs — or undefined: every other
 * standing asks nothing. Its pairs are judged in its frame (`facts.screen`).
 */
export function pairQuestion(tree: UiNode, node: UiNode, standing: Standing | PixelStanding): PairQuestion | undefined {
  if (standing.kind === 'covered' && standing.remedy.of === 'scroll') return clearQuestion(tree, node, standing.facts);
  if (standing.kind !== 'covered' || standing.remedy.of !== 'unordered' || standing.remedy.why !== undefined) return undefined;
  const { facts } = standing;
  const frame = facts.screen;
  const pairs = facts.covers.filter((c) => c.order.kind === 'untold').flatMap(({ node: peer }): OrderPair[] => {
    const both = rectIntersection(node.rect, peer.rect);
    const overlap = both === undefined ? undefined : rectIntersection(both, frame);
    if (overlap === undefined) return [];
    // A band another cover of the target meets shows that cover, not the control it is a band of.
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
  // Under a peer that holds it whole no band of the target shows for the eyes to know it by: that cover stands, whatever
  // they would see of the others.
  if (pairs.length === 0 || pairs.some((p) => rectWithin(node.rect, p.peer.rect))) return undefined;
  return { tree, node, asks: 'order', pairs };
}

/**
 * The clear question of a `covered` stand of `node` (`ClearPair`): one pair per cover, when every cover of `facts` is a
 * margin text (cover.ts#marginText) or a node of a link on the row `node` is (listed-beside.ts#linkOnRow), whose overlap
 * and own rows beside it lie in the frame — else undefined: a cover the eyes cannot be asked about stands, and with it
 * the standing, so asking of the rest would cost a screenshot for nothing.
 */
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

/** Where `over` lies over `target` in `frame`, and the target's own rows beside it, each at least MARGIN_BESIDE_MIN wide; undefined when either is missing. */
function overlapBeside(target: Rect, over: Rect, frame: Rect): { readonly overlap: Rect; readonly beside: readonly Rect[] } | undefined {
  const both = rectIntersection(target, over);
  const overlap = both === undefined ? undefined : rectIntersection(both, frame);
  if (overlap === undefined) return undefined;
  const beside = flanks(target, over, overlap, frame).filter((r) => r.width >= MARGIN_BESIDE_MIN);
  return beside.length === 0 ? undefined : { overlap, beside };
}

/** `target`'s columns left and right of `over`, on the rows of `rows`, in `frame`. */
const flanks = (target: Rect, over: Rect, rows: Rect, frame: Rect): Rect[] =>
  [
    { x: target.x, y: rows.y, width: over.x - target.x, height: rows.height },
    { x: over.x + over.width, y: rows.y, width: target.x + target.width - (over.x + over.width), height: rows.height },
  ].flatMap((r) => rectIntersection(r, frame) ?? []);

/** The strips of `link` past `row`'s top and bottom edges (`PastStrip`), in `frame`. */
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

/**
 * A strip of the screen around a control (`OrderPair.nodeAround`, `peerAround`): its rect, and which of its edges lies
 * against the control — the judge reads the whole strip and its thin slice against the control (verify/eyes.ts
 * #judgeOrder), so a surface that runs on only two png pixels past the control's edge is seen too.
 */
export interface AroundStrip {
  readonly rect: Rect;
  readonly against: Edge;
}

/**
 * A strip of a control beside the overlap (`band`), and the strips of the screen just outside the control around it
 * (`around`): past the edge the band faces, and on the band's own rows (columns) past the control's two side edges —
 * where a surface showing through a control that draws nothing there runs on, ahead or sideways.
 */
interface BandBeside {
  readonly band: Rect;
  readonly around: readonly AroundStrip[];
}

/**
 * The strips of `r` beside `overlap` (a part of it): above, below, left and right of the overlap, on its columns or
 * rows, where `r` reaches past it — each no deeper than the overlap on that axis, so the band read is the one next to it.
 * Outside the other control by construction: the overlap is the two's intersection, so where `r` reaches past an edge of
 * it, the other does not. Each with what lies AROUND `r` (`BandBeside.around`): the strip just outside `r` past the
 * edge the band faces, across the band, and the two strips on the band's rows (columns) just past `r`'s side edges —
 * each as deep as the band.
 */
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
