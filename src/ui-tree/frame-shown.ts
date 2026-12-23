import { KEYBOARD_ROLE, STRUCTURAL_ROLES } from '../adapters/types.js';
import { containsPoint, rectWithin } from './geometry.js';
import { itemless, type Placed } from './placed.js';
import { listsNestedReadingOrder } from './reading-order.js';
import { tapPoint } from './selectors.js';

/**
 * WHAT THE SOURCE SHOWS OF A FRAME AND ITS SIBLING (types.ts#UiNode.sourceVisible: WDA's flag). In a nested run in reading
 * order (reading-order.ts#listsNestedReadingOrder) React Native's wrapper of a target and a cover over it can have the
 * same two frames: the lab's rn-wrapper H, in its slot, and K, under its cover. The flags of the two tell them apart
 * where they differ. Asked of a childless structural frame against a sibling target only; flags alike or unsaid say
 * nothing, and the shapes judge alone (placed.ts#FRAME_EXCUSES).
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

/**
 * `frame` is not visible and lies whole in the visible `target`: it draws nothing over it — a wrapper that starts inside
 * its content (rn-wrapper O).
 */
export const unshownInside = (frame: Placed, target: Placed, ancestry: boolean): boolean =>
  frame.node.sourceVisible === false && target.node.sourceVisible === true && besideInRun(frame, target, ancestry) && rectWithin(frame.node.rect, target.node.rect);

/**
 * The frames that HIDE `target`: each visible and holding it whole, while the target is not visible and nothing else says
 * why (rn-wrapper K, V, I). Their order against it stays untold (reading-order.ts#peersOf): the flag is one hit test's
 * word, and a screenshot may still show the target on top.
 *
 * Something else says why, and the frame is the target's own wrapper showing past it, when the target's centre lies off
 * the screen or past a scroll view that holds it; or under the keyboard's band, or a node past the run that draws there
 * (`draws`) — myport's login button under the keyboard's bar, its card's footer visible above that bar
 * (tests/fixtures/wda-source-myport-login-keyboard-bar.json); or when the target is a toolbar with nothing in it to show
 * (tests/fixtures/wda-capture-contacts-new-contact.json).
 */
export function hidingFrames(order: readonly Placed[], target: Placed, ancestry: boolean, draws: (p: Placed) => boolean): ReadonlySet<Placed> {
  const { node, parent } = target;
  if (node.sourceVisible !== false || parent === undefined) return NONE;
  const frames = order.slice(parent.at + 1, parent.end).filter((p) => p.node.sourceVisible === true && besideInRun(p, target, ancestry) && rectWithin(node.rect, p.node.rect));
  if (frames.length === 0 || itemless(node)) return NONE;
  const centre = tapPoint(node);
  const at = (p: Placed): boolean => containsPoint(p.node.rect, centre);
  for (let p: Placed | undefined = target.scroller; p !== undefined; p = p.scroller) if (!at(p)) return NONE;
  const elsewhere = !at(order[0]) || order.some((p) => at(p) && (p.node.role === KEYBOARD_ROLE || (p.at >= parent.end && draws(p))));
  return elsewhere ? NONE : new Set(frames);
}

const NONE: ReadonlySet<Placed> = new Set();
