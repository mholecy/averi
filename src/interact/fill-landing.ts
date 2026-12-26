import { INPUT_ROLE, type UiNode } from '../adapters/types.js';
import { hasBullet, isMaskedValue, readsAsTyped } from '../ui-tree/masked-value.js';
import { heldText, type Difference, type EqualCount, type FocusUnread, type Reformat } from './fill-facts.js';
import { maskTemplate, prefixOf, reformatOf, separatedOf, skeleton } from './fill-reformat.js';

export interface Expectation {
  value: string;
  clear: boolean;
  before: string | null;
  placeholder: string | undefined;
  maskChar?: string;
  isInput: boolean;
  resolvedValue: string | null;
  /** Bullets the field held before the typing; `'unread'` when the read after focus was skipped (ADR 0028). */
  held: number | 'unread';
}

type TextExpectation = Pick<Expectation, 'value' | 'clear' | 'before' | 'placeholder' | 'maskChar'>;

/**
 * `placeholder` is not verified: an empty field with the typing dropped reads the same. `said-plain` ends the poll like
 * a landing, but the fill fails.
 */
export type Landing = { kind: 'landed'; reformatted?: Reformat; focusUnread?: FocusUnread } | { kind: 'placeholder' } | { kind: 'said-plain'; differs: { kind: 'masked-said-plain' } };

export interface NotLanded {
  tail?: { missing: string; retypable: boolean };
  differs: Difference;
}

export type Reading = Landing | ({ kind: 'not-taken' } & NotLanded) | ({ kind: 'missed' } & NotLanded);

export function landingOf(observed: string, e: Expectation): Landing | undefined {
  if (!tookText(observed, e)) return undefined;
  const reformatted = landedReformat(observed, e);
  if (reformatted === undefined && !showsExactly(observed, e)) return undefined;
  if (bulletsSaidPlain(observed, e) && observed.length !== e.value.length) return { kind: 'said-plain', differs: { kind: 'masked-said-plain' } };
  if (e.placeholder !== undefined && observed === e.placeholder) return { kind: 'placeholder' };
  if (reformatted !== undefined) return { kind: 'landed', reformatted };
  return textAroundUnread(observed, e) ? { kind: 'landed', focusUnread: { shows: observed.length } } : { kind: 'landed' };
}

export function readingOf(observed: string, e: Expectation): Reading {
  const landing = landingOf(observed, e);
  if (landing !== undefined) return landing;
  return { kind: tookText(observed, e) ? 'missed' : 'not-taken', ...notLandedOf(observed, e) };
}

function notLandedOf(observed: string, e: Expectation): NotLanded {
  const tail = tailOf(observed, e);
  const held = heldText(observed, e.placeholder);
  const heldWhole = wholeLandingToo(held, e);
  // The value itself, refused by `showsExactly`, is a whole landing too (`-5` after `-`).
  const wholeToo = tookText(observed, e) && (landedSome(tail) || held === e.value) && heldWhole;
  return {
    ...(tail !== undefined && { tail: { missing: tail.missing, retypable: landedSome(tail) && !heldWhole } }),
    differs: differenceOf(observed, e, tail, wholeToo),
  };
}

export function withoutWholeToo(d: Difference): Difference {
  if (d.kind !== 'dropped-tail' && d.kind !== 'length') return d;
  const { wholeToo: _hedge, ...rest } = d;
  return rest;
}

/**
 * A WDA StaticText's value is its own label, and a label may change on focus (`Name` to `Name*`): only a change that
 * shows the text proves a non-input took it.
 */
const tookText = (observed: string, e: Pick<Expectation, 'value' | 'isInput' | 'resolvedValue'>): boolean =>
  e.isInput || (observed !== e.resolvedValue && (isMaskedValue(observed) || observed.includes(e.value)));

/**
 * A masked field exposes one bullet per character, so only its length compares. Without clear the value must lie past
 * the earlier text: searched anywhere, the `12` in an earlier `31.12.202` would pass for a typed one (ADR 0034).
 */
function showsExactly(observed: string, e: Expectation): boolean {
  const { value, clear } = e;
  if (isMaskedValue(observed)) return clear ? observed.length === value.length : observed.length >= heldCount(e) + value.length;
  if (clear) return observed === value;
  const held = heldText(observed, e.placeholder);
  return (observed === value && (observed === e.before || observed === e.placeholder)) || priorsOf(held, e).some((prior) => typedPartOf(held, prior).includes(value));
}

