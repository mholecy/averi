import { isTyped, rectArea, rectIntersection, STRUCTURAL_ROLES, type Point, type PresentationKind, type Rect, type UiNode } from '../adapters/types.js';
import { containsPoint, screenOf } from './geometry.js';
import { CONTENT_FRAMED_ROLES, emptyFrame, FRAME_EXCUSES, fillsScreen, holderOf, itemless, placesBy, stackedScreens, walkOf, within, type FrameRow, type Placed } from './placed.js';
import { dialectOf } from './dialect.js';
import { scrolls } from './scroll-containers.js';

/**
 * PRESENTATION: what of a tree is PRESENTED over what — which layer lies over a target (a node of the walk) or a point,
 * what it is (an alert, an action sheet, a popover, a presented `screen`, a dim or a sheet's form inferred from shape),
 * and whether the tree's source judged its presented layers itself. The one module that answers it; draw order
 * (draw-order.ts#drawOrder) asks it beside its rows, as it asks the keyboard band, and hands the answer on to the
 * standing (standing.ts#Scene.presentedAt, #remedied) through `DrawOrder.presentation`.
 *
 * Behind its small interface sit TWO ADAPTERS, one per kind of evidence a tree can carry:
 * - BY MARKS (`byMarks`): the layers the tree SOURCE marks presented (`UiNode.presentation` on the layer,
 *   `UiNode.presentationElement` on a typed layer's element) — the WDA parser's facts (adapters/wda-source.ts#
 *   presentedLayers, by element type and by WDA's own visibility flags), the uiautomator parser's (adapters/
 *   android-tree-dialect.ts#presentedWindow: the one window it dumps, on its root, a `dialog` or a `screen`) and idb's
 *   (adapters/ios-tree-source.ts#listsPresentedLayer: its flat list, on its root, a `screen` when UIKit's dismiss
 *   region lies over the whole screen; and `backdropOf`: a `backdrop` on the unlabelled, id-less element over the
 *   whole screen it lists between a menu's card and the screen beneath); read on every tree, since a flagless WDA
 *   payload still types an alert. A ROOT the source marks is a presented layer listed ALONE — the screen beneath it is
 *   not in the tree, so a target missing from it may lie there, unlisted (`alone`; lab note L1, iOS point 4).
 * - BY SHAPE (`byShape`): the FALLBACK for a tree whose source did not judge presented layers (no
 *   dialect.ts#TreeDialect.judgesPresentations): a later screen-sized layer stacked over the target's own screen inside
 *   one window, carrying content — idb's flat list (where it never holds), Android's window, a flagless WDA payload,
 *   a normalized snapshot printed without the mark. Never asked of a judged tree: there the marks are the presented
 *   layers, and a layer the source did not mark presents nothing.
 *
 * The interface (`Presentation`):
 * - `over(node)` — what presentation says of the nodes drawn after a TARGET (`PresentedOver`): which of them a
 *   presented layer leaves undrawn for it, which is a presented layer's cover reaching the whole screen, which is the
 *   surface of a screen presented over it (and on what evidence: a source's fact, or an inference), and which frame
 *   excuse gives way over such a screen.
 * - `topmostAt(point)` — the presented layer on top at a point for NO target (`PresentedTop`), off its own scroll
 *   views.
 * - `press(surface)` — a presented surface as a sentence quotes it (`PresentedPress`): where it presses and, when it
 *   is a marked layer's cover, what that layer is (`MarkedLayer`) — the verbs' one view of a source's mark.
 * - `alone` — the presented layer the tree lists ALONE: its root, which the source marks presented — the screen
 *   beneath it is not in the tree, so a target not found may lie there.
 * - `topmost` — the topmost marked layer over the tree's own content, the root left out.
 * - `fallback` — whether the shape adapter infers what the source did not judge (`shape`), none on a judged tree.
 *
 * The policy is ADR 0018's and unchanged by where it lives: the source's marks first, the shape only as the fallback
 * of a tree whose source did not judge; the target's own visibility is never evidence alone.
 * docs/adr/0018-a-later-stacked-screen-layer-covers-the-screen-beneath.md
 */
