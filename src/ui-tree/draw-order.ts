import { INPUT_ROLE, rectArea, rectIntersection, sameRect, sameRectWithinPixel, STRUCTURAL_ROLES, type DrawnOverStrip, type Point, type Rect, type UiNode } from '../adapters/types.js';
import { coverAtPoint, type Cover } from './cover.js';
import { containsPoint, flatListBarLine, largestRect, overlapsPastSlack, rectCentre, rectWithin, screenOf, subtract } from './geometry.js';
import { framesOver, NO_FRAMES_OVER, unshownInside, type FramesOver } from './frame-shown.js';
import { emptyFrame, FRAME_EXCUSES, fillsScreen, framesOnly, holderOf, isScrollIndicator, itemless, placesBy, screenSized, stackedScreens, toldTapLayer, walkOf, within, type FrameRow, type Placed } from './placed.js';
import { presentationOf, type Presentation, type PresentedOver } from './presentation.js';
import { isInteractive, tapPoint } from './selectors.js';
import { isScrollViewOf } from './scroll-containers.js';
import { mayBeWrapper } from './listed-beside.js';
import { controlBeneath, controlsOn, listsOrderUntold, NO_READING_ORDER, readingOrderOf, takesTap, type ReadingOrder } from './reading-order.js';
import type { SeenOrder } from './seen-order.js';
import { flatListKeyboardBand } from './soft-keyboard.js';
import { dialectOf } from './dialect.js';

/**
 * Pre-order is read as paint order, as measured on WDA and Compose. SwiftUI and classic Android Views list siblings in
 * reading order instead (`UiNode.readingOrder`).
 */
export interface DrawOrder {
  /** Undefined when this tree has no such container, as against nothing drawn over it. */
  drawnOver(container: Rect): readonly UiNode[] | undefined;
  /** Leaves out a node holding the whole container: a wrapper is no evidence of a cover at a touch-down. */
  drawnOverAt(container: Rect, point: Point): UiNode | undefined;
  /** `within` is already cut to the screen above the keyboard, which is never a cover here. */
  exposure(node: UiNode, within: Rect): Exposure;
  /** Answers also for a node outside the judged box, for which `exposure` finds no covers. */
  presentedAt(node: UiNode, point: Point): UiNode | undefined;
  presentedOver(node: UiNode): UiNode | undefined;
  readonly presentation: Presentation;
  /** For a stroke on behalf of no target: marked layers only, not a screen presented by shape. */
  markedAt(point: Point): UiNode | undefined;
  /** `region` may lie outside `node`'s own rect. */
  coversOf(node: UiNode, region: Rect): readonly UiNode[];
  /** A line, not a reading: idb's keyboard state stays unknown, and a blind dismissal key was measured to submit. */
  readonly keyboardBandTop: number | undefined;
  ofKeyboardBand(node: UiNode): boolean;
  /** The covers that hide pixels, not those that only take the touch (docs/adr/0003). */
  paintsOver(node: UiNode, within: Rect): readonly Cover[];
}

/**
 * About half of Apple's 44-pt target, as a share of the shorter side: tree units are points on iOS, pixels on Android.
 */
export const MIN_TAP_PIECE_FRACTION = 0.06;

export const minTapPiece = (screen: { readonly width: number; readonly height: number }): number => Math.round(MIN_TAP_PIECE_FRACTION * Math.min(screen.width, screen.height));

export interface CentreControl {
  readonly node: UiNode;
  /** Which of two nodes that take a tap at the centre is on top is not told. */
  readonly untold?: true;
}

export interface Exposure {
  /** The fraction of the node's whole area, 0 to 1. */
  readonly shows: number;
  readonly covers: readonly Cover[];
  /** One of the subtraction's pieces, not the largest empty rectangle. */
  readonly largest?: Rect;
  /** Not all are covers: which is on top is not told, so a moved tap keeps off them. */
  readonly aimedClearOf: readonly UiNode[];
  /** Controls lying on the node, no covers of it: a moved tap there would press them (docs/adr/0015). */
  readonly aimedOffControls: readonly UiNode[];
  readonly centreCover?: Cover;
  /** No covers, yet a tap at the centre may press them (docs/adr/0016). */
  readonly centreExcused: readonly UiNode[];
  /** The control inside it that a tap at its clear centre lands on (docs/adr/0015). */
  readonly centreControl?: CentreControl;
  readonly seenClear: readonly UiNode[];
  readonly tapAt?: { readonly point: Point; readonly moved: false } | { readonly point: Point; readonly moved: true; readonly piece: Rect };
  readonly minPiece: number;
}

interface Seen {
  readonly screenArea: number;
}

