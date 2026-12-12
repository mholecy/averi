import { everyNode, type UiNode } from '../adapters/types.js';
import type { Edge } from './geometry.js';
import { presentedAloneOf, type MarkedLayer } from './presentation.js';
import { dialectOf, type TopLayerOnlySource } from './dialect.js';
import { clips, showsScroller } from './scroll-containers.js';
import { findTarget, hasArea, soleIdOf, type Target } from './selectors.js';
import { clippedOutText, revealText } from './sides.js';
import { presentedLayerName, presentedRemedy } from './remedy-text.js';
import { bareReadingOf, type BareReading } from './bare-tree.js';
import { isBareTreeMemo } from './verdict.js';
import { errorAfterHeadline, errorHeadline } from '../util/error-message.js';

/**
 * WHY A WAIT ENDED UNANSWERED: the one decision behind every reply that says a target is not in the tree, or that a
 * poll could not decide. Asked once, of the target and the LAST read the wait made (`missOf`), and worded once
 * (`missNote`, and `presentedAloneHeadline` for the one reply whose headline it is); each reply only picks the layout —
 * beneath a thrown poll timeout's headline (ui-tree/read-tree.ts#pollTimeoutMessage), or after a one-line not-found in
 * a parenthesis (`withMissNote`) — and adds its own headline and flow-step advice. Which misses are absence
 * (`missSawScreen`) and which decided nothing (`missUndecided`) are ruled here too.
 *
 * The facts, in the one precedence (ADR 0018 decision 5, its A150 amendment):
 * - `unread`: the last read failed — its error is the story (a note about what an earlier tree held would point the
 *   wrong way), carried for its one-line words (`unreadWords`: the first line, the cause, never a paragraph of advice);
 *   a thrown poll timeout says the whole error beneath its headline itself (read-tree.ts#pollTimeoutMessage);
 * - `zeroArea`: the last tree matched the target, but only with zero-area nodes — which says it IS in the tree, so it
 *   outranks every fact about what the tree does not list, the tree's bareness among them (a match of any area
 *   answers presence: verdict.ts#presenceVerdict). Asked of every match the tree holds (selectors.ts
 *   #findTarget), so it is said only by a reader whose resolution filters zero-area nodes out and still missed
 *   (interact/resolve.ts#resolveNow); a tree assert, a `wait:` and `scroll_until` count such a node found, and
 *   never miss on a tree that holds one. idb reports a node scrolled above the top of a scroll view as 0×0, and the
 *   wait read "to appear" for a node the snapshot showed; a collapsed view carries its id at 0×0 too, which is why
 *   the note names both (docs/bugs/2026-10-08-ios-tap-off-screen-reported-done.md). Where every such match was dumped
 *   clipped out of its scroll container (Android's inverted bounds, UiNode.clippedOut: Settings' `Apps` under the
 *   collapsing app bar read "0×0" for a `126x-239` node) the note says where, and the way back when the sides agree;
 * - `bare`: the last tree was bare (bare-tree.ts: only wrappers, unlabeled decoration, a launch's decor or splash),
 *   so it could not decide the question — no knowledge, whatever the source says of its windows: its BareReading and
 *   cure (bare-tree.ts#bareReadingOf, where A124's spinner exception is decided). Said for a target no bare read
 *   matched whose cure is `awaitRender` (a screen not rendered yet, or a presented layer still loading) — marked
 *   `scroller` where the reader strokes (`strokes`) and the tree holds a node that scrolls
 *   (scroll-containers.ts#showsScroller): `scroll_until` strokes such a tree rather than hold it for its render, so
 *   its note says that, not a deadline (`strokedBareNote`), and it is no less undecided (ADR 0018's A184
 *   amendment); marked `timeoutFixed` where the reader's caller can set no timeout (`timeoutFixed`: the MCP tap and
 *   type_text), so its note says what that caller can do instead of a longer timeout (`bareNote`); one whose cure
 *   is `closeLayer` is a presented layer listed alone, and a reader with a target hears it as `presented` (below),
 *   decision 4's words for the same cure. A reader with no target says `bare` only where its own verdict on the tree
 *   was `unknown` (`undecided`, the poll's fact: a bare tree can decide an absent check, a wrapper matched and
 *   visible), with either cure;
 * - `presented`: the tree's source marks its root presented — a layer listed ALONE (ui-tree/presentation.ts
 *   #Presentation.alone: Android's dialog, a sheet whose scrim the dump carries, its active window; idb's flat list
 *   holding UIKit's dismiss region, its top layer: `ListedAs`), the screen beneath unlisted: the layer named
 *   (`presentedLayerName`) and the remedy, close it first — in one phrase with no parenthesis inside, since a
 *   one-line reply says it in one; the tap's headline keeps `presentedRemedy`'s words. Where the window listed
 *   alone holds a scroll view of its own (`mayLieIn`), the target may as well be a row of that list not laid out yet
 *   — a lazy list composes only what shows (form-picker's country sheet, whose far rows `scroll_until` reaches on the
 *   sheet's own list): the words then say that first, scroll_until it in that list, and close it first only if not —
 *   never "no scroll moves it out", which would send an agent to dismiss the very window it needs. Not where the
 *   reader has already stroked that list (`scrolled`: `scroll_until`'s own stop, ADR 0018's amendment "Android's
 *   window by the window manager's word", decision 4), nor on idb's flat list, which lists no scroll view (the remedy
 *   stays as it was: ADR 0018, residual 18);
 * - `activeWindow`: the source lists the active window only (dialect.ts#TreeDialect.activeWindow, uiautomator) and marks no
 *   presented window — a sheet or a dialog it does not mark (a fully expanded bottom sheet with no scrim, form-picker;
 *   a full-screen dialog; a window against the screen's edge: ADR 0018's residuals 18 and 19) still hides the screen
 *   beneath, and nothing in the dump tells it from no window at all: ACTIVE_WINDOW_HINT, a possibility, never the cause.
 *   Where the window manager typed the window after the read (ui-tree/window-mark.ts, on a miss only), its word is in
 *   the root's marks: a Dialog's window is `presented` (above), and the activity's own window alone (`activeWindow`
 *   `screenAlone`) is `none` — no hint; with no word (the call failed, the frames disagree) the hint stays;
 * - `noIdListed`: the tree is idb's flat list (its own mark, below), the target named an id ALONE, nothing matched (on
 *   a read that is not bare — a bare one was decided above: a launch-transition read lists nothing of the app's, so
 *   its ids say nothing of the screen), and no element of the read carries an identifier at all — a fact the read states,
 *   so no `id:` selector can match anything in it: the wait is hopeless, not late. Why the read lists none is not in
 *   the read, so the words give the fact and idb's dialect as possibilities (`IDB_UNLISTS`), with the remedies a
 *   read without ids leaves: close what lies over the element, a `text:` or `label:` selector, or WDA. Measured on a
 *   UIKit table whose cells' labels carry ids WDA reads from the same process (docs/bugs/2026-10-16-lab-ios-idb-lists-
 *   uikit-table-rows-without-their-identifier.md) and on an alert whose read is the alert alone (alert-dim);
 * - `idUnlisted`: the same, on a read that lists other identifiers — the tree is idb's flat list (its own mark,
 *   dialect.ts#TreeDialect.topLayerOnly — the tree's, not averi.yaml's nor the adapter's: the mark is on every tree idb's parser gives,
 *   adapters/ios-tree-source.ts#markIdbDialect, and on no other), the target named an id ALONE (selectors.ts
 *   #soleIdOf), and no read held it. idb returns the accessibility elements of the top layer
 *   only, so an id can be in no read for any of idb's reasons (`IDB_UNLISTS`): set on a CONTAINER (SwiftUI
 *   `.accessibilityElement(children: .contain)`, a React Native `testID` on a non-interactive host view: measured
 *   2026-10-05, docs/bugs/2026-10-06-wait-timeout-no-hint-for-ids-idb-cannot-see.md), dropped (the UIKit cell), or
 *   on an element beneath the keyboard or a presented sheet, alert or cover (the lab's form-keyboard, sheet-background,
 *   dim-cover, form-picker captures). The miss knows only that the id was in no tree it read, so it names them all —
 *   possibilities, never the cause;
 * - `none`: a tree that lists every window (WDA), or idb's with no presented layer marked and no id-alone target, and
 *   matched nothing.
 *
 * A reader that asks of the tree alone passes no target, and gets no fact of the target: no `zeroArea`, no
 * `noIdListed`, no `idUnlisted`, and `bare` only where it says it was `undecided`. One that words no not-found (an
 * absent assert, a flow's `wait:` on an absence or a state, a `branch:`) says a note only for a miss that decided
 * nothing (`missUndecided`), never the tree's window facts (ADR 0018 decision 5).
 */
