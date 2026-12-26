import {
  type DeviceAdapter,
  type DeviceScreen,
  type Rect,
  type UiNode,
} from '../adapters/types.js';
import { errorMessage } from '../util/error-message.js';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import { readTreeOrMiss, type TreeRead } from '../ui-tree/read-tree.js';
import { inferScreenSize, type ScreenSize } from '../ui-tree/geometry.js';
import type { RawImage, RgbaImage } from './png.js';
import { captureShot, type Shot } from './shot.js';
import { pngScale, windowWidth, type PngScale, type WindowWidth } from './scale.js';

/** Constants, not options: a caller's poll interval must not become the delay between captures. */
const STABILITY_ATTEMPTS = 5;
export const STABILITY_DELAY_MS = 300;

const TREE_READ_ATTEMPTS = 5;
const TREE_READ_DELAY_MS = 300;

export type { RgbaImage } from './png.js';

export interface MeasuredFrame {
  tree: UiNode;
  image: RgbaImage;
  scale: PngScale;
  window: WindowWidth;
  error?: undefined;
}

export interface Undecoded {
  tree: UiNode;
  image?: undefined;
  scale?: undefined;
  window: WindowWidth;
  error: string;
}

interface Treeless {
  tree?: undefined;
  image?: undefined;
  scale?: undefined;
  error: string;
}

type FrameMeasurement = MeasuredFrame | Undecoded | Treeless;

interface FrameFacts {
  shot: Shot;
  captures: number;
}

/**
 * Settled over a `region` proves only that rect still: the element may have left it, so its rect needs a second tree
 * read.
 */
type Stability =
  | { stability: 'settled'; settledOver: 'screen' | 'region' }
  | { stability: 'moving' | 'unjudged'; settledOver?: undefined };

type StableShot = FrameFacts & Stability;

export type Frame = StableShot & { measured?: FrameMeasurement };

export const unsettledReason = (frame: Pick<Frame, 'captures'>): string =>
  `the screen did not settle: ${frame.captures} captures, each different from the last, before the stability budget or the deadline ran out — an animation or live content; wait for it to finish or hide the live content and re-run`;

export const isMoving = (frame: Pick<Frame, 'stability'>): boolean => frame.stability === 'moving';

export const unsettledNote = (frame: Pick<Frame, 'stability' | 'captures'>): string | undefined =>
  isMoving(frame) ? `⚠ frame: ${unsettledReason(frame)} — the last capture is returned as the best available` : undefined;

/**
 * Waits in ms before each further capture, uneven so that no blink period (a caret's is about 1 s) lines up with all of
 * them. Chosen by the simulation in tests/verify/baseline-confirmation.test.ts.
 * docs/bugs/2026-10-06-whole-screen-stability-aliases-a-blinking-caret.md
 */
export const BASELINE_CONFIRMATION_DELAYS_MS: readonly number[] = [300, 0, 0, 0];

export type BaselineFrame =
  | (Frame & { stability: 'settled'; confirmed: boolean })
  | (Frame & { stability: 'moving' | 'unjudged'; confirmed?: undefined });

export const unconfirmedReason = (frame: Pick<Frame, 'captures'>): string =>
  `the screen did not settle: ${frame.captures} captures — two consecutive ones matched, then a later confirming capture differed from them — a periodic change such as a blinking caret or a ticking clock, which a matching pair can land in phase with; hide or stop it (unfocus the field, freeze the clock) and re-run`;

export type TreeFrame = StableShot & { measured: MeasuredFrame | Undecoded };

type CaptureOptions = {
  /** On util/clock.ts#monotonicNow. The first capture is taken even past it. */
  deadline?: number;
} & (
  | { readTree: true; tree?: never; region?: never }
  | {
      tree: UiNode;
      readTree?: never;
      /** In tree units, from the supplied `tree`. */
      region?: Rect;
    }
  | { readTree?: false; tree?: never; region?: never }
);

/**
 * Nothing past the screenshot throws: a failure lands on the frame. The png settles before the tree is read, since
 * uiautomator reports live bounds during an animation.
 */
