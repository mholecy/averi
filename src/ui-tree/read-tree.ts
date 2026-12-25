import { PersistentReadError, type DeviceAdapter, type UiNode } from '../adapters/types.js';
import { monotonicNow } from '../util/clock.js';
import { UserRegexError } from '../util/user-regex.js';
import { sleep } from '../util/sleep.js';
import type { Verdict } from './verdict.js';
import { READ_FAILED } from './miss.js';

/**
 * Reading the UI tree, and waiting on it.
 *
 * Two primitives live here: the read seam — `readTreeOrMiss`, the one-shot
 * read that reports a failure that heals as a value, and `readTreeOrThrow`, the
 * same read for a caller that wraps such a failure in its own error — and
 * `pollTree`, the deadline loop over it. The seam is the one place a read
 * failure is classified (A1, docs/adr/0036-a-read-failure-no-wait-cures-is-thrown-by-the-read-seam.md):
 * a miss is returned or wrapped, a failure no wait cures (PersistentReadError)
 * is THROWN, so no reader recognises it again. Two loops are deliberately
 * NOT built on pollTree: the fill's value poll (interact/fill-type.ts#pollValue) is
 * bounded by a round count rather than a deadline and lets a read failure
 * throw, because by then the field has been tapped and an unreadable tree is
 * a dead device, not a screen settling; and the scroll loop
 * (interact/scroll.ts) acts between reads and has a second stop bound. Both
 * use the seam's rule where it applies. They are one module because
 * the second exists to apply the first's rule, and a caller that needs one
 * usually needs the other.
 *
 * Two ONE-SHOT read policies exist beside these and are deliberately left
 * where they are:
 *
 * - `verify/capture.ts#readTreeWithRetry` — five attempts 300 ms apart, for
 *   the tree half of a captured frame. It is a bounded retry around
 *   `uiTree()`, not a poll: there is no predicate to evaluate, only a tree to
 *   obtain, and its failure wording ("UI tree read failed after N attempts")
 *   is the frame's. Expressing it as `pollTree` with an always-true predicate
 *   would read as a trick. The residual png-then-tree race recorded in
 *   capture.ts (the screen changes between the stable pair and the tree
 *   read) belongs to THIS module if it is ever closed: the cheap mitigation
 *   is one confirming capture after the read, and which capture confirms what
 *   is a tree-read/poll concern, not a frame concern. Not done here — it is a
 *   behaviour change with no measured incident behind it.
 * - `uiTree({ settle: true })` — one bounded retry inside the adapter when
 *   the device answers "no window yet": uiautomator's "null root node" on
 *   Android, and idb's empty tree (IdbEmptyTreeError) on iOS, which a
 *   healthy idb was measured returning 0.4 s after a launch
 *   (adapters/ios.ts); on Android a dump cut short before its root closed
 *   too, re-dumped at once. Pollers leave it off because their interval already
 *   is the retry (adapters/android.ts). It is below this layer and stays
 *   there: the adapter is the only thing that can tell "no window yet" or a
 *   dump cut short from "no XML at all".
 *
 * Three read policies is one more than the ideal, but each has a different
 * caller shape (poll, bounded one-shot, adapter-internal) and folding them
 * would move a decision away from the layer that can make it.
 *
 * What two reads say of each other — which screen, which node, whether
 * anything moved — is screen-identity.ts's: it compares reads, it does not
 * take them.
 */

/**
 * What one tree read gave the caller: the tree, or the failure that heals (a
 * miss) that stood in for it — `readTreeOrMiss`'s result. Named so
 * a caller that hands a read on does not respell it.
 */
export type TreeRead = { tree: UiNode; error?: undefined } | { tree?: undefined; error: Error };

