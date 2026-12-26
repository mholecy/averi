import type { DeviceScreen, Rect, ScrollAxis, Stroke, UiNode } from '../../src/adapters/types.js';
import type { EyesAnswer, PairQuestion } from '../../src/ui-tree/eyes.js';
import type { OrderSeen } from '../../src/ui-tree/seen-order.js';
import type { KeyboardCover } from '../../src/ui-tree/keyboard-cover.js';
import { keyboardSideNodes, type KeyboardRemedy } from '../../src/ui-tree/soft-keyboard.js';
import { sceneOf } from '../../src/ui-tree/standing.js';
import { round, startRounds, type RoundRules, type RoundSeen, type RoundStep, type ScrollOutcome } from '../../src/interact/scroll-rounds.js';
import { mainScrollerOf } from '../../src/interact/scroll-read.js';
import { scrollFailure, scrollResult, type ScrollUntilResult } from '../../src/interact/scroll-text.js';
import type { UsableScreen } from '../../src/ui-tree/usable-screen.js';
import type { PlannedStroke, StrokePlan, StrokeRefusal } from '../../src/interact/stroke-plan.js';
import { node } from './fake.js';

export interface Row {
  found?: readonly UiNode[];
  error?: string;
  tree?: UiNode;
  screen?: UsableScreen | null;
  cover?: KeyboardCover;
  ofKeyboard?: (node: UiNode) => boolean;
  remedy?: KeyboardRemedy;
  scroller?: Rect;
  scrollers?: readonly Rect[];
  unscrolled?: boolean;
  mainScroller?: Rect;
  mainContent?: readonly UiNode[];
  rest?: string;
  over?: readonly UiNode[];
  flatList?: boolean;
  loading?: boolean;
  corroborated?: boolean;
  unlocated?: boolean;
  eyes?: EyesAnswer;
  order?: (question: PairQuestion) => readonly OrderSeen[];
  drawn?: Stroke;
  elapsedMs?: number;
  readMs?: number;
}

export const drawnFor = (step: Extract<RoundStep, { do: 'stroke' }>): Stroke => step.points;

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

const screenTitle = (): UiNode => node({ role: 'text', label: 'Screen', rect: { x: 0, y: 0, width: 0, height: 0 } });

export const mainRow = (list: Rect): UiNode => node({ role: 'other', rect: { x: list.x, y: list.y, width: list.width, height: Math.floor(list.height / 2) } });

const contains = (root: UiNode, n: UiNode): boolean => root.children.some((c) => c === n || contains(c, n));

type Step = Exclude<RoundStep, { do: 'ask' }>;
export type Ask = 'witness' | 'unlocated' | 'eyes' | 'order';

export interface Played {
  rounds: { asks: Ask[]; step: Step }[];
  steps: Step[];
  asks: Ask[];
  outcome: ScrollOutcome | undefined;
}

export const decided = (step: RoundStep): Exclude<RoundStep, { do: 'stroke' }> | Omit<Extract<RoundStep, { do: 'stroke' }>, 'points'> => {
  if (step.do !== 'stroke') return step;
  const { points: _points, ...rest } = step;
  return rest;
};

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

export function resultOf(played: Played): ScrollUntilResult {
  const { outcome } = played;
  if (outcome?.kind !== 'visible') throw new Error(`resultOf: the scroll ended ${outcome?.kind ?? 'without a stop'}`);
  return scrollResult(outcome);
}

export function failureOf(played: Played, describe: string): Error {
  const { outcome } = played;
  if (outcome === undefined || outcome.kind === 'visible') throw new Error(`failureOf: the scroll ended ${outcome?.kind ?? 'without a stop'}`);
  return scrollFailure(outcome, describe);
}

export const strokesToward = (played: Played): string[] => played.steps.flatMap((s) => (s.do === 'stroke' ? [s.toward] : []));

export const strokeCovers = (played: Played): (number | undefined)[] => played.steps.flatMap((s) => (s.do === 'stroke' ? [s.coverTop] : []));

export const BACK: KeyboardRemedy = { dismissal: 'back', advice: undefined };
export const NO_BACK: KeyboardRemedy = { dismissal: 'none', advice: 'ADVICE' };

export const coverOver = (band: Rect, remedy: KeyboardRemedy = BACK): KeyboardCover => ({ rects: [band], top: band, band, remedy });

export const match = (rect: Rect, id = 't'): UiNode => node({ role: 'button', identifier: id, rect: { ...rect } });

export function sends(plan: StrokePlan): PlannedStroke {
  if (plan.of === 'send') return plan.stroke;
  throw new Error(`the plan answered ${plan.of}: ${JSON.stringify(plan.of === 'hold' ? plan.presented.touchDown : plan.of === 'refuse' ? plan.refused : 'no gesture box')}`);
}

export const refusal = (plan: StrokePlan): StrokeRefusal | undefined => (plan.of === 'refuse' ? plan.refused : undefined);

export const factsOf = (tree: UiNode) => {
  const scene = sceneOf(tree);
  const ofKeyboard = (n: UiNode): boolean => keyboardSideNodes(tree).has(n);
  return { tree, scene, mainScroller: (along: ScrollAxis) => mainScrollerOf(tree, scene, ofKeyboard, along), reading: { ofKeyboard } };
};

const ROWS = new Set(['lab.tabbar-floating.T', 'lab.tabbar-floating.R', 'lab.tabbar-floating.F']);
export const shifted = (n: UiNode, dy: number): UiNode => ({ ...n, ...(ROWS.has(n.identifier ?? '') && { rect: { ...n.rect, y: n.rect.y - dy } }), children: n.children.map((c) => shifted(c, dy)) });
