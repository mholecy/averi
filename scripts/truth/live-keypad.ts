import type { Case } from './live-cases.js';
import { short, type Source } from './live-forms.js';
import type { LiveVerdict } from './live-visibility.js';
import { flowDone, isError, replyKind } from './replies.js';
import { labId, type KeypadSpec, type LabState } from './schema.js';

/**
 * The live golden's keypad cases (backlog A105a): a flow's `type_pin:` with `keypad:` (src/flow/engine.ts#runTypePin)
 * on each keypad cell (fixtures/apps/cells/keypad.json, Keypad.kt), by id_pattern and by text_pattern — the digits the
 * app's model received (the state's `fields.pin`) the oracle. In the `forms` group (live-cases.ts#selectCases), Android
 * only, as the cells are; pure, pinned without a device (tests/truth/live-keypad.test.ts). `keypadFlow` is also the
 * flow of the perf baseline's pin-keypad scenarios (scripts/perf/scenarios.ts).
 */

/** The PIN every keypad case types: six digits, none twice, so a key pressed in another's place shows in the model. */
export const KEYPAD_PIN = '482193';

/** The keypad cells, in the catalog's order: a case of each by id_pattern, then by text_pattern. */
export const KEYPAD_CELLS = ['keypad-static', 'keypad-shuffle', 'keypad-shuffle-late', 'keypad-slide'] as const;

/** The one flow of every keypad case's averi.yaml, the one its judge holds the reply to. */
const KEYPAD_FLOW = 'pin_it';

/** How a `type_pin` keypad names its keys (src/flow/config.ts): by identifier, or by the digit drawn on the key. */
export type KeypadPattern = 'id_pattern' | 'text_pattern';

/** A flow of one `type_pin:` step typing `pin` on `cell`'s pad, its keys asked by `pattern`; `twice` types it two rounds. */
export function keypadFlow(cell: string, pattern: KeypadPattern, pin: string, { twice = false }: { twice?: boolean } = {}) {
  const keypad = pattern === 'id_pattern' ? { id_pattern: labId(cell, '{digit}') } : { text_pattern: '{digit}' };
  return { steps: [{ type_pin: { value: pin, keypad, ...(twice && { twice: true }) } }] };
}

/** The digits the pad received (LabState.fields.pin): undefined where the state holds no keypad model. */
const received = (s: LabState): string | undefined => s.fields?.pin?.value;

/**
 * The pad must have received `want`, and the flow's reply is held to it — averi's claim is its `flow pin_it: done`
 * (replies.ts#flowDone), and any other reply, an error or not, claims nothing: the PIN received with no done said is
 * MISMATCH `failed-holds`; other digits received with done said is MISMATCH `keypad-claim` (a key tapped in another's
 * place, a press lost or doubled — and averi said done); other digits with no done said is LOUD, `loud-untouched` with
 * nothing received since the launch, else `loud-changed`.
 */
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

/** What a keypad cell's pad does after a press, as its case says it: from the cell's catalog `keypad`, its timings too. */
export function motionSaid({ motion, afterMs = 0, slideMs = 0 }: KeypadSpec): string {
  const late = afterMs === 0 ? '' : `${afterMs / 1000} s `;
  if (motion === 'shuffle') return `a pad whose digits are laid anew ${late === '' ? 'at once ' : late}after each press`;
  if (motion === 'slide') return `a pad that slides ${slideMs} ms to another offset ${late}after each press`;
  return 'a pad that never moves';
}

/**
 * Two cases a keypad cell, `specOf` its catalog `keypad`: kp-static-id and kp-static-text, kp-shuffle-id and
 * kp-shuffle-text, kp-shuffle-late-id and kp-shuffle-late-text, kp-slide-id and kp-slide-text — `-id` by id_pattern,
 * `-text` by text_pattern.
 */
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
