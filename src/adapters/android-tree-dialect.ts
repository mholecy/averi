import { XMLParser } from 'fast-xml-parser';
import { markLocationSorted } from './android-accessibility-order.js';
import { BOUNDS_RE, parseBounds } from './android-bounds.js';
import { everyNode, rectArea, zeroRect, type ClippedSide, type DrawnOverStrip, type Rect, type ScrollAxis, type UiNode } from './types.js';

const ROLE_MAP: Record<string, string> = {
  Button: 'button',
  ImageButton: 'button',
  TextView: 'text',
  ImageView: 'image',
  CheckBox: 'checkbox',
  Switch: 'switch',
  ToggleButton: 'switch',
  RadioButton: 'radiobutton',
  SeekBar: 'slider',
  ProgressBar: 'progress',
  WebView: 'webview',
  RecyclerView: 'scrollable',
  ListView: 'scrollable',
  ScrollView: 'scrollable',
  HorizontalScrollView: 'scrollable',
  ViewPager: 'scrollable',
};

/**
 * Classes that scroll on one axis only. A RecyclerView, a ViewPager2 or a Compose lazy list may be either, so they are
 * left out.
 */
export const AXIS_BY_CLASS: Readonly<Record<string, ScrollAxis>> = {
  ScrollView: 'vertical',
  NestedScrollView: 'vertical',
  ListView: 'vertical',
  GridView: 'vertical',
  HorizontalScrollView: 'horizontal',
  ViewPager: 'horizontal',
};

interface RawNode {
  class?: string;
  'resource-id'?: string;
  text?: string;
  hint?: string;
  'content-desc'?: string;
  focusable?: string;
  'long-clickable'?: string;
  clickable?: string;
  checkable?: string;
  scrollable?: string;
  password?: string;
  enabled?: string;
  /** From API 34 on; "0" on a node provider's virtual nodes. */
  'drawing-order'?: string;
  bounds?: string;
  node?: RawNode | RawNode[];
}

export function parseUiautomatorXml(xml: string, drawnOverStrip: DrawnOverStrip): UiNode {
  const parsed = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    // uiautomator writes newlines and code points beyond the BMP as numeric references. Decoded here, not in a second
    // pass, which could not tell an app's literal `&#10;` from a reference.
    htmlEntities: true,
    // The parser's own trim would cut the outer spaces a text input's value really holds.
    trimValues: false,
    // The parser's default, 100, throws on a deep hierarchy; at a few thousand the recursion here overflows the stack.
    maxNestedTags: 1000,
    attributeValueProcessor: (name: string, value: string) => (name === 'text' || name === 'hint' ? value : trimOuter(value)),
    isArray: (name) => name === 'node',
  }).parse(xml);
  const roots: RawNode[] = parsed.hierarchy?.node ?? [];
  if (roots.length === 0) throw new Error('uiautomator dump contained no nodes');
  const grown = new Map<UiNode, Rect>();
  const provided = new Set<UiNode>();
  const drawingOrder = new Map<UiNode, number>();
  const children = roots.map((root) => normalizeNode(root, { grown, provided, drawingOrder, inProvider: false }));
  const presented = children.length === 1 ? presentedWindow(roots[0], children[0].rect) : undefined;
  const tree: UiNode =
    children.length === 1
      ? { ...children[0], paddedTouchTargets: true, activeWindowOnly: true, boundsCutAtScreen: true, ...(presented !== undefined && { presentation: presented }) }
      : { role: 'container', label: null, identifier: null, value: null, rect: zeroRect(), children, paddedTouchTargets: true, activeWindowOnly: true, boundsCutAtScreen: true };
  // `tree` is a copy of the root, so the mark is set on the copy too.
  if (children.length === 1 && provided.has(children[0])) provided.add(tree);
  // The root synthesized over several windows is no ViewGroup.
  for (const window of children.length === 1 ? [tree] : children) markLocationSorted(window, provided, drawingOrder);
  widenUnderCovers(tree, grown, drawnOverStrip);
  return tree;
}

function presentedWindow(window: RawNode, rect: Rect): 'dialog' | 'screen' | undefined {
  if (rectArea(rect) === 0) return undefined;
  return PRESENTED_WINDOWS.find((r) => r.holds(window, rect))?.as;
}

