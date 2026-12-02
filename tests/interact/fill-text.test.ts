import { describe, expect, it } from 'vitest';
import type { ClearFacts, FillFailure, FillResult } from '../../src/interact/fill-facts.js';
import type { Caveat, FillVerdict, Reason } from '../../src/interact/fill-verdict.js';
import { SEPARATORS } from '../../src/interact/fill-reformat.js';
import { caveatText, fillFailureText, fillReply, fillStepText, FOCUS_TEXT_NOT_READ, wordingOf } from '../../src/interact/fill-text.js';
import { charactersText } from '../../src/util/count.js';

/**
 * Both media of one fill, side by side — the MCP reply and the flow trace
 * lines — from the same facts, each judged by its renderer, so a layout change that
 * makes the two say different things fails here in one place (df8a91a: a
 * clear alone read `(N deletes sent)` in the reply and `cleared N characters
 * first` on the flow line). The judgement itself (codes) is fill-verdict.test.ts's;
 * the end-to-end agreement through a fake device stays with tests/mcp/tools.test.ts
 * and tests/flow/engine.test.ts.
 */
const fact = (f: Partial<FillResult> & Pick<FillResult, 'readBack' | 'typed'>): FillResult => ({ role: 'textfield', ...f });
const landed = { kind: 'landed' } as const;
/** A clear seen to end empty (fill-facts.ts#ClearFacts), every character it held one delete. */
const seen = (cleared: number): ClearFacts => ({ cleared, deletes: cleared, end: { kind: 'empty' } });
/** A clear nothing saw end empty: no characters, `deletes` all it sent. */
const unseen = (deletes: number, end: ClearFacts['end']): ClearFacts => ({ cleared: 0, deletes, end });
const lostEnd = { kind: 'lost', why: 'unmatched' } as const;

/** The reply for `sel`, and the flow lines for the step `sel` showing `shown`, as `[action, text]` in log order (caveats, then the line). */
const both = (sel: string, f: FillResult, shown = 'x'.repeat(f.typed)) => {
  const step = fillStepText(f, { step: sel, shown });
  return { reply: fillReply(f, sel), flow: [...step.caveats, step.line].map((l) => [l.action, l.text]) };
};

