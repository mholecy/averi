import { IOS_ROLE_MAP, iosRoleOf, normalizeIosElement } from './ios-node.js';
import { attachFieldErrors } from './field-errors.js';
import { SPRINGBOARD_LABEL } from './ios-system-alert.js';
import { everyNode, KEYBOARD_ROLE, rectArea, rectsOverlap, rectWithin, sameRect, SCREEN_SIZED_FRACTION, STRUCTURAL_ROLES, type PresentationKind, type Rect, type TypedPresentationKind, type UiNode } from './types.js';

/**
 * WDA sends types without the XCUIElementType prefix. `Keyboard` stays a container: its rect is not the band the
 * keyboard covers.
 */
const ROLE_MAP: Record<string, string> = {
  ...IOS_ROLE_MAP,
  Application: 'container',
  NavigationBar: 'container',
  TabBar: 'container',
  Alert: 'container',
  Keyboard: 'container',
  StatusBar: 'container',
  // Not `other`: ui-tree/soft-keyboard.ts#accessoryDismissButton finds the Done button by this role.
  Toolbar: 'toolbar',
  // A spinner must read as progress, or a loading screen would count as settled. Off-screen and invisible ones count
  // too, on purpose: a list's footer spinner means it is still loading.
  ActivityIndicator: 'progress',
};

/** In precedence order: an action sheet presented in a popover is an action sheet. */
const PRESENTATIONS: readonly (readonly [string, TypedPresentationKind])[] = [
  ['Alert', 'alert'],
  ['Sheet', 'actionSheet'],
  ['Popover', 'popover'],
];

/**
 * `name` is not here on purpose: it mirrors the identifier with label fallbacks. A key added here must not be in
 * wda.ts#SOURCE_ROUTE's exclusions. The flags are "1"/"0" strings.
 */
interface WdaElement {
  type?: string;
  rawIdentifier?: string | null;
  label?: string | null;
  value?: string | null;
  placeholderValue?: string | null;
  rect?: Rect;
  isVisible?: string | number | null;
  isAccessible?: string | number | null;
  isEnabled?: string | number | null;
  traits?: string | null;
  children?: WdaElement[] | null;
}

export function parseWdaSource(json: string): UiNode {
  return parseWdaSourceValue(JSON.parse(json));
}

export function parseWdaSourceValue(value: unknown): UiNode {
  const root = unwrapEnvelope(value);
  const keyboard = keyboardMarks(root);
  const judged = carriesFlags(root);
  const tree = toUiNode(root, { ...keyboard, hiddenRoots: hiddenRoots(root), presented: presentedLayers(root, keyboard.roots, judged) }, { hidden: false, cell: undefined, scroller: undefined });
  if (judged) tree.presentationsJudged = true;
  attachFieldErrors(everyNode(tree));
  return markWdaDialect(tree);
}

const SWITCHER_WINDOW = /^SBSwitcherWindow:/;
/** card:dev.averi.lab:sceneID:dev.averi.lab-default */
const APP_CARD = /^card:(.+?):sceneID:/;

/**
 * Payload facts only, no iOS wording. The home screen, a system alert and Notification Centre are SpringBoard's own and
 * give undefined. ADR 0046.
 */
export function appUnderSpringBoard(payload: unknown): { label: string | null; bundleId: string } | undefined {
  const root = unwrapEnvelope(payload);
  if (root.label !== SPRINGBOARD_LABEL) return undefined;
  const isSwitcher = (el: WdaElement): boolean => SWITCHER_WINDOW.test(el.rawIdentifier ?? '');
  const switcher = firstIn(root, isSwitcher);
  const screen = usableRect(root.rect);
  if (switcher === undefined || screen === undefined) return undefined;
  const fills = (rect: Rect | undefined): boolean =>
    rect !== undefined && rectArea(rect) >= rectArea(screen) * SCREEN_SIZED_FRACTION;
  const card = firstIn(switcher, (el) => APP_CARD.test(el.rawIdentifier ?? '') && fills(el.rect));
  if (card === undefined) return undefined;
  const showsOwn = (el: WdaElement): boolean =>
    !isSwitcher(el) && ((!isZero(el.isVisible) && Boolean(el.label || el.value)) || (el.children ?? []).some(showsOwn));
  if ((root.children ?? []).some(showsOwn)) return undefined;
  return { label: card.label ?? null, bundleId: APP_CARD.exec(card.rawIdentifier!)![1] };
}

