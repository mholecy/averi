import {
  everyNode,
  PersistentReadError,
  rectArea,
  sameRect,
  sameRectWithinPixel,
  STRUCTURAL_ROLES,
  type DeviceAdapter,
  type Point,
  type UiNode,
} from '../adapters/types.js';
import { dialectOf } from './dialect.js';
import { containsPoint, screenOf } from './geometry.js';
import { fillsScreen } from './placed.js';
import { isScrollViewOf, scrolls } from './scroll-containers.js';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import type { Verdict } from './verdict.js';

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
 * What two reads say of each other lives here too: whether they are one
 * screen (`ScreenIdentity`, `sameScreen`, `anotherScreen`), which of their
 * nodes are one node (`nodeIdentity`), and whether the
 * strokes between them changed it (`screenChangedUnder`, `ScreenChange`) —
 * the one notion of which screen a read is.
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
  /** Told of each fresh read, beside what the predicate sees (`PollObserver`). */
  observer?: PollObserver;
}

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
 * #notFound).
 */
export const pollTimeoutMessage = (what: string, timeoutMs: number, readError?: Error, hints: readonly string[] = []): string =>
  `Timed out after ${timeoutMs}ms waiting for ${what}` +
  (readError === undefined ? '' : `\n${READ_ERROR_OPEN}${readError.message.replace(/\n/g, `\n${READ_ERROR_CONTINUATION}`)})`) +
  (readError !== undefined ? '' : hints.map((h) => `\n  (${h})`).join(''));

/** The read-error parenthesis's opening, and the indent of a multi-line read error's later lines inside it. */
const READ_ERROR_OPEN = '  (last UI tree read failed: ';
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
 * every trace line that quotes a read error follows (the engine's
 * `readFailed`; pinned for the whole trace in
 * tests/flow/unread-tree-ladder.test.ts). Here, beside the wording, so the
 * shape has one owner.
 */
export function readErrorLine(message: string): string | undefined {
  const [, first, next] = message.split('\n');
  if (first === undefined || !first.startsWith(READ_ERROR_OPEN)) return undefined;
  const continued = next !== undefined && next.startsWith(READ_ERROR_CONTINUATION);
  return continued ? `${first.trim()})` : first.trim();
}

/**
 * The least pause between two reads of a poll, for a pollMs at or above it — the rule, and why 150, are
 * `pauseAfterRead`'s.
 */
export const SETTLE_FLOOR_MS = 150;

/**
 * The pause `pollTree` sleeps after a round whose read took `readMs`:
 * `min(pollMs, max(SETTLE_FLOOR_MS, pollMs − readMs))` (docs/adr/0029-poll-cadence-counts-the-read.md).
 * Reads START about pollMs apart, rather than pollMs after the previous read ENDS: a read's own cost added on top of
 * every pause would make idb's ~167 ms read turn a 500 ms poll into a ~667 ms one, and Android's 2.2–2.5 s
 * `uiautomator dump` turn it into ~3 s.
 *
 * `readMs` is the READ alone — the `uiTree` call, a failed one included — never the predicate's time: a color or
 * ocr predicate captures its own settled frame, up to 1.5 s, and letting that eat the pause would shrink the gap
 * between the two trees a settle compares.
 *
 * The settle proof (resolveSettled's "the same rect on two consecutive reads") is about the two SNAPSHOTS those reads
 * took, and a read's cost says nothing about where inside the read its snapshot fell. The gap between two snapshots,
 * per source:
 * - Android: a dump snapshots after its own idle wait of at least a second (AOSP DumpCommand's
 *   `waitForIdle(1000, 10000)`, not measured here), so two are ≥ 1 s + the floor apart.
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
 * apart; and it is small beside the read it follows on the slow sources, so the saving survives: an Android round
 * pays 150 ms where it paid the whole 500. A judgement, not a measurement; the device numbers are on the ADR.
 *
 * `min(pollMs, …)` keeps the pause from ever exceeding the caller's cadence: a pollMs below the floor is slept whole,
 * and a handed-on read's span (`PollOptions.first`, stamped by its producer — on another clock it may end before it
 * starts, a negative `readMs`) cannot lengthen it; a fresh read's, on util/clock.ts#monotonicNow, is never negative.
 */
