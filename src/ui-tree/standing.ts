import { rectArea, rectIntersection, rectsOverlap, SCREEN_SIZED_FRACTION, type DeviceScreen, type Point, type Rect, type UiNode } from '../adapters/types.js';
import { dialectOf } from './dialect.js';
import { drawOrder, type CentreControl, type DrawOrder, type Exposure } from './draw-order.js';
import { coverAtPoint, lastPresented, overlaidCover, type Cover } from './cover.js';
import { laterEdgesIn, type FlushNeighbour, type LaterEdges, type PinnedEdge } from './later-edges.js';
import type { MarkedLayer, PresentedPress } from './presentation.js';
import type { OrderSeen, SeenOrder } from './seen-order.js';
import {
  aboveNavigationBand,
  across,
  axisOfEdge,
  belowStatusBand,
  statusBandOn,
  clearOfSystemBands,
  clippedEdges,
  containsPoint,
  EDGES,
  overlapsPastSlack,
  PIXEL_OVERLAP_SLACK,
  rectWithin,
  rectCentre,
  sameRect,
  visibleFractionInViewport,
  type Edge,
} from './geometry.js';
import {
  clipsOf,
  drawnPart,
  toldFrame,
  type Clips,
  type Cut,
  type Drawn,
  type DrawnFrame,
} from './scroll-clips.js';
import type { KeyboardLine } from './keyboard-position.js';
import { isInteractive, tapPoint } from './selectors.js';
import { failsOpen, judgedScreen, type UsableScreen } from './usable-screen.js';

/**
 * WDA lists a scroll view's content at its laid-out rect, uiautomator sometimes past the frame too: where the tree
 * tells its scroll views, only the part they draw is judged. docs/adr/0010-pixel-assert-keyboard-first.md
 */
export interface Scene {
  readonly order: DrawOrder;
  readonly orderSeen?: SeenOrder;
  readonly clips: Clips;
  standing(node: UiNode, screen: UsableScreen | undefined, purpose: PixelPurpose): PixelStanding;
  standing(node: UiNode, screen: UsableScreen | undefined, purpose: TapPurpose): TapStanding;
  standing(node: UiNode, screen: UsableScreen | undefined, purpose: TouchPurpose): Standing;
  standing(node: UiNode, screen: UsableScreen | undefined, purpose: Purpose): Standing | PixelStanding;
  /** The pixel standing judges over this region and the sampler must read the same one. */
  pixelRegion(node: UiNode, screen: UsableScreen | undefined): Rect;
  presentedAt(point: Point, target?: UiNode): PresentedPress | undefined;
  flushNeighbours(node: UiNode): readonly FlushNeighbour[];
  pinnedEdges(node: UiNode): readonly PinnedEdge[];
}

export type Purpose = TouchPurpose | PixelPurpose;

export type TouchPurpose = { readonly of: 'stop' | 'fully'; readonly keyboardTop?: KeyboardLine } | TapPurpose;

export type TapPurpose = { readonly of: 'tap'; readonly keyboardTop?: KeyboardLine };

export type PixelPurpose = { readonly of: 'pixel'; readonly reads: PixelRegionOf; readonly glyphs: boolean; readonly keyboardTop?: KeyboardLine };

export type PixelRegionOf = (rect: Rect, box: Rect) => Rect;

type PixelRead = Omit<PixelPurpose, 'reads'> & { readonly reads: Rect };

type JudgedBoxes = Pick<UsableScreen, 'box' | 'boxes' | 'statusBand' | 'sidewaysStatusBand' | 'navigationBand'>;

export type SystemBar = { readonly edge: 'top'; readonly bottom: number } | { readonly edge: 'bottom'; readonly top: number };

export type NavigationBar = Extract<SystemBar, { readonly edge: 'bottom' }>;

type StatusBar = Extract<SystemBar, { readonly edge: 'top' }>;

export interface StandingFacts {
  readonly centre: Point;
  readonly screen: Rect;
  readonly visible: number;
  /** `visible` is then an upper bound: the source cut the rect at the screen's edge. */
  readonly unknownPast?: readonly Edge[];
  readonly clipped: readonly Edge[];
  readonly covers: readonly Cover[];
  readonly centreCover?: Cover;
  readonly centreExcused: readonly UiNode[];
  readonly centreControl?: CentreControl;
  readonly peersSeen?: readonly OrderSeen[];
  readonly shows: number;
  readonly minPiece?: number;
  readonly sliver?: Cut;
  readonly drawn?: Rect;
  readonly listedWhereItLies?: true;
}

/**
 * The first case that holds wins, `presented` first: no scroll moves a node out from under a presented screen.
 * docs/adr/0018-a-later-stacked-screen-layer-covers-the-screen-beneath.md
 */
export type Remedy =
  | { readonly of: 'presented'; readonly cover?: Cover; readonly layer?: MarkedLayer }
  | { readonly of: 'unordered'; readonly why?: string }
  | { readonly of: 'seenOver' }
  | { readonly of: 'bothPinned'; readonly under: UiNode }
  | { readonly of: 'keyboard' }
  | { readonly of: 'fixed'; readonly what: 'screen' | 'header' | 'footer' | 'root' }
  | { readonly of: 'pinned' }
  | { readonly of: 'stuck' }
  | { readonly of: 'scroll' };