/**
 * Read the UI tree, reporting a failure that heals as a value instead of
 * throwing — and throwing, as it came, the one that does not.
 *
 * A failed tree read is a POLL MISS, not a failure — the rule every waiting
 * loop in this codebase depends on. Right after launch (`clearState`
 * especially, wider still on RN debug builds) the app has no window yet and
 * uiautomator legitimately reports a null root node for a few seconds; mid
 * animation the tree can be momentarily unproducible too. Ending a poll there
 * would turn "the screen has not settled yet" into "your flow is broken".
 *
 * The error is returned rather than swallowed because the other half of the
 * rule matters just as much: a genuinely broken device (adb gone, emulator
 * offline) must stay diagnosable, so every caller quotes the LAST read error
 * in its timeout message. `error` is set only when `tree` is not, so callers
 * can assign both each round and get the "clear on success" behaviour free.
 *
 * Throws only a failure no wait cures (adapters/types.ts#PersistentReadError,
 * D21 — idb's wedged accessibility service): polled like a miss it only spends
 * the budget, and its message, not a timeout's, is what the reader needs. So
 * every reader through this seam stops on it without knowing it exists. One
 * reader opts out and catches it itself (interact/swipe.ts#swipeScreen).
 *
 * A free function rather than a method on each poller, so the behaviour the
 * tool's reliability rests on has one owner. `Pick<…, 'uiTree'>` keeps it
 * callable from anything that can read a tree, fakes included, without
 * dragging in the rest of the adapter surface.
 */
export async function readTreeOrMiss(adapter: Pick<DeviceAdapter, 'uiTree'>): Promise<TreeRead> {
  try {
    return { tree: await adapter.uiTree() };
  } catch (e) {
    if (e instanceof PersistentReadError) throw e;
    return { error: e instanceof Error ? e : new Error(String(e)) };
  }
}

/**
 * Read the UI tree for a caller that has no use for a miss: a tree, or
 * `wrap(e)` of a failure that heals thrown in its place — the caller's own
 * wording. `wrap` receives a normalised Error: a non-Error rejection arrives as
 * `new Error(String(e))`.
 * A failure no wait cures passes through unwrapped (`wrap` is never called):
 * its class is what the read loops and the flow engine's isTerminal stop on.
 */
export async function readTreeOrThrow(adapter: Pick<DeviceAdapter, 'uiTree'>, wrap: (e: Error) => Error): Promise<UiNode> {
  const read = await readTreeOrMiss(adapter);
  if (read.tree === undefined) throw wrap(read.error);
  return read.tree;
}

/**
 * A poll round whose tree could not DECIDE the question (ui-tree/verdict.ts:
 * the tree is bare, and a selector's miss or an absence on it says
 * nothing). Returned by a predicate in place of `undefined`: the poll goes
 * on exactly as on a miss, and the outcome of a timeout carries
 * the tree (`undecidedTree`) when it was the LAST tree read, so the caller
 * can say the screen had not rendered rather than that the condition did
 * not hold. One owner for that bookkeeping.
 */
export const Undecided: unique symbol = Symbol('Undecided');

export const pollOnVerdict = <T>(verdict: Verdict, value: T): T | typeof Undecided | undefined =>
  verdict === 'yes' ? value
  : verdict === 'unknown' ? Undecided
  : undefined;

export interface PollOptions {
  timeoutMs: number;
  /**
   * The cadence: consecutive reads start about this far apart — the pause after a round is `pauseAfterRead`.
   * Owned by the caller.
   */
  pollMs: number;
  /**
   * A read handed on from before this poll (ui-tree/read-handoff.ts, docs/adr/0030-a-read-is-handed-on-only-as-a-
   * first-sample-or-a-positive-verdict.md), asked once, before the first device read. What a handed round may
   * decide is `pollTree`'s rule: only a value ends the poll on it.
   */
  first?: FirstSample;
  /**
   * What follows a handed round that did not end the poll. `pause` (the default): the pause its read is owed, as after
   * any round — for a predicate that compares two reads (the settle), whose snapshots must lie apart. `read`: the fresh
   * read at once — for a predicate that judges each tree by itself (a detect, a wait, an assert, a presence probe),
   * where the pause only delays the read that decides.
   */
  afterHandedMiss?: 'pause' | 'read';
  /**
   * The floor under the pause after a read is what keeps that read's snapshot apart from the next one's, asked by the
   * settle alone (interact/resolve.ts#resolveSettled), which compares the two: the whole cadence where the snapshot was
   * the read's end (adapters/types.ts#DeviceAdapter.snapshotEndsRead), for the next one on a quiet screen answers at
   * once; none after any other read that itself settles (`treeReadSettles`: a dump waits its second before it
   * snapshots). A poll for a verdict keeps the 150 ms on every adapter: its pause is time the screen may still change in,
   * and the verdict may be a ladder's last look before a wipe.
   */
  floorByRead?: boolean;
  /** Told of each fresh read, beside what the predicate sees (`PollObserver`). */
  observer?: PollObserver;
}

