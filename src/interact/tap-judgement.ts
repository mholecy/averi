import type { DeviceAdapter, Point, UiNode } from '../adapters/types.js';
import { rectText } from '../ui-tree/geometry.js';
import { coverText, nodeText, outsideScrollViewText } from '../ui-tree/node-words.js';
import type { CentreControl } from '../ui-tree/draw-order.js';
import { takesTap } from '../ui-tree/reading-order.js';
import type { KeyboardLine } from '../ui-tree/keyboard-position.js';
import { judgedWithOrder, type OrderEyes } from '../ui-tree/eyes.js';
import { ownContent, ownContentText } from '../ui-tree/listed-beside.js';
import type { Look, LookReading } from '../ui-tree/look.js';
import type { KeyboardReading } from '../ui-tree/keyboard-cover.js';
import { coverClause } from '../ui-tree/cover.js';
import { presentedOr } from '../ui-tree/remedy-text.js';
import { outsideItsScrollView, type Scene, type ScrollableRemedy, type SystemBar, type TapStanding } from '../ui-tree/standing.js';
import { pinnedUnder, underSystemBar } from '../ui-tree/system-bar.js';
import { judgedScreen, usableScreen, type UsableScreen } from '../ui-tree/usable-screen.js';
import type { KeyboardRemedy } from '../ui-tree/soft-keyboard.js';
import { describeTarget, type RefusedOnPresentElement, type Target } from './resolve.js';
import type { SeenLook } from './keyboard-model.js';
import { cutSliverText, hideClause, hideKeyboardHow, keyboardUp, underKeyboardText, type KeyboardUp } from './target-text.js';
import { touchRemedyText } from './touch-remedy.js';

/** The element was found, so an `optional:` step fails on these instead of skipping it. */
class PresentElementRefusal extends Error implements RefusedOnPresentElement {
  readonly refusedOnPresentElement = true;
}

export class OffScreenRefusal extends PresentElementRefusal {}

export class CoveredRefusal extends PresentElementRefusal {}

/** docs/adr/0013 */
export class ClippedRefusal extends PresentElementRefusal {}

export interface TapLook extends Pick<SeenLook, 'node'> {
  readonly look: Look<TapReading>;
}

export type TapReading = LookReading & Pick<KeyboardReading, 'remedy'>;

/** `first` uses only the tree's own keyboard line and asks no device; `full()` may ask for a keyboard reading. */
export interface TapStandings {
  readonly first: TapStanding;
  full(): Promise<TapStanding>;
}

export function tapStandings(look: Pick<Look, 'scene' | 'keyboard'>, node: UiNode, screen: UsableScreen | undefined): TapStandings {
  const { scene, keyboard } = look;
  const own = keyboard.line(node);
  const judged = (line: KeyboardLine | undefined): TapStanding => scene.standing(node, screen, { of: 'tap', ...(line !== undefined && { keyboardTop: line }) });
  let first: TapStanding | undefined;
  const firstOf = (): TapStanding => (first ??= judged(own));
  return {
    get first() {
      return firstOf();
    },
    async full() {
      const line = keyboard.line(node, await keyboard.readingLine());
      return line?.y === own?.y && line?.witnessed === own?.witnessed ? firstOf() : judged(line);
    },
  };
}

export interface TapAsks {
  readonly sent?: string;
  readonly eyes?: OrderEyes;
}

export interface TapJudge {
  readonly screen: UsableScreen | undefined;
  aim(): Promise<Aim>;
}

export interface Aim {
  point: Point;
  /** The clause after `Tapped <selector>`: `at (201,767) — its centre (201,780) is under …`. */
  moved?: string;
  /** The clause naming covers the eyes read as the target's own wrapper: the tap goes on all the same. */
  liesOn?: string;
  landsOn?: LandsOn;
}

export interface LandsOn {
  readonly said: string;
  readonly targetTakesTap?: true;
}

/** Only Android marks controls clickable; there an inner control takes the tap from the target. docs/adr/0015 */
function landsOnText(node: UiNode, centre: Point, { node: control, untold }: CentreControl): LandsOn {
  const on = `its centre (${centre.x},${centre.y}) is on ${nodeText(control)} inside it`;
  const said = control.clickable === true && untold !== true ? `${on}: the tap went to that` : on;
  if (!takesTap(node) || node.disabled) return { said };
  return { said: said === on ? `${on}, and either may have taken the tap` : said, targetTakesTap: true };
}

