import type { Rect, UiNode } from '../adapters/types.js';
import type { TapSaid } from './keyboard-model.js';

/**
 * Every tree source reports an empty field's placeholder as its value, so such a reading is empty; a field really
 * holding that text reads the same.
 */
export const heldText = (shown: string | null | undefined, placeholder: string | undefined): string =>
  shown === undefined || shown === null || shown === placeholder ? '' : shown;

/** Never the label or the value: an Android EditText's label falls back to its text, which may be a credential. */
export interface NearbyInput {
  identifier: string | null;
  rect: Rect;
  overlaps: boolean;
}

export interface FillResult extends TapSaid {
  note?: string;
  /** The length rule cannot tell an append to a held password from a correct fill. */
  maskedAppend?: { held: number };
  role: string;
  /** The value's length. */
  typed: number;
  clear?: ClearFacts | 'unmeasured';
  readBack: ReadBack;
  /** The length of each dropped tail typed again. */
  retyped?: number[];
  reformatted?: Reformat;
  focusUnread?: FocusUnread;
  notInput?: { input: NearbyInput | 'none' | 'unread' };
}

export interface FocusUnread {
  shows: number;
}

/**
 * `respaced`: typed spaces shown as another kind of space. `point`: an added `.` or `,` the reading cannot tell from a
 * decimal point.
 */
export interface Reformat {
  added: number;
  respaced: number;
  point?: Point;
}

export type Point = '.' | ',';
export const isPoint = (c: string | undefined): c is Point => c === '.' || c === ',';
export type PointedReformat = Reformat & { point: Point };
export const hasPoint = (r: Reformat): r is PointedReformat => r.point !== undefined;

/**
 * `cleared` is 0 unless a reading saw the field end empty. `unchanged`: an empty field showing its hint, or one that
 * ignores deletes; the tree cannot tell.
 */
export interface ClearFacts {
  cleared: number;
  deletes: number;
  end:
    | { kind: 'empty'; placeholder?: ClearPlaceholder }
    | { kind: 'unchanged'; shows: number }
    | { kind: 'lost'; why: LostWhy };
}

export const measuredClear = (clear: FillResult['clear']): ClearFacts | undefined => (clear === 'unmeasured' ? undefined : clear);

/**
 * `shown`: read before any delete. `prefix`: the last deletes went into a reading that started with the placeholder, so
 * what is left may be content. `other`: it did not, so the field is empty.
 */
export type ClearPlaceholder = 'shown' | 'prefix' | 'other';

export type LostWhy = 'screen-changed' | 'unmatched';

export type FieldRead = { node: UiNode; lost?: undefined } | { node?: undefined; lost: LostWhy };

/** The parsers map an empty input's "" to null; on any other role null is withheld text. */
export const shownText = (n: Pick<UiNode, 'value'>, isInput: boolean): string | undefined => n.value ?? (isInput ? '' : undefined);

export type ReadBack =
  | { kind: 'landed' }
  | { kind: 'no-value' }
  | { kind: 'not-taken' }
  | { kind: 'lost'; why: LostWhy }
  | { kind: 'nothing-typed' }
  | { kind: 'placeholder' };


/** Lengths and counts only: the typed value and the field's text may be credentials. */
export type FillFailure =
  | { code: 'reread-failed'; target: string; read: string }
  | { code: 'clear-twice'; left: number; rounds: number }
  | {
      code: 'mismatch';
      typed: number;
      shows: number;
      differs: Difference;
      notInput?: { role: string; input: NearbyInput | 'none' | 'unread' };
      again?: SentAgain[];
      elsewhere?: OtherInput;
    };

export type SentAgain = { kind: 'tail'; length: number } | { kind: 'whole'; wiped: boolean };

export interface OtherInput {
  role: string;
  identifier: string | null;
  rect: Rect;
}

/** Counts, never content. `case` is still a failure: a login or a code may be case-sensitive. */
export type Difference =
  | { kind: 'masked'; held?: number; orHeld?: number }
  | { kind: 'masked-said-plain' }
  | { kind: 'case'; positions: number }
  | { kind: 'same-length'; positions: number }
  | { kind: 'unchanged' }
  | { kind: 'dropped-tail'; landed: number; dropped: number; grouped: boolean; wholeToo?: true }
  | { kind: 'separated'; added: number }
  | { kind: 'length'; wholeToo?: true; equal?: EqualCount };

export type EqualCount =
  | { why: 'value-itself'; appendWouldShow: number }
  | { why: 'padded'; typedPart: number }
  | { why: 'placeholder' }
  | { why: 'partly-masked' };
