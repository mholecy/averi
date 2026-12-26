import { frameText } from '../ui-tree/geometry.js';
import { readKeyboard, UNLOCATED_KEYBOARD, type Covering, type KeyboardReading } from '../ui-tree/keyboard-cover.js';
import { tapPoint } from '../ui-tree/selectors.js';
import { sleep } from '../util/sleep.js';
import {
  failedLookMessage,
  KeyboardGuardError,
  withNote,
  seenLook,
  type CoveredLook,
  type DismissResult,
  type Hiding,
  type KeyboardAdapter,
  type KeyboardModel,
  type ClearedLook,
} from './keyboard-model.js';
import { resolveSettled, type RefusedOnPresentElement } from './resolve.js';

/**
 * API 33: for about 3 s after a navigation the window state keeps reporting a keyboard the input method already denies.
 */
export const KEYBOARD_DISAGREEMENT_POLL_MS = 500;
export const KEYBOARD_DISAGREEMENT_BUDGET_MS = 3_000;

/**
 * The key press has no "only if the keyboard is up" form: a keyboard that hid by itself turns `back` into a navigation.
 * The message must therefore say that back was pressed.
 */
export class AfterKeyboardDismissal extends KeyboardGuardError {
  readonly backPressed: string;
  constructor(message: string, backPressed: string, options?: ErrorOptions) {
    super(message, backPressed, options);
    this.name = 'AfterKeyboardDismissal';
    this.backPressed = backPressed;
  }
}

/**
 * Nothing was sent: back would navigate if the input method is right, the tap would press a key if the window state is.
 */
export class KeyboardStateDisagreement extends KeyboardGuardError implements RefusedOnPresentElement {
  readonly refusedOnPresentElement = true;
  constructor(message: string, traceLine: string) {
    super(message, traceLine);
    this.name = 'KeyboardStateDisagreement';
  }
}

export type DismissalDecision = 'back' | 'nothing' | 'unlocated';

/**
 * Unlike on the first look, an input method that could not be asked presses nothing: it denied the keyboard a moment
 * ago and has confirmed nothing since.
 */
export function recheck(now: Covering, waitedMs: number): 'back' | 'hold' | 'refuse' {
  if (now.kind === 'covered' && now.confirmed) return 'back';
  return waitedMs >= KEYBOARD_DISAGREEMENT_BUDGET_MS ? 'refuse' : 'hold';
}

/**
 * `back` with no keyboard up navigates, so a hidden window state never presses it, even when the input method says
 * shown. An unknown one does: after a fill, a keyboard left over the next tap is the likelier harm. Window model only:
 * an in-tree reading also answers unknown, and must press nothing on it.
 */
export async function dismissal(reading: KeyboardReading): Promise<DismissalDecision> {
  const window = await reading.anywhere();
  if (window === 'unknown') return 'back';
  if (window === 'hidden') return (await reading.unlocated()) ? 'unlocated' : 'nothing';
  return (await reading.corroborated()) ? 'back' : 'nothing';
}

const pressBack = (adapter: KeyboardAdapter): Promise<void> => adapter.pressKey('back');

const unasked = (verdict: Covering): boolean => verdict.kind === 'covered' && !verdict.confirmed;

