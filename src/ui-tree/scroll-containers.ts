import { everyNode, rectArea, sameRect, type Rect, type ScrollAxis, type UiNode } from '../adapters/types.js';

/**
 * Android's `scrollable="true"`: it can scroll now, and most of its descendants' rects are cut to it. No iOS node
 * clips.
 */
export function clips(n: UiNode): boolean {
  return n.clipsDescendants === true;
}

/** A classic Android list whose content fits does not clip, yet is still a scroll view. */
const SCROLLING_ROLES: ReadonlySet<string> = new Set(['scrollable', 'webview']);

export function scrolls(n: UiNode): boolean {
  return clips(n) || SCROLLING_ROLES.has(n.role);
}

export function showsScroller(tree: UiNode): boolean {
  for (const n of everyNode(tree)) if (scrolls(n)) return true;
  return false;
}

export function isScrollViewOf(n: UiNode, container: Rect): boolean {
  return scrolls(n) && sameRect(n.rect, container);
}

/** Undefined where the tree cannot tell: on cut frames the content's extent says nothing. */
export function scrollAxis(n: UiNode, unclipped: boolean): ScrollAxis | undefined {
  if (!scrolls(n)) return undefined;
  if (n.scrollAxis !== undefined) return n.scrollAxis;
  return unclipped ? contentAxis(n) : undefined;
}

/** Against the rounding of a frame. */
const PAST_FRAME = 1;

/** A bleed or a shadow reaches a few points past the frame; a content wrapper, or a card cut at the edge, far more. */
const STRADDLE_REACH = 1 / 4;

const spanOf = (r: Rect, axis: ScrollAxis): readonly [number, number] => (axis === 'horizontal' ? [r.x, r.x + r.width] : [r.y, r.y + r.height]);

const withinSpan = (frame: Rect, r: Rect, axis: ScrollAxis): boolean => {
  const [a0, a1] = spanOf(frame, axis);
  const [b0, b1] = spanOf(r, axis);
  return b0 < a1 - PAST_FRAME && b1 > a0 + PAST_FRAME;
};

function straddles(frame: Rect, r: Rect, axis: ScrollAxis): boolean {
  const [a0, a1] = spanOf(frame, axis);
  const [b0, b1] = spanOf(r, axis);
  const reach = Math.max(PAST_FRAME, (a1 - a0) * STRADDLE_REACH);
  return withinSpan(frame, r, axis) && (b1 > a1 + reach || b0 < a0 - reach);
}

/**
 * The next card of a carousel listed with no content wrapper. A drawer or swipe-action buttons are not of the size of
 * what lies inside.
 */
function runsPast(frame: Rect, siblings: readonly UiNode[], axis: ScrollAxis): boolean {
  const [a0, a1] = spanOf(frame, axis);
  const sized = siblings.filter((c) => rectArea(c.rect) > 0);
  return sized.some(({ rect: inner }) => {
    if (!withinSpan(frame, inner, axis)) return false;
    const [i0, i1] = spanOf(inner, axis);
    const gap = (i1 - i0) * STRADDLE_REACH;
    return sized.some(({ rect: outer }) => {
      const [o0, o1] = spanOf(outer, axis);
      const past = o0 >= a1 - PAST_FRAME || o1 <= a0 + PAST_FRAME;
      const sameSize = Math.abs(outer.width - inner.width) <= PAST_FRAME && Math.abs(outer.height - inner.height) <= PAST_FRAME;
      const after = o0 - i1 >= -PAST_FRAME && o0 - i1 <= gap;
      const before = i0 - o1 >= -PAST_FRAME && i0 - o1 <= gap;
      return outer !== inner && past && sameSize && (after || before);
    });
  });
}

export function contentAxis(n: UiNode, aside: (c: UiNode, parent: UiNode) => boolean = () => false): ScrollAxis | undefined {
  const content: UiNode[] = [];
  const families: (readonly UiNode[])[] = [];
  const readUnder = (parent: UiNode): void => {
    const family = parent.children.filter((c) => !aside(c, parent));
    families.push(family);
    for (const c of family) {
      if (rectArea(c.rect) > 0) content.push(c);
      if (!scrolls(c)) readUnder(c);
    }
  };
  readUnder(n);
  const runsOn = (axis: ScrollAxis): boolean => content.some((c) => straddles(n.rect, c.rect, axis)) || families.some((f) => runsPast(n.rect, f, axis));
  const pastX = runsOn('horizontal');
  const pastY = runsOn('vertical');
  return pastX === pastY ? undefined : pastX ? 'horizontal' : 'vertical';
}
