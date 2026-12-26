import { INPUT_ROLE } from '../adapters/types.js';
import { rectText } from '../ui-tree/geometry.js';
import { EMPTY_OR_THAT_TEXT } from '../ui-tree/masked-value.js';
import { charactersText, countOf } from '../util/count.js';
import type { Difference, EqualCount, FillFailure, FillResult, LostWhy, Reformat, SentAgain } from './fill-facts.js';
import { judgeFill, type Caveat, type FillVerdict, type Reason, type Sent } from './fill-verdict.js';

export interface FillTraceLine {
  action: 'fill' | '⚠ fill';
  text: string;
}

export interface FillStepText {
  caveats: FillTraceLine[];
  line: FillTraceLine;
}

export function fillReply(fill: FillResult, selector: string): string {
  const v = judgeFill(fill);
  const { w, aside, unverified } = clausesOf(v);
  const head: Record<FillVerdict['did'], () => string> = {
    filled: () => `Filled ${selector} (${w.typed}${aside(', ', '')})`,
    typed: () => `Typed ${w.typed} into ${selector}${aside(' (', ')')}${unverified}`,
    cleared: () => `Cleared ${selector}${aside(' (', ')')}${unverified}`,
    focused: () => `Focused ${selector}${unverified}`,
  };
  return head[v.did]() + (v.note ? ` (${v.note})` : '') + w.caveats.map((c) => `\n⚠ ${c}`).join('');
}

export function focusTapNote(resolved: string | undefined, moved: string | undefined): string | undefined {
  const focus = moved === undefined ? undefined : `focus tap ${moved}`;
  if (focus === undefined) return resolved;
  return resolved === undefined ? focus : `${resolved}; ${focus}`;
}

export function fillStepText(fill: FillResult, as: { step: string; shown: string }): FillStepText {
  const v = judgeFill(fill);
  const { w, aside, unverified } = clausesOf(v);
  return {
    caveats: w.caveats.map((c) => ({ action: '⚠ fill', text: `${as.step}: ${c}` })),
    line: { action: v.did === 'filled' ? 'fill' : '⚠ fill', text: `${as.step} = ${as.shown}${aside(' (', ')')}${unverified}` },
  };
}

function clausesOf(v: FillVerdict): { w: FillWording; aside: (open: string, close: string) => string; unverified: string } {
  const w = wordingOf(v);
  const parts = [w.sent, w.retyped, w.reformatted].filter((p) => p !== undefined);
  return {
    w,
    aside: (open, close) => (parts.length === 0 ? '' : `${open}${parts.join(', ')}${close}`),
    unverified: w.unverified === undefined ? '' : ` — ${w.unverified}`,
  };
}

export interface FillWording {
  typed: string;
  sent?: string;
  retyped?: string;
  reformatted?: string;
  unverified?: string;
  caveats: string[];
}

export function wordingOf(v: FillVerdict): FillWording {
  return {
    typed: charactersText(v.typed),
    sent: v.sent === undefined ? undefined : SENT_SENTENCE[v.sent.what](v.sent.n),
    retyped: v.retyped === undefined ? undefined : retypedText(v.retyped),
    reformatted: v.reformatted === undefined ? undefined : reformattedText(v.reformatted),
    unverified: v.reasons.length === 0 ? undefined : `NOT verified: ${v.reasons.map(reasonText).join('; ')}`,
    caveats: v.caveats.map(caveatText),
  };
}

export function reformattedText(r: Reformat): string {
  const parts = [
    r.added > 0 ? `${countOf(r.added, 'separator')} added` : undefined,
    r.respaced > 0 ? `${countOf(r.respaced, 'typed space')} shown as another space` : undefined,
  ].filter((p) => p !== undefined);
  return `the field shows them reformatted: ${parts.join(', ')}`;
}

export function retypedText(lengths: readonly number[]): string {
  const last = (n: number) => (n === 1 ? 'the last character' : `the last ${n} characters`);
  const [first, ...then] = lengths;
  return `${last(first)} typed again after the field dropped ${first === 1 ? 'it' : 'them'}${then.map((n) => `, then ${last(n)}`).join('')}`;
}

export function caveatText(c: Caveat): string {
  return (CAVEAT_SENTENCE[c.code] as (c: Caveat) => string)(c);
}