export type RemedyCase<O extends Remedy['of']> = Extract<Remedy, { readonly of: O }>;

export type NoScrollRemedy = RemedyCase<'unordered' | 'seenOver' | 'bothPinned'>;

export const noScrollHelps = (remedy: Remedy): remedy is NoScrollRemedy => remedy.of === 'unordered' || remedy.of === 'seenOver' || remedy.of === 'bothPinned';

export type ScrollableRemedy = RemedyCase<'pinned' | 'stuck' | 'scroll'>;

interface TouchRemedies {
  readonly offScreen: RemedyCase<'presented' | 'scroll'>;
  readonly systemBar: RemedyCase<'presented'> | ScrollableRemedy;
  readonly clipped: RemedyCase<'presented' | 'scroll'>;
  readonly cut: RemedyCase<'presented' | 'bothPinned' | 'scroll'>;
  readonly covered: RemedyCase<'presented' | 'unordered' | 'seenOver' | 'bothPinned' | 'scroll'>;
  readonly underKeyboard: RemedyCase<'presented' | 'keyboard'>;
}

interface PixelRemedies {
  readonly offScreen: RemedyCase<'presented' | 'scroll'>;
  readonly systemBar: RemedyCase<'presented' | 'fixed'> | ScrollableRemedy;
  readonly cut: RemedyCase<'presented' | 'scroll'>;
  readonly covered: RemedyCase<'presented' | 'unordered' | 'seenOver' | 'fixed' | 'bothPinned'> | ScrollableRemedy;
  readonly underKeyboard: RemedyCase<'presented' | 'keyboard'>;
}

type Remedied<K extends { readonly kind: string }, M> = K extends { readonly kind: 'reachable' } ? K : K & { readonly remedy: M[K['kind'] & keyof M] };

type TouchKind =
  | { readonly kind: 'reachable'; readonly at: Point; readonly moved?: { readonly piece: Rect; readonly cover: Cover; readonly aboveKeyboard: boolean } }
  | { readonly kind: 'offScreen'; readonly at: Point; readonly visible: number; readonly scroller?: UiNode }
  | { readonly kind: 'systemBar'; readonly at: Point; readonly bar: SystemBar; readonly band?: Rect }
  | { readonly kind: 'clipped'; readonly edges: readonly Edge[]; readonly byScrollView?: ScrollViewCut }
  | { readonly kind: 'cut'; readonly cut: Cut; readonly minPiece: number }
  | { readonly kind: 'covered'; readonly cover: Cover; readonly largest?: Rect; readonly clearOf?: readonly UiNode[]; readonly offControls?: readonly UiNode[]; readonly aboveKeyboard: boolean }
  | { readonly kind: 'underKeyboard'; readonly line: KeyboardLine };

export interface ScrollViewCut {
  readonly edges: readonly Edge[];
  readonly scroller: UiNode;
  readonly longer?: 'taller' | 'wider';
  readonly stopsShort: 'after' | 'before' | 'both';
}

export type Standing = { readonly facts: StandingFacts } & Remedied<TouchKind, TouchRemedies>;

export type TapStanding = Exclude<Standing, { readonly kind: 'clipped' }>;

export type TouchRemedied = Extract<Standing, { readonly kind: 'cut' | 'covered' }>;

export type NoScrollStanding = TouchRemedied & { readonly remedy: NoScrollRemedy };

export const noScrollStanding = (s: Standing): s is NoScrollStanding => (s.kind === 'covered' || s.kind === 'cut') && noScrollHelps(s.remedy);

type PixelKind =
  | { readonly kind: 'reachable'; readonly at: Point }
  | { readonly kind: 'offScreen'; readonly box: Rect; readonly sliver?: Rect; readonly scroller?: UiNode }
  | { readonly kind: 'systemBar'; readonly at: Point; readonly bar: SystemBar; readonly band: Rect }
  | { readonly kind: 'cut'; readonly bar: NavigationBar; readonly container: Rect }
  | { readonly kind: 'covered'; readonly cover: Cover; readonly aboveKeyboard: false; readonly overRoot?: true }
  | { readonly kind: 'underKeyboard'; readonly line: KeyboardLine; readonly band: Rect };

export type PixelStanding = { readonly facts: StandingFacts } & Remedied<PixelKind, PixelRemedies>;

export const outsideItsScrollView = <S extends Standing | PixelStanding>(s: S): s is Extract<S, { readonly kind: 'offScreen' }> & { readonly scroller: UiNode } =>
  s.kind === 'offScreen' && s.scroller !== undefined;

type TouchJudgement = { readonly facts: StandingFacts } & TouchKind;
type TapJudgement = Exclude<TouchJudgement, { readonly kind: 'clipped' }>;
type PixelJudgement = { readonly facts: StandingFacts } & PixelKind;
type Unreached<J> = Exclude<J, { readonly kind: 'reachable' }>;