/** How a poll takes a handed-on read, from whoever decides it (flow/engine.ts#FlowEngine.handed) to the poll. */
export type HandedLook = Pick<PollOptions, 'first' | 'afterHandedMiss'>;

/** When a tree read started and ended, on util/clock.ts#monotonicNow — the clock of a poll's deadline and cadence. */
export interface ReadSpan {
  startedAt: number;
  endedAt: number;
}

/**
 * One fresh read of a poll, as its observer is told it: its span, and `error` when it failed — a miss,
 * `readTreeOrMiss`'s error, which the predicate never sees.
 */
export type ObservedRead = ReadSpan & { error?: Error };

/**
 * What a caller learns of a poll's reads that the predicate is not told (A31, docs/adr/0033-a-held-rendered-no-ends-
 * the-second-look-before-a-cheap-rung.md, amendment "A poll observer"): `read` is called once per fresh read, as soon
 * as it ends and before the predicate sees its tree — a failed read included, a handed-on read (`first`) and a read no
 * wait cures (thrown, ending the poll) never. It observes and decides nothing: the poll's loop, cadence and outcome are
 * the same with or without it.
 */
export interface PollObserver {
  read(read: ObservedRead): void;
}

/** A tree read handed on to a later poll, with its span. */
export type HandedRead = ReadSpan & { tree: UiNode };

/** Where a poll asks for a handed-on read: once, and an answer of `undefined` means read fresh. */
export interface FirstSample {
  take(): HandedRead | undefined;
}

/** How a poll ended: the predicate's value, or the deadline with what the last rounds knew. */
export type PollOutcome<T> =
  | { timedOut: false; value: T }
  | {
      timedOut: true;
      /** The LAST read's error — set when the final round could not read a tree, cleared by any successful read. */
      readError?: Error;
      /**
       * How many rounds READ a tree, whatever the predicate said of it. 0 means
       * the poll never saw the device — every read failed — so the timeout
       * says nothing about the screen (the flow's detect probe
       * answers "unknown" there, and the ladder refuses a destructive rung on
       * it). `readError` cannot say this: it reports only the last round.
       */
      treesRead: number;
      /**
       * The last tree read, when its round returned `Undecided`. Cleared by
       * any round that read a tree and decided — a value or `undefined` — so
       * it describes the LAST tree only; a round whose read
       * failed leaves it standing (it is still the last TREE), and
       * `readError` says that read failed — which fact a caller puts first
       * is its own wording.
       */
      undecidedTree?: UiNode;
      /**
       * The last tree read, whatever the predicate said of it — a round whose read failed leaves it standing, as
       * `undecidedTree`. For a timeout that words what the tree WAS, not what it held: a not-found on a tree whose
       * source lists the active window only carries the hint (ui-tree/miss.ts#missOf).
       */
      lastTree?: UiNode;
    };

/**
 * The wording a THROWN poll timeout shares — what was waited for, for how
 * long, and the last read error beneath it when there was one. The verifier
 * does not use it: its timeouts are failing results, worded per assert.
 *
 * `hints`, when a caller has any, are probable causes the caller knows and
 * this layer cannot (the flow's wait on an id the iOS idb tree
 * never carries). Each takes the same indented-parenthesis line as the read
 * error, so a reader finds every "why" beneath the headline in one shape —
 * but they are DROPPED when the last read failed: then the reads, not the
 * tree's contents, are the story, and a hint about what the trees held
 * would point the reader the wrong way. A read error's own later lines (the
 * idb empty tree's advice) are indented under its first, inside the same
 * parenthesis. The rule lives here, with the
 * message's shape, so every thrower gets it. Deliberately conservative:
 * the rule keys on the LAST read's error, not on `treesRead` — so a single
 * late failure after many good reads also silences the hint, although the
 * outcome could tell that case apart. A missing hint costs a reader less
 * than a misleading one, and the read error is the fresher fact. Each hint
 * takes a line, in the order given (the tap's wait on a target under idb's
 * soft keyboard: the keyboard, then idb's reasons — interact/resolve.ts
 * #notFound). A thrower whose last read failed throws the message as a
 * ui-tree/miss.ts#UnreadError (`timeoutError`), which carries those later
 * lines for a one-line reader.
 */
