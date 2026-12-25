import type { Typeable } from './typeable.js';

/**
 * Device Adapter — the only layer that knows platform commands.
 * One interface, two implementations (Android/adb, iOS/simctl+idb).
 * Everything above this layer is platform-agnostic. See ARCHITECTURE.md §3.
 */


export type Platform = 'android' | 'ios';

/** One entry of a platform's device list (discovery.ts#DeviceDiscovery, the registry's discovery seam). */
export interface Device {
  id: string; // adb serial / simctl UDID
  platform: Platform;
  name: string;
  osVersion: string;
  /**
   * `unauthorized` is Android only: adb lists the device, but it has not
   * accepted this computer's debugging key (discovery.ts#androidUnusable
   * words it). Android's `offline` is a device adb lists but cannot talk to;
   * iOS's is a simulator that is not booted.
   */
  state: 'booted' | 'offline' | 'unauthorized';
}

/**
 * Screen size in the platform's own tree units — see `DeviceAdapter.viewport`.
 * Named here rather than in verify/ so the reading and every use of it share a
 * definition.
 */
export interface DeviceScreen {
  width: number;
  height: number;
  /**
   * The platform may lay an app window out BESIDE its system bars: on
   * Android a landscape window next to a side navigation bar (3-button
   * navigation) or a display cutout the app does not draw into starts inset,
   * or ends short of the screen, by that bar's width — and uiautomator's
   * root is that window. Set by the Android adapter only. iOS leaves it
   * unset: its app window is the screen and the safe areas lie INSIDE it,
   * so an inset rect in an iOS tree is content, never the window. Such a
   * window is measured, not refused as a CONTENT width.
   */
  windowsBesideSystemBars?: boolean;
  /**
   * The height of the band at the top of the screen held upright that is
   * NOT the app's to tap — the system status bar, in the tree's units. Set
   * by both adapters:
   * - iOS: the status bar down to the safe area, by the screen's size
   *   (ios-screen-bands.ts, the measurement there) — always set;
   * - Android: the VISIBLE status bar's frame out of `dumpsys window
   *   displays` (android-wm.ts#parseStatusBand, 66 px on the measured 1080x2220
   *   emulator) — unset when the bar is hidden (an immersive app) or the
   *   dump does not say (fail open). Its status bar does not lie outside
   *   the app's window for an app that draws edge-to-edge — Google Contacts
   *   dumps its collapsed app bar at y 0 under the bar, and a tap at (256,3)
   *   went to the bar. In an app that keeps clear of the bar no node lies in
   *   the band, so it changes nothing there.
   *   docs/bugs/2026-10-10-android-tap-and-scroll-until-treat-the-system-status-bar-as-app-screen.md
   * Carried to the judgements by ui-tree/usable-screen.ts#UsableScreen, which
   * says how it is cut (ui-tree/standing.ts#Scene).
   */
  statusBand?: number;
  /**
   * `statusBand` of the screen held SIDEWAYS. iOS only, and only an iPad's (ios-screen-bands.ts#iosSidewaysStatusBand):
   * an iPhone hides its status bar there. Android's landscape bar is not told (ui-tree/standing.ts#Scene's residual).
   */
  sidewaysStatusBand?: number;
  /**
   * The TOP edge of the band at the bottom of the screen held upright that
   * is the system navigation bar's, in the tree's units — Android only
   * (android-wm.ts#parseNavigationBand: the VISIBLE bar's frame out of the same
   * `dumpsys window displays` as `statusBand`, across the bottom of the
   * display that dump describes; 2154 on the measured 1080x2220 emulator).
   * Unset when the bar is hidden, at a side, the display is turned
   * (landscape: a residual) or naturally landscape (a tablet), or the dump
   * does not say.
   * Carried to ui-tree/usable-screen.ts#UsableScreen, where the judgements read
   * it (ui-tree/standing.ts#Scene).
   */
  navigationBand?: number;
  /**
   * The TOP edge of the band at the bottom of the screen where
   * a DRAG that starts is the system's, though a tap there is the app's — in
   * the tree's units. iOS only: the home indicator's zone, the bottom
   * safe-area inset (ios-screen-bands.ts#iosGestureBand; 840 on the 402x874
   * iPhone 17), where a finger's swipe goes home or switches apps. No drag
   * averi injects there was taken so on the lab simulator (idb's and WDA's,
   * touch-downs to y 860: ADR 0010's A218 amendment); the band is kept for
   * the gesture a real touch makes there. A tap is not
   * judged by it: the home-indicator band passes every tap to the app
   * (docs/truth/band-probes-2026-10-16.md). Only the strokes averi plans
   * read it, and none touches down at or below it: `scroll_until`'s and
   * the flush check's (interact/stroke-plan.ts#aboveGestureLine; a press
   * lane, ui-tree/geometry.ts#clearForStrokes) and the keyboard-dismissal
   * drag (interact/keyboard-dismissal.ts#blankPoint). A raw `swipe` is sent
   * as asked, with a warning when it starts there (mcp/tools.ts). One line
   * for each way the screen is held (`GestureBand`); unset with a home
   * button. Android's bottom band is `navigationBand`, which takes both, and
   * every judgement reads.
   * Carried to ui-tree/usable-screen.ts#UsableScreen.
   */
  gestureBand?: GestureBand;
}

/**
 * The home indicator zone's TOP line (`DeviceScreen.gestureBand`), down from the top of the screen as it is held:
 * 840 `upright` and 382 `sideways` on the 402x874 iPhone 17. Which one holds is asked of a box's shape
 * (ui-tree/geometry.ts#gestureTopOn): the device's size does not say how it is held, the tree's window does.
 */
export interface GestureBand {
  readonly upright: number;
  readonly sideways: number;
}

/**
 * Android's side gesture insets, in screen pixels: with gesture navigation a drag that starts at x below `left` (the
 * left inset's right edge, 82 on the measured 1080x2220 emulator) or at or beyond `right` (the right inset's left edge,
 * 998) and moves inward is the back gesture — measured taken so by averi's own `input swipe`, x 81 and 998 back, 82
 * and 997 not (ADR 0010's A227 and A228 amendments). Read out of `dumpsys window displays`
 * (android-wm.ts#parseSideGestureInsets); a side the dump shows no inset on is unset. Only a raw `swipe`'s ⚠ note reads
 * them (`DeviceAdapter.sideGestureInsets`, mcp/tool-text.ts#sideGestureNote): no stroke averi plans is kept out of
 * them (A220, A227).
 */
export interface SideGestureInsets {
  left?: number;
  right?: number;
}

/**
 * Which side's inset `stroke` starts in and moves inward from, mainly sideways (|dx| > |dy|): the back gesture's shape
 * (ADR 0010's A227 amendment; x 81 back and 82 not at the left, 998 back and 997 not at the right, A228). Undefined
 * for a start outside both, a drag outward, one at 45° or steeper (a vertical drag in the inset is the app's).
 */
export function inwardFromSideInset({ from, to }: Stroke, insets: SideGestureInsets): 'left' | 'right' | undefined {
  const dx = to.x - from.x;
  if (Math.abs(dx) <= Math.abs(to.y - from.y)) return undefined;
  if (insets.left !== undefined && from.x < insets.left && dx > 0) return 'left';
  if (insets.right !== undefined && from.x >= insets.right && dx < 0) return 'right';
  return undefined;
}

/**
 * A screen size that can be divided by, or swiped in: finite and positive on
 * both axes. The one spelling of "this size is usable".
 */
export const usableSize = ({ width, height }: { width: number; height: number }): boolean =>
  Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0;

/**
 * A point in the platform's tree units (Android pixels, iOS points) — a tap
 * point, a swipe's end. Named here, beside the screen it lies on, because
 * `DeviceAdapter.swipe` takes it.
 */
export interface Point {
  x: number;
  y: number;
}

/** One swipe's from/to points, in the platform's tree units. */
export interface Stroke {
  from: Point;
  to: Point;
}

/** Integer points (iOS) or pixels (Android), as the platform reports them. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The rect of a node that has none: a synthetic root, a dump without bounds,
 * an element without a frame. A factory, never a shared constant — nodes are
 * mutated downstream (field-error pairing, geometry) and two nodes must not
 * share one rect object.
 */
export const zeroRect = (): Rect => ({ x: 0, y: 0, width: 0, height: 0 });

/**
 * The side of its container a node lies wholly past (`UiNode.clippedOut`) —
 * and any rect's side: ui-tree/geometry.ts re-exports it as `Edge` (the side
 * a rect extends past or lies flush with), so `clippedOut` and a cut's edge
 * compare as one type.
 */
export type ClippedSide = 'top' | 'bottom' | 'left' | 'right';

/** The one axis a scroll view scrolls on (UiNode.scrollAxis, ui-tree/scroll-containers.ts#scrollAxis). */
export type ScrollAxis = 'vertical' | 'horizontal';

/**
 * width × height, and 0 for anything degenerate — a zero rect (`zeroRect`),
 * a negative or NaN side. The one spelling of "has this rect an area", here
 * below ui-tree/geometry.ts (which re-exports it): the adapters may not import
 * ui-tree/.
 */
export function rectArea(rect: Rect): number {
  if (!(rect.width > 0 && rect.height > 0)) return 0;
  const a = rect.width * rect.height;
  return Number.isFinite(a) ? a : 0;
}

/**
 * The centre of a rect as a tap presses it: each coordinate rounded to a whole unit, as every tap is sent. Here,
 * below ui-tree/geometry.ts (which re-exports it), so the adapters quote a button's centre with no second spelling.
 */
export const rectCentre = (r: Rect): Point => ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });

export const labelOf = (n: UiNode | undefined): string | undefined => (n?.label !== null && n?.label !== undefined && n.label !== '' ? n.label : undefined);

/**
 * Exactly the same rect — x, y, width AND height; a resize is a change.
 * The pixel poll's rect confirmation (verify/pixel-poll.ts) asks it of two
 * consecutive tree reads; exact, because tree rects are whole points and
 * "nearly the same place" is the stale-crop case it exists to catch. Here,
 * below ui-tree/geometry.ts (which re-exports it), so adapters/ need no second
 * spelling.
 */
