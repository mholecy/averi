import { inferScreenSize, SCREEN_AGREEMENT_PCT, type ScreenSize } from '../ui-tree/geometry.js';
import { usableSize, type DeviceScreen, type Rect, type UiNode } from '../adapters/types.js';

/**
 * An Android window without the system bars is up to about 20% shorter than the capture; an off-viewport node counted
 * as the screen doubles the width. 1.5 lies between.
 */
export const MAX_AXIS_SCALE_RATIO = 1.5;

export type PngScale =
  | { scale: number; width: number; note?: string; error?: undefined }
  | { scale?: undefined; width?: undefined; note?: undefined; error: string };

const TREE_SCALED =
  'scaled from the UI tree — no usable device screen size, so a node that is not the window could still inflate it';

/**
 * Where the unrotated screen does not fit, a rotated fit past `MAX_ROTATION_DISAGREEMENT` and up to this is ambiguous
 * and is refused.
 */
const AMBIGUOUS_ROTATION = 1.25;


export type { DeviceScreen };

/** png pixels per tree unit: 1 on Android, 2 to 3 on iOS. Outside the range is a note, not a refusal. */
const PLAUSIBLE_SCALE_MIN = 0.5;
const PLAUSIBLE_SCALE_MAX = 4.0;

/** A 0 width makes every delta NaN, and NaN > tolerance is false: a vacuous pass. */
function untrustedTreeWidth(size: { width: number; reliable: boolean }): string | undefined {
  if (!(size.width > 0)) {
    return (
      'screen width could not be inferred (the widest rect in the tree is 0 wide — ' +
      'idb on iOS can emit a 0x0 synthetic root when elements carry no frames)'
    );
  }
  if (!size.reliable) {
    return (
      `screen width ${size.width} is a CONTENT width, not the window width — the widest rect ` +
      'starts inset (filtered tree?), or the tree\'s own screen-shaped rects contradict it, and ' +
      'nothing in the tree can say which reading is the screen. On iOS the idb source often ' +
      'surfaces no window rect — app.ios.treeSource: wda in averi.yaml gives one. On Android an inset ' +
      'start is usually the app\'s own window, letterboxed or freeform (a fixed-orientation or ' +
      'non-resizable app on a large screen): it starts inset by design, and its canvas cannot be told ' +
      'from filtered content — measure it full-screen (resizable, matching orientation) or not at all'
    );
  }
  return undefined;
}

export type WindowWidth =
  | {
      width: number;
      /** The window's left edge in tree units when it is not 0; tree rects are in screen coordinates. */
      left?: number;
      note?: string;
      error?: undefined;
      widerThanScreen?: undefined;
    }
  | {
      width?: undefined;
      left?: undefined;
      note?: undefined;
      error: string;
      /** A fresh read of the screen may lift this refusal: a fold, or a `wm size`, since the memoized read. */
      widerThanScreen?: true;
    };

/**
 * In % of the long side: a side navigation bar or a cutout takes 3 to 7.5, a letterboxed portrait app about 27, a split
 * pane about 50.
 */
const MAX_SYSTEM_BAR_INSET_PCT = 10;

/**
 * Android only: in landscape its window can lie beside a navigation bar or a cutout, so it starts inset or ends short
 * and is still the whole canvas.
 */
function besideSystemBars(rect: Rect, screen: DeviceScreen): boolean {
  if (screen.windowsBesideSystemBars !== true) return false;
  const short = Math.min(screen.width, screen.height);
  const long = Math.max(screen.width, screen.height);
  if (!(rect.width > rect.height)) return false;
  if (Math.abs(rect.y) >= 1 || (Math.abs(rect.height - short) / short) * 100 > SCREEN_AGREEMENT_PCT) return false;
  const leftGap = rect.x;
  const rightGap = long - (rect.x + rect.width);
  const limit = (long * MAX_SYSTEM_BAR_INSET_PCT) / 100;
  return leftGap > -1 && rightGap > -1 && leftGap <= limit && rightGap <= limit;
}

const TREE_WIDTH_UNWITNESSED =
  'window width from the UI tree alone — no usable device screen size to witness it, so a node that is not the window could still inflate it';

/**
 * The tree's window, not the device screen: a Figma frame is the app's canvas, which in split view is the window. The
 * screen only witnesses it.
 * docs/bugs/2026-08-26-png-scale-needs-out-of-tree-screen-size.md
 */