export function sceneOf(tree: UiNode, seen?: SeenOrder): Scene {
  let order: DrawOrder | undefined;
  let clips: Clips | undefined;
  const dialect = dialectOf(tree);
  const scene: Scene = {
    get order() {
      return (order ??= drawOrder(tree, seen));
    },
    ...(seen !== undefined && { orderSeen: seen }),
    get clips() {
      return (clips ??= clipsOf(tree, { ancestry: dialect.ancestry, unclipped: dialect.framesUnclipped, cutAtScreen: dialect.cutsAtScreen }));
    },
    standing,
    pixelRegion: (node, screen) => pixelDrawn(node, judgedScreen(screen, tree)).rect,
    flushNeighbours: (node) => laterOf(node).flushNeighbours(),
    pinnedEdges: (node) => laterOf(node).pinned(),
    presentedAt(point, target) {
      const surface = target === undefined ? scene.order.markedAt(point) : scene.order.presentedAt(target, point);
      return surface === undefined ? undefined : scene.order.presentation.press(surface);
    },
  };
  const laterOf = laterEdgesIn(tree, scene);
  function pixelDrawn(node: UiNode, usable: UsableScreen): { readonly drawn: Drawn | undefined; readonly rect: Rect } {
    const drawn = failsOpen(usable) ? undefined : scene.clips.drawnIn(node);
    return { drawn, rect: drawnPart(node.rect, drawn) ?? node.rect };
  }
  function standing(node: UiNode, screen: UsableScreen | undefined, purpose: PixelPurpose): PixelStanding;
  function standing(node: UiNode, screen: UsableScreen | undefined, purpose: TapPurpose): TapStanding;
  function standing(node: UiNode, screen: UsableScreen | undefined, purpose: TouchPurpose): Standing;
  function standing(node: UiNode, screen: UsableScreen | undefined, purpose: Purpose): Standing | PixelStanding;
  function standing(node: UiNode, screen: UsableScreen | undefined, purpose: Purpose): Standing | PixelStanding {
    const judged: Judged = { scene, node, centre: tapPoint(node), later: laterOf(node) };
    const usable = judgedScreen(screen, tree);
    // On a root of no area the box is only the largest node, so nothing is refused as off it.
    const open = failsOpen(usable);
    if (purpose.of === 'pixel') {
      const single = singleBox(usable);
      const { drawn, rect } = pixelDrawn(node, usable);
      const read: PixelRead = { ...purpose, reads: purpose.reads(rect, open ? rect : single.box) };
      const pixel = pixelStanding(judged, regionPlace(node.rect, read, single.box, single, open, toldFrame(drawn)), single.box, single, read, !dialect.ancestry);
      return pixel.kind === 'reachable' ? pixel : remedied({ pixel, box: single.box, bands: single }, judged);
    }
    const touch = open ? undefined : usable;
    if (purpose.of === 'tap') {
      const tap = tapStanding(judged, drawnPlace(placeOf(judged.centre, touch?.boxes, touch), judged), touch === undefined ? node.rect : chosenBox(judged.centre, touch), touch?.boxes ?? [], touch, purpose.keyboardTop);
      return tap.kind === 'reachable' ? tap : remedied({ touch: tap }, judged);
    }
    const place = drawnPlace(placeOf(judged.centre, touch === undefined ? undefined : [touch.box], touch), judged);
    const box = touch?.box ?? node.rect;
    const stop = purpose.of === 'fully' ? fullyStanding(judged, place, box, touch, purpose.keyboardTop) : stopStanding(judged, place, box, touch, purpose.keyboardTop);
    return stop.kind === 'reachable' ? stop : remedied({ touch: stop }, judged);
  }
  return scene;
}

function remedied(judging: { readonly pixel: Unreached<PixelJudgement>; readonly box: Rect; readonly bands: Bands }, judged: Judged): Unreached<PixelStanding>;
function remedied(judging: { readonly touch: Unreached<TapJudgement> }, judged: Judged): Unreached<TapStanding>;
function remedied(judging: { readonly touch: Unreached<TouchJudgement> }, judged: Judged): Unreached<Standing>;
function remedied(
  judging: { readonly touch: Unreached<TouchJudgement> } | { readonly pixel: Unreached<PixelJudgement>; readonly box: Rect; readonly bands: Bands },
  { scene, node }: Judged,
): Unreached<Standing> | Unreached<PixelStanding> {
  const judgement = 'touch' in judging ? judging.touch : judging.pixel;
  // A node with nothing in the frame has no covers there, so the node itself is asked too.
  const framed = lastPresented(judgement.facts.covers);
  const surface = framed?.node ?? scene.order.presentedOver(node);
  if (surface !== undefined) {
    const { layer } = scene.order.presentation.press(surface);
    const cover = framed === undefined ? undefined : judgement.kind === 'covered' ? judgement.cover : framed;
    return { ...judgement, remedy: { of: 'presented', ...(cover !== undefined && { cover }), ...(layer !== undefined && { layer }) } };
  }
  if ('touch' in judging) {
    const touch = judging.touch;
    switch (touch.kind) {
      case 'underKeyboard':
        return { ...touch, remedy: { of: 'keyboard' } };
      case 'covered':
        return { ...touch, remedy: orderRemedy(scene, node, touch) ?? bothPinned(scene, node, touch.cover.node) ?? { of: 'scroll' } };
      case 'cut':
        return { ...touch, remedy: (touch.cut.by === undefined ? undefined : bothPinned(scene, node, touch.cut.by)) ?? { of: 'scroll' } };
      case 'offScreen':
      case 'clipped':
        return { ...touch, remedy: { of: 'scroll' } };
      case 'systemBar':
        return { ...touch, remedy: scrollable(scene.clips.inScroller(node), false) };
      default: {
        const unhandled: never = touch;
        return unhandled;
      }
    }
  }
  const { pixel, box, bands } = judging;
  switch (pixel.kind) {
    case 'underKeyboard':
      return { ...pixel, remedy: { of: 'keyboard' } };
    case 'offScreen':
    case 'cut':
      return { ...pixel, remedy: { of: 'scroll' } };
    case 'systemBar': {
      const fixed = pinnedSurface(node, box, bands, scene.clips);
      if (fixed !== undefined) return { ...pixel, remedy: { of: 'fixed', what: fixed } };
      return { ...pixel, remedy: scrollable(scene.clips.inScroller(node), pixel.bar.edge === 'top' && node.rect.y <= box.y) };
    }
    case 'covered':
      {
        const ordered = orderRemedy(scene, node, pixel);
        if (ordered !== undefined) return { ...pixel, remedy: ordered };
      }
      if (pixel.overRoot === true) return { ...pixel, remedy: { of: 'fixed', what: 'root' } };
      if (screenSized(node.rect, box)) return { ...pixel, remedy: { of: 'fixed', what: 'screen' } };
      if (fullBleedHeader(node.rect, box)) return { ...pixel, remedy: { of: 'fixed', what: 'header' } };
      return { ...pixel, remedy: bothPinned(scene, node, pixel.cover.node) ?? scrollable(scene.clips.inScroller(node), rectWithin(node.rect, pixel.cover.reach)) };
    default: {
      const unhandled: never = pixel;
      return unhandled;
    }
  }
}

