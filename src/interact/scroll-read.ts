import { isTyped, type DeviceScreen, type Rect, type ScrollAxis, type UiNode } from '../adapters/types.js';
import { axisOfEdge, rectIntersection, rectWithin, screenOf, type Edge } from '../ui-tree/geometry.js';
import { toldFrame, type Clips } from '../ui-tree/scroll-clips.js';
import type { Cover } from '../ui-tree/cover.js';
import type { SurfaceFinding } from '../ui-tree/eyes.js';
import type { KeyboardCover } from '../ui-tree/keyboard-cover.js';
import { coverLine, type KeyboardLine } from '../ui-tree/keyboard-position.js';
import { lookAt, lookTold, type Look } from '../ui-tree/look.js';
import { sheetDetent, showsProgress, treeFingerprint, type SheetDetent } from '../ui-tree/screen-identity.js';
import type { SeenOrder } from '../ui-tree/seen-order.js';
import type { KeyboardRemedy } from '../ui-tree/soft-keyboard.js';
import { keyboardUp, type KeyboardUp } from './target-text.js';
import type { CarriedUnder } from './motion-ledger.js';
import { inferredAlong, type CallMotion } from './unfit-axis.js';
import { bandRect, farEdgeFrames, type Scene, type ScrollViewCut, type Standing, type StandingFacts, type SystemBar, type TouchPurpose } from '../ui-tree/standing.js';
import type { UsableScreen } from '../ui-tree/usable-screen.js';

export type Since = 'start' | 'stroke' | 'settle';

export interface RoundRead {
  /** Never mutated once handed in: the re-entry after an `ask` derives its facts again. */
  tree: UiNode;
  found: readonly UiNode[];
  cover?: KeyboardCover;
  ofKeyboard: (node: UiNode) => boolean;
  remedy: KeyboardRemedy;
  seen?: SeenOrder;
}

export interface TreeFacts extends Look<Pick<RoundRead, 'ofKeyboard'>> {
  mainScroller(along: ScrollAxis): Rect | undefined;
  fingerprint: string;
  loading: boolean;
  detent: SheetDetent | undefined;
}

function factsOf({ tree, ofKeyboard, seen }: Pick<RoundRead, 'tree' | 'ofKeyboard' | 'seen'>): TreeFacts {
  const look = seen === undefined ? lookAt(tree, { ofKeyboard }) : lookTold({ tree, reading: { ofKeyboard } }, seen);
  // Getters: a spread would derive every member at once.
  const main = new Map<ScrollAxis, Rect | undefined>();
  return {
    tree,
    reading: look.reading,
    get scene() {
      return look.scene;
    },
    get keyboard() {
      return look.keyboard;
    },
    mainScroller(along) {
      if (!main.has(along)) main.set(along, mainScrollerOf(tree, look.scene, ofKeyboard, along));
      return main.get(along);
    },
    fingerprint: treeFingerprint(tree),
    loading: showsProgress(tree),
    detent: sheetDetent(tree),
  };
}

/** None under a typed layer (an alert): it takes every touch and is no list. */
export function mainScrollerOf(tree: UiNode, scene: Pick<Scene, 'clips' | 'order'>, ofKeyboard: (node: UiNode) => boolean, along: ScrollAxis): Rect | undefined {
  const answer = scene.clips.mainScrollViews(screenOf(tree), ofKeyboard);
  switch (answer.kind) {
    case 'clipping':
      return { ...answer.view.rect };
    case 'drawn': {
      const { topmost, alone } = scene.order.presentation;
      if ([topmost, alone].some((layer) => layer !== undefined && isTyped(layer.kind))) return undefined;
      const main = [...answer.views, ...answer.bare.filter((v) => v.axis === along).map((v) => v.node)].find((n) => scene.order.presentedOver(n) === undefined);
      return main === undefined ? undefined : { ...main.rect };
    }
    case 'none':
    case 'untold':
      return undefined;
  }
}

/**
 * Only the `y` of `topCover` is a cut: a floating panel is neither full width nor at the bottom.
 * docs/adr/0027-a-floating-keyboards-panel-gap-is-the-apps-screen.md
 */
