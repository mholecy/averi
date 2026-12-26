import { everyNode, rectArea, rectIntersection, type DeviceAdapter, type Point, type Rect, type UiNode } from '../adapters/types.js';
import { dialectOf } from '../ui-tree/dialect.js';
import { coverName, labelWords, outsideScrollViewText } from '../ui-tree/node-words.js';
import type { Look } from '../ui-tree/look.js';
import { isUnnamedWrapper } from '../ui-tree/placed.js';
import { nearestOf } from '../ui-tree/scroll-clips.js';
import { scrollAxis } from '../ui-tree/scroll-containers.js';
import { isInteractive, tapPoint } from '../ui-tree/selectors.js';
import { accessoryDismissButton } from '../ui-tree/soft-keyboard.js';
import { presentedRemedy } from '../ui-tree/remedy-text.js';
import { belowStatusBand, gestureLine } from '../ui-tree/geometry.js';
import { outsideItsScrollView, type TapStanding } from '../ui-tree/standing.js';
import { judgedScreen, type UsableScreen } from '../ui-tree/usable-screen.js';
import type { KeyboardDismissal } from './keyboard-model.js';
import { describeTarget, findTarget, type Ambiguity } from './resolve.js';
import { tapStandings } from './tap-judgement.js';
import { cutSliverText } from './target-text.js';

/**
 * Never a strategy: the keyboard's return key (labelled `done`, it submitted a login), or a tap on a blank point, which
 * WDA cannot tell from a tappable row (ADR 0022).
 */

export interface DismissalGround {
  readonly look: Look;
  readonly screen: UsableScreen | undefined;
  readonly ambiguous: Ambiguity;
  readonly target?: UiNode;
}

export type DismissalMove =
  | { readonly kind: 'tap'; readonly what: string; readonly at: Point }
  | { readonly kind: 'drag'; readonly what: string; readonly from: Point; readonly to: Point };

export interface DismissalStrategy {
  readonly name: string;
  choose(ground: DismissalGround): Promise<DismissalMove | { readonly skipped: string }>;
}

export const configuredStrategies = (configured: readonly KeyboardDismissal[]): readonly DismissalStrategy[] => configured.map(configuredStrategy);

export type NextMove = { readonly move?: { readonly move: DismissalMove; readonly rest: readonly DismissalStrategy[] }; readonly skipped: readonly string[] };

export async function nextMove(strategies: readonly DismissalStrategy[], ground: DismissalGround): Promise<NextMove> {
  const skipped: string[] = [];
  for (const [i, strategy] of strategies.entries()) {
    const chosen = await strategy.choose(ground);
    if ('skipped' in chosen) {
      skipped.push(`${strategy.name}: ${chosen.skipped}`);
      continue;
    }
    return { move: { move: chosen, rest: strategies.slice(i + 1) }, skipped };
  }
  return { skipped };
}

export function perform(adapter: Pick<DeviceAdapter, 'tap' | 'swipe'>, move: DismissalMove): Promise<void> {
  return move.kind === 'tap' ? adapter.tap(move.at.x, move.at.y) : adapter.swipe(move.from, move.to, dismissalDragMs(move));
}

export interface MoveWords {
  readonly moving: string;
  readonly moved: string;
  readonly at: string;
  readonly movingNoted: string;
  readonly movedNoted: string;
  readonly passive: string;
}

export function wordsOf(m: DismissalMove): MoveWords {
  if (m.kind === 'tap') {
    const at = `at ${pointText(m.at)}`;
    return { moving: `tapping ${m.what}`, moved: `tapped ${m.what}`, at, movingNoted: `tapping ${m.what}`, movedNoted: `tapped ${m.what}`, passive: `${m.what} was tapped ${at}` };
  }
  const way = m.to.y >= m.from.y ? 'down' : 'up';
  const at = `from ${pointText(m.from)} to ${pointText(m.to)}`;
  return {
    moving: `dragging ${m.what} ${way}`,
    moved: `dragged ${m.what} ${way}`,
    at,
    movingNoted: `dragging ${m.what} ${way} ${at}`,
    movedNoted: `dragged ${m.what} ${way} ${at}`,
    passive: `${m.what} was dragged ${way} ${at}`,
  };
}

const pointText = ({ x, y }: Point): string => `(${x},${y})`;