function orderRemedy(scene: Scene, node: UiNode, { cover }: { readonly cover: Cover }): RemedyCase<'unordered' | 'seenOver'> | undefined {
  const order = cover.order.kind;
  if (order === 'seenOver') return { of: 'seenOver' };
  if (order !== 'untold') return undefined;
  const pair = scene.orderSeen?.between(node, cover.node);
  return pair?.seen === 'untold' ? { of: 'unordered', why: pair.why } : { of: 'unordered' };
}

function bothPinned(scene: Scene, node: UiNode, over: UiNode): RemedyCase<'bothPinned'> | undefined {
  // The check of `over` is defence in depth: docs/adr/0015-flat-list-reading-order-break.md
  return scene.clips.inScroller(node) === false && scene.clips.inScroller(over) === false ? { of: 'bothPinned', under: over } : undefined;
}

const scrollable = (inScroller: boolean | undefined, stuckInPlace: boolean): ScrollableRemedy =>
  inScroller === false ? { of: 'pinned' } : inScroller === undefined || stuckInPlace ? { of: 'stuck' } : { of: 'scroll' };

interface Judged {
  readonly scene: Scene;
  readonly node: UiNode;
  readonly centre: Point;
  readonly later: LaterEdges;
}

type PointPlace = 'on' | 'off' | { readonly bar: SystemBar; readonly band?: Rect } | { readonly outside: UiNode };

interface SystemBand<B extends SystemBar = SystemBar> {
  readonly bar: B;
  readonly band: Rect;
}

type RegionPlace =
  | 'on'
  | { readonly off: 'wholly' }
  | { readonly off: 'outside'; readonly scroller: UiNode }
  | { readonly off: 'sliver'; readonly on: Rect; readonly scroller?: UiNode }
  | { readonly bar: SystemBar; readonly band: Rect }
  | { readonly keyboard: KeyboardLine; readonly band: Rect };

function placeOf(point: Point, boxes: readonly Rect[] | undefined, bands: Bands): PointPlace {
  if (boxes === undefined) return 'on';
  const judged = boxes.map((box) => systemBands(box, bands));
  if (judged.some(({ clear }) => containsPoint(clear, point))) return 'on';
  const top = judged.find((b) => b.top !== undefined && containsPoint(b.top.band, point))?.top;
  if (top !== undefined) return { bar: top.bar };
  const bottom = judged.find((b) => b.bottom !== undefined && containsPoint(b.bottom.band, point))?.bottom;
  return bottom === undefined ? 'off' : { bar: bottom.bar };
}

function drawnPlace(place: PointPlace, { scene, node, centre }: Judged): PointPlace {
  if (place === 'off') return place;
  const drawn = toldFrame(scene.clips.drawnIn(node));
  if (drawn === undefined || (drawn.frame !== undefined && containsPoint(drawn.frame, centre))) return place;
  return { outside: scrollerOf(drawn, (frame) => !containsPoint(frame, centre)) };
}

const scrollerOf = (drawn: DrawnFrame, leaves: (frame: Rect) => boolean): UiNode => drawn.scrollers.find((s) => leaves(s.rect)) ?? drawn.scrollers[0];

function drawnFrame({ scene, node }: Judged, frame: Rect): Rect {
  return drawnPart(frame, scene.clips.drawnIn(node)) ?? { ...frame, width: 0, height: 0 };
}

