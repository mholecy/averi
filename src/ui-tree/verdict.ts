import type { DeviceScreen, UiNode } from '../adapters/types.js';
import { isBareTree } from './bare-tree.js';
import { absentFromViewport, inferScreenSize } from './geometry.js';
import { usableScreenOf } from './usable-screen.js';

/**
 * A bare tree (a cold launch's decor, WDA's splash) matches no selector, so a miss on it is `unknown`, never absence.
 */
export type Verdict = 'yes' | 'no' | 'unknown';

/** Safe only while no tree is edited after its read. */
const bareMemo = new WeakMap<UiNode, boolean>();
export const isBareTreeMemo = (tree: UiNode): boolean => {
  let known = bareMemo.get(tree);
  if (known === undefined) bareMemo.set(tree, (known = isBareTree(tree)));
  return known;
};

export const presenceVerdict = (found: readonly UiNode[], tree: UiNode): Verdict =>
  found.length > 0 ? 'yes'
  : isBareTreeMemo(tree) ? 'unknown'
  : 'no';

/** Not judged on `viewport` itself: a phone held sideways still reports its portrait size. */
export function absenceVerdict(found: readonly UiNode[], viewport: DeviceScreen, tree: UiNode): Verdict {
  const visible = found.length > 0 && screenBoxes(viewport, tree).some((box) => !absentFromViewport(found, box));
  if (visible) return 'no';
  return isBareTreeMemo(tree) ? 'unknown' : 'yes';
}

function screenBoxes(viewport: DeviceScreen, tree: UiNode): readonly { width: number; height: number }[] {
  try {
    return usableScreenOf(viewport, inferScreenSize(tree))?.boxes ?? [viewport];
  } catch {
    return [viewport];
  }
}
