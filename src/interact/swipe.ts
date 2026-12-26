import { SWIPE_DEFAULT_MS, usableSize, type DeviceAdapter, type DeviceScreen, type Rect, type ScrollAxis, type Stroke } from '../adapters/types.js';
import { axisOfEdge, inferScreenSize, type Edge } from '../ui-tree/geometry.js';
import { readTreeOrMiss, type TreeRead } from '../ui-tree/read-tree.js';
import type { Direction } from '../ui-tree/sides.js';
import { usableScreenOf, type UsableScreen } from '../ui-tree/usable-screen.js';

export type { Direction } from '../ui-tree/sides.js';

export const OPPOSITE: Readonly<Record<Direction, Direction>> = { up: 'down', down: 'up', left: 'right', right: 'left' };

export const EDGE_TOWARD: Readonly<Record<Direction, Edge>> = { up: 'top', down: 'bottom', left: 'left', right: 'right' };

export const axisOf = (direction: Direction): ScrollAxis => axisOfEdge(EDGE_TOWARD[direction]);

export const OTHER_AXIS: Readonly<Record<ScrollAxis, ScrollAxis>> = { vertical: 'horizontal', horizontal: 'vertical' };

export type SwipeMeaning = 'finger' | 'content';

/** Of the box's side, either way of its centre. */
export const SWIPE_REACH_FRACTION = 0.3;

export function swipeVector(box: Rect, direction: Direction, meaning: SwipeMeaning): Stroke {
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + box.height / 2);
  const dx = Math.round(box.width * SWIPE_REACH_FRACTION);
  const dy = Math.round(box.height * SWIPE_REACH_FRACTION);
  const finger = {
    up: { from: { x: cx, y: cy + dy }, to: { x: cx, y: cy - dy } },
    down: { from: { x: cx, y: cy - dy }, to: { x: cx, y: cy + dy } },
    left: { from: { x: cx + dx, y: cy }, to: { x: cx - dx, y: cy } },
    right: { from: { x: cx - dx, y: cy }, to: { x: cx + dx, y: cy } },
  } as const;
  return meaning === 'finger' ? finger[direction] : finger[OPPOSITE[direction]];
}

/**
 * Only the touch-down is placed: a gesture belongs to the view the finger first touches. It lies as low as without a
 * keyboard, as far as the keyboard leaves room: over the uncovered box alone a downward drag began in an app's top bar
 * and moved nothing. A stroke cut under half its length is near a tap, hence the fallback.
 * docs/bugs/2026-10-08-scroll-until-ignores-android-soft-keyboard.md
 */
export function swipeVectorAbove(box: Rect, keyboardTop: number, direction: Direction, meaning: SwipeMeaning): Stroke {
  const uncovered = { ...box, height: Math.min(box.height, keyboardTop - box.y) };
  const inUncovered = swipeVector(uncovered, direction, meaning);
  const keyboardLess = swipeVector(box, direction, meaning);
  const downY = Math.min(Math.max(inUncovered.from.y, keyboardLess.from.y), keyboardClearance(uncovered));
  if (direction === 'left' || direction === 'right') {
    return { from: { x: keyboardLess.from.x, y: downY }, to: { x: keyboardLess.to.x, y: downY } };
  }
  const placed = { from: { x: inUncovered.from.x, y: downY }, to: inUncovered.to };
  const reach = (s: Stroke): number => Math.abs(s.to.y - s.from.y);
  return reach(placed) < reach(inUncovered) / 2 ? inUncovered : placed;
}

/**
 * Tree units (points on iOS, pixels on Android). Assumed, not measured: Android's slop is 8 dp, 22 px at density 2.75;
 * a UIScrollView's is about 10 pt.
 */
export const TOUCH_SLOP = 24;

/**
 * TOUCH_SLOP is a fixed number of tree units, so on a dense Android panel it is a shorter finger travel; this scales
 * with the screen.
 */
export const MIN_STROKE_FRACTION = 0.03;