function reasonText(r: Reason): string {
  return (REASON_SENTENCE[r.code] as (r: Reason) => string)(r);
}

type SentenceTable<U extends { code: string }> = { [C in U['code']]: (u: Extract<U, { code: C }>) => string };

const SENT_SENTENCE: Record<Sent['what'], (n: number) => string> = {
  characters: (n) => `cleared ${charactersText(n)} first`,
  deletes: (n) => `${countOf(n, 'delete')} sent`,
};

const REASON_SENTENCE: SentenceTable<Reason> = {
  'no-value': (r) => `the matched node exposes no value (role ${r.role})`,
  'not-taken': (r) => `the matched node's value does not show the typed text (role ${r.role}) — it is not the field`,
  lost: (r) => `the field could not be found again${LOST_WHY_TEXT[r.why]}`,
  'clear-unmeasured': (r) => `clear sent no delete — a role ${r.role} node's length is not the field's`,
  // The placeholder's text is never said: it may be the typed value.
  placeholder: () => `the field shows exactly its placeholder's text — ${EMPTY_OR_THAT_TEXT}; the tree cannot tell which`,
  'clear-unchanged': (r) =>
    `the field still shows ${charactersText(r.shows)} that the deletes did not change — ` +
    'its hint or placeholder (shown while empty), or a field that ignores deletes',
};

const LOST_WHY_TEXT: Record<LostWhy, string> = {
  'screen-changed': ' (the screen changed while typing)',
  unmatched: ' (the selector no longer matches it)',
};

export const FOCUS_TEXT_NOT_READ = 'its text after focus was not read';

const CAVEAT_SENTENCE: SentenceTable<Caveat> = {
  'not-input': ({ role, typed, input }) => {
    const head =
      `the matched node is role ${role}, not a ${INPUT_ROLE} — ` +
      (typed ? 'typing goes wherever the focus tap left the focus' : 'nothing was deleted, and the focus is wherever the tap left it');
    if (input === 'none') return `${head}; no ${INPUT_ROLE} is on the screen`;
    if (input === 'unread') return `${head}; the screen could not be read again to name the input`;
    // Never the label or the value: an EditText's label falls back to its text, which may be a credential.
    const id = input.identifier === null ? '' : ` id:"${input.identifier}"`;
    return (
      `${head}; the ${input.overlaps ? 'input overlapping it' : 'nearest input'} is ${INPUT_ROLE}${id} at ${rectText(input.rect)} — ` +
      `select the input itself (role:${INPUT_ROLE} with its id:, or its current value: when inputs share an id)`
    );
  },
  'masked-append': ({ held }) => `masked field already held ${charactersText(held)} and clear is not set — typing APPENDS; pass clear: true to replace`,
  'reformatted-point': ({ reformat }) =>
    `${reformattedText(reformat)} — it added '${reformat.point}': check it is a thousands separator, not a decimal point`,
  'focus-unread': ({ shows, typed }) =>
    `the field shows ${charactersText(shows)} for the ${typed} typed, and ${FOCUS_TEXT_NOT_READ}, so that text may not all come from these keys ` +
    '(a field can insert text on focus): check its value with ui_snapshot',
};

/** Never the typed value or the field's text: either may be a credential. */
export function fillFailureText(f: FillFailure, liesOn?: string): string {
  const said = (FAILURE_SENTENCE[f.code] as (f: FillFailure) => string)(f);
  return liesOn === undefined ? said : `${said}; ${liesOn}`;
}

const FAILURE_SENTENCE: SentenceTable<FillFailure> = {
  'reread-failed': ({ target, read }) =>
    `fill: could not re-read ${target} after focusing it — ${read}. ` +
    'The field was tapped and may hold partial text; check the device is still online (adb devices / ' +
    'xcrun simctl list), then retry with clear: true so the field is reset',
  'clear-twice': ({ left, rounds }) => `fill: field still shows ${charactersText(left)} after clearing ${rounds === 2 ? 'twice' : `${rounds} times`}`,
  mismatch: ({ typed, shows, differs, notInput, again, elsewhere }) =>
    `fill: typed ${charactersText(typed)}${again === undefined ? '' : ` (${againText(again)})`} but the field shows ${differs.kind === 'length' ? lengthShowsText(shows, differs.equal) : shows}` +
    (DIFFERENCE_TEXT[differs.kind] as (d: Difference) => string)(differs) +
    (elsewhere === undefined
      ? ''
      : `; the typing left the field: ${elsewhere.role}${elsewhere.identifier === null ? '' : ` id:"${elsewhere.identifier}"`} ` +
        `(${rectText(elsewhere.rect)}) changed while it typed (the focus moved), so nothing was typed again`) +
    (notInput === undefined ? '' : `; ${caveatText({ code: 'not-input', role: notInput.role, typed: true, input: notInput.input })}`),
};