const heldCount = (e: Pick<Expectation, 'held'>): number => (e.held === 'unread' ? 0 : e.held);

const bulletsSaidPlain = (observed: string, e: Pick<Expectation, 'held'>): boolean => e.held === 'unread' && isMaskedValue(observed);

const textAroundUnread = (observed: string, e: Pick<Expectation, 'value' | 'held'>): boolean => e.held === 'unread' && observed !== e.value && !isMaskedValue(observed);

const priorText = (e: Pick<Expectation, 'clear' | 'before' | 'placeholder'>): string => (e.clear ? '' : heldText(e.before, e.placeholder));

/**
 * The earlier text goes first: a reading that is a prefix of it holds none of the typing. No earlier text is tried too
 * where the reading no longer shows it (a placeholder idb does not name, a select-all) or it is a mask template (ADR
 * 0034).
 */
function priorsOf(held: string, e: Pick<Expectation, 'value' | 'clear' | 'before' | 'placeholder'>): readonly string[] {
  const prior = priorText(e);
  const shown = skeleton(held);
  const notShown = !shown.startsWith(skeleton(prior));
  const valueAlone = shown === skeleton(e.value) && !skeleton(prior + e.value).startsWith(shown);
  const vanished = notShown || valueAlone;
  return prior !== '' && (maskTemplate(prior) || vanished) ? [prior, ''] : [prior];
}

function overPriors<T>(held: string, e: TextExpectation, judge: (whole: string, prior: string) => T | undefined): T | undefined {
  for (const prior of priorsOf(held, e)) {
    const judged = judge(prior + e.value, prior);
    if (judged !== undefined) return judged;
  }
  return undefined;
}

function landedReformat(observed: string, e: TextExpectation): Reformat | undefined {
  const held = heldText(observed, e.placeholder);
  return overPriors(held, e, (whole) => reformatOf(held, whole));
}

interface Tail {
  missing: string;
  landed: number;
  reformatted?: Reformat;
}

const landedSome = (tail: Tail | undefined): tail is Tail => tail !== undefined && tail.landed > 0;

function tailOf(observed: string, e: TextExpectation): Tail | undefined {
  const held = heldText(observed, e.placeholder);
  if (hasBullet(held) || hasBullet(priorText(e))) return undefined;
  return overPriors(held, e, (whole, prior): Tail | undefined => {
    const shown = prefixOf(held, whole);
    if (shown === undefined) return undefined;
    const { prefix, reformatted } = shown;
    return { missing: whole.slice(prefix.length), landed: prefix.length - prior.length, ...(reformatted !== undefined && { reformatted }) };
  });
}

/**
 * A reading that is a whole landing as well as a dropped tail (`11 ` for `11` after `1`): its tail is not typed again,
 * as a wrong retype would end Filled (ADR 0034).
 */
function wholeLandingToo(held: string, e: TextExpectation): boolean {
  // An occurrence must end past the earlier text; indexOf reads a negative start as 0.
  const firstEndPastPrior = priorText(e).length - e.value.length + 1;
  return held.indexOf(e.value, firstEndPastPrior) !== -1 || (held.includes(e.value) && skeleton(held) === skeleton(e.value));
}

/**
 * The order matters: `unchanged` goes before `masked`, else a masked field that took nothing reads as a length
 * mismatch.
 */
