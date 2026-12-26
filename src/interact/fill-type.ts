import { everyNode, INPUT_ROLE, type TypingDelivery, type UiNode } from '../adapters/types.js';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import { heldText, shownText, type Difference, type FieldRead, type FocusUnread, type LostWhy, type OtherInput, type Reformat, type SentAgain } from './fill-facts.js';
import { landingOf, readingOf, withoutWholeToo, type Expectation, type Landing } from './fill-landing.js';

export interface FieldIo {
  type(text: string): Promise<void>;
  wipe(count: number): Promise<void>;
  read(): Promise<FieldRead>;
  screen(): UiNode | undefined;
  reportDroppedTail(): void;
}

export interface TypingIntent extends Expectation {
  pollMs: number;
  field: UiNode;
  delivery: TypingDelivery;
}

export type Typed =
  | { kind: 'landed'; observed: string; again: SentAgain[]; reformatted?: Reformat; placeholder?: true; focusUnread?: FocusUnread }
  | { kind: 'not-taken'; observed: string }
  | { kind: 'unread'; lost?: LostWhy }
  | { kind: 'missed'; observed: string; again: SentAgain[]; differs: Difference; elsewhere?: OtherInput };

/** On Android a key may still be arriving: its tail typed again would be doubled (ADR 0023). */
export const retypesTail = (delivery: TypingDelivery): boolean => delivery === 'on-return';

/**
 * How far apart, in ms, two reads START while input may still arrive (Android's IME queue): a faster tree read must not
 * shorten the wait.
 */
export const LATE_INPUT_MS = 3_000;

export const lateInputPause = (delivery: TypingDelivery, pollMs: number, readMs: number): number =>
  delivery === 'may-arrive-late' ? Math.max(pollMs, LATE_INPUT_MS - readMs) : pollMs;

export const MAX_TAIL_RETYPES = 2;

export async function typeAndConfirm(io: FieldIo, intent: TypingIntent): Promise<Typed> {
  const { value, clear } = intent;
  const landing = (observed: string): Landing | undefined => landingOf(observed, intent);

  const before = io.screen();
  const others = before === undefined ? undefined : inputsOf(before, inputKey(intent.field));
  await io.type(value);
  const textOf = (n: UiNode): string | undefined => shownText(n, intent.isInput);
  let read = await pollValue(io.read, textOf, landing, intent);
  const again: SentAgain[] = [];
  const tails = () => again.filter((a) => a.kind === 'tail').length;
  for (;;) {
    const { observed } = read;
    if (observed === undefined) return read.lost === undefined ? { kind: 'unread' } : { kind: 'unread', lost: read.lost };
    const answer = read.landed ?? readingOf(observed, intent);
    switch (answer.kind) {
      case 'not-taken':
        // Asked of the first reading only: after a retry the last reading is a mismatch.
        if (again.length === 0) return { kind: 'not-taken', observed };
        break;
      case 'said-plain':
        return { kind: 'missed', observed, again, differs: answer.differs };
      case 'landed':
      case 'placeholder':
        // A drop is proven only by its repair: a capped field keeps its strict prefix for good, and reported it would
        // make every later typing into the app pay the split.
        if (tails() > 0) io.reportDroppedTail();
        if (answer.kind === 'placeholder') return { kind: 'landed', observed, again, placeholder: true };
        return {
          kind: 'landed',
          observed,
          again,
          ...(answer.reformatted !== undefined && { reformatted: answer.reformatted }),
          ...(answer.focusUnread !== undefined && { focusUnread: answer.focusUnread }),
        };
      case 'missed':
        break;
      default: {
        const unhandled: never = answer;
        return unhandled;
      }
    }
    const where = whereTyped(others, io.screen(), answer.tail?.missing);
    const tail =
      retypesTail(intent.delivery) && where.kind === 'field' && read.steady && tails() < MAX_TAIL_RETYPES && answer.tail?.retypable === true
        ? answer.tail.missing
        : undefined;
    if (tail !== undefined && (tails() === 0 || observed !== read.prior)) {
      await io.type(tail);
      again.push({ kind: 'tail', length: tail.length });
    } else if (clear && !again.some((a) => a.kind === 'whole') && where.kind !== 'elsewhere') {
      // Not when the typing went into another input: the deletes would go there too.
      const wipe = heldText(observed, intent.placeholder).length;
      if (wipe > 0) await io.wipe(wipe);
      again.push({ kind: 'whole', wiped: wipe > 0 });
      await io.type(value);
    } else {
      if (where.kind === 'elsewhere') return { kind: 'missed', observed, again, differs: withoutWholeToo(answer.differs), elsewhere: where.input };
      return { kind: 'missed', observed, again, differs: answer.differs };
    }
    const prior = observed;
    read = { ...(await pollValue(io.read, textOf, landing, intent)), prior };
  }
}

