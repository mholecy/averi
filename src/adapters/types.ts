import type { Typeable } from './typeable.js';

export type Platform = 'android' | 'ios';

export interface Device {
  id: string; // adb serial or simctl UDID
  platform: Platform;
  name: string;
  osVersion: string;
  /** `unauthorized` (Android): adb lists the device, but it has not accepted this computer's debugging key. */
  state: 'booted' | 'offline' | 'unauthorized';
}

export interface DeviceScreen {
  width: number;
  height: number;
  /**
   * Android: a landscape app window may start inset beside a side navigation bar or display cutout. Unset on iOS, where
   * an inset rect is content, never the window.
   */
  windowsBesideSystemBars?: boolean;
  /**
   * Height of the status bar at the top of the upright screen, in tree units: a tap there is the system's, even over an
   * edge-to-edge app. Unset when the bar is hidden or unknown.
   */
  statusBand?: number;
  /** `statusBand` with the screen held sideways: iPad only, an iPhone hides its status bar there. */
  sidewaysStatusBand?: number;
  /**
   * TOP edge of Android's bottom navigation bar, in tree units; taps and drags below it are the system's. Unset when
   * hidden, at a side, turned or unknown.
   */
  navigationBand?: number;
  /**
   * iOS: TOP edge of the home indicator's zone. A drag that starts below it is the system's, but a tap there still
   * reaches the app.
   */
  gestureBand?: GestureBand;
}

export interface GestureBand {
  readonly upright: number;
  readonly sideways: number;
}

/**
 * Android gesture navigation, in screen pixels: a drag inward from x < `left` or x >= `right` is the back gesture. ADR
 * 0010.
 */
export interface SideGestureInsets {
  left?: number;
  right?: number;
}

export function inwardFromSideInset({ from, to }: Stroke, insets: SideGestureInsets): 'left' | 'right' | undefined {
  const dx = to.x - from.x;
  if (Math.abs(dx) <= Math.abs(to.y - from.y)) return undefined;
  if (insets.left !== undefined && from.x < insets.left && dx > 0) return 'left';
  if (insets.right !== undefined && from.x >= insets.right && dx < 0) return 'right';
  return undefined;
}

export const usableSize = ({ width, height }: { width: number; height: number }): boolean =>
  Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0;

export interface Point {
  x: number;
  y: number;
}

export interface Stroke {
  from: Point;
  to: Point;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A factory, not a constant: nodes are mutated later, so two must not share one rect object. */
export const zeroRect = (): Rect => ({ x: 0, y: 0, width: 0, height: 0 });

export type ClippedSide = 'top' | 'bottom' | 'left' | 'right';

export type ScrollAxis = 'vertical' | 'horizontal';

export function rectArea(rect: Rect): number {
  if (!(rect.width > 0 && rect.height > 0)) return 0;
  const a = rect.width * rect.height;
  return Number.isFinite(a) ? a : 0;
}

export const rectCentre = (r: Rect): Point => ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });

export const labelOf = (n: UiNode | undefined): string | undefined => (n?.label !== null && n?.label !== undefined && n.label !== '' ? n.label : undefined);

export function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function rectText(r: Rect): string {
  return `${r.x},${r.y} ${r.width}x${r.height}`;
}

export const pointText = ({ x, y }: Point): string => `(${x},${y})`;

/**
 * One unit, not exact: WDA rounds a frame's origin and size separately, so a node that did not move can read a whole
 * point apart.
 */
export function sameRectWithinPixel(a: Rect, b: Rect): boolean {
  return Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
}

export function sameSizeWithinPixel(a: Rect, b: Rect): boolean {
  return Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
}