interface SeenFor extends Seen {
  readonly target: Placed;
  readonly over: PresentedOver;
  readonly ancestry: boolean;
  /** The walk's length when there is none, or the tree is no flat list. */
  readonly contentFrom: number;
  readonly barLine: number;
  /** Later nodes from this index on are no cover; the walk's length when there is no break. */
  readonly readingBreak: number;
  readonly bottomChrome: ReadonlySet<Placed>;
  readonly padsTouchTargets: boolean;
  readonly labelOverhang: number;
  readonly readingOrder: ReadingOrder;
  readonly framesOver: () => FramesOver;
  readonly unshown: (p: Placed) => boolean;
  readonly orderSeen: SeenOrder | undefined;
}

/** True excuses the node: it draws nothing of its own for that question. */
interface Row {
  readonly drawnOver?: (placed: Placed, seen: Seen) => boolean;
  readonly target?: (placed: Placed, seen: SeenFor) => boolean;
}

const repeats = (node: UiNode, target: UiNode): boolean => {
  if (node.identifier !== null && node.identifier !== '' && node.identifier === target.identifier) return true;
  const own = [target.label, target.placeholder, target.value].filter((t): t is string => typeof t === 'string' && t !== '');
  return [node.label, node.value].some((t) => t !== null && own.includes(t));
};

const siblingOf = (placed: Placed, target: Placed): placed is Placed & { readonly parent: Placed } => placed.parent !== undefined && placed.parent === target.parent;

const drawnOn = (placed: Placed, { target, ancestry, screenArea }: SeenFor): boolean => {
  const { node } = placed;
  return (
    siblingOf(placed, target) &&
    !isInteractive(node) &&
    (!toldTapLayer(placed, target, screenArea) || rectWithin(node.rect, target.node.rect)) &&
    (ancestry || repeats(node, target.node)) &&
    node.rect.width < target.node.rect.width &&
    node.rect.y + node.rect.height <= target.node.rect.y + target.node.rect.height &&
    containsPoint(target.node.rect, tapPoint(node))
  );
};

/** One wrapper down, as measured on Compose; deeper still covers. */
const ownContent = ({ node, parent }: Placed, about: SeenFor): boolean =>
  parent !== undefined &&
  about.target.node.children.length === 0 &&
  !isInteractive(node) &&
  rectWithin(node.rect, about.target.node.rect) &&
  drawnOn(parent, about);

const spansWidth = (control: Rect, parent: Rect): boolean => control.x === parent.x && control.width === parent.width;

/** Compose pads a small control evenly to its 48-dp touch target; an odd margin rounds by a pixel. */
const paddedOn = (control: Rect, parent: Rect, target: Rect): boolean => {
  const insets = [control.x - parent.x, parent.x + parent.width - control.x - control.width, control.y - parent.y, parent.y + parent.height - control.y - control.height];
  const least = Math.min(...insets);
  const most = Math.max(...insets);
  const [c, t] = [rectCentre(control), rectCentre(target)];
  return least >= 1 && most - least <= 1 && 2 * most <= Math.min(control.width, control.height) + 1 && Math.abs(c.x - t.x) <= 1 && Math.abs(c.y - t.y) <= 1;
};

/** About 2 pt or dp on a phone, as a share of the shorter side: the tree does not tell its density (docs/adr/0014). */
export const LABEL_OVERHANG_FRACTION = 0.005;

export const labelOverhang = (screen: { readonly width: number; readonly height: number }): number => Math.round(LABEL_OVERHANG_FRACTION * Math.min(screen.width, screen.height));

/** WDA lists React Native's text input inside an unnamed component view of the same rect. */
const outermostSelf = (placed: Placed): Placed => {
  let self = placed;
  while (self.parent !== undefined && nothingBut(self.parent.node, self.node)) self = self.parent;
  return self;
};

const inputOf = (node: UiNode): UiNode | undefined => {
  let self = node;
  while (self.children.length === 1 && nothingBut(self, self.children[0])) self = self.children[0];
  return self.role === INPUT_ROLE ? self : undefined;
};

const nothingBut = (wrapper: UiNode, inner: UiNode): boolean =>
  emptyFrame(wrapper) &&
  wrapper.children.length === 1 &&
  wrapper.children[0] === inner &&
  sameRectWithinPixel(wrapper.rect, inner.rect);

const unlabelledControl = (node: UiNode): boolean => isInteractive(node) && !node.label && !node.value;

const ownButton = (control: Placed, { target, screenArea, padsTouchTargets }: SeenFor): boolean =>
  unlabelledControl(control.node) &&
  siblingOf(control, target) &&
  rectWithin(target.node.rect, control.node.rect) &&
  (spansWidth(control.node.rect, control.parent.node.rect) || (padsTouchTargets && paddedOn(control.node.rect, control.parent.node.rect, target.node.rect))) &&
  !screenSized(control.parent.node, screenArea);