export const pauseAfterRead = (pollMs: number, readMs: number): number =>
  Math.min(pollMs, Math.max(SETTLE_FLOOR_MS, pollMs - readMs));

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
 *   `Undecided`, a predicate's throw — is discarded, nothing of it reaches the
 *   outcome (`treesRead`, `lastTree`, `undecidedTree` count fresh reads only),
 *   the deadline is not checked, and the first fresh read follows the pause
 *   `pauseAfterRead` gives after the handed read, counted from when it ended.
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
  adapter: Pick<DeviceAdapter, 'uiTree'>,
  predicate: (
    tree: UiNode,
    round: PollRound,
  ) => Promise<T | typeof Undecided | undefined> | T | typeof Undecided | undefined,
  opts: PollOptions,
): Promise<PollOutcome<T>> {
  const deadline = monotonicNow() + opts.timeoutMs;
  let readError: Error | undefined;
  let treesRead = 0;
  let undecidedTree: UiNode | undefined;
  let lastTree: UiNode | undefined;
  const handed = opts.first?.take();
  if (handed !== undefined) {
    let verdict: T | typeof Undecided | undefined;
    try {
      verdict = await predicate(handed.tree, { deadline, handedOn: true });
    } catch {
      verdict = undefined;
    }
    if (verdict !== undefined && verdict !== Undecided) {
      return { timedOut: false, value: verdict };
    }
    // The fresh read starts as if the handed read had been this poll's previous round: pauseAfterRead of its read,
    // less what has passed since it ended — nothing, for a span that ends after now (a `first` stamped on another
    // clock than monotonicNow): never a longer pause.
    const sinceEnded = Math.max(0, monotonicNow() - handed.endedAt);
    await sleep(Math.max(0, pauseAfterRead(opts.pollMs, handed.endedAt - handed.startedAt) - sinceEnded));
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
    await sleep(pauseAfterRead(opts.pollMs, readMs));
  }
}

/**
 * A fingerprint of the whole tree: every node, pre-order, by role, label,
 * identifier, value and rect, hashed (FNV-1a, 32-bit, as 8 hex digits) —
 * two reads of an unchanged screen give the same string, and any node that
 * moved, appeared, vanished or changed its text a different one (bar a
 * hash collision, one in 4·10⁹). For `scroll_until`'s "the same stroke
 * twice changed nothing at all" when the target is not in the tree
 * (interact/scroll-rounds.ts#UNMOVED_STROKES_EXHAUST). Cheap:
 * one walk, no copy — a round's tree is a few hundred nodes; kept as 8
 * characters, not the tree. Here because it is a question about a READ,
 * asked of two of them. An unchanged fingerprint says the content did not move only where the stroked scroll view
 * lists some of it where motion shows: a blank viewport dumps the same tree at every offset (scroll-clips.ts#Clips.contentToward's `blank`).
 */
export function treeFingerprint(tree: UiNode): string {
  let h = 0x811c9dc5;
  const feed = (text: string): void => {
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  };
  for (const n of everyNode(tree)) {
    const { x, y, width, height } = n.rect;
    feed(`${saysOf(n)}\u0000${x},${y},${width},${height}\u0001`);
  }
  return h.toString(16).padStart(8, '0');
}

const saysOf = (n: UiNode): string => `${n.role}\u0000${n.label ?? ''}\u0000${n.identifier ?? ''}\u0000${n.value ?? ''}`;

/**
 * The same tree within a pixel: node for node in the order listed, each saying the same (`saysOf`, what
 * `treeFingerprint` hashes besides the rect) with its rect within a pixel (a unit of the source's frames) — what two
 * fingerprints that differ may still be, where a source rounds a resting list's frames a point either way
 * (interact/motion-ledger.ts#seeMotion, the tree's unmoved test on a platform that flings).
 */
export function sameTreeWithinPixel(a: UiNode, b: UiNode): boolean {
  const left = [...everyNode(a)];
  const right = [...everyNode(b)];
  return left.length === right.length && left.every((n, i) => saysOf(n) === saysOf(right[i]!) && sameRectWithinPixel(n.rect, right[i]!.rect));
}