export interface AppliedKeyboard {
  topCover: Rect;
  above: DeviceScreen | undefined;
  gap?: Rect;
  remedy: KeyboardRemedy;
  line: KeyboardLine;
}

export const keyboardUpOf = ({ line, remedy }: AppliedKeyboard): KeyboardUp => keyboardUp(line, remedy);

export interface Judged {
  node: UiNode;
  under?: AppliedKeyboard;
  standing: Standing;
}

type StopOf = Exclude<TouchPurpose['of'], 'tap'>;

export interface ReadJudgement {
  readonly facts: TreeFacts;
  readonly best: Judged | undefined;
  readonly cover: AppliedKeyboard | undefined;
  /** Set also when not applied; never idb's band. */
  readonly offered: AppliedKeyboard | undefined;
  readonly frames: readonly Rect[];
  /** `frames` without the cut at the navigation band. */
  readonly uncutFrames: readonly Rect[];
  readonly strokeKeyboard: KeyboardUp | undefined;
}

/**
 * The witness is asked on every read that needs it, never remembered: a scroll can hide the keyboard and leave
 * Android's window state stale.
 */
export function judgeRead(read: RoundRead, screen: UsableScreen, fully: boolean, corroborated?: boolean): { ask: 'witness' } | ReadJudgement {
  const viewport = screen.box;
  const { found } = read;
  const stop: StopOf = fully ? 'fully' : 'stop';
  const offered = offeredKeyboard(read.cover, viewport);
  const facts = factsOf(read);
  const whole = judgeOver(found, screen, facts, stop);
  const position = facts.keyboard;
  const band = offered !== undefined ? undefined : bandKeyboardOf(position.line(), viewport, read.remedy);
  const applied = offered ?? band;
  let cover: AppliedKeyboard | undefined;
  let best = whole;
  if (applied !== undefined) {
    const covered = judge(found, screen, facts, stop, { cover: applied, owns: position.owns });
    // Moot: the match stops the round the same way with or without the keyboard.
    const moot = endsClean(whole) && sameJudgement(whole, covered);
    if (!moot) {
      // idb's band is read off this very tree: there is no witness to ask.
      if (offered === undefined) {
        cover = applied;
        best = covered;
      } else {
        if (corroborated === undefined) return { ask: 'witness' };
        if (corroborated) {
          cover = offered;
          best = covered;
        }
      }
    }
  }
  const { frames, uncutFrames } = farEdgeFrames(screen, best?.standing, cover?.above);
  return { facts, best, cover, offered, frames, uncutFrames, strokeKeyboard: keyboardUp(strokeLine(cover, facts), cover?.remedy ?? read.remedy) };
}

function offeredKeyboard(shown: KeyboardCover | undefined, viewport: DeviceScreen): AppliedKeyboard | undefined {
  if (shown === undefined) return undefined;
  // A floating panel's top, not the inset band's: docs/bugs/2026-10-05-android-floating-gboard-keyboard.md
  const topCover = shown.top;
  if (topCover.y >= viewport.height) return undefined;
  return { topCover, above: aboveTop(topCover.y, viewport), ...(shown.gap !== undefined && { gap: shown.gap }), remedy: shown.remedy, line: coverLine(shown) };
}

/** docs/adr/0006-idb-keyboard-band-is-a-keyboard-line.md */
function bandKeyboardOf(line: KeyboardLine | undefined, viewport: DeviceScreen & { x: number; y: number }, remedy: KeyboardRemedy): AppliedKeyboard | undefined {
  if (line === undefined || line.y >= viewport.y + viewport.height) return undefined;
  const topCover = bandRect(line, viewport);
  return { topCover, above: aboveTop(line.y, viewport), remedy, line };
}

const aboveTop = (y: number, viewport: DeviceScreen): DeviceScreen | undefined => (y <= 0 ? undefined : { width: viewport.width, height: y });

/**
 * idb's band counts even when moot: a stroke that starts on it presses a key.
 * docs/bugs/2026-10-09-ios-idb-scroll-stroke-starts-on-the-soft-keyboard.md
 */