export interface Presentation {
  /**
   * The adapter that infers presented screens on this tree (`byShape`): undefined on a tree whose source judged
   * presented layers itself (dialect.ts#TreeDialect.judgesPresentations), which no shape is asked of. No production
   * code reads it: it is the test surface for which adapters a tree gets (tests/ui-tree/presentation.test.ts).
   */
  readonly fallback: 'shape' | undefined;
  /**
   * The presented layer the tree lists ALONE, as a sentence names it (`MarkedLayer`): the source marks the tree's ROOT
   * presented — uiautomator's one window (it lists the active window only, dialect.ts#TreeDialect.activeWindow), idb's flat list
   * holding UIKit's dismiss region (it lists only what a presentation leaves to accessibility) — so the screen beneath
   * it is not in the tree and a target not found may lie there. Undefined on any other tree: one that lists every
   * window (WDA's, which marks layers, never its root), where a target missing beside a marked alert is missing, and
   * one whose root is not marked.
   */
  readonly alone: MarkedLayer | undefined;
  /**
   * The TOPMOST presented layer the source marks over the tree's own content, as a sentence names it (`MarkedLayer`):
   * on a tree with ancestry, the last marked layer whose cover lies on the screen (`byMarks`), the root left out — a
   * layer listed `alone` covers nothing of its own tree. Its kind says what a stroke for no target may go over beneath
   * it: a typed one (an alert, an action sheet, a popover, a dialog) takes every touch, its element no list; a `screen`
   * layer (a sheet) holds its own scroll views (interact/scroll-read.ts#mainScrollerOf). Undefined when none: a screen
   * presented by shape alone is not one.
   */
  readonly topmost: MarkedLayer | undefined;
  /** What presentation says of the nodes drawn after `node` as a TARGET (`PresentedOver`); a node not in the tree has nothing presented over it. */
  over(node: UiNode): PresentedOver;
  /**
   * The presented layer a touch-down at `point` lands on, for NO target (`PresentedTop`): the topmost layer the source
   * marks (`byMarks`) on the screen — its reach is the whole screen, so it takes every touch — unless the point lies on
   * a scroll view of that layer's own (a stroke scrolling the alert's own content, a search inside a sheet's own list;
   * no layer beneath it is asked). A screen presented by shape alone is not asked here. Undefined when none.
   */
  topmostAt(point: Point): PresentedTop | undefined;
  /**
   * A presented surface as a sentence quotes it (`PresentedPress`): where it presses — the whole screen for a marked
   * layer's cover (a typed layer's element, a `screen` layer itself), else its rect — and that layer, when it is one's
   * cover.
   */
  press(surface: UiNode): PresentedPress;
}

/**
 * A presented layer the tree source marks (`UiNode.presentation`), as a sentence names it: its kind and its label (its
 * element's, for a typed layer).
 */
export interface MarkedLayer {
  readonly kind: PresentationKind;
  readonly label?: string;
  /**
   * The layer is LISTED AHEAD of what it covers: it covers what its flat list lists after it, never what is listed
   * before it (`byMarks`: a backdrop a flat list lists between the menu's card and the screen beneath) — so its words
   * say it is listed before the screen's content (ui-tree/remedy-text.ts), whichever source listed it. Absent on every
   * other layer.
   */
  readonly listedAhead?: true;
}

/**
 * A presented surface as a sentence quotes it (`Presentation.press`): the `surface` draw order named
 * (draw-order.ts#DrawOrder.presentedAt, #presentedOver, #markedAt, or cover.ts#Cover.presented), where it presses
 * (`reach`: the whole screen for a marked presented layer's cover — a typed layer's element, a `screen` layer itself —
 * else its rect), and that marked `layer` when it is one's cover.
 */
export interface PresentedPress {
  readonly surface: UiNode;
  readonly reach: Rect;
  readonly layer?: MarkedLayer;
}