export function windowWidth(
  tree: UiNode,
  screen?: DeviceScreen,
  size: ScreenSize = inferScreenSize(tree),
): WindowWidth {
  const witnessed = screen !== undefined && usableSize(screen) ? screen : undefined;
  if (!size.reliable && witnessed !== undefined && size.insetWindow !== undefined && size.width > 0) {
    const inset = size.insetWindow;
    if (besideSystemBars(inset, witnessed)) return { width: inset.width, ...(inset.x !== 0 && { left: inset.x }) };
  }
  const refused = untrustedTreeWidth(size);
  if (refused !== undefined) return { error: refused };
  if (witnessed === undefined) return { width: size.width, note: TREE_WIDTH_UNWITNESSED };
  screen = witnessed;
  const short = Math.min(screen.width, screen.height);
  const long = Math.max(screen.width, screen.height);
  const slack = 1 + SCREEN_AGREEMENT_PCT / 100;
  const agrees = (side: number): boolean => (Math.abs(size.width - side) / side) * 100 <= SCREEN_AGREEMENT_PCT;
  const on = `on a ${screen.width}x${screen.height} DEVICE screen`;
  const tooWide = (bound: string): WindowWidth => ({
    error:
      `the tree's window is ${size.width} wide but the ${screen.width}x${screen.height} device screen is ${bound} — ` +
      'a node that is not the window was counted as it (an off-viewport sibling, or a rect in the other unit), ' +
      'so every delta divided by it would be scaled wrong',
    widerThanScreen: true,
  });
  const narrower = (what: string): WindowWidth => ({
    width: size.width,
    note:
      `window ${size.width} wide ${on} — ${what}, so the deltas are % of a window that does not cover the ` +
      'screen (split view?); check it is the canvas the Figma frame describes',
  });
  if (size.trustworthyHeight) {
    const portrait = size.width <= size.height;
    const side = portrait ? short : long;
    const facing = `the ${portrait ? 'short' : 'long'} side a ${portrait ? 'portrait' : 'landscape'} window faces`;
    if (size.width > side * slack) return tooWide(`${side} on ${facing}`);
    // Either side: a top split pane is landscape-shaped yet spans the short side.
    if (agrees(side) || agrees(portrait ? long : short)) return { width: size.width };
    if (besideSystemBars({ x: 0, y: 0, width: size.width, height: size.height }, screen)) return { width: size.width };
    return narrower(`narrower than ${facing} (${side})`);
  }
  // A walked height is a content maximum and says nothing of orientation.
  if (size.width > long * slack) return tooWide(`at most ${long} in either orientation`);
  if (agrees(short) || agrees(long)) return { width: size.width };
  if (size.width < short) return narrower('narrower than either side');
  return {
    width: size.width,
    note:
      `window ${size.width} wide ${on} — wider than its short side (${short}) and narrower than its long side ` +
      `(${long}), and the tree has no window rect to orient by: a landscape split view, or a node that is not ` +
      'the window counted as it on a portrait screen; check which before quoting the deltas',
  };
}

/**
 * A screenshot shows the whole screen, so the device's size comes before the tree's, which an off-viewport node can
 * inflate.
 */
export function pngScale(
  tree: UiNode,
  pngWidth: number,
  pngHeight: number,
  screen?: DeviceScreen,
  size: ScreenSize = inferScreenSize(tree),
): PngScale {
  const got = derivePngScale(size, pngWidth, pngHeight, screen);
  if (got.error !== undefined || (got.scale >= PLAUSIBLE_SCALE_MIN && got.scale <= PLAUSIBLE_SCALE_MAX)) return got;
  const implausible = `scale ${got.scale.toFixed(3)} outside [${PLAUSIBLE_SCALE_MIN}, ${PLAUSIBLE_SCALE_MAX}] — wrong png/tree pairing?`;
  return { ...got, note: got.note === undefined ? implausible : `${got.note}; ${implausible}` };
}

