import type { DeviceScreen, UiNode } from '../adapters/types.js';
import { BARE_TREE_CONTENTS, isBareTree, listsPresentedAlone, PRESENTED_ALONE_CONTENTS, treeShape } from './bare-tree.js';
import { absentFromViewport, inferScreenSize } from './geometry.js';
import { usableScreenOf } from './usable-screen.js';

/**
 * What one tree says about one element question, in three values: `yes`,
 * `no`, or `unknown` — the tree is BARE (bare-tree.ts: only wrappers,
 * unlabeled decoration, or iOS's status bar and launch icon, a cold launch's
 * Android decor for ~9 s, WDA's 7-node splash, iOS 27's SpringBoard status
 * bar and launch icon for ~2 s, idb's read of an empty presented sheet (the
 * Application and its dismiss regions alone)) and the answer it would give is
 * the one a bare tree gives for ANY selector, so it says nothing about the
 * screen.
 *
 * A boolean cannot say it: were `absent` `absentFromViewport` alone, nothing
 * in a bare tree would match, so on the decor an `absent: true` detect would
 * say "already active", a `branch:` arm on it would be taken, a `wait:` on a
 * state detected by it would pass at once, and the absent assert would PASS,
 * all before the app had drawn a pixel. The flow engine's detect probe refuses to call a MISS
 * on a bare tree knowledge; a HIT on absence is the same miss read the other
 * way round, and is refused the same way.
 *
 * The rule, per leaf:
 * - present: a match is `yes` whatever else the tree holds (a selector that
 *   finds the thing has learned it is there); no match is `no` on a rendered
 *   tree and `unknown` on a bare one.
 * - absent: a match visible on the screen is `no` whatever the tree holds
 *   (the thing is there — the decor's own `content` is, for one); otherwise
 *   `yes` on a rendered tree and `unknown` on a bare one. "Gone or off
 *   screen" is absentFromViewport's meaning, asked of each box of the usable
 *   screen (`absenceVerdict`).
 * So a bare tree is asked only when the selector's answer is the one a bare
 * tree would give anyway — and a rendered tree never yields `unknown`: on
 * every screen an app has drawn, both questions answer as a boolean would.
 *
 * Here, in ui-tree/, rather than in flow/condition.ts beside the rest of
 * Condition's evaluation, because the verifier asks the absent half too and
 * `verify/` may not import `flow/` (ARCHITECTURE.md §2) — the same reason
 * absentFromViewport is in geometry.ts. The combinators (`any:`/`all:`,
 * `{ state }`) are averi.yaml vocabulary and stay in flow/condition.ts.
 */
export type Verdict = 'yes' | 'no' | 'unknown';

/**
 * isBareTree, asked once per tree object. It walks the whole tree, and a
 * condition with several leaves asks it of one tree several times — and
 * the detect probe asks again of a round that was not `yes` (flow/engine.ts
 * `detects`), so this is exported for it. Trees are fresh per read (both
 * adapters parse a fresh graph, the fakes clone), so an entry never outlives
 * the tree it describes; a tree is immutable once asked — nothing edits a
 * tree a poll has handed to a predicate.
 */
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

/**
 * Is the element gone or off the screen? `found` is what the selector matched in `tree`; `viewport` is the device's
 * size as the adapter read it (`DeviceAdapter.viewport()`), the panel as built.
 *
 * "The screen" is the usable screen (usable-screen.ts#usableScreenOf over `viewport` and the tree's
 * geometry.ts#inferScreenSize), not `viewport` raw: a phone held sideways reports its portrait size, and judged on it
 * a node at x 700 of a landscape 874 would pass as absent and one below the landscape bottom fail as still visible.
 * A match is visible when it meets ANY of the usable screen's `boxes` — the box either way up when the tree suggests
 * a turn it does not witness, so a guessed turn never makes a visible node absent. The raw `viewport` is the one box
 * when the tree cannot be sized (inferScreenSize throws: absence judged as on the panel as built, never a throw out of
 * a poll), and when there is no usable screen (a device of no size whose tree vouches for no window: nothing meets
 * it).
 */
export function absenceVerdict(found: readonly UiNode[], viewport: DeviceScreen, tree: UiNode): Verdict {
  const visible = found.length > 0 && screenBoxes(viewport, tree).some((box) => !absentFromViewport(found, box));
  if (visible) return 'no';
  return isBareTreeMemo(tree) ? 'unknown' : 'yes';
}

/**
 * The boxes absenceVerdict judges "visible" in: the usable screen's, else the raw viewport alone — each anchored at
 * the origin, as absentFromViewport reads a box. Asked only when the selector matched something: with no match there
 * is nothing to place, and the tree is not sized.
 */
function screenBoxes(viewport: DeviceScreen, tree: UiNode): readonly { width: number; height: number }[] {
  try {
    return usableScreenOf(viewport, inferScreenSize(tree))?.boxes ?? [viewport];
  } catch {
    return [viewport];
  }
}

/**
 * `the last UI tree read was bare, 7 nodes (roles: container ×6, image ×1)
 * holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon), so it could not decide this —
 * the screen had not rendered by the deadline; compare with screenshot, and
 * a longer timeout may be all it needs` — the whole note a poll that timed
 * out on an `unknown` puts beneath its headline, its advice included, in
 * the flow (a `wait:` or `branch:` step) and in verify (an absent assert).
 * A tree whose root is marked presented (bare-tree.ts#listsPresentedAlone)
 * holds bare-tree.ts#PRESENTED_ALONE_CONTENTS instead, on a rendered screen
 * no longer timeout changes: its advice is to close the layer.
 * One spelling for both layers, here beside the verdict it explains;
 * `timeout` is the field's name in an averi.yaml step and in an assert spec
 * alike. The ladder's "every UI
 * tree read was bare, the last one …" (flow/engine.ts describeUnreadCause)
 * is a different fact — a whole probe, not the last round — and keeps its
 * own sentence around the same shape.
 */
export const bareTimeoutNote = (tree: UiNode): string =>
  listsPresentedAlone(tree) ?
    `the last UI tree read was bare, ${treeShape(tree)} holding ${PRESENTED_ALONE_CONTENTS}, ` +
    'so it could not decide this — the screen is rendered and no longer timeout changes this read: close the layer, or compare with screenshot'
  : `the last UI tree read was bare, ${treeShape(tree)} holding ${BARE_TREE_CONTENTS}, ` +
    'so it could not decide this — the screen had not rendered by the deadline; ' +
    'compare with screenshot, and a longer timeout may be all it needs';
