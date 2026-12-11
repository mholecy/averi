import type { DeviceScreen, Rect, Stroke, UiNode } from '../../src/adapters/types.js';
import type { EyesAnswer, PairQuestion } from '../../src/ui-tree/eyes.js';
import type { OrderSeen } from '../../src/ui-tree/seen-order.js';
import type { KeyboardCover } from '../../src/ui-tree/keyboard-cover.js';
import type { KeyboardRemedy } from '../../src/ui-tree/soft-keyboard.js';
import { round, startRounds, type RoundRules, type RoundSeen, type RoundStep, type ScrollOutcome } from '../../src/interact/scroll-rounds.js';
import { scrollFailure, scrollResult, type ScrollUntilResult } from '../../src/interact/scroll-text.js';
import type { UsableScreen } from '../../src/ui-tree/usable-screen.js';
import type { PlannedStroke, StrokePlan, StrokeRefusal } from '../../src/interact/stroke-plan.js';
import { node } from './fake.js';

/**
 * The TEST adapter of interact/scroll-rounds.ts#round (the production one is
 * interact/scroll.ts#scrollUntilVisible): `play` feeds a table of what each
 * read saw and returns what the rounds did — no fake device, no clock, no
 * timers. One row per read, in order; a row's keyboard answers are given up
 * front and handed to `round` only when it asks. A row says what was ON
 * the screen — the matches, their containers, a spinner — and `treeOf`
 * builds the tree the round derives its facts from, as from a device's;
 * the stroke a row hands back is the driver's own (`drawnFor`).
 *
 * What an `ask` is NOT: a device query. `asks` lists the questions the
 * round put to its keyboard reading; what each costs is the reading's
 * (ui-tree/keyboard-cover.ts) — `unlocated` of a reading that is not hidden
 * asks nothing, `witness` of the in-tree model nothing. The query counts on
 * Android stay pinned at the driver (tests/interact/scroll.test.ts).
 */