/**
 * The evidence a presented surface is named on (`PresentedOver.surface`): a source's FACT (a node of a layer the source
 * marks presented) or an INFERENCE (the shape of a screen-sized layer stacked over the target's). Draw order's `hidden`
 * row lets only an inference outvote the source's own hidden flag (`UiNode.hidden`): a sheet layer WDA reports `0/0`
 * whole over a list, on a tree whose source did not judge, still covers by its shape; a hidden node of a marked
 * `screen` layer stays excused, the layer covering through its cover instead (ADR 0019).
 */
export type SurfaceBy = 'fact' | 'inferred';

/**
 * What presentation says of the nodes drawn after one TARGET (`Presentation.over`), each asked of a node of the walk
 * (placed.ts#Placed) drawn after it — draw order picks those, and judges them by its rows.
 */
export interface PresentedOver {
  /**
   * `p` is drawn for the target at all: false for what a TYPED marked layer over it holds besides its element (its dim,
   * a bare frame or not; the element's backdrop leaves) — drawn on the layer, no cover of its own; true for every other
   * node.
   */
  drawn(p: Placed): boolean;
  /**
   * `p` is the COVER of a marked presented layer over the target (a typed layer's element, a `screen` layer itself):
   * it reaches the whole screen and draws whatever the rows say. A boolean, not a reach: each reader branches on it for
   * more than the rect (it skips the rows, and `exposure` otherwise asks a flat list's pinned reach), so answering a
   * reach here would move no branch out of draw order.
   */
  wholeScreen(p: Placed): boolean;
  /**
   * `p` is the SURFACE of a screen presented over the target's, and on what evidence (`SurfaceBy`): a node of a marked
   * `screen` layer over it (`fact`), or a cover the shape fallback names (`inferred`, which wins where both hold: the
   * `hidden` row asks it). Asked of any node drawn after the target; pure.
   */
  surface(p: Placed): SurfaceBy | undefined;
  /** `row`'s frame excuse of `p` (placed.ts#FRAME_EXCUSES) gives way: `p` lies on a screen presented over the target's, by shape. */
  givesWay(row: FrameRow, p: Placed): boolean;
  /**
   * The covers of marked layers LISTED AHEAD of the target that lie over it (`MarkedLayer.listedAhead`), in the walk's
   * order: a flat list's backdrop (`byMarks`), which covers what is listed after it. Each is a cover `wholeScreen`
   * answers true of; draw order counts them as drawn over the target, after everything listed after it. Empty on every
   * other tree.
   */
  readonly coversAhead: readonly Placed[];
}

/**
 * The presented layer on top at a point for no target (`Presentation.topmostAt`): its `cover` (a typed layer's
 * element; a `screen` layer itself) and, for a `screen` layer, its own nodes that hold the point and that the source
 * does not report hidden (`UiNode.hidden`), in walk order — draw order names the last of them that draws by the column
 * needing no target, else the cover. Empty for a typed layer, which is named by its element alone.
 */
export interface PresentedTop {
  readonly cover: Placed;
  readonly at: readonly Placed[];
}

/** One adapter's answers (`byMarks`, `byShape`); `presentationOf` composes them. */
interface PresentationAdapter {
  /** `Presentation.alone`: only the marks adapter's to answer. */
  readonly alone?: MarkedLayer;
  /** `Presentation.topmost`: only the marks adapter's to answer. */
  readonly topmost?: MarkedLayer;
  over(places: readonly Placed[]): PresentedOver;
  topmostAt(point: Point): PresentedTop | undefined;
  /** The marked layer `surface` is the cover of — its reach the whole screen — or undefined. */
  layerOf(surface: UiNode): MarkedLayer | undefined;
}

const NOTHING_OVER: PresentedOver = { drawn: () => true, wholeScreen: () => false, surface: () => undefined, givesWay: () => false, coversAhead: [] };

/** The first adapter's answer to `key` (`Presentation.alone`, `.topmost`): only the marks adapter's to give. */
const firstOf = (adapters: readonly PresentationAdapter[], key: 'alone' | 'topmost'): MarkedLayer | undefined =>
  adapters.reduce<MarkedLayer | undefined>((found, a) => found ?? a[key], undefined);

