import { PersistentReadError, type DeviceAdapter, type DeviceScreen, type UiNode } from '../adapters/types.js';
import { monotonicNow } from '../util/clock.js';
import { UserRegexError } from '../util/user-regex.js';
import { sleep } from '../util/sleep.js';
import { CallCancelledError } from '../util/cancellation.js';
import type { Verdict } from './verdict.js';
import { READ_FAILED, ScreenSizeUnread, SIZE_UNREAD } from './miss.js';

export type TreeRead = { tree: UiNode; error?: undefined } | { tree?: undefined; error: Error };

/**
 * A failed read is a miss: right after a launch uiautomator reports a null root for a few seconds. Only a failure no
 * wait cures is thrown.
 * docs/adr/0036-a-read-failure-no-wait-cures-is-thrown-by-the-read-seam.md
 */
export async function readTreeOrMiss(adapter: Pick<DeviceAdapter, 'uiTree'>): Promise<TreeRead> {
  try {
    return { tree: await adapter.uiTree() };
  } catch (e) {
    if (e instanceof PersistentReadError || e instanceof CallCancelledError) throw e;
    return { error: e instanceof Error ? e : new Error(String(e)) };
  }
}

/** A `PersistentReadError` passes through unwrapped: the flow engine stops on its class. */
export async function readTreeOrThrow(adapter: Pick<DeviceAdapter, 'uiTree'>, wrap: (e: Error) => Error): Promise<UiNode> {
  const read = await readTreeOrMiss(adapter);
  if (read.tree === undefined) throw wrap(read.error);
  return read.tree;
}

/** For an absence, which only a known size decides: `pollTree` takes the `ScreenSizeUnread` for a failed round. */
export async function screenSizeFor(viewport: DeviceAdapter['viewport'], opts?: { fresh: true }): Promise<DeviceScreen> {
  try {
    return await viewport(opts);
  } catch (e) {
    if (e instanceof PersistentReadError || e instanceof CallCancelledError) throw e;
    throw new ScreenSizeUnread(e, opts?.fresh === true);
  }
}

export const Undecided: unique symbol = Symbol('Undecided');

export const pollOnVerdict = <T>(verdict: Verdict, value: T): T | typeof Undecided | undefined =>
  verdict === 'yes' ? value
  : verdict === 'unknown' ? Undecided
  : undefined;

export interface PollOptions {
  timeoutMs: number;
  /** From the start of one read to the start of the next, not the pause between them. */
  pollMs: number;
  first?: FirstSample;
  /** `pause` (the default) is for a predicate that compares two reads, whose snapshots must lie apart. */
  afterHandedMiss?: 'pause' | 'read';
  /**
   * For the settle alone, which compares two snapshots. A verdict keeps `SETTLE_FLOOR_MS` on every adapter: its pause
   * is time the screen may still change in.
   */
  floorByRead?: boolean;
  observer?: PollObserver;
}

export type HandedLook = Pick<PollOptions, 'first' | 'afterHandedMiss'>;

export interface ReadSpan {
  startedAt: number;
  endedAt: number;
}

export type ObservedRead = ReadSpan & { error?: Error };

export interface PollObserver {
  read(read: ObservedRead): void;
}

export type HandedRead = ReadSpan & { tree: UiNode };

export interface FirstSample {
  take(): HandedRead | undefined;
}

export type PollOutcome<T> =
  | { timedOut: false; value: T }
  | {
      timedOut: true;
      readError?: Error;
      /** 0: every round failed, so the timeout says nothing of the screen. `readError` tells of the last round only. */
      treesRead: number;
      /** A later failed read leaves it standing: it is still the last tree read. */
      undecidedTree?: UiNode;
      lastTree?: UiNode;
    };

/** `hints` are dropped when the last read failed: a hint on what the trees held would mislead. */
export const pollTimeoutMessage = (what: string, timeoutMs: number, readError?: Error, hints: readonly string[] = []): string =>
  `Timed out after ${timeoutMs}ms waiting for ${what}` +
  (readError === undefined ? '' : `\n${readError instanceof ScreenSizeUnread ? '  (' : READ_ERROR_OPEN}${readError.message.replace(/\n/g, `\n${READ_ERROR_CONTINUATION}`)})`) +
  (readError !== undefined ? '' : hints.map((h) => `\n  (${h})`).join(''));