/**
 * Children listed by their tops count as reading order, so their draw order is unknown; any other run is kept as draw
 * order.
 */
export function markWdaDialect<T extends UiNode>(tree: T): T {
  tree.unclippedFrames = true;
  for (const node of everyNode(tree)) {
    const run = node.children;
    if (run.length >= 2 && run.every((child, i) => i === 0 || listedAfter(child, run[i - 1], run))) node.readingOrder = true;
  }
  return tree;
}

/** Points. React Native lists a row's taller link up to 6 pt above the row. */
const ROW_TOP_SLACK = 8;

function listedAfter(next: UiNode, before: UiNode, run: readonly UiNode[]): boolean {
  const { rect } = next;
  if (rect.y >= before.rect.y) return true;
  if (before.rect.y - rect.y >= ROW_TOP_SLACK || rect.x <= before.rect.x) return false;
  return rect.x >= before.rect.x + before.rect.width || linkOf(next, before, run);
}

/** WDA gives a link no role or trait of its own, so it is told by its layout in the row. */
function linkOf(link: UiNode, row: UiNode, run: readonly UiNode[]): boolean {
  const middle = ({ rect }: UiNode): number => rect.y + rect.height / 2;
  const right = ({ rect }: UiNode): number => rect.x + rect.width;
  return (
    STRUCTURAL_ROLES.has(link.role) &&
    Boolean(link.label) &&
    link.sourceAccessible === true &&
    right(link) <= right(row) &&
    Math.abs(middle(link) - middle(row)) <= 1 &&
    STRUCTURAL_ROLES.has(row.role) &&
    !row.label &&
    row.children.length === 0 &&
    run.some((n) => n !== row && rectWithin(n.rect, row.rect))
  );
}

