import { everyNode, type DeviceAdapter, type Point, type UiNode } from '../adapters/types.js';
import { describeElementSpec } from '../ui-tree/element-spec.js';
import { containsPoint } from '../ui-tree/geometry.js';
import { lookOn } from '../ui-tree/look.js';
import { listedText, type NamingPolicy } from '../ui-tree/node-words.js';
import { dialectOf } from '../ui-tree/dialect.js';
import { KEYBOARD_UNLISTED, MissedError, missNote, missOf, missSawScreen, missUndecided, presentedAloneHeadline, timeoutError, type Miss } from '../ui-tree/miss.js';
import { pollTimeoutMessage, pollTree, readTreeOrMiss, type FirstSample, type PollOptions } from '../ui-tree/read-tree.js';
import { treeFingerprint } from '../ui-tree/screen-identity.js';
import { findTarget, preferInteractive, withArea, type Target } from '../ui-tree/selectors.js';
import { markedForMiss } from '../ui-tree/window-mark.js';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import { keyboardMayCoverText, keyboardUp } from './target-text.js';

/**
 * The interaction module (interact/): what it takes to ACT on an element —
 * resolve, tap, fill, scroll, swipe — written once for both callers, the flow
 * engine's steps and the MCP tools.
 *
 * One resolution policy for the same user operation, whichever caller asks:
 * a flow `tap:` and the MCP `tap` tool both wait for a zero-area-filtered,
 * rect-stable node and prefer the interactive match. The deletion test:
 * delete this module and the policy reappears in every caller — which is
 * what makes it a module, not a helper.
 *
 * This file FINDS AND SETTLES a target — the resolution policy, the settle
 * wait, presence — and holds the absence rule (`absenceError`,
 * ElementNotFoundError) the waits and `scroll_until` share, with its
 * found-but-refused counterpart (RefusedOnPresentElement). What a tap does
 * with the node it found is tap-judgement.ts's; the cut and side phrases
 * several verbs quote are target-text.ts's.
 *
 * Layering: interact sits between flow and verify (ARCHITECTURE.md §2). It
 * imports ui-tree, adapters and util only; it knows no averi.yaml type (the
 * engine converts its YAML spec — `timeout: 2s` — before calling), and no
 * MCP schema. Options are plain milliseconds.
 */

// What a caller points at, and every match of it: ui-tree/selectors.ts's (a miss asks of the target too,
// ui-tree/miss.ts).
export { findTarget, type Target } from '../ui-tree/selectors.js';

export const describeTarget = (target: Target): string =>
  typeof target === 'string' ? target : describeElementSpec(target);

/**
 * THE preference among a target's matches, before the caller's Ambiguity:
 * zero-area nodes are never targets, and among several survivors a sole
 * interactive one wins (preferInteractive, with its note). `chosen` when
 * that leaves one node — the node a tap acts on whatever its Ambiguity —
 * else the `survivors`: none, or several for the Ambiguity to decide.
 */
export function preferred(found: readonly UiNode[]): { chosen: UiNode; note?: string } | { survivors: UiNode[] } {
  const survivors = withArea(found);
  if (survivors.length === 1) return { chosen: survivors[0] };
  const pick = survivors.length > 1 ? preferInteractive(survivors) : undefined;
  return pick === undefined ? { survivors } : { chosen: pick.node, note: pick.note };
}

/**
 * The matches `scroll_until` judges: the one a tap
 * would act on when the preference picks one (`preferred`) — so the stop and
 * the next tap judge the SAME node by construction — else every match, as
 * found. Judging every match and stopping on the one more of which shows
 * stopped on a container whose id its button shares ("PARTLY UNDER …, its
 * centre clear"), and the tap that followed acted on the button and was
 * refused under the bar. With several matches and no preference the
 * scroll still judges them all (the MCP tap refuses such a selector; the
 * flow's `ambiguous: 'first'` tap takes the first — a stop on another is
 * the residual, stated).
 */
export function matchesToJudge(tree: UiNode, target: Target): UiNode[] {
  const found = findTarget(tree, target);
  const pick = preferred(found);
  return 'chosen' in pick ? [pick.chosen] : found;
}

/** A node the caller may act on, plus how it was chosen when the choice was not forced. */
export interface Resolved {
  node: UiNode;
  /** Set when several nodes matched: which one was picked and why. */
  note?: string;
}

