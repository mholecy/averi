import { everyNode, KEYBOARD_ROLE, rectArea, STRUCTURAL_ROLES, type Rect, type SoftKeyboard, type UiNode } from '../adapters/types.js';
import { rectIntersection, rectWithin } from './geometry.js';

/** Never `hidden`: an idb tree carries no keyboard mark, whatever the screen shows. */
export function keyboardInTree(tree: UiNode): SoftKeyboard {
  for (const n of everyNode(tree)) {
    if (n.role === KEYBOARD_ROLE && rectArea(n.rect) > 0) return { state: 'shown', frame: { ...n.rect } };
  }
  return { state: 'unknown' };
}

/**
 * idb marks no keyboard: its background is a screen-wide unlabelled node listed right AFTER the keys, while a sheet's
 * is listed before its rows. A key may overhang the screen's bottom, so nodes are judged by their part on the screen.
 * `to` is exclusive.
 */
export function flatListKeyboardBand(nodes: readonly UiNode[], screen: Rect, barLine: number): { readonly top: number; readonly from: number; readonly to: number; readonly at: number } | undefined {
  const bottom = screen.y + screen.height;
  for (let back = nodes.length - 1; back > 0; back--) {
    const node = nodes[back];
    const band = node.rect;
    if (!STRUCTURAL_ROLES.has(node.role) || node.label || band.x !== screen.x || band.width !== screen.width || band.y + band.height !== bottom || band.y < barLine) continue;
    const inside = (n: UiNode | undefined): boolean => {
      if (n === undefined) return false;
      const onScreen = rectIntersection(n.rect, screen);
      return onScreen !== undefined && rectWithin(onScreen, band);
    };
    let from = back;
    while (from > 1 && inside(nodes[from - 1])) from--;
    if (from === back) continue;
    let to = back + 1;
    while (inside(nodes[to])) to++;
    return { top: band.y, from, to, at: back };
  }
  return undefined;
}

function* markedNodes(
  tree: UiNode,
  ofKeyboard = false,
  underBand = false,
): Generator<{ node: UiNode; ofKeyboard: boolean; underBand: boolean }> {
  const here = ofKeyboard || tree.ofKeyboard === true;
  const banded = underBand || tree.role === KEYBOARD_ROLE;
  yield { node: tree, ofKeyboard: here, underBand: banded };
  for (const child of tree.children) yield* markedNodes(child, here, banded);
}

export function keyboardSideNodes(tree: UiNode): ReadonlySet<UiNode> {
  const out = new Set<UiNode>();
  for (const marked of markedNodes(tree)) if (marked.ofKeyboard) out.add(marked.node);
  return out;
}

/**
 * Not under the band, whose `done` is the return key and submits. The last button, as a UIToolbar lays its dismiss item
 * trailing.
 * docs/bugs/2026-10-05-ios-tap-lands-on-soft-keyboard.md
 */
export function accessoryDismissButton(tree: UiNode): UiNode | undefined {
  for (const { node, ofKeyboard, underBand } of markedNodes(tree)) {
    if (node.role !== 'toolbar' || !ofKeyboard || underBand || !(rectArea(node.rect) > 0)) continue;
    let last: UiNode | undefined;
    for (const d of everyNode(node)) if (d.role === 'button' && rectArea(d.rect) > 0) last = d;
    if (last !== undefined) return last;
  }
  return undefined;
}

export type DismissalMeans = 'back' | 'none';

export interface KeyboardRemedy {
  dismissal: DismissalMeans;
  advice?: string;
}

export const CANNOT_HIDE = 'this adapter cannot hide it on its own';

export function cannotHide(advice: string | undefined): string {
  return advice === undefined ? CANNOT_HIDE : `${CANNOT_HIDE} (${advice})`;
}
