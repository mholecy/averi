import { hasPoint, measuredClear, type ClearFacts, type FillResult, type LostWhy, type NearbyInput, type PointedReformat, type Reformat } from './fill-facts.js';

export type Reason =
  | { code: 'no-value'; role: string }
  | { code: 'not-taken'; role: string }
  | { code: 'lost'; why: LostWhy }
  | { code: 'clear-unmeasured'; role: string }
  | { code: 'placeholder' }
  | { code: 'clear-unchanged'; shows: number };

export interface Sent {
  what: 'characters' | 'deletes';
  n: number;
}

export type Caveat =
  | { code: 'not-input'; role: string; typed: boolean; input: NearbyInput | 'none' | 'unread' }
  | { code: 'masked-append'; held: number }
  | { code: 'reformatted-point'; reformat: PointedReformat }
  | { code: 'focus-unread'; shows: number; typed: number };

export interface FillVerdict {
  did: 'filled' | 'typed' | 'cleared' | 'focused';
  typed: number;
  sent?: Sent;
  reasons: Reason[];
  caveats: Caveat[];
  retyped?: number[];
  reformatted?: Reformat;
  note?: string;
}

/**
 * Characters are said only when a read saw the clear end empty, deletes only on an unverified fill: a field left
 * holding text must not read as cleared.
 */
export function judgeFill(r: FillResult): FillVerdict {
  const { readBack, role, typed } = r;
  const clear = measuredClear(r.clear);
  const characters = clear?.cleared ?? 0;
  const deletes = clear?.deletes ?? 0;
  const reasons: Reason[] = [];
  if (readBack.kind === 'no-value') reasons.push({ code: 'no-value', role });
  if (readBack.kind === 'not-taken') reasons.push({ code: 'not-taken', role });
  if (readBack.kind === 'lost') reasons.push({ code: 'lost', why: readBack.why });
  if (readBack.kind === 'placeholder' || (readBack.kind === 'nothing-typed' && clearSawNoEmpty(clear?.end))) reasons.push({ code: 'placeholder' });
  if (readBack.kind !== 'landed') {
    if (r.clear === 'unmeasured') reasons.push({ code: 'clear-unmeasured', role });
    else if (clear?.end.kind === 'unchanged') reasons.push({ code: 'clear-unchanged', shows: clear.end.shows });
  }
  const verified = reasons.length === 0;
  const sent: Sent | undefined =
    characters > 0 && (typed > 0 || verified)
      ? { what: 'characters', n: characters }
      : deletes > 0 && !verified
        ? { what: 'deletes', n: deletes }
        : undefined;
  const caveats: Caveat[] = [];
  if (r.notInput !== undefined) caveats.push({ code: 'not-input', role, typed: readBack.kind !== 'nothing-typed', input: r.notInput.input });
  if (r.maskedAppend !== undefined) caveats.push({ code: 'masked-append', held: r.maskedAppend.held });
  const { reformatted } = r;
  if (reformatted !== undefined && hasPoint(reformatted)) caveats.push({ code: 'reformatted-point', reformat: reformatted });
  if (r.focusUnread !== undefined) caveats.push({ code: 'focus-unread', shows: r.focusUnread.shows, typed });
  return {
    did: verified ? 'filled' : typed > 0 ? 'typed' : sent !== undefined ? 'cleared' : 'focused',
    typed,
    sent,
    reasons,
    caveats,
    ...(r.retyped !== undefined && r.retyped.length > 0 && { retyped: r.retyped }),
    ...(reformatted !== undefined && !hasPoint(reformatted) && { reformatted }),
    note: r.note,
  };
}

/**
 * `shown`: nothing was deleted. `prefix`: deletes go from the end, so `Company` may be what is left of `Companyabc`.
 */
const clearSawNoEmpty = (end: ClearFacts['end'] | undefined): boolean => end?.kind === 'empty' && (end.placeholder === 'shown' || end.placeholder === 'prefix');