export type Miss =
  | { readonly of: 'unread'; readonly error?: Error }
  | { readonly of: 'zeroArea'; readonly clippedOut: readonly Edge[] }
  | { readonly of: 'bare'; readonly reading: BareReading; readonly scroller?: true; readonly timeoutFixed?: true }
  | { readonly of: 'presented'; readonly layer: MarkedLayer; readonly listed: ListedAs; readonly mayLieIn?: InPresentedWindow }
  | { readonly of: 'activeWindow' }
  | { readonly of: 'noIdListed'; readonly id: string }
  | { readonly of: 'idUnlisted'; readonly id: string }
  | { readonly of: 'none' };

/**
 * THE hint of strokes that moved nothing on a tree whose source lists only the top layer (`TopLayerOnlySource`), as
 * `scroll_until`'s unmoved stop says it (interact/scroll-text.ts#boundText) — a possibility, never the cause, as
 * `ACTIVE_WINDOW_HINT` is.
 */
export const TOP_LAYER_ONLY_HINT: Record<TopLayerOnlySource, string> = {
  idb: 'idb lists only what a presented sheet, alert or cover leaves to accessibility: if the element lies beneath one, close it first',
};

/**
 * What a tree whose source lists only the top layer (`TopLayerOnlySource`) leaves out under the soft keyboard, as the
 * tap's and fill's wait says it beside the keyboard's line (interact/target-text.ts#keyboardMayCoverText, D32 K1).
 */