const READ_ERROR_OPEN = `  (${READ_FAILED}: `;
const READ_ERROR_CONTINUATION = '   ';

/** Looked for only directly beneath the headline: further down it belongs to a quoted message. */
export function readErrorLine(message: string): string | undefined {
  const [, first, next] = message.split('\n');
  if (first === undefined || !(first.startsWith(READ_ERROR_OPEN) || first.startsWith(`  (${SIZE_UNREAD}`))) return undefined;
  const continued = next !== undefined && next.startsWith(READ_ERROR_CONTINUATION);
  return continued ? `${first.trim()})` : first.trim();
}

/** Nine frames at 60 Hz: an element in visible motion moves between two snapshots that far apart. */
export const SETTLE_FLOOR_MS = 150;

/**
 * `readMs` is the read alone, never the predicate's time, which would shrink the gap between two compared snapshots.
 * docs/adr/0029-poll-cadence-counts-the-read.md
 */
export const pauseAfterRead = (pollMs: number, readMs: number, floorMs: number): number =>
  Math.min(pollMs, Math.max(floorMs, pollMs - readMs));

export interface PollRound {
  deadline: number;
  handedOn?: true;
}

/**
 * The deadline is checked after a round, never before a read: a `timeoutMs` of 0 is one probe, and the last read finds
 * a late element. A handed read may only end the poll with a value (ADR 0030): a miss or a throw on it is discarded, a
 * `UserRegexError` aside.
 */
export async function pollTree<T>(
  adapter: Pick<DeviceAdapter, 'uiTree' | 'treeReadSettles' | 'snapshotEndsRead'>,
  predicate: (
    tree: UiNode,
    round: PollRound,
  ) => Promise<T | typeof Undecided | undefined> | T | typeof Undecided | undefined,
  opts: PollOptions,
): Promise<PollOutcome<T>> {
  const deadline = monotonicNow() + opts.timeoutMs;
  const floorAfter = (tree: UiNode | undefined): number => {
    if (opts.floorByRead !== true) return SETTLE_FLOOR_MS;
    if (tree !== undefined && adapter.snapshotEndsRead?.(tree) === true) return opts.pollMs;
    return adapter.treeReadSettles === true ? 0 : SETTLE_FLOOR_MS;
  };
  let readError: Error | undefined;
  let treesRead = 0;
  let undecidedTree: UiNode | undefined;
  let lastTree: UiNode | undefined;
  const handed = opts.first?.take();
  if (handed !== undefined) {
    let verdict: T | typeof Undecided | undefined;
    try {
      verdict = await predicate(handed.tree, { deadline, handedOn: true });
    } catch (e) {
      if (e instanceof UserRegexError) throw e;
      verdict = undefined;
    }
    if (verdict !== undefined && verdict !== Undecided) {
      return { timedOut: false, value: verdict };
    }
    if (opts.afterHandedMiss !== 'read') {
      // Never longer than the pause itself: a `first` stamped on another clock may end after now.
      const sinceEnded = Math.max(0, monotonicNow() - handed.endedAt);
      await sleep(Math.max(0, pauseAfterRead(opts.pollMs, handed.endedAt - handed.startedAt, floorAfter(handed.tree)) - sinceEnded));
    }
  }
  for (;;) {
    const readStart = monotonicNow();
    const read = await readTreeOrMiss(adapter);
    const readEnd = monotonicNow();
    const readMs = readEnd - readStart;
    readError = read.error;
    opts.observer?.read({ startedAt: readStart, endedAt: readEnd, ...(read.error !== undefined && { error: read.error }) });
    if (read.tree !== undefined) {
      try {
        const verdict = await predicate(read.tree, { deadline });
        treesRead++;
        lastTree = read.tree;
        undecidedTree = verdict === Undecided ? read.tree : undefined;
        if (verdict !== undefined && verdict !== Undecided) return { timedOut: false, value: verdict };
      } catch (e) {
        if (!(e instanceof ScreenSizeUnread)) throw e;
        readError = e;
      }
    }
    if (monotonicNow() >= deadline) return { timedOut: true, readError, treesRead, undecidedTree, lastTree };
    await sleep(pauseAfterRead(opts.pollMs, readMs, floorAfter(read.tree)));
  }
}
