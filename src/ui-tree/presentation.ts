import { isTyped, rectArea, rectIntersection, STRUCTURAL_ROLES, type Point, type PresentationKind, type Rect, type UiNode } from '../adapters/types.js';
import { containsPoint, screenOf } from './geometry.js';
import { CONTENT_FRAMED_ROLES, emptyFrame, FRAME_EXCUSES, fillsScreen, holderOf, itemless, placesBy, stackedScreens, walkOf, within, type FrameRow, type Placed } from './placed.js';
import { dialectOf } from './dialect.js';
import { scrolls } from './scroll-containers.js';

/**
 * The source's marks first, the shape only where the source did not judge:
 * docs/adr/0018-a-later-stacked-screen-layer-covers-the-screen-beneath.md
 */
export interface Presentation {
  /** The one layer the tree lists: the screen beneath it is not in the tree, so a target not found may lie there. */
  readonly alone: MarkedLayer | undefined;
  /** The root left out: a layer listed alone covers nothing of its own tree. */
  readonly topmost: MarkedLayer | undefined;
  over(node: UiNode): PresentedOver;
  topmostAt(point: Point): PresentedTop | undefined;
  press(surface: UiNode): PresentedPress;
}

export interface MarkedLayer {
  readonly kind: PresentationKind;
  readonly label?: string;
  readonly listedAhead?: true;
}

export interface PresentedPress {
  readonly surface: UiNode;
  readonly reach: Rect;
  readonly layer?: MarkedLayer;
}

export type SurfaceBy = 'fact' | 'inferred';

export interface PresentedOver {
  drawn(p: Placed): boolean;
  wholeScreen(p: Placed): boolean;
  surface(p: Placed): SurfaceBy | undefined;
  givesWay(row: FrameRow, p: Placed): boolean;
  readonly coversAhead: readonly Placed[];
}

export interface PresentedTop {
  readonly cover: Placed;
  readonly at: readonly Placed[];
}

interface PresentationAdapter {
  readonly alone?: MarkedLayer;
  readonly topmost?: MarkedLayer;
  over(places: readonly Placed[]): PresentedOver;
  topmostAt(point: Point): PresentedTop | undefined;
  layerOf(surface: UiNode): MarkedLayer | undefined;
}

const NOTHING_OVER: PresentedOver = { drawn: () => true, wholeScreen: () => false, surface: () => undefined, givesWay: () => false, coversAhead: [] };

const firstOf = (adapters: readonly PresentationAdapter[], key: 'alone' | 'topmost'): MarkedLayer | undefined =>
  adapters.reduce<MarkedLayer | undefined>((found, a) => found ?? a[key], undefined);

export function presentationOf(tree: UiNode, order: readonly Placed[] = walkOf(tree), places: ReadonlyMap<UiNode, readonly Placed[]> = placesBy(order)): Presentation {
  const screen = screenOf(tree);
  const screenArea = rectArea(screen);
  const dialect = dialectOf(tree);
  const adapters: readonly PresentationAdapter[] = [byMarks(order, screen, dialect.ancestry), ...(dialect.judgesPresentations ? [] : [byShape(screenArea, dialect.ancestry)])];
  return {
    alone: firstOf(adapters, 'alone'),
    topmost: firstOf(adapters, 'topmost'),
    over(node) {
      const here = places.get(node);
      if (here === undefined) return NOTHING_OVER;
      const overs = adapters.map((a) => a.over(here));
      return {
        drawn: (p) => overs.every((o) => o.drawn(p)),
        wholeScreen: (p) => overs.some((o) => o.wholeScreen(p)),
        surface: (p) => {
          const by = overs.map((o) => o.surface(p));
          return by.includes('inferred') ? 'inferred' : by.includes('fact') ? 'fact' : undefined;
        },
        givesWay: (row, p) => overs.some((o) => o.givesWay(row, p)),
        coversAhead: overs.flatMap((o) => o.coversAhead),
      };
    },
    topmostAt: (point) => adapters.reduce<PresentedTop | undefined>((found, a) => found ?? a.topmostAt(point), undefined),
    press(surface) {
      const layer = adapters.reduce<MarkedLayer | undefined>((found, a) => found ?? a.layerOf(surface), undefined);
      return { surface, reach: layer === undefined ? { ...surface.rect } : { ...screen }, ...(layer !== undefined && { layer }) };
    },
  };
}

export const presentedAloneOf = (tree: UiNode): MarkedLayer | undefined => (tree.presentation === undefined ? undefined : presentationOf(tree).alone);

interface PresentedLayer {
  readonly layer: Placed;
  readonly kind: PresentationKind;
  readonly element?: Placed;
  readonly cover: Placed;
  readonly named: MarkedLayer;
}

const markOf = (layer: Placed, order: readonly Placed[], ancestry: boolean): PresentedLayer | undefined => {
  const kind = layer.node.presentation;
  if (kind === undefined) return undefined;
  const element = isTyped(kind) ? order.slice(layer.at, layer.end).find((p) => p.node.presentationElement === true) : undefined;
  const cover = element ?? layer;
  const named: MarkedLayer = { kind, ...(cover.node.label ? { label: cover.node.label } : {}), ...(isListedAhead(layer, ancestry) && { listedAhead: true as const }) };
  return { layer, kind, ...(element !== undefined && { element }), cover, named };
};

/**
 * idb lists a menu's backdrop after the menu's card and before the screen beneath, so on a flat list a marked layer
 * covers what is listed AFTER it.
 */
const isListedAhead = (layer: Placed, ancestry: boolean): boolean => !ancestry && layer.parent !== undefined;