/**
 * The default budget for "appear and hold still" (flow/config.ts documents
 * it as 5 s on a `tap:` step). Named once, here, because the wait is this
 * module's.
 */
export const DEFAULT_SETTLE_TIMEOUT_MS = 5_000;

/**
 * The settle poll's last fallback (settleCadence), and the presence poll's cadence (resolvePresent) when the caller
 * has none. The fill's value poll has its own (fill.ts#DEFAULT_VALUE_POLL_MS).
 */
export const DEFAULT_POLL_MS = 500;

/**
 * The settle's cadence — the one owner of the choice (ADR 0040): the caller's `pollMs` when it pins one (tests, and
 * any caller that must stay deterministic), else the adapter's measured fact (types.ts#DeviceAdapter.settleCadenceMs:
 * 300 on iOS, idb's and WDA's alike, once the source is chosen — adapters/auto-tree-source.ts#AutoTreeSource.settleCadenceMs is
 * undefined before), else DEFAULT_POLL_MS. Pure; 0 is a value at either level. Asked by resolveSettled only:
 * resolvePresent makes no stability claim, so a source's fact says nothing about its cadence.
 */
export const settleCadence = (adapter: Pick<DeviceAdapter, 'settleCadenceMs'>, opts: Pick<SettleOptions, 'pollMs'>): number =>
  opts.pollMs ?? adapter.settleCadenceMs ?? DEFAULT_POLL_MS;

/**
 * What to do when the policy's tie-breakers are spent and several nodes
 * still match. No default, on purpose: the choice is the caller's contract
 * with its user and must be stated where it can be read.
 *
 * - `'first'`: pick the first survivor and say so in the note. The flow
 *   engine's documented policy — a descriptor's selectors are written
 *   against a known app, and a flow that must not guess can say `role:`.
 * - `'refuse'`: throw, naming the candidates. The MCP tools' policy: an
 *   agent typing a password into `role:textfield` on a two-field login must
 *   be stopped, not told "Filled" with the choice buried in parentheses.
 *   The wording names the candidates, plus a recovery line saying how to
 *   narrow the selector.
 */
export type Ambiguity = 'first' | 'refuse';

/**
 * The `'refuse'` mode's error, as a class of its own so a caller
 * that adds context to a failed resolution can tell a refusal — whose FIRST
 * line is the finding and must stay the headline — from a timeout, without
 * reading the message. Same message, same `Error` to everyone else.
 */
export class AmbiguityRefusal extends Error {}

/**
 * The target was never there: no round of the wait that threw
 * it resolved the target at all — every tree that was read lacked an
 * actionable match. The one fact about an element that only this module
 * knows, as a class of its own so a caller that must tell "absent" from
 * "found, then something went wrong" reads it instead of guessing.
 *
 * A flow's `optional:` block is where absence is not a failure. Absence
 * deduced from missing evidence would log a fill whose field was found and
 * tapped, but whose text never landed, as "skipped step (not present)". An
 * optional step is "(not present)" exactly when this is what it threw, and
 * anything else is skipped with its own headline — save an error carrying
 * the RefusedOnPresentElement marker (`isRefusedOnPresentElement`), which
 * fails the flow.
 *
 * Deliberately narrow:
 * - A wait whose LAST read failed does not throw it — neither one that read
 *   no tree at all nor one that read a few and then lost the device: the
 *   last read's error is the fresher fact (the rule pollTimeoutMessage
 *   applies to its hint, ui-tree/read-tree.ts), and "not present" would be
 *   a claim about a screen nobody could see at the end. That timeout is
 *   an UnreadError (ui-tree/miss.ts) with the read error beneath its headline, so a dead
 *   device never reads "(not present)" in an optional skip.
 * - Nor one whose last read was BARE (ui-tree/miss.ts's `bare`: a launch's
 *   decor or splash, a layer holding only a spinner) — that read decided
 *   nothing, so the target is not known absent: a MissedError carrying the
 *   `bare` miss, whose note an optional skip says after its headline — nor
 *   one beneath a presented layer listed alone, where nobody saw the screen
 *   beneath (a plain Error, its headline the layer's). The rule is
 *   ui-tree/miss.ts#missSawScreen, which `absenceError` asks.
 * - "Found, but never held still" is not this either — the element was
 *   there; resolveSettled words that case on its own.
 * - An AmbiguityRefusal is thrown at once, by resolveNow, and is a selector
 *   problem, never absence.
 * - Only the error a caller receives counts. A KeyboardGuardError that
 *   wraps one as its `cause` (the target not coming back after the guard
 *   pressed `back` or tapped a dismissal) is not absence: something was
 *   sent by then, and its own headline says what.
 *
 * Same message shape as every poll timeout (pollTimeoutMessage); same
 * `Error` to every caller that does not ask — the MCP tools print the
 * message unchanged. `miss` is what the wait's last read saw
 * (ui-tree/miss.ts#Miss), whose note its message carries: for the engine's
 * one-line skip, "(not present)", which says it after the words
 * (`absenceError` sets it from the wait's evidence).
 */
