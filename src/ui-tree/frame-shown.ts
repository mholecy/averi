import { KEYBOARD_ROLE, type Rect } from '../adapters/types.js';
import { containsPoint, rectWithin, subtract } from './geometry.js';
import { bareFrame, ROUNDING } from './listed-beside.js';
import { wrapsSibling, type Placed } from './placed.js';
import { listsNestedReadingOrder } from './reading-order.js';
import { tapPoint } from './selectors.js';

const besideInRun = (frame: Placed, target: Placed, ancestry: boolean): boolean =>
  frame !== target &&
  frame.parent !== undefined &&
  frame.parent === target.parent &&
  listsNestedReadingOrder(frame.parent, ancestry) &&
  bareFrame(frame.node);

const coverAllOf = (rect: Rect, others: readonly Placed[]): boolean =>
  others.reduce<Rect[]>((left, p) => left.flatMap((piece) => subtract(piece, p.node.rect)), [rect]).every(({ width, height }) => Math.min(width, height) <= ROUNDING);

/** Not visible inside a visible target, with nothing else to explain it: a wrapper, not a cover (docs/adr/0019). */
export const unshownInside = (order: readonly Placed[], frame: Placed, target: Placed, ancestry: boolean): boolean =>
  frame.node.sourceVisible === false &&
  !frame.node.label &&
  !frame.node.value &&
  target.node.sourceVisible === true &&
  besideInRun(frame, target, ancestry) &&
  rectWithin(frame.node.rect, target.node.rect) &&
  !coverAllOf(frame.node.rect, inRunOf(order, target).filter((p) => p !== target && p !== frame && p.node.sourceVisible === true));

const inRunOf = (order: readonly Placed[], { parent }: Placed): readonly Placed[] => (parent === undefined ? [] : order.slice(parent.at + 1, parent.end));

export interface FramesOver {
  /** No moved tap may land under one, whatever explains the flag. */
  readonly frames: ReadonlySet<Placed>;
  /** Those that cover the target: nothing else explains why it is not visible. */
  readonly hiding: ReadonlySet<Placed>;
}

/**
 * Only for an accessibility element: React Native lists a plain View's own content beside it, so a frame over one may
 * be content (docs/adr/0019).
 */
export function framesOver(order: readonly Placed[], screen: Rect, target: Placed, ancestry: boolean, draws: (p: Placed) => boolean): FramesOver {
  const { node, parent } = target;
  if (node.sourceVisible !== false || node.sourceAccessible !== true || parent === undefined) return NO_FRAMES_OVER;
  const run = inRunOf(order, target);
  const shown = run.filter((p) => p !== target && p.node.sourceVisible === true);
  const frames = new Set(shown.filter((p) => besideInRun(p, target, ancestry) && rectWithin(node.rect, p.node.rect) && !wrapsSibling(node, p.node, ROUNDING)));
  if (frames.size === 0) return NO_FRAMES_OVER;
  const centre = tapPoint(node);
  let clipped = !containsPoint(screen, centre);
  for (let p: Placed | undefined = target.scroller; p !== undefined; p = p.scroller) clipped ||= !containsPoint(p.node.rect, centre);
  const past = order.filter((p) => p.node.sourceVisible !== false && (p.node.role === KEYBOARD_ROLE || (p.at >= parent.end && draws(p))));
  const explained = clipped || coverAllOf(node.rect, [...shown.filter((p) => !frames.has(p)), ...past]);
  return { frames, hiding: explained ? new Set() : frames };
}

export const NO_FRAMES_OVER: FramesOver = { frames: new Set(), hiding: new Set() };