export interface Row {
  /** Every match this read held, in tree order — put into the row's tree (`treeOf`). Ignored with `error`. */
  found?: readonly UiNode[];
  /** The read failed with this message. */
  error?: string;
  /** The whole tree this read held, as a device gave it (a ui_snapshot) — `treeOf` returns it as is; `found` must be its nodes. Default: the tree `treeOf` builds from the row. */
  tree?: UiNode;
  /** The usable screen swipe.ts#screenBox gave this round (`RoundSeen.screen`: the gesture box, `oriented`, and the boxes judged in on a read that read); default the device as built, `{ box, boxes: [box], oriented: box, from: 'device' }`; `null`: screenBox threw — no box this round, the frame stays. */
  screen?: UsableScreen | null;
  /** The reading's `cover()`: absent for a keyboard hidden or unknown. */
  cover?: KeyboardCover;
  /** The reading's `ofKeyboard`; default: no node is the keyboard's. */
  ofKeyboard?: (node: UiNode) => boolean;
  /** The reading's `remedy`; default the cover's, else the in-tree model's (`none`, no advice). */
  remedy?: KeyboardRemedy;
  /** Every match's nearest clipping scroll container — shorthand for `scrollers: [scroller]`. */
  scroller?: Rect;
  /**
   * Every match's clipping ancestors, nearest first — clipping nodes the matches are put inside; default none (an iOS
   * tree, or a match with no clipping ancestor): the matches then lie in an unclipped screen-sized scroll view, as a
   * WDA tree lists one (role `scrollable`) — an Android-shaped row with no clipping ancestor gets the same wrap — so
   * content strokes move lies in a scroll view (ui-tree/standing.ts#Remedy's `bothPinned`, D87), unless `unscrolled`.
   */
  scrollers?: readonly Rect[];
  /** The matches lie in no scroll view at all (no `scroller(s)` with it): content no scroll moves — a hero, an app bar, a sheet laid in the screen. Default false. */
  unscrolled?: boolean;
  /**
   * Another clipping container in the tree, beside the matches' (the screen's own list, for
   * interact/scroll-read.ts#mainScrollerOf); default none.
   */
  mainScroller?: Rect;
  /**
   * What `mainScroller` lists of its content; default one fixed row (`mainRow`) whose bottom lies inside it, so a
   * stroke over it that leaves the tree unchanged reads as one that moved nothing — the content shows motion
   * (ui-tree/scroll-clips.ts#Clips.contentToward). `[]`: the list shows none of its content (blank space), and a read of
   * it is no evidence either way.
   */
  mainContent?: readonly UiNode[];
  /**
   * The rest of the screen — a text node of this label (screen-identity.ts
   * #treeFingerprint reads it): two rows with the same matches, containers
   * and `rest` are the same tree. Default none, so rows that differ in
   * nothing read as one unchanged screen, as on a device.
   */
  rest?: string;
  /**
   * Nodes drawn OVER the rest of the screen — put last in the tree, after
   * the containers (a floating tab bar's host and its tabs,
   * ui-tree/draw-order.ts#drawnOver); default none.
   */
  over?: readonly UiNode[];
  /**
   * The tree is idb's FLAT LIST (`UiNode.flatList`): a 0×0 root over the
   * screen-sized Application, then the matches and `over` side by side —
   * so a button `over` them low enough is pinned at the list's bottom and
   * reaches the screen's bottom (ui-tree/draw-order.ts#bottomPinned).
   * Default false; no scrollers with it.
   */
  flatList?: boolean;
  /** The tree shows a progress node (screen-identity.ts#showsProgress); default false. */
  loading?: boolean;
  /** The answer to `ask witness` (the reading's `corroborated()`); default true. */
  corroborated?: boolean;
  /** The answer to `ask unlocated` (the reading's `unlocated()`); default false. */
  unlocated?: boolean;
  /** The answer to `ask eyes` (ui-tree/eyes.ts); default `own` — the claim confirmed. */
  eyes?: EyesAnswer;
  /** The answer to `ask order` (ui-tree/eyes.ts#Eyes.order), from its question; default none — no eyes, the listing's order. */
  order?: (question: PairQuestion) => readonly OrderSeen[];
  /** The stroke the previous step drew, when it was a stroke; default `drawnFor` that step — the driver's points for it. */
  drawn?: Stroke;
  /** ms since the scroll began; default 0. */
  elapsedMs?: number;
  /** ms this row's tree read took; default 0. */
  readMs?: number;
}

/**
 * The stroke a row hands back when it names none: the step's own `points`,
 * the ones the driver sends (interact/stroke-plan.ts makes them once, the
 * touch-down question asked at them),
 * so nothing here re-derives geometry: a stand-in built from the step's
 * shape would not see the driver's own judgement of the box (the probe drawn
 * off its container under the IME would pass through it). A row that means
 * another stroke — one shorter than twice TOUCH_SLOP — hands it in `drawn`.
 */
export const drawnFor = (step: Extract<RoundStep, { do: 'stroke' }>): Stroke => step.points;

/**
 * The tree a row read: the screen, the matches inside their clipping
 * containers (outermost first, each `clipsDescendants`; with none, one
 * screen-sized `scrollable` unless `unscrolled` or there is no match),
 * `mainScroller` beside them (listing `mainContent`), the nodes drawn `over`
 * them, a progress node when `loading`, and `rest`. The round
 * derives every tree fact from it (scroll-read.ts#TreeFacts) as it does
 * from a device's — the row says what is ON the screen, never what the
 * round should conclude. A match nested in another match (an id on a
 * container and its child) stays where it is, under that one.
 */