export class ElementNotFoundError extends MissedError {}

export interface ResolveOptions {
  ambiguous: Ambiguity;
  /**
   * How an ambiguity's list names its candidates' labels (ui-tree/node-words.ts#NamingPolicy): `every-label` by their
   * length and rect, never their words, on a fill's re-reads after the focus tap (fill-refetch.ts), when any label may
   * hold the field's text — typed, or held before a clear. Absent: `own-text`, an input's own text by its length.
   */
  naming?: NamingPolicy;
}

export interface SettleOptions extends ResolveOptions {
  /** How long the element may take to appear AND hold still (for resolvePresent: to appear). Default DEFAULT_SETTLE_TIMEOUT_MS. */
  timeoutMs?: number;
  /**
   * The caller can set no `timeoutMs` (the MCP tap and type_text): a wait that ends on a bare read says what it can do
   * instead of a longer timeout (ui-tree/miss.ts#bareNote, A167).
   */
  timeoutFixed?: true;
  /**
   * The cadence of the tree reads (the pause is ui-tree/read-tree.ts#pauseAfterRead of it). resolveSettled: when
   * absent, settleCadence's doc says what applies. resolvePresent: when absent, DEFAULT_POLL_MS.
   */
  pollMs?: number;
  /**
   * A read handed on from the step before (ui-tree/read-handoff.ts;
   * docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md). Asked once. resolveSettled
   * takes it as the FIRST of the two samples the settle compares: the second is always a fresh read. resolvePresent
   * takes it as a sighting only: pollTree discards a miss on it and reads fresh, so a timeout rests on fresh reads.
   */
  first?: FirstSample;
  /**
   * What follows a handed read that did not sight the target (ui-tree/read-tree.ts#PollOptions.afterHandedMiss):
   * resolvePresent's alone. resolveSettled compares two reads and always keeps the pause.
   */
  afterHandedMiss?: PollOptions['afterHandedMiss'];
  /**
   * Keep the 150 ms floor under resolveSettled's pause whatever the read (ui-tree/read-tree.ts#PollOptions.floorByRead).
   * Set by a flow with a wipe still ahead (flow/engine.ts#FlowEngine.handed): no pause saved brings that nearer. Its
   * reads are unhurried dumps (flow/unhurried.ts).
   */
  keepFloor?: boolean;
  /**
   * The next press may well fall on what the last one did, and mean it: a `type_pin` digit pressed twice. A press on the
   * same node then waits only on a screen that has not changed (PRESS_ANSWER_MS).
   */
  samePlaceAgain?: true;
}

/**
 * How long after a press ended the next one waits for the screen to answer it: a press on a screen that shows nothing of
 * the last one, or on what the last one hit, may be that same press again, a form sent twice, while a request runs
 * without a word. Two dumps, 2 s each at most, took the second snapshot no later than this after the press, and read
 * whatever had come by then. A settle by reads whose snapshot is their end
 * (adapters/types.ts#DeviceAdapter.snapshotEndsRead) would be done sooner, so there it goes on reading until then, and
 * takes the first two reads that agree once the screen has answered and the target is another (ADR 0050).
 */
export const PRESS_ANSWER_MS = 4_000;

/** Whether a press at `at` on `tree` fell on `node`, known by its role and id; without an id by its label, which the press may change. */
const pressedAs = (tree: UiNode, at: Point, node: UiNode): boolean =>
  [...everyNode(tree)].some((n) => n.role === node.role && n.identifier === node.identifier && (n.identifier !== undefined || n.label === node.label) && containsPoint(n.rect, at));

