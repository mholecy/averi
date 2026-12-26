import type { Rect, ScrollAxis } from '../adapters/types.js';
import { dialectOf } from '../ui-tree/dialect.js';
import { nearestOf, type ScrollAxes } from '../ui-tree/scroll-clips.js';
import { quoted, type QuotedNode } from '../ui-tree/node-words.js';
import { findTarget, parseSelector, withArea, type Target } from '../ui-tree/selectors.js';
import type { TreeFacts } from './scroll-read.js';
import { axesAlong, type NamedNoRoom } from './stroke-plan.js';
import { axisOf, type Direction } from './swipe.js';

export type Within = Target | Rect;

/** `untold`: the tree does not tell its axis. */
export interface OfferedScrollView {
  readonly node: QuotedNode;
  readonly untold?: true;
}

export type WithinRefusal =
  | { readonly of: 'ambiguous'; readonly matches: readonly QuotedNode[] }
  | { readonly of: 'absent'; readonly zeroArea?: true }
  | { readonly of: 'unscrolled'; readonly node: QuotedNode }
  /** `across`: how many more scroll views are listed, told to scroll the other way. */
  | { readonly of: 'stale'; readonly axis: ScrollAxis; readonly views: readonly OfferedScrollView[]; readonly across: number }
  | { readonly of: 'across'; readonly rect: Rect; readonly axis: ScrollAxis; readonly toward: Direction }
  /** Every swipe over it would touch down in iOS's home indicator zone, whose top is `line`. */
  | { readonly of: 'zone'; readonly rect: Rect; readonly line: number }
  | { readonly of: 'untold' }
  | ({ readonly of: 'noRoom' } & NamedNoRoom);

export class WithinRefusedError extends Error {
  constructor(
    message: string,
    readonly refused: WithinRefusal['of'],
  ) {
    super(message);
    this.name = 'WithinRefusedError';
  }
}

export function checkWithin(within: Within): void {
  if (typeof within !== 'string') return;
  try {
    parseSelector(within);
  } catch (e) {
    throw new Error(`within ${within}: ${(e as Error).message}`);
  }
}

export const isRect = (within: Within): within is Rect => typeof within !== 'string' && 'x' in within;

/** docs/adr/0010 (D78) */
export function resolveWithin(facts: Pick<TreeFacts, 'tree' | 'scene' | 'reading'>, within: Within, direction: Direction, screen: Rect, zone?: { readonly line: number; readonly bottom: number }): { rect: Rect } | { refused: WithinRefusal } {
  if (!dialectOf(facts.tree).ancestry) return { refused: { of: 'untold' } };
  const { clips } = facts.scene;
  const way = axisOf(direction);
  let rect: Rect;
  let axes: ScrollAxes | undefined;
  if (isRect(within)) {
    rect = { x: within.x, y: within.y, width: within.width, height: within.height };
    axes = axesAlong(facts, rect, direction);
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
    // The match's very rect first: a wrapper or an overlay laid exactly over a list names that list.
    rect = { ...(clips.axesOf(node.rect) !== undefined ? node.rect : (nearestOf(clips.scrollViewsOf(node))?.rect ?? node.rect)) };
    axes = axesAlong(facts, rect, direction);
    if (axes === undefined) return { refused: { of: 'unscrolled', node: quoted(node) } };
  }
  const { axis, nested } = axes;
  if (axis !== undefined && axis !== way && !nested.some((n) => n.axis === undefined || n.axis === way)) return { refused: { of: 'across', rect, axis, toward: direction } };
  // A top at or past the bottom is off the screen: the stroke plan refuses that as `noRoom`.
  if (zone !== undefined && rect.y >= zone.line && rect.y < zone.bottom) return { refused: { of: 'zone', rect, line: zone.line } };
  return { rect };
}
