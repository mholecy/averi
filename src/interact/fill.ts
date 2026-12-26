import {
  everyNode,
  INPUT_ROLE,
  rectArea,
  rectIntersection,
  type DeviceAdapter,
  type Rect,
  type UiNode,
} from '../adapters/types.js';
import { readTreeOrMiss } from '../ui-tree/read-tree.js';
import { unreadWords, withReadAdvice } from '../ui-tree/miss.js';
import { screenIdentity } from '../ui-tree/screen-identity.js';
import { soleIdOf } from '../ui-tree/selectors.js';
import { endingWith, errorMessage } from '../util/error-message.js';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import { resolveClearOfKeyboard } from './keyboard.js';
import type { TapOptions } from './tap.js';
import { describeTarget, type Target } from './resolve.js';
import { assertTypeable } from './type-text.js';
import { fillFailureText, focusTapNote } from './fill-text.js';
import { heldText, measuredClear, shownText, type FieldRead, type FillFailure, type FillResult, type NearbyInput, type ReadBack } from './fill-facts.js';
import { fieldRefetch } from './fill-refetch.js';
import { clearStep, startClear } from './fill-clear.js';
import { appendProvenBy, heldCountOf, postFocusReadOf } from './fill-landing.js';
import { lateInputPause, retypesTail, typeAndConfirm } from './fill-type.js';

/**
 * Measured 2026-08-05: the keyboard needs about this long to come up after the focus tap. The keys alone could go after
 * 200 ms (backlog A259); the read after focus and a dismissal after an empty fill are what the rest is for (ADR 0028,
 * amendment A259).
 */
export const DEFAULT_FOCUS_DELAY_MS = 350;

/**
 * Cadence of the value poll (five rounds) when the caller has none. 400 ms is
 * what the MCP type_text tool uses; it is NOT the settle poll's cadence. The
 * engine passes its own 500 as `valuePollMs` (ADR 0040: its `pollMs` reaches
 * the settle only when pinned, and the settle's cadence is otherwise the
 * adapter's).
 */
export const DEFAULT_VALUE_POLL_MS = 400;

/**
 * A tap's options (the focus tap goes through resolveClearOfKeyboard, dismissals and eyes included) plus the fill's
 * own: the focus tap asks the order question as a tap does.
 */
export interface FillOptions extends TapOptions {
  /** Delete the field's current content before typing — typing otherwise APPENDS. */
  clear?: boolean;
  /**
   * Cadence of the value poll and of a clear's re-read. Default: `pollMs` when given (a test pinning both), else
   * DEFAULT_VALUE_POLL_MS. Separate from the settle's cadence (ADR 0040): the flow engine passes its own here.
   */
  valuePollMs?: number;
}

/**
 * The input a non-input match most likely labels. Zero-area nodes are never
 * candidates, as in resolveNow.
 */
function nearestInput(tree: UiNode, near: UiNode): NearbyInput | 'none' {
  let best: { node: UiNode; overlap: number; gap: number } | undefined;
  for (const n of everyNode(tree)) {
    if (n.role !== INPUT_ROLE || rectArea(n.rect) === 0) continue;
    const met = rectIntersection(n.rect, near.rect);
    const overlap = met === undefined ? 0 : rectArea(met);
    const gap = rectGap(n.rect, near.rect);
    if (best === undefined || overlap > best.overlap || (overlap === best.overlap && gap < best.gap)) best = { node: n, overlap, gap };
  }
  return best === undefined ? 'none' : { identifier: best.node.identifier, rect: { ...best.node.rect }, overlaps: best.overlap > 0 };
}

function rectGap(a: Rect, b: Rect): number {
  const dx = Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width));
  const dy = Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height));
  return Math.hypot(dx, dy);
}