export function strokeLine(cover: AppliedKeyboard | undefined, facts: Pick<TreeFacts, 'keyboard'>): KeyboardLine | undefined {
  return facts.keyboard.line(undefined, cover?.line);
}

function judge(
  found: readonly UiNode[],
  frame: UsableScreen,
  facts: Pick<TreeFacts, 'scene'>,
  stop: StopOf,
  cover?: { cover: AppliedKeyboard; owns: (node: UiNode) => boolean },
): Judged | undefined {
  const scored = found.map((node): Judged => {
    const under = cover === undefined || cover.owns(node) ? undefined : cover.cover;
    const gapped = under === undefined ? undefined : inGap(node, frame, facts, stop, under);
    if (gapped !== undefined) return { node, standing: gapped };
    const standing = facts.scene.standing(node, frame, { of: stop, ...(under !== undefined && { keyboardTop: under.line }) });
    return { node, ...(under !== undefined && { under }), standing };
  });
  return scored.sort((a, b) => better(a, b))[0];
}

/**
 * Only a clean stop counts in the gap; otherwise the judgement above the keyboard stands.
 * docs/adr/0027-a-floating-keyboards-panel-gap-is-the-apps-screen.md
 */
function inGap(node: UiNode, frame: UsableScreen, facts: Pick<TreeFacts, 'scene'>, stop: StopOf, { gap }: AppliedKeyboard): Standing | undefined {
  if (gap === undefined || !rectWithin(node.rect, gap)) return undefined;
  const box = rectIntersection(gap, frame.box);
  if (box === undefined) return undefined;
  const standing = facts.scene.standing(node, { ...frame, box, boxes: [box] }, { of: stop });
  return stops({ node, standing }) && standing.facts.visible === 1 && standing.facts.clipped.length === 0 ? standing : undefined;
}

function judgeOver(found: readonly UiNode[], frame: UsableScreen, facts: Pick<TreeFacts, 'scene'>, stop: StopOf): Judged | undefined {
  return frame.boxes
    .map((box) => judge(found, { ...frame, box }, facts, stop))
    .reduce<Judged | undefined>((best, j) => (j !== undefined && (best === undefined || better(j, best) < 0) ? j : best), undefined);
}

/**
 * A match that stops comes first even if less of it shows: one with a covered centre must not hide one the next tap
 * would hit.
 */
function better(a: Judged, b: Judged): number {
  return Number(stops(b)) - Number(stops(a)) || b.standing.facts.shows - a.standing.facts.shows;
}

export const fullyClaimed = ({ clipped, covered }: { readonly clipped: readonly unknown[]; readonly covered: boolean }): boolean => clipped.length === 0 && !covered;

/** The rounding of the source's bounds, in its frame units. */
export const FIT_ROOM_PX = 1;

export interface DrawnScrollView {
  readonly node: UiNode;
  readonly axis: ScrollAxis | undefined;
}

/** The drawn frame's scrollers, not `scrollViewsOf`: a list whose content fits still limits the room. */
export function drawnScrollViews(clips: Pick<Clips, 'drawnIn' | 'axesOf'>, node: UiNode): DrawnScrollView[] {
  return (toldFrame(clips.drawnIn(node))?.scrollers ?? []).map((scroller) => ({ node: scroller, axis: clips.axesOf(scroller.rect)?.axis }));
}

/**
 * No stroke lands on the one offset that could show such a target whole.
 * docs/adr/0021-scroll-until-turns-once-at-a-proven-end.md
 */
export interface Unfit {
  readonly along: ScrollAxis;
  readonly size: number;
  readonly scrollView: UiNode;
  readonly inferred?: true;
}


export const SPAN: Readonly<Record<ScrollAxis, { readonly at: 'x' | 'y'; readonly extent: 'width' | 'height' }>> = {
  vertical: { at: 'y', extent: 'height' },
  horizontal: { at: 'x', extent: 'width' },
};