function regionPlace(rect: Rect, { reads, keyboardTop }: PixelRead, box: Rect, bands: JudgedBoxes | undefined, open: boolean, drawn: DrawnFrame | undefined): RegionPlace {
  const on = !open && rectArea(reads) > 0 ? rectIntersection(reads, box) : box;
  if (on === undefined) return { off: 'wholly' };
  const onBox = rectIntersection(rect, box) ?? rect;
  const part = drawnPart(rect, drawn);
  const shown = part === undefined ? undefined : rectIntersection(part, box);
  if (on !== box && drawn !== undefined && shown === undefined) return { off: 'outside', scroller: scrollerOf(drawn, (frame) => !rectsOverlap(frame, onBox)) };
  // Before the thin sliver and the system bands: docs/adr/0010-pixel-assert-keyboard-first.md
  if (keyboardTop !== undefined) {
    const band = bandRect(keyboardTop, box);
    if (rectsOverlap(rect, band)) return { keyboard: keyboardTop, band };
  }
  const sliver = on === box ? undefined : thinSliver(rect, shown ?? on, on);
  const cutBy = drawn === undefined || shown === undefined || sameRect(shown, onBox) ? undefined : scrollerOf(drawn, (frame) => !rectWithin(onBox, frame));
  if (sliver !== undefined) return { off: 'sliver', on: sliver, ...(cutBy !== undefined && { scroller: cutBy }) };
  return systemBandOver(reads, box, bands) ?? 'on';
}

/** Only a side an edge cuts counts: a whole element thinner than the slack (a 1-px divider) is measured. */
function thinSliver(rect: Rect, shown: Rect, on: Rect): Rect | undefined {
  const cutHigh = shown.height < rect.height;
  const cutWide = shown.width < rect.width;
  return (cutHigh && on.height <= PIXEL_OVERLAP_SLACK) || (cutWide && on.width <= PIXEL_OVERLAP_SLACK) ? shown : undefined;
}

function systemBandOver(rect: Rect, box: Rect, bands: Bands): SystemBand | undefined {
  const { top, bottom } = systemBands(box, bands);
  if (top !== undefined && overlapsPastSlack(rect, top.band)) return top;
  if (bottom !== undefined && overlapsPastSlack(rect, bottom.band)) return bottom;
  return undefined;
}

type Bands = Pick<JudgedBoxes, 'statusBand' | 'sidewaysStatusBand' | 'navigationBand'> | undefined;

function systemBands(box: Rect, bands: Bands): { clear: Rect; top?: SystemBand<StatusBar>; bottom?: SystemBand<NavigationBar> } {
  const below = belowStatusBand(box, bands);
  const clear = clearOfSystemBands(box, bands);
  const boxBottom = box.y + box.height;
  const bottomTop = clear.y + clear.height;
  return {
    clear,
    ...(below.y > box.y && { top: { bar: { edge: 'top', bottom: statusBandOn(bands, box) }, band: { ...box, height: Math.min(below.y, boxBottom) - box.y } } }),
    ...(bottomTop < boxBottom && { bottom: { bar: { edge: 'bottom', top: bands?.navigationBand ?? 0 }, band: { ...box, y: bottomTop, height: boxBottom - bottomTop } } }),
  };
}

export const bandRect = (line: KeyboardLine, screen: Rect): Rect => ({ x: screen.x, y: line.y, width: screen.width, height: screen.y + screen.height - line.y });

export function farEdgeFrames(screen: UsableScreen, best: Standing | undefined, above?: DeviceScreen): { frames: Rect[]; uncutFrames: Rect[] } {
  const box = screen.box;
  const uncutFrames = above !== undefined ? [belowStatusBand({ x: box.x, y: box.y, width: above.width, height: above.height }, screen, box)] : screen.boxes.map((b) => belowStatusBand(b, screen));
  const regionAtBottom = best?.kind === 'systemBar' && best.band !== undefined && best.bar.edge === 'bottom';
  return { frames: regionAtBottom ? uncutFrames.map((f) => aboveNavigationBand(f, screen, box)) : uncutFrames, uncutFrames };
}

/** The box `placeOf` calls the centre on the screen by comes first: another's status band would cut the covers away. */
const chosenBox = (centre: Point, screen: JudgedBoxes): Rect =>
  screen.boxes.find((b) => containsPoint(clearOfSystemBands(b, screen), centre)) ?? screen.boxes.find((b) => containsPoint(b, centre)) ?? screen.box;

/** Cut before cover: docs/adr/0005-cut-before-cover.md */
function ordered<S>(placed: S | undefined, cut: S | undefined, cover: () => S | undefined, underLine: S | undefined, reachable: S): S {
  return placed ?? cut ?? cover() ?? underLine ?? reachable;
}

function pointPlaced(facts: StandingFacts, place: PointPlace, offScreenVisible: number): TapJudgement | undefined {
  if (place === 'off') return { facts, kind: 'offScreen', at: facts.centre, visible: offScreenVisible };
  if (place === 'on') return undefined;
  if ('outside' in place) return { facts, kind: 'offScreen', at: facts.centre, visible: offScreenVisible, scroller: place.outside };
  return { facts, kind: 'systemBar', at: facts.centre, bar: place.bar, ...(place.band !== undefined && { band: place.band }) };
}

const sliverCut = (facts: StandingFacts, cut: Cut | undefined): TapJudgement | undefined =>
  cut !== undefined && facts.minPiece !== undefined ? { facts, kind: 'cut', cut, minPiece: facts.minPiece } : undefined;

const underLine = (facts: StandingFacts, line: KeyboardLine | undefined): TapJudgement | undefined =>
  line !== undefined && facts.centre.y >= line.y ? { facts, kind: 'underKeyboard', line } : undefined;