export const KEYBOARD_UNLISTED: Record<TopLayerOnlySource, string> = { idb: 'idb lists nothing beneath it' };

/** THE hint of a miss on a tree whose source lists the active window only and marks no window presented (`Miss`'s `activeWindow`). */
export const ACTIVE_WINDOW_HINT = 'the tree lists only the active window: if a sheet or a dialog is open over the screen, close it first';

/**
 * What a tree that lists a presented layer ALONE lists it as (`Miss`'s `presented`), which its sentences name: the
 * active `window` (uiautomator's root, dialect.ts#TreeDialect.activeWindow), or the `layer` on top (idb's flat list — what a
 * presentation leaves to accessibility).
 */
export type ListedAs = 'window' | 'layer';

/**
 * Where in a presented window listed alone a target missing from the tree may still lie (`Miss`'s `presented`
 * `mayLieIn`): `itsScrollView` — the window holds a scroll view of its own, which the reader has not stroked, so the
 * target may be a row of it not laid out yet.
 */
export type InPresentedWindow = 'itsScrollView';

/** What the tree lists when it lists a presented layer alone, as the tap's headline says it (`presentedAloneHeadline`). */
const PRESENTED_ALONE: Record<ListedAs, string> = {
  window: 'lists only the window presented on top (the tree source lists the active window alone)',
  layer: 'lists only the layer presented on top (the tree source lists nothing beneath a presented layer)',
};

/**
 * THE LAST READ a miss is asked of (`missOf`): the tree it read (`tree`), or the error that stood in for it
 * (`readError`, which outranks any tree: `unread`), and whether the reader's own verdict on that tree was `unknown`
 * (`undecided`: read-tree.ts#PollOutcome's `undecidedTree`, which is that tree whenever it is set). A poll's timeout
 * gives it as `lastReadOf` says.
 */
export interface LastRead {
  readonly tree?: UiNode;
  readonly readError?: Error;
  readonly undecided?: boolean;
}