/** A label spans its field's height; a text the field merely lies over is shorter (docs/adr/0014). */
const ownField = (placed: Placed, { target, labelOverhang: overhang }: SeenFor): boolean => {
  const input = inputOf(placed.node);
  if (input === undefined || !unlabelledControl(input) || !containsPoint(input.rect, rectCentre(target.node.rect))) return false;
  const { x, y, width, height } = input.rect;
  return (
    rectWithin(target.node.rect, { x: x - overhang, y: y - overhang, width: width + 2 * overhang, height: height + 2 * overhang }) &&
    spansHeight(target.node.rect, input.rect, overhang) &&
    siblingOf(outermostSelf(placed), target)
  );
};

/** docs/adr/0014 seen from the field: React Native draws the transparent field over its label. */
const ownLabelOf = (label: Placed, field: Placed, overhang: number): boolean => {
  const input = inputOf(field.node);
  return label.node.role === 'text' && input !== undefined && spansHeight(label.node.rect, input.rect, overhang);
};

const spansHeight = (label: Rect, field: Rect, overhang: number): boolean =>
  Math.abs(label.y - field.y) <= overhang && Math.abs(label.y + label.height - (field.y + field.height)) <= overhang;

const frameExcused = (row: FrameRow, placed: Placed, { target, screenArea, ancestry, over }: SeenFor): boolean => FRAME_EXCUSES[row](placed, target, screenArea, ancestry) && !over.givesWay(row, placed);

/** The columns differ on purpose: each answer is kept as its question was measured. */
const NOT_DRAWN = {
  noArea: {
    drawnOver: ({ node }) => !(rectArea(node.rect) > 0),
    target: ({ node }) => !(rectArea(node.rect) > 0),
  },

  /**
   * A Compose tab bar's host is an unlabelled container that swallows touches, so a structural node with content covers
   * unless it only wraps the target.
   */
  structural: {
    drawnOver: ({ node }) => STRUCTURAL_ROLES.has(node.role) && node.children.length === 0 && !node.label && !node.value,
    target: (placed, about) => !about.framesOver().hiding.has(placed) && (about.unshown(placed) || frameExcused('structural', placed, about)),
  },

  /**
   * WDA lists a SwiftUI toolbar host with the screen's full frame after every row. An interactive host (a modal's
   * backdrop) takes the tap.
   */
  screenSizedHost: {
    drawnOver: ({ node }, { screenArea }) => screenSized(node, screenArea),
    target: (placed, about) => frameExcused('screenSizedHost', placed, about),
  },

  /** An iOS scroll view runs under translucent bars that WDA lists before it, so only its content can cover. */
  contentFramed: {
    target: (placed, about) => frameExcused('contentFramed', placed, about),
  },

  /**
   * iOS rows scroll under a translucent top bar whose buttons WDA lists first. A scroller in a later stacked screen
   * still covers.
   */
  scrolledContent: {
    target: ({ scroller }, { target, screenArea }) => {
      if (scroller === undefined || within(target, scroller)) return false;
      return !stackedScreens(scroller, target, screenArea);
    },
  },

  /**
   * idb lists the top bar's items before the content, so content ending inside the bar's band is no cover of them
   * (docs/adr/0004).
   */
  flatListChrome: {
    target: ({ node, at }, { target, contentFrom, barLine }) => target.at < contentFrom && at >= contentFrom && node.rect.y + node.rect.height <= barLine,
  },

  /**
   * idb lists in reading order within a container, so a later node starting above the target belongs to another one
   * (docs/adr/0015).
   */
  flatListReadingOrder: {
    // `readingOrder` is read last: its getter walks the siblings.
    target: (placed, about) => placed.at >= about.readingBreak && !about.bottomChrome.has(placed) && !about.readingOrder.coversAfter.has(placed),
  },

  /**
   * A floating label is listed after its field as a sibling. In idb's flat list every node is a sibling, so there it
   * must also repeat the target.
   */
  onTarget: {
    target: (placed, about) => drawnOn(placed, about) || ownContent(placed, about),
  },

  /**
   * Compose lists a button's label and, after it, the unlabelled button itself: a tap on the label lands on it. For a
   * text input over its label, docs/adr/0014.
   */
  ownControl: {
    target: (placed, about) => !isInteractive(about.target.node) && (ownButton(placed, about) || ownField(placed, about)) && !fillsScreen(placed.node.rect, about.screenArea),
  },

  /** WDA lists a scroll view's or a text field's indicators last among its children, over its rows. */
  scrollIndicator: {
    target: ({ node, parent }) => isScrollIndicator(node, parent?.node),
  },

  /** idb repeats an element and its accessibility twin at one frame. */
  sameFrame: {
    target: ({ node }, { target }) => sameRect(node.rect, target.node.rect),
  },

  /** WDA lists empty toolbars, one the screen's size, over the stock New Contact sheet; they draw nothing. */
  itemlessToolbar: {
    target: ({ node }) => itemless(node),
  },

  /** The keyboard is cut out of the judged box by its reading (ui-tree/keyboard-cover.ts), never judged here. */
  keyboard: {
    drawnOver: ({ inKeyboard }) => inKeyboard,
    target: ({ inKeyboard }) => inKeyboard,
  },

  /** `drawnOver` still counts a hidden node: no measurement asked it (docs/adr/0019). */
  hidden: {
    target: (placed, about) => placed.node.hidden === true && about.over.surface(placed) !== 'inferred',
  },

  /** A screenshot showed that the node paints nothing over the target (docs/adr/0026). */
  seenClear: {
    target: (placed, about) => about.orderSeen?.between(about.target.node, placed.node)?.seen === 'clear',
  },
} as const satisfies Record<string, Row>;

