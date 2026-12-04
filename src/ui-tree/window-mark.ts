import { sameRectWithinPixel, type DeviceAdapter, type FocusedWindow, type UiNode } from '../adapters/types.js';
import { dialectOf } from './dialect.js';
import { scrolls } from './scroll-containers.js';
import { findTarget, type Target } from './selectors.js';

/**
 * THE WINDOW MANAGER'S WORD AS A MARK (ADR 0018, "Android's window by the window manager's word"): the one place that
 * decides what the focused window the window manager types (`DeviceAdapter.focusedWindow`, adapters/android.ts) says of
 * a tree that lists the active window only and whose parser marked no window presented — a full-screen dialog Compose
 * lays between the bars, a Views dialog laid full screen, an expanded sheet with no scrim, or a plain screen; the dump
 * cannot tell them apart (adapters/android-tree-dialect.ts#presentedWindow's residuals).
 *
 * The word is tied to the dump by FRAME: the window's frame, clipped to the screen (adapters/android-wm.ts
 * #parseFocusedWindow: the dump clips the root, the window manager may lay a window a pixel past the screen's edge,
 * `1081` of a 1080 screen), must be the root's bounds, x, y, width and height each within a pixel
 * (types.ts#sameRectWithinPixel, rounding between two readers of one layout), or nothing is marked (a window opened or
 * closed between the dump and the read).
 * Then:
 * - `stacked` marks the root presented, as the parser marks a window it recognizes (`UiNode.presentation`): `screen`
 *   when the window spans the screen's width ("a sheet or modal"), `dialog` when it is narrower (a popup against an
 *   edge — one floating off both edges the parser has marked already). Decisions 3 and 4 then read it as they read the
 *   parser's: the wait names the layer, `scroll_until` sends no stroke but on the window's own scroll view;
 * - `screenAlone` marks the root `windowAlone`: the window is the app's screen alone (read through
 *   dialect.ts#TreeDialect.activeWindow);
 * - `unknown` leaves the tree as it was: the miss says the active-window hint.
 * The parser's own mark comes first: a marked tree is never asked. A departure from "the parser reads what ui-tree
 * never sees": this mark is set after the read, from a second call, because the dump holds no such fact.
 *
 * Asked on a MISS only, never per poll — the call is one adb round trip, about 26 ms (adapters/android.ts
 * #focusedWindow) — and the rule of when is here, in its two doors: `markedForMiss`, the last read of a wait that gave
 * up with its target in no read it can still type — never for a wait whose reply words no not-found (an `absent` check
 * still visible, an element found with the wrong content, a condition of no element: those callers hand no target), a
 * failed read, or a read that matched the target — a bare last read is asked like any other (ADR 0018 decision 5's A150
 * amendment: ui-tree/miss.ts#missOf decides what the word changes there); and `CallWindow`,
 * `scroll_until`'s before a stroke for a target its read does not hold. A flow's detect probe does not ask: it words no
 * miss. What a mark changes is asked only for a target the tree does not hold, so a misreading costs a refusal or a
 * stop, never a false `Tapped` (ADR 0018's invariant).
 */

/** A tree whose window the window manager may still type: it lists the active window only, and its parser marked none. */
const windowMayBeTyped = (tree: UiNode): boolean => dialectOf(tree).activeWindow === 'mayHide' && tree.presentation === undefined;

/** THE decision: `tree` marked by the window manager's word on its window (the module doc), or `tree` itself. Pure. */
export function markByWindow(tree: UiNode, window: FocusedWindow): UiNode {
  if (window.of === 'unknown' || !windowMayBeTyped(tree) || !sameRectWithinPixel(window.frame, tree.rect)) return tree;
  if (window.of === 'screenAlone') return { ...tree, windowAlone: true };
  // Screen-wide within the frame's own pixel of tolerance: a window 1079 wide of a 1080 screen spans it.
  return { ...tree, presentation: window.screen.width - window.frame.width <= 1 ? 'screen' : 'dialog' };
}

/**
 * The last read of a wait that gave up, as its miss judges it (ui-tree/miss.ts#missOf): marked by the window manager's
 * word — one call — when the read did not fail, holds no match of `missing` (the target whose not-found the reply
 * words) and is one the word may type; else the read as it was, and nothing asked. No `missing`, no ask: the reply words
 * no not-found.
 */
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

/**
 * One `scroll_until` call's word from the window manager: asked once per window — a read of a window the last word was
 * not asked for (`windowFrameOf`), which holds no match of the target — and every later read of that window marked by
 * it. A read of another window is one the word is not about: it is asked again, or (holding a match) left as it is.
 * A word that marked nothing of the read it was asked for (`unknown`: no focus in a transition; a frame not the
 * root's: a window opened or closed between the dump and the read) may be transient, so it is not kept: the next read
 * of that window asks once more, and that second word is kept whatever it says. At most one more ask a window (one adb
 * round trip, about 26 ms), and only where the first word marked nothing; a settled `unknown` is asked twice, never
 * more.
 */
export class CallWindow {
  private said: { frame: string; window: FocusedWindow; kept: boolean } | undefined;

  constructor(private readonly adapter: Pick<DeviceAdapter, 'focusedWindow'>) {}

  /** `tree` marked by the word on its window; `holdsTarget` — the call has matched the target, so no miss's word is asked for this read (asked only of a tree the word may type). */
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
 * WHICH WINDOW a read is, as `CallWindow` keeps a word for it: what the window lays OUTSIDE its scroll views — every
 * node no scroll view holds (scroll-containers.ts#scrolls; a scroll view itself counted by its frame, its content not),
 * in tree order, by role, identifier and rect; the root's bounds first among them. A scroll moves only what a scroll
 * view holds, so every read of one scroll_until call over one window gives the same frame; a window that opens or
 * closes between two reads gives another, even at the very same root bounds — a full-screen dialog laid over a screen
 * of the screen's size (the lab's dialog-views-fullscreen at `open`'s 1080x2220: decor, title and content frame where
 * the screen has its content alone). A word kept on the root's bounds alone would mark that dialog the app's screen
 * alone (the screen's `screenAlone`), and the screen beneath a dialog that closed `stacked` (the dialog's). Labels and
 * values are left out: a header that counts the rows shown, or a field's text, is the same window. Rects compare
 * exactly, not within a pixel as `markByWindow`'s frame does (types.ts#sameRectWithinPixel): Android's rects are whole
 * pixels, and a 1-px change outside the scroll views reads as another window, which costs one ask, never a wrong word.
 * What it costs: a read whose fixed part moves (a collapsing app bar, a list no scroll view lists, a node a pixel off)
 * is asked again, one adb round trip; and a window laid node for node as the one it covers, outside their scroll
 * views, is taken for it — the dump says nothing else of which window it lists.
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