function differenceOf(observed: string, e: Pick<Expectation, keyof TextExpectation | 'held'>, tail: Tail | undefined, wholeToo: boolean): Difference {
  const { value, clear } = e;
  const showsTypedCount = observed.length === value.length;
  if (bulletsSaidPlain(observed, e)) return { kind: 'masked-said-plain' };
  if (observed === e.before) return { kind: 'unchanged' };
  if (isMaskedValue(observed)) {
    const { placeholder } = e;
    const orHeld = !clear && placeholder !== undefined && e.before === placeholder && readsAsTyped(placeholder, e.maskChar) ? placeholder.length : undefined;
    return { kind: 'masked', held: clear ? undefined : heldCount(e), ...(orHeld !== undefined && { orHeld }) };
  }
  if (hasBullet(observed)) return showsTypedCount ? { kind: 'length', equal: { why: 'partly-masked' } } : { kind: 'length' };
  const held = heldText(observed, e.placeholder);
  if (landedSome(tail) && tail.reformatted !== undefined) {
    const dropped = { kind: 'dropped-tail', landed: tail.landed, dropped: value.length - tail.landed, grouped: tail.reformatted.added > 0 } as const;
    return wholeToo ? { ...dropped, wholeToo: true } : dropped;
  }
  const added = overPriors(held, e, (whole) => separatedOf(held, whole));
  if (added !== undefined) return { kind: 'separated', added };
  const typed = typedPartOf(held, priorText(e));
  let caseOnly: number | undefined;
  const starts = clear ? (typed.length === value.length ? [0] : []) : Array.from({ length: Math.max(0, typed.length - value.length + 1) }, (_, i) => i);
  for (const at of starts) {
    let differ = 0;
    let caseAlone = true;
    for (let i = 0; i < value.length && caseAlone; i++) {
      const a = typed[at + i];
      const b = value[i];
      if (a === b) continue;
      differ++;
      caseAlone = a.toLowerCase() === b.toLowerCase() || a.toUpperCase() === b.toUpperCase();
    }
    if (caseAlone && differ > 0 && (caseOnly === undefined || differ < caseOnly)) caseOnly = differ;
  }
  if (caseOnly !== undefined) return { kind: 'case', positions: caseOnly };
  if (typed.length !== value.length) {
    const d: Difference = wholeToo ? { kind: 'length', wholeToo: true } : { kind: 'length' };
    return showsTypedCount ? { ...d, equal: equalCountOf(held, typed, wholeToo, e) } : d;
  }
  let differ = 0;
  for (let i = 0; i < value.length; i++) if (typed[i] !== value[i]) differ++;
  return { kind: 'same-length', positions: differ };
}

function equalCountOf(held: string, typed: string, wholeToo: boolean, e: Pick<Expectation, keyof TextExpectation>): EqualCount {
  if (wholeToo && held === e.value) return { why: 'value-itself', appendWouldShow: priorText(e).length + e.value.length };
  if (held === '') return { why: 'placeholder' };
  return { why: 'padded', typedPart: typed.length };
}

/**
 * Deliberately literal, unlike `priorsOf`: a match by letters and digits cannot be sliced back to positions of the
 * reading.
 */
function typedPartOf(shown: string, prior: string): string {
  return prior !== '' && shown.startsWith(prior) ? shown.slice(prior.length) : shown;
}

/**
 * An empty input said plain shows its text, so no bullet count is needed; anything else may gain bullets on focus (an
 * autofill).
 */
export const needsHeldCount = (f: Pick<UiNode, 'role' | 'secure' | 'value' | 'placeholder'>): boolean =>
  !(f.role === INPUT_ROLE && f.secure === false && heldText(f.value, f.placeholder) === '');


export interface FocusFacts {
  value: string;
  clear: boolean;
  field: Pick<UiNode, 'role' | 'secure' | 'value' | 'placeholder'>;
  soleId: boolean;
  retypesTail: boolean;
}

export type HeldFrom = 'after-focus' | 'before-tap' | 'unread';

export interface PostFocusRead {
  reads: boolean;
  count?: HeldFrom;
}

/** Why each row reads or not: ADR 0028. */
export function postFocusReadOf(f: FocusFacts): PostFocusRead {
  if (f.value === '') return { reads: f.clear && f.field.role === INPUT_ROLE };
  if (f.clear) return { reads: !f.soleId, count: 'before-tap' };
  if (!needsHeldCount(f.field) && f.soleId && !f.retypesTail) return { reads: false, count: 'unread' };
  const held = heldText(f.field.value, f.field.placeholder);
  return held === '' || isMaskedValue(held) ? { reads: true, count: 'after-focus' } : { reads: !f.soleId, count: 'before-tap' };
}

/**
 * Only bullets count: an Android password field may dump its hint as plain text while empty, which is no held content.
 */
export function heldCountOf(from: HeldFrom, held: string): { held: number | 'unread'; maskedAppend?: { held: number } } {
  if (from === 'unread') return { held: 'unread' };
  const bullets = isMaskedValue(held) ? held.length : 0;
  return from === 'after-focus' && bullets > 0 ? { held: bullets, maskedAppend: { held: bullets } } : { held: bullets };
}

/**
 * A placeholder that is itself a mask hides what the field held; more bullets than were typed prove an append (ADR
 * 0043).
 */
export function appendProvenBy(observed: string, e: Pick<Expectation, 'value' | 'clear' | 'before' | 'placeholder'>): { held: number } | undefined {
  if (e.clear || e.placeholder === undefined || e.before !== e.placeholder || observed === e.placeholder) return undefined;
  const more = observed.length - e.value.length;
  return isMaskedValue(e.placeholder) && isMaskedValue(observed) && more > 0 ? { held: more } : undefined;
}