const aboveLine = (box: Rect, line: KeyboardLine | undefined): Rect =>
  line === undefined || line.y >= box.y + box.height ? box : { ...box, height: Math.max(0, line.y - box.y) };

/**
 * Compose leaves out of a node's bounds what a node drawn after it covers, so a thin strip flush with such a node may
 * be a cut control. A whole control that thin is refused too: the dump cannot tell the two apart.
 * docs/bugs/2026-10-16-lab-android-fully-calls-a-row-under-a-pinned-button-fully-visible.md
 */
function cutByLater({ node, later }: Judged, minPiece: number): Cut | undefined {
  const r = node.rect;
  if (!isInteractive(node)) {
    // A wrapper laid beside its siblings is flush with them too, so a node with no control role needs an overlay's
    // evidence.
    if (node.role === 'text' || r.height >= minPiece) return undefined;
    const overlaid = later.overlaid();
    return overlaid === undefined ? undefined : { edge: overlaid.edge, container: { ...overlaid.by.rect }, depth: overlaid.depth, by: overlaid.by };
  }
  for (const edge of EDGES) {
    const depth = across(r, edge);
    if (depth >= minPiece) continue;
    const flush = later.at(edge);
    if (flush.kind !== 'none') return { edge, container: { ...flush.by.rect }, depth, by: flush.by };
  }
  return undefined;
}

function peersSeenOf({ orderSeen }: Scene, node: UiNode, seen: Exposure): { peersSeen?: readonly OrderSeen[] } {
  if (orderSeen === undefined) return {};
  const told = [...seen.seenClear, ...seen.covers.filter((c) => c.order.kind === 'drawn').map((c) => c.node)];
  const peersSeen = told.flatMap((peer): OrderSeen[] => {
    const pair = orderSeen.between(node, peer);
    return pair === undefined ? [] : [{ peer, ...pair }];
  });
  peersSeen.push(...orderSeen.ownWrappers(node));
  return peersSeen.length === 0 ? {} : { peersSeen };
}

function factsIn(judged: Judged, frame: Rect, exposed: Rect = frame, { sliver: judgeSliver = true } = {}): { facts: StandingFacts; seen: Exposure } {
  const { scene, node, centre } = judged;
  const seen = scene.order.exposure(node, exposed);
  const control = seen.centreControl?.node;
  const controlDrawn = control && drawnPart(control.rect, scene.clips.drawnIn(control));
  const centreControl = controlDrawn && containsPoint(controlDrawn, centre) ? seen.centreControl : undefined;
  const sliver = judgeSliver ? (scene.clips.cutSliver(node, seen.minPiece) ?? cutByLater(judged, seen.minPiece)) : undefined;
  const within = toldFrame(scene.clips.drawnIn(node));
  const drawn = within?.frame;
  const facts: StandingFacts = {
    centre,
    screen: frame,
    visible: visibleFractionInViewport(node.rect, frame),
    clipped: clippedEdges(node.rect, frame),
    ...(within?.unknownPast !== undefined && { unknownPast: within.unknownPast }),
    covers: seen.covers,
    ...(seen.centreCover !== undefined && { centreCover: seen.centreCover }),
    centreExcused: seen.centreExcused,
    ...(centreControl !== undefined && { centreControl }),
    ...peersSeenOf(scene, node, seen),
    shows: seen.shows,
    minPiece: seen.minPiece,
    ...(sliver !== undefined && { sliver }),
    ...(drawn !== undefined && { drawn: { ...drawn } }),
    ...(drawn !== undefined && within?.listedWhereItLies === true && { listedWhereItLies: true as const }),
  };
  return { facts, seen };
}

function inStopFrame(judged: Judged, box: Rect, bands: JudgedBoxes | undefined, line: KeyboardLine | undefined): { facts: StandingFacts; outside?: TouchJudgement } {
  const { scene, node, centre } = judged;
  if (line !== undefined && line.y <= box.y) {
    const facts: StandingFacts = { centre, screen: { ...box, height: 0 }, visible: 0, clipped: [], covers: [], centreExcused: [], shows: 0 };
    return { facts, outside: { facts, kind: 'underKeyboard', line } };
  }
  const above = aboveLine(box, line);
  const frame = drawnFrame(judged, above);
  // docs/adr/0008-scroll-until-exposure-box-below-status-band.md
  const exposed = belowStatusBand(frame, bands, box);
  const facts = bandShows(judged, frame, exposed, factsIn(judged, frame, exposed).facts);
  if (facts.visible > 0) return { facts };
  const shown = rectIntersection(node.rect, above);
  const drawn = toldFrame(scene.clips.drawnIn(node));
  if (shown !== undefined && drawn !== undefined) return { facts, outside: { facts, kind: 'offScreen', at: centre, visible: 0, scroller: scrollerOf(drawn, (f) => !rectsOverlap(f, shown)) } };
  if (line !== undefined && visibleFractionInViewport(node.rect, box) > 0) return { facts, outside: { facts, kind: 'underKeyboard', line } };
  return { facts, outside: { facts, kind: 'offScreen', at: centre, visible: 0 } };
}