/**
 * A timed-out poll's last read (read-tree.ts#PollOutcome) as a miss is asked of it (`LastRead`): its last tree — or
 * `tree`, that tree as the window manager's word marked it (window-mark.ts#markedForMiss) — its error, and whether
 * the poll left that tree undecided.
 */
export const lastReadOf = (
  outcome: { readonly readError?: Error; readonly undecidedTree?: UiNode; readonly lastTree?: UiNode },
  tree: UiNode | undefined = outcome.lastTree,
): LastRead => ({ tree, readError: outcome.readError, undecided: outcome.undecidedTree !== undefined });

/**
 * THE decision: why `target` is not in the last read of a miss (`Miss`, in its precedence), asked of that read
 * (`LastRead`); `target` what the miss looked for, when the reader has it; `scrolled` —
 * the reader stroked the presented window's own scroll view for it already (`scroll_until`), so no `mayLieIn`;
 * `strokes` — the reader strokes a bare tree that holds a node that scrolls rather than hold it (`scroll_until`), so
 * its `bare` miss on one is marked `scroller`; `timeoutFixed` — the reader's caller can set no timeout (the MCP tap and
 * type_text), so its `bare` miss is marked `timeoutFixed`. Asked after a miss: of a tree that holds a match with area it says only
 * the tree's own facts (`presented`, `activeWindow`).
 */
export function missOf({
  tree,
  readError,
  target,
  scrolled,
  strokes,
  timeoutFixed,
  undecided,
}: LastRead & {
  readonly target?: Target;
  readonly scrolled?: boolean;
  readonly strokes?: boolean;
  readonly timeoutFixed?: boolean;
}): Miss {
  if (readError !== undefined || tree === undefined) return { of: 'unread', ...(readError !== undefined && { error: readError }) };
  const matched = target === undefined ? [] : findTarget(tree, target);
  if (matched.length > 0 && !matched.some(hasArea)) return { of: 'zeroArea', clippedOut: clippedOutOf(matched) };
  if (target !== undefined && matched.length === 0) {
    // A layer listed alone with no spinner: to a reader with a target, `presented` below says the same cure.
    const reading = awaitingRender(tree);
    if (reading !== undefined) {
      const scroller = strokes === true && showsScroller(tree);
      return { of: 'bare', reading, ...(scroller && { scroller: true as const }), ...fixed(timeoutFixed) };
    }
  }
  if (undecided === true) {
    const reading = bareReadingOf(tree);
    if (reading.cure === 'awaitRender' || target === undefined) return { of: 'bare', reading, ...fixed(timeoutFixed) };
  }
  const dialect = dialectOf(tree);
  const alone = presentedAloneOf(tree);
  if (alone !== undefined) {
    const listed: ListedAs = dialect.activeWindow !== undefined ? 'window' : 'layer';
    // The window listed alone IS the tree: a scroll view anywhere in it is the window's own. One that scrolls NOW
    // (uiautomator's scrollable="true", scroll-containers.ts#clips): a lazy list with rows not laid out has a range to
    // scroll, while a ScrollView-classed node that fits (an AlertDialog's message) is no list to look in.
    const ownList = listed === 'window' && scrolled !== true && [...everyNode(tree)].some(clips);
    return { of: 'presented', layer: alone, listed, ...(ownList && { mayLieIn: 'itsScrollView' as const }) };
  }
  if (dialect.activeWindow === 'mayHide') return { of: 'activeWindow' };
  const id = dialect.topLayerOnly === 'idb' && target !== undefined && matched.length === 0 ? soleIdOf(target) : undefined;
  if (id === undefined) return { of: 'none' };
  return listsNoId(tree) ? { of: 'noIdListed', id } : { of: 'idUnlisted', id };
}

/** A `bare` miss's `timeoutFixed` mark, when the reader's caller can set no timeout. */
const fixed = (timeoutFixed: boolean | undefined): { timeoutFixed?: true } => (timeoutFixed === true ? { timeoutFixed: true } : {});