export function treeOf(row: Row, screen: DeviceScreen): UiNode {
  if (row.tree !== undefined) return row.tree;
  const found = row.found ?? [];
  const nested = (n: UiNode): boolean => found.some((m) => m !== n && contains(m, n));
  const chain = row.scrollers ?? (row.scroller !== undefined ? [row.scroller] : []);
  const matches = found.filter((n) => !nested(n));
  if (row.flatList === true) {
    if (chain.length > 0 || row.mainScroller !== undefined) throw new Error('treeOf: a flat list has no scrollers');
    const application = node({ role: 'other', rect: { x: 0, y: 0, ...screen } });
    return node({ role: 'container', rect: { x: 0, y: 0, width: 0, height: 0 }, flatList: true, children: [application, screenTitle(), ...matches, ...(row.over ?? []), ...(row.rest !== undefined ? [node({ role: 'text', label: row.rest })] : [])] });
  }
  const inScrollers =
    chain.length > 0
      ? chain.reduce<UiNode[]>((inside, rect) => [node({ role: 'container', rect: { ...rect }, clipsDescendants: true, children: inside })], matches)
      : row.unscrolled === true || matches.length === 0
        ? matches
        : [node({ role: 'scrollable', rect: { x: 0, y: 0, ...screen }, children: matches })];
  return node({
    role: 'container',
    rect: { x: 0, y: 0, ...screen },
    children: [
      screenTitle(),
      ...(row.mainScroller !== undefined ? [node({ role: 'container', identifier: 'main_scroller', rect: { ...row.mainScroller }, clipsDescendants: true, children: [...(row.mainContent ?? [mainRow(row.mainScroller)])] })] : []),
      ...inScrollers,
      ...(row.over ?? []),
      ...(row.loading === true ? [node({ role: 'progress', rect: { x: 500, y: 100, width: 80, height: 80 } })] : []),
      ...(row.rest !== undefined ? [node({ role: 'text', label: row.rest })] : []),
    ],
  });
}

/**
 * The app's own text every tree `treeOf` builds holds, the same on every row: a rendered screen lists something of the
 * app's, so a row that holds no match is still no bare read (ui-tree/miss.ts#awaitingRender), which no stroke follows.
 * Of no area, so it lies over nothing and nothing judges it where it lies. A bare read is a row's own `tree`.
 */
const screenTitle = (): UiNode => node({ role: 'text', label: 'Screen', rect: { x: 0, y: 0, width: 0, height: 0 } });

/**
 * The main scroller's content by default (`Row.mainContent`): a row of no label nor id flush with its top, half its
 * height — its bottom edge inside, where the content's motion would show. The same row on every read: rows that differ
 * in nothing still read as one unchanged screen.
 */
export const mainRow = (list: Rect): UiNode => node({ role: 'other', rect: { x: list.x, y: list.y, width: list.width, height: Math.floor(list.height / 2) } });

const contains = (root: UiNode, n: UiNode): boolean => root.children.some((c) => c === n || contains(c, n));

type Step = Exclude<RoundStep, { do: 'ask' }>;
export type Ask = 'witness' | 'unlocated' | 'eyes' | 'order';

export interface Played {
  /** Per row: the questions the round asked, then the step it took. */
  rounds: { asks: Ask[]; step: Step }[];
  steps: Step[];
  asks: Ask[];
  /** The stop, when a row ended the scroll. */
  outcome: ScrollOutcome | undefined;
}

/** A step as the round decided it, a stroke's `points` aside (`drawnFor` reads those): what a test compares whole. */
export const decided = (step: RoundStep): Exclude<RoundStep, { do: 'stroke' }> | Omit<Extract<RoundStep, { do: 'stroke' }>, 'points'> => {
  if (step.do !== 'stroke') return step;
  const { points: _points, ...rest } = step;
  return rest;
};