/**
 * What is left of PRESS_ANSWER_MS after the adapter's last press, asked of a read just ended that resolved `node`; 0 where
 * the press was answered. The two trees are compared by what they list (ui-tree/screen-identity.ts#treeFingerprint: each
 * node's role, texts, id, value and place). A mark alone that changed, a node disabled say, counts as no change: that
 * can only wait longer. No tree to compare with counts as none too, one of averi's own actions since the press included.
 * What was pressed is known where the press fell (`pressedAs`): a banner may have moved it since.
 */
function unansweredMs(adapter: Pick<DeviceAdapter, 'snapshotEndsRead' | 'lastPress'>, samePlaceAgain: boolean): (tree: UiNode, node: UiNode) => number {
  const press = adapter.lastPress?.();
  if (press === undefined) return () => 0;
  const { at, on } = press;
  let pressedOn: string | undefined;
  return (tree, node) => {
    const left = PRESS_ANSWER_MS - (monotonicNow() - press.endedAt);
    if (left <= 0 || adapter.snapshotEndsRead?.(tree) !== true) return 0;
    if (on === undefined || (!samePlaceAgain && at !== undefined && (containsPoint(node.rect, at) || pressedAs(on, at, node)))) return left;
    return treeFingerprint(tree) === (pressedOn ??= treeFingerprint(on)) ? left : 0;
  };
}

/**
 * The one resolution policy, applied to one tree: zero-area nodes are never
 * targets (a collapsed or not-yet-laid-out view carries the id but no
 * surface to tap), and among several survivors a sole interactive one wins —
 * on iOS a field's title and error labels share the field's identifier — with
 * the note preferInteractive produces. What happens when that still leaves
 * several is the caller's `ambiguous` mode (see Ambiguity); a refusal throws
 * at once, since ambiguity is a selector problem, never a screen settling.
 * `undefined` means nothing actionable is in this tree yet.
 *
 * One-shot and pure: a re-read of a field between keystrokes must not wait
 * for anything.
 */
export function resolveNow(tree: UiNode, target: Target, opts: ResolveOptions): Resolved | undefined {
  const pick = preferred(findTarget(tree, target));
  if ('chosen' in pick) return { node: pick.chosen, ...(pick.note !== undefined && { note: pick.note }) };
  const candidates = pick.survivors;
  if (candidates.length === 0) return undefined;
  // The first SHOWN candidates, then how many were left out — a list that
  // stopped at five without saying so read as the whole match.
  const SHOWN = 5;
  const more = candidates.length - SHOWN;
  const summary = (sep: string) =>
    [
      ...candidates.slice(0, SHOWN).map((n) => `${n.role} id=${n.identifier} label=${listedText(n, n.label, opts.naming)}`),
      ...(more > 0 ? [`…and ${more} more`] : []),
    ].join(sep);
  if (opts.ambiguous === 'refuse') {
    throw new AmbiguityRefusal(
      `Selector matches ${candidates.length} elements: ${describeTarget(target)}\n  ${summary('\n  ')}` +
        `\nNarrow it (add role:, id: or an exact text:) so exactly one element matches`,
    );
  }
  return {
    node: candidates[0],
    note: `${candidates.length} matches, none uniquely interactive; picked the first (${summary('; ')})`,
  };
}

/**
 * A settled resolution, with the tree it came from: the second
 * of the two reads that agreed on the rect, the whole of it. The keyboard
 * guard (keyboard.ts) reads the soft keyboard off it on a platform whose
 * keyboard is in the tree — the one reading that costs no device read,
 * because this read already happened. Only resolveSettled hands it out:
 * resolveNow is the one-shot policy over a tree the caller already holds.
 */
export interface ResolvedSettled extends Resolved {
  tree: UiNode;
}