export function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * How a sentence quotes a NODE's rect: `x,y wxh`, in tree units (device
 * pixels on Android). One spelling for every sentence. Here, below
 * ui-tree/geometry.ts (which re-exports it beside `frameText`, the pair's
 * note there), so Android's refused-region notice
 * (adapters/android-wm.ts#regionNotice) quotes rects in it with no second spelling.
 */
export function rectText(r: Rect): string {
  return `${r.x},${r.y} ${r.width}x${r.height}`;
}

/**
 * The same rect to within a pixel on every side — at most 1 unit of x, y,
 * width and height apart. `sameRect`'s sibling, kept beside it so rect
 * equality has one owner with two honestly named questions.
 * `scroll_until` asks it of one match's rect read for read — "did the
 * stroke move it?", "did the confirming read find it where the stop's read
 * did?" — where a difference a tree source's rounding can make is not
 * motion. One unit, not under one: WDA lists frames in whole points,
 * rounding each of a frame's sub-point origin and size on its own, so a
 * node that moved less than a point between two reads — a list resting a
 * third of a point off its top after the bounce of a stroke that moved
 * nothing, at scale 3 — reads a whole point apart on one side: measured
 * live, the lab app's `scroll-bounded` F at 51,1380 300x64 before a stroke
 * up at `lower`'s top, then 51,1381 300x64 or 51,1380 300x65 after each
 * stroke, and its content container 0,380 402x1300 → 0,381 402x1300 or
 * 0,380 402x1301 — and the end proof that needs it unmoved
 * (interact/scroll-rounds.ts#Observed.ends) came one to three strokes late.
 * A real motion of one unit is read as none: no stroke moves content that
 * little. The settle confirm forgives it too, on every source (Android's and
 * idb's included): a target creeping a unit a read is taken as still — no
 * stroke's fling moves that little, an animation may. Exact equality stays the question for `sameRect`'s callers: there
 * a one-unit change IS the finding.
 * docs/bugs/2026-10-17-lab-ios-scroll-until-never-turns-toward-a-target-past-the-far-edge-when-no-stroke-moved-the-list.md
 */
export function sameRectWithinPixel(a: Rect, b: Rect): boolean {
  return Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
}

/** The same size within a pixel each way, wherever the two lie: a node that grew or shrank (cut at an edge, a header collapsing) did not just move. */
export function sameSizeWithinPixel(a: Rect, b: Rect): boolean {
  return Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
}

/**
 * Does `inner` lie wholly inside `outer` — edges included. The rect-in-rect
 * companion of ui-tree/geometry.ts's `containsPoint`;
 * ui-tree/draw-order.ts#drawnOverAt asks it so that a wrapper whose rect holds the whole stroke container is not named as what
 * the stroke touched down on.
 */
export function rectWithin(inner: Rect, outer: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

/**
 * Do two rects share any area at all? Positive area only: rects that merely
 * touch along an edge or at a corner — `a` ending at y=1285 where `b` begins —
 * do not overlap, and neither does a zero-area rect with anything. The
 * soft-keyboard reading's coverage check (ui-tree/keyboard-cover.ts) asks it:
 * an element any part of which lies under the keyboard is measured as the
 * keyboard, so ANY overlap counts there, and an element sitting flush on top
 * of the keyboard's frame is not under it. Both rects in the same units —
 * the caller's to guarantee. ui-tree/geometry.ts's `intersectsViewport` is the
 * same arithmetic against a viewport anchored at the origin; its
 * `containsPoint` is point-in-rect, a different question. Here, below
 * ui-tree/geometry.ts (which re-exports it): the WDA parser's keyboard band
 * test needs it and may not import that layer.
 */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return rectIntersection(a, b) !== undefined;
}

/**
 * The rect two rects share, or undefined when they share no area (an edge
 * or a corner in common is none) — `rectsOverlap`'s question answered with
 * the shared rect itself, and its one arithmetic. Here beside `rectsOverlap`,
 * below ui-tree/geometry.ts, which re-exports it.
 */
export function rectIntersection(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/**
 * The role of the ONE node per on-screen soft keyboard that a tree source
 * emits when its tree contains the keyboard (the WDA source,
 * adapters/wda-source.ts#keyboardMarks). Its rect is the screen band the
 * keyboard covers — keys, AutoFill bar, accessory toolbar slot and dictation
 * row together — not the `Keyboard` element's own rect, which was measured
 * 17–44 pt short of the drawn area (the bug note below). It is the in-tree
 * half of the soft-keyboard reading, beside the Android oracle. Defined
 * beside UiNode because the adapter writes it and ui-tree reads it, and
 * neither may spell the string. Not in INTERACTIVE_ROLES (a selector never
 * prefers it) and not structural (ui-tree/bare-tree.ts: a screen with its
 * keyboard up has rendered). Absent from a tree means nothing — an idb tree
 * never carries one and a WDA tree without one has no keyboard on screen, and
 * the tree cannot say which source it came from.
 * docs/bugs/2026-10-05-ios-tap-lands-on-soft-keyboard.md
 */
export const KEYBOARD_ROLE = 'keyboard';

/**
 * The normalised role of every text input (adapters/ios-node.ts: TextField,
 * SecureTextField, TextView; adapters/android-tree-dialect.ts: a class ending in
 * EditText or AutoCompleteTextView, and the Compose input that dumps as a focusable,
 * long-clickable scroll view). Defined beside UiNode, as KEYBOARD_ROLE is,
 * because the adapters write it and both ui-tree and interact/ read it,
 * imported from here directly.
 */
export const INPUT_ROLE = 'textfield';

/**
 * The roles every source gives its wrappers (Application, Window, Other,
 * Cell; FrameLayout, View). Beside KEYBOARD_ROLE, the one place
 * `ui-tree/bare-tree.ts` and the draw order (`ui-tree/draw-order.ts`'s
 * `structural` row: a later wrapper contains every point and draws
 * nothing) both may read.
 */
export const STRUCTURAL_ROLES: ReadonlySet<string> = new Set(['container', 'other']);
/**
 * A node whose area reaches this fraction of the screen is screen-sized — a
 * window or application, whatever label the framework gave it. 0.9 leaves
 * room for a status-bar inset or a rounding difference between the wrapper and
 * the screen, while a content row (a Cell, a Pressable) sits far below it.
 * `ui-tree/bare-tree.ts` reads it for a wrapper by size and
 * `ui-tree/draw-order.ts` for a screen-sized host — here, for
 * STRUCTURAL_ROLES' reason above: neither ui-tree module imports the other
 * for a constant.
 */
export const SCREEN_SIZED_FRACTION = 0.9;

/**
 * How long a swipe takes when its caller names no duration: the default of android.ts#AndroidAdapter.swipe's `input
 * swipe` and of ios.ts#IosAdapter.swipe's idb stroke (0.3 s), which src/mcp/tools.ts quotes as the swipe tool's
 * `durationMs` default and interact/ takes as its floor (interact/swipe.ts#MIN_DRAG_MS,
 * interact/stroke-plan.ts#PACED) — here, where both layers may import it, so the four agree by construction.
 */
export const SWIPE_DEFAULT_MS = 300;

/**
 * The kinds of PRESENTED LAYER a tree source marks (`UiNode.presentation`) — one closed set: three WDA types by an
 * element (`alert`, `actionSheet`, `popover`); `dialog`, the window uiautomator dumps when it floats over what it was
 * opened from (adapters/android-tree-dialect.ts#presentedWindow); `screen`, a presented screen WDA shows by its
 * visibility flags, or the uiautomator window whose scrim lies above its sheet; and `backdrop`, an IN-WINDOW BACKDROP
 * WDA's flags show over the screen beneath it (adapters/wda-source.ts#inWindowBackdrops: a SwiftUI menu's dimmed
 * tap-catcher in the screen's own container), or the unlabelled, id-less `GenericElement` over the whole screen idb
 * lists between a menu's card and the screen beneath (adapters/ios-tree-source.ts#backdropOf) — judged as a `screen`
 * layer is, but on weaker evidence: one empty element listed over the whole screen, which an overlay that lets touches
 * through matches too, so its remedy names that evidence and the way out (ui-tree/remedy-text.ts#presentedRemedy).
 */
export type PresentationKind = 'alert' | 'actionSheet' | 'popover' | 'dialog' | 'screen' | 'backdrop';

/**
 * A kind a source TYPES — every kind but the two its visibility flags show (`screen`, `backdrop`): by an element the
 * layer holds (`UiNode.presentationElement`) under WDA, by the window's own shape (`dialog`) under uiautomator, where
 * the layer is its own cover.
 */
export type TypedPresentationKind = Exclude<PresentationKind, 'screen' | 'backdrop'>;

/** `kind` is typed (`TypedPresentationKind`), not a `screen` or `backdrop` the source shows by its visibility flags. */
export const isTyped = (kind: PresentationKind): kind is TypedPresentationKind => kind !== 'screen' && kind !== 'backdrop';

/** Normalized accessibility tree node — identical shape on both platforms. */
export interface UiNode {
  role: string; // normalized: button, text, textfield, image, container, keyboard (KEYBOARD_ROLE), ...
  label: string | null; // visible text / content description
  identifier: string | null; // resource-id / accessibilityIdentifier
  /**
   * Current value (text field contents, toggle state). A `textfield`'s null
   * value means EMPTY: both parsers map an empty or absent value to null
   * (android-tree-dialect.ts and ios-node.ts, `emptyToNull` — an empty Compose field
   * dumps no `text` at all), so on an input null is "", never "withheld"
   * (interact/fill.ts reads it so). On any other role null is "no value
   * exposed".
   * docs/bugs/2026-10-09-android-fill-into-a-field-that-drops-everything-reads-exposes-no-value.md
   */
  value: string | null;
  /** Validation message associated with an input, when the platform exposes one. */
  error?: string;
  rect: Rect;
  children: UiNode[];
  /**
   * Set on the ROOT of a subtree that is the soft keyboard's own UI: on iOS through WDA, the Window that holds
   * the `Keyboard` element — keys, AutoFill bar, dictation button — and the
   * input-host Window UIKit pairs with it, which holds the app's
   * `inputAccessoryView` toolbar (the "Done" above a number pad) and the
   * `inputView` placeholder (adapters/wda-source.ts#keyboardMarks). A node
   * under such a root is never COVERED by the keyboard: it is the keyboard,
   * and a tap on it — a digit, Done, the Passwords bar — is what the user
   * does (ui-tree/soft-keyboard.ts#keyboardSideNodes walks the ancestry). On
   * the roots only, not on every descendant: `ui_snapshot` prints the tree
   * as JSON, and one mark per window says it where seventy would be noise.
   * Absent everywhere on Android and on an idb tree.
   */
  ofKeyboard?: true;
  /**
   * Set where the identifier is a FRAMEWORK's, not the app's: Android only (adapters/android-tree-dialect.ts#normalizeNode),
   * on a node uiautomator dumps with a resource-id in the `android:id/` namespace — the decor's `content`, the framework
   * ActionBar's `action_bar` and `action_bar_container`, the system-bar backgrounds, a system dialog's every view, and
   * the platform layouts an app builds screens from (a simple_list_item row's `text1`, a preference row's `title`, an
   * AlertDialog's button1) — or with one of AppCompat's sub-decor entries in any package
   * (adapters/android-tree-dialect.ts#APPCOMPAT_DECOR_ENTRIES: the sub-decor's root, its ActionBar and the action
   * mode's bar): AppCompat inflates its decor into the app, so those dump in the app's package on every screen an
   * AppCompat activity shows.
   * `identifier` keeps the short name a selector asks for (`id:content`). What it is for: a framework's id names no
   * screen of the app by itself, so screen identity leaves it out of the ids a screen owns — a screen whose only ids are
   * such then says nothing either way (ui-tree/screen-identity.ts#screenIdentity; ADR 0018, the amendments "a framework id
   * names no screen" and "AppCompat's decor id names no screen", their cost). Not printed by
   * `ui_snapshot` (mcp/tools.ts#snapshotJson): the agent selects by the identifier, and the mark would add a line to
   * every Android read. Absent on iOS, and on an app's own ids (its package's, a Compose test tag).
   */
  frameworkId?: true;
  /**
   * The text the field shows while it is EMPTY — its hint or placeholder —
   * when the tree source reports one apart from the value.
   * docs/bugs/2026-10-09-android-clear-reads-edittext-hint-as-content.md
   * Every source reports an empty field's placeholder AS its value (WDA
   * `value`, idb `AXValue`, uiautomator `text` on API 33, all measured that
   * day), so `value` alone cannot tell "empty, showing `Company`" from
   * "holds `Company`". Set only where the source names the placeholder
   * separately: WDA's `placeholderValue` (wda-source.ts) and a uiautomator
   * dump's `hint` attribute on a text input (android-tree-dialect.ts — the API 33 dump
   * has none, one from API 34 on does). idb names none. Absent, never null or "",
   * when there is none, so trees that carry none are unchanged.
   *
   * `value` is NOT rewritten: a selector on `value:"Company"` and the
   * ui_snapshot JSON read what the source reported; the placeholder rides
   * beside it (and ui_snapshot prints it, which is how a reader tells the
   * empty field from the full one). A fill (interact/fill-facts.ts#heldText)
   * counts a value EXACTLY equal to the placeholder as an empty field — so a
   * real value equal to its own placeholder reads as empty there (the
   * accepted cost: the tree cannot tell the two apart).
   */
  placeholder?: string;
  /**
   * Set on a node whose DESCENDANTS' rects the tree source has already
   * intersected with this node's own rect (the bug note below): Android only, on every node uiautomator dumps
   * with `scrollable="true"` — a RecyclerView or ScrollView, and a Compose
   * scroller, which dumps as a plain `android.view.View` (role `container`)
   * and is told apart by this attribute alone. uiautomator reports each
   * node's bounds clipped to its scroll container (and the display), so a
   * row half behind a pinned bar reads shorter, with an edge exactly on the
   * container's edge — measured on the SWIFT form, container
   * `[0,242][1080,1978]`, a 143-px row read `{y:242, height:92}` — and
   * nothing in the rect says the rest exists. So a `fully: true` stop flush
   * with such an ancestor is checked before it is reported.
   * docs/bugs/2026-10-09-android-scroll-until-fully-trusts-bounds-clipped-to-scroll-container.md
   *
   * A flag, not a role: mapping a Compose scroller to
   * `scrollable` would change three things this fix does not want to touch —
   * ui-tree/bare-tree.ts counts any non-structural role as content, so a
   * Compose screen whose only node is an empty scroller would stop reading
   * bare (the unsafe direction for `absent:`, verdict.ts); `role:container`
   * and `role:scrollable` selectors written against today's trees would
   * change what they match; and ui-tree/placed.ts's
   * CONTENT_FRAMED_ROLES would start excusing those frames. Absent on iOS:
   * WDA and idb report a node's frame unclipped — a row under the top bar
   * reads at y -48, past the frame (interact/course.ts#beyondFarEdge
   * is built on that) — so there is nothing to mark. Absent too on an
   * Android node that cannot scroll now (`scrollable="false"`: a list whose
   * content fits), whose children are not cut by it.
   *
   * Residuals, stated: a View's
   * accessibility bounds are cut to EVERY ancestor's visible rect, not only
   * a scroller's, and Compose also subtracts what an overlay sibling covers
   * — a row cut by a pinned bar drawn over the list reads cut at the bar's
   * edge, not flush with any marked node, so the flag cannot reveal it (a
   * node whose own descendants still carry the uncut extent is widened to
   * it in the parser — `cutBounds` — and one whose descendants are cut too
   * stays this residual). A RecyclerView with padding and
   * clipToPadding draws a row cut at its padding edge while the row's rect
   * runs on to the view's edge: not flush, not caught either. And a Compose
   * `verticalScroll` in an edge-to-edge window does not cut its rows to it
   * (at a line the status bar's height past it, if at all): the drawn frame
   * cuts them (ui-tree/scroll-clips.ts#Clips.drawnIn),
   * docs/bugs/2026-10-16-lab-android-uiautomator-bounds-past-the-scroll-container-read-as-drawn.md.
   */
  clipsDescendants?: true;
  /**
   * The ONE axis this scroll view scrolls on, when the tree source says it by the node's type alone: Android's class
   * (adapters/android-tree-dialect.ts#AXIS_BY_CLASS — `ScrollView`, `NestedScrollView`, `ListView`, `GridView`
   * vertical; `HorizontalScrollView`, `ViewPager` horizontal; a Compose `verticalScroll` dumps as `ScrollView` and a
   * `horizontalScroll` as `HorizontalScrollView`, while a lazy list or grid, which carries collection info, keeps
   * `android.view.View` and a RecyclerView dumps no orientation — neither says) and WDA's `Table` (vertical:
   * adapters/wda-source.ts). Absent where the type does not say: a WDA `ScrollView` or `CollectionView` — on a tree of
   * unclipped frames its content's extent past its frame may say it instead (ui-tree/scroll-containers.ts#scrollAxis)
   * — and every idb node (its flat list lists no scroll view). Never on a text input (a Compose text field with scroll
   * semantics dumps as a scroll view too). What it is for: a `scroll_until` stroke goes over a scroll view that scrolls
   * on its axis, and its path keeps off a nested one that scrolls only on the other.
   * docs/bugs/2026-10-16-lab-ios-wda-scroll-until-strokes-beside-the-targets-scroll-view.md
   */
  scrollAxis?: ScrollAxis;
  /**
   * The bounds the tree source dumped for this node, when they were CUT
   * short of its own descendants by something drawn over it, and `rect` is
   * widened to their extent (the bug note below): Android only, set by the uiautomator parser
   * (adapters/android-tree-dialect.ts#uncut, #widenUnderCovers).
   * Compose subtracts what an overlay sibling covers from a node's bounds
   * but not from its descendants': mp-native's Account Detail row under its
   * sticky date header (`0,401 1080x79`) dumped as `66,480 948x66` while its
   * own label and button read `66,403 948x143` — and the cut rect, whole in
   * the list and clear of the header, read "fully visible" with 77 of its
   * 143 px under the header. Widened, the row lies under the header drawn
   * after it: the draw order judges it covered there, `scroll_until`
   * strokes it out from under the header, a tap aims at the part that
   * shows (and is refused when that part is under the minimum tap piece),
   * and a rect assert measures the whole row, not the strip that showed.
   * Widened only along y, on one side, to descendants with the node's
   * exact x and width, cut to the nearest clipping ancestor
   * (`clipsDescendants`), and only where something is drawn over the strip
   * gained, as draw order's target column judges it for this node
   * (DrawnOverStrip; what draws is ui-tree/draw-order.ts's `NOT_DRAWN`); a control
   * padded inside its wrapper (`paddedTouchTargets`), a full-bleed child and
   * a child overflowing both edges never widen it either. Residuals,
   * stated: a node cut at BOTH ends (a tall card between a sticky header and
   * a floating tab bar) is not widened and reads whole; and, permanently, a
   * node whose touch target overflows one edge into the NEXT row of its
   * list is widened as if cut — in one dump the next row and a sticky
   * header are the same shape (siblings in the list, listed after the node,
   * drawing on the strip), and only a second read (did it move with the
   * scroll?) could tell them apart, which is `scroll_until`'s to make, not
   * the parser's. Kept so `ui_snapshot` shows what was dumped beside
   * what is judged: "its rect was cut here; something is drawn over the
   * rest". Absent on iOS (WDA and idb report frames unclipped) and on every
   * node the parser left as dumped.
   * docs/bugs/2026-10-09-android-fully-trusts-row-bounds-cut-at-a-sticky-header.md
   */
  cutBounds?: Rect;
  /**
   * The side of its container this node lies wholly PAST, when the tree
   * source dumped its bounds inverted (the bug note below): Android only, set by the uiautomator parser (adapters/
   * android-tree-dialect.ts#nodeBounds). uiautomator cuts a node's bounds to its
   * container, and a node scrolled wholly past it keeps one edge of each —
   * Settings' `Apps` row under the collapsing app bar dumped
   * `[198,297][324,58]`, the list's top and the row's own bottom — which
   * reached every reader as `126x-239`: `ui_snapshot` printed it, the wait
   * called it "0×0", and `scroll_until` read it neither past the far edge
   * nor in the frame. `rect` is clamped to zero size at the container's
   * edge (`y` 297, height 0), so it is never a target, and this says which
   * way it went: `top` — clipped out above its scroll container — and
   * `bottom`, `left`, `right` likewise. A miss's zero-area note says it; a
   * node clipped out past its far edge is beyond it for `scroll_until`; and a
   * descendant clipped out past an edge its ancestor lies flush with is
   * evidence of a cut there. Absent on iOS and on every node dumped the right
   * way round.
   * docs/bugs/2026-10-09-android-inverted-uiautomator-bounds-pass-through-as-negative-heights.md
   */
  clippedOut?: ClippedSide;
  /**
   * Set on the ROOT of a tree its source gives as a FLAT LIST: idb's `describe-all`, every element
   * a child of a synthetic 0×0 root (adapters/ios-tree-source.ts#idbTree)
   * in the list's order — no node has a parent of its own, so nothing in
   * the tree says what a node belongs to. A mark of the source,
   * like `ofKeyboard` and `clipsDescendants`: ui-tree knows no platform,
   * and the shape alone (a rectless root over leaves) would also match a
   * test's or a future source's tree that is not idb's. Absent on WDA and
   * Android trees.
   *
   * THE ROOT MARKS — this, `paddedTouchTargets`, `activeWindowOnly`, `windowAlone`, `unclippedFrames`,
   * `boundsCutAtScreen` and `presentationsJudged` — say what the source's listing means, and are read only through
   * ui-tree/dialect.ts#dialectOf, which names their writers and how to find their readers (`flatList` is its
   * `ancestry` and `topLayerOnly`). The source's mark decides, never the tree's shape.
   */
  flatList?: true;
  /**
   * Set on the ROOT of a tree whose source lists a control's minimum TOUCH
   * TARGET as a wrapper of its own around it: uiautomator's
   * (adapters/android-tree-dialect.ts#parseUiautomatorXml) — Compose pads a control
   * smaller than 48 dp to a 48-dp touch target, and Google Contacts' Cancel
   * reaches the dump as `container 11,88 132x132` → the label node
   * `other 'Cancel' 44,121 66x66`, `button 22,99 110x110` (a 40-dp
   * IconButton at 2.75 px/dp). Read as ui-tree/dialect.ts#TreeDialect.padsTouchTargets.
   * A mark of the source, like `flatList`: ui-tree knows no platform. Absent on WDA and
   * idb trees — no wrapper of that shape was seen there, and an unlabelled
   * button laid with an even margin over a centred text (a card's overlay)
   * stays its cover.
   */
  paddedTouchTargets?: true;
  /**
   * Set on the ROOT of a tree whose source lists the ACTIVE WINDOW ONLY: uiautomator's
   * (adapters/android-tree-dialect.ts#parseUiautomatorXml) — `uiautomator dump` lists the window that has focus, so
   * with a dialog or a bottom sheet up the dump IS that window, and the screen it was opened over is not in the tree at
   * all (measured on the lab app's AlertDialog and ModalBottomSheet,
   * docs/bugs/2026-10-15-lab-android-scroll-until-strokes-the-presented-layer-over-its-target.md). So a target missing
   * from such a tree may lie beneath a presented window rather than be absent, whether or not the parser also marks
   * the root presented (`presentation`). Read as ui-tree/dialect.ts#TreeDialect.activeWindow. A mark of the source,
   * like `flatList`: ui-tree knows no platform. Absent on WDA's trees
   * (every window of the app, the keyboard's too) and idb's flat list (which lists only a presented layer as well —
   * measured on the lab's SwiftUI alert and sheets — but not by window: its parser marks the root presented only when
   * the list holds UIKit's dismiss region, adapters/ios-tree-source.ts #listsPresentedLayer, and an idb miss names no
   * presented layer otherwise, ADR 0018's residual 6).
   */
  activeWindowOnly?: true;
  /**
   * Set on the ROOT of an `activeWindowOnly` tree that the window manager says is the app's screen ALONE: the focused
   * window is the activity's own (TYPE_BASE_APPLICATION), at the root's bounds, and no other window of an app is
   * visible — so a target missing from it is not beneath a window the dump does not show. Set after the read, on a
   * miss only, by ui-tree/window-mark.ts#markByWindow (from `DeviceAdapter.focusedWindow`). Read as
   * ui-tree/dialect.ts#TreeDialect.activeWindow (`screenAlone`). Absent everywhere else.
   */
  windowAlone?: true;
  /**
   * Set on the ROOT of a tree whose source reports every frame UNCLIPPED: WDA's (adapters/wda-source.ts
   * #parseWdaSourceValue). It lists a scroll view's content at its laid-out rect even past the scroll view's frame,
   * where the scroll view draws none of it (UIKit's `UIScrollView` clips to its bounds; so do a table, a collection
   * view and SwiftUI's `ScrollView`) — measured: the at-rest SWIFT form lists `payee_name_input` at `24,801 354x52`,
   * below its `ScrollView 0,0 402x780`, and the capture shows the bare background there. Read as
   * ui-tree/dialect.ts#TreeDialect.framesUnclipped. Not what cuts a node by what scrolls above it: that holds on every
   * tree that lists ancestry. A mark of the
   * source, like `flatList`: ui-tree knows no platform. Absent on Android's trees (uiautomator cuts most nodes' bounds
   * to their scroll container; not all: lab note LE1,
   * docs/bugs/2026-10-16-lab-android-uiautomator-bounds-past-the-scroll-container-read-as-drawn.md) and on idb's flat
   * list (no scroll view listed).
   */
  unclippedFrames?: true;
  /**
   * Set on the ROOT of a tree whose source CUTS a node's bounds AT THE SCREEN'S EDGE (the root's rect) even where the
   * node lies past a scroll view that ends inside the screen: uiautomator's
   * (adapters/android-tree-dialect.ts#parseUiautomatorXml). Measured on the lab app's `carousel-in-list` (API 33): the
   * carousel `[66,380][1014,614]` drawn at 1014, its card C laid at x 586 948 wide (the app's model) is dumped
   * `[586,380][1080,614]` — cut at the screen's 1080, not at its 948 px — so its listed centre 833 lies inside the
   * carousel while its true centre, 1060, lies past it. So where a node's side lies on the screen's edge and its drawn
   * frame's matching side lies inside the screen, how far the node runs past that side is unknown
   * (scroll-clips.ts#DrawnFrame.unknownPast): its visible fraction is an upper bound, and its centre unknown along that
   * axis. A full-width row in a full-width list is not such a node: its scroll view ends at the screen's edge too. Read
   * as ui-tree/dialect.ts#TreeDialect.cutsAtScreen. A mark of the source, like `flatList`: ui-tree knows no platform.
   * Absent on WDA's trees (frames unclipped, `unclippedFrames`) and idb's flat list (no scroll view listed).
   * docs/adr/0021-scroll-until-turns-once-at-a-proven-end.md (its amendment "a side uiautomator cut at the screen's edge")
   */
  boundsCutAtScreen?: true;
  /**
   * Set on a node whose CHILDREN its source lists in READING ORDER — by their frames' tops — and so not as their draw
   * order: iOS's accessibility lists a SwiftUI container's elements so (the bug note below: the lab's in-screen menu
   * row W `51,448`, drawn on top by `zIndex`, is listed BEFORE the row C `51,470` it is drawn over, in idb's flat list
   * and in WDA's one `Other` alike). Set by the idb parser on its flat list's root (adapters/ios-tree-source.ts#
   * markIdbDialect: idb lists in reading order, docs/adr/0015-flat-list-reading-order-break.md) and by the WDA parser on
   * every node whose two or more children are listed by their tops, one row's nodes left to right though a later one
   * starts a few points higher (adapters/wda-source.ts#markWdaDialect). On WDA it is a SORT CHECK, not a fact WDA
   * states: most top-to-bottom layouts pass it, UIKit's (which lists in draw order) included; a run listed out of that order is surely no reading order and keeps its order as draw
   * order (Contacts' new-contact form, tests/fixtures/wda-capture-contacts-new-contact.json: its run lists an image at
   * y 62 after a button at y 319). It answers one question: which of two overlapping nodes of such a run is drawn on
   * top is not told (cover.ts#CoverOrder's `untold`) — two controls, or, in a nested run, a sibling listed before any
   * target that draws there (React Native's covers, lab note LR3) — so those listed before a target cover it when one
   * of them holds its centre. A mark of the source, like `flatList`: ui-tree knows no platform. On Android, set by the
   * uiautomator parser on every node of a classic View whose two or more children are listed in AOSP's LOCATION order
   * (adapters/android-accessibility-order.ts#markLocationSorted: AOSP sorts a ViewGroup's accessibility children by
   * location, not by Z — the lab's rn-banner, every cover listed before the target it is drawn over, lab note LR4),
   * also a sort check, never on the nodes a node provider lists (Compose's), whose order is kept as draw order; and, sorted or
   * not, on every run whose drawing order the dump names (`drawOrderTold`), where which is on top IS told. Printed
   * by `ui_snapshot` with the node.
   * docs/bugs/2026-10-16-lab-ios-swiftui-menu-row-listed-in-reading-order-reads-covered-by-the-row-beneath.md
   */
  readingOrder?: true;
  /**
   * Set beside `readingOrder` on a node whose children are listed by location while the source TELLS the order it draws
   * them in: as listed, or, where the two differ, by each child's `drawnAt`. No order is `untold` there. Android from
   * API 34 on, whose dump names it for classic Views (adapters/android-accessibility-order.ts#markLocationSorted);
   * Compose names none. Printed by `ui_snapshot` with the node.
   */
  drawOrderTold?: true;
  /**
   * Its place, from 0, in the order its parent draws its children, the later over the earlier: on every child of a
   * `drawOrderTold` run listed in another order, on no other node. The draw order's walk (ui-tree/placed.ts#walkOf)
   * takes the children by it. Printed by `ui_snapshot` with the node.
   */
  drawnAt?: number;
  /**
   * Whether the source says the node is VISIBLE: WDA's `isVisible` (adapters/wda-source.ts#toUiNode). Draw order
   * reads it of a childless frame and the sibling target it lies over or in, where the two differ, and of the nodes
   * that may cover the one not visible and so explain its flag (ui-tree/frame-shown.ts): one node's flag
   * alone tells neither what it draws nor where (docs/adr/0019-wda-hidden-subtrees-and-parked-cell-content.md). ABSENT is unknown:
   * a payload without the flags, every other source, a `ui_snapshot` capture — not printed there
   * (mcp/tools.ts#snapshotJson).
   */
  sourceVisible?: boolean;
  /**
   * Whether the source says the node is an ACCESSIBILITY ELEMENT: WDA's `isAccessible` (adapters/wda-source.ts#toUiNode),
   * read of a target beside `sourceVisible`, since React Native lists nothing of such an element's beside it
   * (ui-tree/frame-shown.ts#framesOver), and of a row's link (adapters/wda-source.ts#linkOf). ABSENT, and not
   * printed, as `sourceVisible` is.
   */
  sourceAccessible?: boolean;
  /**
   * Set on a node its source marks an accessibility HEADING — the Header trait (idb's `traits` containing `Header`,
   * adapters/ios-tree-source.ts#idbTree; WDA's `traits` naming `Header`, adapters/wda-source.ts#toUiNode). SwiftUI
   * gives it to a `Section`'s header, and a pinned section header (`LazyVStack(pinnedViews: [.sectionHeaders])`) is
   * listed BEFORE the rows it is drawn over: in a listing given in reading order (`readingOrder`) a heading listed
   * before a target it overlaps is drawn over it (ui-tree/reading-order.ts#readingOrderOf, its `headingsOver`). The
   * trait, not idb's `type` `Heading`: the trimmed mp-native fixtures give that type to nodes whose traits were not
   * recorded. A mark of the source, like `readingOrder`: ui-tree knows no platform. Absent on Android's trees.
   * docs/bugs/2026-10-16-lab-ios-pinned-section-header-is-no-cover-of-the-row-beneath.md
   */
  heading?: true;
  /**
   * On an INPUT (`role` INPUT_ROLE), whether its source marks it a SECURE field — one that masks what it holds:
   * uiautomator's `password` attribute (`"true"`/`"false"` on every node it dumps; read on text inputs only,
   * adapters/android-tree-dialect.ts#normalizeNode), WDA's element type (`SecureTextField` → true,
   * `TextField`/`TextView` → false, adapters/wda-source.ts#toUiNode), and on idb's `TextField`/`TextView` only, its
   * `traits` naming `SecureTextField` or its `subrole` `AXSecureTextField` → true, traits printed naming neither →
   * false (idb types a secure field `TextField` too: the lab's `lab.form-basic.pin`,
   * adapters/ios-tree-source.ts#idbSecure). ABSENT is unknown, never plain: a node of another role, an input whose
   * type names no masking (iOS's `SearchField`), a source or a dump that did not print it. An Android fill's
   * post-focus re-read is skipped for an empty input that says `false` (interact/fill-landing.ts,
   * docs/adr/0028-a-fill-re-reads-after-focus-only-where-focus-can-change-the-count.md), and a field said plain that
   * reads as bullets then fails unless it shows exactly the typed length. A mark of the source, like `heading`:
   * ui-tree knows no platform. Printed by `ui_snapshot` only when `true` (mcp/tools.ts#snapshotJson).
   */
  secure?: boolean;
  /**
   * The character the source shows for each one typed into this secure input, where it is known for the source
   * (adapters/wda-source.ts: `•`, in every typed field recorded, docs/truth/live-records/ios-measure/a192). With it a
   * reading equal to the `placeholder` and not of this character alone is an empty field's
   * (ui-tree/masked-value.ts#placeholderReadingOf). Absent where it is not: Android's Material field, hidden, reads its
   * plain text. idb names no placeholder to compare, so carries none. Not printed by `ui_snapshot`
   * (mcp/tools.ts#snapshotJson).
   */
  maskChar?: string;
  /**
   * Set on every node of a HIDDEN SUBTREE of a WDA tree (adapters/wda-source.ts#hiddenRoots): a node of no structural
   * role (`STRUCTURAL_ROLES`: not WDA's `Other`, `Cell`, `Window`, … — a control, an image, a text, a scroll view, a
   * toolbar) that WDA reports `isVisible="0"` AND `isAccessible="0"`, whose every descendant is `isVisible="0"`, roots
   * one, and the subtree goes as one; a descendant's `isAccessible` is not consulted. Measured on mp-native's SWIFT
   * form pushed over the tab host (tests/fixtures/wda-capture-swift-form-pushed.json): the host's tab bar, which the
   * pushed screen hides, is listed AFTER the form at `69…266,711` (the shown bar is at y 755), each `nav.tab_*` button
   * `0/0` and its icon `Image` `isVisible "0" isAccessible "1"` — so the Image goes with its button. A structural
   * wrapper never roots one: WDA reports the form's `payee_name_input` row `0/0` with an invisible subtree too (it
   * lies below its form's ScrollView, undrawn — the standing's drawn frame, not this flag, judges that).
   *
   * In draw order (ui-tree/draw-order.ts's `hidden` row, in the `target` column only) such a node is no cover of a
   * target unless, on a tree whose source did not judge presented layers (`presentationsJudged`), it is the surface of
   * a screen presented over the target's by shape (ui-tree/presentation.ts#PresentedOver.surface, `inferred`); on a
   * judged tree a marked layer covers through its own cover instead. A TARGET's own flag is not read there (a target
   * under a modal is `isVisible="0"` too). Excused there, a hidden node holding the target's centre is still listed in
   * `Exposure.centreExcused`, as every excused node is, so the dismissal picker still sees it. Selectors, asserts and
   * the stroke box's `drawnOver` column do not read the flag. `ui_snapshot` prints it with the tree's JSON
   * (mcp/tools.ts), so later device trees can be swept for it.
   *
   * On EVERY node of the subtree, not only its root (unlike `ofKeyboard`): `ui_snapshot` with a filter prints the
   * matched nodes without their ancestors, and a filtered tab button must still say it is hidden. Absent, never false,
   * everywhere else — on an idb or Android tree always.
   * docs/adr/0019-wda-hidden-subtrees-and-parked-cell-content.md
   */
  hidden?: true;
  /**
   * Set on a node its source says is NOT ENABLED, as dumped and per node (no inheritance): uiautomator's
   * `enabled="false"` (adapters/android-tree-dialect.ts#normalizeNode), WDA's `isEnabled` "0" or 0
   * (adapters/wda-source.ts#toUiNode), idb's `enabled: false` (adapters/ios-tree-source.ts#idbTree). Any other value —
   * the attribute missing, true, anything else — leaves it absent: absent is enabled OR unknown, never false (fail
   * open). A tap by selector still taps and warns in the MCP reply and the flow's trace (interact/tap.ts#DISABLED_TAP);
   * printed by `ui_snapshot` with the tree's JSON. Selectors, asserts, draw order and the tap's judgement do not read
   * it: a disabled bar still covers. A mark of the source, like `heading`: ui-tree knows no platform.
   * docs/adr/0042-a-node-its-source-marks-not-enabled-is-said-disabled.md
   */
  disabled?: true;
  /**
   * Set on a node its source says a user can click: uiautomator's `clickable="true"`
   * (adapters/android-tree-dialect.ts#normalizeNode), Android only — WDA and idb give no such flag; there a control's
   * role stands in for it (ui-tree/selectors.ts#isInteractive). Absent is not clickable OR unknown. Two readers:
   * ui-tree/bare-tree.ts#isBareTree, where two or more clickable leaves of the app's own ids and of real area, with no
   * spinner, make a screen, labelled or not (ADR 0018's A185 amendment); and interact/stroke-plan.ts#pressLane, where a
   * stroke over the screen box keeps its line off a node that takes a click and holds both its ends, its touch-down on
   * nothing inside that takes the drag first, since such a stroke presses it (ADR 0010's D89 and D90 amendments). Not
   * printed by `ui_snapshot` (mcp/tools.ts#snapshotJson): it says nothing a tap acts on, and would add a line to every
   * clickable node.
   */
  clickable?: true;
  /**
   * Set on a PRESENTED LAYER — a Window's direct child that the tree source itself says is presented over every
   * screen drawn before it (`PresentationKind`), or, under WDA, an in-window backdrop inside one (below) — by the WDA
   * parser (adapters/wda-source.ts#presentedLayers), one mark per layer, and by the uiautomator parser on the root,
   * the one window it dumps (adapters/android-tree-dialect.ts#presentedWindow: `dialog` for a window that floats off
   * the screen's top and left edges both, and `screen` for one whose clickable, labelled scrim lies screen-wide above
   * its sheet; the root also carries `activeWindowOnly`), and by the idb parser on the root of its flat list
   * (adapters/ios-tree-source.ts#listsPresentedLayer: `screen`, the list holding UIKit's dismiss region over the whole
   * screen — the list is then the presented layer alone) and on one element of it (adapters/ios-tree-source.ts
   * #backdropOf: `backdrop`, an unlabelled, id-less, valueless `GenericElement` over the whole screen, not listed first
   * — it covers what the flat list lists AFTER it, ADR 0018's amendment "idb's backdrop"). One writer works after the
   * read: on a miss only, the root of a uiautomator tree its parser left unmarked is marked by the window manager's
   * word on the focused window
   * (ui-tree/window-mark.ts#markByWindow, from `DeviceAdapter.focusedWindow`: a Dialog's or a panel's window at the
   * root's bounds, `screen` when it spans the screen's width, else `dialog`).
   * WDA's marks:
   * - by the TYPE of an element the layer holds ON THE SCREEN (one parked off it, as WDA keeps a dismissed alert,
   *   types nothing): `alert` (WDA's `Alert`), `actionSheet` (a `Sheet`: UIKit's action sheet, its message the label),
   *   `popover` (a `Popover`) — in that precedence, so a layer holding several is the first's (an action sheet
   *   presented in a popover is an action sheet); that element carries `presentationElement`, and names the layer;
   * - by WDA's own visibility flags, `screen`: the first screen-sized layer of its Window with visible content on the
   *   screen, laid after a screen-sized layer carrying content every node of which reads `isVisible="0"` (and every
   *   earlier such layer of that Window reads so too). UIKit's modal presentation hides the presenting screen from
   *   accessibility; WDA reports it whole, invisible — measured on page sheets, SwiftUI half sheets and React Native
   *   transparent modals (iPhone 17, iOS 27). The flags of a whole LAYER beneath and of a visible later one, never one
   *   node's, never a target's own: corroboration, never one flag alone. Only in a payload carrying the flags; a
   *   layer typed is not also `screen`. The keyboard's and the input host's Windows are never searched;
   * - by the same flags, `backdrop`, on an IN-WINDOW BACKDROP (adapters/wda-source.ts#inWindowBackdrops, ADR 0018's
   *   amendment "an in-window backdrop"): not a layer but a childless structural screen-sized node INSIDE one of the
   *   app Window's layers, listed after the screen beneath at its origin and over it by WDA's flags (a SwiftUI menu's
   *   dimmed backdrop in the screen's own container) — only when nothing else of that Window is marked; judged as a
   *   `screen` layer, its remedy worded apart (`PresentationKind`).
   * The source's fact, not a shape draw order infers: a marked layer covers what lies OUTSIDE it and is drawn before
   * it, through the whole screen, whatever the frames around it; its own nodes are not beneath it (a popover's dismiss
   * region, an alert's buttons are reached).
   *
   * What it means: a typed layer's element (`presentationElement`), when its rect has area on the screen (never judged
   * by `hidden`), is that layer's ONE cover through the whole screen; a `screen` layer reaches the whole screen and its
   * own nodes stay covers, each a presented surface (presentation.ts#PresentedOver). The mark goes on as `MarkedLayer`
   * (its kind and label) — to the standing's remedy ("an alert is presented over it ("Exit confirmation")") and to
   * `scroll_until`'s stroke, never the node itself. `ui_snapshot` prints it with the tree's JSON, so later device trees
   * carry it. Absent everywhere else — on an idb tree but on a presented layer's root and its backdrop, on an Android
   * tree but on a presented window's root.
   */
  presentation?: PresentationKind;
  /**
   * Set on the ELEMENT that names a layer marked by type (`presentation` `alert`, `actionSheet` or `popover`): the
   * `Alert`, the `Sheet` or the `Popover` itself — its label is the layer's in the remedy, its rect where the layer
   * is named; the layer's one cover. Meaningful only with `presentation`; printed by `ui_snapshot`.
   */
  presentationElement?: true;
  /**
   * Set on the ROOT of a tree whose source JUDGED presented layers from its own evidence: a WDA payload carrying
   * visibility flags (adapters/wda-source.ts#parseWdaSourceValue) — its presented layers are the ones it marks
   * (`presentation`), so no presented screen is inferred from shape on it.
   * Absent on a tree whose source does not judge every layer (idb; Android, whose parser marks the one
   * window it dumps when that window is presented, but judges no layer inside a window; a flagless WDA payload; a
   * normalized snapshot without it): there a presented screen is still inferred from shape, through that fallback.
   * Read as ui-tree/dialect.ts#TreeDialect.judgesPresentations; printed by `ui_snapshot`.
   */
  presentationsJudged?: true;
}

/**
 * Every node under `root`, pre-order, the root first. The one tree walk. It
 * lives beside UiNode rather than in a verify/ or adapters/ sibling because
 * every layer that walks a tree needs it and none owns it. It yields nodes
 * only: a walk that needs each node's subtree end in the order
 * (ui-tree/draw-order.ts) or what its ancestors hand down
 * (ui-tree/scroll-clips.ts#clipsOf) recurses on its own.
 *
 * Lazy: a node's children are read only once the consumer has had the node
 * and asked for the next, so a consumer that stops early reads nothing past
 * where it stopped, and one that replaces a node's `children` while it holds
 * that node is walked through the new ones. An explicit stack, not a
 * recursive `yield*`: each node is reached in one step rather than through a
 * generator per ancestor, and the walk has no depth limit. The order is the
 * recursive definition's pre-order. What it never sees is a `children` array
 * changed in place after its node was walked past: its children are on the
 * stack by then.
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

/**
 * Is anything drawn over `strip` of `node`? Asked of one tree, `root`, as
 * the tree source read it, for each node it asks about: the uiautomator
 * parser widens a node cut short of its own content only under something
 * drawn over the strip it would gain (android-tree-dialect.ts#parseUiautomatorXml,
 * `UiNode.cutBounds`). What draws is the UI-tree layer's judgement
 * (ui-tree/draw-order.ts#drawnOverStrip), which an adapter may not import;
 * so the parser is handed it, required — the composition root
 * (mcp/registry.ts) and the test helper wire it. Dependency inversion with
 * ONE implementation, not a seam: there is no second judgement to plug in,
 * and a parser-side fallback would be one. The judge sees the rects as
 * dumped, and is discarded before any rect changes.
 */
export type DrawnOverStrip = (root: UiNode) => (node: UiNode, strip: Rect) => boolean;

/**
 * Selector strings resolved against the normalized tree, e.g.
 *   id:login_pin_field | text:"Continue" | role:button label~"Pay.*"
 */
export type Selector = string;

export type Key = 'back' | 'home' | 'enter';

/** See `KeyboardOracle.witness`: confirmed shown / denied / cannot tell. */
export type KeyboardWitness = 'shown' | 'hidden' | 'unknown';

/**
 * What a platform can say about its on-screen (soft) keyboard — see
 * `KeyboardOracle.state`. Three answers, not "a frame or undefined",
 * because the two callers need different things from the missing frame:
 * the tap guard only asks "does it cover my point" (hidden and
 * unknown both mean "tap"), but `dismissKeyboard` must tell "no keyboard —
 * pressing back would NAVIGATE" from "could not tell — press back". One
 * `undefined` would have forced one of them to guess.
 *
 * `frame` is the screen rect the keyboard covers, in the SAME units as uiTree
 * rects (Android: pixels), so a tap point can be tested against it directly.
 */
export type SoftKeyboard =
  | {
      state: 'shown';
      frame: Rect;
      /**
       * Rects the keyboard's WINDOW covers beyond `frame`, the inset band:
       * a floating Gboard on API 33 keeps only a 132-px collapse strip as its
       * IME inset — `frame` — while its panel, mid-screen, is a second rect of
       * the IME window's touchable region. Never set by `KeyboardOracle.state()`
       * (one command, the band only): a reading
       * (`ui-tree/keyboard-cover.ts#readKeyboard`, the one composer of an
       * oracle reading, behind every reader of the keyboard) adds them from
       * `KeyboardOracle.panels(frame)` when the band is up — admitted by the
       * adapter's rules (Android's: adapters/android-wm.ts#panelsBeyond).
       * Absent: none, or not read (the in-tree model, a docked
       * keyboard whose region IS the band, a region that could not be
       * trusted). Every question a reading answers about a point or a rect
       * tests `frame` AND these.
       * docs/bugs/2026-10-05-android-floating-gboard-keyboard.md
       */
      panels?: readonly Rect[];
    }
  | { state: 'hidden' }
  /** The platform did not answer, or answered in a shape the adapter does not recognise. Callers behave as if no answer were given. */
  | { state: 'unknown' };

/**
 * The soft-keyboard oracle: what a platform whose keyboard is a SEPARATE
 * WINDOW — absent from its accessibility tree, hidden by `back` — can tell
 * about it. An optional capability of the adapter (`DeviceAdapter.keyboard`),
 * not two methods every adapter must stub: exactly one platform
 * answers (Android), and an adapter without the oracle is one whose keyboard,
 * if any, is part of the tree — on iOS its keys are nodes, and the
 * covered-target problem has a different shape: the tree that resolved
 * the target is read for a `KEYBOARD_ROLE` node (the WDA source emits one
 * per on-screen keyboard), a covered tap point is REFUSED unless the config
 * names a dismissal to tap first (`app.ios.keyboardDismiss`, a neutral
 * element or the accessory toolbar's button —
 * interact/keyboard.ts#KeyboardDismissal), and no KEY is pressed — there is
 * no non-submitting key to press (the bug note's "Fix (stage A)" and "Fix
 * (stage B)").
 * docs/bugs/2026-10-05-ios-tap-lands-on-soft-keyboard.md
 *
 * Two kinds of keyboard, one fact with two halves — stated in full here,
 * beside the capability (ARCHITECTURE.md's vocabulary names them the window
 * model and the in-tree model). Providing an
 * oracle asserts the WINDOW model: the keyboard it describes is a separate
 * window that `back` hides, and interact/keyboard-window.ts — the model an
 * adapter with the oracle gets (interact/keyboard.ts#keyboardModel chooses,
 * once), the one owner of what to DO about the answers — presses that
 * `back` only through such an adapter, witness-vetoed. Its absence asserts the IN-TREE model (iOS: the keys are
 * nodes): nothing to observe, no `back` to press, and the dismissal after a
 * fill is one tap on a configured element when the tree shows a keyboard
 * band, and NOTHING otherwise — not `enter`, pressed blind, which was
 * measured to SUBMIT the form from the field (K5d in the bug note) — so a
 * NEW adapter that ships without an oracle gets a dismissal that presses nothing unless its
 * tree source marks the band and the config names an element; a platform
 * whose keyboard is a window `back` hides adds the oracle rather than a
 * platform branch in interact/. Not a dismiss-key property on the adapter:
 * the guard's `back` must stay bound to the window
 * model, or an oracle whose key were the in-tree one would submit forms
 * under a covering keyboard, and "back was pressed (it may have
 * navigated)" would be false.
 *
 * Its methods NEVER throw and never guess: a command that fails, times out or
 * prints something unrecognised is `unknown` (for `panels`, none), and callers behave as if no
 * answer were given. None is memoized (unlike `viewport`): the answer
 * changes with every focus, and the registry keeps one adapter for a whole
 * session — a cached `hidden` would veto every later dismissal.
 */
export interface KeyboardOracle {
  /**
   * Is a soft keyboard on screen, and which rect does it cover?
   *
   * Platform knowledge, hence behind the adapter: on Android the keyboard is a
   * separate window that is NOT in the uiautomator tree, so a node under it
   * resolves, settles and reports a rect like any other — and a tap at its
   * centre presses a keyboard key (measured on the finportal login: the
   * submit button at (249,1466) under an IME frame starting at y=1285; one
   * stray character went into the password field, nothing was submitted, the
   * tap was reported done). What to DO about it is interact/keyboard-window.ts's
   * policy; this method only answers.
   */
  state(): Promise<SoftKeyboard>;
  /**
   * An INDEPENDENT second opinion on "is a soft keyboard shown" — no frame,
   * a different source than `state()`. It exists because the
   * first answer can be stale: measured on Android 13, right after
   * a tap that navigated away the window state still read "shown" with the
   * full frame for a few seconds, while the input method itself already said
   * it was not. It is asked (a reading's `over`, once the frame covers the
   * tap point) immediately before interact/keyboard-window.ts presses
   * `back` for keyboard reasons — never on an ordinary tap. Also in two
   * places that press nothing: where `state()` read HIDDEN and
   * the caller has no tap point — the post-fill dismissal, and
   * `scroll_until` on a failed or `fully: true` stop (a reading's
   * `unlocated`, the `unlocated` row: window hidden, input method shown,
   * only reported) — and in `scroll_until` before a `shown` band may change
   * its judgement or its stroke (a reading's `corroborated`, the same veto;
   * at most once a round, on every round a band matters — the answer is
   * never kept). It is asked at most once per reading
   * (ui-tree/keyboard-cover.ts#readKeyboard), which relies on the
   * never-throws contract above and has no catch — and not at all by a
   * reading whose `panels` answer already carried the input method's word
   * (`KeyboardPanels.witness`): the over and the scroll round above then
   * take that call's word, read one call earlier (ADR 0027's A169
   * amendment has the measurement).
   *
   * A method of its own rather than an option on `state()`: the caller needs
   * it at a different moment (after the frame has been tested against the
   * tap point), and one call that sometimes runs two commands would hide the
   * cost the policy is pinned to.
   */
  witness(): Promise<KeyboardWitness>;
  /**
   * The rects the keyboard's WINDOW covers beyond `band` — `state()`'s
   * shown frame — admitted by the platform's own rules (the floating-Gboard
   * device check, the bug note on `SoftKeyboard.panels`). Platform
   * knowledge, hence behind the adapter, as `state()`'s: on Android the
   * keyboard window's touchable region read with the input method's word in
   * ONE call, and what of it counts — only with the input method saying
   * shown in that call, only a region that holds the band exactly, only
   * rects that fit the band's screen, never the band itself — is
   * `adapters/android-wm.ts#panelsBeyond`'s; a refusal is said once on
   * stderr by the adapter. Asked only after `state()` read `shown`, and only
   * for a question about area (the region alone was measured non-empty
   * while hidden and stale after a rotation, so it is never evidence on its
   * own). A method of its own, not part of `state()`, for the reason
   * `witness` gives: one call that sometimes runs two commands would hide
   * the cost. Never throws: a failed call is `{ panels: [], whole: true }` —
   * nothing learned, nothing refused.
   */
  panels(band: Rect): Promise<KeyboardPanels>;
}

/** What `KeyboardOracle.panels` admitted beside a shown band. */
export interface KeyboardPanels {
  /** The rects covered beyond the band; [] for none (docked, refused, unreadable, a failed call). Never the band itself. */
  panels: readonly Rect[];
  /**
   * True when nothing of the region was refused. With panels, false means a rect was dropped, which may lie in the
   * strip below them, so the reading opens no gap (ui-tree/keyboard-cover.ts#panelGap, ADR 0027).
   */
  whole: boolean;
  /**
   * The input method's own word read IN THE SAME CALL as the region, when the platform reads it there (Android's
   * `mInputShown`, android-wm.ts#TOUCHABLE_COMMAND) — `witness()`'s answer of a moment just after `state()`. A
   * reading takes it as its witness when it says `shown` or `hidden` and asks `witness()` only when it is absent or
   * `unknown` (ui-tree/keyboard-cover.ts#readKeyboard, ADR 0027's A169 amendment).
   */
  witness?: KeyboardWitness;
}

/**
 * Android-only intent parameters for `am start` — how a flow exercises entry
 * points other than the launcher (share sheet, custom actions). String extras
 * only: they cover the share/deep-entry cases; typed extras can come later.
 */
export interface LaunchIntent {
  action?: string; // e.g. android.intent.action.SEND
  data?: string; // intent data URI
  mimeType?: string;
  categories?: string[];
  extras?: Record<string, string>; // --es key value
}

export interface LaunchOptions {
  clearState?: boolean;
  /**
   * Android-only: exact activity to start (`.MainActivity`, fully-qualified,
   * or full `pkg/Activity` component). Without it launch falls back to
   * `monkey -c LAUNCHER`, which picks ARBITRARILY among a package's launcher
   * activities — debug builds bundling LeakCanary have two, so monkey may
   * open LeakCanary instead of the app. iOS rejects it (single entry point).
   */
  activity?: string;
  /**
   * Android-only, see LaunchIntent. With `activity` it is sent to that
   * component; without, it is scoped to the app's package (`am start -p`)
   * and Android resolves the activity — a launch nothing in the package
   * handles throws. iOS rejects it — use openDeepLink.
   */
  intent?: LaunchIntent;
}

/**
 * What holds the app after a launch or a deep link: one closed answer, the same type on both verbs (A10; ADR 0041's and
 * ADR 0032's A10 amendments). The adapters decide the facts, per platform; the words about them are one module's,
 * above the adapters (interact/app-holder-text.ts#appHolderText).
 * - `none`: no holder named and nothing to say: the app seen forward, or nothing was asked of a link that expects no
 *   app, or a read that failed open (Android's focus read). Not a promise the app is in front: `Launched`/`Opened` alone.
 * - `alert`: iOS's system alert holds it (D54, D56): found by the foreground wait (adapters/ios-foreground.ts).
 * - `chooser`: Android's chooser holds it (D55, D55b): the focus read after the start, and its sheet when read (D55c).
 * - `unknown`: nothing is known to hold it, and iOS's foreground wait did not confirm `app` (D48, D49a): `wait` says how
 *   it ended: it read another app to the bound (`saw`), it could not tell (`unchecked`), or WebDriverAgent is not up and
 *   nothing was asked (`not-asked`). `detail` is a sentence from the adapter: the wait's account (the bound, the label
 *   or bundle read, the names asked, each source's lag) and its advice about re-reading it. Nothing above the adapters
 *   decides on those. What may hold the app (iOS's "Open in …?") is the words module's, not in `detail`. One clause names
 *   it, as a description of what was read: WDA's "SpringBoard (the home screen, the launch animation or a system alert)".
 *   `springBoardTree`: the tree read to the bound was SpringBoard's (idb's; WDA names an active app, not a tree).
 *   `readAdvice`: an `unchecked` wait stopped by a failed tree read, whose first line `detail` quotes — the read
 *   error's later lines (ui-tree/miss.ts#unreadAdvice), carried as data for the reply to say once on its
 *   `↳ read error` line (A203), never parsed back out of `detail`.
 *
 * A launch never FAILS for what holds it: the app was launched, the answer is about the next read. A link's holder
 * replaces the reply's "Opened" headline (mcp/tool-text.ts#deepLinkText); a launch's is a `⚠` line under "Launched"
 * (flow/launch.ts#launchApp).
 */
export type AppHolder =
  | { holder: 'none' }
  | { holder: 'alert'; alert: LinkAlert }
  | { holder: 'chooser'; chooser: LinkChooser }
  | { holder: 'unknown'; wait: 'saw'; app: string; detail: string; springBoardTree?: true }
  | { holder: 'unknown'; wait: 'unchecked'; app: string; detail: string; readAdvice?: string }
  | { holder: 'unknown'; wait: 'not-asked'; app: string };

/**
 * The bound of iOS's foreground wait (adapters/ios-foreground.ts), the wait whose end `unknown`'s `saw` and
 * `unchecked` report: a launch or a link waits at most this long for the tree source to name the app. Three seconds:
 * the measured app-switch window was the first two reads (about a second) and, once, over 2 s; a cold launch's
 * SpringBoard tree lasted ~2 s after `launch_app` returned. The once-over-2 s case can outlast it — the note is then
 * the honest outcome, rather than a longer wait that every never-matching launch (a localized name) would pay.
 *
 * It also bounds how long SpringBoard's tree is read again before the read fails
 * (adapters/wda-tree-source.ts#WdaTreeSource, ADR 0046's A237 amendment).
 *
 * Here, not in ios-foreground.ts: the launch_app and open_deep_link descriptions quote it
 * (mcp/tools.ts#FOREGROUND_BUDGET), and mcp/ imports no platform module outside its composition root (mcp/registry.ts;
 * tests/architecture/layering.test.ts). The interface module is the one both may read.
 */
export const FOREGROUND_WAIT_MS = 3_000;

/**
 * How long WebDriverAgent is given to answer /status once started (wda.ts's ready timeout; post-build, the first app
 * install on the simulator dominates it) — the bound of a launch's start too. Here, as FOREGROUND_WAIT_MS, because
 * launch_app's description quotes it (mcp/tools.ts) and mcp/ imports no platform module.
 */
export const WDA_READY_TIMEOUT_MS = 60_000;

/**
 * Android's chooser a link or a `-p` launch waits behind (D55, D55b, adapters/android-chooser.ts): its component as the
 * window manager names it (`android/com.android.internal.app.ResolverActivity`), and `sheet`: what its tree shows, read
 * once the component named it (android-chooser.ts#chooserSheet; ADR 0041's D55c amendment). No `sheet` when the dump
 * failed or was not the measured layout: the reply is then D55's, by the component alone.
 */
export interface LinkChooser {
  component: string;
  sheet?: ChooserSheet;
}

/**
 * The chooser's fresh layout as its tree lists it (D55c, adapters/android-chooser.ts#chooserSheet), found by resource
 * id, every label verbatim: its `title` when it has one ("Open with"), each row of `resolver_list` (`text1` its label,
 * `text2` its `detail` when Android tells two targets of one app apart) at the ROW's centre — the ListView takes the
 * touch, measured on row 2 (batch-11) — and the "Just once" (`once`) and "Always" (`always`) buttons, each `disabled`
 * when the tree marks it so (D66: both, until a row is selected).
 */
export interface ChooserSheet {
  title?: string;
  apps: ChooserApp[];
  once: ChooserButton;
  always: ChooserButton;
}

/** One row of the chooser's list (ChooserSheet): its `text1` label, its `text2` as `detail` when it has one, the row's centre. */
export interface ChooserApp {
  label: string;
  detail?: string;
  centre: Point;
}

/** One of the chooser's two buttons (ChooserSheet): its label verbatim, its centre, and whether the tree marks it disabled. */
export interface ChooserButton {
  label: string;
  centre: Point;
  disabled: boolean;
}

/**
 * A system alert as a tree source lists it (D54, adapters/ios-system-alert.ts): its title and its buttons, each label
 * verbatim (localised, never judged by its words) with its centre — where a tap answers it.
 */
export interface SystemAlert {
  title: string;
  buttons: readonly { label: string; centre: Point }[];
}

/**
 * The alert that holds a link or a launch (D54, D56): `asksForApp` — its title contains one of the app's names the wait
 * held, so a link's reply may say iOS asks to open it there; otherwise it calls it a system alert, and no more. A
 * launch's wait may have asked no names (a WDA launch), and its text never reads this: on a launch it is computed and
 * unused.
 */
export interface LinkAlert extends SystemAlert {
  asksForApp: boolean;
}

/**
 * What a deep link is opened with (D49a). `appId`: the project's app (averi.yaml's `app.ios.bundleId` — open_deep_link
 * passes it on iOS). On iOS, when the link's scheme is one that app declares (its Info.plist's CFBundleURLTypes), the
 * link is expected to bring it forward, and openDeepLink waits for that as a launch does (adapters/ios-foreground.ts);
 * without it, or for any other link, nothing is expected and nothing is read. Android ignores it.
 */
export interface DeepLinkOptions {
  appId?: string;
}

/**
 * When typed text has reached the focused field:
 * - `on-return`: all of it has when `typeText` returns, so what a field still
 *   lacks after the read-back's poll was DROPPED, not delayed. iOS (`idb ui
 *   text`, HID events): measured 2026-10-19 on the React Native lab field —
 *   45 typings that kept a prefix had their tail typed again 1.5 s later, and
 *   none read a character twice (a late arrival would have).
 * - `may-arrive-late`: keystrokes may still be queued when the call returns —
 *   Android's IME, Compose's async state (3 of 11 characters landed at first,
 *   2026-08-05) — so a short reading proves no drop, and typing its "tail"
 *   again could double it.
 */
export type TypingDelivery = 'on-return' | 'may-arrive-late';

/**
 * What the window manager says of the focused window, as the uiautomator dump's root is matched to it
 * (ui-tree/window-mark.ts#markByWindow): `stacked` — a window presented over the app's screen (a Dialog's, a popup's:
 * TYPE_APPLICATION or a panel, never the activity's own), its frame on the screen and the screen's size; `screenAlone`
 * — the activity's own window (TYPE_BASE_APPLICATION) with no other window of an app visible, its frame; `unknown` —
 * the call failed, timed out or said neither (a system window has focus, an app window shows beside the activity's).
 */
export type FocusedWindow =
  | { readonly of: 'stacked'; readonly frame: Rect; readonly screen: { readonly width: number; readonly height: number } }
  | { readonly of: 'screenAlone'; readonly frame: Rect }
  | { readonly of: 'unknown' };

/**
 * A UI tree read failure that no wait cures (D21) — what `uiTree()` throws when the device's own state makes every
 * later read fail the same way until something outside averi's reach is done to it (the error says what). Every other
 * read error is a poll miss (ui-tree/read-tree.ts#readTreeOrMiss: a device still launching, a tree momentarily
 * unproducible), and the loops that wait on a tree read past it until their deadline. This one they do not — the read
 * seam throws it (docs/adr/0036-a-read-failure-no-wait-cures-is-thrown-by-the-read-seam.md) — and the flow engine's
 * ladder neither escalates past it nor re-runs rungs on it (flow/engine.ts#isTerminal), because a re-read, a relaunch
 * or a re-run reach flow cannot end it, and polling it to a deadline only spends the budget (D20's device run: a
 * `scroll_until` made 133 failing reads over 90 s and then said so). A base class here, beside the adapter contract, so
 * the read loops ask "does this heal?" without knowing which platform said no.
 */
export class PersistentReadError extends Error {}

/**
 * A tree source's fallback from the backend it was configured for (DeviceAdapter.fallback, IosTreeSource.fallback): iOS
 * `treeSource: auto` reading through idb (A41a). `note` is the line every claiming reply carries.
 */
export interface TreeSourceFallback {
  readonly note: string;
}

/**
 * averi's last press on a device (DeviceAdapter.lastPress): when it ended (util/clock.ts#monotonicNow), where — absent for
 * the enter key —, and the tree it was made on: absent when none had been read just before it, or averi acted since.
 */
export interface LastPress {
  readonly endedAt: number;
  readonly at?: Point;
  readonly on?: UiNode | undefined;
}

export interface DeviceAdapter {
  readonly platform: Platform;
  /** Reinstall triggers the app's login requirement — intentional. */
  install(appPath: string): Promise<void>;
  /**
   * Returns when the platform has started the app — on iOS not before the
   * tree source names the launched app (idb: the tree's Application; WDA,
   * once up: its active app), or a bounded wait says it did not (AppHolder's
   * `unknown`; adapters/ios-foreground.ts). Android returns at once: the
   * stale-tree window after a switch is unmeasured there.
   */
  launch(bundleId: string, opts?: LaunchOptions): Promise<AppHolder>;
  terminate(bundleId: string): Promise<void>;
  /**
   * Throws when the platform says nothing was opened — on Android an
   * `am start` refusal (no app's intent filter matches the url, or the
   * activity refused it; android-start.ts). Returns what holds the app, as a
   * launch does (AppHolder): on iOS, a link to a scheme of `opts.appId`'s app
   * returns once the tree source names that app, or with a holder or `unknown`
   * when a bounded wait did not see it (iOS may be asking "Open in …?" — D49a,
   * D54, adapters/ios-foreground.ts); on Android the chooser, when the focus
   * read names it (D55); every other link says nothing.
   */
  openDeepLink(url: string, opts?: DeepLinkOptions): Promise<AppHolder>;

  /**
   * PNG bytes — the device's own, or on Android (D19) a PNG encoded on the host
   * from `capture()`'s raw frame (adapters/png-encode.ts). Throws rather than
   * returning anything else: a capture command that exits 0 with no bytes, or
   * with text (`Killed` on a dying emulator), is a transport error naming the
   * device and command — screenshot-bytes.ts. verify/shot.ts#captureShot keeps
   * a floor under it (an empty buffer equals an empty buffer, which the
   * stability wait would read as settled).
   *
   * ONE SOURCE (this and `capture()`; the decision:
   * docs/adr/0032-a-persistent-idb-helper-runs-the-cli-in-process.md): every
   * frame of one adapter comes from one capture source with one deterministic
   * encoding, so the same still screen gives the same frame on every call —
   * byte-identical PNG bytes, identical raw pixels — because
   * verify/shot.ts#Shot.equals compares frames exactly to decide "settled".
   * An adapter therefore must not fall back to a second capture tool
   * mid-session: two tools can draw one screen differently, and a pair of
   * frames from each reads a still screen as moving (iOS:
   * ios.ts#IosAdapter.screenshot). Android's raw-or-`-p` per call
   * (`capture()`) is still one source: `screencap` reading one framebuffer,
   * raw or encoded on the device — `Shot.equals` compares that mixed pair by
   * its decoded pixels.
   */
  screenshot(): Promise<Buffer>;
  /**
   * The screen as pixels, for a caller that compares or measures them and hands no PNG on — D19
   * (docs/adr/0035-android-captures-raw-pixels.md). Optional: an adapter without it is captured with `screenshot()`
   * and decoded (verify/shot.ts). Android's: `screencap 2>/dev/null | gzip -1`, the raw frame
   * (adapters/screenshot-bytes.ts#screencapRaw), or — on a device the raw path refuses — `screencap -p`'s PNG, as it
   * is. `screenshot()` is then this capture, encoded on the host when it is pixels. Throws as `screenshot()` does: a
   * capture is a frame or a transport error. It keeps the one-source rule written on `screenshot()`
   * (types.ts#DeviceAdapter.screenshot).
   */
  capture?(): Promise<ScreenCapture>;
  /**
   * `settle`: a one-shot caller (an MCP tool, not a poller) may ask for one
   * bounded retry when the device answers "no window yet" right after a launch,
   * or (Android) with a dump cut short (android.ts#AndroidAdapter.uiTree).
   * Pollers leave it off — their interval already is the retry.
   *
   * `unhurried`: a read before an app's data may be wiped (flow/wipes-ahead.ts) takes the time it takes with no faster
   * source beside it, since a wipe that comes sooner may cut off what the app is still writing (ADR 0033). Android:
   * `uiautomator dump` itself (ADR 0050). An adapter with one source ignores it.
   *
   * A failed read throws; the read loops above treat that as a miss and read
   * again (ui-tree/read-tree.ts#readTreeOrMiss) — except a
   * PersistentReadError (above, D21: a failure no wait cures, idb's wedged
   * accessibility service), on which every read loop stops at once, and which
   * the flow engine treats as terminal — a flow's `assert:` step included.
   * The one place it becomes a value is an assert whose caller asked for that
   * (VerifierOptions.persistentRead: 'fail'): a failing result with its
   * message. An adapter throws one only for a state that a re-read, a
   * relaunch or a re-run reach flow cannot end.
   */
  uiTree(opts?: { settle?: boolean; unhurried?: boolean }): Promise<UiNode>;

  /**
   * Visible screen size in the SAME units as uiTree rects (Android: pixels,
   * iOS: points) — the reference frame for viewport-visibility checks, and the
   * only measurement of the screen that does not come from the tree, which is
   * what the png scale is derived from (verify/scale.ts). Those units are
   * load-bearing: verify/ divides png pixels by this width, so a platform that
   * started reporting the other unit would move every crop.
   *
   * MEMOIZED per adapter — a SUCCESSFUL read; the panel rarely changes
   * under a session — and that is part of the contract, not a detail: the
   * layers above read it freely instead of caching it themselves. An adapter
   * that re-read the device on every call would make every pixel assert poll
   * pay a shell-out.
   *
   * Two exceptions. A FAILED read is not kept: one transient `idb describe`
   * or `wm size` failure must not take the witness away for the life of the
   * server; the next call asks again (concurrent callers still share one
   * read in flight).
   * And `{ fresh: true }` reads the device again and replaces the memo: the
   * screen DOES change under a session — a fold or unfold, `wm size` — and
   * the window-width check (verify/capture.ts#ScreenWitness.judge) re-reads once
   * before refusing a window as wider than the screen, instead of refusing
   * until the server restarts.
   */
  viewport(opts?: { fresh?: boolean }): Promise<DeviceScreen>;

  tap(x: number, y: number): Promise<void>;
  longPress(x: number, y: number, durationMs?: number): Promise<void>;
  swipe(from: Point, to: Point, durationMs?: number): Promise<void>;
  /**
   * Type `text` into whatever is focused. An EMPTY string types nothing and
   * does not fail: it is what a `fill` with `value: ""` hands over (a clear
   * alone, or a focus without typing — interact/fill.ts skips the read-back
   * for it), and the `type` step and the type_text tool pass their text
   * through unexamined. Both adapters return before any device command:
   * iOS before calling idb, which refuses `ui text ''` (else the step
   * throws idb's bare error after the focus tap, and after the clear);
   * Android before its per-character loop, whose composing-commit nudge (two
   * DPAD key events and a sleep) would otherwise go out for nothing.
   * docs/bugs/2026-10-07-ios-fill-empty-value-fails-in-idb.md
   */
  typeText(text: string): Promise<void>;
  /**
   * Clear up to `count` characters on EACH side of the cursor in the focused
   * field (backspaces then forward-deletes). Position-independent: a tap may
   * leave the cursor anywhere in the text, and neither platform offers a
   * reliable move-to-end (measured: iOS taps land the cursor at
   * the glyph, Android MOVE_END left one char behind on the amount field).
   */
  clearText(count: number): Promise<void>;
  pressKey(key: Key): Promise<void>;
  /**
   * The soft-keyboard oracle (see `KeyboardOracle`) — present on a platform
   * whose keyboard is a separate window that `back` hides (Android), absent
   * where it is part of the tree (iOS). Absent means: no device is queried,
   * the tap guard reads the keyboard from the tree that resolved the target
   * (`KEYBOARD_ROLE`; a covered point is hidden first by a configured
   * dismissal tap or refused, nothing is pressed), and the post-fill
   * dismissal taps a configured element when the tree shows a band, else
   * nothing (never a blind `enter`, which submitted).
   */
  readonly keyboard?: KeyboardOracle;
  /**
   * The in-tree model's sentence: why THIS adapter cannot
   * hide a soft keyboard that covers a target, and what was measured to work
   * instead — phrased for the adapter's configuration, which may change what
   * works (`IosAdapter` says it per tree source: under WDA the guard taps the
   * configured `app.ios.keyboardDismiss`, under idb no guard acts and the
   * user taps it). Set only by an adapter WITHOUT the oracle,
   * quoted verbatim — in parentheses, after "this adapter cannot hide it on
   * its own" (`ui-tree/soft-keyboard.ts#cannotHide`, the one phrase: the
   * advice is what DOES work) — by the refusals above this layer, which own
   * the generic halves of their sentences and no platform fact. The adapter
   * owns it because its facts are the platform's — which key submits, which
   * endpoint fails, which config key names the measured dismissal — and the
   * layers above are platform-agnostic (ARCHITECTURE.md §2). Absent, the
   * refusal says only that the adapter cannot hide it on its own.
   */
  readonly keyboardAdvice?: string;
  /**
   * How fast a finger may move — in screens per second, the screen's LONG
   * side — for a stroke to DRAG this platform's scroll views about its own
   * length rather than fling them on. Set by Android only: the fling is the
   * platform's scroll physics, so the adapter's fact (the scroll is
   * platform-agnostic, save ARCHITECTURE.md §2's one exception, the pace).
   *
   * Two jobs: `scroll_until` sizes each stroke's duration from it
   * (interact/swipe.ts#dragMs), and its mere presence switches the scroll's
   * motion reading to drag rules (interact/scroll.ts `rules.strokes`;
   * interact/motion-ledger.ts#StrokePhysics). Absent, the adapter's own
   * default duration is used — except for a stroke whose plan carries its
   * own: a feeler (interact/stroke-plan.ts#FEELER) or a paced stroke
   * (#PACED), keyed on the TREE's mark (ui-tree/dialect.ts#TreeDialect.topLayerOnly,
   * idb's flat list), not on the adapter.
   *
   * Why iOS leaves it unset: the second job — its strokes are read as flings
   * under WDA and idb alike, and a `dragSpeed` would switch both to drag
   * rules. Not for want of telling the sources apart: `IosAdapter` holds its
   * `treeSource` and branches on its kind. The rest: adapters/ios.ts#swipe.
   * docs/bugs/2026-10-09-scroll-until-fling-skips-target-in-lazy-list.md
   */
  readonly dragSpeed?: number;
  /**
   * The tree read waits for the screen at rest: `uiTree` returns a snapshot taken only once the app has been quiet,
   * so the read after a stroke shows where the stroke left the content, not a frame of it still moving. `scroll_until`
   * then takes that read as the settled one (interact/scroll-rounds.ts#RoundRules.readSettles, ADR 0021 decision 7):
   * a stop judged on it is reported at once, with no confirming read, and no settle pause is spent between the stroke
   * and the read (interact/scroll.ts). A settle needs no floor under its pause after such a read
   * (ui-tree/read-tree.ts#PollOptions.floorByRead; `snapshotEndsRead` has the exception). A platform fact, so the adapter's — which tree
   * source waits and how long the platform's strokes carry on are the platform's; the scroll is platform-agnostic.
   *
   * Set by Android only: `uiautomator dump` and averi's reader in its place (ADR 0050) snapshot only once the app has
   * been quiet, and its strokes are drags (`dragSpeed`) — the source, the measurements and the residual are
   * adapters/android.ts#treeReadSettles's and ADR 0021 decision 7's. Absent on iOS: neither WDA's /source nor idb's
   * describe-all waits (SETTLE_CONFIRM_READS has the fling a WDA read caught). A tree source that snapshots at once — a
   * persistent accessibility service answering from its cache — must not set it, whatever the platform: the read
   * after its stroke is any frame of the motion. Android's reader is persistent too and may: it waits out the same
   * second, counted from the end of averi's last action at the earliest, and clears its cache.
   */
  readonly treeReadSettles?: true;
  /**
   * The cadence, in ms, at which two reads of this adapter's tree may prove an element holds still: the pollMs the
   * settle (interact/resolve.ts#resolveSettled, "the same rect on two consecutive reads") runs at when its caller
   * pins none (resolve.ts#settleCadence). It claims that two SNAPSHOTS about this far apart — reads starting this far
   * apart, the pause being ui-tree/read-tree.ts#pauseAfterRead — do not show a moving element at one rect, on this
   * source's motions. Absent: DEFAULT_POLL_MS (500).
   *
   * A measurement, never a judgement (docs/adr/0040-the-settle-cadence-is-the-tree-sources.md): a value is set only
   * from a measured run of that source (back-to-back reads through real motions, the settle replayed at each
   * cadence). The fact is the tree SOURCE's — where in a read its snapshot falls — so IosAdapter forwards its source's
   * (ios-tree-source.ts#IosTreeSource.settleCadenceMs): idb's describe-all, 300 (IDB_SETTLE_CADENCE_MS); WDA's
   * /source, 300 (wda-tree-source.ts#WDA_SETTLE_CADENCE_MS). Android sets none: nothing was
   * measured below the default, which its settle pauses whole after a read whose snapshot is its end
   * (`snapshotEndsRead`).
   */
  readonly settleCadenceMs?: number;
  /**
   * Whether the read that gave `tree` took its snapshot at its END, having waited for the screen at rest: Android's
   * reader (ADR 0050). The next one on a quiet screen then answers at once, so what compares two reads has to keep them
   * apart itself (ui-tree/read-tree.ts#PollOptions.floorByRead, interact/resolve.ts#resolveSettled). Asked of the very
   * object `uiTree` returned. Absent, and false of a `uiautomator dump`: the read's own length lies between two snapshots.
   */
  snapshotEndsRead?(tree: UiNode): boolean;
  /**
   * averi's last press on this device, by whichever way it was sent (a tap, a long press, the enter key; a flow's, a
   * tool's, at a selector or at coordinates), until the app is terminated, installed or its data cleared. What it is for:
   * interact/resolve.ts#PRESS_ANSWER_MS. No device call. Absent: the next press is not held (iOS).
   */
  lastPress?(): LastPress | undefined;
  /**
   * When text sent by `typeText` has reached the focused field
   * (`TypingDelivery`) — the platform fact the fill's retype of a dropped
   * tail asks (interact/fill-type.ts, docs/adr/0023-fill-types-a-dropped-
   * tail-again.md). Absent: `may-arrive-late`, the retype never sent.
   */
  readonly typingDelivery?: TypingDelivery;
  /**
   * The characters `typeText` can type (adapters/typeable.ts#Typeable, docs/adr/0037-a-value-the-adapter-cannot-type-
   * is-refused-before-any-device-call.md) — the platform's fact, so the adapter's, and REQUIRED: an adapter that does
   * not say what it types cannot be written. interact/type-text.ts#assertTypeable refuses a value holding any other
   * character before any device call (no tap, no clear, nothing typed). Data, not a method (typeable.ts says why).
   */
  readonly typeable: Typeable;
  /**
   * Set when this adapter's tree source fell back from the backend it was configured for — only an iOS adapter under
   * `treeSource: auto` whose WebDriverAgent did not come up, so its tree is idb's, which lists no presented layer or
   * scroll clip (A41a, docs/adr/0046-the-ios-tree-source-is-webdriveragent-when-it-comes-up.md); undefined, the common
   * case, otherwise. The fact and its words in one: `note` is the line every reply claiming what it read through this
   * adapter's tree carries (the tools print it as `⚠ <note>`, run/claims.ts#claimed), and a select_device of the
   * simulator drops an adapter that has one (mcp/registry.ts#select). Read after the call, whose first read made the
   * choice.
   */
  readonly fallback?: TreeSourceFallback;
  /**
   * What a fill tells the adapter after a REPAIRED drop (interact/fill-type.ts, docs/adr/0023-fill-types-a-dropped-
   * tail-again.md, its D24 amendment): the field kept a strict prefix of a typing whose delivery is `on-return`, the
   * tail was typed again, and the typing then LANDED whole — the app in front drops the end of a burst. Never for a
   * capped or trimming field (its retype moves nothing and the fill fails), nor for a fill still short after its
   * retypes. The adapter may change how it types into that app from then on; what it does is its platform's fact
   * (iOS: the first key alone, a wait of adapters/ios.ts#FIRST_KEY_ALONE_MS, then the rest). No device call. Absent
   * (Android): nothing is learned, the typing unchanged.
   */
  noteDroppedTail?(): void;

  /**
   * The window manager's word on the window that has focus (`FocusedWindow`) — present where the tree lists the active
   * window only and the window manager types it (Android: adapters/android.ts#focusedWindow, one adb call), absent
   * where the tree lists every window or nothing types it (iOS). Never throws: a failed or unreadable answer is
   * `unknown`. Asked on a miss only (ui-tree/window-mark.ts), never per poll.
   */
  focusedWindow?(): Promise<FocusedWindow>;

  /**
   * Android's side gesture insets for a raw swipe already sent (`SideGestureInsets`), read for its ⚠ note alone (ADR
   * 0010's A228 amendment). Undefined, with no adb call beyond the size's memo, unless the stroke may be the back
   * gesture: mainly sideways and inward, every coordinate inside the `wm size` box (portrait), from an inset the last
   * band read kept — or, with none kept, from the outer eighth of that width. Only then one fresh `dumpsys window
   * displays` (2 s), whose answer is not kept: its insets when its display is in its natural portrait rotation, none
   * when turned or with 3-button navigation; undefined on a failed read. Absent on iOS (its zone is
   * `DeviceScreen.gestureBand`).
   */
  sideGestureInsets?(stroke: Stroke): Promise<SideGestureInsets | undefined>;

  /**
   * logcat / os_log excerpt for crash detection: the last `lastSeconds` seconds, counted back on the DEVICE's clock — a
   * duration, never a start, because a start the host computed misses the newest lines whenever the host's clock runs
   * ahead of the device's (Android: adapters/android.ts#AndroidAdapter.logs; iOS: the simulator's clock is the host's).
   */
  logs(lastSeconds: number): Promise<string[]>;

  isAppRunning(appId: string): Promise<boolean>;

  /**
   * Release device-bound resources the adapter started (on iOS the WdaServer
   * behind the wda tree source, and the idb helper; on Android the reader of
   * its trees). Optional and idempotent.
   * It is asked when an adapter is evicted (a rebind must not leak a server
   * driving the old device) and at process shutdown, which AWAITS it — so a
   * returned promise must resolve when the resource is actually released, not
   * when the release was queued. It may reject; the rejection is swallowed,
   * since the adapter is gone either way.
   */
  dispose?(): void | Promise<void>;
}

/**
 * A decoded screenshot — what every pixel reader reads: 8-bit RGBA, row-major, `width * height * 4` bytes (every PNG
 * variant is normalized to this). Here, at the bottom of the layers, because an adapter's capture (`capture()`, D19)
 * is one; verify/png.ts, its decoder, re-exports it.
 */
export interface RgbaImage {
  width: number;
  height: number;
  data: Buffer | Uint8Array;
}

/**
 * Raw pixels: an `RgbaImage` whose bytes are a Buffer (pixelmatch, `Buffer.compare`), whatever the source — a PNG
 * decoded (verify/png.ts#decodePng) or a raw capture as it came (Android's, `capture()`).
 */
export interface RawImage extends RgbaImage {
  data: Buffer;
}

/** What `DeviceAdapter.capture()` hands back: pixels, or a PNG when the device gave one (Android's `-p` fallback). */
export type ScreenCapture = { kind: 'rgba'; image: RawImage } | { kind: 'png'; bytes: Buffer };