export const pollTimeoutMessage = (what: string, timeoutMs: number, readError?: Error, hints: readonly string[] = []): string =>
  `Timed out after ${timeoutMs}ms waiting for ${what}` +
  (readError === undefined ? '' : `\n${READ_ERROR_OPEN}${readError.message.replace(/\n/g, `\n${READ_ERROR_CONTINUATION}`)})`) +
  (readError !== undefined ? '' : hints.map((h) => `\n  (${h})`).join(''));

/** The read-error parenthesis's opening, and the indent of a multi-line read error's later lines inside it. */
const READ_ERROR_OPEN = `  (${READ_FAILED}: `;
const READ_ERROR_CONTINUATION = '   ';

/**
 * The read-error parenthesis of a pollTimeoutMessage, as ONE line — or
 * `undefined` when the message carries none. For a caller that
 * must keep a timeout on one line yet must not lose the read error: the flow
 * engine's `optional:` skip, where "Timed out … to appear" alone reads
 * exactly like a slow screen when the device was in fact unreadable. The
 * parenthesis is looked for only directly beneath the headline, where
 * pollTimeoutMessage puts it — a message that merely quotes such a line
 * further down (a FlowError's trace) is not a poll timeout's own. A
 * multi-line read error (the idb empty tree's paragraph of advice,
 * re-indented by pollTimeoutMessage) gives its FIRST line only, the
 * parenthesis closed after it: the cause, never the advice — the rule
 * every one-line quote of a read error follows (ui-tree/miss.ts#unreadWords;
 * pinned for the whole flow trace in
 * tests/flow/unread-tree-ladder.test.ts); the advice is said once per reply on
 * a line of its own, from what the error carries (ui-tree/miss.ts#UnreadError), never read back out of this
 * parenthesis. Here, beside the wording, so the
 * shape has one owner.
 */
export function readErrorLine(message: string): string | undefined {
  const [, first, next] = message.split('\n');
  if (first === undefined || !first.startsWith(READ_ERROR_OPEN)) return undefined;
  const continued = next !== undefined && next.startsWith(READ_ERROR_CONTINUATION);
  return continued ? `${first.trim()})` : first.trim();
}

/**
 * The least pause between two reads of a poll, for a pollMs at or above it — the rule, why 150, and the one poll
 * with another floor are `pauseAfterRead`'s.
 */
export const SETTLE_FLOOR_MS = 150;