function derivePngScale(
  size: ScreenSize,
  pngWidth: number,
  pngHeight: number,
  screen?: DeviceScreen,
): PngScale {
  if (!Number.isFinite(pngWidth) || pngWidth <= 0 || !Number.isFinite(pngHeight) || pngHeight <= 0) {
    return { error: `screenshot has degenerate dimensions ${pngWidth}x${pngHeight}` };
  }
  const device = orient(screen, pngWidth, pngHeight);
  if (device !== undefined) return fromDevice(device, size, pngWidth, pngHeight);

  const refused = untrustedTreeWidth(size);
  if (refused !== undefined) return { error: refused };
  const scale = pngWidth / size.width;
  if (size.trustworthyHeight) {
    const scaleY = pngHeight / size.height;
    if (scaleY > scale * MAX_AXIS_SCALE_RATIO) {
      return {
        error:
          `the tree and the screenshot do not describe the same screen — the ${size.width}x${size.height} ` +
          `window scales by ${scale.toFixed(3)} across but ${scaleY.toFixed(3)} down against a ` +
          `${pngWidth}x${pngHeight} png. Either the width is inflated (an off-viewport node counted as ` +
          'the screen) or the window covers only part of the capture (split screen?)',
      };
    }
  }
  return { scale, width: size.width, note: TREE_SCALED };
}

/** A real rotation agrees on both axes almost exactly: this is a rounding allowance. */
const MAX_ROTATION_DISAGREEMENT = 1.05;

/**
 * idb and wm size report the panel as built. The capture alone decides the swap: the tree's orientation may come from
 * an inflated height.
 */
function orient(
  screen: DeviceScreen | undefined,
  pngWidth: number,
  pngHeight: number,
): { screen: DeviceScreen; rotated: boolean; rotatedFit: number } | undefined {
  if (screen === undefined) return undefined;
  if (!usableSize(screen)) return undefined;
  const { width, height } = screen;
  const swapped = { ...screen, width: height, height: width };
  const asIs = axisDisagreement(screen, pngWidth, pngHeight);
  const rotatedFit = axisDisagreement(swapped, pngWidth, pngHeight);
  return rotatedFit < asIs && rotatedFit <= MAX_ROTATION_DISAGREEMENT
    ? { screen: swapped, rotated: true, rotatedFit }
    : { screen, rotated: false, rotatedFit };
}

function axisDisagreement(screen: DeviceScreen, pngWidth: number, pngHeight: number): number {
  const across = pngWidth / screen.width;
  const down = pngHeight / screen.height;
  return Math.max(across / down, down / across);
}

function fromDevice(
  oriented: { screen: DeviceScreen; rotated: boolean; rotatedFit: number },
  size: ScreenSize,
  pngWidth: number,
  pngHeight: number,
): PngScale {
  const device = oriented.screen;
  const scale = pngWidth / device.width;
  const scaleY = pngHeight / device.height;
  // The one-sided check below cannot see this error: it lies in the across direction.
  if (
    !oriented.rotated &&
    axisDisagreement(device, pngWidth, pngHeight) > MAX_AXIS_SCALE_RATIO &&
    oriented.rotatedFit <= AMBIGUOUS_ROTATION
  ) {
    return {
      error:
        `the ${device.width}x${device.height} device screen matches the ${pngWidth}x${pngHeight} png ` +
        `only when rotated, and then only to within ${oriented.rotatedFit.toFixed(3)} — too loose to ` +
        'call a rotation, too close to scale by the unrotated screen. Re-capture after the device settles',
    };
  }
  if (scaleY > scale * MAX_AXIS_SCALE_RATIO) {
    return {
      error:
        'the device screen and the screenshot do not describe the same capture — the ' +
        `${device.width}x${device.height} screen scales by ${scale.toFixed(3)} across but ` +
        `${scaleY.toFixed(3)} down against a ${pngWidth}x${pngHeight} png (a capture from another ` +
        'device, or one taken before a rotation?)',
    };
  }
  if (size.width <= 0) {
    return {
      scale,
      width: device.width,
      note: `scaled by the ${device.width}x${device.height} DEVICE screen; the tree offered no width to cross-check it against`,
    };
  }
  const off = (Math.abs(size.width - device.width) / device.width) * 100;
  const window = size.insetWindow ?? (size.trustworthyHeight ? { x: 0, y: 0, width: size.width, height: size.height } : undefined);
  const barNarrowed = window !== undefined && besideSystemBars(window, device);
  const note =
    off > SCREEN_AGREEMENT_PCT && !barNarrowed
      ? `scaled by the ${device.width}x${device.height} DEVICE screen; the tree reads ` +
        `${size.width}${size.reliable ? '' : ' (content width)'} — ${off.toFixed(1)}% apart, so the ` +
        'window may not cover the screen (split view?) or the tree carries off-layout nodes'
      : undefined;
  return { scale, width: device.width, note };
}