/**
 * The tree shows a progress indicator: a `progress` node with area —
 * Android's ProgressBar (adapters/android-tree-dialect.ts's role map), which a Compose
 * CircularProgressIndicator / LinearProgressIndicator also dumps as (its
 * progress-range semantics give the node that class name); iOS's
 * ProgressIndicator; through WDA an ActivityIndicator — React Native's
 * <ActivityIndicator>; through idb SwiftUI's ProgressView, UIKit's
 * UIActivityIndicatorView and React Native's <ActivityIndicator>, each a
 * `GenericElement` (adapters/ios-tree-source.ts#idbSpinner). A spinner keeps a fixed rect and
 * no text, so `treeFingerprint` reads a loading screen as unchanged. Asked
 * so a list still loading its next page is not called exhausted, and so a
 * screen still loading never holds (ADR 0033). Every progress node with area
 * counts, hidden or off-screen too (D27's stated residual: the safe
 * direction, every wait that asks it bounded).
 * One walk.
 */
export function showsProgress(tree: UiNode): boolean {
  for (const n of everyNode(tree)) if (n.role === 'progress' && n.rect.width > 0 && n.rect.height > 0) return true;
  return false;
}

/**
 * THE SCREEN'S IDENTITY: the `role:identifier` pair of every node that carries an identifier — what of a read says WHICH
 * screen it is, as opposed to where its content lies. Values, labels and rects are left out: typing changes the one,
 * a scroll or the keyboard the others, while an identified node keeps its id wherever it is moved. Two questions are
 * asked of two reads' identities, by an action between them:
 * - `sameScreen` (a field read back after typing): every id of the one is the other's and back — a node appearing with
 *   an id of its own (an inline error label) changes it, so the identity fallback refuses rather than read a next
 *   screen's twin field;
 * - `anotherScreen` (whether a stroke replaced the screen, `screenChangedUnder` below): each read lists ids of its own
 *   and NONE of the one is the other's — not the content moved, which keeps the ids of what still shows (and on idb's
 *   SwiftUI lists, of what lies off the screen too), but the screen replaced: a sheet or a modal dismissed, the app
 *   gone to another screen. Its own: an id on a screen frame (`isScreenFrame`) is left out, and so is a framework's
 *   (`UiNode.frameworkId`: an `android:id/` resource-id, or AppCompat's sub-decor in the app's package) — uiautomator's
 *   decor `android:id/content`, which the parser strips to `container:content`, is on every Android read, and the
 *   decor's other ids where the window draws its bars (the framework ActionBar's, the system-bar backgrounds under
 *   three-button navigation or off edge to edge) with it, as AppCompat's `action_bar_container` and `action_bar` are on
 *   every screen of an AppCompat activity; none names a screen of the app (ADR 0018, the amendments "a framework id
 *   names no screen" and "AppCompat's decor id names no screen"). A dismiss region's or a dim's id is left out too, at
 *   the cost `isScreenFrame` states. Any other id the app's own package carries on every screen (a toolbar, a bottom
 *   navigation, a fragment container) is still its own, and keeps two screens one (residual 22) — whose page inside a
 *   kept container `screenChangedUnder` then compares alone (`ScreenChange`). A read with no id of
 *   its own — a system dialog, whose every id is the platform's — says nothing either way.
 * One walk, beside `screenOf`'s.
 */
export interface ScreenIdentity {
  /** Every `role:identifier` pair the read lists. */
  readonly ids: ReadonlySet<string>;
  /**
   * The pairs of `ids` on a node that is no screen frame (`isScreenFrame`) and whose id is not a framework's
   * (`UiNode.frameworkId`) — what `anotherScreen` compares.
   */
  readonly ownIds: ReadonlySet<string>;
  /** The bare identifiers, each once, in tree order — as a sentence quotes them (`id:"…"`). */
  readonly identifiers: readonly string[];
}

/** The identity of the screen `tree` shows (`ScreenIdentity`). */
export function screenIdentity(tree: UiNode): ScreenIdentity {
  return identityOf(everyNode(tree), rectArea(screenOf(tree)));
}

/** The identity (`ScreenIdentity`) of `nodes` of a read whose screen has area `screenArea` — the whole read's, or a kept container's descendants (`keptScope`). */
function identityOf(nodes: Iterable<UiNode>, screenArea: number): ScreenIdentity {
  const ids = new Set<string>();
  const ownIds = new Set<string>();
  const identifiers = new Set<string>();
  for (const n of nodes) {
    if (n.identifier === null) continue;
    const id = `${n.role}:${n.identifier}`;
    ids.add(id);
    if (n.frameworkId !== true && !isScreenFrame(n, screenArea)) ownIds.add(id);
    identifiers.add(n.identifier);
  }
  return { ids, ownIds, identifiers: [...identifiers] };
}

