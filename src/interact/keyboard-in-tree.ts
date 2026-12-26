import type { Rect } from '../adapters/types.js';
import { frameText } from '../ui-tree/geometry.js';
import { lookOn, type Look } from '../ui-tree/look.js';
import { readTreeOrThrow } from '../ui-tree/read-tree.js';
import { UnreadError } from '../ui-tree/miss.js';
import { cannotHide } from '../ui-tree/soft-keyboard.js';
import { usableScreen } from '../ui-tree/usable-screen.js';
import { sleep } from '../util/sleep.js';
import {
  AVERIS_OWN,
  configuredStrategies,
  nextMove,
  perform,
  wordsOf,
  type DismissalGround,
  type DismissalMove,
  type DismissalStrategy,
} from './keyboard-dismissal.js';
import {
  confirmHidden,
  failedLookMessage,
  KEYBOARD_HIDE_DELAY_MS,
  KeyboardGuardError,
  lookAgain,
  withNote,
  type ClearedLook,
  type CoveredLook,
  type DismissOptions,
  type DismissResult,
  type Hiding,
  type KeyboardAdapter,
  type KeyboardDismissal,
  type KeyboardModel,
  type SeenLook,
} from './keyboard-model.js';
import type { RefusedOnPresentElement } from './resolve.js';

/** An idb tree marks no keyboard band, so under `treeSource: idb` the guard acts on nothing: fail open (ADR 0006). */

/** More than one: a hide animation caught mid-way is not a refusal. */
export const KEYBOARD_HIDE_CONFIRM_LOOKS = 2;

export class KeyboardWithoutDismissal extends KeyboardGuardError implements RefusedOnPresentElement {
  /** False when the second look did not resolve the target: a flow's `optional:` may skip that. */
  readonly refusedOnPresentElement: boolean;
  constructor(message: string, traceLine: string, resolvedTwice: boolean, options?: ErrorOptions) {
    super(message, traceLine, options);
    this.name = 'KeyboardWithoutDismissal';
    this.refusedOnPresentElement = resolvedTwice;
  }
}


export class AfterDismissalTap extends KeyboardGuardError {
  constructor(message: string, traceLine: string, options?: ErrorOptions) {
    super(message, traceLine, options);
    this.name = 'AfterDismissalTap';
  }
}

const mayHaveChanged = (moves: readonly DismissalMove[]): string =>
  moves.length === 1 && moves[0].kind === 'tap'
    ? 'That tap may have changed the screen (the keyboard was raised again, or the element did something of its own) — look at it (ui_snapshot / screenshot)'
    : 'Those moves may have changed the screen (the keyboard was raised again, an element tapped did something of its own, or a drag scrolled the content) — look at it (ui_snapshot / screenshot)';

const movesDoing = (moves: readonly DismissalMove[]): string =>
  moves
    .map((m) => {
      const w = wordsOf(m);
      return `${w.moving} ${w.at}`;
    })
    .join(', then ');

