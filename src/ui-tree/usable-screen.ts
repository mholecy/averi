import { rectArea, usableSize, type DeviceAdapter, type DeviceScreen, type Rect, type UiNode } from '../adapters/types.js';
import { inferScreenSize, SCREEN_AGREEMENT_PCT, screenOf, windowTurnsScreen, type ScreenSize } from './geometry.js';

/**
 * THE USABLE SCREEN — the one value every judgement of "on screen" reads,
 * built in one place, for every verb that asks "can this be used where it
 * stands?" (standing.ts#Scene judges on it).
 *
 * THE ONE SCREEN TYPE a judgement takes: `Scene.standing` takes it for every
 * purpose — the touches read its `box`, `boxes` and bands, the pixel purpose
 * its `oriented` — and `scroll_until`'s frame is one (the device as built,
 * one box and no band, until a round reads one); the standing's narrowing
 * of it to boxes and bands is private. Distinct from it, for a reason:
 * adapters/types.ts#DeviceScreen is the device's raw size as the adapter
 * read it, before any tree orients it (and the width/height of a cover's
 * `above`), and interact/swipe.ts#ScreenBox is a usable screen with the
 * note a gesture reply carries.
 *
 * Contract:
 * - `oriented` — the device's screen (`DeviceAdapter.viewport()`, memoized
 *   by the adapter, in the tree's units), anchored at the origin and turned
 *   when the tree's window says the screen is held sideways
 *   (geometry.ts#windowTurnsScreen; no tree, no turn); else the tree's
 *   window, only when the tree vouches for it — `reliable` AND a window's
 *   own height (`trustworthyHeight`: a walked height is the lowest content
 *   edge, which a scroll view inflates without limit) — and usable; else no
 *   usable screen (undefined). What that means is the caller's: the gesture
 *   box throws and nothing is swiped, the scroll keeps the last round's
 *   screen, and every judgement takes `treeScreen`, THE "no device screen"
 *   (`judgedScreen`; a touch fails open on a root of no area).
 * - `from` — which of the three it is, the union's tag: the device's size
 *   (the only arm with bands), a window the tree vouches for, or the tree's
 *   own screen, which alone carries `failsOpen` — so a copy keeps it.
 * - `boxes` — the boxes a point or a rect is judged ON SCREEN in, so the
 *   scroll and the tap after it agree by construction (the rule is
 *   `judgedBoxes`): the oriented box alone when a window witnessed the
 *   orientation, or the box IS the tree's window; the box either way up
 *   when a turn is suggested but not witnessed (refusing on a guessed turn
 *   would refuse ordinary taps); otherwise the panel as built alone,
 *   whatever box the gesture uses.
 * - `box` — the first of `boxes`, the box a reply quotes: the panel as
 *   built, not `oriented`, when the turn is no evidence.
 * - `statusBand`, `navigationBand`, `gestureBand`, `sidewaysGestureBand` — the device's system bands
 *   (adapters/types.ts#DeviceScreen), carried only when the device's size
 *   is the screen (`from: 'device'`): with the tree's window standing in, no band (the
 *   judgements fail open, as the rest of that path does). The tap, the
 *   stop and the pixel assert judge the first two (standing.ts#Scene); only
 *   a planned stroke reads the gesture bands (geometry.ts#clearForStrokes,
 *   geometry.ts#gestureLine).
 *
 * Residuals:
 * - A landscape tree with NO window at all (idb with no Application node)
 *   whose walk the windowless rules cannot turn is judged on the panel as
 *   built, so a point right of the panel's width is refused.
 * - An iPad split pane (unmeasured) gets the panel as built.
 * - A node crowned as the window that spans the panel's long side within
 *   TURNED_WIDTH_SLACK_PCT and is no taller than its short side (within
 *   SCREEN_AGREEMENT_PCT) counts either way up (refusals relaxed, never
 *   added).
 * - A crowned child window that matches the panel neither way turns
 *   `oriented` (a gesture over it lands off-centre: the swipe's accepted
 *   cost, geometry.ts#windowTurnsScreen) but not `boxes`; the pixel assert
 *   judges its single box over `oriented`.
 */
export type UsableScreen = DeviceUsableScreen | WindowUsableScreen | TreeUsableScreen;

/** What every usable screen holds, whatever `from` says it came from. */
interface ScreenBoxes {
  /** The first of `boxes` — what a reply quotes. */
  readonly box: Rect;
  /** The boxes a point or a rect is judged on screen in: one, or the box either way up when a turn is suggested but not witnessed. */
  readonly boxes: readonly Rect[];
  /** The device's screen turned as the tree's window says (else the window, else the tree's screen): the box a gesture strokes in, and the pixel assert's single box. */
  readonly oriented: Rect;
}

