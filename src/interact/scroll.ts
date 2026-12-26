import type { DeviceAdapter, Stroke } from '../adapters/types.js';
import { pairsSeenBy, type Eyes } from '../ui-tree/eyes.js';
import { readTreeOrMiss } from '../ui-tree/read-tree.js';
import { CallWindow } from '../ui-tree/window-mark.js';
import { readKeyboard, type KeyboardReading } from '../ui-tree/keyboard-cover.js';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import { describeTarget, matchesToJudge, type Target } from './resolve.js';
import { round, startRounds, type RoundSeen, type Rounds, type RoundStep } from './scroll-rounds.js';
import { scrollFailure, scrollResult, type ScrollUntilResult, type WithinRemedyForm } from './scroll-text.js';
import { dragMs, screenBox, type Direction, type ScreenBox } from './swipe.js';
import { checkWithin, type Within } from './within.js';

export { describeScrollResult, HEDGE_WHATS, HEDGED_LEAD, stopHedges, type ScrollUntilResult } from './scroll-text.js';

export const DEFAULT_SCROLL_TIMEOUT_MS = 15_000;

export const DEFAULT_MAX_SWIPES = 6;

/**
 * After a read that ended with its snapshot the next answers at once; a presented screen on its way out needs this long
 * (ADR 0050).
 */
const CONFIRM_AFTER_MS = 2_000;

export interface ScrollOptions {
  /** Where the content lies: down is below the fold, reached by a finger moving up. */
  direction?: Direction;
  maxSwipes?: number;
  fully?: boolean;
  timeoutMs?: number;
  settleMs?: number;
  eyes: Eyes;
  /** Counts only until the target is first read: then its own scroll views are stroked. */
  within?: Within;
  remedy?: WithinRemedyForm;
}

export type ScrollAdapter = Pick<
  DeviceAdapter,
  'uiTree' | 'viewport' | 'swipe' | 'keyboard' | 'keyboardAdvice' | 'dragSpeed' | 'treeReadSettles' | 'snapshotEndsRead' | 'focusedWindow'
>;

export async function scrollUntilVisible(
  adapter: ScrollAdapter,
  target: Target,
  opts: ScrollOptions,
): Promise<ScrollUntilResult> {
  if (opts.within !== undefined) checkWithin(opts.within);
  const settleMs = opts.settleMs ?? 400;
  const describe = describeTarget(target);
  // Read before the loop, so a device whose screen cannot be read fails here, not as a target never seen.
  const asBuilt = await adapter.viewport();
  const started = monotonicNow();
  const rules = {
    direction: opts.direction ?? 'down',
    maxSwipes: opts.maxSwipes ?? DEFAULT_MAX_SWIPES,
    fully: opts.fully === true,
    timeoutMs: opts.timeoutMs ?? DEFAULT_SCROLL_TIMEOUT_MS,
    strokes: adapter.dragSpeed === undefined ? ('fling' as const) : ('drag' as const),
    readSettles: adapter.treeReadSettles === true,
    target,
    ...(opts.within !== undefined && { within: opts.within }),
  };
  let state: Rounds = startRounds(rules, asBuilt);
  let drawn: Stroke | undefined;
  const window = new CallWindow(adapter);
  let matched = false;
  for (;;) {
    const readStarted = monotonicNow();
    const read = await readTreeOrMiss(adapter);
    const readMs = monotonicNow() - readStarted;
    const markedRead = read.tree === undefined ? read : { tree: await window.mark(read.tree, () => matched || matchesToJudge(read.tree, target).length > 0) };
    // Kept, not thrown: the round can judge without a box, and only one that would stroke throws it.
    let screen: ScreenBox | undefined;
    let noBox: unknown;
    try {
      screen = await screenBox(adapter, read);
    } catch (e) {
      noBox = e;
    }
    let reading: KeyboardReading | undefined;
    let seen: RoundSeen;
    if (markedRead.tree === undefined) {
      seen = { read: { error: markedRead.error }, elapsedMs: 0, readMs };
    } else {
      const { tree } = markedRead;
      const found = matchesToJudge(tree, target);
      matched ||= found.length > 0;
      reading = readKeyboard(adapter, tree);
      const cover = await reading.cover();
      seen = {
        read: {
          tree,
          found,
          ofKeyboard: reading.ofKeyboard,
          remedy: reading.remedy,
          ...(cover !== undefined && { cover }),
        },
        elapsedMs: 0,
        readMs,
      };
    }
    if (screen !== undefined) seen.screen = screen.usable;
    if (drawn !== undefined) seen.drawn = drawn;
    drawn = undefined;
    // Stamped on every call: a witness that waits out its timeout counts against the deadline.
    let next = round(state, { ...seen, elapsedMs: monotonicNow() - started });
    while (next.step.do === 'ask') {
      if (next.step.what === 'witness') seen.corroborated = reading !== undefined && (await reading.corroborated());
      else if (next.step.what === 'eyes') seen.eyes = await opts.eyes.fully(next.step.question);
      else if (next.step.what === 'order') seen.order = await pairsSeenBy(opts.eyes, next.step.question);
      else seen.unlocated = reading !== undefined && (await reading.unlocated());
      next = round(state, { ...seen, elapsedMs: monotonicNow() - started });
    }
    state = next.state;
    const step: Exclude<RoundStep, { do: 'ask' }> = next.step;
    if (step.do === 'stop') {
      const { outcome } = step;
      if (outcome.kind === 'visible') return scrollResult(outcome);
      throw scrollFailure(outcome, describe, opts.remedy);
    }
    if (step.do === 'noBox') throw noBox;
    if (step.do === 'stroke') {
      const { points, durationMs } = step;
      if (screen === undefined) throw new Error('scroll round planned a stroke with no screen box');
      drawn = points;
      if (durationMs !== undefined) await adapter.swipe(drawn.from, drawn.to, durationMs);
      else if (adapter.dragSpeed === undefined) await adapter.swipe(drawn.from, drawn.to);
      else await adapter.swipe(drawn.from, drawn.to, dragMs(drawn, adapter.dragSpeed, screen.usable.oriented));
      // The read itself waits for the screen at rest: a pause would only be spent before that wait.
      if (rules.readSettles) continue;
    }
    await sleep(read.tree !== undefined && adapter.snapshotEndsRead?.(read.tree) === true ? CONFIRM_AFTER_MS : settleMs);
  }
}