/**
 * The reading of a read that awaits its render — `missOf`'s `bare` for a target the read holds no match of: the tree is
 * bare and its cure is `awaitRender` (bare-tree.ts#bareReadingOf: a launch's decor or splash, a screen or a presented
 * layer holding only a spinner); undefined for any other tree, a presented layer listed alone with nothing in it among
 * them (its cure is to close it: `presented`). Asked of every read of a reader that acts on the screen between its
 * reads, before it acts: no swipe on such a read (interact/scroll-rounds.ts#round) unless it holds a node that scrolls
 * (scroll-containers.ts#showsScroller).
 */
export const awaitingRender = (tree: UiNode): BareReading | undefined => {
  if (!isBareTreeMemo(tree)) return undefined;
  const reading = bareReadingOf(tree);
  return reading.cure === 'awaitRender' ? reading : undefined;
};

/** No element of the read carries an identifier (`noIdListed`): a walk of idb's flat list that stops at the first one. */
function listsNoId(tree: UiNode): boolean {
  for (const n of everyNode(tree)) if (n.identifier !== null) return false;
  return true;
}

function clippedOutOf(matched: readonly UiNode[]): Edge[] {
  const sides = new Set(matched.map((n) => n.clippedOut));
  return sides.has(undefined) ? [] : ([...sides] as Edge[]);
}

/**
 * Every match 0×0, as a reply says it: the tap's note when no match names the side it was clipped out at
 * (`zeroAreaNote`), and within's absent refusal always (interact/scroll-text.ts#withinText).
 */
export const ONLY_ZERO_AREA = 'only 0×0 nodes (scrolled off screen, or collapsed)';

/** The note beneath a never-resolved wait whose last tree matched the target only at 0×0, clipped out nowhere it can name. */
const ZERO_AREA_HINT = `it matched ${ONLY_ZERO_AREA} — if it is in a scroll view, scroll_until it first`;

/** The zero-area note: where the matches were clipped out, and the scroll back when there is one side (`ZERO_AREA_HINT` when they name none). */
function zeroAreaNote([only, ...more]: readonly Edge[]): string {
  if (only === undefined) return ZERO_AREA_HINT;
  if (more.length > 0) return `it matched only nodes ${clippedOutText([only, ...more])} — scroll_until it first`;
  return `it matched only nodes ${clippedOutText([only])} (scrolled past it) — ${revealText(only)} first`;
}

/** THE remedy both of idb's dialect notes end on (`noIdListed`, `idUnlisted`): the tree source that lists identifiers. */
export const TREE_SOURCE_REMEDY = 'set app.ios.treeSource: wda in averi.yaml';

/** THE fact of `noIdListed`'s note, as its words say it — the phrase a judge of the reply reads. */
export const NO_ID_LISTED = "idb's read lists no id on any element";

/**
 * Why idb may list no element by an id the app sets — every reason measured, none of them the cause (the read cannot
 * tell them apart): both of idb's dialect notes say them, after their fact, as possible reasons. One phrase with no
 * parenthesis inside, since a one-line reply wraps the note in one (`withMissNote`); the container's forms (SwiftUI's
 * `.contain`, a React Native `testID` on a non-interactive view) are the ui_snapshot description's and the
 * troubleshooting reference's, not each reply's. The phrase a judge of the reply reads.
 */
export const IDB_UNLISTS =
  'idb lists nothing beneath the keyboard or a presented sheet, alert or cover, and drops some ids, ' +
  "any set on a container and a UIKit table cell label's among them";

/**
 * The phrase both notes' remedies open with, after their fact and idb's reasons: close what lies over the element;
 * else, if it shows, what each read leaves. The phrase a judge of the reply reads.
 */
export const COVERED_FIRST = 'If something covers it, close that first; if it is showing,';

/** The note of a read that lists no identifier (`noIdListed`): the fact, idb's reasons, then the remedies — a `text:`/`label:` selector among them. */
const noIdListedNote = (id: string): string =>
  `no tree read contained id:${JSON.stringify(id)}, and ${NO_ID_LISTED}. Possible reasons: ${IDB_UNLISTS}. ` +
  `${COVERED_FIRST} ask for it by text: or label:, or ${TREE_SOURCE_REMEDY}`;

/**
 * The note of an id idb's reads never listed (`idUnlisted`): the fact, idb's reasons, the remedies. Flow-step advice
 * ("wait on an id idb does list") is the flow's, added after it (flow/engine.ts#waitTimeoutHint).
 */