interface PresentedWindowRecognizer {
  as: 'dialog' | 'screen';
  holds(window: RawNode, rect: Rect): boolean;
}

/**
 * An app's window touches the screen's top or left edge, even beside a cutout or in split screen; a dialog floats off
 * both.
 */
const floatingDialog: PresentedWindowRecognizer = {
  as: 'dialog',
  holds: (_window, rect) => rect.x > 0 && rect.y > 0,
};

/**
 * Compose's ModalBottomSheet. The `content-desc` is the guard: an unlabelled full-width clickable leaf over a sibling
 * is common app content.
 */
const composeSheetScrim: PresentedWindowRecognizer = {
  as: 'screen',
  holds: (window, rect) =>
    someAdjacentPair(window, (_parent, scrim, sheet) => {
      const pair = scrimAndSheet(scrim, sheet);
      if (pair === undefined || emptyToNull(scrim['content-desc']) === null) return false;
      const { s, below } = pair;
      return s.x === rect.x && s.width === rect.width && s.y === rect.y && below.y + below.height === rect.y + rect.height && below.y > s.y && below.y <= s.y + s.height;
    }),
};

/**
 * Material's BottomSheetDialog, told by its ids, as its scrim has no label. Measured against the scrim, not the window:
 * the coordinator fits the system bars.
 */
const materialSheetDialog: PresentedWindowRecognizer = {
  as: 'screen',
  holds: (window) =>
    someAdjacentPair(window, (parent, scrim, sheet) => {
      if (idEntry(parent) !== 'coordinator' || idEntry(scrim) !== 'touch_outside' || idEntry(sheet) !== 'design_bottom_sheet') return false;
      const pair = scrimAndSheet(scrim, sheet);
      if (pair === undefined) return false;
      const { s, below } = pair;
      return below.y + below.height === s.y + s.height && below.y >= s.y && below.height > 0;
    }),
};

function scrimAndSheet(scrim: RawNode, sheet: RawNode): { s: Rect; below: Rect } | undefined {
  if (scrim.clickable !== 'true' || childrenOf(scrim).length > 0) return undefined;
  const s = parseBounds(scrim.bounds);
  const below = parseBounds(sheet.bounds);
  return s.height > 0 && below.x === s.x && below.width === s.width ? { s, below } : undefined;
}

const PRESENTED_WINDOWS: readonly PresentedWindowRecognizer[] = [floatingDialog, composeSheetScrim, materialSheetDialog];

const childrenOf = (n: RawNode): RawNode[] => (n.node === undefined ? [] : Array.isArray(n.node) ? n.node : [n.node]);

function someAdjacentPair(root: RawNode, pair: (parent: RawNode, first: RawNode, next: RawNode) => boolean): boolean {
  const kids = childrenOf(root);
  return kids.some((kid, i) => i + 1 < kids.length && pair(root, kid, kids[i + 1])) || kids.some((kid) => someAdjacentPair(kid, pair));
}

interface ResourceId {
  pkg?: string;
  entry: string;
}
function resourceIdOf(raw: string | undefined): ResourceId | undefined {
  if (raw === undefined || raw === '') return undefined;
  const at = raw.indexOf(':id/');
  return at < 0 ? { entry: raw } : { pkg: raw.slice(0, at), entry: raw.slice(at + ':id/'.length) };
}

function idEntry(n: RawNode): string | undefined {
  const id = resourceIdOf(n['resource-id']);
  return id?.pkg === undefined ? undefined : id.entry;
}

interface Around {
  parent?: Rect;
  clip?: Rect;
  grown: Map<UiNode, Rect>;
  inProvider: boolean;
  provided: Set<UiNode>;
  drawingOrder: Map<UiNode, number>;
}

/**
 * A plain View holds no child views, so its children are a node provider's (Compose, ExploreByTouchHelper), in the
 * provider's order. React Native also names some containers `android.view.View`; a direct ViewGroup child tells those
 * apart. docs/adr/0015-flat-list-reading-order-break.md
 */
const providesNodes = (raw: RawNode, children: readonly RawNode[]): boolean =>
  raw.class === 'android.view.View' && !children.some((child) => child.class === 'android.view.ViewGroup');