/** The device's size is the screen: the one arm that carries the system bands. */
export interface DeviceUsableScreen extends ScreenBoxes {
  readonly from: 'device';
  /** adapters/types.ts#DeviceScreen.statusBand. */
  readonly statusBand?: number;
  /** adapters/types.ts#DeviceScreen.navigationBand (the band's TOP line). */
  readonly navigationBand?: number;
  /** adapters/types.ts#DeviceScreen.gestureBand (the band's TOP line): a stroke's alone. */
  readonly gestureBand?: number;
  /** adapters/types.ts#DeviceScreen.sidewaysGestureBand: `gestureBand` where `oriented` is wider than tall. */
  readonly sidewaysGestureBand?: number;
}

/** A window the tree vouches for stands in for the device's size: no band. */
export interface WindowUsableScreen extends ScreenBoxes {
  readonly from: 'window';
  readonly statusBand?: undefined;
  readonly navigationBand?: undefined;
  readonly gestureBand?: undefined;
  readonly sidewaysGestureBand?: undefined;
}

/** THE "no device screen" (`treeScreen`): the tree's own screen, no band, and whether a judgement fails open on it. */
export interface TreeUsableScreen extends ScreenBoxes {
  readonly from: 'tree';
  /**
   * The root has no area (idb's synthetic 0x0 root): `box` is only the largest on-layout node (geometry.ts#screenOf), and nothing is refused as off it
   * (`treeScreen`) — a touch judges no point off it, and the pixel assert reads the node's own rect uncut and places
   * no region off it.
   */
  readonly failsOpen: boolean;
  readonly statusBand?: undefined;
  readonly navigationBand?: undefined;
  readonly gestureBand?: undefined;
  readonly sidewaysGestureBand?: undefined;
}

/**
 * The usable screen for `read` (the tree the caller already read; only its
 * tree is asked) on `adapter`'s device — `usableScreenOf` over the device's
 * size and the tree's — a verb hands in its read's look (ui-tree/look.ts#Look).
 * A device whose size cannot be read is no device; undefined when
 * there is no usable screen at all. FAILS OPEN: a tree that cannot be sized
 * (a throw out of `inferScreenSize`) is no usable screen either, so a
 * judgement behaves as with no box rather than failing the verb.
 *
 * `fresh` reads the device's screen again first (`viewport({ fresh: true
 * })`) — the tap's re-read before it refuses a point as off the screen
 * (interact/tap-judgement.ts#judgeTap): the adapter memoizes the size, and
 * a fold, an unfold or a `wm size` change would otherwise refuse taps for
 * the server's life. A fresh read that FAILS is dropped by the memo
 * (adapters/viewport-memo.ts), so the plain read after it asks the device
 * once more — one extra read on a refusal path, accepted.
 */
export async function usableScreen(adapter: Pick<DeviceAdapter, 'viewport'>, read: { readonly tree?: UiNode }, opts?: { fresh?: boolean }): Promise<UsableScreen | undefined> {
  if (opts?.fresh === true) {
    try {
      await adapter.viewport({ fresh: true });
    } catch {
      // An unreadable size is the plain read's to handle, below.
    }
  }
  const device = await adapter.viewport().catch(() => undefined);
  try {
    return usableScreenOf(device, read.tree === undefined ? undefined : inferScreenSize(read.tree));
  } catch {
    return undefined;
  }
}

/** The usable screen of a device size read (or none) and a tree's `inferScreenSize` (or none) — the one derivation, pure. */
export function usableScreenOf(device: DeviceScreen | undefined, size: ScreenSize | undefined): UsableScreen | undefined {
  if (device !== undefined && usableSize(device)) {
    const sideways = size !== undefined && windowTurnsScreen(size, device);
    const oriented = sideways ? { x: 0, y: 0, width: device.height, height: device.width } : { x: 0, y: 0, width: device.width, height: device.height };
    const boxes = judgedBoxes(size, device, oriented, sideways);
    return {
      box: boxes[0],
      boxes,
      oriented,
      from: 'device',
      ...(device.statusBand !== undefined && { statusBand: device.statusBand }),
      ...(device.navigationBand !== undefined && { navigationBand: device.navigationBand }),
      ...(device.gestureBand !== undefined && { gestureBand: device.gestureBand }),
      ...(device.sidewaysGestureBand !== undefined && { sidewaysGestureBand: device.sidewaysGestureBand }),
    };
  }
  if (size !== undefined && size.reliable && size.trustworthyHeight && usableSize(size)) {
    const window = { x: 0, y: 0, width: size.width, height: size.height };
    return { box: window, boxes: [window], oriented: window, from: 'window' };
  }
  return undefined;
}

/**
 * THE "no device screen": the tree's own screen (geometry.ts#screenOf, the
 * one draw-order.ts sizes its hosts against — the root's rect, or the
 * largest on-layout node's when the root has no area) as a usable screen,
 * `from: 'tree'`, with no band. Every judgement with no usable screen reads
 * it (`judgedScreen`), and nothing else.
 *
 * `failsOpen`: the root has no area (idb's synthetic 0x0 root). A TOUCH
 * purpose — the tap, either stop — then places every point on the screen
 * and judges in the node's own rect: the on-screen rule exists to stop a
 * false "Tapped", and must never be why a tap on a device that could not
 * report its size did not happen. The pixel assert refuses nothing as off
 * `box` either: it reads the node's own rect, uncut by its scroll views,
 * and its keyboard band and covers are judged only on the part on `box`
 * (standing.ts#Scene).
 */