const idUnlistedNote = (id: string): string =>
  `no tree read contained id:${JSON.stringify(id)}. Possible reasons: ${IDB_UNLISTS}. ${COVERED_FIRST} ${TREE_SOURCE_REMEDY}`;

/**
 * Whether the miss's note already says that idb lists nothing beneath a presented layer (`IDB_UNLISTS`): a reply that
 * carries it says `TOP_LAYER_ONLY_HINT` no second time.
 */
export const saysTopLayerOnly = (miss: Miss): boolean => miss.of === 'noIdListed' || miss.of === 'idUnlisted';

/** THE opening of every reply's words for a failed tree read — the thrown block's (read-tree.ts#pollTimeoutMessage) and the one-line `unreadWords`. */
export const READ_FAILED = 'last UI tree read failed';

/**
 * A failed read in one line: the error's first line, the cause, never the paragraph of advice after it (idb's empty
 * tree: adapters/ios-tree-source.ts#IdbEmptyTreeError) — the rule util/error-message.ts#errorHeadline states. Quotes
 * the error's scrubbed `message` alone, never its `stderr`, `stdout`, `command` or `cause` (ADR 0043).
 */
export const unreadWords = (error: Error): string => `${READ_FAILED}: ${errorHeadline(error)}`;

/**
 * What `unreadWords` leaves out — a read error's later lines (idb's empty tree's advice, an ExecError's argv and
 * stderr beneath its first line), trimmed and joined as one line — or `undefined` when it has none. A reply that
 * quotes a read error on one line says this once, as a `READ_ADVICE` line (A165): flow/engine.ts#FlowEngine's trace,
 * run/run-reply.ts#legText for the asserts; a thrown error carries it as data (`UnreadError`). Like `unreadWords`, the
 * scrubbed `message` alone (ADR 0043): util/error-message.ts#errorAfterHeadline, which an adapter's read error says
 * through too (adapters/ios-foreground.ts's launch and link notes).
 */
export const unreadAdvice = (error: Error): string | undefined => errorAfterHeadline(error);

/** The label of the line a reply says a read error's advice on (`unreadAdvice`): `↳ read error: <advice>`. */
export const READ_ADVICE = '↳ read error';

/** `advice` on its line (`READ_ADVICE`), as a reply's text says it. */
export const readAdviceLine = (advice: string): string => `${READ_ADVICE}: ${advice}`;

/**
 * A failure whose message quotes the last read's failed error, carrying what a one-line quote of that error leaves out
 * (`readAdvice`, `unreadAdvice` of it; `undefined` when it has no later lines) as data, never parsed back out of the
 * message. Its message says those words itself — the whole error beneath a poll timeout's headline
 * (read-tree.ts#pollTimeoutMessage), a one-line quote with its `READ_ADVICE` line last (`withReadAdvice`), or the
 * read error's own message (interact/keyboard-in-tree.ts's confirming read after the post-fill dismissal) — so a
 * reader that quotes it on one line (flow/engine.ts's `optional:` skip) says the carried words once on their own line,
 * and one that says the message whole says nothing more. Only the words ride, never the read error (ADR 0043).
 */
export class UnreadError extends Error {
  readonly readAdvice: string | undefined;

  constructor(message: string, readError: Error, options?: ErrorOptions) {
    super(message, options);
    this.readAdvice = unreadAdvice(readError);
  }
}

/**
 * The advice `e` carries — the first `UnreadError` in its `cause` chain, `e` itself first — when its read error had
 * later lines. The chain is walked because a wrapper with a cause keeps that cause's later lines in its own message:
 * interact/keyboard-model.ts#failedLookMessage (the keyboard guard's errors) swaps only the headline, flow/engine.ts's
 * `OptionalNotSkipped` says the refusal's message whole after its own words, `LostAfterSighting` says its cause's
 * message, and a fill whose re-read failed (interact/fill.ts#FillValueFailure) says its cause's message as its own.
 * So the wrapper says the carried words, and its one-line quote does not. Bounded, as a chain may loop.
 */
