import { isMaskedValue } from '../ui-tree/masked-value.js';
import { heldText, type ClearFacts, type FillFailure, type LostWhy } from './fill-facts.js';

/**
 * Pure. The caller performs each step and hands the next reading back; after `done` or `fail` it must not call again.
 */

export type ClearSeen = { value: string | null } | { lost: LostWhy };

export type ClearStep =
  | { do: 'delete'; count: number }
  | { do: 'reread' }
  | { do: 'fail'; failure: Extract<FillFailure, { code: 'clear-twice' }> }
  | { do: 'done'; facts: ClearFacts };

export interface ClearState {
  readonly placeholder: string | undefined;
  /** Delete rounds sent so far. */
  readonly rounds: number;
  readonly deletes: number;
  /** Characters the field held when the clear began. */
  readonly held: number;
  /** The reading the last round's deletes went into. */
  readonly before: string | null;
  /** This round's re-read was asked for: the next reading answers it. */
  readonly waited: boolean;
  readonly over: boolean;
}

export function startClear(placeholder: string | undefined): ClearState {
  return { placeholder, rounds: 0, deletes: 0, held: 0, before: null, waited: false, over: false };
}

/**
 * An unchanged reading may be a late one, so it is read once more. Still unchanged, the clear stops: an empty field
 * showing its hint and a field that ignores deletes read the same, and the caller's read-back decides. A second round
 * that only shortened the field fails; a reading that is no prefix of the one before (a hint appearing) gets one more.
 */
export function clearStep(state: ClearState, seen: ClearSeen): { state: ClearState; step: ClearStep } {
  if (state.over) throw new Error('clearStep: called after the clear ended');
  const end = (step: ClearStep): { state: ClearState; step: ClearStep } => ({ state: { ...state, over: true }, step });
  const deleteRound = (from: string | null, count: number, held = state.held): { state: ClearState; step: ClearStep } => ({
    state: { ...state, rounds: state.rounds + 1, deletes: state.deletes + count, held, before: from, waited: false },
    step: { do: 'delete', count },
  });
  const { placeholder } = state;

  if (state.rounds === 0) {
    if ('lost' in seen) throw new Error('clearStep: the clear starts from a reading of the field');
    const existing = heldText(seen.value, placeholder).length;
    if (existing === 0) {
      return end({ do: 'done', facts: { cleared: 0, deletes: 0, end: { kind: 'empty', ...(placeholder !== undefined && seen.value === placeholder && { placeholder: 'shown' as const }) } } });
    }
    return deleteRound(seen.value, existing, existing);
  }

  // Nothing saw the field end empty, so `cleared` is 0.
  const unseen = (endOf: ClearFacts['end']) => end({ do: 'done', facts: { cleared: 0, deletes: state.deletes, end: endOf } });
  if ('lost' in seen) return unseen({ kind: 'lost', why: seen.lost });
  const { before } = state;
  const now = seen.value;
  const unchanged = deletesChangedNothing(before, now, placeholder);
  if (unchanged && !state.waited) return { state: { ...state, waited: true }, step: { do: 'reread' } };

  const left = heldText(now, placeholder).length;
  if (left === 0) {
    const onPlaceholder = placeholder !== undefined && now === placeholder;
    if (onPlaceholder && (before ?? '').startsWith(placeholder)) return unseen({ kind: 'empty', placeholder: 'prefix' });
    return end({ do: 'done', facts: { cleared: state.held, deletes: state.deletes, end: { kind: 'empty', ...(onPlaceholder && { placeholder: 'other' as const }) } } });
  }
  if (unchanged) return unseen({ kind: 'unchanged', shows: left });
  const shortened = (before ?? '').startsWith(now ?? '');
  const attempt = state.rounds - 1;
  if (attempt >= 2 || (attempt >= 1 && shortened)) {
    return end({ do: 'fail', failure: { code: 'clear-twice', left, rounds: state.rounds } });
  }
  return deleteRound(now, left);
}

/**
 * Bullets are never a hint: an unchanged masked reading is a field the deletes did not reach, and stopping there would
 * let a read-back compared by length pass with the old password in place.
 */
function deletesChangedNothing(before: string | null, after: string | null, placeholder: string | undefined): boolean {
  return heldText(after, placeholder) !== '' && after === before && !isMaskedValue(after ?? '');
}
