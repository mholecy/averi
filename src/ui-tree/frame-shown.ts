import { KEYBOARD_ROLE, STRUCTURAL_ROLES, type Rect } from '../adapters/types.js';
import { containsPoint, rectWithin, subtract } from './geometry.js';
import { ROUNDING } from './listed-beside.js';
import { wrapsSibling, type Placed } from './placed.js';
import { listsNestedReadingOrder } from './reading-order.js';
import { tapPoint } from './selectors.js';

/**
 * WHAT THE SOURCE SHOWS OF A FRAME AND ITS SIBLING (types.ts#UiNode.sourceVisible: WDA's flag). In a nested run in reading
 * order (reading-order.ts#listsNestedReadingOrder) React Native's wrapper of a target and a cover over it can have the
 * same two frames: the lab's rn-wrapper H, in its slot, and K, under its cover. The flags of the two tell them apart
 * where only one thing explains them. Asked of a childless structural frame against a sibling target only; where the
 * flags are alike, unsaid, or explained by something else too, they say nothing, and the shapes judge alone
 * (placed.ts#FRAME_EXCUSES).
 * docs/adr/0019-wda-hidden-subtrees-and-parked-cell-content.md (its amendment of 2026-12-23)
 */

/** `frame` is a childless structural node beside `target`, in a nested run in reading order. */
const besideInRun = (frame: Placed, target: Placed, ancestry: boolean): boolean =>
  frame !== target &&
  frame.parent !== undefined &&
  frame.parent === target.parent &&
  listsNestedReadingOrder(frame.parent, ancestry) &&
  STRUCTURAL_ROLES.has(frame.node.role) &&
  frame.node.children.length === 0;

/** `others` together lie over all of `rect`, to within strips ROUNDING wide: they alone explain that a node there is not visible. */
const over = (rect: Rect, others: readonly Placed[]): boolean =>
  others.reduce<Rect[]>((left, p) => left.flatMap((piece) => subtract(piece, p.node.rect)), [rect]).every(({ width, height }) => Math.min(width, height) <= ROUNDING);

/**
 * `frame` is not visible, has no label and no value, lies whole in the visible `target`, and nothing else shown beside them lies over
 * all of it: it draws nothing over the target — a wrapper that starts inside its content (rn-wrapper O). With such a node
 * it may be a cover filled by its own content; with a label or a value it is content itself. Only the run is asked what hides it: a
 * bare frame that draws and is hidden by something past the run, or unlisted, is taken for a wrapper.
 */
export const unshownInside = (order: readonly Placed[], frame: Placed, target: Placed, ancestry: boolean): boolean =>
  frame.node.sourceVisible === false &&
  !frame.node.label &&
  !frame.node.value &&
  target.node.sourceVisible === true &&
  besideInRun(frame, target, ancestry) &&
  rectWithin(frame.node.rect, target.node.rect) &&
  !over(frame.node.rect, inRunOf(order, target).filter((p) => p !== target && p !== frame && p.node.sourceVisible === true));

/** What the run of `target` lists, at any depth. */
const inRunOf = (order: readonly Placed[], { parent }: Placed): readonly Placed[] => (parent === undefined ? [] : order.slice(parent.at + 1, parent.end));

/** The frames beside a target that hold it whole and are shown where it is not, and what they are to it. */
export interface FramesOver {
  /** No moved tap may land under one (draw-order.ts#Exposure.aimedClearOf), whatever explains the flag. */
  readonly frames: ReadonlySet<Placed>;
  /** Those of them that HIDE the target, nothing else explaining the flag: covers, their order untold (reading-order.ts#peersOf). */
  readonly hiding: ReadonlySet<Placed>;
}

/**
 * The frames over `target` (`FramesOver`): each visible, holding it whole and reaching beyond it, while the target is
 * an accessibility element (types.ts#UiNode.sourceAccessible) and not visible (rn-wrapper K, V, I). React Native lists
 * nothing of such an element's beside it, so the frame is no content of the target's — as O is of `O.slot`, a plain
 * View. A frame that reaches beyond it by ROUNDING at most is not told from one.
 *
 * They hide it unless something else explains the flag, the frame then being maybe its own wrapper: the target's centre
 * lies off the screen or past a scroll view that holds it; or other visible nodes of the run, the keyboard, and nodes
 * past the run that draw there (`draws`) lie over all of it together. A button over its centre alone does not.
 */
export function framesOver(order: readonly Placed[], target: Placed, ancestry: boolean, draws: (p: Placed) => boolean): FramesOver {
  const { node, parent } = target;
  if (node.sourceVisible !== false || node.sourceAccessible !== true || parent === undefined) return NO_FRAMES_OVER;
  const run = inRunOf(order, target);
  const shown = run.filter((p) => p !== target && p.node.sourceVisible === true);
  const frames = new Set(shown.filter((p) => besideInRun(p, target, ancestry) && rectWithin(node.rect, p.node.rect) && !wrapsSibling(node, p.node, ROUNDING)));
  if (frames.size === 0) return NO_FRAMES_OVER;
  const centre = tapPoint(node);
  let clipped = !containsPoint(order[0].node.rect, centre);
  for (let p: Placed | undefined = target.scroller; p !== undefined; p = p.scroller) clipped ||= !containsPoint(p.node.rect, centre);
  const past = order.filter((p) => p.node.sourceVisible !== false && (p.node.role === KEYBOARD_ROLE || (p.at >= parent.end && draws(p))));
  const explained = clipped || over(node.rect, [...shown.filter((p) => !frames.has(p)), ...past]);
  return { frames, hiding: explained ? new Set() : frames };
}

/** No frame over the target. */
export const NO_FRAMES_OVER: FramesOver = { frames: new Set(), hiding: new Set() };
