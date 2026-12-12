import type { Rect, ScrollAxis } from '../adapters/types.js';
import { dialectOf } from '../ui-tree/dialect.js';
import { nearestOf, type ScrollAxes } from '../ui-tree/scroll-clips.js';
import { quoted, type QuotedNode } from '../ui-tree/node-words.js';
import { findTarget, parseSelector, withArea, type Target } from '../ui-tree/selectors.js';
import type { TreeFacts } from './scroll-read.js';
import type { NamedNoRoom } from './stroke-plan.js';
import { axisOf, type Direction } from './swipe.js';

/**
 * `scroll_until`'s `within` (D78): the scroll view the caller names for the strokes to go over until the target is
 * first read — before that read the plan strokes the screen's main scroll view (scroll-read.ts#TreeFacts.mainScroller)
 * and the scroll views nested in it (interact/stroke-plan.ts#candidatesOf), so a row of a SIBLING list (the lab's
 * `scroll-bounded`: O and F, rows of `lower`, beside the larger `upper`) is never reached. Named here as the caller can
 * name it (ADR 0010's D78 amendment):
 * - a SELECTOR of exactly one node — a selector string (the MCP tool's), or an element spec (a flow's `scroll_until`,
 *   D81: matched as a step's `element` is, ui-tree/selectors.ts#findTarget, every field exact) — by one rule: the
 *   scroll view of that node's very rect (ui-tree/scroll-containers.ts#isScrollViewOf, through `Clips.axesOf` — the
 *   node itself when it scrolls, the list a wrapper is laid exactly over, and so too the list an unrelated overlay of
 *   its rect lies over: the rect is that scroll view's), else the NEAREST scroll view of the node, by the rule that
 *   takes a found target's (ui-tree/scroll-clips.ts#Clips.scrollViewsOf: Android's clipping ones, else every one that
 *   scrolls; one of no area passed over); a node under none is refused; its matches are the tap's, zero-area ones
 *   never named (interact/resolve.ts#preferred), with no interactive match preferred: several are refused, listed, and
 *   only 0×0 ones are absent, said so;
 * - a RECT, as ui_snapshot and a failure reply quote one: the listed scroll view of exactly that rect
 *   (ui-tree/scroll-clips.ts#Clips.axesOf finds it by scroll-containers.ts#isScrollViewOf, the test every remembered scroll
 *   view is found again by), so a rect a pixel off is none.
 * And refused when its scroll view is told to scroll only ACROSS the stroke with no scroll view nested in it that may
 * scroll along it (told along, or of unknown axis — D59b's nested candidates): a swipe over it would move nothing. A
 * scroll view of unknown axis proceeds. And (A221) when its top lies in iOS's home indicator zone — at or below the
 * gesture band's line (ui-tree/geometry.ts#gestureLine), above the gesture box's bottom: no swipe over it may touch
 * down above the line. One wholly off the screen below proceeds to the plan's `noRoom`, as before. One partly above the line
 * proceeds, the plan drawing its strokes above the line or refusing it `noRoom` (stroke-plan.ts#planStroke).
 *
 * Every refusal is `scroll_until`'s stop before any swipe (scroll-rounds.ts's `within` stop, its words
 * scroll-text.ts's) but `noRoom` (D80), which the stroke plan finds at any round and stops after the swipes sent: no
 * silent fallback to the main scroll view, nor to the gesture box whole — a caller who named a list and had another
 * stroked would read the exhausted reply as that list's. On a tree that lists no scroll view (idb's flat list,
 * dialect.ts#TreeDialect.ancestry) nothing can be named: refused whatever the form.
 *
 * Resolved ONCE, at the scroll's first read that reads a screen, not a bare one (scroll-rounds.ts#round), before any
 * swipe; the plan remembers the rect (stroke-plan.ts#nameScrollView). Pure: no adapter, no clock. Cost: a walk of the
 * tree for the selector, one for `axesOf`, one more for `scrollViewsOn` on a stale rect only. A flow names no rect (D81:
 * device-specific; its loader refuses one, flow/config.ts), so a flow's `within` takes the selector path only.
 */

