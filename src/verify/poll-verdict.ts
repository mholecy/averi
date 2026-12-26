import type { DeviceAdapter, Rect, UiNode } from '../adapters/types.js';
import { pollTree, Undecided, type FirstSample, type PollObserver, type PollOptions, type PollRound } from '../ui-tree/read-tree.js';
import { markedForMiss } from '../ui-tree/window-mark.js';
import { missOf, unreadAdvice, unreadWords, withMissNote } from '../ui-tree/miss.js';
import type { Target } from '../ui-tree/selectors.js';
import { formatSeconds } from '../util/duration.js';
import type { MeasuredFrame } from './capture.js';
import type { Shot } from './shot.js';

export type PollVerdict = { pass: boolean; detail?: string; final?: undefined; readAdvice?: string } | FinalVerdict;

export interface FinalVerdict {
  pass: false;
  detail: string;
  final: true;
  readAdvice?: undefined;
}

export interface PixelMeasureInput {
  /** Cut to what its scroll views draw. */
  rect: Rect;
  shot: Shot;
  /** Its `scale` may still carry an error, which the measurement must judge. */
  measured: MeasuredFrame;
}

export type RoundVerdict<M> = Ending | Missed<M>;

export type Ending = { pass: true; detail?: string } | FinalVerdict;

export interface Missed<M> {
  pass: false;
  miss: M;
  final?: undefined;
}

/** Without a detail there is nothing to say: the poll goes on and an earlier miss stands. */
export const asRound = (verdict: PollVerdict | undefined): RoundVerdict<string> | undefined => {
  if (verdict === undefined) return undefined;
  if (verdict.pass) return { pass: true, detail: verdict.detail };
  if (verdict.final) return verdict;
  return verdict.detail === undefined ? undefined : { pass: false, miss: verdict.detail };
};

class LastFinding<M> implements Withdraw<M> {
  private miss: M | undefined;

  get last(): M | undefined {
    return this.miss;
  }

  found(miss: M): void {
    this.miss = miss;
  }

  withdraw(which: (miss: M) => boolean): void {
    if (this.miss !== undefined && which(this.miss)) this.miss = undefined;
  }
}

export interface Withdraw<M> {
  withdraw(which: (miss: M) => boolean): void;
}

export interface TimedOut<M> {
  miss?: M;
  readError?: Error;
  undecidedTree?: UiNode;
  lastTree?: UiNode;
}

export interface VerdictPollOptions<M> {
  timeoutMs: number;
  pollMs: number;
  first?: FirstSample;
  afterHandedMiss?: PollOptions['afterHandedMiss'];
  observer?: PollObserver;
  missing?: (miss: M | undefined) => Target | undefined;
  timeoutDetail: (last: TimedOut<M>) => string;
}

/**
 * A handed-on tree may only pass; its miss is discarded.
 * docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md
 */
export async function pollVerdicts<M>(
  adapter: Pick<DeviceAdapter, 'uiTree' | 'focusedWindow'>,
  round: (
    tree: UiNode,
    poll: PollRound,
    finding: Withdraw<M>,
  ) => Promise<RoundVerdict<M> | typeof Undecided | undefined> | RoundVerdict<M> | typeof Undecided | undefined,
  { timeoutMs, pollMs, first, afterHandedMiss, observer, missing, timeoutDetail }: VerdictPollOptions<M>,
): Promise<PollVerdict> {
  const finding = new LastFinding<M>();
  const outcome = await pollTree(
    adapter,
    async (tree, poll): Promise<Ending | typeof Undecided | undefined> => {
      const verdict = await round(tree, poll, finding);
      if (verdict === undefined || verdict === Undecided || verdict.pass) return verdict;
      if (poll.handedOn !== undefined) return undefined;
      if (verdict.final) return verdict;
      finding.found(verdict.miss);
      return undefined;
    },
    { timeoutMs, pollMs, ...(first !== undefined && { first, afterHandedMiss }), ...(observer !== undefined && { observer }) },
  );
  if (!outcome.timedOut) return outcome.value.pass ? { pass: true, detail: outcome.value.detail } : { pass: false, detail: outcome.value.detail };
  const miss = finding.last;
  const lastTree = await markedForMiss(adapter, outcome, missing?.(miss));
  const detail = timeoutDetail({ ...(miss !== undefined && { miss }), readError: outcome.readError, undecidedTree: outcome.undecidedTree, lastTree });
  // Only for a read error the detail quotes.
  const { readError } = outcome;
  const readAdvice = readError !== undefined && detail.includes(unreadWords(readError)) ? unreadAdvice(readError) : undefined;
  return { pass: false, detail, ...(readAdvice !== undefined && { readAdvice }) };
}

export const notFound = (timeoutMs: number, last: { readError?: Error; lastTree?: UiNode }, target: Target): string =>
  withMissNote(`not found within ${formatSeconds(timeoutMs)}`, missOf({ tree: last.lastTree, readError: last.readError, target }));