describe('fillReply and fillStepText — the MCP reply and the flow line of the same fill', () => {
  it('filled: the length and what the clear deleted in the reply, the shown value and the same clause on the line', () => {
    expect(both('id:amount', fact({ typed: 4, readBack: landed }), '2.50')).toEqual({
      reply: 'Filled id:amount (4 characters)',
      flow: [['fill', 'id:amount = 2.50']],
    });
    expect(both('id:amount', fact({ typed: 4, readBack: landed, clear: seen(7) }), '2.50')).toEqual({
      reply: 'Filled id:amount (4 characters, cleared 7 characters first)',
      flow: [['fill', 'id:amount = 2.50 (cleared 7 characters first)']],
    });
    expect(both('role:textfield value:"1.5"', fact({ typed: 1, readBack: landed, clear: seen(3) }), '7')).toEqual({
      reply: 'Filled role:textfield value:"1.5" (1 character, cleared 3 characters first)',
      flow: [['fill', 'role:textfield value:"1.5" = 7 (cleared 3 characters first)']],
    });
    expect(both('id:amount', fact({ typed: 4, readBack: landed, clear: seen(1) })).reply).toBe('Filled id:amount (4 characters, cleared 1 character first)');
  });

  it('a dropped tail typed again is said after the clear, on both media; a second retype as `then the last M`', () => {
    expect(both('id:name', fact({ typed: 9, readBack: landed, retyped: [6] }), 'Jan Novak')).toEqual({
      reply: 'Filled id:name (9 characters, the last 6 characters typed again after the field dropped them)',
      flow: [['fill', 'id:name = Jan Novak (the last 6 characters typed again after the field dropped them)']],
    });
    expect(both('id:name', fact({ typed: 9, readBack: landed, clear: seen(4), retyped: [6, 1] }), 'Jan Novak')).toEqual({
      reply: 'Filled id:name (9 characters, cleared 4 characters first, the last 6 characters typed again after the field dropped them, then the last character)',
      flow: [['fill', 'id:name = Jan Novak (cleared 4 characters first, the last 6 characters typed again after the field dropped them, then the last character)']],
    });
    expect(both('id:name', fact({ typed: 9, readBack: landed, retyped: [1] })).reply).toBe(
      'Filled id:name (9 characters, the last character typed again after the field dropped it)',
    );
  });

  // D18: a field that reformats as it is typed passes, its reformat said in the aside — counts, never content.
  it('a reformatted read-back is said last in the aside, on both media: the separators added, the spaces respaced', () => {
    expect(both('id:iban', fact({ typed: 12, readBack: landed, clear: seen(14), reformatted: { added: 2, respaced: 0 } }), 'SK3112000000')).toEqual({
      reply: 'Filled id:iban (12 characters, cleared 14 characters first, the field shows them reformatted: 2 separators added)',
      flow: [['fill', 'id:iban = SK3112000000 (cleared 14 characters first, the field shows them reformatted: 2 separators added)']],
    });
    expect(both('id:amount', fact({ typed: 5, readBack: landed, reformatted: { added: 1, respaced: 1 } })).reply).toBe(
      'Filled id:amount (5 characters, the field shows them reformatted: 1 separator added, 1 typed space shown as another space)',
    );
    expect(both('id:amount', fact({ typed: 5, readBack: landed, reformatted: { added: 0, respaced: 2 } })).reply).toBe(
      'Filled id:amount (5 characters, the field shows them reformatted: 2 typed spaces shown as another space)',
    );
  });

  it('D64b-3: text around the value unread is a ⚠ line on both media, by length, the head as it was', () => {
    const line = 'the field shows 5 characters for the 3 typed, and its text after focus was not read, so that text may not all come from these keys (a field can insert text on focus): check its value with ui_snapshot';
    expect(both('id:dial', fact({ typed: 3, readBack: landed, focusUnread: { shows: 5 } }), '421')).toEqual({
      reply: `Filled id:dial (3 characters)\n⚠ ${line}`,
      flow: [
        ['⚠ fill', `id:dial: ${line}`],
        ['fill', 'id:dial = 421'],
      ],
    });
    expect(caveatText({ code: 'focus-unread', shows: 8, typed: 1 })).toContain('8 characters for the 1 typed,');
    expect(line).toContain(FOCUS_TEXT_NOT_READ);
  });

  it('an added `.` or `,` is a ⚠ caveat on both media, never the aside', () => {
    const point = "the field shows them reformatted: 1 separator added — it added '.': check it is a thousands separator, not a decimal point";
    expect(both('id:amount', fact({ typed: 4, readBack: landed, reformatted: { added: 1, respaced: 0, point: '.' } }), '1234')).toEqual({
      reply: `Filled id:amount (4 characters)\n⚠ ${point}`,
      flow: [
        ['⚠ fill', `id:amount: ${point}`],
        ['fill', 'id:amount = 1234'],
      ],
    });
  });

  it('a clear that sent no delete says nothing of clearing, on either medium', () => {
    expect(both('id:amount', fact({ typed: 4, readBack: landed, clear: seen(0) }), '2.50')).toEqual({
      reply: 'Filled id:amount (4 characters)',
      flow: [['fill', 'id:amount = 2.50']],
    });
    // A clear whose read-back LANDED needs no caveat: the field shows exactly the value.
    expect(both('id:search', fact({ typed: 4, role: 'other', readBack: landed, clear: 'unmeasured' }), 'beer')).toEqual({
      reply: 'Filled id:search (4 characters)',
      flow: [['fill', 'id:search = beer']],
    });
  });

  it('the resolution note is the reply\'s only; the masked-append caveat is a ⚠ line on both, logged before the step line', () => {
    expect(both('id:pw', fact({ typed: 16, readBack: landed, note: '2 matches; picked the only interactive one (textfield)' }), '***')).toEqual({
      reply: 'Filled id:pw (16 characters) (2 matches; picked the only interactive one (textfield))',
      flow: [['fill', 'id:pw = ***']],
    });
    const masked = 'masked field already held 20 characters and clear is not set — typing APPENDS; pass clear: true to replace';
    expect(both('id:pw', fact({ typed: 16, readBack: landed, maskedAppend: { held: 20 } }), '***')).toEqual({
      reply: `Filled id:pw (16 characters)\n⚠ ${masked}`,
      flow: [
        ['⚠ fill', `id:pw: ${masked}`],
        ['fill', 'id:pw = ***'],
      ],
    });
  });

  // docs/bugs/2026-10-08-ios-fill-unverified-reports-filled-and-cleared.md:
  // the reply printed the REQUESTED clear and passed an unreadable read-back.
  it('typed, not verified: "Typed … into" in the reply, a ⚠ fill line in the flow, the same reasons on both', () => {
    expect(both('id:pw', fact({ typed: 6, readBack: { kind: 'no-value' }, clear: seen(0) }), '***')).toEqual({
      reply:
        'Typed 6 characters into id:pw — NOT verified: the matched node exposes no value (role textfield); ' +
        'clear sent no delete — the node gave no length to delete',
      flow: [
        [
          '⚠ fill',
          'id:pw = *** — NOT verified: the matched node exposes no value (role textfield); clear sent no delete — the node gave no length to delete',
        ],
      ],
    });
    expect(both('text:"IBAN*"', fact({ typed: 22, role: 'text', readBack: { kind: 'no-value' }, clear: 'unmeasured' })).reply).toBe(
      'Typed 22 characters into text:"IBAN*" — NOT verified: the matched node exposes no value (role text); ' +
        "clear sent no delete — a role text node's length is not the field's",
    );
    expect(both('id:title', fact({ typed: 1, role: 'text', readBack: { kind: 'not-taken' } }), 'a')).toEqual({
      reply: "Typed 1 character into id:title — NOT verified: the matched node's value does not show the typed text (role text) — it is not the field",
      flow: [['⚠ fill', "id:title = a — NOT verified: the matched node's value does not show the typed text (role text) — it is not the field"]],
    });
    expect(both('id:bic', fact({ typed: 1, role: 'scrollable', readBack: { kind: 'no-value' } })).reply).toBe(
      'Typed 1 character into id:bic — NOT verified: the matched node exposes no value (role scrollable)',
    );
  });

  it('a field the read-back could not find again is said as not found — the clause of a clear seen to end empty stays in characters when text was typed', () => {
    expect(both('role:textfield value:"XX12345"', fact({ typed: 22, readBack: { kind: 'lost', why: 'screen-changed' }, clear: seen(7) }), 'DE89370400440532013000')).toEqual({
      reply:
        'Typed 22 characters into role:textfield value:"XX12345" (cleared 7 characters first) — ' +
        'NOT verified: the field could not be found again (the screen changed while typing)',
      flow: [
        [
          '⚠ fill',
          'role:textfield value:"XX12345" = DE89370400440532013000 (cleared 7 characters first) — ' +
            'NOT verified: the field could not be found again (the screen changed while typing)',
        ],
      ],
    });
    expect(both('role:textfield value:"XX"', fact({ typed: 3, readBack: { kind: 'lost', why: 'unmatched' } })).reply).toBe(
      'Typed 3 characters into role:textfield value:"XX" — NOT verified: the field could not be found again (the selector no longer matches it)',
    );
  });

  // A104: 5 of 7 deletes landed, the field was lost, the typing followed — nobody saw the clear end empty.
  it('a clear nobody saw end empty is said in the deletes it sent on both media when the fill is not verified, and not at all when it is', () => {
    expect(both('role:textfield value:"XX12345"', fact({ typed: 4, readBack: { kind: 'lost', why: 'unmatched' }, clear: unseen(7, lostEnd) }), 'DE89')).toEqual({
      reply: 'Typed 4 characters into role:textfield value:"XX12345" (7 deletes sent) — NOT verified: the field could not be found again (the selector no longer matches it)',
      flow: [['⚠ fill', 'role:textfield value:"XX12345" = DE89 (7 deletes sent) — NOT verified: the field could not be found again (the selector no longer matches it)']],
    });
    expect(both('id:last_name', fact({ typed: 5, readBack: landed, clear: unseen(10, { kind: 'unchanged', shows: 9 }) }), 'Probe')).toEqual({
      reply: 'Filled id:last_name (5 characters)',
      flow: [['fill', 'id:last_name = Probe']],
    });
  });

  // df8a91a: a clear alone
  // whose read after the delete lost the field — deletes on BOTH media.
  it('a clear alone: "Cleared … (N deletes sent)" in the reply and `=  (N deletes sent)` on the line; verified keeps "Filled" and characters', () => {
    expect(both('role:textfield value:"XX12345"', fact({ typed: 0, readBack: { kind: 'lost', why: 'unmatched' }, clear: unseen(7, lostEnd) }))).toEqual({
      reply:
        'Cleared role:textfield value:"XX12345" (7 deletes sent) — ' +
        'NOT verified: the field could not be found again (the selector no longer matches it)',
      flow: [['⚠ fill', 'role:textfield value:"XX12345" =  (7 deletes sent) — NOT verified: the field could not be found again (the selector no longer matches it)']],
    });
    expect(both('role:textfield value:"X"', fact({ typed: 0, readBack: { kind: 'lost', why: 'unmatched' }, clear: unseen(1, lostEnd) })).reply).toBe(
      'Cleared role:textfield value:"X" (1 delete sent) — NOT verified: the field could not be found again (the selector no longer matches it)',
    );
    expect(both('id:amount', fact({ typed: 0, readBack: { kind: 'nothing-typed' }, clear: seen(4) }))).toEqual({
      reply: 'Filled id:amount (0 characters, cleared 4 characters first)',
      flow: [['fill', 'id:amount =  (cleared 4 characters first)']],
    });
  });

  // docs/bugs/2026-10-09-android-clear-reads-edittext-hint-as-content.md: a
  // clear alone that stopped on deletes that changed nothing — the field was
  // never seen empty.
  it('a clear alone whose deletes changed nothing: "Cleared … (N deletes sent)" and the hint-or-deaf-field reason, on both media', () => {
    const tail =
      'NOT verified: the field still shows 15 characters that the deletes did not change — its hint or placeholder (shown while empty), or a field that ignores deletes';
    expect(both('id:open_search_view_edit_text', fact({ typed: 0, readBack: { kind: 'nothing-typed' }, clear: unseen(15, { kind: 'unchanged', shows: 15 }) }))).toEqual({
      reply: `Cleared id:open_search_view_edit_text (15 deletes sent) — ${tail}`,
      flow: [['⚠ fill', `id:open_search_view_edit_text =  (15 deletes sent) — ${tail}`]],
    });
  });

  it('focused: nothing typed, no delete sent, not verified — never "Cleared", never "Typed 0 characters"', () => {
    // Unguarded, a clear ALONE on a label would read "Filled … (0 characters)".
    expect(both('text:"IBAN*"', fact({ typed: 0, role: 'text', readBack: { kind: 'nothing-typed' }, clear: 'unmeasured' }))).toEqual({
      reply: 'Focused text:"IBAN*" — NOT verified: clear sent no delete — a role text node\'s length is not the field\'s',
      flow: [['⚠ fill', 'text:"IBAN*" =  — NOT verified: clear sent no delete — a role text node\'s length is not the field\'s']],
    });
    // Not produced by fillField (a lost clear has deleted).
    expect(both('id:x', fact({ typed: 0, readBack: { kind: 'lost', why: 'unmatched' }, clear: unseen(0, lostEnd) })).reply).toBe(
      'Focused id:x — NOT verified: the field could not be found again (the selector no longer matches it)',
    );
    // Not produced by fillField either (no clear: an empty value is `nothing-typed`, verified).
    expect(both('id:x', fact({ typed: 0, readBack: { kind: 'lost', why: 'unmatched' } })).reply).toBe(
      'Focused id:x — NOT verified: the field could not be found again (the selector no longer matches it)',
    );
  });

  it('the not-an-input finding is its own ⚠ line on both media, naming the input', () => {
    const finding =
      'the matched node is role text, not a textfield — typing goes wherever the focus tap left the focus; ' +
      'the input overlapping it is textfield id:"TextFieldWithComponentStyle" at 26,343 350x56 — ' +
      'select the input itself (role:textfield with its id:, or its current value: when inputs share an id)';
    const input = { identifier: 'TextFieldWithComponentStyle', rect: { x: 26, y: 343, width: 350, height: 56 }, overlaps: true };
    expect(both('text:"IBAN*"', fact({ typed: 22, role: 'text', readBack: { kind: 'no-value' }, notInput: { input } }), 'DE89370400440532013000')).toEqual({
      reply: `Typed 22 characters into text:"IBAN*" — NOT verified: the matched node exposes no value (role text)\n⚠ ${finding}`,
      flow: [
        ['⚠ fill', `text:"IBAN*": ${finding}`],
        ['⚠ fill', 'text:"IBAN*" = DE89370400440532013000 — NOT verified: the matched node exposes no value (role text)'],
      ],
    });
    expect(both('text:"Hi"', fact({ typed: 2, role: 'text', readBack: { kind: 'no-value' }, notInput: { input: 'none' } })).reply).toBe(
      'Typed 2 characters into text:"Hi" — NOT verified: the matched node exposes no value (role text)\n' +
        '⚠ the matched node is role text, not a textfield — typing goes wherever the focus tap left the focus; no textfield is on the screen',
    );
    const unread =
      'the matched node is role text, not a textfield — nothing was deleted, and the focus is wherever the tap left it; the screen could not be read again to name the input';
    expect(both('text:"Hi"', fact({ typed: 0, role: 'text', readBack: { kind: 'nothing-typed' }, notInput: { input: 'unread' } }))).toEqual({
      reply: `Filled text:"Hi" (0 characters)\n⚠ ${unread}`,
      flow: [
        ['⚠ fill', `text:"Hi": ${unread}`],
        ['fill', 'text:"Hi" = '],
      ],
    });
  });
});