/**
 * What the caller names: a selector of the scroll view or of an element inside it — a selector string or an element
 * spec (`Target`, the two forms a target is named in; a flow's is a spec, D81) — or the scroll view's rect.
 */
export type Within = Target | Rect;

/** A scroll view a stale rect's refusal offers in its place (`WithinRefusal`'s `stale`): `untold` when the tree does not tell its axis. */
export interface OfferedScrollView {
  readonly node: QuotedNode;
  readonly untold?: true;
}

/** Why a `within` names no scroll view to stroke — each with the facts its sentence quotes (scroll-text.ts#withinText). */
export type WithinRefusal =
  /** The selector matches several nodes with area, listed in tree order. */
  | { readonly of: 'ambiguous'; readonly matches: readonly QuotedNode[] }
  /** The selector matches no node with area: `zeroArea` when it matches nodes, every one of them 0×0. */
  | { readonly of: 'absent'; readonly zeroArea?: true }
  /** The selector's one match neither scrolls nor lies in anything that scrolls. */
  | { readonly of: 'unscrolled'; readonly node: QuotedNode }
  /**
   * No listed scroll view has exactly this rect: `views`, every scroll view a rect could name for a stroke on `axis` —
   * told to scroll on it, or of an axis the tree does not tell (`untold`), as the rect path itself accepts them — in
   * tree order (ui-tree/scroll-clips.ts#Clips.scrollViewsOn); `across`, how many more it lists, told to scroll across it.
   */
  | { readonly of: 'stale'; readonly axis: ScrollAxis; readonly views: readonly OfferedScrollView[]; readonly across: number }
  /** The named scroll view (`rect`) is told to scroll on `axis`, across a stroke `toward`, and holds none that may scroll along it. */
  | { readonly of: 'across'; readonly rect: Rect; readonly axis: ScrollAxis; readonly toward: Direction }
  /**
   * A221: the named scroll view (`rect`) has its top in iOS's home indicator zone — at or below the gesture band's top
   * line (`line`, ui-tree/geometry.ts#gestureLine) and above the gesture box's bottom — so it lies wholly at or below
   * the line, and every swipe over it would touch down where iOS may take the drag as going home or switching apps.
   * One whose top lies at or past the box's bottom is off the screen, not in the zone: the plan's `noRoom` says so.
   */
  | { readonly of: 'zone'; readonly rect: Rect; readonly line: number }
  /** The tree lists no scroll view (idb's flat list). */
  | { readonly of: 'untold' }
  /**
   * D80: the named scroll view, and every one nested in it, leaves no room for the round's stroke — the keyboard over
   * it, too little of it on the screen, or what is drawn over it — before a read has found the target: judged by the
   * stroke plan, every round, its measure taken there once and carried here whole (stroke-plan.ts#NamedNoRoom: the
   * side measured, its room, the floor), not here; never a stroke over the gesture box whole. `keyboard`, when the
   * keyboard is the measure's reason: its top and what the adapter hides it with (the round's applied cover's remedy),
   * for the way out's words.
   */
  | ({ readonly of: 'noRoom' } & NamedNoRoom);

/**
 * A `within` that names no scroll view to stroke (D78's stop before any swipe; interact/scroll-text.ts#scrollFailure),
 * the refusal's kind on it: a flow's `optional:` skips an `absent` one — the list, like an interstitial, may not be
 * on this screen — and fails on every other: an authoring error no screen cures (flow/engine.ts, D81), or, `noRoom`
 * (D80), a list that IS on this screen with no room to swipe it, which an earlier step must make.
 */
export class WithinRefusedError extends Error {
  constructor(
    message: string,
    readonly refused: WithinRefusal['of'],
  ) {
    super(message);
    this.name = 'WithinRefusedError';
  }
}