function stopOrdered(facts: StandingFacts, placed: PointPlace, cut: TouchJudgement | undefined, cover: Cover | undefined, line: KeyboardLine | undefined): TouchJudgement {
  return ordered<TouchJudgement>(
    pointPlaced(facts, placed, facts.visible),
    cut,
    () => (cover === undefined ? undefined : { facts, kind: 'covered', cover, aboveKeyboard: line !== undefined }),
    underLine(facts, line?.witnessed === false ? line : undefined),
    { facts, kind: 'reachable', at: facts.centre },
  );
}

function stopStanding(judged: Judged, place: PointPlace, box: Rect, bands: JudgedBoxes | undefined, line: KeyboardLine | undefined): TouchJudgement {
  const { facts, outside } = inStopFrame(judged, box, bands, line);
  if (outside !== undefined) return outside;
  return stopOrdered(facts, place, sliverCut(facts, facts.sliver), facts.centreCover, line);
}

function fullyStanding(judged: Judged, place: PointPlace, box: Rect, bands: JudgedBoxes | undefined, line: KeyboardLine | undefined): TouchJudgement {
  const { facts, outside } = inStopFrame(judged, box, bands, line);
  if (outside !== undefined) return outside;
  if (facts.clipped.length > 0) {
    const byScrollView = clippedByScrollView(judged, box, facts);
    return { facts, kind: 'clipped', edges: facts.clipped, ...(byScrollView !== undefined && { byScrollView }) };
  }
  // A region, as the pixel assert judges it, so that an assert after the stop is not refused for a band.
  // docs/adr/0009-android-navigation-band.md
  const placed = place === 'on' && pinnedSurface(judged.node, box, bands, judged.scene.clips) === undefined ? (systemBandOver(judged.node.rect, box, bands) ?? place) : place;
  // The flush probe sees only a container's cut, so a cut by a later node is refused here.
  const cutBy = facts.sliver?.by === undefined ? undefined : sliverCut(facts, facts.sliver);
  const found = facts.centreCover ?? facts.covers.at(-1);
  const overlaid = found === undefined ? judged.later.overlaid() : undefined;
  if (overlaid === undefined) return stopOrdered(facts, placed, cutBy, found, line);
  const cover = overlaidCover(overlaid);
  return stopOrdered({ ...facts, covers: [...facts.covers, cover] }, placed, cutBy, cover, line);
}

function clippedByScrollView({ scene, node }: Judged, box: Rect, facts: StandingFacts): ScrollViewCut | undefined {
  const drawn = toldFrame(scene.clips.drawnIn(node));
  const frame = drawn?.frame;
  if (drawn === undefined || frame === undefined) return undefined;
  const line = (r: Rect, edge: Edge): number => (edge === 'top' ? r.y : edge === 'bottom' ? r.y + r.height : edge === 'left' ? r.x : r.x + r.width);
  const edges = facts.clipped.filter((edge) => line(facts.screen, edge) === line(frame, edge) && line(box, edge) !== line(frame, edge));
  if (edges.length === 0) return undefined;
  const isVertical = (edge: Edge): boolean => axisOfEdge(edge) === 'vertical';
  const shown = facts.screen;
  const longer =
    edges.some(isVertical) && node.rect.height > shown.height ? 'taller' : edges.some((e) => !isVertical(e)) && node.rect.width > shown.width ? 'wider' : undefined;
  const stopsShort = edges.every((e) => e === 'bottom' || e === 'right') ? 'after' : edges.every((e) => e === 'top' || e === 'left') ? 'before' : 'both';
  return { edges, scroller: scrollerOf(drawn, (f) => !rectWithin(node.rect, f)), ...(longer !== undefined && { longer }), stopsShort };
}

function bandShows(judged: Judged, frame: Rect, exposed: Rect, cut: StandingFacts): StandingFacts {
  const inBand = cut.visible - visibleFractionInViewport(judged.node.rect, exposed);
  if (inBand <= 0) return cut;
  const whole = factsIn(judged, frame).facts;
  const dropped = whole.covers.length !== cut.covers.length || whole.covers.some((c, i) => c.node !== cut.covers[i].node);
  return { ...cut, shows: dropped ? cut.shows + inBand : whole.shows };
}

function tapStanding(judged: Judged, place: PointPlace, chosen: Rect, boxes: readonly Rect[], bands: JudgedBoxes | undefined, line: KeyboardLine | undefined): TapJudgement {
  const { scene, node } = judged;
  const clear = systemBands(chosen, bands).clear;
  const box = drawnFrame(judged, clear);
  const within = aboveLine(box, line);
  // Compared with the screen, not the drawn frame: a scroll view laid out above the keyboard ends at its line.
  const aboveKeyboard = aboveLine(clear, line) !== clear;
  const unwitnessed = line?.witnessed === false ? line : undefined;
  const frame = unwitnessed === undefined ? box : within;
  const { facts, seen } = factsIn(judged, frame);
  const offScreenVisible = boxes.length === 0 ? 0 : Math.max(...boxes.map((b) => visibleFractionInViewport(node.rect, drawnFrame(judged, b))));
  const cover = (): TapJudgement | undefined => {
    const over = seen.centreCover;
    if (over === undefined) return undefined;
    const piece = within === frame ? seen : scene.order.exposure(node, within);
    if (piece.tapAt === undefined) return { facts, kind: 'covered', cover: over, ...(piece.largest !== undefined && { largest: piece.largest }), ...(piece.aimedClearOf.length > 0 && { clearOf: piece.aimedClearOf }), ...(piece.aimedOffControls.length > 0 && { offControls: piece.aimedOffControls }), aboveKeyboard };
    if (!piece.tapAt.moved) return { facts, kind: 'reachable', at: piece.tapAt.point };
    return { facts, kind: 'reachable', at: piece.tapAt.point, moved: { piece: piece.tapAt.piece, cover: over, aboveKeyboard } };
  };
  return ordered<TapJudgement>(pointPlaced(facts, place, offScreenVisible), sliverCut(facts, facts.sliver), cover, underLine(facts, unwitnessed), { facts, kind: 'reachable', at: facts.centre });
}

