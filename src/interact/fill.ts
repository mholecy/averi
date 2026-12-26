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
import { asUnit } from '../util/cancellation.js';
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
 * The keys alone need less: the read after the focus tap, and a dismissal after an empty fill, would come too early
 * (ADR 0028, amendment A259).
 */
export const DEFAULT_FOCUS_DELAY_MS = 350;

/** Not the settle poll's cadence (ADR 0040). */
export const DEFAULT_VALUE_POLL_MS = 400;

export interface FillOptions extends TapOptions {
  /** Without it typing APPENDS to the field's content. */
  clear?: boolean;
  /**
   * Cadence of the value poll and of a clear's re-read, separate from the settle's (ADR 0040). Default: `pollMs`, else
   * DEFAULT_VALUE_POLL_MS.
   */
  valuePollMs?: number;
}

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
 * Errors carry lengths, never the typed value or the field's text: either may be a credential. Hiding the keyboard is a
 * second call (keyboard.ts#dismissKeyboard), so this fill's warnings are out before that can throw.
 */
export async function fillField(
  adapter: DeviceAdapter,
  target: Target,
  value: string,
  opts: FillOptions,
): Promise<FillResult> {
  // Before the field is resolved: a refused value must cost no dismissal, focus tap or clear.
  const refuseUntypeable = (): void => {
    try {
      assertTypeable(value, adapter.typeable);
    } catch (e) {
      throw new FillValueFailure(errorMessage(e), 'refused', { cause: e });
    }
  };
  refuseUntypeable();
  const resolved = await resolveClearOfKeyboard(adapter, target, opts);
  // Again: the first read can change what the adapter types (iOS `treeSource: auto` falls back to idb, ADR 0046).
  refuseUntypeable();
  // Cut short, it could leave the field emptied or holding half the value (ADR 0052).
  return asUnit(() => fillResolved(adapter, target, value, opts, resolved));
}

async function fillResolved(
  adapter: DeviceAdapter,
  target: Target,
  value: string,
  opts: FillOptions,
  resolved: Awaited<ReturnType<typeof resolveClearOfKeyboard>>,
): Promise<FillResult> {
  const { clear } = opts;
  const pollMs = opts.valuePollMs ?? opts.pollMs ?? DEFAULT_VALUE_POLL_MS;
  const { node, note: resolutionNote, keyboardHidden, point, moved, liesOn, tree: resolvedIn } = resolved;
  const note = focusTapNote(resolutionNote, moved);
  const isInput = node.role === INPUT_ROLE;
  // Why the read after the focus tap may be skipped: ADR 0028.
  const delivery = adapter.typingDelivery ?? 'may-arrive-late';
  const focus = postFocusReadOf({ value, clear: clear === true, field: node, soleId: soleIdOf(target) !== undefined, retypesTail: retypesTail(delivery) });
  const field = fieldRefetch({
    adapter,
    target,
    resolve: opts,
    chosen: node,
    ...(focus.count === 'unread' && { resolvedOn: screenIdentity(resolvedIn) }),
    unreadable: (e) => rereadFailed(describeTarget(target), e, liesOn),
  });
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
  await sleep(DEFAULT_FOCUS_DELAY_MS);

  const placeholder = node.placeholder;

  let current: UiNode | undefined = node;
  if (focus.reads) current = (await readField()).node ?? node;
  // Not `current` on a `before-tap` count, though the field was read again: its tree feeds only the twin fallback and
  // the proof of where the typing went (ADR 0028).
  const startsFrom = focus.count === 'after-focus' ? current : node;
  const heldBeforeTyping = heldText(startsFrom.value, placeholder);
  let maskedAppend: FillResult['maskedAppend'];
  let clearResult: FillResult['clear'];
  if (clear && !isInput) {
    // What a non-input shows is not the field's length: deletes counted off a label went into whatever had focus.
    clearResult = 'unmeasured';
  } else if (clear) {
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

  const typedOnto = clear ? current : startsFrom;
  const shownBeforeTyping = (typedOnto === undefined ? undefined : shownText(typedOnto, isInput)) ?? null;
  const clearEnd = measuredClear(clearResult)?.end;
  let readBack: ReadBack = value === '' && clearEnd?.kind === 'lost' ? { kind: 'lost', why: clearEnd.why } : { kind: 'nothing-typed' };
  let retyped: number[] = [];
  let reformatted: FillResult['reformatted'];
  let focusUnread: FillResult['focusUnread'];
  // Warned, not refused: on iOS idb a tap on a floating label focuses its field, and the label can be the only selector
  // there is.
  const notInput = async (): Promise<FillResult['notInput']> => {
    if (isInput) return undefined;
    let tree = field.lastTree();
    if (tree === undefined) {
      const read = await naming(() => readTreeOrMiss(adapter));
      if (read.tree === undefined) return { input: 'unread' };
      tree = read.tree;
    }
    return { input: nearestInput(tree, node) };
  };
  if (focus.count === undefined) {
    await startTyping(value);
  } else {
    const counted = heldCountOf(focus.count, heldBeforeTyping);
    maskedAppend = counted.maskedAppend;
    const typed = await typeAndConfirm(
      {
        type: startTyping,
        wipe: deleteBack,
        read: readField,
        screen: () => field.lastTree() ?? resolvedIn,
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
          ? typed.placeholder === true
            ? { kind: 'placeholder' }
            : { kind: 'landed' }
          :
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

/** A flow's `optional:` never skips this error: the field may hold partial text, or the value itself is broken. */
export class FillValueFailure extends Error {
  readonly fillValue: 'did-not-land' | 'refused';

  constructor(message: string, fillValue: 'did-not-land' | 'refused', options?: ErrorOptions) {
    super(message, options);
    this.name = 'FillValueFailure';
    this.fillValue = fillValue;
  }
}

function failure(f: FillFailure, liesOn: string | undefined): Error {
  return new FillValueFailure(fillFailureText(f, liesOn), 'did-not-land');
}

/**
 * The cause is an UnreadError of the same message, so a flow says the read advice once
 * (ui-tree/miss.ts#readAdviceCarried).
 */
function rereadFailed(target: string, readError: Error, liesOn: string | undefined): Error {
  const unread = withReadAdvice(fillFailureText({ code: 'reread-failed', target, read: unreadWords(readError) }, liesOn), readError);
  return new FillValueFailure(unread.message, 'did-not-land', { cause: unread });
}