const TOUCH_ATTRIBUTES = ['clickable', 'long-clickable', 'focusable', 'checkable', 'scrollable'] as const;

/**
 * The leaf's exact class: a React Native View with no role, which may take touches the dump does not name, dumps as
 * `android.view.ViewGroup`. A Compose host with no semantics is a plain View of drawing order 0. docs/adr/0018
 */
const isBlank = (raw: RawNode, node: UiNode): boolean =>
  (node.children.length === 0 ? raw.class === 'android.view.View' : node.role === 'container' && node.children.every((child) => child.blank === true)) &&
  !node.label &&
  !node.identifier &&
  raw.enabled === 'true' &&
  Number(raw['drawing-order']) > 0 &&
  TOUCH_ATTRIBUTES.every((attribute) => raw[attribute] === 'false');

const FRAMEWORK_PACKAGE = 'android';

/**
 * AppCompat inflates its decor into the app, so these ids carry the app's package. An id with no package is a test tag
 * the app chose.
 */
export const APPCOMPAT_DECOR_ENTRIES: ReadonlySet<string> = new Set([
  'action_bar_root',
  'decor_content_parent',
  'action_bar_container',
  'action_bar',
  'action_context_bar',
  'action_mode_bar',
  'action_mode_bar_stub',
]);

const isFrameworkId = (id: ResourceId | undefined): boolean =>
  id?.pkg !== undefined && (id.pkg === FRAMEWORK_PACKAGE || APPCOMPAT_DECOR_ENTRIES.has(id.entry));

function normalizeNode(raw: RawNode, around: Around): UiNode {
  const className = raw.class?.split('.').pop() ?? '';
  const rawText = emptyToNull(raw.text);
  const text = emptyToNull(raw.text === undefined ? undefined : trimOuter(String(raw.text)));
  const contentDesc = emptyToNull(raw['content-desc']);
  const rawChildren = childrenOf(raw);
  // A Compose BasicTextField with scroll semantics dumps as a scroll view with its content in `text`; a real scroll
  // container is not focusable and long-clickable.
  const composeTextInput =
    (className === 'HorizontalScrollView' || className === 'ScrollView') &&
    raw.focusable === 'true' &&
    raw['long-clickable'] === 'true';
  const isTextInput = className.endsWith('EditText') || className.endsWith('AutoCompleteTextView') || composeTextInput;
  const resourceId = resourceIdOf(raw['resource-id']);
  const { rect, clippedOut } = nodeBounds(raw.bounds, around.parent);
  const clips = raw.scrollable === 'true';
  const inProvider = around.inProvider || providesNodes(raw, rawChildren);
  const children = rawChildren.map((child) => normalizeNode(child, { ...around, parent: rect, clip: clips ? rect : around.clip, inProvider }));
  const whole = around.clip === undefined ? undefined : uncut(rect, children, around.clip);
  const node: UiNode = {
    role: isTextInput ? 'textfield' : (ROLE_MAP[className] ?? (rawChildren.length > 0 ? 'container' : 'other')),
    label: contentDesc ?? text,
    identifier: emptyToNull(resourceId?.entry.split('/').pop()),
    value: isTextInput ? rawText : null,
    rect,
    children,
    ...(clips && { clipsDescendants: true as const }),
    ...(clippedOut !== undefined && { clippedOut }),
    ...(!isTextInput && AXIS_BY_CLASS[className] !== undefined && { scrollAxis: AXIS_BY_CLASS[className] }),
    ...(raw.enabled === 'false' && { disabled: true as const }),
    ...(isFrameworkId(resourceId) && { frameworkId: true as const }),
    ...(raw.clickable === 'true' && { clickable: true as const }),
  };
  // Dumped from API 34 on. Without it an empty EditText dumps its hint as `text`, which cannot be told from a value.
  // docs/bugs/2026-10-09-android-clear-reads-edittext-hint-as-content.md
  const hint = isTextInput ? emptyToNull(raw.hint) : null;
  if (hint !== null) node.placeholder = hint;
  if (isTextInput && (raw.password === 'true' || raw.password === 'false')) node.secure = raw.password === 'true';
  if (whole !== undefined) around.grown.set(node, whole);
  if (!around.inProvider && isBlank(raw, node)) node.blank = true;
  if (inProvider) around.provided.add(node);
  if (raw['drawing-order'] !== undefined) around.drawingOrder.set(node, Number(raw['drawing-order']));
  return node;
}