const ROWS: readonly Row[] = Object.values(NOT_DRAWN);

/** `onTarget` holds for content listed after the target; a peer overlaps it apart, so it is no such content. */
const PEER_ROWS: readonly Row[] = ROWS.filter((row) => row !== NOT_DRAWN.onTarget);

/** A row scrolled under the bar overlaps the bar's items; the bar's own items lie side by side. */
function firstContent(order: readonly Placed[], screen: Rect, screenArea: number, line: number): number {
  const bar: Rect[] = [];
  for (const { node, at } of order.slice(1)) {
    const r = node.rect;
    if (!(rectArea(r) > 0) || (STRUCTURAL_ROLES.has(node.role) && fillsScreen(r, screenArea))) continue;
    if (r.y < screen.y || r.y + r.height > line || bar.some((b) => rectIntersection(b, r) !== undefined)) return at;
    bar.push(r);
  }
  return order.length;
}

/**
 * A share of the screen's height that takes in a pinned button above the home indicator (50 of 874 pt), not a floating
 * tab bar (55 pt).
 */
export const FLAT_LIST_BOTTOM_BAR_FRACTION = 0.06;

export interface KeyboardBand {
  readonly top: number;
  readonly keys: ReadonlySet<Placed>;
  readonly own: ReadonlySet<UiNode>;
}

function keyboardOf(order: readonly Placed[], screen: Rect, barLine: number): KeyboardBand | undefined {
  const band = flatListKeyboardBand(order.map((p) => p.node), screen, barLine);
  if (band === undefined) return undefined;
  const run = order.slice(band.from, band.to).map((p) => p.node);
  const background = order[band.at].node;
  return { top: band.top, keys: new Set(order.slice(band.from, band.to)), own: new Set(run.filter((n, i) => n === background || band.from + i > band.at || sharesRow(n, run))) };
}

/** Keys tile the band in rows; an app node behind the keyboard stands alone on its row (docs/adr/0007). */
const sharesRow = (node: UiNode, run: readonly UiNode[]): boolean =>
  run.some((other) => other !== node && other.rect.y === node.rect.y && other.rect.height === node.rect.height && !overlapsPastSlack(other.rect, node.rect));

/** The value is the line the node's reach runs down to: the screen's bottom, or the keyboard's top. */
export function bottomPinned(order: readonly Placed[], screen: Rect, keyboard: Pick<KeyboardBand, 'top' | 'keys'> | undefined): ReadonlyMap<Placed, number> {
  const band = screen.height * FLAT_LIST_BOTTOM_BAR_FRACTION;
  const pinned = new Map<Placed, number>();
  const floors = [{ floor: screen.y + screen.height, keys: new Set<Placed>() }, ...(keyboard === undefined ? [] : [{ floor: keyboard.top, keys: keyboard.keys }])].map(
    ({ floor, keys }) => ({ floor, lowest: lowestTopsFrom(order, keys) }),
  );
  for (const placed of order) {
    if (!isInteractive(placed.node)) continue;
    const r = placed.node.rect;
    const end = r.y + r.height;
    const on = floors.find(({ floor, lowest }) => end <= floor && end >= floor - band && !(lowest[placed.end] >= end));
    if (on !== undefined) pinned.set(placed, on.floor);
  }
  return pinned;
}

/** Entry i: the lowest top (largest y) among the nodes with area from i on. */
function lowestTopsFrom(order: readonly Placed[], keys: ReadonlySet<Placed>): Float64Array {
  const lowest = new Float64Array(order.length + 1);
  lowest[order.length] = -Infinity;
  for (let i = order.length - 1; i >= 0; i--) {
    const p = order[i];
    const r = p.node.rect;
    lowest[i] = lowest[i + 1];
    if (rectArea(r) > 0 && !keys.has(p) && r.y > lowest[i]) lowest[i] = r.y;
  }
  return lowest;
}