export function treeScreen(tree: UiNode): TreeUsableScreen {
  const box = screenOf(tree);
  return { box, boxes: [box], oriented: box, from: 'tree', failsOpen: !(rectArea(tree.rect) > 0) };
}

/**
 * THE JUDGED SCREEN of `tree`: `usable` when there is one, else the tree's own (`treeScreen`) — the one fallback every
 * judgement takes. Pure, and asked where the tree is in hand: a usable screen travels from look to look, a tree's own
 * screen belongs to the tree it was read from.
 */
export const judgedScreen = (usable: UsableScreen | undefined, tree: UiNode): UsableScreen => usable ?? treeScreen(tree);

/**
 * A judgement fails open on `screen`: the tree's own, on a root of no area (`TreeUsableScreen.failsOpen`) — a touch
 * judges no point off its box, and the pixel assert reads the node's rect uncut and places no region off it.
 */
export const failsOpen = (screen: UsableScreen): boolean => screen.from === 'tree' && screen.failsOpen;

/**
 * How far a window's width may fall short of (or pass) the panel's long
 * side and still say the screen is turned: a landscape Application window
 * is often a few percent short of the panel — 852 of 874 is 2.5 % — and a
 * side-for-side match within SCREEN_AGREEMENT_PCT judged it a crowned
 * child, refusing right-hand taps. 5 % admits those and none of the crowned
 * shapes pinned (a 500-wide banner, a 1206-wide strip, a 1080x1000 split
 * pane against a 2400-long panel). What it also admits is a residual of
 * the module (`UsableScreen`).
 */
const TURNED_WIDTH_SLACK_PCT = 5;

/** A window's own sides say the panel is turned: width the turned panel's within TURNED_WIDTH_SLACK_PCT, height within its height (SCREEN_AGREEMENT_PCT of slack) — a window may be short, and taller only by that slack. */
const turnedWindow = (size: { width: number; height: number }, panelTurned: { width: number; height: number }): boolean =>
  Math.abs(size.width - panelTurned.width) <= (panelTurned.width * TURNED_WIDTH_SLACK_PCT) / 100 &&
  size.height <= panelTurned.height * (1 + SCREEN_AGREEMENT_PCT / 100);

/**
 * The boxes a judgement counts (`UsableScreen.boxes`), given the tree's
 * size, the panel as built, the oriented box and whether it was turned:
 * - witnessed — a window with its own height matching `box` side for side:
 *   `[box]`;
 * - a window's own sides (`windowLeg`, reliable or not — never a walked
 *   extent, whose height is a content maximum) saying TURNED: its width
 *   the panel's long side within TURNED_WIDTH_SLACK_PCT, its height within
 *   the panel's short side (`turnedWindow`) — a turn suggested,
 *   `[box, box turned]` (an idb landscape window a straddling card made
 *   unreliable, an iPad landscape window, either a few percent short of
 *   the panel: 874x380 and 852x402 on 402x874, 1180x800 on 820x1180);
 * - the box turned on other evidence (a walked width, an inset window) and
 *   NOT by a child window that matches neither way — an oversized node
 *   crowned as the window, a banner at the origin: suggested too;
 * - otherwise the panel as built alone. A landscape-shaped window that fits
 *   the panel unturned (a top split-screen pane) or a landscape-shaped walk
 *   suggests nothing; a portrait window a straddling card made unreliable
 *   keeps the carousel item at x 450 of 402 off screen.
 */
function judgedBoxes(size: ScreenSize | undefined, device: DeviceScreen, box: Rect, sideways: boolean): Rect[] {
  if (size !== undefined && size.reliable && size.trustworthyHeight && sameSides(size, box)) return [box];
  const panelTurned = { width: device.height, height: device.width };
  const windowSaysTurned = size?.windowLeg !== undefined && turnedWindow(size, panelTurned);
  const crownedChild = size?.windowLeg === 'child' && !windowSaysTurned;
  if (windowSaysTurned || (sideways && !crownedChild)) return [box, { x: box.x, y: box.y, width: box.height, height: box.width }];
  return [{ x: 0, y: 0, width: device.width, height: device.height }];
}

/** The window and the box agree side for side, within SCREEN_AGREEMENT_PCT — the window IS the screen, held the way the box is. */
const sameSides = (a: { width: number; height: number }, b: { width: number; height: number }): boolean =>
  Math.abs(a.width - b.width) <= (b.width * SCREEN_AGREEMENT_PCT) / 100 && Math.abs(a.height - b.height) <= (b.height * SCREEN_AGREEMENT_PCT) / 100;