/**
 * Every row of the three sentence tables, byte for byte — the wording of
 * the MCP reply and the flow line alike (their layout is pinned
 * above). Built from literal verdicts: the tables are total over
 * the codes, so each code is one case.
 */
describe('wordingOf — every sentence', () => {
  const verdict = (v: Partial<FillVerdict>): FillVerdict => ({ did: 'typed', typed: 3, reasons: [], caveats: [], ...v });
  const unverified = (...reasons: Reason[]) => wordingOf(verdict({ reasons })).unverified;

  it('the reasons, joined in order under one `NOT verified:`; none is undefined', () => {
    expect(unverified()).toBeUndefined();
    expect(unverified({ code: 'no-value', role: 'textfield' })).toBe('NOT verified: the matched node exposes no value (role textfield)');
    expect(unverified({ code: 'not-taken', role: 'text' })).toBe(
      "NOT verified: the matched node's value does not show the typed text (role text) — it is not the field",
    );
    expect(unverified({ code: 'lost', why: 'unmatched' })).toBe('NOT verified: the field could not be found again (the selector no longer matches it)');
    expect(unverified({ code: 'lost', why: 'screen-changed' })).toBe('NOT verified: the field could not be found again (the screen changed while typing)');
    expect(unverified({ code: 'no-value', role: 'text' }, { code: 'clear-unmeasured', role: 'text' })).toBe(
      "NOT verified: the matched node exposes no value (role text); clear sent no delete — a role text node's length is not the field's",
    );
    expect(unverified({ code: 'no-value', role: 'textfield' }, { code: 'clear-no-length' })).toBe(
      'NOT verified: the matched node exposes no value (role textfield); clear sent no delete — the node gave no length to delete',
    );
    expect(unverified({ code: 'lost', why: 'unmatched' }, { code: 'clear-unchanged', shows: 1 })).toBe(
      'NOT verified: the field could not be found again (the selector no longer matches it); ' +
        'the field still shows 1 character that the deletes did not change — its hint or placeholder (shown while empty), or a field that ignores deletes',
    );
  });

  it('what was sent, and the typed length — singular for one', () => {
    expect(wordingOf(verdict({ sent: { what: 'characters', n: 7 } })).sent).toBe('cleared 7 characters first');
    expect(wordingOf(verdict({ sent: { what: 'characters', n: 1 } })).sent).toBe('cleared 1 character first');
    expect(wordingOf(verdict({ sent: { what: 'deletes', n: 7 } })).sent).toBe('7 deletes sent');
    expect(wordingOf(verdict({ sent: { what: 'deletes', n: 1 } })).sent).toBe('1 delete sent');
    expect(wordingOf(verdict({})).sent).toBeUndefined();
    expect([0, 1, 2].map((typed) => wordingOf(verdict({ typed })).typed)).toEqual(['0 characters', '1 character', '2 characters']);
    expect([0, 1, 2].map(charactersText)).toEqual(['0 characters', '1 character', '2 characters']);
  });

  it('the caveats: the three not-an-input inputs, typed or not, and the masked append', () => {
    const notInput = (input: Extract<Caveat, { code: 'not-input' }>['input'], typed = true) => caveatText({ code: 'not-input', role: 'text', typed, input });
    expect(notInput({ identifier: 'TextFieldWithComponentStyle', rect: { x: 26, y: 343, width: 350, height: 56 }, overlaps: true })).toBe(
      'the matched node is role text, not a textfield — typing goes wherever the focus tap left the focus; ' +
        'the input overlapping it is textfield id:"TextFieldWithComponentStyle" at 26,343 350x56 — ' +
        'select the input itself (role:textfield with its id:, or its current value: when inputs share an id)',
    );
    expect(notInput({ identifier: null, rect: { x: 0, y: 20, width: 100, height: 10 }, overlaps: false })).toBe(
      'the matched node is role text, not a textfield — typing goes wherever the focus tap left the focus; ' +
        'the nearest input is textfield at 0,20 100x10 — select the input itself (role:textfield with its id:, or its current value: when inputs share an id)',
    );
    expect(notInput('none')).toBe('the matched node is role text, not a textfield — typing goes wherever the focus tap left the focus; no textfield is on the screen');
    expect(notInput('unread', false)).toBe(
      'the matched node is role text, not a textfield — nothing was deleted, and the focus is wherever the tap left it; the screen could not be read again to name the input',
    );
    expect(caveatText({ code: 'masked-append', held: 20 })).toBe(
      'masked field already held 20 characters and clear is not set — typing APPENDS; pass clear: true to replace',
    );
    expect(caveatText({ code: 'masked-append', held: 1 })).toBe('masked field already held 1 character and clear is not set — typing APPENDS; pass clear: true to replace');
    expect(wordingOf(verdict({ caveats: [{ code: 'not-input', role: 'text', typed: true, input: 'none' }, { code: 'masked-append', held: 2 }] })).caveats).toEqual([
      notInput('none'),
      'masked field already held 2 characters and clear is not set — typing APPENDS; pass clear: true to replace',
    ]);
  });
});