const describeDismissal = (d: KeyboardDismissal): string => (d.kind === 'tap' ? `tap ${describeTarget(d.target)}` : 'accessory');

function configuredStrategy(d: KeyboardDismissal): DismissalStrategy {
  return {
    name: describeDismissal(d),
    async choose({ look, screen, ambiguous }) {
      const { tree, reading: keyboard } = look;
      if (d.kind === 'accessory') {
        const button = accessoryDismissButton(tree);
        if (button === undefined) return { skipped: 'no accessory toolbar on screen' };
        return { kind: 'tap', what: `the accessory toolbar's ${button.label === null ? 'button' : labelWords(button)}`, at: tapPoint(button) };
      }
      const matches = findTarget(tree, d.target).filter((n) => rectArea(n.rect) > 0);
      const neutral = matches.filter((n) => !isInteractive(n));
      if (neutral.length === 0) {
        return {
          skipped:
            matches.length === 0
              ? 'not found'
              : `only interactive ${matches.length === 1 ? 'match' : 'matches'} (${matches.map((n) => n.role).join(', ')}) — a dismissal must be a non-interactive element`,
        };
      }
      if (neutral.length > 1 && ambiguous === 'refuse') return { skipped: `${neutral.length} matches` };
      const node = neutral[0];
      if (keyboard.ofKeyboard(node)) return { skipped: "the keyboard's own control" };
      if ((await keyboard.frameOver(tapPoint(node))).kind === 'covered') return { skipped: 'under the keyboard' };
      const unusable = whyNotTapped(await tapStandings(look, node, screen).full(), node);
      if (unusable !== undefined) return { skipped: unusable };
      return { kind: 'tap', what: neutral.length > 1 ? `${describeTarget(d.target)} (${neutral.length} matches, the first)` : describeTarget(d.target), at: tapPoint(node) };
    },
  };
}

/**
 * An interactive node the standing excuses as no cover would still be pressed by the tap, and reported as the dismissal
 * (ADR 0016).
 */
function whyNotTapped(standing: TapStanding, node: UiNode): string | undefined {
  if (standing.kind !== 'reachable' && standing.remedy.of === 'presented' && standing.remedy.layer !== undefined) return presentedRemedy('touch', standing.remedy.layer);
  switch (standing.kind) {
    case 'reachable': {
      if (standing.moved !== undefined) return `covered by ${coverName(standing.moved.cover.node)}`;
      const presses = standing.facts.centreExcused.filter(isInteractive).at(-1);
      return presses === undefined ? undefined : `covered by ${coverName(presses)}`;
    }
    case 'offScreen':
      if (outsideItsScrollView(standing)) return `${outsideScrollViewText(standing.scroller)} at (${standing.at.x},${standing.at.y})`;
      return `off screen at (${standing.at.x},${standing.at.y})`;
    case 'systemBar':
      return `off screen at (${standing.at.x},${standing.at.y})`;
    case 'covered':
      return `covered by ${coverName(standing.cover.node)}`;
    case 'cut':
      return cutSliverText(standing.cut, node.rect, standing.minPiece);
    case 'underKeyboard':
      return 'under the keyboard';
    default: {
      const unworded: never = standing;
      return unworded;
    }
  }
}

/**
 * Points: half the side of the square around the drag's start that must hold bare wrappers only, and the step between
 * the points tried.
 */
export const BLANK_MARGIN = 8;

/** Points: clear of where iOS starts its edge gestures (the back swipe). */
export const SCREEN_EDGE = 24;

/** Points per second: a scroll, not a flick, which would fling the target past where the drag lifts it. */
export const DRAG_SPEED = 240;

export const dismissalDragMs = (m: Extract<DismissalMove, { kind: 'drag' }>): number => Math.round((Math.abs(m.from.y - m.to.y) / DRAG_SPEED) * 1000);

/** Points: a drag of this length was measured to hide the keyboard (ADR 0022). */
export const DRAG_LENGTH = 120;

/** Points: a UIScrollView starts its pan only past a slop, so the content moves less than the finger (11 measured). */
export const PAN_SLOP = 16;