export function captureFrame(
  adapter: Pick<DeviceAdapter, 'screenshot' | 'capture' | 'uiTree' | 'viewport'>,
  opts: CaptureOptions & { tree: UiNode },
): Promise<TreeFrame>;
export function captureFrame(
  adapter: Pick<DeviceAdapter, 'screenshot' | 'capture' | 'uiTree' | 'viewport'>,
  opts?: CaptureOptions,
): Promise<Frame>;
export async function captureFrame(
  adapter: Pick<DeviceAdapter, 'screenshot' | 'capture' | 'uiTree' | 'viewport'>,
  opts: CaptureOptions = {},
): Promise<Frame> {
  const region = opts.tree !== undefined && opts.region !== undefined ? { rect: opts.region, tree: opts.tree } : undefined;
  const suppliedSize = opts.tree === undefined ? undefined : treeSizeOf(opts.tree);
  const wait = await stableScreenshot(
    adapter,
    opts.deadline,
    region && suppliedSize && { ...region, size: suppliedSize },
  );
  const { shot } = wait;
  let tree: UiNode;
  if (opts.tree !== undefined) {
    tree = opts.tree;
  } else if (opts.readTree) {
    try {
      tree = await readTreeWithRetry(adapter, { attempts: TREE_READ_ATTEMPTS, delayMs: TREE_READ_DELAY_MS });
    } catch (e) {
      return { ...wait, measured: { error: errorMessage(e) } };
    }
  } else {
    return wait;
  }
  // Before the decode: the rect table needs the window even when the png does not decode.
  const size = suppliedSize ?? treeSizeOf(tree);
  const witness = await ScreenWitness.read(adapter);
  const window = await witness.judge(tree, size);
  const { screen } = witness;
  let image: RawImage;
  try {
    image = shot.decode();
  } catch (e) {
    return {
      ...wait,
      measured: {
        tree,
        window,
        error:
          `screenshot PNG decode failed: ${errorMessage(e)} — re-run; if it repeats, the device is returning ` +
          'a damaged PNG (it starts like one but does not decode) — capture one by hand on the device and open it',
      },
    };
  }
  return { ...wait, measured: { tree, image, scale: scaleFor(tree, image, screen, size), window } };
}

export async function captureBaselineFrame(
  adapter: Pick<DeviceAdapter, 'screenshot' | 'capture' | 'uiTree' | 'viewport'>,
): Promise<BaselineFrame> {
  const frame = await captureFrame(adapter);
  if (frame.stability !== 'settled') return { ...frame, stability: frame.stability };
  const stability = frame.stability;
  let captures = frame.captures;
  for (const delayMs of BASELINE_CONFIRMATION_DELAYS_MS) {
    if (delayMs > 0) await sleep(delayMs);
    const shot = await captureShot(adapter);
    captures += 1;
    if (!shot.equals(frame.shot)) return { ...frame, stability, captures, confirmed: false };
  }
  return { ...frame, stability, captures, confirmed: true };
}

export const witnessScreen = (adapter: Pick<DeviceAdapter, 'viewport'>): Promise<DeviceScreen | undefined> =>
  adapter.viewport().catch(() => undefined);

/** The memoized screen goes stale after a fold or a size change, so a wider-than-screen refusal re-reads it once. */
export class ScreenWitness {
  #screen: DeviceScreen | undefined;
  #reread: string | undefined;

  private constructor(
    private readonly adapter: Pick<DeviceAdapter, 'viewport'>,
    screen: DeviceScreen | undefined,
  ) {
    this.#screen = screen;
  }

  static async read(adapter: Pick<DeviceAdapter, 'viewport'>): Promise<ScreenWitness> {
    return new ScreenWitness(adapter, await witnessScreen(adapter));
  }

  get screen(): DeviceScreen | undefined {
    return this.#screen;
  }