/**
 * The pause `pollTree` sleeps after a round whose read took `readMs`:
 * `min(pollMs, max(floorMs, pollMs − readMs))` (docs/adr/0029-poll-cadence-counts-the-read.md), `floorMs` being
 * SETTLE_FLOOR_MS, or for a settle what the read before it asks (`PollOptions.floorByRead`).
 * Reads START about pollMs apart, rather than pollMs after the previous read ENDS: a read's own cost added on top of
 * every pause would make idb's ~167 ms read turn a 500 ms poll into a ~667 ms one, and a 2.2–2.5 s
 * `uiautomator dump` turn it into ~3 s.
 *
 * `readMs` is the READ alone — the `uiTree` call, a failed one included — never the predicate's time: a color or
 * ocr predicate captures its own settled frame, up to 1.5 s, and letting that eat the pause would shrink the gap
 * between the two trees a settle compares.
 *
 * The settle proof (resolveSettled's "the same rect on two consecutive reads") is about the two SNAPSHOTS those reads
 * took, and a read's cost says nothing about where inside the read its snapshot fell. The gap between two snapshots,
 * per source:
 * - Android's `uiautomator dump` snapshots after its own idle wait of at least a second (AOSP DumpCommand's
 *   `waitForIdle(1000, 10000)`), so two are ≥ 1 s apart with no floor, and the settle has none (but in a flow with a
 *   wipe ahead: interact/resolve.ts#SettleOptions). A read that fails before that wait (a device gone) is fast, and
 *   `pollMs − readMs` still paces the next.
 * - Android's reader (ADR 0050): the snapshot is the end of the read, after a second without an accessibility event. A
 *   first read right after an action takes that second and the next one, the screen still quiet, milliseconds: so the
 *   settle pauses the whole cadence, whatever its read took, and two snapshots are at least that far apart; any event
 *   between them makes the second wait a second more.
 * - idb: the read is short, so the remainder is slept; two snapshots are at least pollMs − the first read apart,
 *   typically ≈ pollMs — for the settle, idb's measured cadence, 300 (ios-tree-source.ts#IDB_SETTLE_CADENCE_MS; the
 *   settle's pollMs is interact/resolve.ts#settleCadence's, docs/adr/0040-the-settle-cadence-is-the-tree-sources.md).
 * - WDA: a /source (0.3–1.7 s) may snapshot anywhere inside its read, so two are at least the floor apart plus
 *   whatever of the reads lies between them. The residual: two snapshots as close as 150 ms may agree on an element
 *   moving too slowly to show a change in that time. Without the floor a slow read followed by a fast one could put
 *   them milliseconds apart.
 *
 * Why 150 ms: the settle proof already accepts two snapshots about that close — resolveSettled's run-of-one late read
 * (interact/resolve.ts, the `run === 1` branch) reads again back to back, ~167 ms apart on idb, and takes the same
 * rect as settled; it is nine frames at 60 Hz, so an element in visible motion moves between two snapshots that far
 * apart; and it is small beside the read it follows on the slow sources, so the saving survives. A judgement, not a
 * measurement; the device numbers are on the ADR.
 *
 * `min(pollMs, …)` keeps the pause from ever exceeding the caller's cadence: a pollMs below the floor is slept whole,
 * and a handed-on read's span (`PollOptions.first`, stamped by its producer — on another clock it may end before it
 * starts, a negative `readMs`) cannot lengthen it; a fresh read's, on util/clock.ts#monotonicNow, is never negative.
 */
export const pauseAfterRead = (pollMs: number, readMs: number, floorMs: number): number =>
  Math.min(pollMs, Math.max(floorMs, pollMs - readMs));

/**
 * What a predicate is told of its round: the poll's `deadline`, and `handedOn` when the tree is a handed-on read
 * (`PollOptions.first`) rather than one this poll took — a predicate that keeps a tally across rounds (the ladder's
 * rendered count, the settle's sightings) keeps the handed round out of it, so nothing but its value can count.
 */
export interface PollRound {
  deadline: number;
  handedOn?: true;
}