/**
 * A SCREEN FRAME: a structural node (STRUCTURAL_ROLES) the size of the screen of area `screenArea`
 * (placed.ts#fillsScreen) that does not scroll (scroll-containers.ts#scrolls) — idb's `Application`, a window,
 * uiautomator's decor `content` (where it reaches SCREEN_SIZED_FRACTION of the screen), a sheet's dismiss region or a
 * dim. A touch-down on one drags nothing a stroke could have scrolled (`touchedPersists`). Its id names no screen
 * (`anotherScreen`): the app's window and decor are listed on every screen, so they would keep any two reads one; a
 * dismiss region or a dim leaves with its layer, so leaving its id out costs only the case where the layer stays and
 * every other id it lists is replaced — a recycled sheet's rows read `changed` (`ScreenChange`, RECYCLED ROWS). The
 * decor's `content` short of SCREEN_SIZED_FRACTION (under an ActionBar, in a full-screen dialog) is no frame, but its
 * `android:id/` id is left out of a screen's own ids all the same (`screenIdentity`, `UiNode.frameworkId`), as is
 * AppCompat's sub-decor's where it is short of one (its bar, the bar's container); a touch-down on either is not excused
 * here.
 */
const isScreenFrame = (n: UiNode, screenArea: number): boolean => STRUCTURAL_ROLES.has(n.role) && !scrolls(n) && fillsScreen(n.rect, screenArea);

/**
 * THE SAME NODE ACROSS READS: a node's identity — its role, id and label; its rect is what moves. Two reads' nodes of
 * one identity are taken for one node. It cannot tell apart duplicates of one label (two rows labelled alike): a
 * caller that needs one node per identity drops those.
 */
export const nodeIdentity = (n: UiNode): string => JSON.stringify([n.role, n.identifier, n.label]);

export function listedOnce(tree: UiNode): Map<string, UiNode> {
  const nodes = new Map<string, UiNode>();
  const twice = new Set<string>();
  for (const n of everyNode(tree)) {
    const key = nodeIdentity(n);
    if (nodes.has(key)) twice.add(key);
    else nodes.set(key, n);
  }
  for (const key of twice) nodes.delete(key);
  return nodes;
}

export const sameScreen = (a: ScreenIdentity, b: ScreenIdentity): boolean => a.ids.size === b.ids.size && [...a.ids].every((id) => b.ids.has(id));

export const anotherScreen = (before: ScreenIdentity, after: ScreenIdentity): boolean =>
  before.ownIds.size > 0 && after.ownIds.size > 0 && ![...before.ownIds].some((id) => after.ownIds.has(id));