/**
 * The presentation of `tree`, over its walk (`order`, placed.ts#walkOf — draw order hands its own, so the tree is
 * walked once) and each node's places in it (`places`, placed.ts#placesBy — draw order hands its own too): the marks
 * adapter on every tree, and the shape fallback (`Presentation.fallback`) only on a tree whose source did not judge
 * presented layers.
 * The tree must not change while the answer is in use.
 */
export function presentationOf(tree: UiNode, order: readonly Placed[] = walkOf(tree), places: ReadonlyMap<UiNode, readonly Placed[]> = placesBy(order)): Presentation {
  const screen = screenOf(tree);
  const screenArea = rectArea(screen);
  const dialect = dialectOf(tree);
  const fallback = dialect.judgesPresentations ? undefined : ('shape' as const);
  const adapters: readonly PresentationAdapter[] = [byMarks(order, screen, dialect.ancestry), ...(fallback === 'shape' ? [byShape(screenArea, dialect.ancestry)] : [])];
  return {
    fallback,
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

/**
 * `Presentation.alone` of `tree` without the rest of its presentation: the presented layer the tree lists alone, asked
 * only when the source marks the root — `alone` answers of a marked root alone, so the test is a cost guard too, and an
 * unmarked tree pays no walk. For the askers that want nothing else of the presentation (miss.ts#missOf,
 * bare-tree.ts#listsPresentedAlone).
 */
export const presentedAloneOf = (tree: UiNode): MarkedLayer | undefined => (tree.presentation === undefined ? undefined : presentationOf(tree).alone);

// ── By marks: the tree source's facts ────────────────────────────────────────────────────────────────────────────

/**
 * A presented layer the tree source marks, as this module reads it (`markOf`): the `layer` (a Window's direct child, or
 * under WDA an in-window backdrop inside one: adapters/wda-source.ts#inWindowBackdrops), its `kind`, the `element`
 * naming a typed layer (`UiNode.presentationElement`: the alert, the action sheet, the popover), and the `cover` that
 * reaches the whole screen for it — that element, else the layer itself.
 */
interface PresentedLayer {
  readonly layer: Placed;
  readonly kind: PresentationKind;
  readonly element?: Placed;
  readonly cover: Placed;
  /** The layer as a sentence names it (`MarkedLayer`: its kind, its cover's label). */
  readonly named: MarkedLayer;
}

/**
 * THE reading of the tree source's presented-layer marks (ADR 0018: `UiNode.presentation` on the layer,
 * `UiNode.presentationElement` on a typed layer's element): the presented layer `layer` is, among the walk's `order`;
 * undefined for any other node. A typed layer whose element is not marked (a hand-built tree) is its own
 * cover, named by its own label.
 */
const markOf = (layer: Placed, order: readonly Placed[], ancestry: boolean): PresentedLayer | undefined => {
  const kind = layer.node.presentation;
  if (kind === undefined) return undefined;
  const element = isTyped(kind) ? order.slice(layer.at, layer.end).find((p) => p.node.presentationElement === true) : undefined;
  const cover = element ?? layer;
  const named: MarkedLayer = { kind, ...(cover.node.label ? { label: cover.node.label } : {}), ...(isListedAhead(layer, ancestry) && { listedAhead: true as const }) };
  return { layer, kind, ...(element !== undefined && { element }), cover, named };
};

/**
 * A marked `layer` is LISTED AHEAD of what it covers — it covers what is listed after it, not before it: a non-root
 * layer of a FLAT LIST (idb's: no `ancestry`, the caller's, dialect.ts#TreeDialect). idb lists the unhidden blur menu's backdrop between the
 * menu's card and the screen beneath it (K, W, the backdrop, A–D: adapters/ios-tree-source.ts#backdropOf) — so the
 * card, listed before it, is drawn over it, and the screen, listed after it, beneath it. A marked ROOT is the whole
 * list (`alone`) and covers nothing of it.
 */
const isListedAhead = (layer: Placed, ancestry: boolean): boolean => !ancestry && layer.parent !== undefined;

/**
 * THE MARKS ADAPTER: the layers the tree source marks presented (`markOf`), read on every tree. A LAYER it marks covers
 * every node drawn before it and outside it through the whole screen — a typed layer (WDA's alert, action sheet or
 * popover) through its element alone, its one cover; a `screen` layer (one WDA's visibility flags show presented)
 * reaching the whole screen with its own nodes covering where they draw — each that screen's surface; a `backdrop`
 * (WDA's in-window backdrop, a childless node inside a layer) judged as a `screen` layer, its own cover with no nodes
 * of its own, whatever is listed after it outside it (its menu card) not beneath it — only its words differ
 * (remedy-text.ts#presentedRemedy). On a FLAT LIST (idb's) the order runs the other way for a marked non-root layer
 * (`isListedAhead`): idb lists its backdrop after the menu's card and before the screen beneath, so it covers what is
 * listed AFTER it and never what is listed before it — draw order counts it over such a target through
 * `PresentedOver.coversAhead` (ADR 0018, the amendment "idb's backdrop"). No stacked-screens, window or bare-frame
 * condition: those are the shape fallback's inferences (`byShape`), which the mark makes moot. A marked ROOT is a layer
 * listed ALONE (`alone`): uiautomator's one window, idb's flat list — nothing of the tree lies outside it, so it covers
 * no target, and for no target its cover takes every touch-down (`topmostAt`).
 */
function byMarks(order: readonly Placed[], screen: Rect, ancestry: boolean): PresentationAdapter {
  /**
   * The marked layers whose cover lies ON the screen, in the walk's order: one whose rect shares no area with the
   * screen (0x0, or wholly off it — WDA keeps a dismissed alert in its tree) presents nothing. Judged by the rect alone,
   * never by WDA's visibility flags (`UiNode.hidden`): an alert mid-animation may read hidden while it already takes
   * every touch. A root of no area is the exception: idb's flat list hangs under a 0x0 root (adapters/ios-tree-source.ts
   * #parseIdbDescribeAll), and a mark on it is the whole listing's, which lies where its nodes do — on the screen.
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
    /**
     * The marked layers over the target at `places`: each drawn after it and OUTSIDE it (on a flat list, a non-root one
     * listed BEFORE it: `isListedAhead`) — never one holding it (a layer's own nodes are not beneath it: the popover's
     * `dismiss popup` is the way to close it), nor one in its subtree; never over the keyboard's own nodes
     * (`Placed.inKeyboard`): the keyboard is drawn over the app's windows, wherever WDA lists its Window. A typed
     * layer's element is its cover and what else it holds is drawn on it; a `screen` layer's own nodes stay covers,
     * judged by the rows, and each one is a presented surface, so the cover named at a point is what of the layer is on
     * top there, the layer itself only where nothing of it draws.
     */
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
      // A node the source says is not shown (`UiNode.hidden`) neither scrolls nor is named here, as draw order's
      // `hidden` row judges it for a target: the stroke for no target and the one for a target agree.
      const own = (layer: Placed): readonly Placed[] => order.slice(layer.at + 1, layer.end).filter((p) => p.node.hidden !== true);
      // The last marked layer takes the touch (its reach is the whole screen): on a scroll view of its own the stroke
      // scrolls it, and no layer beneath is asked.
      const on = marked.at(-1);
      if (on === undefined || own(on.layer).some((p) => scrolls(p.node) && containsPoint(p.node.rect, point))) return undefined;
      return { cover: on.cover, at: isTyped(on.kind) ? [] : own(on.layer).filter((p) => containsPoint(p.node.rect, point)) };
    },
    layerOf: (surface) => marked.find(({ cover }) => cover.node === surface)?.named,
  };
}