/** Play `rows` through `round` from `startRounds(rules, screen)`. Throws when a stop, or a `noBox` step (the driver throws there), comes before the last row — a table with rows nobody reads is a wrong table. */
export function play(rules: RoundRules & { screen: DeviceScreen }, rows: readonly Row[]): Played {
  let state = startRounds(rules, rules.screen);
  const box: Rect = { x: 0, y: 0, ...rules.screen };
  const asBuilt: UsableScreen = { box, boxes: [box], oriented: box, from: 'device' };
  const rounds: Played['rounds'] = [];
  let outcome: ScrollOutcome | undefined;
  let stroked: Extract<RoundStep, { do: 'stroke' }> | undefined;
  let unboxed = false;
  rows.forEach((row, i) => {
    if (outcome !== undefined) throw new Error(`play: row ${i} after the stop`);
    if (unboxed) throw new Error(`play: row ${i} after the noBox step`);
    const seen: RoundSeen = {
      read:
        row.error !== undefined
          ? { error: new Error(row.error) }
          : { tree: treeOf(row, rules.screen), found: row.found ?? [], ofKeyboard: row.ofKeyboard ?? (() => false), remedy: row.remedy ?? row.cover?.remedy ?? { dismissal: 'none' }, ...(row.cover && { cover: row.cover }) },
      elapsedMs: row.elapsedMs ?? 0,
      readMs: row.readMs ?? 0,
      ...(row.screen !== null && { screen: row.screen ?? asBuilt }),
      ...(stroked !== undefined && { drawn: row.drawn ?? drawnFor(stroked) }),
    };
    const asks: Ask[] = [];
    let next = round(state, seen);
    while (next.step.do === 'ask') {
      asks.push(next.step.what);
      if (next.step.what === 'witness') seen.corroborated = row.corroborated ?? true;
      else if (next.step.what === 'eyes') seen.eyes = row.eyes ?? { sees: 'own' };
      else if (next.step.what === 'order') seen.order = row.order?.(next.step.question) ?? [];
      else seen.unlocated = row.unlocated ?? false;
      next = round(state, seen);
    }
    state = next.state;
    const step: Step = next.step;
    rounds.push({ asks, step });
    stroked = step.do === 'stroke' ? step : undefined;
    if (step.do === 'stop') outcome = step.outcome;
    unboxed = step.do === 'noBox';
  });
  return { rounds, steps: rounds.map((r) => r.step), asks: rounds.flatMap((r) => r.asks), outcome };
}

/** The stop's result, rendered as the driver returns it; throws unless the scroll stopped `visible`. */
export function resultOf(played: Played): ScrollUntilResult {
  const { outcome } = played;
  if (outcome?.kind !== 'visible') throw new Error(`resultOf: the scroll ended ${outcome?.kind ?? 'without a stop'}`);
  return scrollResult(outcome);
}

/** The stop's failure, as the driver throws it for `describe`; throws unless the scroll failed. */
export function failureOf(played: Played, describe: string): Error {
  const { outcome } = played;
  if (outcome === undefined || outcome.kind === 'visible') throw new Error(`failureOf: the scroll ended ${outcome?.kind ?? 'without a stop'}`);
  return scrollFailure(outcome, describe);
}

/** The direction each stroke was drawn toward — where the content lay for it. */
export const strokesToward = (played: Played): string[] => played.steps.flatMap((s) => (s.do === 'stroke' ? [s.toward] : []));

/** Each stroke's cover cut (`coverTop`), undefined for a whole-screen stroke. */
export const strokeCovers = (played: Played): (number | undefined)[] => played.steps.flatMap((s) => (s.do === 'stroke' ? [s.coverTop] : []));

/** The window model's remedy (`back`), and the in-tree model's with the adapter's advice. */
export const BACK: KeyboardRemedy = { dismissal: 'back', advice: undefined };
export const NO_BACK: KeyboardRemedy = { dismissal: 'none', advice: 'ADVICE' };

/** A shown keyboard covering `band` alone, as the reading's `cover()` gives it. */
export const coverOver = (band: Rect, remedy: KeyboardRemedy = BACK): KeyboardCover => ({ rects: [band], top: band, band, remedy });

export const match = (rect: Rect, id = 't'): UiNode => node({ role: 'button', identifier: id, rect: { ...rect } });

/**
 * The stroke a plan SENDS (interact/stroke-plan.ts#StrokePlan's `send`), for a test that reads the stroke it decided —
 * failing it, with what the plan answered instead, when the plan holds, refuses, or had no gesture box: none of them
 * has a stroke to send.
 */
export function sends(plan: StrokePlan): PlannedStroke {
  if (plan.of === 'send') return plan.stroke;
  throw new Error(`the plan answered ${plan.of}: ${JSON.stringify(plan.of === 'hold' ? plan.presented.touchDown : plan.of === 'refuse' ? plan.refused : 'no gesture box')}`);
}

/** What a plan refused (interact/stroke-plan.ts#StrokeRefusal), or undefined when it answers anything else. */
export const refusal = (plan: StrokePlan): StrokeRefusal | undefined => (plan.of === 'refuse' ? plan.refused : undefined);