/**
 * THE SCREEN CHANGED UNDER THE STROKE (iOS point 4 of docs/truth/live-ios-2026-10-18-visibility.md; ADR 0018's
 * amendment "idb's presented layer", residual 6): the first read that reads after the strokes since the last one is
 * ANOTHER SCREEN than that read — by identity, none of its own ids is listed any more, a screen frame's or a
 * framework's aside (`anotherScreen`) — and no stroke among them touched down on a node of that read that the read after STILL LISTS
 * (`touchedPersists`: a labelled node by role and label, a scroll view by its rect; the root and a screen frame
 * aside). Then what the strokes moved was not content but the screen itself: a sheet or a modal they touched down on
 * dismissed, the app gone elsewhere — and a target found now is found on that other screen, not brought into view.
 * Measured under idb: beneath the lab's large sheet (sheet-background), whose tree lists the sheet's button alone and no sign of the sheet,
 * `scroll_until` for A stroked from (201,175) on the sheet's bare surface, the stroke DISMISSED it, and the next read
 * listed the host's A–D: "fully visible after 1 swipe". It stops there, saying so, and sends nothing more onto the
 * new screen. averi never claims a stop after its own stroke changed the presented layer; where the tree shows the
 * layer, no stroke is sent at all (the marks: an idb list holding UIKit's dismiss region,
 * adapters/ios-tree-source.ts#listsPresentedLayer).
 *
 * Why both conditions: ids alone are not enough — a fling through a list whose rows carry ids of their own (row_1 …
 * row_40) can carry every listed row off a list that lists only what shows (a Compose LazyColumn, a UIKit table, an RN
 * FlatList). What tells such a fling from a dismissal is what the stroke TOUCHED: a list keeps its frame through the
 * fling (uiautomator's `scrollable` list, WDA's scroll view, at the very same rect after), a section header it touched
 * keeps its label; a dismissed sheet's own row, list or labelled surface is not listed after at all. So the excuse is
 * persistence, not being named: "the touched node names itself" would excuse exactly the sheet whose rows carry ids
 * (sheet-long-list's rows given ids, stroked from (201,175) and dismissed — read visible). Never excused: the root, and
 * a screen frame (`isScreenFrame`: idb's `Application`, a window, a dim, uiautomator's decor `content`) — every screen
 * of the app has it, so it persists across any change; sheet-background's (201,175) lies on idb's
 * `Application 'AveriLab'` alone. Residuals, stated:
 * - a screen whose reads list no id at all (idb's UIKit table rows, NI1), or none but a screen frame's (an Android
 *   screen whose views carry no resource-id: the lab's carousels, held-no), or none but a framework's (a system
 *   dialog: the app chooser, a platform AlertDialog; an AppCompat screen whose views carry no id of the app's), is
 *   never told changed; nor, on Android, is a screen replaced by one that keeps another id of the app's own package —
 *   a toolbar, a bottom navigation, a fragment container a fragment swap keeps (ADR 0018, residual 22) — unless the
 *   page lies inside a KEPT CONTAINER that holds the strokes (below). Told, measured live: edge to edge, in a centred
 *   dialog, under the framework ActionBar and under AppCompat's, and a page swapped inside an app's kept chrome, under
 *   gesture and three-button navigation; off edge to edge, read from dumps;
 * - a LIST-TO-LIST swap inside a kept container is never told: the read after's page holds a scroll view under the
 *   touch-down, which excuses it as a list scrolled while its rect changed (below);
 * - RECYCLED ROWS give a loud stop: under idb, which lists no scroll view, a fling that replaces every identified row
 *   it lists — touching down on a row or a gap — reads `changed` (the stop where the scroll could have gone on: the
 *   failure the decision prefers to a claimed stop); a list that also lists a node the read after keeps under the
 *   touch-down (a labelled header, a scroll view) is a scroll. A full 300 ms stroke flings the lab's 45-row SwiftUI
 *   picker ~1 040 pt, past all 15 rows the read before listed (every D0 repeat stopped so), so idb's full strokes are
 *   paced (interact/stroke-plan.ts#PACED; ADR 0018, "idb's presented layer", Decision 4), 524 pt in 1.5 s carrying it
 *   ~570 pt and keeping two rows. That narrows the case, not closes it: a list whose rows are taller than a stroke's
 *   overlap, or one that flings further at that pace, still reads `changed`. A sheet's dismiss region or an app's own
 *   dim over the whole screen is a screen frame, and a screen frame's id never keeps two reads one screen (UIKit's
 *   `PopoverDismissRegion` under idb and WDA, the lab's `lab.dim-cover.overlay`): a stroke that replaces every
 *   identified row of a medium sheet reads `changed` too (ADR 0018, "a screen frame's id names no screen"). On Android,
 *   edge to edge and in no KEPT CONTAINER, a list whose header collapses on the drag — the list's top alone moves —
 *   and whose identified rows all recycle reads `changed` where it scrolled: a scroll view persists only at its very
 *   rect (`touchedPersists`), and that one grew. Measured live on the lab's views-edge-collapse, the loud stop in three
 *   runs of three (ADR 0018, beside residual 22). Kept so (backlog A145): excusing a scroll view grown on its leading
 *   edge alone would also excuse a sheet's list dismissed over a host list, and, measured 2026-12-03 over the corpus's
 *   70 Android dumps then (before A143's four), 154 of the 1202 pairs of distinct dumps holding a scroll view that read
 *   `changed` (a form's dumps against a carousel list's among them);
 * - a stroke whose touched node PERSISTS while the sheet goes — a row label the host repeats by role and label (a
 *   picker sheet over a list of the same items), a title, a scroll view at the very rect of one the host lists — keeps
 *   it unchanged, the stop claimed;
 * - a presented layer that shares an id with the screen beneath, or a keyboard's ids listed at both reads, keeps it
 *   unchanged.
 * Source-agnostic: on WDA and uiautomator trees a fling that keeps its scroll view's rect is excused (outside a kept
 * container, one whose list a collapsing header resizes is not: RECYCLED ROWS); a dismissal there is their marks' to
 * stop for first.
 *
 * A PAGE SWAPPED INSIDE A KEPT CONTAINER (ADR 0018, the amendment "a page swapped inside a kept container"): where the
 * whole screen's ids keep the two reads one screen — an app's toolbar, fragment container and bottom navigation kept
 * around a page it swaps — the same question is asked of the container the strokes touched down in (`keptScope`): its
 * descendants' own ids are another screen's (`anotherScreen`), and no touch-down lies on a node that persists
 * (`touchedPersists`), nor on a scroll view among the container's descendants in the read after. That last excuse is
 * the scoped comparison's own: a list whose rect changed with the stroke (a header above it collapsing) and whose rows
 * all recycled is a scroll, not a page replaced — at the cost that a page swapped for another list is never told. On
 * uiautomator trees alone (dialect.ts#TreeDialect.activeWindow): such a dump lists one window, so a container kept in
 * both reads is that window's, never a host listed beneath a presented layer. Then `inside` names the container and
 * `gone` the page's identifiers.
 */