/**
 * Focus a field (a tap at the point resolveClearOfKeyboard chose — the
 * centre, unless aimed off a cover — after the settled resolution plus the
 * rule that a field lying under the keyboard the PREVIOUS field raised is not
 * tapped through it) and type into it. With clear, the current value is
 * deleted first via clearText — typing otherwise APPENDS, the measured
 * Android login trap. A right-edge tap is NOT how clear works: measured
 * 2026-08-05, taps in the field's trailing padding do not focus iOS fields.
 *
 * Every phase is VERIFIED against a fresh tree and retried once — synthetic
 * input is droppable end to end (Compose async state, IME queues), so "the
 * call returned" is not "the text landed":
 * - clear: the field must actually be empty; a second pass uses the length
 *   the field still reports. A reading equal to the field's named
 *   placeholder is empty, and a delete round that leaves the reading
 *   UNCHANGED stops the clear (an empty field showing its hint, or one
 *   ignoring deletes): the read-back decides when a value follows, and a
 *   clear alone is reported not verified. Every rule of the clear is
 *   interact/fill-clear.ts's (`clearStep`, pure); here it is only driven.
 * - type with clear: the field must show exactly the value; the retry may
 *   safely wipe and retype (the content is ours).
 * - type without clear: the typed value must appear IN the field (contiguous
 *   insert at the cursor); no destructive retry — clear stays opt-in, so a
 *   mismatch throws instead of corrupting content the field came with.
 * - either way, a field that kept a strict prefix of what it should hold
 *   (React Native's single-line TextInput dropping the end of idb's burst)
 *   gets the dropped tail typed again, bounded — on an adapter whose typing
 *   has arrived when its call returns, and only while no other input changed
 *   (the focus did not move) — and the result says so (`retyped`). Typing,
 *   the read-back and every retry are interact/fill-type.ts's
 *   (`typeAndConfirm`); this function drives it.
 * A non-input node that never exposes text is NOT verified, and the result
 * says so (`readBack: 'no-value'`) — passed as landed, a floating-label
 * `text` node on iOS idb would read filled with nothing typed. An INPUT
 * with no value is an empty field (UiNode.value): a fill whose text it
 * dropped entirely is a mismatch, `shows 0`. Fields that expose BULLETS
 * verify by length (fill-landing.ts#landingOf). A matched node that is not an
 * input (INPUT_ROLE) is warned about, with the nearest input named — not
 * refused (see `notInput` below).
 * An EMPTY value is the focus tap and the optional clear alone: nothing typed
 * is read back (a clear still re-reads the field while it clears), no append
 * warning is raised, and the adapter is still handed the "" — a no-op by its
 * contract (DeviceAdapter.typeText), so the step reads "clear this field"
 * with clear and "focus without typing" without.
 * Errors carry the typed value's LENGTH only, and the field's text as
 * lengths (after the focus tap; before it, a label the app built is quoted,
 * as in every tool's list): a value may be a credential. The selector is echoed as the caller
 * wrote it — it is the caller's own text, and the flow engine redacts a
 * secret from every line (tests/interact/fill-leak.test.ts).
 * A value holding a control character is refused before anything is sent
 * (interact/type-text.ts — the one statement of what text averi types).
 *
 * The re-read between phases is resolveNow on a fresh tree — the one-shot
 * mode of the same policy that chose the field, so a poller never waits for
 * a rect to settle. A tree that cannot be read mid-fill THROWS: the app has
 * a window by then (the focus tap landed), so an unreadable tree is a dead
 * device, not a screen settling. Throwing, not swallowing it, is the honest
 * answer, and the error names the fill and how to recover rather than
 * quoting a bare adapter message.
 *
 * Keyboard dismissal is deliberately NOT in here: `dismissKeyboard`
 * (keyboard.ts) is a second call, so a warning this fill produced reaches the
 * caller before the key press can throw (otherwise a masked-append warning
 * is lost when `pressKey` fails after the text has landed).
 */