type OtherInputs = Map<string, { input: OtherInput; value: string | null }>;

const inputKey = (n: Pick<UiNode, 'role' | 'identifier' | 'rect'>) => `${n.role}\u0000${n.identifier ?? ''}\u0000${n.rect.x},${n.rect.y},${n.rect.width},${n.rect.height}`;

function inputsOf(tree: UiNode, except?: string): OtherInputs {
  const out: OtherInputs = new Map();
  for (const n of everyNode(tree)) {
    if (n.role !== INPUT_ROLE || inputKey(n) === except) continue;
    out.set(inputKey(n), { input: { role: n.role, identifier: n.identifier, rect: { ...n.rect } }, value: n.value });
  }
  return out;
}

/**
 * `elsewhere` only when an input GAINED part of the missing text (an auto-advancing code box); a sibling the app
 * recomputed is `unproven` (ADR 0023).
 */
type Whereabouts = { kind: 'field' } | { kind: 'elsewhere'; input: OtherInput } | { kind: 'unproven' };

function whereTyped(before: OtherInputs | undefined, now: UiNode | undefined, missing: string | undefined): Whereabouts {
  if (before === undefined || now === undefined) return { kind: 'unproven' };
  const after = inputsOf(now);
  let unproven = false;
  for (const [key, was] of before) {
    const is = after.get(key);
    if (is === undefined) {
      unproven = true;
      continue;
    }
    if (is.value === was.value) continue;
    const old = was.value ?? '';
    const gained = (is.value ?? '').startsWith(old) ? (is.value ?? '').slice(old.length) : '';
    if (gained !== '' && missing !== undefined && missing.includes(gained)) return { kind: 'elsewhere', input: was.input };
    unproven = true;
  }
  return unproven ? { kind: 'unproven' } : { kind: 'field' };
}

/**
 * A tail is typed again only on a `steady` reading, so a late keystroke is not sent twice; `prior` is the reading the
 * last retype was sent on.
 */
interface PollEnd {
  observed: string | undefined;
  lost?: FieldRead['lost'];
  steady: boolean;
  prior?: string;
  landed?: Landing;
}

const READ_BACK_POLLS = 5;

/** Never stops early on a stable mismatch: two equal reads are what input still arriving looks like too. */
async function pollValue(
  read: () => Promise<FieldRead>,
  textOf: (n: UiNode) => string | undefined,
  ok: (observed: string) => Landing | undefined,
  { pollMs, delivery }: Pick<TypingIntent, 'pollMs' | 'delivery'>,
): Promise<PollEnd> {
  let observed: string | undefined;
  let previous: string | undefined;
  for (let i = 0; i < READ_BACK_POLLS; i++) {
    previous = observed;
    const from = monotonicNow();
    const found = await read();
    const readMs = monotonicNow() - from;
    observed = found.node === undefined ? undefined : textOf(found.node);
    const landed = observed === undefined ? undefined : ok(observed);
    if (landed !== undefined) return { observed, steady: false, landed };
    // An empty input reads "" and keeps every round: its text may be late.
    if (observed === undefined && i >= 1) return { observed, steady: false, lost: found.lost };
    if (i < READ_BACK_POLLS - 1) await sleep(lateInputPause(delivery, pollMs, readMs));
  }
  return { observed, steady: observed !== undefined && observed === previous };
}