/** The bar's pill starts about 12 pt above its 64-pt items and is no node of any tree. */
export const TAB_BAR_REACH_FRACTION = 0.2;

export const TAB_BAR_WIDTH_FRACTION = 0.6;

/** A floating bar's items end 55 pt above the bottom of an 874-pt screen. */
export const TAB_BAR_BOTTOM_FRACTION = 0.1;

const TAB_BAR_MIN_ITEMS = 3;

interface TabBar {
  readonly items: ReadonlySet<Placed>;
  /** A target lying wholly in it is the bar's own: a tab, its label. */
  readonly rect: Rect;
  readonly lift: number;
}

function tabBarsOf(order: readonly Placed[], screen: Rect, keys: ReadonlySet<Placed>): readonly TabBar[] {
  const bottom = screen.y + screen.height;
  const rows = new Map<string, Placed[]>();
  for (const placed of order) {
    const r = placed.node.rect;
    if (placed.parent === undefined || !isInteractive(placed.node) || !(rectArea(r) > 0) || placed.inKeyboard || keys.has(placed)) continue;
    const key = `${placed.parent.at} ${r.y} ${r.height}`;
    rows.set(key, [...(rows.get(key) ?? []), placed]);
  }
  return [...rows.values()].flatMap((items) => {
    const rects = items.map(({ node }) => node.rect);
    const { y, height } = rects[0];
    const end = y + height;
    const shaped =
      items.length >= TAB_BAR_MIN_ITEMS &&
      end <= bottom &&
      end >= bottom - screen.height * TAB_BAR_BOTTOM_FRACTION &&
      rects.reduce((sum, r) => sum + r.width, 0) >= screen.width * TAB_BAR_WIDTH_FRACTION &&
      rects.every((a, i) => rects.slice(i + 1).every((b) => rectIntersection(a, b) === undefined));
    if (!shaped) return [];
    const left = Math.min(...rects.map((r) => r.x));
    const right = Math.max(...rects.map((r) => r.x + r.width));
    return [{ items: new Set(items), rect: { x: left, y, width: right - left, height }, lift: Math.round(height * TAB_BAR_REACH_FRACTION) }];
  });
}

/** A later node holding the target whole is a cover in its own right, so it is no break. */
function readingBreak(order: readonly Placed[], target: Placed, contentFrom: number, bottomChrome: ReadonlySet<Placed>, barLine: number): number {
  if (target.at < contentFrom) return order.length;
  const t = target.node.rect;
  return (
    order
      .slice(target.end)
      .find(({ node }, i, later) => rectArea(node.rect) > 0 && !bottomChrome.has(later[i]) && node.rect.y < t.y && node.rect.y + node.rect.height > barLine && !rectWithin(t, node.rect))?.at ??
    order.length
  );
}

/** A card (0.42 of the screen) is one component; a screen's content container (0.9) is not. */
const OWN_BRANCH_SCREEN_FRACTION = 0.5;