/**
 * Wait for the target to resolve to a node whose rect is identical in two
 * consecutive tree reads — screens animate on launch and transition, and a
 * tap mid-animation lands on whatever moved into that spot — then return it,
 * with the tree of that second read.
 * The rect comparison restarts whenever a round finds nothing: a node that
 * vanishes and returns has to prove it holds still again.
 *
 * Two reads that agree are not enough while the adapter's last press is unanswered (PRESS_ANSWER_MS, `unansweredMs`):
 * the reads go on, and the tree that gives the target is always asked, the late read's too. So a target may come up to
 * that long after the press, past a shorter `timeoutMs`, as two dumps gave it. A target the answer moved as the time ran
 * out gets one more read to agree with.
 *
 * Throws the shared poll-timeout wording, in one of two sentences, so an
 * element that was never on screen does not look like one that would not
 * stop moving:
 * - no round resolved the target: ElementNotFoundError, "…waiting for element
 *   X to appear" (when the last read succeeded; see ElementNotFoundError for why
 *   a wait whose last read failed is a plain Error with the same wording) —
 *   unless that last read listed a presented window ALONE (ui-tree/miss.ts's
 *   `presented`, Android's dialog or sheet): then a plain Error, "…: element X is not in
 *   the tree, which lists only the window presented on top … — close it first"
 *   (`notFound`), since nobody saw the screen beneath;
 * - some round did, but no two consecutive ones agreed on its rect (it kept
 *   moving, or kept vanishing): a plain Error, "…waiting for element X to
 *   hold still (found, but never at the same position in two consecutive
 *   reads)".
 * - the last tree read resolved it after a read that did not (or as the
 *   first read): a run of ONE sighting, with no second read within the
 *   budget to compare it with (WDA's start-up, ≈4–5 s, spent the 5 s budget
 *   inside the first read of a static title; a target seen, gone, then seen
 *   again on a slow last read is the same shape). One more read is taken past the deadline
 *   — the slack pollTree's last round already has: the same rect settles
 *   it, a different one is the movement above, worded as such ("never at
 *   the same position in two consecutive reads": the late read and the one
 *   before it disagreed — kept so on purpose).
 *   Otherwise a plain Error that
 *   says what happened, never that two reads disagreed: "…to hold still
 *   (found once, but no second read came within the budget to confirm its
 *   position)" when the late read failed, "…(found once; the one read after
 *   the budget did not find it again)" when it read a tree without it —
 *   "found on the last read" in place of "found once" when an earlier run
 *   had seen it too.
 *   One that two reads agreed on, but too soon after a press, says that instead of either.
 * The read error, when the last round could not read a tree, rides beneath
 * either so a dead device never looks like a slow screen.
 *
 * The reads' cadence is settleCadence's (the rule is its doc).
 *
 * `opts.first` (ADR 0030): a handed-on read is the first sample and nothing
 * else. Its rect is the one the first fresh read must match; it is not a
 * sighting, not a run and never the tree returned — so the settle needs one
 * fresh read that agrees with it, a handed read that did not resolve the
 * target costs nothing but its round, and every wording above (a not-found,
 * a run of one) is about the fresh reads alone.
 * Ambiguity in the handed tree throws nothing: pollTree discards a handed
 * round's throw (but a user's pattern with no verdict, ADR 0048), and the
 * fresh read refuses for itself.
 * docs/bugs/2026-10-09-hold-still-timeout-after-one-read-blames-a-moving-element.md
 */
