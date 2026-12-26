import { rectArea, usableSize, type DeviceAdapter, type DeviceScreen, type GestureBand, type Rect, type UiNode } from '../adapters/types.js';
import { inferScreenSize, SCREEN_AGREEMENT_PCT, screenOf, windowTurnsScreen, type ScreenSize } from './geometry.js';

export type UsableScreen = DeviceUsableScreen | WindowUsableScreen | TreeUsableScreen;

interface ScreenBoxes {
  readonly box: Rect;
  /** Both ways up when a turn is suggested but not witnessed: refusing on a guessed turn would refuse ordinary taps. */
  readonly boxes: readonly Rect[];
  readonly oriented: Rect;
}

export interface DeviceUsableScreen extends ScreenBoxes {
  readonly from: 'device';
  readonly statusBand?: number;
  readonly sidewaysStatusBand?: number;
  /** The band's top line, not its height. */
  readonly navigationBand?: number;
  readonly gestureBand?: GestureBand;
}

export interface WindowUsableScreen extends ScreenBoxes {
  readonly from: 'window';
  readonly statusBand?: undefined;
  readonly sidewaysStatusBand?: undefined;
  readonly navigationBand?: undefined;
  readonly gestureBand?: undefined;
}

export interface TreeUsableScreen extends ScreenBoxes {
  readonly from: 'tree';
  /**
   * The root has no area (idb's synthetic 0x0 root): `box` is only the largest node, so nothing may be refused as off
   * it.
   */
  readonly failsOpen: boolean;
  readonly statusBand?: undefined;
  readonly sidewaysStatusBand?: undefined;
  readonly navigationBand?: undefined;
  readonly gestureBand?: undefined;
}

/** Fails open: a tree that cannot be sized gives no usable screen, not an error. */
export async function usableScreen(adapter: Pick<DeviceAdapter, 'viewport'>, read: { readonly tree?: UiNode }, opts?: { fresh?: boolean }): Promise<UsableScreen | undefined> {
  if (opts?.fresh === true) {
    try {
      await adapter.viewport({ fresh: true });
    } catch {
      // The plain read below handles it.
    }
  }
  const device = await adapter.viewport().catch(() => undefined);
  try {
    return usableScreenOf(device, read.tree === undefined ? undefined : inferScreenSize(read.tree));
  } catch {
    return undefined;
  }
}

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
      ...(device.sidewaysStatusBand !== undefined && { sidewaysStatusBand: device.sidewaysStatusBand }),
      ...(device.navigationBand !== undefined && { navigationBand: device.navigationBand }),
      ...(device.gestureBand !== undefined && { gestureBand: device.gestureBand }),
    };
  }
  if (size !== undefined && size.reliable && size.trustworthyHeight && usableSize(size)) {
    const window = { x: 0, y: 0, width: size.width, height: size.height };
    return { box: window, boxes: [window], oriented: window, from: 'window' };
  }
  return undefined;
}

export function treeScreen(tree: UiNode): TreeUsableScreen {
  const box = screenOf(tree);
  return { box, boxes: [box], oriented: box, from: 'tree', failsOpen: !(rectArea(tree.rect) > 0) };
}

export const judgedScreen = (usable: UsableScreen | undefined, tree: UiNode): UsableScreen => usable ?? treeScreen(tree);

export const failsOpen = (screen: UsableScreen): boolean => screen.from === 'tree' && screen.failsOpen;

/** A landscape window may be a few percent short of the panel's long side: 852 of 874 is 2.5 %. */
const TURNED_WIDTH_SLACK_PCT = 5;

const turnedWindow = (size: { width: number; height: number }, panelTurned: { width: number; height: number }): boolean =>
  Math.abs(size.width - panelTurned.width) <= (panelTurned.width * TURNED_WIDTH_SLACK_PCT) / 100 &&
  size.height <= panelTurned.height * (1 + SCREEN_AGREEMENT_PCT / 100);

function judgedBoxes(size: ScreenSize | undefined, device: DeviceScreen, box: Rect, sideways: boolean): Rect[] {
  if (size !== undefined && size.reliable && size.trustworthyHeight && sameSides(size, box)) return [box];
  const panelTurned = { width: device.height, height: device.width };
  const windowSaysTurned = size?.windowLeg !== undefined && turnedWindow(size, panelTurned);
  const crownedChild = size?.windowLeg === 'child' && !windowSaysTurned;
  if (windowSaysTurned || (sideways && !crownedChild)) return [box, { x: box.x, y: box.y, width: box.height, height: box.width }];
  return [{ x: 0, y: 0, width: device.width, height: device.height }];
}

const sameSides = (a: { width: number; height: number }, b: { width: number; height: number }): boolean =>
  Math.abs(a.width - b.width) <= (b.width * SCREEN_AGREEMENT_PCT) / 100 && Math.abs(a.height - b.height) <= (b.height * SCREEN_AGREEMENT_PCT) / 100;