export async function fillField(
  adapter: DeviceAdapter,
  target: Target,
  value: string,
  opts: FillOptions,
): Promise<FillResult> {
  // Before the field is resolved: a refused value — a control character, or
  // one the adapter cannot type (ADR 0037) — must cost no keyboard dismissal,
  // no focus tap and no clear (type-text.ts). A dropped tail typed again
  // (fill-type.ts, ADR 0023) is a suffix of this value: checked here too.
  // Marked 'refused' (FillValueFailure) — the message is type-text.ts's.
  const refuseUntypeable = (): void => {
    try {
      assertTypeable(value, adapter.typeable);
    } catch (e) {
      throw new FillValueFailure(errorMessage(e), 'refused', { cause: e });
    }
  };
  refuseUntypeable();
  const { clear } = opts;
  const pollMs = opts.valuePollMs ?? opts.pollMs ?? DEFAULT_VALUE_POLL_MS;
  const { node, note: resolutionNote, keyboardHidden, point, moved, liesOn, tree: resolvedIn } = await resolveClearOfKeyboard(adapter, target, opts);
  // Again after the resolution, before the focus tap: what an adapter types can change with its first read — iOS
  // `treeSource: auto` falls back to idb there (A41a, ADR 0046), and a value only WebDriverAgent types is then refused
  // with nothing tapped or cleared. Pure, so free where nothing changed.
  refuseUntypeable();
  // A focus tap moved off a covered centre (tap-judgement.ts#TapJudge.aim) is said in the note, after what the
  // resolution said.
  const note = focusTapNote(resolutionNote, moved);
  const isInput = node.role === INPUT_ROLE;
  // The one read after the focus tap, and what it is for, is fill-landing.ts#postFocusReadOf's table. It is SKIPPED
  // where nothing it feeds can change the verdict
  // (docs/adr/0028-a-fill-re-reads-after-focus-only-where-focus-can-change-the-count.md): a value typed without
  // `clear` into a field whose held count the masked rule does not need (fill-landing.ts#needsHeldCount), named by a
  // sole `id` selector, on an adapter that never types a dropped tail again (fill-type.ts#retypesTail). What the
  // re-read feeds, and why none of it matters there:
  // - the count the masked length rule starts from: the typing is told it is `'unread'` (fill-landing.ts#Expectation),
  //   and a field that shows bullets after all fails `masked-said-plain` there.
  // - the newest tree read, whose screen becomes the guard of the twin fallback (fill-refetch.ts#sameField) when typing
  //   starts (fill-refetch.ts#TwinGuard), and the field found in it, whose rect the fallback looks for (a field keyboard
  //   avoidance moved on focus: fill-refetch.ts#fieldRefetch). The fallback is asked only when the selector stops
  //   matching; an `id` keeps matching through typing, while a label, hint or value selector may stop (the field's text
  //   changed), and without a pre-typing read the fallback is off (`typing-unread`). Hence the sole-id gate. NOT seeded
  //   from the pre-tap tree: a field's own clear button appearing on focus changed that screen's identity
  //   (docs/bugs/2026-10-09-ios-fill-screen-changed-from-fields-own-clear-button.md). That tree only words a `lost`
  //   (fill-refetch.ts#findAgain).
  // - the other inputs `whereTyped` compares (fill-type.ts), keyed by rect: read off the resolution's tree instead,
  //   so a layout that moves on focus (keyboard avoidance) reads `unproven` there. That proof gates only the dropped
  //   tail's retype — hence the delivery gate: iOS keeps the re-read, Android (never retyping a tail) skips it.
  // - what the field showed before typing (`shownBeforeTyping`): empty before the tap, and taken as empty. The cost:
  //   a plain field that inserts text on focus (a `+421 ` prefix) and takes none of the typing PASSES when the inserted
  //   text holds the value (`421` typed), and otherwise is worded as a length mismatch (or same-length), not as "did not
  //   change". The pass says so where the reading is not exactly the value (`focusUnread`: fill-landing.ts#Landing, from
  //   the `'unread'` below; ADR 0028's D64b-3 amendment and residual 3).
  const delivery = adapter.typingDelivery ?? 'may-arrive-late';
  const focus = postFocusReadOf({ value, clear: clear === true, field: node, soleId: soleIdOf(target) !== undefined, retypesTail: retypesTail(delivery) });
  // Every read of the field from here on, and why it was lost when it was (fill-refetch.ts). Skipped: the screen the
  // field was resolved on words a `lost` alone.
  const field = fieldRefetch({
    adapter,
    target,
    resolve: opts,
    chosen: node,
    ...(focus.count === 'unread' && { resolvedOn: screenIdentity(resolvedIn) }),
    unreadable: (e) => rereadFailed(describeTarget(target), e, liesOn),
  });
  // An error that is not this fill's own once the focus tap went out — the device's while typing or clearing, a read no
  // wait cures — says what lay on the field too (`liesOn`), as `fillFailureText` does in the fill's own.
  const naming = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (e) {
      throw liesOn === undefined || e instanceof FillValueFailure ? e : endingWith(e, liesOn);
    }
  };
  const startTyping = async (text: string): Promise<void> => {
    field.typingStarts();
    await naming(() => adapter.typeText(text));
  };
  const readField = (): Promise<FieldRead> => naming(field.read);
  const deleteBack = (count: number): Promise<void> => naming(() => adapter.clearText(count));
  await adapter.tap(point.x, point.y);
  await sleep(DEFAULT_FOCUS_DELAY_MS); // focus + keyboard — a constant, not an option: tests mock util/sleep

  // What the field HOLDS, as opposed to what it SHOWS, is heldText's
  // (fill-facts.ts: a reading equal to the named placeholder is an empty
  // field). The node's own placeholder is the field's: every read finds the
  // same field.
  const placeholder = node.placeholder;

  // The read after focus, when the table says so (fill-landing.ts#postFocusReadOf: for the masked count — the pre-tap
  // read is stale for exactly the fields the length rule cares about, Android autofill POPULATING a password field on
  // focus and a re-entry screen CLEARING one; for what a clear ALONE deletes; or for where a field a value is typed
  // into, after a clear or onto plain text, stands once focus moved it). A field lost on that read keeps its pre-tap
  // node.
  let current: UiNode | undefined = node;
  if (focus.reads) current = (await readField()).node ?? node;
  // What a typing without a clear starts from — the count and the earlier text — is the field the table counts from
  // (fill-landing.ts#HeldFrom): as read after focus where that is `after-focus`, else as resolved before the tap. A
  // value typed onto plain text by any selector but a sole `id` reads after focus, yet its count and earlier text are a
  // sole `id`'s. The read's tree still feeds the twin fallback and `whereTyped`'s other inputs (fill-type.ts), as on
  // every row that reads: on iOS a layout moved on focus can have its dropped tail typed again and land where a sole
  // `id`, unread, fails.
  const startsFrom = focus.count === 'after-focus' ? current : node;
  // What the field HOLDS then, not what it SHOWS (fill-facts.ts#heldText: a reading equal to the named placeholder is
  // empty) — what the masked count is taken of (fill-landing.ts#heldCountOf), before any clear.
  const heldBeforeTyping = heldText(startsFrom.value, placeholder);
  let maskedAppend: FillResult['maskedAppend'];
  // What the clear measured (fill-facts.ts#ClearFacts), or `unmeasured` — undefined without one: FillResult.clear.
  let clearResult: FillResult['clear'];
  if (clear && !isInput) {
    // Not an input: what it shows is not the field's length — a label's own
    // text (deletes counted off it went into whatever had focus) or nothing
    // at all (which read as an empty field). No delete is sent; the result
    // says so. An input-like node of another role (no measured case: iOS's
    // `SearchField` reads `textfield`) still ends as the value: the read-back
    // sees its value move, and the mismatch retry below wipes and retypes.
    clearResult = 'unmeasured';
  } else if (clear) {
    // Every rule of the clear is fill-clear.ts's (clearStep): this loop only
    // performs the step it is given — the deletes, or the wait for deletes
    // that may arrive late — and hands back what the next read saw, in that
    // order.
    let next = clearStep(startClear(placeholder), { value: current?.value ?? null });
    let readMs = 0;
    while (next.step.do === 'delete' || next.step.do === 'reread') {
      if (next.step.do === 'delete') await deleteBack(next.step.count);
      else await sleep(lateInputPause(delivery, pollMs, readMs));
      const from = monotonicNow();
      const read = await readField();
      readMs = monotonicNow() - from;
      current = read.node;
      next = clearStep(next.state, read.node === undefined ? { lost: read.lost } : { value: read.node.value });
    }
    if (next.step.do === 'fail') throw failure(next.step.failure, liesOn);
    clearResult = next.step.facts;
  }

  // What the field showed when typing began — the read-back's mismatch error
  // says "did not change" when it still shows exactly this: after a clear
  // its last read, else the field the typing starts from (`startsFrom`).
  // An input's null is "" here too (fill-facts.ts#shownText), so a field that
  // stays empty reads "did not change". None: the clear's last read lost it.
  const typedOnto = clear ? current : startsFrom;
  const shownBeforeTyping = (typedOnto === undefined ? undefined : shownText(typedOnto, isInput)) ?? null;
  // Nothing typed: the clear's lost field is the read-back's (nothing saw it
  // empty); a clear that ended on its placeholder is reported as a fact
  // (its ClearFacts `end`) and judged by judgeFill.
  const clearEnd = measuredClear(clearResult)?.end;
  let readBack: ReadBack = value === '' && clearEnd?.kind === 'lost' ? { kind: 'lost', why: clearEnd.why } : { kind: 'nothing-typed' };
  let retyped: number[] = [];
  let reformatted: FillResult['reformatted'];
  let focusUnread: FillResult['focusUnread'];
  // Not an input, and nothing shows the text landed in it: name the input
  // the caller probably meant. Warned, NOT refused: on iOS idb a floating
  // label is a separate `text` node over its field, and a tap on it focuses
  // the field when the two still overlap (measured: that fill did land) — a
  // refusal would break flows that work, and the label is the only selector
  // idb leaves for inputs that share an identifier. A read-back that SHOWS
  // the text proves the node took it, whatever its role.
  const notInput = async (): Promise<FillResult['notInput']> => {
    if (isInput) return undefined;
    let tree = field.lastTree();
    if (tree === undefined) {
      // Through the seam (D39, ADR 0036): a miss stays a hint, a read no wait cures stops the fill as it came.
      const read = await naming(() => readTreeOrMiss(adapter));
      if (read.tree === undefined) return { input: 'unread' };
      tree = read.tree;
    }
    return { input: nearestInput(tree, node) };
  };
  if (focus.count === undefined) {
    // Nothing typed (the table gives no count): the focus tap and the clear alone.
    await startTyping(value);
  } else {
    // What the masked read-back adds the typed length to, and the masked-append warning.
    const counted = heldCountOf(focus.count, heldBeforeTyping);
    maskedAppend = counted.maskedAppend;
    // Typing, the read-back and what is sent again are interact/fill-type.ts's
    // (typeAndConfirm): a masked field compared by length, a non-input proven
    // only by changing to show the text, a dropped tail typed again, the
    // clear's one wipe and retype. Here the outcome becomes the read-back fact
    // or the mismatch error.
    const typed = await typeAndConfirm(
      {
        type: startTyping,
        wipe: deleteBack,
        read: readField,
        screen: () => field.lastTree() ?? resolvedIn,
        // What the field showed is the adapter's to act on (iOS: the first key alone into this app from now on, D24);
        // an adapter without the method learns nothing.
        reportDroppedTail: () => adapter.noteDroppedTail?.(),
      },
      {
        value,
        clear: clear === true,
        isInput,
        resolvedValue: node.value,
        before: shownBeforeTyping,
        placeholder,
        ...(node.maskChar !== undefined && { maskChar: node.maskChar }),
        held: counted.held,
        pollMs,
        field: current ?? node,
        delivery,
      },
    );
    if (typed.kind === 'missed') {
      const wrong = await notInput();
      throw failure({
        code: 'mismatch',
        typed: value.length,
        shows: typed.observed.length,
        differs: typed.differs,
        notInput: wrong === undefined ? undefined : { role: node.role, input: wrong.input },
        ...(typed.again.length > 0 && { again: typed.again }),
        ...(typed.elsewhere !== undefined && { elsewhere: typed.elsewhere }),
      }, liesOn);
    }
    if (typed.kind === 'landed') {
      retyped = typed.again.flatMap((a) => (a.kind === 'tail' ? [a.length] : []));
      reformatted = typed.reformatted;
      focusUnread = typed.focusUnread;
      maskedAppend ??= appendProvenBy(typed.observed, { value, clear: clear === true, before: shownBeforeTyping, placeholder });
    }
    readBack =
      typed.kind === 'not-taken'
        ? { kind: 'not-taken' }
        : typed.kind === 'landed'
          ? typed.placeholder === true // fill-landing.ts#Landing: not verified
            ? { kind: 'placeholder' }
            : { kind: 'landed' }
          : // No reading: when the last read did not find the field at all,
            // that is said as such (iOS device check 2026-10-08) — the node
            // was not seen, so it is not blamed for showing nothing.
            typed.lost !== undefined
            ? { kind: 'lost', why: typed.lost }
            : { kind: 'no-value' };
  }
  return {
    note,
    keyboardHidden,
    moved,
    liesOn,
    maskedAppend,
    role: node.role,
    typed: value.length,
    clear: clearResult,
    readBack,
    ...(retyped.length > 0 && { retyped }),
    ...(reformatted !== undefined && { reformatted }),
    ...(focusUnread !== undefined && { focusUnread }),
    notInput: readBack.kind === 'landed' ? undefined : await notInput(),
  };
}