export const readAdviceCarried = (e: unknown): string | undefined => {
  for (let at = e, depth = 0; at instanceof Error && depth < 16; at = at.cause, depth++) {
    if (at instanceof UnreadError) return at.readAdvice;
  }
  return undefined;
};

/**
 * A poll timeout's failure (read-tree.ts#pollTimeoutMessage's `message`): an `UnreadError` when its last read failed
 * (`readError`), a plain Error otherwise.
 */
export const timeoutError = (message: string, readError: Error | undefined): Error =>
  readError === undefined ? new Error(message) : new UnreadError(message, readError);

/**
 * A one-line reply that quotes `readError` (`unreadWords`) as an `UnreadError`, with the words that quote leaves out on
 * a `READ_ADVICE` line beneath it when there are any: `scroll_until`'s failure on a read that failed
 * (interact/scroll-text.ts#scrollFailure), whose message the MCP tool replies whole and a flow quotes by its first line.
 */
export const withReadAdvice = (message: string, readError: Error): UnreadError => {
  const advice = unreadAdvice(readError);
  return new UnreadError(advice === undefined ? message : `${message}\n${readAdviceLine(advice)}`, readError);
};

/** What a caller that can set no timeout can do instead of a longer one (`bareNote`): an assert waits as long as it is told. */
const TIMED_ASSERT_FIRST = 'asserting it present with a longer timeout first';

/**
 * A bare read's note (`bare`): `the last UI tree read was bare, 7 nodes (roles: container ×6, image ×1) holding
 * nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon), so it could not
 * decide this — the screen had not rendered by the deadline; compare with screenshot, and a longer timeout may be all
 * it needs`. The shape and what it holds are the tree's bare-tree.ts#bareReadingOf; a presented layer listed alone
 * (cure `closeLayer`) holds bare-tree.ts#PRESENTED_ALONE_CONTENTS instead, on a rendered screen no longer timeout
 * changes: its advice is to close the layer. A miss marked `scroller` says `strokedBareNote` instead. `timeout` is
 * the field's name in an averi.yaml step and in an assert spec alike; a caller that can set none (`timeoutFixed`: the
 * MCP tap and type_text, whose wait is the settle budget) is told the one way it has to wait longer,
 * `TIMED_ASSERT_FIRST` (A167). The ladder's "every UI tree read was bare, the last one …"
 * (flow/engine.ts#describeUnreadCause) is a different fact — a whole probe, not the last round — and keeps its own
 * sentence around the same reading.
 */
export const bareNote = ({ shape, cure, contents }: BareReading, timeoutFixed = false): string =>
  `the last UI tree read was bare, ${shape} holding ${contents}, so it could not decide this — ` +
  (cure === 'closeLayer' ?
    'the screen is rendered and no longer timeout changes this read: close the layer, or compare with screenshot'
  : `the screen had not rendered by the deadline; compare with screenshot, and ${timeoutFixed ? TIMED_ASSERT_FIRST : 'a longer timeout'} may be all it needs`);

/**
 * The note of a `bare` miss marked `scroller`: a bare tree holding a node that scrolls, which the reader does not hold
 * for its render (interact/scroll-rounds.ts#round), so the call ended at its own bound, not at a render's deadline —
 * `bareNote`'s "had not rendered by the deadline … a longer timeout" would be false of it. True at any swipe count,
 * none sent included. Nothing in the read tells a rendered list of textless cells from one still loading (a skeleton
 * list can scroll too: ADR 0018's A164 residual), so it claims no absence and sends the reader to a screenshot, with
 * the next step for each thing it may show.
 */
const strokedBareNote = ({ shape, contents }: BareReading): string =>
  `the last UI tree read was bare, ${shape} holding ${contents} but a node that scrolls, so it was not held for a ` +
  'render and could not decide this; compare with screenshot: if the list is still loading, scroll again once it ' +
  'shows; if the element shows, select it as ui_snapshot lists it';

/**
 * Whether the miss saw the screen, so a target it did not find is ABSENT (interact/resolve.ts#absenceError,
 * ElementNotFoundError): not after a failed read (`unread`), a bare read that decided nothing (`bare`), nor beneath a
 * layer listed alone, where nobody saw the screen beneath (`presented`).
 */