  async judge(tree: UiNode, size: TreeSize = treeSizeOf(tree)): Promise<WindowWidth> {
    let window = windowFor(tree, this.#screen, size);
    if (window.widerThanScreen !== true) return window;
    if (this.#reread === undefined) {
      try {
        this.#screen = await this.adapter.viewport({ fresh: true });
        this.#reread =
          'the device screen was read again just before this refusal, so the size above is the one it reports now, ' +
          'not a stale read';
      } catch (e) {
        this.#reread =
          `a fresh read of the device screen failed (${errorMessage(e)}), so a screen changed since the first ` +
          'read (a fold or unfold, `wm size`) cannot be ruled out; re-run';
      }
      window = windowFor(tree, this.#screen, size);
      if (window.widerThanScreen !== true) return window;
    }
    return { ...window, error: `${window.error} — ${this.#reread}` };
  }
}

export function measuredFrameFor(tree: UiNode, image: RgbaImage, screen?: DeviceScreen): MeasuredFrame {
  const size = treeSizeOf(tree);
  return { tree, image, scale: scaleFor(tree, image, screen, size), window: windowFor(tree, screen, size) };
}

type TreeSize = { size: ScreenSize; thrown?: undefined } | { size?: undefined; thrown: unknown };

function treeSizeOf(tree: UiNode): TreeSize {
  try {
    return { size: inferScreenSize(tree) };
  } catch (e) {
    return { thrown: e };
  }
}

function scaleFor(tree: UiNode, image: RgbaImage, screen: DeviceScreen | undefined, size: TreeSize): PngScale {
  if (size.thrown !== undefined) return { error: malformedTree('the png scale', size.thrown) };
  try {
    return pngScale(tree, image.width, image.height, screen, size.size);
  } catch (e) {
    return { error: malformedTree('the png scale', e) };
  }
}

const malformedTree = (what: string, e: unknown): string =>
  `${what} could not be derived from this tree: ${errorMessage(e)} — the tree is not well-formed; ` +
  'dump it with ui_snapshot and re-run, and keep the dump if it repeats';

function windowFor(tree: UiNode, screen: DeviceScreen | undefined, size: TreeSize): WindowWidth {
  if (size.thrown !== undefined) return { error: malformedTree('the window width', size.thrown) };
  try {
    return windowWidth(tree, screen, size.size);
  } catch (e) {
    return { error: malformedTree('the window width', e) };
  }
}

async function stableScreenshot(
  adapter: Pick<DeviceAdapter, 'screenshot' | 'capture' | 'viewport'>,
  deadline?: number,
  region?: SizedRegion,
): Promise<StableShot> {
  let previous = await captureShot(adapter);
  let captures = 1;
  let recaptureMs = 0;
  for (let i = 0; i < STABILITY_ATTEMPTS; i++) {
    if (deadline !== undefined && monotonicNow() + recaptureMs >= deadline) break;
    const started = monotonicNow();
    await sleep(STABILITY_DELAY_MS);
    const current = await captureShot(adapter);
    captures += 1;
    if (current.equals(previous)) return { shot: current, stability: 'settled', settledOver: 'screen', captures };
    if (region !== undefined) {
      if (await regionSettled(adapter, region, previous.tryDecode(), current.tryDecode())) {
        return { shot: current, stability: 'settled', settledOver: 'region', captures };
      }
    }
    // After the region check: its decode is part of what the next re-capture costs.
    recaptureMs = monotonicNow() - started;
    previous = current;
  }
  return { shot: previous, stability: captures < 2 ? 'unjudged' : 'moving', captures };
}


interface StabilityRegion {
  rect: Rect;
  tree: UiNode;
}

interface SizedRegion extends StabilityRegion {
  size: TreeSize;
}

/** Undefined also when the question cannot be answered: such a pair is never called settled. */
async function regionSettled(
  adapter: Pick<DeviceAdapter, 'viewport'>,
  region: SizedRegion,
  earlier: RawImage | undefined,
  later: RawImage | undefined,
): Promise<RawImage | undefined> {
  if (earlier === undefined || later === undefined) return undefined;
  if (earlier.width !== later.width || earlier.height !== later.height) return undefined;
  const screen = await witnessScreen(adapter);
  const scale = scaleFor(region.tree, later, screen, region.size);
  if (scale.error !== undefined) return undefined;
  const bounds = pngRegion(region.rect, scale.scale, later);
  if (bounds === undefined) return undefined;
  const stride = later.width * 4;
  for (let y = bounds.y0; y < bounds.y1; y++) {
    const from = y * stride + bounds.x0 * 4;
    const to = y * stride + bounds.x1 * 4;
    if (Buffer.compare(earlier.data.subarray(from, to), later.data.subarray(from, to)) !== 0) return undefined;
  }
  return later;
}

async function readTreeWithRetry(
  adapter: Pick<DeviceAdapter, 'uiTree'>,
  budget: { attempts: number; delayMs: number },
): Promise<UiNode> {
  let last: string | undefined;
  for (let i = 0; i < budget.attempts; i++) {
    if (i > 0) await sleep(budget.delayMs);
    let read: TreeRead;
    try {
      read = await readTreeOrMiss(adapter);
    } catch (e) {
      // Only a failure no wait cures throws here, so it is not retried.
      throw new Error(`UI tree read failed: ${errorMessage(e)}`, { cause: e });
    }
    if (read.tree !== undefined) return read.tree;
    last = read.error.message;
  }
  throw new Error(`UI tree read failed after ${budget.attempts} attempts: ${last ?? 'unknown error'}`);
}

/** Half-open. */
export interface EdgeBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PngRegion extends EdgeBounds {
  /** Share of the scaled rect's area off the png: 0 is fully on it. */
  clipped: number;
}

/** Math.round rounds half up where the Python original rounds half to even: kept, the fixtures pin it. */
export function pngRegion(
  rect: Rect,
  scale: number,
  png: { width: number; height: number },
  inset = 0,
): PngRegion | undefined {
  const x0 = Math.round(rect.x * scale);
  const y0 = Math.round(rect.y * scale);
  const x1 = Math.round((rect.x + rect.width) * scale);
  const y1 = Math.round((rect.y + rect.height) * scale);
  const on = clipTo({ x0, y0, x1, y1 }, { x0: 0, y0: 0, x1: png.width, y1: png.height });
  if (on === undefined) return undefined;
  const full = (x1 - x0) * (y1 - y0);
  const clipped = full > 0 ? 1.0 - (on.x1 - on.x0) * (on.y1 - on.y0) / full : 0.0;
  return { ...insetBy(on, inset, 'pixels'), clipped };
}

/**
 * Clip first: a rect running past the edge is sampled on the part that shows.
 * docs/bugs/2026-10-14-ios-color-assert-on-a-sliver-beneath-a-presented-sheet-measures-the-sheet-and-passes.md
 */
export function clipThenInset(rect: EdgeBounds, frame: EdgeBounds, inset: number, unit: 'pixels' | 'units'): EdgeBounds | undefined {
  const on = clipTo(rect, frame);
  return on === undefined ? undefined : insetBy(on, inset, unit);
}

function clipTo(rect: EdgeBounds, frame: EdgeBounds): EdgeBounds | undefined {
  const x0 = Math.max(rect.x0, frame.x0);
  const y0 = Math.max(rect.y0, frame.y0);
  const x1 = Math.min(rect.x1, frame.x1);
  const y1 = Math.min(rect.y1, frame.y1);
  return x1 <= x0 || y1 <= y0 ? undefined : { x0, y0, x1, y1 };
}

export function insetBy(bounds: EdgeBounds, inset: number, unit: 'pixels' | 'units'): EdgeBounds {
  const by = (size: number): number => (unit === 'pixels' ? Math.min(Math.floor(size * inset), Math.floor((size - 1) / 2)) : size * inset);
  const ix = by(bounds.x1 - bounds.x0);
  const iy = by(bounds.y1 - bounds.y0);
  return { x0: bounds.x0 + ix, y0: bounds.y0 + iy, x1: bounds.x1 - ix, y1: bounds.y1 - iy };
}