/**
 * A string `within` parsed as a selector (parseSelector compiles its regexes too) before the scroll reads anything
 * (interact/scroll.ts): a selector that does not parse throws `within <it>: <why>` — else it would throw from inside
 * the round, at the first read, without saying it was `within`'s. A rect has nothing to parse, nor has an element spec
 * (exact values only).
 */
export function checkWithin(within: Within): void {
  if (typeof within !== 'string') return;
  try {
    parseSelector(within);
  } catch (e) {
    // parseSelector throws Errors only.
    throw new Error(`within ${within}: ${(e as Error).message}`);
  }
}

/**
 * `within` read as a rect, not a selector (a string) nor an element spec (whose fields are strings, none of them
 * `x`).
 */
export const isRect = (within: Within): within is Rect => typeof within !== 'string' && 'x' in within;

/**
 * The scroll view `within` names on this read's tree, as a rect — or why none: `facts` the read's (its tree, scene and
 * the keyboard's own nodes), `direction` the caller's (where the content lies: the stroke's axis), `screen` the usable
 * screen clear of its system bands (the scroll views a stale rect's refusal names are those meeting it, as D76's are),
 * `zone` the home indicator zone on the round's gesture box, when the gesture band's line cuts it: that `line`
 * (ui-tree/geometry.ts#gestureLine) and the box's `bottom`.
 */
export function resolveWithin(facts: Pick<TreeFacts, 'tree' | 'scene' | 'reading'>, within: Within, direction: Direction, screen: Rect, zone?: { readonly line: number; readonly bottom: number }): { rect: Rect } | { refused: WithinRefusal } {
  if (!dialectOf(facts.tree).ancestry) return { refused: { of: 'untold' } };
  const { clips } = facts.scene;
  const way = axisOf(direction);
  let rect: Rect;
  let axes: ScrollAxes | undefined;
  if (isRect(within)) {
    rect = { x: within.x, y: within.y, width: within.width, height: within.height };
    axes = clips.axesOf(rect);
    if (axes === undefined) {
      const listed = clips.scrollViewsOn(screen, facts.reading.ofKeyboard);
      const views = listed.filter((v) => v.axis === undefined || v.axis === way).map((v): OfferedScrollView => ({ node: quoted(v.node), ...(v.axis === undefined && { untold: true as const }) }));
      return { refused: { of: 'stale', axis: way, views, across: listed.length - views.length } };
    }
  } else {
    const matched = findTarget(facts.tree, within);
    const found = withArea(matched);
    if (found.length === 0) return { refused: { of: 'absent', ...(matched.length > 0 && { zeroArea: true as const }) } };
    if (found.length > 1) return { refused: { of: 'ambiguous', matches: found.map(quoted) } };
    const [node] = found;
    // One rule: a scroll view of the match's very rect — the match itself, a wrapper laid exactly over its list, an
    // overlay of the list's rect — else its nearest scroll view; a match under none falls to its own rect, which no
    // scroll view has, and is refused.
    rect = { ...(clips.axesOf(node.rect) !== undefined ? node.rect : (nearestOf(clips.scrollViewsOf(node))?.rect ?? node.rect)) };
    axes = clips.axesOf(rect);
    if (axes === undefined) return { refused: { of: 'unscrolled', node: quoted(node) } };
  }
  const { axis, nested } = axes;
  if (axis !== undefined && axis !== way && !nested.some((n) => n.axis === undefined || n.axis === way)) return { refused: { of: 'across', rect, axis, toward: direction } };
  // A221: its top in the zone — at or below the line, above the box's bottom — so no stroke over it may touch down
  // above the line. A top at or past the bottom lies off the screen: the plan's `noRoom` measures it.
  if (zone !== undefined && rect.y >= zone.line && rect.y < zone.bottom) return { refused: { of: 'zone', rect, line: zone.line } };
  return { rect };
}