export function windowModel(adapter: KeyboardAdapter): KeyboardModel {
  return {
    async guard({ target, opts, point: at, verdict, what, covered }: CoveredLook): Promise<{ cleared: ClearedLook } | { hiding: Hiding }> {
      const backPressed = `${covered}; back pressed`;
      let last = verdict;
      let judged = at;
      let confirmedAfterMs: number | undefined;

      if (verdict.kind === 'denied') {
        const disagreement = `the window state reported a soft keyboard over ${what} that the input method denied`;
        for (let waited = KEYBOARD_DISAGREEMENT_POLL_MS; ; waited += KEYBOARD_DISAGREEMENT_POLL_MS) {
          await sleep(KEYBOARD_DISAGREEMENT_POLL_MS);
          // Band and panels both: the band alone reads clear when the point lies under a floating panel.
          const now = readKeyboard(adapter);
          let window = await now.over(judged);
          if (window.kind === 'clear' || window.kind === 'unknown') {
            const settled = seenLook(adapter, await resolveSettled(adapter, target, opts));
            // A fresh reading, not `now`: what `now` holds predates the settle, and a stale "shown" would press back on
            // a keyboard already gone.
            const moved = tapPoint(settled.node);
            window = await readKeyboard(adapter).over(moved);
            if (window.kind === 'clear' || window.kind === 'unknown') {
              return {
                cleared: withNote(
                  settled,
                  window.kind === 'unknown'
                    ? `${disagreement}; waited ${waited}ms, then the window state could not be read`
                    : `${disagreement}; waited ${waited}ms for it to clear`,
                ),
              };
            }
            judged = moved;
          }
          last = window;
          const round = recheck(window, waited);
          if (round === 'back') {
            confirmedAfterMs = waited;
            break;
          }
          if (round === 'refuse') {
            const inputMethod =
              unasked(window)
                ? `the input method said none was shown at first, then could not be asked, and nothing had confirmed a ` +
                  `keyboard after ${KEYBOARD_DISAGREEMENT_BUDGET_MS}ms`
                : `the input method says no keyboard is shown, and the two still disagreed after ${KEYBOARD_DISAGREEMENT_BUDGET_MS}ms`;
            throw new KeyboardStateDisagreement(
              `The window state reports a soft keyboard over ${what} — its frame ${frameText(window.frame)} ` +
                `contains the tap point (${judged.x},${judged.y}) — but ${inputMethod}. Neither back nor the tap was sent: ` +
                `back would navigate away if no keyboard is up, and the tap would press a key if one is. From the MCP tools: ` +
                `look at the screen (ui_snapshot / screenshot), then tap again, or press_key back yourself if a keyboard is ` +
                `visibly up. In a flow: wait for an element or state that only holds once the screen has settled after the ` +
                `previous step (wait: { element: … } / wait: { state: … }), or fix the screen so the target is not under a ` +
                `keyboard — no flow step waits on the keyboard itself`,
              `${disagreement}; nothing sent`,
            );
          }
        }
      }

      const did = `pressing back to hide the soft keyboard that covered ${what} at (${judged.x},${judged.y})`;
      const hint =
        (unasked(last)
          ? 'If no keyboard was really up at that moment (the input method could not be asked whether a keyboard was shown), '
          : 'If no keyboard was really up at that moment, ') +
        'back may have navigated away — check the screen (ui_snapshot / screenshot)';
      return {
        hiding: {
          perform: () => pressBack(adapter),
          sent: 'back was pressed to hide the soft keyboard',
          // Never a second `back`: it would navigate.
          looks: 1,
          failed: (e) =>
            new AfterKeyboardDismissal(
              failedLookMessage(e, `This was the second look, after ${did}. ${hint}`, (headline) => `After ${did}: ${headline}. ${hint}`),
              backPressed,
              { cause: e },
            ),
          hidden: (after) =>
            after.kind === 'unknown'
              ? `${backPressed}; the keyboard's state afterwards could not be read`
              : confirmedAfterMs === undefined
                ? `${covered}; hidden before tapping`
                : `${covered}; hidden before tapping (after waiting ${confirmedAfterMs}ms for the input method to confirm it)`,
          // No advice to scroll, tap outside or press enter: a scroll cannot lift a target at the end of the content,
          // Android keeps the keyboard on an outside tap, and enter may submit the form.
          stillCovering: async ({ frame: still, point }) =>
            new AfterKeyboardDismissal(
              `Pressed back to hide the soft keyboard covering ${what}, but back did not close it: the keyboard frame ` +
                `${frameText(still)} still contains the tap point (${point.x},${point.y}); nothing was tapped. ` +
                `From the MCP tools: inspect the screen with ui_snapshot, then press_key back once more or tap a control above ` +
                `the keyboard. In a flow: no step can recover this — the screen keeps a keyboard that back does not close ` +
                `over ${what} — fix the screen (or the test data) so the target is not under the keyboard`,
              backPressed,
            ),
        },
      };
    },

    async dismiss(): Promise<DismissResult> {
      const decision = await dismissal(readKeyboard(adapter));
      if (decision === 'back') await pressBack(adapter);
      if (decision === 'unlocated') {
        return { warning: `${UNLOCATED_KEYBOARD} — nothing was pressed (back would pop the screen if no keyboard is up); if one is, hide or dock it before the next step` };
      }
      return {};
    },
  };
}
