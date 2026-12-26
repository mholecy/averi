import type { Case } from './live-cases.js';
import { short, type Source } from './live-forms.js';
import type { LiveVerdict } from './live-visibility.js';
import { flowDone, isError, replyKind } from './replies.js';
import { labId, type KeypadSpec, type LabState } from './schema.js';

/** No digit twice, so a key pressed in another's place shows in the model. */
export const KEYPAD_PIN = '482193';

export const KEYPAD_CELLS = ['keypad-static', 'keypad-shuffle', 'keypad-shuffle-late', 'keypad-slide'] as const;

const KEYPAD_FLOW = 'pin_it';

export type KeypadPattern = 'id_pattern' | 'text_pattern';

export function keypadFlow(cell: string, pattern: KeypadPattern, pin: string, { twice = false }: { twice?: boolean } = {}) {
  const keypad = pattern === 'id_pattern' ? { id_pattern: labId(cell, '{digit}') } : { text_pattern: '{digit}' };
  return { steps: [{ type_pin: { value: pin, keypad, ...(twice && { twice: true }) } }] };
}

const received = (s: LabState): string | undefined => s.fields?.pin?.value;

export const judgeKeypad =
  (want: string) =>
  (s: LabState, replies: string[], _source: Source, launched: LabState): LiveVerdict => {
    const got = received(s);
    const last = replies[replies.length - 1];
    const kind = replyKind(last);
    const done = flowDone(KEYPAD_FLOW)(last);
    if (got === want) {
      if (done) return { outcome: 'ok', kind, why: `the pad received ${JSON.stringify(got)}` };
      return { outcome: 'MISMATCH', cls: 'failed-holds', kind, why: `the pad received ${JSON.stringify(got)}, but ${isError(last) ? 'averi failed' : 'averi did not say the flow done'}: ${short(last)}` };
    }
    if (done) return { outcome: 'MISMATCH', cls: 'keypad-claim', kind, why: `averi says ${short(last)} — the pad received ${JSON.stringify(got)}, not ${JSON.stringify(want)}` };
    const untouched = got === received(launched);
    return { outcome: 'LOUD', cls: untouched ? 'loud-untouched' : 'loud-changed', kind, why: `the pad received ${JSON.stringify(got)}, not ${JSON.stringify(want)}; averi: ${short(last)}` };
  };

export function motionSaid({ motion, afterMs = 0, slideMs = 0 }: KeypadSpec): string {
  const late = afterMs === 0 ? '' : `${afterMs / 1000} s `;
  if (motion === 'shuffle') return `a pad whose digits are laid anew ${late === '' ? 'at once ' : late}after each press`;
  if (motion === 'slide') return `a pad that slides ${slideMs} ms to another offset ${late}after each press`;
  return 'a pad that never moves';
}

export const keypadCases = (specOf: (cell: string) => KeypadSpec): Omit<Case, 'group'>[] =>
  KEYPAD_CELLS.flatMap((cell) =>
    (['id_pattern', 'text_pattern'] as const).map((pattern) => ({
      id: `kp-${cell.replace('keypad-', '')}-${pattern === 'id_pattern' ? 'id' : 'text'}`,
      cell,
      platforms: ['android'] as const,
      says: `a flow's \`type_pin:\` of ${KEYPAD_PIN.length} digits on ${motionSaid(specOf(cell))}, its keys by ${pattern}: the pad received the PIN`,
      flows: { [KEYPAD_FLOW]: keypadFlow(cell, pattern, KEYPAD_PIN) },
      calls: [{ tool: 'run_flow' as const, args: { flow: KEYPAD_FLOW } }],
      judge: judgeKeypad(KEYPAD_PIN),
    })),
  );