export function rectWithin(inner: Rect, outer: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

export function rectsOverlap(a: Rect, b: Rect): boolean {
  return rectIntersection(a, b) !== undefined;
}

export function rectIntersection(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/**
 * Role of the one node per on-screen keyboard whose rect is the whole covered band, not the smaller `Keyboard` element.
 * Its absence proves nothing: an idb tree never carries one.
 */
export const KEYBOARD_ROLE = 'keyboard';

export const INPUT_ROLE = 'textfield';

export const STRUCTURAL_ROLES: ReadonlySet<string> = new Set(['container', 'other']);
/** Below 1 to leave room for a status-bar inset or rounding between a wrapper and the screen. */
export const SCREEN_SIZED_FRACTION = 0.9;

export const SWIPE_DEFAULT_MS = 300;

/** `backdrop` is weaker evidence than `screen`: an overlay that lets touches through looks the same. */
export type PresentationKind = 'alert' | 'actionSheet' | 'popover' | 'dialog' | 'screen' | 'backdrop';

export type TypedPresentationKind = Exclude<PresentationKind, 'screen' | 'backdrop'>;

export const isTyped = (kind: PresentationKind): kind is TypedPresentationKind => kind !== 'screen' && kind !== 'backdrop';

export interface UiNode {
  role: string;
  label: string | null;
  identifier: string | null;
  /** On a `textfield` null means EMPTY, never withheld; on any other role it means no value exposed. */
  value: string | null;
  error?: string;
  rect: Rect;
  children: UiNode[];
  /**
   * On the ROOT of the keyboard's own windows, accessory toolbar included: nodes under it are never covered by the
   * keyboard.
   */
  ofKeyboard?: true;
  /** The identifier is the Android framework's or AppCompat's, not the app's, so it cannot name a screen. ADR 0018. */
  frameworkId?: true;
  /**
   * The hint, when the source names it apart. An empty field reports its hint as `value` too, so a value equal to this
   * counts as empty.
   */
  placeholder?: string;
  /**
   * Android: the source has already clipped the descendants' rects to this node. A flag, not a role: a Compose scroller
   * is a plain View, and a `scrollable` role would change bare-tree and selector results.
   */
  clipsDescendants?: true;
  /** Set only where the node's type alone tells the axis; absent is unknown. */
  scrollAxis?: ScrollAxis;
  /** Android: the bounds as dumped, when an overlay cut them and `rect` was widened to the descendants' extent. */
  cutBounds?: Rect;
  /**
   * Android: the side of its container this node was scrolled wholly past; its `rect` is then clamped to zero size at
   * that edge.
   */
  clippedOut?: ClippedSide;
  /**
   * Root mark: a flat list (idb), so no node has a real parent. Root marks are read only through
   * ui-tree/dialect.ts#dialectOf.
   */
  flatList?: true;
  /** Root mark: Compose wraps a control smaller than 48 dp in a touch-target node of its own. */
  paddedTouchTargets?: true;
  /**
   * Root mark: only the focused window is listed, so a missing target may lie beneath a dialog rather than be absent.
   */
  activeWindowOnly?: true;
  /** Root mark: the window manager says no other app window is visible, so a missing target is not beneath one. */
  windowAlone?: true;
  /** Root mark: WDA lists scrolled content at its laid-out rect even where the scroll view draws none of it. */
  unclippedFrames?: true;
  /**
   * Root mark: uiautomator cuts bounds at the screen's edge, so a node cut there may run on past it by an unknown
   * length.
   */
  boundsCutAtScreen?: true;
  /**
   * The children are listed by position, not draw order, so which of two overlapping ones is on top is unknown. On WDA
   * this is inferred from their tops.
   */
  readingOrder?: true;
  /** Beside `readingOrder`: the source does tell the draw order, as listed or by `drawnAt`. */
  drawOrderTold?: true;
  /** Place in the parent's draw order, from 0; later draws over earlier. */
  drawnAt?: number;
  /** WDA's `isVisible`; absent is unknown. One node's flag proves neither what it draws nor where. ADR 0019. */
  sourceVisible?: boolean;
  /** WDA's `isAccessible`; absent is unknown. */
  sourceAccessible?: boolean;
  /** SwiftUI lists a pinned section header BEFORE the rows it is drawn over; this trait is what tells it. */
  heading?: true;
  /** Whether an input masks what it holds; absent is unknown, never plain. */
  secure?: boolean;
  /** What a secure input shows per typed character, where known. */
  maskChar?: string;
  /**
   * On every node of a hidden subtree, not only its root: a filtered snapshot prints nodes without their ancestors. ADR
   * 0019.
   */
  hidden?: true;
  /** Absent is enabled OR unknown. ADR 0042. */
  disabled?: true;
  /** Android only; absent is not clickable OR unknown. */
  clickable?: true;
  /**
   * uiautomator's plain childless View with no words, no id and no touch of its own, or a plain frame holding nothing
   * else; what it paints is not told.
   */
  blank?: true;
  /**
   * The source's word that this layer covers everything listed before it; its own nodes are not beneath it. ADR 0018.
   */
  presentation?: PresentationKind;
  /** The element that names a layer marked by type, and is that layer's one cover. */
  presentationElement?: true;
  /** Root mark: the source judged presented layers itself, so none may be inferred from shape. */
  presentationsJudged?: true;
}

/**
 * Pre-order and lazy: `children` is read only after the consumer has had the node, so it may replace them while it
 * holds it.
 */
export function* everyNode(root: UiNode): Generator<UiNode> {
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    yield node;
    const { children } = node;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
}

/** Injected because adapters/ may not import ui-tree/. */
export type DrawnOverStrip = (root: UiNode) => (node: UiNode, strip: Rect) => boolean;

export type Selector = string;

export type Key = 'back' | 'home' | 'enter';

export type KeyboardWitness = 'shown' | 'hidden' | 'unknown';

/**
 * Three answers, not an optional frame: on `hidden` a `back` would navigate, on `unknown` it is still worth pressing.
 * `frame` is in tree units.
 */
export type SoftKeyboard =
  | {
      state: 'shown';
      frame: Rect;
      /**
       * Rects the keyboard's window covers beyond `frame`: a floating Gboard reports only a thin strip as its inset.
       */
      panels?: readonly Rect[];
    }
  | { state: 'hidden' }
  | { state: 'unknown' };

/**
 * Providing an oracle asserts that the keyboard is a separate window which `back` hides. Without one it is part of the
 * tree and no key is pressed: `enter` submits the form. Methods never throw, and answers must not be cached: they
 * change with every focus.
 */
export interface KeyboardOracle {
  state(): Promise<SoftKeyboard>;
  /**
   * A second opinion from a different source: on Android 13 the window state still reads shown for seconds after the
   * keyboard has gone.
   */
  witness(): Promise<KeyboardWitness>;
  /**
   * Ask only after `state()` read `shown`: the region alone can be non-empty while hidden, and stale after a rotation.
   * A failed call gives no panels and `whole` true.
   */
  panels(band: Rect): Promise<KeyboardPanels>;
}

export interface KeyboardPanels {
  panels: readonly Rect[];
  /** False: a rect was dropped and may lie below the panels, so no gap there can be trusted. ADR 0027. */
  whole: boolean;
  /** The input method's word read in the same call as the region, when the platform gives it. */
  witness?: KeyboardWitness;
}

export interface LaunchIntent {
  action?: string;
  data?: string;
  mimeType?: string;
  categories?: string[];
  extras?: Record<string, string>; // string extras only (`--es`)
}

export interface LaunchOptions {
  clearState?: boolean;
  /** Called once the data is gone, so a launch that fails after it is still known to have wiped. */
  onWiped?: () => void;
  /** Android: without it `monkey -c LAUNCHER` picks arbitrarily among launcher activities, and LeakCanary adds one. */
  activity?: string;
  intent?: LaunchIntent;
}

/**
 * `none` is no promise that the app is in front: it also covers a read that failed open. `detail` is prose for the
 * reply; decide nothing on it.
 */
export type AppHolder =
  | { holder: 'none' }
  | { holder: 'alert'; alert: LinkAlert }
  | { holder: 'chooser'; chooser: LinkChooser }
  | { holder: 'unknown'; wait: 'saw'; app: string; detail: string; springBoardTree?: true }
  | { holder: 'unknown'; wait: 'unchecked'; app: string; detail: string; readAdvice?: string }
  | { holder: 'unknown'; wait: 'not-asked'; app: string };

/** Also bounds how long SpringBoard's tree is read again (ADR 0046). A cold launch showed it for about 2 s. */
export const FOREGROUND_WAIT_MS = 3_000;

/** After the build, the first app install on the simulator dominates this. */
export const WDA_READY_TIMEOUT_MS = 60_000;

export interface LinkChooser {
  component: string;
  sheet?: ChooserSheet;
}

export interface ChooserSheet {
  title?: string;
  apps: ChooserApp[];
  once: ChooserButton;
  always: ChooserButton;
}

export interface ChooserApp {
  label: string;
  detail?: string;
  centre: Point;
}

/** Android disables both buttons until a row is selected. */
export interface ChooserButton {
  label: string;
  centre: Point;
  disabled: boolean;
}

export interface SystemAlert {
  title: string;
  buttons: readonly { label: string; centre: Point }[];
}

export interface LinkAlert extends SystemAlert {
  asksForApp: boolean;
}

/**
 * iOS: a link whose scheme this app declares is expected to bring it forward, and is waited for. Android ignores it.
 */
export interface DeepLinkOptions {
  appId?: string;
}

/**
 * `on-return`: what the field lacks afterwards was dropped, so it may be typed again. `may-arrive-late`: keystrokes may
 * still be queued, and typing the tail again could double it.
 */
export type TypingDelivery = 'on-return' | 'may-arrive-late';

export type FocusedWindow =
  | { readonly of: 'stacked'; readonly frame: Rect; readonly screen: { readonly width: number; readonly height: number } }
  | { readonly of: 'screenAlone'; readonly frame: Rect }
  | { readonly of: 'unknown' };

/**
 * A read failure no wait, relaunch or re-run cures: read loops stop on it at once instead of polling to their deadline.
 * ADR 0036.
 */
export class PersistentReadError extends Error {}

export interface TreeSourceFallback {
  readonly note: string;
}

/** `endedAt` is util/clock.ts#monotonicNow time. `at` is absent for the enter key. */
export interface LastPress {
  readonly endedAt: number;
  readonly at?: Point;
  readonly on?: UiNode | undefined;
}

/**
 * `nothing-running`: the app was not running or is not installed; simctl does not tell which. Android always says
 * `sent`: `am force-stop` does not tell.
 */
export type Termination = 'sent' | 'nothing-running';

export interface DeviceAdapter {
  readonly platform: Platform;
  install(appPath: string): Promise<void>;
  launch(bundleId: string, opts?: LaunchOptions): Promise<AppHolder>;
  terminate(bundleId: string): Promise<Termination>;
  /** Throws only when the platform says nothing was opened. */
  openDeepLink(url: string, opts?: DeepLinkOptions): Promise<AppHolder>;

  /**
   * Every frame must come from one capture source: frames are compared exactly, and a second tool may draw the same
   * still screen differently. ADR 0032.
   */
  screenshot(): Promise<Buffer>;
  /** Pixels for comparing or measuring, under the same one-source rule. ADR 0035. */
  capture?(): Promise<ScreenCapture>;
  /**
   * `settle`: one bounded retry for a one-shot caller; pollers leave it off. `unhurried`: a read before a wipe takes no
   * faster source, or the wipe could cut off what the app is still writing (ADR 0033).
   */
  uiTree(opts?: { settle?: boolean; unhurried?: boolean }): Promise<UiNode>;

  /**
   * In tree units. A successful read is memoized and a failed one is not, so it may be asked freely; `fresh` reads
   * again, for a fold or `wm size`.
   */
  viewport(opts?: { fresh?: boolean }): Promise<DeviceScreen>;

  tap(x: number, y: number): Promise<void>;
  swipe(from: Point, to: Point, durationMs?: number): Promise<void>;
  /** An empty string must return before any device command: idb refuses `ui text ''`. */
  typeText(text: string): Promise<void>;
  /**
   * Up to `count` characters on EACH side of the cursor: a tap may leave it anywhere, and neither platform moves it to
   * the end reliably.
   */
  clearText(count: number): Promise<void>;
  pressKey(key: Key): Promise<void>;
  readonly keyboard?: KeyboardOracle;
  /** Why this adapter cannot hide the keyboard and what works instead; quoted verbatim in parentheses. */
  readonly keyboardAdvice?: string;
  /**
   * Screens (long side) per second at which a stroke drags instead of flings. Its presence also switches `scroll_until`
   * to drag rules, so iOS, whose strokes fling, must leave it unset.
   */
  readonly dragSpeed?: number;
  /**
   * Set only when `uiTree` snapshots after the app has gone quiet: `scroll_until` then judges a stop with no confirming
   * read. ADR 0021.
   */
  readonly treeReadSettles?: true;
  /**
   * ms between two reads that may prove an element still. Set only from a measured run of that tree source. ADR 0040.
   */
  readonly settleCadenceMs?: number;
  /**
   * Such a read answers at once on a quiet screen, so two compared reads must be kept apart by a pause. Ask it of the
   * very object `uiTree` returned.
   */
  snapshotEndsRead?(tree: UiNode): boolean;
  lastPress?(): LastPress | undefined;
  /** Absent means `may-arrive-late`. ADR 0023. */
  readonly typingDelivery?: TypingDelivery;
  /** Checked before any device call. ADR 0037. */
  readonly typeable: Typeable;
  /** Read it after a tree read: the first read makes the choice. ADR 0046. */
  readonly fallback?: TreeSourceFallback;
  /**
   * The app in front dropped the end of a typing and a retype landed it whole; the adapter may type differently from
   * then on. ADR 0023.
   */
  noteDroppedTail?(): void;

  /** Never throws: a failed or unreadable answer is `unknown`. */
  focusedWindow?(): Promise<FocusedWindow>;

  /** Undefined when the stroke cannot be the back gesture or the read failed. ADR 0010. */
  sideGestureInsets?(stroke: Stroke): Promise<SideGestureInsets | undefined>;

  /**
   * A duration, not a start time: the host's clock may run ahead of the device's, and a start would then miss the
   * newest lines.
   */
  logs(lastSeconds: number): Promise<string[]>;

  isAppRunning(appId: string): Promise<boolean>;

  /** Idempotent. Shutdown awaits it, so resolve only once the resource is actually released. */
  dispose?(): void | Promise<void>;
}

/** 8-bit RGBA, row-major, `width * height * 4` bytes. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Buffer | Uint8Array;
}

export interface RawImage extends RgbaImage {
  data: Buffer;
}

export type ScreenCapture = { kind: 'rgba'; image: RawImage } | { kind: 'png'; bytes: Buffer };
