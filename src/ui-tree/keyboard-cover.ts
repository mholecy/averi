import { type DeviceAdapter, type KeyboardPanels, type KeyboardWitness, type Point, type Rect, type SoftKeyboard, type UiNode } from '../adapters/types.js';
import { containsPoint, rectsOverlap } from './geometry.js';
import { keyboardInTree, keyboardSideNodes, type KeyboardRemedy } from './soft-keyboard.js';

export type FrameVerdict =
  | { kind: 'clear' }
  /** Fail open, but say so: a message must not claim what was not seen. */
  | { kind: 'unknown' }
  | { kind: 'covered'; frame: Rect };

export type Uncovered = Extract<FrameVerdict, { kind: 'clear' | 'unknown' }>;

/**
 * `confirmed`: the input method said shown, rather than could not be asked. `denied`: it said hidden, so the window
 * state is stale.
 */
export type KeyboardVerdict = Uncovered | { kind: 'covered'; frame: Rect; confirmed: boolean } | { kind: 'denied'; frame: Rect };

export type Covering = Extract<KeyboardVerdict, { frame: Rect }>;

export interface KeyboardCover {
  rects: readonly Rect[];
  /** The covered rect with the highest top edge; a tie keeps the band. */
  top: Rect;
  band: Rect;
  /** The strip below a floating keyboard's panels that it does not cover (docs/adr/0027). */
  gap?: Rect;
  remedy: KeyboardRemedy;
}

export const UNLOCATED_KEYBOARD =
  'the input method reports a soft keyboard shown, but the window state gives it no area on screen ' +
  '(one still coming up? not measured), so where it lies is unknown';

export interface KeyboardReading {
  /** `subject` is the node about to be acted on: nothing covers the keyboard's own UI, so it reads `unknown`. */
  over(point: Point, subject?: UiNode): Promise<KeyboardVerdict>;
  /** The frame alone, without the input method's word. */
  frameOver(point: Point, subject?: UiNode): Promise<FrameVerdict>;
  /** No witness: a measurement fails closed on the window state alone. */
  overlapping(rect: Rect, subject?: UiNode): Promise<Rect | undefined>;
  cover(): Promise<KeyboardCover | undefined>;
  /** True also when the input method cannot be asked. */
  corroborated(): Promise<boolean>;
  /** The window state reads hidden while the input method says shown. */
  unlocated(): Promise<boolean>;
  anywhere(): Promise<SoftKeyboard['state']>;
  ofKeyboard(node: UiNode): boolean;
  readonly remedy: KeyboardRemedy;
}

/** The window state stays stale for seconds after a navigating tap. `unknown` denies nothing. */
const witnessDenies = (witness: KeyboardWitness): boolean => witness === 'hidden';

function withPanels(keyboard: Extract<SoftKeyboard, { state: 'shown' }>, { panels, whole }: KeyboardPanels): WholeShown {
  // A rect dropped from a partly refused region may lie in the gap.
  return { ...keyboard, panels, gap: whole ? panelGap(keyboard.frame, panels) : undefined };
}

type WholeShown = Extract<SoftKeyboard, { state: 'shown' }> & { gap?: Rect };

const keyboardRects = (keyboard: Extract<SoftKeyboard, { state: 'shown' }>): readonly Rect[] => [keyboard.frame, ...(keyboard.panels ?? [])];

function panelGap(band: Rect, panels: readonly Rect[]): Rect | undefined {
  if (panels.length === 0) return undefined;
  const top = Math.max(...panels.map((r) => r.y + r.height));
  return top < band.y ? { x: band.x, y: top, width: band.width, height: band.y - top } : undefined;
}

function once<T>(ask: () => Promise<T>): () => Promise<T> {
  let asked: Promise<T> | undefined;
  return () => (asked ??= ask());
}

/** One moment's reading: each oracle call is asked at most once and kept, so build a fresh one after any wait. */
export function readKeyboard(adapter: Pick<DeviceAdapter, 'keyboard' | 'keyboardAdvice'>, tree?: UiNode): KeyboardReading {
  const oracle = adapter.keyboard;
  const remedy: KeyboardRemedy = oracle === undefined ? { dismissal: 'none', advice: adapter.keyboardAdvice } : { dismissal: 'back', advice: undefined };
  const inTree: SoftKeyboard = { state: 'unknown' };
  const state = once(async (): Promise<SoftKeyboard> => (oracle === undefined ? (tree === undefined ? inTree : keyboardInTree(tree)) : oracle.state()));
  let said: Promise<KeyboardWitness> | undefined;
  const witness = (): Promise<KeyboardWitness> => (said ??= oracle === undefined ? Promise.resolve('unknown') : oracle.witness());
  const whole = once(async (): Promise<Exclude<SoftKeyboard, { state: 'shown' }> | WholeShown> => {
    const keyboard = await state();
    if (oracle === undefined || keyboard.state !== 'shown') return keyboard;
    const answer = await oracle.panels(keyboard.frame);
    // An `unknown` word leaves the witness to be asked.
    if (answer.witness === 'shown' || answer.witness === 'hidden') said ??= Promise.resolve(answer.witness);
    return withPanels(keyboard, answer);
  });
  let sideNodes: ReadonlySet<UiNode> | undefined;
  const ofKeyboard = (node: UiNode): boolean => tree !== undefined && (sideNodes ??= keyboardSideNodes(tree)).has(node);

  const covering = async (hits: (covered: Rect) => boolean, subject: UiNode | undefined): Promise<Rect | 'clear' | 'unknown'> => {
    if (subject !== undefined && ofKeyboard(subject)) return 'unknown';
    const keyboard = await whole();
    if (keyboard.state === 'unknown') return 'unknown';
    return (keyboard.state === 'shown' ? keyboardRects(keyboard).find(hits) : undefined) ?? 'clear';
  };

  const frameOver = async (point: Point, subject?: UiNode): Promise<FrameVerdict> => {
    const hit = await covering((r) => containsPoint(r, point), subject);
    return typeof hit === 'string' ? { kind: hit } : { kind: 'covered', frame: hit };
  };

  return {
    frameOver,
    async over(point, subject) {
      const seen = await frameOver(point, subject);
      if (seen.kind !== 'covered') return seen;
      if (oracle === undefined) return { ...seen, confirmed: true };
      const said = await witness();
      return witnessDenies(said) ? { kind: 'denied', frame: seen.frame } : { ...seen, confirmed: said === 'shown' };
    },
    async overlapping(rect, subject) {
      const hit = await covering((r) => rectsOverlap(rect, r), subject);
      return typeof hit === 'string' ? undefined : hit;
    },
    async cover() {
      const keyboard = await whole();
      if (keyboard.state !== 'shown') return undefined;
      const rects = keyboardRects(keyboard);
      return { rects, top: rects.reduce((top, r) => (r.y < top.y ? r : top)), band: keyboard.frame, ...(keyboard.gap !== undefined && { gap: keyboard.gap }), remedy };
    },
    async corroborated() {
      if ((await state()).state !== 'shown') return false;
      return !witnessDenies(await witness());
    },
    async unlocated() {
      if ((await state()).state !== 'hidden') return false;
      return (await witness()) === 'shown';
    },
    async anywhere() {
      return (await state()).state;
    },
    ofKeyboard,
    remedy,
  };
}