/**
 * uiautomator cuts a node's bounds where an overlay sibling covers it, but not its descendants' bounds. Only
 * descendants of the node's exact x and width tell its true extent, and only growth on one side is a cut: both sides is
 * overflow. docs/bugs/2026-10-09-android-fully-trusts-row-bounds-cut-at-a-sticky-header.md
 */
function uncut(rect: Rect, children: readonly UiNode[], clip: Rect): Rect | undefined {
  if (rectArea(rect) === 0) return undefined;
  const bottom = rect.y + rect.height;
  let [top, low] = [rect.y, bottom];
  for (const child of children) {
    for (const d of everyNode(child)) {
      if (rectArea(d.rect) === 0 || d.rect.x !== rect.x || d.rect.width !== rect.width) continue;
      [top, low] = [Math.min(top, d.rect.y), Math.max(low, d.rect.y + d.rect.height)];
    }
  }
  // Only the gain is cut to the clip: a dumped rect may already overhang it.
  [top, low] = [Math.min(rect.y, Math.max(top, clip.y)), Math.max(bottom, Math.min(low, clip.y + clip.height))];
  const grewUp = top < rect.y;
  const grewDown = low > bottom;
  if (grewUp === grewDown) return undefined;
  return { ...rect, y: top, height: low - top };
}

/**
 * A strip nothing is drawn over is the node's own overflow, not a cut. Every strip is judged on the dumped rects before
 * any is widened.
 */
function widenUnderCovers(tree: UiNode, grown: ReadonlyMap<UiNode, Rect>, drawnOverStrip: DrawnOverStrip): void {
  if (grown.size === 0) return;
  const drawnOver = drawnOverStrip(tree);
  const widen = [...grown].filter(([node, whole]) => {
    const strip: Rect =
      whole.y < node.rect.y ? { ...whole, height: node.rect.y - whole.y } : { ...whole, y: node.rect.y + node.rect.height, height: whole.y + whole.height - (node.rect.y + node.rect.height) };
    return drawnOver(node, strip);
  });
  for (const [node, whole] of widen) {
    node.cutBounds = node.rect;
    node.rect = whole;
  }
}

/**
 * uiautomator dumps a node clipped out of its container with inverted bounds: one edge is the clip's, the other the
 * node's own. Clamped to zero size at the clip edge, the one nearer the parent's.
 * docs/bugs/2026-10-09-android-inverted-uiautomator-bounds-pass-through-as-negative-heights.md
 */
function nodeBounds(bounds: string | undefined, parent: Rect | undefined): { rect: Rect; clippedOut?: ClippedSide } {
  const m = bounds?.match(BOUNDS_RE);
  if (!m) return { rect: zeroRect() };
  const [, l, t, r, b] = m.map(Number);
  const nearer = (a: number, edgeA: number, z: number, edgeZ: number) => Math.abs(z - edgeZ) < Math.abs(a - edgeA);
  const vertical: ClippedSide | undefined = b >= t ? undefined : parent !== undefined && nearer(t, parent.y, b, parent.y + parent.height) ? 'bottom' : 'top';
  const sideways: ClippedSide | undefined = r >= l ? undefined : parent !== undefined && nearer(l, parent.x, r, parent.x + parent.width) ? 'right' : 'left';
  const rect: Rect = {
    x: sideways === 'right' ? r : l,
    y: vertical === 'bottom' ? b : t,
    width: sideways === undefined ? r - l : 0,
    height: vertical === undefined ? b - t : 0,
  };
  const clippedOut = vertical ?? sideways;
  return clippedOut === undefined ? { rect } : { rect, clippedOut };
}

/** Keeps newlines, tabs and returns: uiautomator writes them only as references, so they are the app's. */
function trimOuter(value: string): string {
  return value.replace(/^[^\S\n\t\r]+|[^\S\n\t\r]+$/g, '');
}

function emptyToNull(value: string | undefined): string | null {
  return value === undefined || value === '' ? null : String(value);
}