const movesDone = (moves: readonly DismissalMove[]): string => {
  const text = moves
    .map((m) => {
      const w = wordsOf(m);
      return `${w.moved} ${w.at}`;
    })
    .join(', then ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const movesTrace = (moves: readonly DismissalMove[]): string => moves.map((m) => wordsOf(m).moved).join(', ');

const nothingElse = (moves: readonly DismissalMove[]): string => `nothing else was ${moves.some((m) => m.kind === 'drag') ? 'done' : 'tapped'}`;

const passedOver = (skipped: readonly string[]): string => (skipped.length === 0 ? '' : ` (passed over: ${skipped.join('; ')})`);

/** Left raw, a failed read would be no KeyboardGuardError, and the trace would never say a move was sent. */
const afterMoveFailed =
  (did: string, moves: readonly DismissalMove[], traceLine: string) =>
  (e: unknown): AfterDismissalTap =>
    new AfterDismissalTap(
      failedLookMessage(e, `This was the look after ${did}. ${mayHaveChanged(moves)}`, (headline) => `After ${did}: ${headline}. ${mayHaveChanged(moves)}`),
      traceLine,
      { cause: e },
    );

const nothingPicked = (dismissals: readonly KeyboardDismissal[], skipped: readonly string[]): string =>
  dismissals.length === 0 ? 'no dismissal is configured' : `none of the configured dismissals is usable on this screen (${skipped.join('; ')})`;

export function inTreeModel(adapter: KeyboardAdapter): KeyboardModel {
  return {
    /**
     * The settle wait proves the target held still, not the keyboard: one still sliding away reads as covering, so the
     * first look alone never refuses.
     */
    async guard({ target, opts, point: at, screen, what, covered }: CoveredLook): Promise<{ cleared: ClearedLook } | { hiding: Hiding }> {
      await sleep(KEYBOARD_HIDE_DELAY_MS);
      const saw = `${covered} at (${at.x},${at.y}) on a first look`;
      const second = await lookAgain(
        adapter,
        target,
        opts,
        (e) =>
          new KeyboardWithoutDismissal(
            failedLookMessage(
              e,
              `This was the second look, after ${saw}. Nothing was pressed`,
              (headline) => `After ${saw}, the second look failed: ${headline}. Nothing was pressed; the screen is as the step found it`,
            ),
            `${covered}; nothing sent, and the second look failed`,
            false,
            { cause: e },
          ),
      );
      // `clear`: a band is in the tree, but elsewhere. `unknown`: none is, or the target is the keyboard's own UI.
      if (second.verdict.kind !== 'covered') {
        return {
          cleared: withNote(
            second.resolved,
            second.verdict.kind === 'clear' ? `${covered}; still up on the second look, but no longer over it` : `${covered}; gone on the second look`,
          ),
        };
      }
      const { point } = second;
      const dismissals = opts.dismissals ?? [];
      const groundOf = (resolved: SeenLook): DismissalGround => ({ look: resolved.look, screen, ambiguous: opts.ambiguous, target: resolved.node });
      const first = await nextMove(configuredStrategies(dismissals), groundOf(second.resolved));
      if (first.move === undefined) {
        const cannot = cannotHide(adapter.keyboardAdvice);
        throw new KeyboardWithoutDismissal(
          `The soft keyboard covers ${what}: the band it draws over ${frameText(second.verdict.frame)} contains the tap point ` +
            `(${point.x},${point.y}) on two looks ${KEYBOARD_HIDE_DELAY_MS}ms apart; ${cannot}, and ${nothingPicked(dismissals, first.skipped)}. Nothing was tapped: ` +
            `the tap would have pressed the keyboard and been reported done. From the MCP tools: hide the keyboard first, ` +
            `then tap ${what} again. In a flow: hide it with a step before this one (a tap: on an element the keyboard ` +
            `does not cover), configure a dismissal for the guard to tap, or lay the screen out so ${what} is not under the keyboard`,
          `${covered}; no dismissal, nothing sent`,
          true,
        );
      }
      const hidingOf = (before: readonly DismissalMove[], { move, rest }: { move: DismissalMove; rest: readonly DismissalStrategy[] }, skipped: readonly string[]): Hiding => {
        const moves = [...before, move];
        const left = before.length === 0 ? '' : `${movesTrace(before)}, the keyboard stayed up; `;
        return {
          perform: () => perform(adapter, move),
          sent: `${moves.map((m) => wordsOf(m).passive).join(', then ')} to hide the soft keyboard`,
          looks: KEYBOARD_HIDE_CONFIRM_LOOKS,
          failed: afterMoveFailed(
            `${movesDoing(moves)} to hide the soft keyboard that covered ${what} at (${point.x},${point.y})`,
            moves,
            `${covered}; ${movesTrace(moves)} to hide it, and the look after it failed`,
          ),
          hidden: (after) =>
            after.kind === 'clear'
              ? `${covered}; ${left}${wordsOf(move).movedNoted}, and the keyboard is still up but no longer over it`
              : `${covered}; ${left}hidden by ${wordsOf(move).movingNoted} before tapping`,
          async stillCovering(seen, looks) {
            const next = await nextMove(rest, groundOf(seen.resolved));
            const passed = [...skipped, ...next.skipped];
            if (next.move !== undefined) return hidingOf(moves, next.move, passed);
            return new AfterDismissalTap(
              `${movesDone(moves)} to hide the soft keyboard covering ${what}, but it is still up: the band ` +
                `${frameText(seen.frame)} still contains the tap point (${seen.point.x},${seen.point.y}) on ${looks} looks ${KEYBOARD_HIDE_DELAY_MS}ms apart` +
                `${moves.length > 1 ? ' after each' : ''}; ${nothingElse(moves)}${passedOver(passed)}. ${mayHaveChanged(moves)} before retrying. From the MCP tools: hide the keyboard another way, then tap ` +
                `${what} again. In a flow: configure a dismissal that hides the keyboard on THIS screen, or lay the screen out so ${what} is not under it`,
              `${covered}; ${movesTrace(moves)} to hide it, still covered`,
            );
          },
        };
      };
      // Averi's own follow a configured move, never stand in for one (ADR 0022).
      return { hiding: hidingOf([], { move: first.move.move, rest: [...first.move.rest, ...AVERIS_OWN] }, []) };
    },

    /**
     * Never a blind `enter`: it was measured to submit a login from the password field. With no usable dismissal this
     * warns and does not throw: the next tap's guard refuses on its own.
     */
    async dismiss({ dismissals = [], ambiguous }: DismissOptions): Promise<DismissResult> {
      let look = lookOn(adapter, await adapter.uiTree());
      if ((await look.reading.anywhere()) !== 'shown') return {};
      const groundOf = async (on: Look): Promise<DismissalGround> => ({ look: on, screen: await usableScreen(adapter, on), ambiguous });
      let next = await nextMove(configuredStrategies(dismissals), await groundOf(look));
      if (next.move === undefined) {
        return { warning: `the soft keyboard is up and was left up: ${nothingPicked(dismissals, next.skipped)} — the next tap under it will be refused` };
      }
      const moves: DismissalMove[] = [];
      const skipped: string[] = [];
      for (;;) {
        const { move, rest } = next.move;
        moves.push(move);
        const failed = afterMoveFailed(
          `${movesDoing(moves)} to hide the soft keyboard after the fill`,
          [...moves],
          `the soft keyboard was up after the fill; ${movesTrace(moves)} to hide it, and the read after it failed`,
        );
        await perform(adapter, move);
        const seen = await confirmHidden<DismissResult, { frame: Rect; look: Look }>(KEYBOARD_HIDE_CONFIRM_LOOKS, async () => {
          // An UnreadError of the same words, so its advice is said once (ui-tree/miss.ts#readAdviceCarried).
          const after = lookOn(adapter, await readTreeOrThrow(adapter, (e) => failed(new UnreadError(e.message, e))));
          const cover = await after.reading.cover();
          return cover === undefined
            ? { gone: { hiddenBy: moves.length === 1 ? wordsOf(move).moving : `${wordsOf(move).moving}, after ${moves.slice(0, -1).map((m) => wordsOf(m).moving).join(', ')} left it up` } }
            : { stillUp: { frame: cover.band, look: after } };
        });
        if ('gone' in seen) return seen.gone;
        look = seen.stillUp.look;
        next = await nextMove(rest, await groundOf(look));
        skipped.push(...next.skipped);
        if (next.move !== undefined) continue;
        throw new AfterDismissalTap(
          `${movesDone(moves)} to hide the soft keyboard after the fill, but it is still up over ` +
            `${frameText(seen.stillUp.frame)} on ${seen.looks} reads ${KEYBOARD_HIDE_DELAY_MS}ms apart${moves.length > 1 ? ' after each' : ''}; ${nothingElse(moves)}${passedOver(skipped)}. ${mayHaveChanged(moves)}. ` +
            `In a flow: configure a dismissal that hides the keyboard on THIS screen, or drop dismissKeyboard from this fill`,
          `the soft keyboard was up after the fill; ${movesTrace(moves)} to hide it, still up`,
        );
      }
    },
  };
}