export const unfitRoom = ({ along, scrollView }: Unfit): number => scrollView.rect[SPAN[along].extent];

/**
 * Undefined where the keyboard, a system band or an outer scroll view cuts the frame shorter: that may still move away,
 * and the target may yet fit.
 */
export function unfitAlong(facts: Pick<StandingFacts, 'clipped' | 'unknownPast' | 'drawn' | 'screen'>, rect: Rect, views: readonly DrawnScrollView[], call: CallMotion): Unfit | undefined {
  const { drawn, screen, clipped, unknownPast = [] } = facts;
  if (drawn === undefined) return undefined;
  for (const along of ['vertical', 'horizontal'] as const) {
    const on = (edge: Edge): boolean => axisOfEdge(edge) === along;
    const { at, extent } = SPAN[along];
    const judgedInDrawn = screen[at] === drawn[at] && screen[extent] === drawn[extent];
    if (!clipped.some(on) || unknownPast.some(on) || !judgedInDrawn) continue;
    const roomGiver = views.reduce<DrawnScrollView | undefined>((least, v) => (least === undefined || v.node.rect[extent] < least.node.rect[extent] ? v : least), undefined);
    if (roomGiver === undefined) continue;
    const inferred =
      roomGiver.axis === undefined && inferredAlong({ ...call, along, roomGiver: roomGiver.node, nearest: views[0]?.node, clipped, unknownPast, drawn });
    if (roomGiver.axis !== along && !inferred) continue;
    const room = roomGiver.node.rect[extent];
    if (drawn[extent] >= room - FIT_ROOM_PX && rect[extent] >= room - FIT_ROOM_PX) return { along, size: rect[extent], scrollView: roomGiver.node, ...(inferred && { inferred: true as const }) };
  }
  return undefined;
}

export function stops(j: Judged): boolean {
  return j.standing.kind === 'reachable';
}

export type ClipCause = { of: 'keyboard'; keyboard: AppliedKeyboard } | { of: 'scrollView'; cut: ScrollViewCut } | { of: 'viewport' };

export type InFrameShort =
  | { of: 'clipped'; judged: Judged; cause: ClipCause }
  | { of: 'covered'; judged: Judged; cover: Cover }
  | { of: 'systemBar'; judged: Judged; bar: SystemBar; band?: Rect }
  | { of: 'sliver'; judged: Judged; standing: Extract<Standing, { readonly kind: 'cut' }> }
  | {
      of: 'unlisted';
      judged: Judged;
      finding: SurfaceFinding;
      offered?: KeyboardUp;
    }
  | { of: 'carriedUnder'; judged: Judged; under: CarriedUnder };

export function shortOf(j: Judged): Exclude<InFrameShort, { of: 'unlisted' | 'carriedUnder' }> {
  const s = j.standing;
  switch (s.kind) {
    case 'clipped':
    case 'offScreen':
    case 'underKeyboard':
      return { of: 'clipped', judged: j, cause: clipCause(j) };
    case 'systemBar':
      return { of: 'systemBar', judged: j, bar: s.bar, ...(s.band !== undefined && { band: s.band }) };
    case 'cut':
      return { of: 'sliver', judged: j, standing: s };
    case 'covered':
      return { of: 'covered', judged: j, cover: s.cover };
    case 'reachable':
      throw new Error('scroll round: no shortfall for a match standing reachable (a stop is reported first)');
  }
}

/** The keyboard first: its edge is then the frame's bottom. */
function clipCause({ under, standing }: Judged): ClipCause {
  if (under !== undefined && standing.facts.clipped.includes('bottom')) return { of: 'keyboard', keyboard: under };
  if (standing.kind === 'clipped' && standing.byScrollView !== undefined) return { of: 'scrollView', cut: standing.byScrollView };
  return { of: 'viewport' };
}

const endsClean = (j: Judged | undefined): boolean => j !== undefined && stops(j);

const sameJudgement = (a: Judged | undefined, b: Judged | undefined): boolean =>
  a === undefined || b === undefined ? a === b : a.node === b.node && a.standing.facts.visible === b.standing.facts.visible;