// ── By shape: the fallback for a tree whose source did not judge ─────────────────────────────────────────────────

/**
 * `n` carries something DRAWABLE: a descendant that is neither an empty frame (`emptyFrame`) nor an itemless toolbar
 * (`itemless`, whose frames are not looked into). False of a leaf, of a node of empty frames only, and of one whose
 * content is only itemless toolbars (WDA's `toolbar 'Toolbar'` hosts, the parked accessory's Window).
 */
const carriesContent = (n: UiNode): boolean => n.children.some((child) => !itemless(child) && (!emptyFrame(child) || carriesContent(child)));

/**
 * The child of `both` on `placed`'s branch — or `placed` itself when it is one: the layer `placed` lies in below
 * `both`.
 */
const layerOf = (placed: Placed, both: Placed): Placed => {
  let layer = placed;
  while (layer.parent !== undefined && layer.parent !== both) layer = layer.parent;
  return layer;
};

/**
 * `placed` lies on a screen PRESENTED over `target`'s, by shape: a later screen-sized layer stacked over the target's
 * own, inside one window and outside scrolled content, carrying content. Each condition:
 * - two STACKED SCREENS (placed.ts#stackedScreens, asked of the node as of a scroller: below the node holding both,
 *   each lies in a screen-sized layer of its own) INSIDE ONE WINDOW — the node holding both is not the tree's root,
 *   whose children are WDA's Windows (the parser's 0×0 holder of Android's, idb's flat list): a later Window may be a
 *   pass-through one, the parked input-accessory Window over every screen (wda-source-myport-2fa-keyboard-parked.json),
 *   so across Windows only content covers;
 * - NOT IN SCROLLED CONTENT: the node holding both neither scrolls nor lies in anything that scrolls — layers of a
 *   scroll view's content are one screen's (Finportal's RN ScrollView lays a full-screen background container and
 *   then its `0,0 402x877` content container, which would read as a screen stacked over the background's frames);
 * - its layer — the child of the node holding both on its branch (`layerOf`) — carries something drawable
 *   (`carriesContent`): not only empty frames and itemless toolbars (WDA's `toolbar 'Toolbar'` hosts).
 * Asked through `givesWay`: of a node a frame row would excuse, and of a node a row would name as a presented surface
 * (`presentedSurface`, through the row's `surfaceCandidate`).
 */