function pixelStanding(judged: Judged, place: RegionPlace, box: Rect, bands: JudgedBoxes | undefined, purpose: PixelRead, flat: boolean): PixelJudgement {
  const { scene, node } = judged;
  const below = belowStatusBand(box, bands);
  const read = rectIntersection(below, purpose.reads) ?? { ...purpose.reads, width: 0, height: 0 };
  // No sliver: a node its scroll view cuts is measured on what shows. docs/adr/0012-pixel-assert-residuals-d4-d6.md
  const { facts } = factsIn(judged, drawnFrame(judged, below), read, { sliver: false });
  const flush = purpose.glyphs ? cutAtNavigationBar(node, box, bands, scene) : undefined;
  const cover = (): PixelJudgement | undefined => {
    const covers = scene.order.paintsOver(node, read);
    const centre = rectCentre(node.rect);
    const over = coverAtPoint(covers, centre) ?? covers.at(-1);
    if (over === undefined) {
      const overlaid = judged.later.overlaid();
      if (overlaid === undefined) return undefined;
      const cover = overlaidCover(overlaid);
      return { facts: { ...facts, covers: [...facts.covers, cover] }, kind: 'covered', cover, aboveKeyboard: false };
    }
    const overRoot = flat && screenSized(node.rect, box);
    return { facts, kind: 'covered', cover: over, aboveKeyboard: false, ...(overRoot && { overRoot: true as const }) };
  };
  const placed = ((): PixelJudgement | undefined => {
    if (place === 'on') return undefined;
    if ('off' in place) {
      const sliver = place.off === 'sliver' && { sliver: { ...place.on } };
      const scroller = place.off !== 'wholly' && place.scroller !== undefined && { scroller: place.scroller };
      return { facts, kind: 'offScreen', box: { ...box }, ...sliver, ...scroller };
    }
    if ('keyboard' in place) return { facts, kind: 'underKeyboard', line: place.keyboard, band: place.band };
    return { facts, kind: 'systemBar', at: facts.centre, bar: place.bar, band: place.band };
  })();
  const cut: PixelJudgement | undefined = flush === undefined ? undefined : { facts, kind: 'cut', ...flush };
  return ordered<PixelJudgement>(placed, cut, cover, undefined, { facts, kind: 'reachable', at: facts.centre });
}

const screenSized = (rect: Rect, box: Rect): boolean => rectArea(rect) >= rectArea(box) * SCREEN_SIZED_FRACTION;

const fullBleedHeader = (rect: Rect, box: Rect): boolean => rect.y <= box.y && rect.x <= box.x && rect.x + rect.width >= box.x + box.width;

const fullBleedFooter = (rect: Rect, box: Rect): boolean =>
  rect.y + rect.height >= box.y + box.height && rect.x <= box.x && rect.x + rect.width >= box.x + box.width;

function pinnedSurface(node: UiNode, box: Rect, bands: Bands, clips: Pick<Clips, 'inScroller'>): 'screen' | 'header' | 'footer' | undefined {
  if (clips.inScroller(node) === true) return screenSized(node.rect, box) && node.rect.height > systemBands(box, bands).clear.height ? 'screen' : undefined;
  if (screenSized(node.rect, box)) return 'screen';
  if (fullBleedHeader(node.rect, box)) return 'header';
  return fullBleedFooter(node.rect, box) ? 'footer' : undefined;
}

/** One box, never `boxes`: docs/adr/0012-pixel-assert-residuals-d4-d6.md */
const singleBox = (usable: UsableScreen): JudgedBoxes => ({
  box: usable.oriented,
  boxes: [usable.oriented],
  statusBand: usable.statusBand,
  sidewaysStatusBand: usable.sidewaysStatusBand,
  navigationBand: usable.navigationBand,
});

/**
 * uiautomator cuts a node at the window's visible frame and leaves no other evidence of the cut.
 * docs/adr/0009-android-navigation-band.md
 */
function cutAtNavigationBar(node: UiNode, box: Rect, bands: Bands, scene: Pick<Scene, 'clips'>): { bar: NavigationBar; container: Rect } | undefined {
  const { bottom } = systemBands(box, bands);
  if (bottom === undefined) return undefined;
  const on = (y: number) => Math.abs(y - bottom.band.y) <= 1;
  const shown = drawnPart(node.rect, scene.clips.drawnIn(node)) ?? node.rect;
  if (!on(shown.y + shown.height)) return undefined;
  const container = scene.clips.cutChain(node).find((c) => on(c.y + c.height));
  return container === undefined ? undefined : { bar: bottom.bar, container: { ...container } };
}