function byMarks(order: readonly Placed[], screen: Rect, ancestry: boolean): PresentationAdapter {
  /**
   * On the screen by the rect alone, never by `hidden`: an alert mid-animation may read hidden while it already takes
   * every touch. A root of no area counts: idb's flat list hangs under a 0x0 root.
   */
  const marked = order.flatMap((p) => {
    const layer = markOf(p, order, ancestry);
    if (layer === undefined) return [];
    const rect = layer.cover.node.rect;
    if (p.parent === undefined && rectArea(rect) === 0) return [layer];
    const on = rectIntersection(rect, screen);
    return on !== undefined && rectArea(on) > 0 ? [layer] : [];
  });
  const root = order.at(0);
  const alone = root === undefined ? undefined : marked.find(({ layer }) => layer === root)?.named;
  const topmost = marked.filter(({ layer }) => layer !== root).at(-1)?.named;
  return {
    ...(alone !== undefined && { alone }),
    ...(topmost !== undefined && { topmost }),
    /** Never over the keyboard's own nodes: the keyboard is drawn over the app's windows, wherever WDA lists it. */
    over(places) {
      const liesOver = ({ layer, named }: PresentedLayer): boolean =>
        named.listedAhead === true
          ? places.every((place) => layer.end <= place.at)
          : layer.at >= places[0].end && !places.some((place) => within(layer, place) || within(place, layer));
      const layers = places[0].inKeyboard ? [] : marked.filter(liesOver);
      if (layers.length === 0) return NOTHING_OVER;
      const covers = new Set(layers.map(({ cover }) => cover));
      const typed = layers.filter(({ kind }) => isTyped(kind));
      const screens = layers.filter(({ kind }) => !isTyped(kind));
      return {
        drawn: (p) => covers.has(p) || !typed.some(({ layer }) => within(p, layer)),
        wholeScreen: (p) => covers.has(p),
        surface: (p) => (screens.some(({ layer }) => within(p, layer)) ? 'fact' : undefined),
        givesWay: () => false,
        coversAhead: layers.filter(({ named }) => named.listedAhead === true).map(({ cover }) => cover),
      };
    },
    topmostAt(point) {
      const own = (layer: Placed): readonly Placed[] => order.slice(layer.at + 1, layer.end).filter((p) => p.node.hidden !== true);
      // On a scroll view of the layer's own a stroke scrolls that content, so nothing is in its way.
      const on = marked.at(-1);
      if (on === undefined || own(on.layer).some((p) => scrolls(p.node) && containsPoint(p.node.rect, point))) return undefined;
      return { cover: on.cover, at: isTyped(on.kind) ? [] : own(on.layer).filter((p) => containsPoint(p.node.rect, point)) };
    },
    layerOf: (surface) => marked.find(({ cover }) => cover.node === surface)?.named,
  };
}

const carriesContent = (n: UiNode, counts: (leaf: UiNode) => boolean = () => true): boolean =>
  n.children.some((child) => !itemless(child) && counts(child) && (!emptyFrame(child) || carriesContent(child, counts)));

/** React Native's development build draws a transparent DebuggingOverlay over the app. docs/adr/0018 */
const notBlank = (n: UiNode): boolean => n.blankView !== true;

const layerOf = (placed: Placed, both: Placed): Placed => {
  let layer = placed;
  while (layer.parent !== undefined && layer.parent !== both) layer = layer.parent;
  return layer;
};

/**
 * Not across the root's children: a later window may pass touches through (the parked input-accessory Window). Not in
 * scrolled content: React Native lays a full-screen background container before a ScrollView's content.
 */
const presentedOver = (placed: Placed, target: Placed, screenArea: number): boolean => {
  const both = holderOf(placed, target);
  if (both?.parent === undefined || scrolls(both.node) || both.scroller !== undefined) return false;
  return carriesContent(layerOf(placed, both).node, both.node.drawOrderTold === true ? notBlank : undefined) && stackedScreens(placed, target, screenArea, both);
};

const OVER_PRESENTED: Record<FrameRow, { readonly overPresented: (node: UiNode, screenArea: number) => boolean; readonly surfaceCandidate: (node: UiNode, excused: () => boolean) => boolean }> = {
  structural: {
    // A leaf only: a wrapper with children may be a layer that passes touches through.
    overPresented: (node, screenArea) => node.children.length === 0 && fillsScreen(node.rect, screenArea),
    // Labelled or valued too: a labelled dim is still a presented screen's surface.
    surfaceCandidate: (node) => STRUCTURAL_ROLES.has(node.role),
  },
  screenSizedHost: {
    // A scroll view only: any other host may pass touches through.
    overPresented: (node) => CONTENT_FRAMED_ROLES.has(node.role),
    surfaceCandidate: (_node, excused) => excused(),
  },
  contentFramed: {
    overPresented: () => true,
    surfaceCandidate: (_node, excused) => excused(),
  },
};

function byShape(screenArea: number, ancestry: boolean): PresentationAdapter {
  const givesWay = (row: FrameRow, placed: Placed, target: Placed): boolean =>
    OVER_PRESENTED[row].overPresented(placed.node, screenArea) && !(emptyFrame(placed.node) && !carriesContent(placed.node)) && presentedOver(placed, target, screenArea);
  const presentedSurface = (placed: Placed, target: Placed): boolean =>
    (Object.keys(OVER_PRESENTED) as FrameRow[]).some((row) => OVER_PRESENTED[row].surfaceCandidate(placed.node, () => FRAME_EXCUSES[row](placed, target, screenArea, ancestry)) && givesWay(row, placed, target));
  return {
    over([target]) {
      return {
        drawn: () => true,
        wholeScreen: () => false,
        surface: (p) => (presentedSurface(p, target) ? 'inferred' : undefined),
        givesWay: (row, p) => givesWay(row, p, target),
        coversAhead: [],
      };
    },
    topmostAt: () => undefined,
    layerOf: () => undefined,
  };
}