const presentedOver = (placed: Placed, target: Placed, screenArea: number): boolean => {
  const both = holderOf(placed, target);
  if (both?.parent === undefined || scrolls(both.node) || both.scroller !== undefined) return false;
  return carriesContent(layerOf(placed, both).node) && stackedScreens(placed, target, screenArea, both);
};

/**
 * Each frame row's part of the exception over a presented screen: the nodes of it that give way (`overPresented`; the
 * rest of the exception is `givesWay`'s, one for the three) and the nodes it would name as a presented screen's
 * surface (`surfaceCandidate`: `structural`'s is any structural node, excused or not, since a labelled dim covers
 * anyway; the other two rows' is the node they excuse, `excused`).
 */
const OVER_PRESENTED: Record<FrameRow, { readonly overPresented: (node: UiNode, screenArea: number) => boolean; readonly surfaceCandidate: (node: UiNode, excused: () => boolean) => boolean }> = {
  structural: {
    // A leaf that fills the screen: a dimming view. A wrapper with children may be a pass-through layer.
    overPresented: (node, screenArea) => node.children.length === 0 && fillsScreen(node.rect, screenArea),
    // Any structural node, labelled or valued too: a dim the app or UIKit labelled is still a presented screen's
    // surface.
    surfaceCandidate: (node) => STRUCTURAL_ROLES.has(node.role),
  },
  screenSizedHost: {
    // A scroll view only (a sheet's form); any other host may pass touches through.
    overPresented: (node) => CONTENT_FRAMED_ROLES.has(node.role),
    surfaceCandidate: (_node, excused) => excused(),
  },
  contentFramed: {
    // Every scroll view this row excuses.
    overPresented: () => true,
    surfaceCandidate: (_node, excused) => excused(),
  },
};