const wordsOf = (n: UiNode): ReadonlySet<string> =>
  new Set([n.label ?? '', n.value ?? ''].flatMap((t) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter((w) => w.length > 0));

/** The tree must not change while the answer is in use. */
export function drawOrder(tree: UiNode, orderSeen?: SeenOrder): DrawOrder {
  const screen = screenOf(tree);
  const screenArea = rectArea(screen);
  const seen: Seen = { screenArea };
  const { ancestry, padsTouchTargets, listsWrappersBeside, tellsClicks } = dialectOf(tree);
  const minPiece = minTapPiece(screen);
  const overhang = labelOverhang(screen);
  const order = walkOf(tree);
  const places = placesBy(order);
  const presentation = presentationOf(tree, order, places);
  const barLine = flatListBarLine(screen);
  const contentFrom = ancestry ? order.length : firstContent(order, screen, seen.screenArea, barLine);
  const keyboard = ancestry ? undefined : keyboardOf(order, screen, barLine);
  const pinned = ancestry ? new Map<Placed, number>() : bottomPinned(order, screen, keyboard);
  const tabItems = new Map(tabBarsOf(order, screen, keyboard?.keys ?? new Set()).flatMap((bar) => [...bar.items].map((item) => [item, bar] as const)));
  const bottomChrome: ReadonlySet<Placed> = new Set([...pinned.keys(), ...(keyboard?.keys ?? []), ...tabItems.keys()]);
  let pinnedNested: ReadonlyMap<Placed, number> | undefined;
  const pinnedTargets = (): ReadonlyMap<Placed, number> => (ancestry ? (pinnedNested ??= bottomPinned(order, screen, undefined)) : pinned);
  /** A pinned button's hit area and background reach below its accessibility frame, and idb lists no node for them. */
  const pinnedReach = (placed: Placed): Rect => {
    const r = placed.node.rect;
    const floor = pinned.get(placed);
    return floor === undefined ? r : { ...r, height: Math.max(r.height, floor - r.y) };
  };

  const draws = (placed: Placed): boolean => !ROWS.some((row) => row.drawnOver?.(placed, seen) === true);
  const drawsOverTarget = (placed: Placed, about: SeenFor): boolean => !ROWS.some((row) => row.target?.(placed, about) === true);
  const drawsAsPeer = (placed: Placed, about: SeenFor): boolean => !PEER_ROWS.some((row) => row.target?.(placed, about) === true);
  const targets = new Map<Placed, SeenFor>();
  const asTarget = (target: Placed): SeenFor => {
    let about = targets.get(target);
    if (about === undefined) targets.set(target, (about = targetFacts(target)));
    return about;
  };
  const targetFacts = (target: Placed): SeenFor => {
    let readingOrder: ReadingOrder | undefined;
    const base = {
      ...seen,
      target,
      over: presentation.over(target.node),
      ancestry,
      contentFrom,
      barLine,
      readingBreak: readingBreak(order, target, contentFrom, bottomChrome, barLine),
      bottomChrome,
      padsTouchTargets,
      labelOverhang: overhang,
      orderSeen,
      unshown: (p: Placed) => unshownInside(order, p, target, ancestry),
    };
    // Judged with no reading order of its own: that order is what is being asked.
    let found: FramesOver | undefined;
    const framesOverTarget = (): FramesOver => (found ??= framesOver(order, screen, target, ancestry, (p) => drawsAsPeer(p, { ...base, readingOrder: NO_READING_ORDER, framesOver: () => NO_FRAMES_OVER })));
    const unordered: SeenFor = { ...base, readingOrder: NO_READING_ORDER, framesOver: framesOverTarget };
    const drawn = (p: Placed): boolean => !ownLabelOf(p, target, overhang) && drawsAsPeer(p, unordered);
    return {
      ...base,
      framesOver: framesOverTarget,
      get readingOrder() {
        return (readingOrder ??= readingOrderOf(order, { target, ancestry, contentFrom, bottomChrome, drawn, hiding: framesOverTarget().hiding }, pinnedTargets, orderSeen));
      },
    };
  };
  /** The same node object may sit at several places. */
  const placesOf = (node: UiNode): readonly Placed[] => places.get(node) ?? [];
  const laterThan = (places: readonly Placed[], keep: (p: Placed) => boolean): Placed[] =>
    after(places[0]).filter((p) => !places.some((place) => within(p, place)) && keep(p));
  const after = (placed: Placed): readonly Placed[] => order.slice(placed.end);

  const outOfDrawnOver = NOT_DRAWN.keyboard.drawnOver;
  const drawnOver = (container: Rect): readonly UiNode[] | undefined => {
    const found = order.find((p) => isScrollViewOf(p.node, container) && !outOfDrawnOver(p));
    if (found === undefined) return undefined;
    return after(found).flatMap((p) => (rectIntersection(p.node.rect, container) !== undefined && draws(p) ? [p.node] : []));
  };

  /** A root of no area holds several windows, so it is no branch. */
  const ownBranch = (target: Placed, cover: Placed): boolean => {
    let shared = target.parent;
    while (shared !== undefined && !within(cover, shared)) shared = shared.parent;
    return shared !== undefined && rectArea(shared.node.rect) > 0 && rectArea(shared.node.rect) <= seen.screenArea * OWN_BRANCH_SCREEN_FRACTION;
  };
  /** A flat list has no branches: there the cover must say only words of the node. */
  const ownContentOf = (target: Placed, cover: Placed, reach: Rect): boolean => {
    if (!rectWithin(reach, target.node.rect)) return false;
    if (ancestry) return ownBranch(target, cover);
    const said = wordsOf(cover.node);
    const says = wordsOf(target.node);
    return said.size > 0 && [...said].every((w) => says.has(w));
  };
  const clickableLayer = (target: Placed, cover: Placed): boolean => {
    const n = cover.node;
    const bareTouch = n.clickable === true && STRUCTURAL_ROLES.has(n.role) && framesOnly(n);
    return ancestry && (isInteractive(n) || bareTouch) && !n.label && !n.value && rectWithin(target.node.rect, n.rect) && ownBranch(target, cover);
  };

  const laterFor = (places: readonly Placed[], about: SeenFor): readonly Placed[] => [...laterThan(places, about.over.drawn), ...about.over.coversAhead];

  /** The surface test goes before the rows only because it is cheaper. */
  const lastPresentedSurface = (node: UiNode, where: (reach: Rect) => boolean = () => true): UiNode | undefined => {
    const places = placesOf(node);
    if (places.length === 0) return undefined;
    const about = asTarget(places[0]);
    const { wholeScreen, surface } = about.over;
    return laterFor(places, about)
      .filter((p) => (wholeScreen(p) ? where(screen) : where(p.node.rect) && surface(p) !== undefined && drawsOverTarget(p, about)))
      .at(-1)?.node;
  };

  /**
   * Compose marks a control's role node not clickable inside the clickable that carries it; a slider is so marked yet
   * takes touches.
   */
  const roleOnly = (n: UiNode): boolean => tellsClicks && n.role !== 'slider' && n.clickable !== true && !n.label && !n.identifier;

  const beneathOf = (on: Placed): Placed | undefined => controlBeneath(order, on, { ancestry, contentFrom, bottomChrome }, screenArea);

  const centreControlOf = (target: Placed, centre: Point, excused: readonly Placed[]): CentreControl | undefined => {
    const takesTapThere = ({ node: n }: Placed): boolean => takesTap(n) && containsPoint(n.rect, centre);
    // idb lists a control before the node it lies on.
    const listedFirst = ancestry ? [] : order.slice(0, target.at).filter((p) => takesTapThere(p) && beneathOf(p) === target);
    const landing = [...listedFirst, ...order.slice(target.at + 1, target.end), ...excused]
      .filter((p) => takesTapThere(p) && !p.node.hidden && !roleOnly(p.node) && orderSeen?.between(target.node, p.node)?.seen !== 'over')
      .at(-1);
    if (landing === undefined) return undefined;
    const { node } = landing;
    if (!within(landing, target) && landing.parent !== target.parent) return undefined;
    if (node.disabled || !(node.label || node.identifier)) return undefined;
    if (!rectWithin(node.rect, target.node.rect) || sameRectWithinPixel(node.rect, target.node.rect)) return undefined;
    // Covered there by another node than the target, it is not what the tap lands on.
    if (coverAtPoint(api.exposure(node, { ...centre, width: 1, height: 1 }).covers.filter((c) => c.node !== target.node), centre) !== undefined) return undefined;
    // A run that fails the sort check (adapters/android-accessibility-order.ts) is no draw order either.
    const overSibling = !within(landing, target) && takesTap(target.node) && target.parent?.node.drawOrderTold !== true;
    const untold = overSibling || order.slice(0, landing.at).some((p) => takesTapThere(p) && !within(landing, p) && listsOrderUntold(holderOf(landing, p)?.node));
    return { node, ...(untold && { untold }) };
  };

  const api: DrawOrder = {
    keyboardBandTop: keyboard?.top,
    ofKeyboardBand: (node) => keyboard?.own.has(node) === true,
    paintsOver(node, box) {
      const target = placesOf(node)[0];
      if (target === undefined) return [];
      const read = rectIntersection(node.rect, box);
      return api.exposure(node, box).covers.filter((cover) => {
        const placed = placesOf(cover.node)[0];
        const hides = read !== undefined && overlapsPastSlack(cover.reach, read);
        return hides && !ownContentOf(target, placed, cover.reach) && !clickableLayer(target, placed);
      });
    },
    drawnOver,
    drawnOverAt(container, point) {
      return (drawnOver(container) ?? []).filter((n) => containsPoint(n.rect, point) && !rectWithin(container, n.rect)).at(-1);
    },
    coversOf(node, region) {
      const places = placesOf(node);
      if (places.length === 0) return [];
      const about = asTarget(places[0]);
      return laterFor(places, about)
        .filter((p) => (about.over.wholeScreen(p) ? rectIntersection(screen, region) !== undefined : rectIntersection(p.node.rect, region) !== undefined && drawsOverTarget(p, about)))
        .map((p) => p.node);
    },
    presentedAt: (node, point) => lastPresentedSurface(node, (reach) => containsPoint(reach, point)),
    presentedOver: (node) => lastPresentedSurface(node),
    markedAt(point) {
      const top = presentation.topmostAt(point);
      // With no target, the `drawnOver` column judges what draws; where nothing does, the layer's own element is named.
      return top === undefined ? undefined : (top.at.filter(draws).at(-1) ?? top.cover).node;
    },
    presentation,
    exposure(node, box) {
      const shown = rectIntersection(node.rect, box);
      const places = placesOf(node);
      const about: SeenFor | undefined = places.length === 0 ? undefined : asTarget(places[0]);
      const floatsOver = (p: Placed): TabBar | undefined => {
        const bar = tabItems.get(p);
        return bar === undefined || rectWithin(node.rect, bar.rect) ? undefined : bar;
      };
      const reach = (p: Placed): Rect => {
        const r = pinnedReach(p);
        const bar = floatsOver(p);
        return bar === undefined ? r : { ...r, y: r.y - bar.lift, height: r.height + bar.lift };
      };
      // idb lists a floating tab bar first, so there its items cover whatever their place; a nested tree's order is its
      // draw order.
      const tabsBefore = places.length === 0 || ancestry ? [] : order.slice(0, places[0].at).filter((p) => floatsOver(p) !== undefined);
      const peers = about?.readingOrder;
      const before = [...tabsBefore, ...(peers?.before ?? [])].sort((a, b) => a.at - b.at);
      const wholeScreen = (p: Placed): boolean => about?.over.wholeScreen(p) === true;
      const reachOf = (p: Placed): Rect => (wholeScreen(p) ? { ...screen } : reach(p));
      const met =
        shown === undefined || about === undefined
          ? []
          : [...before, ...laterFor(places, about).filter((p) => peers?.seenUnder.has(p) !== true && !before.includes(p))]
              .filter((p) => rectIntersection(reachOf(p), shown) !== undefined)
              // A peer overlaps the target apart, so it gets no own-content excuse.
              .map((p) => ({ placed: p, node: p.node, reach: reachOf(p), draws: wholeScreen(p) || (peers?.before.includes(p) === true ? drawsAsPeer(p, about) : drawsOverTarget(p, about)), wholeScreen: wholeScreen(p) }));
      const covers = met
        .filter((c) => c.draws)
        .map((c): Cover => ({
          node: c.node,
          reach: { ...c.reach },
          order: { kind: peers?.unordered.has(c.placed) === true ? 'untold' : peers?.seenOver.has(c.placed) === true ? 'seenOver' : 'drawn' },
          presented: c.wholeScreen || about?.over.surface(c.placed) !== undefined,
          ...(c.placed.parent !== undefined && c.placed.parent === about?.target.parent && mayBeWrapper(c.placed.parent.node, listsWrappersBeside, node, c.node, screenArea) && { mayBeWrapper: true as const }),
        }));
      const pieces = covers.reduce<Rect[]>((left, cover) => left.flatMap((piece) => subtract(piece, cover.reach)), shown === undefined ? [] : [shown]);
      const area = rectArea(node.rect);
      const meetsWhatShows = (p: Placed): boolean => pieces.some((piece) => rectIntersection(piece, p.node.rect) !== undefined);
      const centre = tapPoint(node);
      const onCentre = shown !== undefined && containsPoint(shown, centre);
      const centreCover = onCentre ? coverAtPoint(covers, centre) : undefined;
      // Which of these is on top is not told, so a moved tap keeps off them, cover or not.
      const mayLieOver = new Set([...(peers?.listedBefore ?? []), ...(centreCover === undefined ? [] : (about?.framesOver().frames ?? []))]);
      const aimedClearOf = [...mayLieOver].filter(meetsWhatShows);
      const aimedOffControls =
        about === undefined || (onCentre && centreCover === undefined)
          ? []
          : controlsOn(order, about, pinnedTargets).filter((p) => peers?.seenUnder.has(p) !== true && !aimedClearOf.includes(p) && meetsWhatShows(p));
      const aimable = [...aimedClearOf, ...aimedOffControls].reduce<Rect[]>((left, p) => left.flatMap((piece) => subtract(piece, p.node.rect)), pieces);
      const largest = largestRect(aimable);
      const centreExcused = onCentre ? met.filter((c) => !c.draws && containsPoint(c.reach, centre)).map((c) => c.node) : [];
      const centreControl = about === undefined || !onCentre || centreCover !== undefined ? undefined : centreControlOf(about.target, centre, met.map((c) => c.placed));
      const seenClear = about === undefined ? [] : met.filter((c) => !c.draws && NOT_DRAWN.seenClear.target(c.placed, about)).map((c) => c.node);
      const tappable = largestRect(aimable.filter((r) => r.width >= minPiece && r.height >= minPiece));
      const tapAt: Exposure['tapAt'] =
        onCentre && centreCover === undefined
          ? { point: centre, moved: false }
          : tappable === undefined
            ? undefined
            : { point: rectCentre(tappable), moved: true, piece: { ...tappable } };
      return {
        shows: area > 0 ? pieces.reduce((sum, r) => sum + rectArea(r), 0) / area : 0,
        covers,
        ...(largest !== undefined && { largest: { ...largest } }),
        aimedClearOf: aimedClearOf.map((p) => p.node),
        aimedOffControls: aimedOffControls.map((p) => p.node),
        ...(centreCover !== undefined && { centreCover }),
        centreExcused,
        ...(centreControl !== undefined && { centreControl }),
        seenClear,
        ...(tapAt !== undefined && { tapAt }),
        minPiece,
      };
    },
  };
  return api;
}

export const drawnOverStrip: DrawnOverStrip = (root) => {
  const order = drawOrder(root);
  return (node, strip) => order.coversOf(node, strip).length > 0;
};