function unwrapEnvelope(value: unknown): WdaElement {
  if (isElement(value)) return value;
  if (isRecord(value) && isElement(value.value)) return value.value;
  throw new Error(
    'WDA /source payload has no element root — expected { value: { type, ... } } or a bare node',
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isElement(value: unknown): value is WdaElement {
  return isRecord(value) && typeof value.type === 'string';
}

interface KeyboardMarks {
  bands: ReadonlySet<WdaElement>;
  roots: ReadonlySet<WdaElement>;
}

interface SourceMarks extends KeyboardMarks {
  hiddenRoots: ReadonlySet<WdaElement>;
  presented: PresentedLayers;
}

interface Inherited {
  hidden: boolean;
  cell: CellPlace | undefined;
  scroller: Rect | undefined;
}

interface CellPlace {
  at: Rect | undefined;
  in: Rect | undefined;
}

/** A Map, not an object: a type named like a prototype key must find nothing. */
const SECURE_BY_TYPE: ReadonlyMap<string, boolean> = new Map([
  ['SecureTextField', true],
  ['TextField', false],
  ['TextView', false],
]);

const SECURE_MASK = '•';

/** Copied as `WDA_SCROLLERS` in scripts/truth/truth.ts; a test holds the two equal. */
export const SCROLL_TYPES: ReadonlySet<string> = new Set(['Table', 'CollectionView', 'ScrollView']);

function toUiNode(el: WdaElement, marks: SourceMarks, inherited: Inherited): UiNode {
  const hidden = inherited.hidden || marks.hiddenRoots.has(el);
  const rect = parkedIn(el, inherited.cell) ?? el.rect;
  const cell = el.type === 'Cell' ? { at: rect, in: inherited.scroller } : inherited.cell;
  const scroller = el.type !== undefined && SCROLL_TYPES.has(el.type) ? rect : inherited.scroller;
  const node = normalizeIosElement(
    { type: el.type, label: el.label, identifier: el.rawIdentifier, value: el.value, rect },
    ROLE_MAP,
    (el.children ?? []).map((child) => toUiNode(child, marks, { hidden, cell, scroller })),
  );
  if (hidden) node.hidden = true;
  if (/\bHeader\b/.test(el.traits ?? '')) node.heading = true;
  if (isZero(el.isEnabled)) node.disabled = true;
  if (isOne(el.isVisible) || isZero(el.isVisible)) node.sourceVisible = isOne(el.isVisible);
  if (isOne(el.isAccessible) || isZero(el.isAccessible)) node.sourceAccessible = isOne(el.isAccessible);
  const secure = el.type === undefined ? undefined : SECURE_BY_TYPE.get(el.type);
  if (secure !== undefined) node.secure = secure;
  if (secure === true) node.maskChar = SECURE_MASK;
  // A `ScrollView` or `CollectionView` may scroll either way, so its axis stays unset.
  if (el.type === 'Table') node.scrollAxis = 'vertical';
  const presentation = marks.presented.layers.get(el);
  if (presentation !== undefined) node.presentation = presentation;
  if (marks.presented.elements.has(el)) node.presentationElement = true;
  if (marks.bands.has(el)) node.role = KEYBOARD_ROLE;
  if (marks.roots.has(el)) node.ofKeyboard = true;
  if (typeof el.placeholderValue === 'string' && el.placeholderValue !== '') node.placeholder = el.placeholderValue;
  if (isTextEcho(el, node)) node.children = [];
  return node;
}

/**
 * WDA reports one React Native text as two nested `StaticText` elements; kept, the copy would match twice. The outer
 * one carries the `testID`.
 */
function isTextEcho(el: WdaElement, node: UiNode): boolean {
  if (el.type !== 'StaticText' || node.children.length !== 1) return false;
  const echo = node.children[0];
  return (
    el.children?.[0]?.type === 'StaticText' &&
    echo.identifier === null &&
    echo.children.length === 0 &&
    echo.label === node.label &&
    echo.value === node.value &&
    sameRect(echo.rect, node.rect)
  );
}

/**
 * UIKit has not laid out cells below the fold, and WDA lists their content at the scroll view's origin, inside the
 * viewport. It is placed at its cell, or a tap would land there. Only for a `Cell` wholly outside its scroll view:
 * content scrolled out sideways must keep its rect. ADR 0019.
 */
function parkedIn(el: WdaElement, cell: CellPlace | undefined): Rect | undefined {
  if (cell === undefined || !isZero(el.isVisible)) return undefined;
  const own = usableRect(el.rect);
  const at = usableRect(cell.at);
  const view = usableRect(cell.in);
  if (own === undefined || at === undefined || view === undefined) return undefined;
  return !rectsOverlap(own, at) && atParkedFrame(own, view) && !rectsOverlap(at, view) ? at : undefined;
}

/**
 * The parked frame is the scroll view's content origin: inside it at rest, above it at its left edge once scrolled.
 * Nothing beside or below counts. ADR 0019.
 */
function atParkedFrame(own: Rect, view: Rect): boolean {
  return rectsOverlap(own, view) || (own.x === view.x && own.y + own.height <= view.y);
}

/** Strings in the JSON format, numbers in older payloads; a missing flag is neither. */
const flagIs = (flag: string | number | null | undefined, value: '0' | '1'): boolean =>
  flag !== undefined && flag !== null && String(flag) === value;
const isZero = (flag: string | number | null | undefined): boolean => flagIs(flag, '0');
const isOne = (flag: string | number | null | undefined): boolean => flagIs(flag, '1');

interface WindowFacts {
  readonly screen: Rect;
  content(e: WdaElement): boolean;
  shownContent(e: WdaElement): boolean;
  screenSized(r: Rect): boolean;
}

const windowFacts = (window: WdaElement): WindowFacts | undefined => {
  const screen = usableRect(window.rect);
  if (screen === undefined) return undefined;
  const content = (e: WdaElement): boolean => !STRUCTURAL_ROLES.has(iosRoleOf(e.type, ROLE_MAP));
  return {
    screen,
    content,
    shownContent: (e) => content(e) && onScreen(e, screen),
    screenSized: (r) => rectArea(r) >= rectArea(screen) * SCREEN_SIZED_FRACTION,
  };
};

const whollyHidden = (el: WdaElement): boolean => allIn(el, (e) => isZero(e.isVisible));

interface PresentedLayers {
  layers: ReadonlyMap<WdaElement, PresentationKind>;
  elements: ReadonlySet<WdaElement>;
}

const carriesFlags = (root: WdaElement): boolean => root.isVisible !== undefined && root.isVisible !== null;

const someIn = (el: WdaElement, test: (e: WdaElement) => boolean): boolean => test(el) || (el.children ?? []).some((c) => someIn(c, test));
const allIn = (el: WdaElement, test: (e: WdaElement) => boolean): boolean => test(el) && (el.children ?? []).every((c) => allIn(c, test));
const firstIn = (el: WdaElement, test: (e: WdaElement) => boolean): WdaElement | undefined => {
  if (test(el)) return el;
  for (const c of el.children ?? []) {
    const found = firstIn(c, test);
    if (found !== undefined) return found;
  }
  return undefined;
};

function presentedLayers(root: WdaElement, keyboardWindows: ReadonlySet<WdaElement>, flags: boolean): PresentedLayers {
  const layers = new Map<WdaElement, PresentationKind>();
  const elements = new Set<WdaElement>();
  const windows: WdaElement[] = [];
  const visit = (el: WdaElement): void => {
    if (el.type === 'Window' && el !== root) windows.push(el);
    else for (const c of el.children ?? []) visit(c);
  };
  visit(root);
  for (const window of windows.length > 0 ? windows : [root]) {
    if (keyboardWindows.has(window)) continue;
    // WDA keeps a dismissed alert in its tree, parked off the screen.
    const screen = usableRect(window.rect) ?? usableRect(root.rect);
    const onWindow = (e: WdaElement): boolean => screen === undefined || (usableRect(e.rect) !== undefined && rectsOverlap(e.rect!, screen));
    for (const layer of window.children ?? []) {
      for (const [type, kind] of PRESENTATIONS) {
        const element = firstIn(layer, (e) => e.type === type && onWindow(e));
        if (element === undefined) continue;
        layers.set(layer, kind);
        elements.add(element);
        break;
      }
    }
    const appWindow = window === (windows[0] ?? root);
    const shown = flags ? presentedScreen(window, appWindow) : undefined;
    if (shown !== undefined && !layers.has(shown)) layers.set(shown, 'screen');
    if (flags && appWindow && !(window.children ?? []).some((layer) => layers.has(layer))) {
      for (const backdrop of inWindowBackdrops(window)) layers.set(backdrop, 'backdrop');
    }
  }
  return { layers, elements };
}

/**
 * The first shown content layer after one whose every node is invisible: UIKit hides the presenting screen. With none,
 * a later layer of only empty frames counts if a child of it shows; a bare shown leaf presents nothing. ADR 0018.
 */
function presentedScreen(window: WdaElement, appWindow: boolean): WdaElement | undefined {
  const facts = windowFacts(window);
  if (facts === undefined) return undefined;
  const { screen, content, shownContent, screenSized } = facts;
  let beneath = false;
  let bare: WdaElement | undefined;
  for (const layer of window.children ?? []) {
    const rect = usableRect(layer.rect);
    if (rect === undefined || !screenSized(rect)) continue;
    if (!(layer.children ?? []).some((c) => someIn(c, content))) {
      if (appWindow && beneath && bare === undefined && (layer.children ?? []).some((c) => someIn(c, (e) => onScreen(e, screen)))) bare = layer;
      continue;
    }
    if (whollyHidden(layer)) {
      beneath = true;
      continue;
    }
    return beneath && someIn(layer, shownContent) ? layer : undefined;
  }
  return bare;
}

/**
 * Siblings of the SAME top are listed in draw order even in a run sorted by tops, so a screen-sized childless leaf
 * after the content at the same origin lies over it. One that lets touches through looks the same. ADR 0018.
 */
function inWindowBackdrops(window: WdaElement): readonly WdaElement[] {
  const facts = windowFacts(window);
  if (facts === undefined) return [];
  const { content, shownContent, screenSized } = facts;
  const screenBeneath = (origin: Rect, beneath: WdaElement): boolean => {
    const r = usableRect(beneath.rect);
    return r !== undefined && r.x === origin.x && r.y === origin.y && screenSized(r) && someIn(beneath, content);
  };
  const over = (backdrop: WdaElement, beneath: WdaElement): boolean =>
    isZero(backdrop.isVisible)
      ? isZero(backdrop.isAccessible) && someIn(beneath, shownContent)
      : isOne(backdrop.isVisible) && whollyHidden(beneath);
  const found: WdaElement[] = [];
  const visit = (el: WdaElement): void => {
    const kids = el.children ?? [];
    kids.forEach((backdrop, i) => {
      const rect = usableRect(backdrop.rect);
      if (rect === undefined || (backdrop.children ?? []).length > 0 || content(backdrop) || !screenSized(rect)) return;
      if (kids.slice(0, i).some((beneath) => screenBeneath(rect, beneath) && over(backdrop, beneath))) found.push(backdrop);
    });
    kids.forEach(visit);
  };
  (window.children ?? []).forEach(visit);
  return found;
}

/**
 * A structural root never counts: WDA reports a wrapper's flags as 0 whatever it holds. Only the root is asked for
 * `isAccessible`: a hidden button's image reads 1. ADR 0019.
 */
function hiddenRoots(root: WdaElement): ReadonlySet<WdaElement> {
  const roots = new Set<WdaElement>();
  const invisible = (el: WdaElement): boolean => {
    const children = (el.children ?? []).map(invisible); // judge every child: roots below a visible one count too
    const whole = isZero(el.isVisible) && children.every(Boolean);
    if (whole && isZero(el.isAccessible) && !STRUCTURAL_ROLES.has(iosRoleOf(el.type, ROLE_MAP))) roots.add(el);
    return whole;
  };
  invisible(root);
  return roots;
}

/**
 * Measured bands are 35-41 % of the screen, about half in landscape. Unbounded, a wrapper slightly smaller than its
 * window would be the band and every tap refused.
 */
export const MAX_BAND_FRACTION = 0.6;

/**
 * The band is the ancestor holding everything the keyboard draws: the `Keyboard` rect misses the AutoFill bar and
 * accessory toolbar. A parked keyboard (invisible, below the screen) gives none. The toolbar lies in another window,
 * found by its `inputView`. docs/bugs/2026-10-05-ios-tap-lands-on-soft-keyboard.md
 */
function keyboardMarks(root: WdaElement): KeyboardMarks {
  const bands = new Set<WdaElement>();
  const roots = new Set<WdaElement>();
  const ancestors: WdaElement[] = [];
  const visit = (el: WdaElement): void => {
    if (el.type === 'Keyboard') {
      roots.add(nearestWindow(ancestors) ?? el);
      const band = bandOf(el, ancestors);
      if (band !== undefined) bands.add(band);
    } else if (el.rawIdentifier === 'inputView' && isInputHostPlaceholder(el, ancestors)) {
      roots.add(nearestWindow(ancestors) ?? el);
    }
    ancestors.push(el);
    for (const child of el.children ?? []) visit(child);
    ancestors.pop();
  };
  visit(root);
  return { bands, roots };
}

function windowIndex(ancestors: readonly WdaElement[]): number {
  for (let i = ancestors.length - 1; i > 0; i--) if (ancestors[i].type === 'Window') return i;
  return -1;
}

/** Never the root: marked `ofKeyboard`, it would exempt every target. */
const nearestWindow = (ancestors: readonly WdaElement[]): WdaElement | undefined => ancestors[windowIndex(ancestors)];

/**
 * An app can set `inputView` as an identifier too, and marking its window would switch the keyboard guard off. So the
 * shape must match, and the window must not be the Application's first child, the app's own.
 */
function isInputHostPlaceholder(el: WdaElement, ancestors: readonly WdaElement[]): boolean {
  const at = windowIndex(ancestors);
  if (at < 0) return false;
  const window = ancestors[at];
  if (at === 1 && ancestors[0].children?.[0] === window) return false;
  const screen = usableRect(window.rect);
  const rect = usableRect(el.rect);
  if (screen === undefined || rect === undefined) return false;
  return (
    rect.x <= screen.x &&
    rect.x + rect.width >= screen.x + screen.width &&
    rect.y + rect.height >= screen.y + screen.height &&
    isBand(rect, screen)
  );
}

function bandOf(keyboard: WdaElement, ancestors: readonly WdaElement[]): WdaElement | undefined {
  const windowAt = Math.max(0, windowIndex(ancestors));
  const screen = usableRect(ancestors[windowAt]?.rect) ?? usableRect(ancestors[0]?.rect);
  if (!onScreen(keyboard, screen)) return undefined;
  if (screen === undefined) return keyboard; // without a window rect no band can be told
  for (let i = windowAt + 1; i < ancestors.length; i++) {
    const rect = usableRect(ancestors[i].rect);
    if (rect !== undefined && isBand(rect, screen)) return ancestors[i];
  }
  return keyboard;
}

const onScreen = (el: WdaElement, screen: Rect | undefined): boolean => {
  if (!isOne(el.isVisible)) return false;
  const rect = usableRect(el.rect);
  if (rect === undefined) return false;
  return screen === undefined || rectsOverlap(rect, screen);
};

const usableRect = (rect: Rect | undefined): Rect | undefined =>
  rect !== undefined && rectArea(rect) > 0 ? rect : undefined;

const isBand = (rect: Rect, screen: Rect): boolean =>
  rect.y > screen.y && rect.height < screen.height * MAX_BAND_FRACTION;