export interface ScreenChange {
  /**
   * Where the strokes since the read before touched down, in order — none of them on a node that persists into the read
   * after (`touchedPersists`). A kept container (`inside`) holds them all and is listed in both reads, yet is no such
   * node: it is identified and does not scroll.
   */
  readonly touchDowns: readonly Point[];
  /**
   * The identifiers that read listed (`ScreenIdentity`) and the read after does not — a screen frame's, listed at both,
   * left out — each once, in tree order: what the sentence quotes, as selectors (`id:"…"`). Inside a kept container,
   * only its descendants' are asked, each against every identifier the whole read after lists, so one that moved out of
   * the container is not gone, and where every one did, no change is told.
   */
  readonly gone: readonly string[];
  /** The kept container's identifier, when the change was told inside one (`keptScope`); absent when the whole screen was replaced. */
  readonly inside?: string;
}

/** One read as `screenChangedUnder` compares it: its tree and the screen's identity (`ScreenIdentity`). */
export interface IdentifiedRead {
  readonly tree: UiNode;
  readonly identity: ScreenIdentity;
}

/**
 * The screen changed under the strokes (`ScreenChange`), told of the whole screen or of the page inside one kept
 * container. Undefined when `touchDowns` is empty: no stroke between the two reads. Otherwise, by which of the two the
 * reads' identities ask:
 * - THE WHOLE SCREEN, where the read after is another screen by identity (`anotherScreen`): changed when no touch-down
 *   lies on a node of the read before that persists in the read after (`touchedPersists`) and some identifier the read
 *   before listed is not listed after (`gone`). Undefined when a stroke dragged what is still there, or every
 *   identifier is still listed: under another role (a `button` read back as `text`), or on what has grown into a screen
 *   frame (a sheet a stroke on it expanded to the whole screen) — the screen grew or changed a role, it was not
 *   replaced.
 * - THE KEPT CONTAINER the touch-downs landed in, where an id of its own keeps the reads one screen, on uiautomator
 *   reads alone (`changedInside`): changed, with `inside` naming the container, when the page in it is another screen
 *   by its own ids, no touch-down lies on a node that persists or on a scroll view of the page after, and some
 *   identifier of the page before is listed nowhere in the read after. Undefined when either read is another source's,
 *   no one kept container holds the touch-downs (`keptScope`), the page keeps an id of its own, a touch-down lies on
 *   what persists or on that scroll view, or every identifier of the page is still listed somewhere.
 */
export function screenChangedUnder(before: IdentifiedRead, after: IdentifiedRead, touchDowns: readonly Point[]): ScreenChange | undefined {
  if (touchDowns.length === 0) return undefined;
  if (!anotherScreen(before.identity, after.identity)) return changedInside(before, after, touchDowns);
  if (touchDowns.some((p) => touchedPersists(before.tree, after, p))) return undefined;
  return changeOf(touchDowns, before.identity.identifiers, after);
}