/**
 * A fill that failed on its VALUE — the marker the flow engine's `optional:`
 * reads (flow/engine.ts, OptionalNotSkipped):
 * - `did-not-land`: the three FillFailures (a read-back mismatch, a clear
 *   that left text twice, a re-read that failed mid-fill). The field was
 *   tapped and may hold partial text, so the step after it would run on a
 *   half-typed form.
 * - `refused`: a value holding a control character, or a character the
 *   adapter cannot type (type-text.ts, ADR 0037), refused before anything is
 *   sent. A broken value, not an absent field.
 * Neither is skipped by `optional:` — it fails the flow, as a tap refused on
 * a present element does (resolve.ts#RefusedOnPresentElement). The `type:`
 * step's own refusal (typeIntoFocused) is not marked.
 * Errors from the resolution and the keyboard guard before the focus tap
 * (absent field, refusals on a present one) keep their own classes. NOT
 * marked either, so an `optional:` still skips them — the marker is the three
 * `did-not-land` failures and the `refused` one alone. Also unmarked: an error
 * thrown by the focus tap's `adapter.tap`, or by `adapter.typeText` or
 * `adapter.clearText` (a device error while typing — the known gap: the
 * field may hold partial text; it says what lay on the field all the same), and an AmbiguityRefusal from a re-read's
 * resolveNow mid-fill (fill-refetch.ts: a second match appearing).
 */