export async function resolveSettled(
  adapter: Pick<DeviceAdapter, 'uiTree' | 'treeReadSettles' | 'snapshotEndsRead' | 'lastPress' | 'focusedWindow' | 'keyboard' | 'keyboardAdvice' | 'settleCadenceMs'>,
  target: Target,
  opts: SettleOptions,
): Promise<ResolvedSettled> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
  let lastRect: string | undefined;
  let sighted = false;
  let sightings = 0;
  let run = 0; // consecutive rounds that resolved it, up to the last tree read
  const unanswered = unansweredMs(adapter, opts.samePlaceAgain === true);
  let last: { tree: UiNode; node: UiNode } | undefined; // the last fresh read that resolved it, and what it found
  let agreed = false; // two reads in a row have agreed on its place, too soon after a press
  let waited = false; // the settle went on for the last press's sake
  const outcome = await pollTree(
    adapter,
    (tree, { handedOn }) => {
      const resolved = resolveNow(tree, target, opts);
      if (handedOn) {
        lastRect = resolved === undefined ? undefined : JSON.stringify(resolved.node.rect);
        return undefined;
      }
      if (resolved === undefined) {
        lastRect = undefined;
        run = 0;
        return undefined;
      }
      last = { tree, node: resolved.node };
      sighted = true;
      sightings++;
      run++;
      const rect = JSON.stringify(resolved.node.rect);
      if (rect === lastRect) {
        if (unanswered(tree, resolved.node) <= 0) return { ...resolved, tree };
        agreed = waited = true;
      }
      lastRect = rect;
      return undefined;
    },
    {
      timeoutMs,
      pollMs: settleCadence(adapter, opts),
      floorByRead: opts.keepFloor !== true,
      ...(opts.first !== undefined && { first: opts.first }),
    },
  );
  if (!outcome.timedOut) return outcome.value;
  let { readError } = outcome;
  // A run of one: the last tree read saw it, the one before it did not. Or two agreed too soon after a press, and it may
  // stand at its new place since. One read past the budget then, and another only where the hold asked for it: once more
  // when it is not over, once more when the answer it waited for moved the target.
  let moved = false;
  while (last !== undefined && run > 0 && (run === 1 || waited)) {
    // After a read whose snapshot was its end a second one on a quiet screen answers at once: the two are held as far
    // apart as any two of this settle (PollOptions.floorByRead), and this one past the press's time to be answered.
    const left = unanswered(last.tree, last.node);
    waited ||= left > 0;
    if (adapter.snapshotEndsRead?.(last.tree) === true) await sleep(Math.max(settleCadence(adapter, opts), left));
    const late = await readTreeOrMiss(adapter);
    readError = late.error; // the late read is now the last one
    const resolved = late.tree === undefined ? undefined : resolveNow(late.tree, target, opts);
    if (late.tree === undefined || resolved === undefined) {
      const found = sightings === 1 ? 'found once' : 'found on the last read';
      const after =
        late.tree !== undefined
          ? `${found}; the one read after the budget did not find it again`
          : agreed
            ? `${found}, but the read after the wait for the last press to be answered failed`
            : `${found}, but no second read came within the budget to confirm its position`;
      throw timeoutError(pollTimeoutMessage(`element ${describeTarget(target)} to hold still (${after})`, timeoutMs, readError), readError);
    }
    const rect = JSON.stringify(resolved.node.rect);
    sightings++;
    if (rect === lastRect) {
      if (unanswered(late.tree, resolved.node) <= 0) return { ...resolved, tree: late.tree };
      agreed = waited = true;
    } else if (waited && !moved) moved = true;
    else break;
    lastRect = rect;
    last = { tree: late.tree, node: resolved.node };
  }
  if (sighted) {
    const how = agreed ? 'found, but it did not stay where it was until the last press had its time to be answered' : 'found, but never at the same position in two consecutive reads';
    throw timeoutError(pollTimeoutMessage(`element ${describeTarget(target)} to hold still (${how})`, timeoutMs, readError), readError);
  }
  throw await notFound(adapter, target, { timeoutMs, timeoutFixed: opts.timeoutFixed }, outcome);
}

/** What a wait that gave up saw of its target — the evidence absenceError judges. */
export interface WaitEvidence {
  /** Some round matched the target (resolveSettled: resolved it; scroll_until: any match, any swipe). */
  sighted: boolean;
  /** How many rounds read a tree at all. */
  treesRead: number;
  /** The LAST read's error, when the last read failed. */
  readError?: Error;
  /** What the last read saw of a target no round matched (ui-tree/miss.ts#missOf) — the absence carries it. */
  miss?: Miss;
}

/**
 * THE rule for when a wait that gave up is absence: ElementNotFoundError
 * when no round matched the target, at least one tree was read, the last
 * read succeeded and its miss saw the screen (ui-tree/miss.ts#missSawScreen:
 * not a bare read, which decided nothing, nor a layer listed alone over the
 * screen beneath); a plain Error with the same message otherwise — the
 * element was seen, or nobody could see the screen at the end (see
 * ElementNotFoundError). The caller words the message (with `seen.miss`'s
 * note in it, ui-tree/miss.ts), and the absence carries that miss for a
 * one-line reader.
 */
export function absenceError(message: string, seen: WaitEvidence): Error {
  const miss = seen.miss ?? { of: 'none' };
  const absent = !seen.sighted && seen.treesRead > 0 && seen.readError === undefined && missSawScreen(miss);
  return absent ? new ElementNotFoundError(message, miss) : new Error(message);
}