/**
 * The errors fillField throws, worded here. Every row takes lengths and
 * counts only; the end-to-end shapes through a fake device are
 * fill.test.ts's.
 */
describe('fillFailureText — every error a fill throws', () => {
  const mismatch = (differs: Extract<FillFailure, { code: 'mismatch' }>['differs'], typed = 5, shows = 5) =>
    fillFailureText({ code: 'mismatch', typed, shows, differs });

  it('the device that went away, and the deletes that kept landing short — the wording they always had', () => {
    expect(fillFailureText({ code: 'reread-failed', target: 'id:"amount_input"', cause: 'adb: device offline' })).toBe(
      'fill: could not re-read id:"amount_input" after focusing it — adb: device offline. The field was tapped and may hold partial text; ' +
        'check the device is still online (adb devices / xcrun simctl list), then retry with clear: true so the field is reset',
    );
    expect(fillFailureText({ code: 'clear-twice', left: 1, rounds: 2 })).toBe('fill: field still shows 1 character after clearing twice');
    expect(fillFailureText({ code: 'clear-twice', left: 4, rounds: 2 })).toBe('fill: field still shows 4 characters after clearing twice');
    expect(fillFailureText({ code: 'clear-twice', left: 9, rounds: 3 })).toBe('fill: field still shows 9 characters after clearing 3 times');
  });

  it('a mismatch after retypes says what was sent again, in the order sent — a run of tails, the clear\'s retry', () => {
    const f = (extra: Partial<Extract<FillFailure, { code: 'mismatch' }>>) =>
      fillFailureText({ code: 'mismatch', typed: 9, shows: 5, differs: { kind: 'length' }, ...extra });
    expect(f({ again: [{ kind: 'tail', length: 6 }, { kind: 'tail', length: 3 }] })).toBe(
      'fill: typed 9 characters (the last 6 characters typed again after the field dropped them, then the last 3 characters) but the field shows 5 (content withheld from this error)',
    );
    expect(f({ again: [{ kind: 'whole', wiped: true }, { kind: 'tail', length: 2 }] })).toBe(
      'fill: typed 9 characters (after one wipe and retype; the last 2 characters typed again after the field dropped them) but the field shows 5 (content withheld from this error)',
    );
    expect(f({ again: [{ kind: 'tail', length: 4 }, { kind: 'whole', wiped: true }] })).toBe(
      'fill: typed 9 characters (the last 4 characters typed again after the field dropped them; after one wipe and retype) but the field shows 5 (content withheld from this error)',
    );
  });

  it('a mismatch whose typing left the field names the input that changed, never its value, and says nothing was typed again', () => {
    expect(
      fillFailureText({ code: 'mismatch', typed: 4, shows: 1, differs: { kind: 'length' }, elsewhere: { role: 'textfield', identifier: 'otp2', rect: { x: 100, y: 200, width: 40, height: 40 } } }),
    ).toBe(
      'fill: typed 4 characters but the field shows 1 (content withheld from this error); the typing left the field: textfield id:"otp2" (100,200 40x40) changed while it typed (the focus moved), so nothing was typed again',
    );
  });

  it('a mismatch: the two lengths, then what differs — masked, case, same length, or the lengths alone', () => {
    expect(mismatch({ kind: 'masked' }, 6, 5)).toBe('fill: typed 6 characters but the field shows 5 (masked field — compared by length)');
    expect(mismatch({ kind: 'masked', held: 0 }, 6, 5)).toBe('fill: typed 6 characters but the field shows 5 (masked field — compared by length; it held 0 after focus)');
    expect(mismatch({ kind: 'case', positions: 1 })).toBe(
      'fill: typed 5 characters but the field shows 5 — the typed text is there but for letter case, 1 character differing: ' +
        'the app transformed the input (auto-capitalisation?); content withheld from this error',
    );
    expect(mismatch({ kind: 'case', positions: 2 })).toMatch(/for letter case, 2 characters differing:/);
    expect(mismatch({ kind: 'same-length', positions: 1 })).toBe(
      'fill: typed 5 characters but the field shows 5 — as many characters as were typed, 1 differing: ' +
        'the app transformed the input (autocorrect, smart punctuation, a mask?); content withheld from this error',
    );
    expect(mismatch({ kind: 'unchanged' }, 5, 4)).toBe('fill: typed 5 characters but the field shows 4 — the field did not change: the typing did not reach it, or the field refused it (content withheld from this error)');
    expect(mismatch({ kind: 'length' }, 1, 4)).toBe('fill: typed 1 character but the field shows 4 (content withheld from this error)');
  });

  // D28: iOS React Native's rf2 held `1 234 567,` for `1234567,89` and was told "the app transformed the input".
  it('a mismatch on a reformatted prefix says the tail dropped, not that the input was transformed', () => {
    expect(fillFailureText({ code: 'mismatch', typed: 10, shows: 10, differs: { kind: 'dropped-tail', landed: 8, dropped: 2, grouped: true }, again: [{ kind: 'whole', wiped: true }] })).toBe(
      'fill: typed 10 characters (after one wipe and retype) but the field shows 10 — the first 8 typed characters are there, grouped by the field ' +
        '(separators of its own added), the last 2 did not land: dropped, or refused by the field (a length cap, a character it does not take) — ' +
        'not a transformed input; content withheld from this error',
    );
    expect(mismatch({ kind: 'dropped-tail', landed: 1, dropped: 1, grouped: true }, 2, 2)).toMatch(/the first 1 typed character is there, .* the last 1 did not land/);
    // D28: nothing added, only a typed space shown as another space — never "grouped".
    expect(mismatch({ kind: 'dropped-tail', landed: 4, dropped: 5, grouped: false }, 9, 4)).toBe(
      'fill: typed 9 characters but the field shows 4 — the first 4 typed characters are there, its spaces shown as another kind of space, ' +
        'the last 5 did not land: dropped, or refused by the field (a length cap, a character it does not take) — not a transformed input; content withheld from this error',
    );
  });

  // D64: a dropped tail that is a whole landing too (fill-landing.ts#wholeLandingToo: `11 ` for
  // `11` after `1`) was typed nothing again; the reply says the other reading and its remedy
  it('a dropped tail that is a whole landing too adds the select-all reading and `clear: true`', () => {
    expect(mismatch({ kind: 'dropped-tail', landed: 1, dropped: 1, grouped: true, wholeToo: true }, 2, 3)).toBe(
      'fill: typed 2 characters but the field shows 3 — the first 1 typed character is there, grouped by the field (separators of its own added), ' +
        'the last 1 did not land: dropped, or refused by the field (a length cap, a character it does not take) — ' +
        'or the field replaced its text (select-all): fill with `clear: true` — not a transformed input; content withheld from this error',
    );
  });

  // D64: the same for a plain length (an exact prefix: `-5-` for `-5` after `-5`, `xaa` for `aa` after `xa`)
  it('a length that is a whole landing too says the field may have replaced its text, and `clear: true`', () => {
    expect(mismatch({ kind: 'length', wholeToo: true }, 2, 3)).toBe(
      'fill: typed 2 characters but the field shows 3 — the field may have replaced its text (select-all): fill with `clear: true` (content withheld from this error)',
    );
    expect(mismatch({ kind: 'length' }, 2, 3)).toBe('fill: typed 2 characters but the field shows 3 (content withheld from this error)');
  });

  // D79: D71's refusal of the value itself read "typed 2 characters but the field shows 2" — equal counts read as a
  // match. It says the count an append would have shown instead, the field's own count left out (it is the typed one).
  it('a length that is the value itself says what an append would show, never two equal counts', () => {
    expect(mismatch({ kind: 'length', wholeToo: true, equal: { why: 'value-itself', appendWouldShow: 3 } }, 2, 2)).toBe(
      'fill: typed 2 characters but the field shows only the typed text, where an append would show 3 — ' +
        'the field may have replaced its text (select-all): fill with `clear: true` (content withheld from this error)',
    );
    // without the hedge (keys proven typed elsewhere: fill-landing.ts#withoutWholeToo keeps the count)
    expect(mismatch({ kind: 'length', equal: { why: 'value-itself', appendWouldShow: 6 } }, 4, 4)).toBe(
      'fill: typed 4 characters but the field shows only the typed text, where an append would show 6 (content withheld from this error)',
    );
  });

  // D79: the rest of the class — a `length` whose field count is the typed one
  it('a length of as many characters as typed says how many are the typing, or that some are bullets', () => {
    expect(mismatch({ kind: 'length', equal: { why: 'padded', typedPart: 1 } }, 2, 2)).toBe('fill: typed 2 characters but the field shows 2, only 1 of them past its earlier text (content withheld from this error)');
    expect(mismatch({ kind: 'length', equal: { why: 'placeholder' } }, 7, 7)).toBe(
      'fill: typed 7 characters but the field shows 7, exactly its placeholder: empty, or the typing turned into that text — the tree cannot tell which (content withheld from this error)',
    );
    expect(mismatch({ kind: 'length', equal: { why: 'partly-masked' } }, 6, 6)).toBe(
      'fill: typed 6 characters but the field shows 6, some of them bullets: the typing cannot be compared with them (content withheld from this error)',
    );
    expect(mismatch({ kind: 'length', wholeToo: true, equal: { why: 'padded', typedPart: 1 } }, 2, 2)).toBe(
      'fill: typed 2 characters but the field shows 2, only 1 of them past its earlier text — the field may have replaced its text (select-all): fill with `clear: true` (content withheld from this error)',
    );
  });

  // D64: keys proven typed elsewhere are no select-all — fill-type.ts takes the hedge off first
  // (fill-landing.ts#withoutWholeToo; pinned there, in fill-type.test.ts, and in bytes in fill.test.ts); here, the clause
  it('a typing that left the field says where it went, after what the Difference says', () => {
    const elsewhere = { role: 'textfield', identifier: 'o', rect: { x: 0, y: 40, width: 100, height: 20 } };
    const LEFT = '; the typing left the field: textfield id:"o" (0,40 100x20) changed while it typed (the focus moved), so nothing was typed again';
    expect(fillFailureText({ code: 'mismatch', typed: 2, shows: 2, differs: { kind: 'length' }, elsewhere })).toBe(
      `fill: typed 2 characters but the field shows 2 (content withheld from this error)${LEFT}`,
    );
    expect(fillFailureText({ code: 'mismatch', typed: 2, shows: 3, differs: { kind: 'dropped-tail', landed: 1, dropped: 1, grouped: true }, elsewhere })).toBe(
      'fill: typed 2 characters but the field shows 3 — the first 1 typed character is there, grouped by the field (separators of its own added), ' +
        'the last 1 did not land: dropped, or refused by the field (a length cap, a character it does not take) — not a transformed input; ' +
        `content withheld from this error${LEFT}`,
    );
  });

  // D53: every typed character in order, with separators ADR 0034's rules refuse as grouping — the check, the remedy.
  it('a mismatch on a separated reading names the check and the remedy, counts only', () => {
    const SEPARATED =
      "that the fill does not take for the field's grouping (a decimal point or a sign, mixed or trailing marks, groups of one, a word split by autocorrect): " +
      'check the field holds the value you meant — a cents mask shows a typed 1234 as 12.34 — and if it does, type the value as the field shows it; ' +
      'content withheld from this error';
    expect(fillFailureText({ code: 'mismatch', typed: 4, shows: 5, differs: { kind: 'separated', added: 1 }, again: [{ kind: 'whole', wiped: true }] })).toBe(
      'fill: typed 4 characters (after one wipe and retype) but the field shows 5 — every typed character is there, in order, ' +
        `with 1 separator added (spaces or . , - /) ${SEPARATED}`,
    );
    expect(mismatch({ kind: 'separated', added: 3 }, 13, 16)).toBe(
      `fill: typed 13 characters but the field shows 16 — every typed character is there, in order, with 3 separators added (spaces or . , - /) ${SEPARATED}`,
    );
  });

  it('the separated sentence lists SEPARATORS as they are: the spaces, then every other mark', () => {
    const marks = [...SEPARATORS].filter((c) => !/\s/u.test(c));
    expect([...SEPARATORS].filter((c) => /\s/u.test(c))).toEqual([' ', '\u00A0', '\u202F']);
    expect(mismatch({ kind: 'separated', added: 1 })).toContain(`(spaces or ${marks.join(' ')})`);
  });

  it('a mismatch after the clear-fill\'s one retry says so — a wipe and a retype, or a retype alone when the field held nothing ("typed 3 but shows 4" would read as the first typing)', () => {
    expect(fillFailureText({ code: 'mismatch', typed: 3, shows: 4, differs: { kind: 'length' }, again: [{ kind: 'whole', wiped: true }] })).toBe(
      'fill: typed 3 characters (after one wipe and retype) but the field shows 4 (content withheld from this error)',
    );
    expect(fillFailureText({ code: 'mismatch', typed: 3, shows: 0, differs: { kind: 'unchanged' }, again: [{ kind: 'whole', wiped: false }] })).toMatch(
      /^fill: typed 3 characters \(after typing it once more\) but the field shows 0 — the field did not change/,
    );
  });

  it('a mismatch on a node that is not an input names the input in the caveat\'s own words', () => {
    const input = { identifier: 'name', rect: { x: 0, y: 20, width: 100, height: 10 }, overlaps: false };
    expect(fillFailureText({ code: 'mismatch', typed: 3, shows: 4, differs: { kind: 'length' }, notInput: { role: 'text', input } })).toBe(
      `fill: typed 3 characters but the field shows 4 (content withheld from this error); ${caveatText({ code: 'not-input', role: 'text', typed: true, input })}`,
    );
  });
});