export const movedTapText = (what: string, moved: string): string => `${what} tapped ${moved}`;

/**
 * A centre on the screen but outside its scroll view is left to `aim`, after the keyboard guard: hiding the keyboard
 * may lay the scroll view out taller.
 */
type OffTheScreen = Extract<TapStanding, { kind: 'offScreen' | 'systemBar' }>;
const offTheScreen = (s: TapStanding): s is OffTheScreen => (s.kind === 'offScreen' || s.kind === 'systemBar') && !outsideItsScrollView(s);

/**
 * Refuses a point off the screen at once, so such a target costs no keyboard dismissal; cut and cover wait in `aim`,
 * for the look after the guard. The screen is read again before refusing: its size is memoized, and a fold or `wm size`
 * changes it.
 */
export async function judgeTap(adapter: Pick<DeviceAdapter, 'viewport'>, target: Target, { node, look }: TapLook, screen: UsableScreen | undefined, { sent, eyes }: TapAsks = {}): Promise<TapJudge> {
  const { scene } = look;
  const what = describeTarget(target);
  const told: Told = { node, scene, remedy: look.reading.remedy, refusal: (finding: string): string => (sent === undefined ? `${what} is ${finding}; nothing was tapped` : `${what} was not tapped: after ${sent}, it is ${finding}`) };
  const judge = (on: UsableScreen | undefined, standings: TapStandings): TapJudge => ({
    screen: on,
    async aim() {
      const judged = async ({ first, full }: TapStandings): Promise<TapStanding> => (!offTheScreen(first) && first.kind !== 'cut' && first.facts.centreCover !== undefined ? full() : first);
      const standing = await judgedWithOrder(look, node, eyes, (onLook) => judged(onLook === look ? standings : tapStandings(onLook, node, on)));
      const line = standing.kind === 'cut' && standing.cut.by !== undefined ? await look.keyboard.readingLine() : undefined;
      const aim = tapOutcome(standing, told, () => ({ judged: judgedScreen(on, look.tree) }), keyboardUp(line, look.reading.remedy));
      const own = ownContent(standing.facts.peersSeen ?? []).map(ownContentText);
      return own.length === 0 ? aim : { ...aim, liesOn: own.join('; ') };
    },
  });
  const first = tapStandings(look, node, screen);
  const firstStanding = first.first;
  if (!offTheScreen(firstStanding)) return judge(screen, first);
  const again = await usableScreen(adapter, look, { fresh: true });
  const second = tapStandings(look, node, again);
  const secondStanding = second.first;
  if (!offTheScreen(secondStanding)) return judge(again, second);
  const [judged, refused] = again === undefined && screen !== undefined ? [screen, firstStanding] : [judgedScreen(again, look.tree), secondStanding];
  const reread =
    again !== undefined && screen !== undefined && (again.box.width !== screen.box.width || again.box.height !== screen.box.height)
      ? ` (read again before refusing; it was ${screen.box.width}x${screen.box.height})`
      : '';
  throw offScreenRefusal(refused, told, { judged, reread });
}

interface Told {
  readonly node: UiNode;
  readonly scene: Scene;
  readonly remedy: KeyboardRemedy;
  readonly refusal: (finding: string) => string;
}

interface JudgedScreen {
  readonly judged: UsableScreen;
  readonly reread?: string;
}