/**
 * Poll the UI tree until the predicate returns a value, or the deadline
 * passes. The one owner of the deadline loop (ARCHITECTURE.md §8, "waits,
 * not sleeps"): a copy of it that quietly drops the read error turns an adb
 * that is gone into "not in state" with no trace of why.
 *
 * The loop's shape is load-bearing and pinned by tests:
 * - Every round reads the tree ONCE, through readTreeOrMiss: a failed read
 *   is a miss that keeps polling, and its error is remembered so a timeout
 *   can quote it. Any later successful read clears it. A timeout also counts
 *   the rounds that read a tree (`treesRead`), so a caller can tell "never
 *   matched" from "never read".
 * - The predicate runs only on a tree it could read. A value ends the poll;
 *   `undefined` continues it; `Undecided` continues it and keeps the tree for
 *   the timeout while it is the last one read. What a round found short of a
 *   value is the caller's to remember: a value of `T` can be a final miss as
 *   well as a pass (verify/poll-verdict.ts#pollVerdicts).
 * - At least one read happens BEFORE the deadline is checked, so a
 *   `timeoutMs` of 0 is a single probe, and a budget shorter than one device
 *   read still gets one honest look (the optional-tap finding of 2026-08-19).
 * - Errors thrown by the predicate itself (an unknown state name, a viewport
 *   that cannot be read) propagate at once: they are the caller's bug or the
 *   device's, never a miss.
 * - Except a read error no wait cures (PersistentReadError, D21): the read
 *   seam throws it (readTreeOrMiss), so it leaves the poll from the round that
 *   read it, whatever was read before. The callers let it propagate (the flow
 *   engine treats it as terminal: engine.ts#isTerminal).
 * - The predicate is handed the poll's `deadline`, for a
 *   predicate that itself waits — the color and ocr asserts capture a
 *   settled frame per round, up to 1.5 s — so it bounds ITS OWN wait: the
 *   loop's deadline rule is unchanged. The deadline is checked after each
 *   round and never before a read, so the last round may begin up to one
 *   pause past the deadline and end one read after it. That slack is kept
 *   on purpose: it is the read that finds a late element (a `wait:` that
 *   lands at 8.5 s of 10 under 1.5 s dumps; a static element a slow dump
 *   needs two reads to prove still). Two tighter rules measured worse:
 *   projecting the previous round's cost shortens every caller's timeout
 *   (a static element threw after one read at 615 ms of 1500), and
 *   refusing a round after a pause that crossed the deadline turns
 *   found-late cases into timeouts AT the deadline (two of them;
 *   tests/ui-tree/read-tree.test.ts states the cases and pins the rule).
 * - The pause after a round is `pauseAfterRead` of the round's READ
 *   (docs/adr/0029-poll-cadence-counts-the-read.md), timed on the clock the
 *   deadline uses — util/clock.ts#monotonicNow, elapsed time a wall clock
 *   set back or forward does not move — so a test that drives virtual time
 *   (tests/helpers/sleep-recorder.ts) plays both out in it. The
 *   deadline is still checked after each round; the denser cadence moves
 *   where the last read starts relative to it (ADR 0029's R2, the accepted
 *   residual pinned in read-tree.test.ts).
 *
 * - A handed-on read (`opts.first`, docs/adr/0030-a-read-
 *   is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md) is round
 *   zero, asked before any device read. It may only END the poll: a value of
 *   `T` ends it there as on a fresh read; anything else — a miss,
 *   `Undecided`, a predicate's throw but a UserRegexError (a user's pattern
 *   that gave no verdict, util/user-regex.ts: none for a fresh read to
 *   overwrite, so it propagates) — is discarded, nothing of it reaches the
 *   outcome (`treesRead`, `lastTree`, `undecidedTree` count fresh reads only),
 *   the deadline is not checked, and the first fresh read follows the pause
 *   `pauseAfterRead` gives after the handed read, counted from when it ended
 *   — or at once, where the caller asks so (`afterHandedMiss`).
 *   So a handed read is a positive verdict or a first sample, never an absence
 *   and never the sole evidence of a timeout.
 * - An observer (`opts.observer`, A31: `PollObserver`) is told of each fresh
 *   read — its start, its end and, for a failed one, its error — before the
 *   predicate runs on it. A caller that needs a read's timing or its failure
 *   asks here rather than wrapping the adapter; the loop is the same without it.
 *
 * Returns an outcome rather than throwing on timeout because the callers
 * disagree about what a timeout IS: a flow wait throws, an assert returns a
 * failing result, a detect probe answers false. Each words it; this decides
 * nothing about wording.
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
      // The fresh read starts as if the handed read had been this poll's previous round: pauseAfterRead of its read,
      // less what has passed since it ended — nothing, for a span that ends after now (a `first` stamped on another
      // clock than monotonicNow): never a longer pause.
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
      treesRead++;
      lastTree = read.tree;
      const verdict = await predicate(read.tree, { deadline });
      undecidedTree = verdict === Undecided ? read.tree : undefined;
      if (verdict !== undefined && verdict !== Undecided) return { timedOut: false, value: verdict };
    }
    if (monotonicNow() >= deadline) return { timedOut: true, readError, treesRead, undecidedTree, lastTree };
    await sleep(pauseAfterRead(opts.pollMs, readMs, floorAfter(read.tree)));
  }
}