/**
 * A wait that never resolved its target, worded for what it waited for —
 * nothing about settling — and for why its last read did not hold it
 * (ui-tree/miss.ts#missOf, the one decision, asked with the target: a match
 * only at 0×0 is the fact this wait's filter makes — still absence for
 * ElementNotFoundError's purpose, nothing was ever ACTIONABLE).
 * The last tree is first marked by the window manager's word on its window, when it may type it (one call, on this
 * miss only: ui-tree/window-mark.ts#markedForMiss).
 * The miss's note goes beneath the headline (pollTimeoutMessage says a failed last
 * read's whole error there instead: `unread`, thrown as a ui-tree/miss.ts#UnreadError carrying what a one-line quote
 * of that error leaves out). A `presented` miss says itself in place of the
 * headline, as a plain Error: beneath a presented window listed alone the target is
 * not known absent — nobody saw the screen beneath (an optional step is skipped with
 * this headline, never "(not present)", as scroll_until's stop there). A `bare` miss
 * is no absence either — the read decided nothing — so it is a MissedError carrying
 * that miss, never ElementNotFoundError: an optional step's one-line skip says its
 * note once, after this headline (flow/engine.ts#skipReason). A caller that can set
 * no timeout (`timeoutFixed`) has its bare miss marked so, and told to assert first.
 * Under idb with its soft keyboard band read up by shape (`keyboardMissNote`), the keyboard and the way out go first,
 * on a line of their own above the miss's note (D32 K1).
 */
async function notFound(
  adapter: Pick<DeviceAdapter, 'focusedWindow' | 'keyboard' | 'keyboardAdvice'>,
  target: Target,
  { timeoutMs, timeoutFixed }: { timeoutMs: number; timeoutFixed?: true },
  outcome: { readError?: Error; treesRead: number; lastTree?: UiNode },
): Promise<Error> {
  // The window manager's word on the last tree's window, asked now the wait has found nothing (ui-tree/window-mark.ts).
  const tree = await markedForMiss(adapter, outcome, target);
  const miss = missOf({ tree, readError: outcome.readError, target, timeoutFixed });
  if (miss.of === 'presented') return new Error(`Timed out after ${timeoutMs}ms: ${presentedAloneHeadline(`element ${describeTarget(target)}`, miss)}`);
  const keyboard = tree === undefined || miss.of === 'zeroArea' || missUndecided(miss) ? undefined : keyboardMissNote(adapter, tree);
  const hints = [keyboard, missNote(miss)].filter((h) => h !== undefined);
  const message = pollTimeoutMessage(`element ${describeTarget(target)} to appear`, timeoutMs, outcome.readError, hints);
  if (miss.of === 'bare') return new MissedError(message, miss);
  if (outcome.readError !== undefined) return timeoutError(message, outcome.readError);
  return absenceError(message, { sighted: false, ...outcome, miss });
}

/**
 * The soft keyboard, when it may be why a wait found nothing (D32 K1): the tree's source lists nothing beneath the
 * keyboard (ui-tree/dialect.ts#TreeDialect's `topLayerOnly`: idb's flat list; ADR 0018), and its keys are read up by
 * their shape — the band's line (ui-tree/keyboard-position.ts#KeyboardPosition.line, over
 * draw-order.ts#keyboardBandTop: a position, never a reading of the keyboard shown, K5d). Then `keyboardMayCoverText`,
 * with the adapter's own remedy, short (ui-tree/keyboard-cover.ts#readKeyboard: how it hides it, said briefly).
 * Undefined on any other tree — WDA and uiautomator list what lies beneath the keyboard, so a miss there is not the
 * keyboard's — and on an idb read with no band. Not said where the target matched only at 0×0 (`zeroArea`: it IS in the
 * tree), after a failed last read (`unread`: the hints are dropped), on a bare read (`bare`: it decided nothing, the
 * keyboard included) nor beneath a presented layer's own headline. Asked
 * of the last read only, on a miss only: one draw-order walk.
 */
function keyboardMissNote(adapter: Pick<DeviceAdapter, 'keyboard' | 'keyboardAdvice'>, tree: UiNode): string | undefined {
  const source = dialectOf(tree).topLayerOnly;
  if (source === undefined) return undefined;
  const look = lookOn(adapter, tree);
  const keyboard = keyboardUp(look.keyboard.line(), look.reading.remedy);
  return keyboard === undefined ? undefined : keyboardMayCoverText(keyboard, KEYBOARD_UNLISTED[source]);
}

