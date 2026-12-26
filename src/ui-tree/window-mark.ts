import { sameRectWithinPixel, type DeviceAdapter, type FocusedWindow, type UiNode } from '../adapters/types.js';
import { dialectOf } from './dialect.js';
import { scrolls } from './scroll-containers.js';
import { findTarget, type Target } from './selectors.js';

/**
 * docs/adr/0018-a-later-stacked-screen-layer-covers-the-screen-beneath.md. Each ask is one adb round trip, so it is
 * made on a miss only.
 */

const windowMayBeTyped = (tree: UiNode): boolean => dialectOf(tree).activeWindow === 'mayHide' && tree.presentation === undefined;

export function markByWindow(tree: UiNode, window: FocusedWindow): UiNode {
  if (window.of === 'unknown' || !windowMayBeTyped(tree) || !sameRectWithinPixel(window.frame, tree.rect)) return tree;
  if (window.of === 'screenAlone') return { ...tree, windowAlone: true };
  // Two readers of one layout may round a pixel apart.
  return { ...tree, presentation: window.screen.width - window.frame.width <= 1 ? 'screen' : 'dialog' };
}

export async function markedForMiss(
  adapter: Pick<DeviceAdapter, 'focusedWindow'>,
  last: { readonly readError?: Error; readonly lastTree?: UiNode },
  missing: Target | undefined,
): Promise<UiNode | undefined> {
  const tree = last.lastTree;
  if (tree === undefined || last.readError !== undefined || missing === undefined || !windowMayBeTyped(tree) || adapter.focusedWindow === undefined) return tree;
  if (findTarget(tree, missing).length > 0) return tree;
  return markByWindow(tree, await adapter.focusedWindow());
}

/** A word that marked nothing may come from a window transition: it is asked once more, then kept. */
export class CallWindow {
  private said: { frame: string; window: FocusedWindow; kept: boolean } | undefined;

  constructor(private readonly adapter: Pick<DeviceAdapter, 'focusedWindow'>) {}

  async mark(tree: UiNode, holdsTarget: () => boolean): Promise<UiNode> {
    if (!windowMayBeTyped(tree) || this.adapter.focusedWindow === undefined) return tree;
    const said = this.said;
    const frame = windowFrameOf(tree);
    const sameWindow = said !== undefined && said.frame === frame;
    if (sameWindow && said.kept) return markByWindow(tree, said.window);
    if (holdsTarget()) return tree;
    const window = await this.adapter.focusedWindow();
    const marked = markByWindow(tree, window);
    this.said = { frame, window, kept: marked !== tree || sameWindow };
    return marked;
  }
}

/**
 * Only what lies outside the scroll views, so a scroll does not change it. The root bounds alone would take a
 * full-screen dialog for the screen beneath it.
 */
function windowFrameOf(tree: UiNode): string {
  const parts: string[] = [];
  const walk = (n: UiNode): void => {
    const { x, y, width, height } = n.rect;
    parts.push(`${n.role}\u0000${n.identifier ?? ''}\u0000${x},${y},${width},${height}`);
    if (!scrolls(n)) for (const child of n.children) walk(child);
  };
  walk(tree);
  return parts.join('\u0001');
}