function lengthShowsText(shows: number, equal: EqualCount | undefined): string {
  if (equal === undefined) return `${shows}`;
  return EQUAL_COUNT_TEXT[equal.why](equal as never, shows);
}

const EQUAL_COUNT_TEXT: { [W in EqualCount['why']]: (e: Extract<EqualCount, { why: W }>, shows: number) => string } = {
  'value-itself': ({ appendWouldShow }) => `only the typed text, where an append would show ${appendWouldShow}`,
  padded: ({ typedPart }, shows) => `${shows}, only ${typedPart} of them past its earlier text`,
  placeholder: (_, shows) => `${shows}, exactly its placeholder: empty, or the typing turned into that text — the tree cannot tell which`,
  'partly-masked': (_, shows) => `${shows}, some of them bullets: the typing cannot be compared with them`,
};

function againText(again: readonly SentAgain[]): string {
  const parts: string[] = [];
  let tails: number[] = [];
  const flush = () => {
    if (tails.length > 0) parts.push(retypedText(tails));
    tails = [];
  };
  for (const a of again) {
    if (a.kind === 'tail') {
      tails.push(a.length);
      continue;
    }
    flush();
    parts.push(a.wiped ? 'after one wipe and retype' : 'after typing it once more');
  }
  flush();
  return parts.join('; ');
}

const DIFFERENCE_TEXT: { [K in Difference['kind']]: (d: Extract<Difference, { kind: K }>) => string } = {
  masked: ({ held, orHeld }) =>
    ` (masked field — compared by length${held === undefined ? '' : `; it held ${held}${orHeld === undefined ? '' : ` or ${orHeld}`} after focus`}` +
    `${orHeld === undefined ? '' : ', its placeholder reading the same'})`,
  'masked-said-plain': () =>
    ' (masked field, though its source said it is plain: what it held after focus was not read, so only the typed length passes — retry with clear: true)',
  case: ({ positions }) =>
    ` — the typed text is there but for letter case, ${countOf(positions, 'character')} differing: ` +
    'the app transformed the input (auto-capitalisation?); content withheld from this error',
  'same-length': ({ positions }) =>
    ` — as many characters as were typed, ${positions} differing: ` +
    'the app transformed the input (autocorrect, smart punctuation, a mask?); content withheld from this error',
  'dropped-tail': ({ landed, dropped, grouped, wholeToo }) =>
    ` — the first ${landed === 1 ? '1 typed character is' : `${landed} typed characters are`} there, ` +
    (grouped ? 'grouped by the field (separators of its own added)' : 'its spaces shown as another kind of space') +
    `, the last ${dropped} did not land: dropped, or refused by the field (a length cap, a character it does not take) — ` +
    (wholeToo ? 'or the field replaced its text (select-all): fill with `clear: true` — ' : '') +
    'not a transformed input; content withheld from this error',
  separated: ({ added }) =>
    ` — every typed character is there, in order, with ${countOf(added, 'separator')} added (spaces or . , - /) ` +
    "that the fill does not take for the field's grouping (a decimal point or a sign, mixed or trailing marks, groups of one, a word split by autocorrect): " +
    'check the field holds the value you meant — a cents mask shows a typed 1234 as 12.34 — and if it does, type the value as the field shows it; ' +
    'content withheld from this error',
  unchanged: () => ' — the field did not change: the typing did not reach it, or the field refused it (content withheld from this error)',
  length: ({ wholeToo }) => `${wholeToo ? ' — the field may have replaced its text (select-all): fill with `clear: true`' : ''} (content withheld from this error)`,
};