/**
 * The change of a read before that listed `listed` (the whole read's identifiers, or a kept container's descendants'):
 * those of them the whole read after does not list are `gone`, and none gone is no change.
 */
function changeOf(touchDowns: readonly Point[], listed: readonly string[], after: IdentifiedRead, inside?: string): ScreenChange | undefined {
  const listedAfter = new Set(after.identity.identifiers);
  const gone = listed.filter((id) => !listedAfter.has(id));
  return gone.length === 0 ? undefined : { touchDowns, gone, ...(inside !== undefined && { inside }) };
}

/**
 * The page inside a kept container changed under the strokes (`ScreenChange`, A PAGE SWAPPED INSIDE A KEPT CONTAINER):
 * both reads are uiautomator's (dialect.ts#TreeDialect.activeWindow), the strokes touched down in one kept container
 * (`keptScope`), its descendants' own ids in the two reads are another screen's (`anotherScreen`), and no touch-down
 * lies on a node that persists (`touchedPersists`) or on a scroll view among the container's descendants in the read
 * after, and some identifier of its descendants before is listed nowhere in the read after (`changeOf`). Undefined
 * otherwise.
 */
function changedInside(before: IdentifiedRead, after: IdentifiedRead, touchDowns: readonly Point[]): ScreenChange | undefined {
  if (dialectOf(before.tree).activeWindow === undefined || dialectOf(after.tree).activeWindow === undefined) return undefined;
  const screenArea = rectArea(screenOf(before.tree));
  const scope = keptScope(before.tree, after.tree, touchDowns, screenArea);
  if (scope === undefined) return undefined;
  const pageAfter = descendants(scope.after);
  const inBefore = identityOf(descendants(scope.before), screenArea);
  const inAfter = identityOf(pageAfter, rectArea(screenOf(after.tree)));
  if (!anotherScreen(inBefore, inAfter)) return undefined;
  const scrollViewAfter = (p: Point): boolean => pageAfter.some((m) => scrolls(m) && rectArea(m.rect) > 0 && containsPoint(m.rect, p));
  if (touchDowns.some((p) => touchedPersists(before.tree, after, p) || scrollViewAfter(p))) return undefined;
  return changeOf(touchDowns, inBefore.identifiers, after, scope.identifier);
}

/** Every node below `n`, pre-order, `n` itself left out. */
const descendants = (n: UiNode): UiNode[] => [...everyNode(n)].slice(1);

/**
 * The least area of a kept container (`keptScope`), as a fraction of the screen's: half. Measured live on one
 * container, the one the lab's kept chrome swaps a page in (fragment_container, 75.2 % of the screen); over the 47
 * scroll views of the Android dumps the only other identified container around one's centre is a carousel's row in a
 * list (9.3 %). A container under it is a panel of the page rather than the page.
 */
const KEPT_SCOPE_FLOOR = 0.5;

/**
 * THE KEPT CONTAINER the strokes touched down in: the deepest node of the read before that carries an identifier not a
 * framework's (`UiNode.frameworkId`), is structural (STRUCTURAL_ROLES) and does not scroll, holds every touch-down,
 * covers KEPT_SCOPE_FLOOR of the screen of area `screenArea` (the read before's) or more, and whose role and identifier
 * each read lists exactly once, at the same rect — with its node in the read after, and its identifier. Undefined when
 * no node is all that, or two at one depth are. No upper bound: a container the size of the screen is a screen frame,
 * whose descendants are the page.
 */
function keptScope(before: UiNode, after: UiNode, touchDowns: readonly Point[], screenArea: number): { before: UiNode; after: UiNode; identifier: string } | undefined {
  const floor = KEPT_SCOPE_FLOOR * screenArea;
  const onceBefore = listedOnceById(before);
  const onceAfter = listedOnceById(after);
  let deepest: { before: UiNode; after: UiNode; identifier: string; depth: number } | undefined;
  let tied = false;
  const walk = (n: UiNode, depth: number): void => {
    for (const child of n.children) walk(child, depth + 1);
    if (n.identifier === null || n.frameworkId === true || !STRUCTURAL_ROLES.has(n.role) || scrolls(n)) return;
    if (rectArea(n.rect) < floor || !touchDowns.every((p) => containsPoint(n.rect, p))) return;
    const id = `${n.role}:${n.identifier}`;
    const inAfter = onceAfter.get(id);
    if (onceBefore.get(id) !== n || inAfter === undefined || inAfter === null || !sameRect(inAfter.rect, n.rect)) return;
    if (deepest !== undefined && depth === deepest.depth) tied = true;
    else if (deepest === undefined || depth > deepest.depth) [deepest, tied] = [{ before: n, after: inAfter, identifier: n.identifier, depth }, false];
  };
  walk(before, 0);
  return deepest === undefined || tied ? undefined : deepest;
}