/**
 * THE SHAPE ADAPTER: a PRESENTED SCREEN INFERRED FROM SHAPE, the fallback asked only of a tree whose source did not
 * judge presented layers itself (no dialect.ts#TreeDialect.judgesPresentations): idb's flat list, a WDA payload carrying
 * no visibility flags, and a normalized snapshot whose root carries no such mark (as the snapshots kept as fixtures and
 * in the differential corpus do not) — and Android's tree, whose parser marks only the one window it dumps. A tree
 * whose source judged never reaches it: there the marked layers are the presented ones (`byMarks`), and a later
 * screen-sized layer the source did not mark presents nothing.
 *
 * Why it still exists: those trees carry no presented-layer fact, and without the shape a screen presented over
 * the target's — an RN transparent Modal's dimming leaf, a sheet's form — reads as not covering it: its dim and its
 * scroll view are what the frame rows excuse. On idb's flat list it never holds (every node's holder is the root, no
 * window of its own). On Android a dialog's or a bottom sheet's window is dumped alone, so the screen beneath is
 * absent, not covered; the rule fires on SystemUI's notification shade, where it misreads the shade's notification
 * stack as a screen presented over its own quick settings.
 *
 * Two questions, one rule (`givesWay`), both asked per target (`PresentedOver`):
 *
 * `givesWay` — A SURFACE OVER THE SCREEN BENEATH: the exception to the frame rows (placed.ts#FRAME_EXCUSES) — a node a
 * frame row excuses, or one a row would name as a presented surface (`presentedSurface`, through the row's
 * `surfaceCandidate`: for `structural` any structural node, excused or not), whose own `overPresented` holds
 * (`structural`: a LEAF that FILLS THE SCREEN, `fillsScreen`; `screenSizedHost` and `contentFramed`: a scroll view,
 * drawing only through its rows), covers a target (or, asked by `presentedSurface`, is named a presented surface) when
 * it lies on a screen presented over the target's (`presentedOver`) and is no bare frame (`emptyFrame` with nothing
 * drawable in it — a spacer of the layer stays excused, so a leaf the app named, the RN Modal's dimming root
 * `forgot_overlay`, covers and an anonymous one does not). Only surfaces that draw their whole rect: a dimming leaf, a
 * sheet's scroll view. A smaller leaf stays excused: every unmapped Android leaf is an `other`, every RN View leaf
 * under WDA too, so an icon's parts or a field's wrapper would read as a screen's surface. A wrapper or a host WITH
 * children stays excused over another screen too — it may be a pass-through layer drawing only its content: measured,
 * Safari's `CapsuleViewController 0,0 402x874` (its bottom bar, Back and Tabs) laid in the app's Window after the web
 * view, whose links were measured tapped. Measured: Finportal's RN transparent Modal (its dimming leaf, its card) and
 * Contacts' New Contact page sheet (its form `scrollable 0,62 402x812`, 0.929 of the screen), each laid in the app's
 * Window after the screen beneath, which a tap was sent to through the layer.
 *
 * `presentedSurface` — a cover of `target` that is the SURFACE of a screen presented over it (`PresentedOver.surface`,
 * `inferred`): a node some frame row names as a candidate (`surfaceCandidate`) and whose exception over a presented
 * screen holds (that row's `givesWay`). For `structural`, a STRUCTURAL leaf that fills the screen on a presented layer,
 * whether that row excuses it or not — labelled or valued, it covers anyway, so only what the sentences say of it is
 * the exception's: UIKit's `container 'dismiss popup' id=PopoverDismissRegion`, the dim of a half-height SwiftUI sheet
 * (`-402,-874 1206x2622`) and of Contacts' discard popover (`0,0 402x874`), each a leaf beside what it dims, whose
 * swipe "out from under" moved the sheet to another detent and closed the popover; for the other two rows, a scroll
 * view they excuse and that gives way.
 *
 * Asks nothing of a point and names no layer (`topmostAt`, `layerOf`): a screen presented by shape alone is no
 * stroke's stop for a target not in the tree. The decision and its residuals:
 * docs/adr/0018-a-later-stacked-screen-layer-covers-the-screen-beneath.md
 */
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