/** Keeps the touch-down: `swipeVectorAbove` placed it clear of the keyboard. */
export function shortenStroke(stroke: Stroke, factor: number, side: number): Stroke {
  const dx = stroke.to.x - stroke.from.x;
  const dy = stroke.to.y - stroke.from.y;
  const reach = Math.hypot(dx, dy);
  if (factor >= 1 || reach === 0) return stroke;
  const floor = Math.max(2 * TOUCH_SLOP, side * MIN_STROKE_FRACTION);
  const k = Math.min(reach, Math.max(reach * factor, floor)) / reach;
  return { from: stroke.from, to: { x: Math.round(stroke.from.x + dx * k), y: Math.round(stroke.from.y + dy * k) } };
}

export const strokeLength = ({ from, to }: Stroke): number => Math.hypot(to.x - from.x, to.y - from.y);

export const MIN_DRAG_MS = SWIPE_DEFAULT_MS;

/** `speed` is in long sides of the screen per second. */
export function dragMs(stroke: Stroke, speed: number, screen: { width: number; height: number }): number {
  const pxPerSecond = speed * Math.max(screen.width, screen.height);
  return Math.max(MIN_DRAG_MS, Math.ceil((strokeLength(stroke) / pxPerSecond) * 1000));
}

export const sameStroke = (a: Stroke, b: Stroke): boolean =>
  a.from.x === b.from.x && a.from.y === b.from.y && a.to.x === b.to.x && a.to.y === b.to.y;

function keyboardClearance(uncovered: Rect): number {
  const { from, to } = swipeVector(uncovered, 'up', 'finger');
  return Math.max(from.y, to.y);
}

export interface ScreenBox {
  usable: UsableScreen;
  note?: string;
}

/**
 * The tree's window stands in for a silent device: input can be healthy when the size read is not (`wm size` output
 * that does not parse).
 */
export async function screenBox(adapter: Pick<DeviceAdapter, 'viewport'>, read: TreeRead): Promise<ScreenBox> {
  let device: DeviceScreen | undefined;
  let deviceProblem: string;
  try {
    device = await adapter.viewport();
    deviceProblem = `the device reported ${device.width}x${device.height}`;
  } catch (e) {
    deviceProblem = `the device screen size could not be read (${e instanceof Error ? e.message : String(e)})`;
  }
  const { tree } = read;
  const unread = `the UI tree could not be read${read.error !== undefined ? ` (${read.error.message})` : ''}`;
  const size = tree === undefined ? undefined : inferScreenSize(tree);

  const usable = usableScreenOf(device, size);
  if (usable?.from === 'device') {
    const { oriented } = usable;
    return { usable, ...(tree === undefined && { note: `${unread}; swiped over the device screen as built, ${oriented.width}x${oriented.height}` }) };
  }
  if (usable !== undefined) {
    const { oriented } = usable;
    return { usable, note: `${deviceProblem}; swiped over the UI tree's window, ${oriented.width}x${oriented.height}` };
  }
  const treeProblem =
    size === undefined
      ? unread
      : !usableSize(size)
        ? 'the UI tree has no geometry'
        : !size.reliable
          ? `the UI tree's ${size.width}x${size.height} is not a window it can vouch for`
          : `the UI tree's height ${size.height} is a content extent, not a window's`;
  throw new Error(
    `No screen box to swipe in: ${deviceProblem}, and ${treeProblem} — nothing was swiped. ` +
      'Check the device answers (`adb shell wm size` / `idb describe`) and retry.',
  );
}

export interface SwipeOptions {
  direction: Direction;
  meaning: SwipeMeaning;
  times?: number;
  durationMs?: number;
}

export interface ScreenSwipe extends Stroke {
  note?: string;
}

export async function swipeScreen(
  adapter: Pick<DeviceAdapter, 'uiTree' | 'viewport' | 'swipe'>,
  opts: SwipeOptions,
): Promise<ScreenSwipe> {
  // Not thrown: a failed read loses only the orientation witness (ADR 0036).
  const read = await readTreeOrMiss(adapter).catch((e: unknown) => ({ error: e instanceof Error ? e : new Error(String(e)) }));
  const { usable, note } = await screenBox(adapter, read);
  const { from, to } = swipeVector(usable.oriented, opts.direction, opts.meaning);
  const times = opts.times ?? 1;
  for (let i = 0; i < times; i++) await adapter.swipe(from, to, opts.durationMs);
  return { from, to, ...(note !== undefined && { note }) };
}