/** Each `role:identifier` pair `tree` lists (`ScreenIdentity.ids`), to its node — null where the tree lists it twice or more. */
function listedOnceById(tree: UiNode): Map<string, UiNode | null> {
  const nodes = new Map<string, UiNode | null>();
  for (const n of everyNode(tree)) {
    if (n.identifier === null) continue;
    const id = `${n.role}:${n.identifier}`;
    nodes.set(id, nodes.has(id) ? null : n);
  }
  return nodes;
}

/**
 * A touch-down at `point` lay on a node of `tree` (the read before) that PERSISTS in `after` — what the stroke dragged
 * is still there, so it scrolled rather than replaced the screen. The node: not the root, of some area, holding the
 * point, and no screen frame of the tree's screen (`isScreenFrame`: idb's `Application 'AveriLab'`, a window, a dim —
 * the frame every screen of the app has, persisting across any change). It persists when `after` lists:
 * - for a node with a label and no identifier, a node of the same role and label, unidentified too;
 * - for a node that SCROLLS (scroll-containers.ts#scrolls), a scroll view of the very same rect
 *   (scroll-containers.ts#isScrollViewOf) — a list keeps its frame through a fling that recycles every row.
 * Not by its identifier: this is asked only of two reads that share no id of their own (`anotherScreen`: a screen
 * frame's and a framework's aside), or whose pages inside a kept container share none (`changedInside`), and a frame
 * is never the node, so an identified node never persists; a shared node — `content` below an ActionBar, AppCompat's
 * bar, the kept container itself — is identified and does not scroll, so it is not excused. A sheet's own row, its
 * list, its labelled surface are gone once the stroke dismissed the sheet: no excuse.
 */
function touchedPersists(tree: UiNode, after: IdentifiedRead, point: Point): boolean {
  const screenArea = rectArea(screenOf(tree));
  const afterNodes = [...everyNode(after.tree)];
  const persists = (n: UiNode): boolean =>
    (n.identifier === null && n.label !== null && afterNodes.some((m) => m.role === n.role && m.identifier === null && m.label === n.label)) ||
    (scrolls(n) && afterNodes.some((m) => isScrollViewOf(m, n.rect)));
  return [...everyNode(tree)].some((n) => n !== tree && rectArea(n.rect) > 0 && containsPoint(n.rect, point) && !isScreenFrame(n, screenArea) && persists(n));
}

/** The accessibility label iOS gives a sheet's grabber — WDA's `label`, idb's `AXLabel` — whose value is the sheet's detent. */
const SHEET_GRABBER = 'Sheet Grabber';

/** The top sheet's grabber as `sheetDetent` reads it: the detent it reports and how many grabbers the tree holds. */
export interface SheetDetent {
  detent: string;
  grabbers: number;
}

/**
 * The top sheet's grabber in a tree: the detent it reports (`Half screen`, `Expanded`) and how many grabbers the tree
 * holds — one per sheet that shows one. The top sheet's is the LAST node labelled `Sheet Grabber` in tree order (a
 * sheet presented later is dumped later); undefined when the tree holds none (Android, a screen with no sheet) or when
 * that grabber exposes no value. Both iOS sources give it. `scroll_until` compares its first and last reads' to say a
 * sheet moved (interact/scroll-rounds.ts#DetentMove), and the count is what tells it the last grabber is the same
 * sheet's in both. The label is matched as the devices measured dump it (English); a label in another language is
 * not read. One walk.
 */
export function sheetDetent(tree: UiNode): SheetDetent | undefined {
  let top: UiNode | undefined;
  let grabbers = 0;
  for (const n of everyNode(tree)) {
    if (n.label !== SHEET_GRABBER) continue;
    top = n;
    grabbers++;
  }
  return top === undefined || top.value === null ? undefined : { detent: top.value, grabbers };
}