/** Upward only: at the top of a sheet's scroll view a downward drag dismisses the sheet. */
const THE_DRAG: DismissalStrategy = {
  name: 'a drag',
  async choose(ground) {
    const found = await blankPoint(ground);
    if ('skipped' in found) return found;
    if (scrollAxis(found.scroller, dialectOf(ground.look.tree).framesUnclipped) === 'horizontal') return { skipped: "the target's scroll view scrolls sideways" };
    const lift = Math.max(DRAG_LENGTH, found.centre.y - found.at.y + PAN_SLOP);
    const to = { x: found.at.x, y: Math.max(found.at.y - lift, found.top) };
    if (found.at.y - to.y < 2 * BLANK_MARGIN) return { skipped: 'no room to drag above the keyboard' };
    return { kind: 'drag', what: "the target's scroll view", from: found.at, to };
  },
};

/** Tried only after a configured move left the keyboard up (ADR 0022). */
export const AVERIS_OWN: readonly DismissalStrategy[] = [THE_DRAG];

interface BlankPoint {
  readonly at: Point;
  readonly scroller: UiNode;
  readonly top: number;
  readonly centre: Point;
}

/**
 * Bare is not inert: WDA lists a tappable row or an unlabelled Pressable as a bare container, so a drag may start here
 * but a tap must not.
 */
async function blankPoint({ look, screen, target }: DismissalGround): Promise<BlankPoint | { readonly skipped: string }> {
  if (target === undefined) return { skipped: 'no target to find it by' };
  const scroller = nearestOf(look.scene.clips.scrollViewsOf(target));
  const path = scroller === undefined ? undefined : pathTo(look.tree, scroller);
  if (scroller === undefined || path === undefined) return { skipped: 'no scroll view holds the target' };
  const standing = await tapStandings(look, target, screen).full();
  if (standing.kind !== 'reachable') return { skipped: `the target cannot be tapped where it stands (${whyNotTapped(standing, target) ?? standing.kind})` };
  const judged = judgedScreen(screen, look.tree);
  const box = judged.box;
  const top = belowStatusBand(box, judged).y;
  const cover = await look.reading.cover();
  const area = rectIntersection(scroller.rect, {
    x: box.x + SCREEN_EDGE,
    y: top,
    width: box.width - 2 * SCREEN_EDGE,
    height: Math.min(box.y + box.height, cover?.top.y ?? Infinity, gestureLine(box, judged) ?? Infinity) - top,
  });
  if (area === undefined) return { skipped: 'none of the target\'s scroll view lies above the keyboard' };
  const holds = new Set(path);
  const inside = new Set(everyNode(scroller));
  const blockers: Rect[] = [];
  const walk = (n: UiNode): void => {
    if (n.hidden === true || look.reading.ofKeyboard(n)) return;
    if (!holds.has(n) && rectArea(n.rect) > 0 && !(isUnnamedWrapper(n) && (n.children.length > 0 || inside.has(n)))) blockers.push(n.rect);
    for (const c of n.children) walk(c);
  };
  walk(look.tree);
  const clear = (p: Point): boolean => {
    const square = { x: p.x - BLANK_MARGIN, y: p.y - BLANK_MARGIN, width: 2 * BLANK_MARGIN, height: 2 * BLANK_MARGIN };
    return blockers.every((r) => rectIntersection(r, square) === undefined);
  };
  const bottom = area.y + area.height;
  const middle = Math.round(area.x + area.width / 2);
  const columns: number[] = [middle];
  for (let d = BLANK_MARGIN; middle - d >= area.x + BLANK_MARGIN || middle + d <= area.x + area.width - BLANK_MARGIN; d += BLANK_MARGIN) {
    if (middle - d >= area.x + BLANK_MARGIN) columns.push(middle - d);
    if (middle + d <= area.x + area.width - BLANK_MARGIN) columns.push(middle + d);
  }
  const rows: number[] = [];
  for (let y = area.y + BLANK_MARGIN; y <= bottom - BLANK_MARGIN; y += BLANK_MARGIN) rows.push(y);
  rows.reverse();
  for (const y of rows) for (const x of columns) if (clear({ x, y })) return { at: { x, y }, scroller, top: area.y, centre: tapPoint(target) };
  return { skipped: 'none in the target\'s scroll view above the keyboard' };
}

function pathTo(root: UiNode, node: UiNode): UiNode[] | undefined {
  if (root === node) return [root];
  for (const c of root.children) {
    const below = pathTo(c, node);
    if (below !== undefined) return [root, ...below];
  }
  return undefined;
}