/** `offScreen` arrives here only for a centre outside its scroll view: `judgeTap` has refused the others. */
function tapOutcome(standing: TapStanding, told: Told, refusedOn: () => JudgedScreen, keyboard?: KeyboardUp): Aim {
  const { centre } = standing.facts;
  switch (standing.kind) {
    case 'offScreen':
    case 'systemBar':
      throw offScreenRefusal(standing, told, refusedOn());
    case 'cut': {
      const cut = cutSliverText(standing.cut, told.node.rect, standing.minPiece, keyboard?.lineY);
      throw new ClippedRefusal(told.refusal(`${cut} — ${touchRemedyText(standing, keyboard)}`));
    }
    case 'reachable': {
      if (standing.moved === undefined) {
        const { centreControl } = standing.facts;
        if (centreControl === undefined) return { point: standing.at };
        return { point: standing.at, landsOn: landsOnText(told.node, centre, centreControl) };
      }
      const { at: point, moved } = standing;
      const above = moved.aboveKeyboard ? ' above the soft keyboard' : '';
      return {
        point,
        moved: `at (${point.x},${point.y}) — its centre (${centre.x},${centre.y}) is ${coverClause(moved.cover, { of: 'touch' })}; tapped the uncovered part ${moved.piece.width}x${moved.piece.height}${above}`,
      };
    }
    case 'covered': {
      const above = standing.aboveKeyboard ? ' above the soft keyboard' : '';
      const minPiece = standing.facts.minPiece;
      const named = (nodes: readonly UiNode[]): string => nodes.map((n) => coverText(n)).join(' and ');
      const before = standing.clearOf === undefined ? [] : [`${named(standing.clearOf)}, listed before it in reading order`];
      const controls = standing.offControls === undefined ? [] : [`${named(standing.offControls)}, which would take the tap`];
      const clear = [...before, ...controls].map((c) => ` clear of ${c}`).join(',');
      const shows =
        standing.largest === undefined
          ? `nothing of it shows${above}${clear}`
          : `only a ${standing.largest.width}x${standing.largest.height} part of it shows${above}${clear}, under the ${minPiece}x${minPiece} a tap may be moved to`;
      throw new CoveredRefusal(told.refusal(`${coverClause(standing.cover, { of: 'touch', centre })}; ${shows} — ${touchRemedyText(standing)}`));
    }
    case 'underKeyboard':
      throw new CoveredRefusal(
        told.refusal(`${underKeyboardText(centre, standing.line.y)}, where a tap presses the keyboard — ${presentedOr(standing.remedy, 'touch', () => `scroll_until it first, or ${hideIt(told.remedy)}`)}`),
      );
    default: {
      const unhandled: never = standing;
      return unhandled;
    }
  }
}

function offScreenRefusal(standing: OffTheScreen, { node, refusal }: Told, { judged, reread = '' }: JudgedScreen): OffScreenRefusal {
  if (standing.kind === 'systemBar') {
    const { edge } = standing.bar;
    return new OffScreenRefusal(refusal(`${underSystemBar(standing.at, standing.bar)} (rect ${rectText(node.rect)}) — ${presentedOr(standing.remedy, 'touch', (bar) => systemBarRemedy(edge, bar))}`));
  }
  const { at, visible } = standing;
  if (outsideItsScrollView(standing)) {
    const drawn =
      visible > 0
        ? `only ${Math.round(visible * 100)}% of it (rect ${rectText(node.rect)}) is drawn, and a tap goes to its centre — ${presentedOr(standing.remedy, 'touch', () => 'scroll_until it with fully: true first')}`
        : `nothing of it is drawn (rect ${rectText(node.rect)}) — ${presentedOr(standing.remedy, 'touch', () => 'scroll_until it first')}`;
    return new OffScreenRefusal(refusal(`${outsideScrollViewText(standing.scroller)} at (${at.x},${at.y}): ${drawn}`));
  }
  const size = `${judged.box.width}x${judged.box.height}`;
  const where = `at (${at.x},${at.y}) on a ${size} screen${judged.boxes.length > 1 ? ' either way up' : ''}${reread}`;
  const part =
    visible > 0
      ? ` — only ${Math.round(visible * 100)}% of it (rect ${rectText(node.rect)}) is on screen, and a tap goes to its centre — ${presentedOr(standing.remedy, 'touch', () => 'scroll_until it with fully: true first')}`
      : ` (rect ${rectText(node.rect)}) — ${presentedOr(standing.remedy, 'touch', () => 'scroll_until it first')}`;
  return new OffScreenRefusal(refusal(`off screen ${where}${part}`));
}

/** `stuck`: the tree (idb's flat list) does not tell whether it lies in a scroll view. */
function systemBarRemedy(edge: SystemBar['edge'], remedy: ScrollableRemedy): string {
  const pinned = `no scroll moves it out: ${pinnedUnder(edge)} — fix the layout, or tap something else`;
  if (remedy.of === 'scroll') return 'it lies in a scroll view — scroll_until it first, to move it out from under the bar';
  if (remedy.of === 'pinned') return `it lies in no scroll view, so ${pinned}`;
  return `if it lies in a scroll view, scroll_until it first, to move it out from under the bar; if not, ${pinned}`;
}

const hideIt = (remedy: KeyboardRemedy): string => hideClause(remedy, `hide the keyboard (${hideKeyboardHow(remedy)})`);