export class FillValueFailure extends Error {
  readonly fillValue: 'did-not-land' | 'refused';

  constructor(message: string, fillValue: 'did-not-land' | 'refused', options?: ErrorOptions) {
    super(message, options);
    this.name = 'FillValueFailure';
    this.fillValue = fillValue;
  }
}

/** A fill's error: its words are fill-text.ts's, like every fill sentence. `liesOn`: FillResult's, the focus tap having gone to the field it lies on. */
function failure(f: FillFailure, liesOn: string | undefined): Error {
  return new FillValueFailure(fillFailureText(f, liesOn), 'did-not-land');
}

/**
 * The fill's error when the field's re-read failed (`reread-failed`): the read error quoted by its first line in the
 * sentence, its later lines on a `↳ read error` line beneath it (ui-tree/miss.ts#withReadAdvice) — that UnreadError
 * its `cause`, of the same message, so a flow's `optional:` skip and its failing run say the advice once
 * (ui-tree/miss.ts#readAdviceCarried).
 */
function rereadFailed(target: string, readError: Error, liesOn: string | undefined): Error {
  const unread = withReadAdvice(fillFailureText({ code: 'reread-failed', target, read: unreadWords(readError) }, liesOn), readError);
  return new FillValueFailure(unread.message, 'did-not-land', { cause: unread });
}