export const missSawScreen = (miss: Miss): miss is Exclude<Miss, { of: 'unread' | 'bare' | 'presented' }> =>
  miss.of !== 'unread' && miss.of !== 'bare' && miss.of !== 'presented';

/**
 * Whether the miss decided nothing — the read failed, or was bare. A reader that words no not-found (an absent assert,
 * a flow's `wait:` on an absence or a state, a `branch:`) says a note only for such a miss: of a decided condition,
 * a note on the tree's windows would read as a not-found.
 */
export const missUndecided = (miss: Miss): boolean => miss.of === 'unread' || miss.of === 'bare';

/** THE words a miss says beneath or after its not-found; undefined for `none`, and for `unread` with no error, which add nothing. */
export function missNote(miss: Miss): string | undefined {
  switch (miss.of) {
    case 'unread':
      return miss.error === undefined ? undefined : unreadWords(miss.error);
    case 'zeroArea':
      return zeroAreaNote(miss.clippedOut);
    case 'bare':
      return miss.scroller === true ? strokedBareNote(miss.reading) : bareNote(miss.reading, miss.timeoutFixed === true);
    case 'presented': {
      const beneath = `${presentedLayerName(miss.layer)} is presented over it, and the tree lists only that ${miss.listed} — close it first`;
      return miss.mayLieIn === undefined ? beneath : `the tree lists only the window on top: ${scrollFirst(miss.layer)}`;
    }
    case 'activeWindow':
      return ACTIVE_WINDOW_HINT;
    case 'noIdListed':
      return noIdListedNote(miss.id);
    case 'idUnlisted':
      return idUnlistedNote(miss.id);
    case 'none':
      return undefined;
  }
}

/**
 * A `presented` miss's remedy where the target may lie in the window's own scroll view (`mayLieIn`): the scroll first,
 * the one way to look there, and the layer's remedy only if it is not there — its one phrase (`presentedLayerName`),
 * without `presentedRemedy`'s "no scroll moves it out", which a row of that very list would belie.
 */
const scrollFirst = (layer: MarkedLayer): string =>
  `scroll_until it in that window's own list first; if it is not there, ${presentedLayerName(layer)} is presented over it — close it first`;

/**
 * The headline of the tap's and fill's wait on a `presented` miss (interact/resolve.ts#notFound), which says the miss
 * in place of "… to appear": `element id:"x" is not in the tree, which lists only the window presented on top (the
 * tree source lists the active window alone) — a dialog is presented over it — close it first`; where the target may
 * lie in that window's own scroll view (`mayLieIn`), the scroll first (`scrollFirst`).
 */
export const presentedAloneHeadline = (subject: string, { layer, listed, mayLieIn }: Extract<Miss, { of: 'presented' }>): string =>
  `${subject} is not in the tree, which ${PRESENTED_ALONE[listed]} — ` +
  (mayLieIn === undefined ? presentedRemedy('touch', layer) : scrollFirst(layer));

export const withMissNote = (what: string, miss: Miss | undefined): string => {
  const note = miss === undefined ? undefined : missNote(miss);
  return note === undefined ? what : `${what} (${note})`;
};

/**
 * A miss an error may carry: never `unread`, whose `error` is the device's raw failure — an ExecError's stderr, command
 * and cause ride on it — and must not ride out on a thrown error to a reader that quotes what it carries (ADR 0043).
 * A failed read is said by the message alone (read-tree.ts#pollTimeoutMessage).
 */
export type CarriedMiss = Exclude<Miss, { of: 'unread' }>;

/** Whether `miss` may ride on an error (`CarriedMiss`): every kind but `unread`. */
export const carriable = (miss: Miss): miss is CarriedMiss => miss.of !== 'unread';

/** An error whose message says a target was not in the tree, carrying what that miss saw for a one-line reader. */
export class MissedError extends Error {
  constructor(
    message: string,
    readonly miss: CarriedMiss,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export const missCarried = (e: unknown): CarriedMiss | undefined => (e instanceof MissedError ? e.miss : undefined);