/**
 * Wait only for the target to APPEAR — one round that resolves it under the
 * same policy as resolveSettled (resolveNow: zero-area nodes are never
 * targets, so a ghost node cannot pass), no settling — and return that
 * sighting. Throws in resolveSettled's never-found wording (`notFound`):
 * ElementNotFoundError where the miss saw the screen; a MissedError carrying
 * the `bare` miss when the last read was bare (ui-tree/miss.ts#missSawScreen:
 * it decided nothing); a plain Error when the last read failed or beneath a
 * presented layer listed alone.
 *
 * It lives here so the "found" fact has one owner. Its budget bounds the
 * presence check only, because a settle needs two reads and one Android dump
 * alone can outlast an optional step's budget.
 * pollTree always completes one read before its deadline is checked, so a
 * budget shorter than one read still gets one honest look. A handed-on read
 * (`opts.first`, ADR 0030) may be the sighting; a miss on it is discarded and
 * that fresh look still follows, so a never-found error rests on fresh reads.
 */
export async function resolvePresent(
  adapter: Pick<DeviceAdapter, 'uiTree' | 'focusedWindow' | 'keyboard' | 'keyboardAdvice'>,
  target: Target,
  opts: SettleOptions,
): Promise<Resolved> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
  const outcome = await pollTree(adapter, (tree) => resolveNow(tree, target, opts), {
    timeoutMs,
    pollMs: opts.pollMs ?? DEFAULT_POLL_MS,
    ...(opts.first !== undefined && { first: opts.first, afterHandedMiss: opts.afterHandedMiss }),
  });
  if (!outcome.timedOut) return outcome.value;
  throw await notFound(adapter, target, { timeoutMs, timeoutFixed: opts.timeoutFixed }, outcome);
}

// ─── Refused on a present element ────────────────────────────────────────────

/**
 * The typed marker for "the target was FOUND, and interact/ refused to tap
 * it": the element resolved — it is in the tree, on the screen
 * the author meant — on every look the refusal rests on, and a rule of
 * interact/, not its absence, is why nothing was tapped. Here, beside
 * ElementNotFoundError, as the found/absent contract the flow engine reads.
 * Carried by:
 * - the tap rules' refusals on a resolved node (tap-judgement.ts, one base
 *   class): OffScreenRefusal, CoveredRefusal and ClippedRefusal. These may
 *   follow the keyboard guard's own `back` or dismissal tap — the target was
 *   resolved again after it, and it is still there.
 * - The keyboard guard's refusals that sent NOTHING with the target resolved
 *   on both looks: KeyboardStateDisagreement (keyboard-window.ts) and
 *   KeyboardWithoutDismissal (keyboard-in-tree.ts) — but not the latter when
 *   its second look did not resolve the target again (its flag is false).
 *
 * In a flow's `optional:` block (the bug note's item 3, below), an optional
 * step is skipped only when its element is absent, and one refused on a
 * present element FAILS the flow — the interstitial is there, and skipping
 * it ran the flow on into the ladder's destructive rung (on iOS the same
 * with the keyboard up over LOGIN and no dismissal).
 * docs/bugs/2026-10-09-android-compose-button-text-refused-as-under-its-own-button.md
 *
 * Deliberately NOT carried by:
 * - AmbiguityRefusal: a selector finding, and a flow resolves with `'first'`
 *   (flow/engine.ts, FLOW_AMBIGUITY), so a flow never sees it.
 * - AfterKeyboardDismissal and AfterDismissalTap: thrown after a `back` or a
 *   dismissal tap whose effect is unknown (back may have navigated, the
 *   target may not have come back) — whether the element is still there is
 *   not known. An `optional:` skips them with their headline.
 * - ElementNotFoundError, of course, and a zero-area-only match, which is
 *   one (nothing ACTIONABLE was ever there).
 */
export interface RefusedOnPresentElement {
  readonly refusedOnPresentElement: boolean;
}

/** Does `e` carry the marker (RefusedOnPresentElement) — a tap refused on an element that was there? */
export const isRefusedOnPresentElement = (e: unknown): e is Error & RefusedOnPresentElement =>
  e instanceof Error && (e as Partial<RefusedOnPresentElement>).refusedOnPresentElement === true;
