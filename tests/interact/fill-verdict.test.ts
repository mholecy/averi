import { describe, expect, it } from 'vitest';
import type { ClearFacts, FillResult } from '../../src/interact/fill-facts.js';
import { judgeFill, type FillVerdict } from '../../src/interact/fill-verdict.js';

/**
 * The judgement is asserted as CODES — `did`, `sent`, `reasons`, `caveats`
 * — never as wording: a wording change touches the sentence tables' block
 * in fill-text.test.ts and nothing else. Every fact shape the old reply
 * tests built by hand is judged here, including the two fillField never
 * produces (marked), because the invariants must hold over the whole
 * FillResult type, not only the shapes measured today.
 */
const fact = (f: Partial<FillResult> & Pick<FillResult, 'readBack' | 'typed'>): FillResult => ({ role: 'textfield', ...f });
const landed = { kind: 'landed' } as const;
const nothingTyped = { kind: 'nothing-typed' } as const;
/** A clear seen to end empty (fill-facts.ts#ClearFacts): `cleared` the characters it held, `deletes` all it sent. */
const seen = (cleared: number, deletes = cleared, end: ClearFacts['end'] = { kind: 'empty' }): ClearFacts => ({ cleared, deletes, end });
/** A clear nothing saw end empty: no characters, `deletes` all it sent. */
const unseen = (deletes: number, end: ClearFacts['end']): ClearFacts => ({ cleared: 0, deletes, end });
const lostEnd = { kind: 'lost', why: 'unmatched' } as const;
const stuck = { kind: 'unchanged', shows: 9 } as const;

describe('judgeFill — what the facts mean', () => {
  it('a reformatted read-back (D18) is filled, the reformat carried for the words', () => {
    expect(judgeFill(fact({ typed: 12, readBack: landed, reformatted: { added: 2, respaced: 0 } }))).toEqual({
      did: 'filled',
      typed: 12,
      reasons: [],
      caveats: [],
      reformatted: { added: 2, respaced: 0 },
    });
  });

  it('a reformat that added `.` or `,` (a thousands mark or a decimal point?) is filled with a caveat, not the aside', () => {
    expect(judgeFill(fact({ typed: 4, readBack: landed, reformatted: { added: 1, respaced: 0, point: '.' } }))).toEqual({
      did: 'filled',
      typed: 4,
      reasons: [],
      caveats: [{ code: 'reformatted-point', reformat: { added: 1, respaced: 0, point: '.' } }],
    });
  });

  it('a dropped tail typed again (ADR 0023) is carried as `retyped`; none typed again is no `retyped`', () => {
    expect(judgeFill(fact({ typed: 12, readBack: landed, retyped: [3] }))).toEqual({ did: 'filled', typed: 12, reasons: [], caveats: [], retyped: [3] });
    expect(judgeFill(fact({ typed: 12, readBack: landed, retyped: [] })).retyped).toBeUndefined();
    expect(judgeFill(fact({ typed: 12, readBack: landed })).retyped).toBeUndefined();
  });

  it('a landed read-back is filled, with or without a clear that deleted something', () => {
    expect(judgeFill(fact({ typed: 4, readBack: landed }))).toEqual({ did: 'filled', typed: 4, reasons: [], caveats: [] });
    expect(judgeFill(fact({ typed: 4, readBack: landed, clear: seen(7) }))).toMatchObject({ did: 'filled', sent: { what: 'characters', n: 7 }, reasons: [] });
  });

  it('a clear that sent no delete has no `sent`: an empty field (0) says nothing, and neither does an unmeasured node that landed', () => {
    expect(judgeFill(fact({ typed: 4, readBack: landed, clear: seen(0) }))).toEqual({ did: 'filled', typed: 4, reasons: [], caveats: [] });
    expect(judgeFill(fact({ typed: 4, role: 'other', readBack: landed, clear: 'unmeasured' }))).toEqual({ did: 'filled', typed: 4, reasons: [], caveats: [] });
  });

  it('a read-back with nothing to compare is typed, never filled — and the clear reason follows the read-back reason', () => {
    expect(judgeFill(fact({ typed: 6, readBack: { kind: 'no-value' }, clear: seen(0) }))).toEqual({
      did: 'typed',
      typed: 6,
      reasons: [{ code: 'no-value', role: 'textfield' }, { code: 'clear-no-length' }],
      caveats: [],
    });
    expect(judgeFill(fact({ typed: 22, role: 'text', readBack: { kind: 'no-value' }, clear: 'unmeasured' })).reasons).toEqual([
      { code: 'no-value', role: 'text' },
      { code: 'clear-unmeasured', role: 'text' },
    ]);
    expect(judgeFill(fact({ typed: 1, role: 'text', readBack: { kind: 'not-taken' } }))).toMatchObject({
      did: 'typed',
      reasons: [{ code: 'not-taken', role: 'text' }],
    });
  });

  it('clear-no-length only on a no-value read-back: a lost field that held nothing is not blamed for giving no length', () => {
    expect(judgeFill(fact({ typed: 3, readBack: { kind: 'lost', why: 'unmatched' }, clear: seen(0) })).reasons).toEqual([{ code: 'lost', why: 'unmatched' }]);
  });

  it('a lost read-back carries its why; with something typed, a clear seen to end empty is still counted in characters', () => {
    expect(judgeFill(fact({ typed: 22, readBack: { kind: 'lost', why: 'screen-changed' }, clear: seen(7) }))).toEqual({
      did: 'typed',
      typed: 22,
      sent: { what: 'characters', n: 7 },
      reasons: [{ code: 'lost', why: 'screen-changed' }],
      caveats: [],
    });
  });

  it('a clear ALONE: verified keeps `filled` and characters; lost after a delete is `cleared` in deletes; no delete is `focused`', () => {
    expect(judgeFill(fact({ typed: 0, readBack: nothingTyped, clear: seen(4) }))).toMatchObject({ did: 'filled', sent: { what: 'characters', n: 4 } });
    expect(judgeFill(fact({ typed: 0, readBack: { kind: 'lost', why: 'unmatched' }, clear: unseen(7, lostEnd) }))).toMatchObject({
      did: 'cleared',
      sent: { what: 'deletes', n: 7 },
      reasons: [{ code: 'lost', why: 'unmatched' }],
    });
    expect(judgeFill(fact({ typed: 0, role: 'text', readBack: nothingTyped, clear: 'unmeasured' }))).toEqual({
      did: 'focused',
      typed: 0,
      reasons: [{ code: 'clear-unmeasured', role: 'text' }],
      caveats: [],
    });
    // Not produced by fillField (a lost clear has deleted), judged all the same.
    expect(judgeFill(fact({ typed: 0, readBack: { kind: 'lost', why: 'unmatched' }, clear: unseen(0, lostEnd) }))).toMatchObject({ did: 'focused', reasons: [{ code: 'lost' }] });
  });

  // An unverified fill with nothing typed and NO clear asked: fillField
  // cannot produce it — without clear an empty value is always
  // `nothing-typed`, which is verified — and a fill that typed nothing is not
  // "typed" whatever the facts: it is `focused`.
  it('nothing typed, no clear, unverified (not produced by fillField) is focused, never typed', () => {
    expect(judgeFill(fact({ typed: 0, readBack: { kind: 'lost', why: 'unmatched' } }))).toMatchObject({ did: 'focused' });
    expect(judgeFill(fact({ typed: 0, readBack: { kind: 'no-value' } }))).toMatchObject({ did: 'focused', reasons: [{ code: 'no-value' }] });
  });

  it('D64b-3: text around the value unread is a caveat on a Filled, with the two lengths, and no reason; without it, none', () => {
    expect(judgeFill(fact({ typed: 3, readBack: landed, focusUnread: { shows: 5 } }))).toMatchObject({
      did: 'filled',
      reasons: [],
      caveats: [{ code: 'focus-unread', shows: 5, typed: 3 }],
    });
    expect(judgeFill(fact({ typed: 3, readBack: landed })).caveats).toEqual([]);
  });

  it('caveats: the not-an-input finding first (typed or not), then the masked-append warning; the note rides along', () => {
    const input = { identifier: 'TextFieldWithComponentStyle', rect: { x: 26, y: 343, width: 350, height: 56 }, overlaps: true };
    expect(judgeFill(fact({ typed: 22, role: 'text', readBack: { kind: 'no-value' }, notInput: { input } })).caveats).toEqual([
      { code: 'not-input', role: 'text', typed: true, input },
    ]);
    expect(judgeFill(fact({ typed: 0, role: 'text', readBack: nothingTyped, notInput: { input: 'unread' } }))).toMatchObject({
      did: 'filled',
      caveats: [{ code: 'not-input', role: 'text', typed: false, input: 'unread' }],
    });
    expect(judgeFill(fact({ typed: 16, readBack: landed, maskedAppend: { held: 20 }, note: 'a note' }))).toMatchObject({
      did: 'filled',
      caveats: [{ code: 'masked-append', held: 20 }],
      note: 'a note',
    });
    // Both at once (a node of another role that showed bullets after focus): the order is fixed.
    expect(
      judgeFill(fact({ typed: 1, role: 'text', readBack: { kind: 'not-taken' }, notInput: { input: 'none' }, maskedAppend: { held: 2 } })).caveats.map((c) => c.code),
    ).toEqual(['not-input', 'masked-append']);
  });

  // docs/bugs/2026-10-09-android-clear-reads-edittext-hint-as-content.md: the
  // clear stopped on deletes that changed nothing — a hint, or a deaf field.
  it('clear-unchanged: a reason only when the read-back did not land; an unverified clear is said in deletes, a clear alone `cleared`', () => {
    // The first round was the unchanged one: nothing seen deleted (cleared 0), 9 deletes sent.
    expect(judgeFill(fact({ typed: 0, readBack: nothingTyped, clear: unseen(9, stuck) }))).toEqual({
      did: 'cleared',
      typed: 0,
      sent: { what: 'deletes', n: 9 },
      reasons: [{ code: 'clear-unchanged', shows: 9 }],
      caveats: [],
    });
    // With a value whose exact read-back landed, the field shows the value: verified — and nothing saw the clear end
    // empty, so no characters are claimed, and a verified fill says no deletes either.
    expect(judgeFill(fact({ typed: 5, readBack: landed, clear: unseen(9, stuck) }))).toEqual({ did: 'filled', typed: 5, reasons: [], caveats: [] });
    // A clear alone over several rounds counts every delete sent, not the first round's.
    expect(judgeFill(fact({ typed: 0, readBack: nothingTyped, clear: unseen(14, stuck) })).sent).toEqual({ what: 'deletes', n: 14 });
    // An unchanged clear on a no-value read-back is not "gave no length": it gave one, and deleted it.
    expect(judgeFill(fact({ typed: 5, readBack: { kind: 'no-value' }, clear: unseen(9, stuck) })).reasons.map((r) => r.code)).toEqual(['no-value', 'clear-unchanged']);
    // After the read-back's own reason, as the other clear reasons.
    expect(judgeFill(fact({ typed: 5, readBack: { kind: 'lost', why: 'unmatched' }, clear: unseen(9, stuck) })).reasons).toEqual([
      { code: 'lost', why: 'unmatched' },
      { code: 'clear-unchanged', shows: 9 },
    ]);
  });

  // A104: a clear nothing saw end empty (lost, unchanged after more rounds, into a placeholder it started with) claims
  // no characters (`cleared` 0); what it did is its deletes, all rounds (ClearFacts `deletes`), whatever follows it.
  it('a clear nothing saw end empty is never said as characters cleared: in deletes when the fill is not verified, not at all when the read-back verified it', () => {
    const lost = { kind: 'lost', why: 'unmatched' } as const;
    // 5 of 7 deletes landed and the field was lost: "cleared 7 characters first" would claim what nobody saw.
    expect(judgeFill(fact({ typed: 4, readBack: lost, clear: unseen(9, lostEnd) }))).toEqual({
      did: 'typed',
      typed: 4,
      sent: { what: 'deletes', n: 9 },
      reasons: [{ code: 'lost', why: 'unmatched' }],
      caveats: [],
    });
    // The exact read-back landed: verified, and the success path stays quiet — no characters claimed, no deletes aside.
    expect(judgeFill(fact({ typed: 5, readBack: landed, clear: unseen(10, stuck) }))).toEqual({
      did: 'filled',
      typed: 5,
      reasons: [],
      caveats: [],
    });
    // Deletes went out: a no-value read-back is not "the clear sent no delete".
    expect(judgeFill(fact({ typed: 4, readBack: { kind: 'no-value' }, clear: unseen(7, lostEnd) })).reasons).toEqual([{ code: 'no-value', role: 'textfield' }]);
    // Seen empty: the characters it held, not the deletes of every round.
    expect(judgeFill(fact({ typed: 4, readBack: landed, clear: seen(4, 6) })).sent).toEqual({ what: 'characters', n: 4 });
    expect(judgeFill(fact({ typed: 0, readBack: nothingTyped, clear: seen(4, 6) })).sent).toEqual({ what: 'characters', n: 4 });
  });

  // What `sent` says, case by case — expected values, not the formula
  // (a loop that restated judgeFill's own rule would prove nothing).
  it('sent: characters seen deleted of a fill that typed or was verified; every delete sent of an unverified fill whose clear nobody saw end empty; nothing else', () => {
    const lost = { kind: 'lost', why: 'unmatched' } as const;
    const rows: [Partial<FillResult> & Pick<FillResult, 'readBack' | 'typed'>, FillVerdict['sent']][] = [
      [{ typed: 4, readBack: landed }, undefined],
      [{ typed: 4, readBack: landed, clear: seen(0) }, undefined],
      [{ typed: 4, readBack: landed, clear: seen(3) }, { what: 'characters', n: 3 }],
      [{ typed: 4, readBack: landed, clear: seen(3, 5) }, { what: 'characters', n: 3 }],
      [{ typed: 4, readBack: landed, clear: unseen(12, stuck) }, undefined],
      [{ typed: 4, readBack: lost, clear: seen(3, 3) }, { what: 'characters', n: 3 }],
      [{ typed: 4, readBack: lost, clear: unseen(12, stuck) }, { what: 'deletes', n: 12 }],
      [{ typed: 4, readBack: lost, clear: unseen(9, lostEnd) }, { what: 'deletes', n: 9 }],
      [{ typed: 4, readBack: landed, clear: unseen(10, { kind: 'empty', placeholder: 'prefix' }) }, undefined],
      [{ typed: 0, readBack: nothingTyped, clear: seen(3) }, { what: 'characters', n: 3 }],
      [{ typed: 0, readBack: lost, clear: seen(3) }, { what: 'deletes', n: 3 }],
      [{ typed: 0, readBack: lost, clear: unseen(7, lostEnd) }, { what: 'deletes', n: 7 }],
      [{ typed: 0, readBack: nothingTyped, clear: unseen(12, stuck) }, { what: 'deletes', n: 12 }],
      [{ typed: 0, readBack: { kind: 'placeholder' }, clear: seen(0) }, undefined],
      [{ typed: 0, readBack: { kind: 'placeholder' }, clear: seen(10) }, { what: 'deletes', n: 10 }],
      [{ typed: 0, readBack: nothingTyped, clear: 'unmeasured' }, undefined],
    ];
    for (const [f, sent] of rows) expect([f, judgeFill(fact(f)).sent]).toEqual([f, sent]);
  });

  // A clear alone that ended on its named placeholder without seeing the
  // field empty. fill.ts reports the fact (ClearFacts `end` `empty` with its
  // `placeholder`); the judgement is here.
  it('a clear ended on the placeholder: `shown` and `prefix` make a clear alone NOT verified (placeholder); `other`, or anything typed, does not', () => {
    const rows: [Partial<FillResult> & Pick<FillResult, 'readBack' | 'typed'>, Pick<FillVerdict, 'did' | 'sent' | 'reasons'>][] = [
      // C: the field read its placeholder before any delete — nothing sent.
      [{ typed: 0, readBack: nothingTyped, clear: unseen(0, { kind: 'empty', placeholder: 'shown' }) }, { did: 'focused', sent: undefined, reasons: [{ code: 'placeholder' }] }],
      // K: the deletes went into `Companyabc` and left `Company`.
      [{ typed: 0, readBack: nothingTyped, clear: unseen(10, { kind: 'empty', placeholder: 'prefix' }) }, { did: 'cleared', sent: { what: 'deletes', n: 10 }, reasons: [{ code: 'placeholder' }] }],
      // Deleted INTO the placeholder from `Zed`: seen empty.
      [{ typed: 0, readBack: nothingTyped, clear: seen(3, 3, { kind: 'empty', placeholder: 'other' }) }, { did: 'filled', sent: { what: 'characters', n: 3 }, reasons: [] }],
      // With a value the exact read-back decides, whatever the clear ended on — verified, and quiet about a clear nobody saw end empty.
      [{ typed: 4, readBack: landed, clear: unseen(10, { kind: 'empty', placeholder: 'prefix' }) }, { did: 'filled', sent: undefined, reasons: [] }],
      [{ typed: 0, readBack: { kind: 'lost', why: 'unmatched' }, clear: unseen(0, { kind: 'empty', placeholder: 'shown' }) }, { did: 'focused', sent: undefined, reasons: [{ code: 'lost', why: 'unmatched' }] }],
    ];
    for (const [f, v] of rows) expect([f, judgeFill(fact(f))]).toMatchObject([f, v]);
  });

  it('the invariants hold over every read-back, clear and length combination', () => {
    const readBacks: FillResult['readBack'][] = [landed, { kind: 'no-value' }, { kind: 'not-taken' }, { kind: 'lost', why: 'unmatched' }, nothingTyped, { kind: 'placeholder' }];
    const ends: ClearFacts['end'][] = [
      { kind: 'empty' },
      { kind: 'empty', placeholder: 'shown' },
      { kind: 'empty', placeholder: 'prefix' },
      { kind: 'empty', placeholder: 'other' },
      stuck,
      lostEnd,
    ];
    const clears: FillResult['clear'][] = [undefined, 'unmeasured', ...[0, 3].flatMap((cleared) => [0, 3, 12].flatMap((deletes) => ends.map((end) => ({ cleared, deletes, end }))))];
    for (const readBack of readBacks)
      for (const clear of clears)
        for (const typed of [0, 1, 5]) {
          const v = judgeFill(fact({ typed, readBack, clear }));
          const facts = clear === 'unmeasured' ? undefined : clear;
          expect(v.did === 'filled').toBe(v.reasons.length === 0);
          if (v.did !== 'filled') expect(v.did === 'typed').toBe(typed > 0);
          if (v.did !== 'filled' && typed === 0) expect(v.did === 'cleared').toBe(v.sent !== undefined);
          // Characters only of a clear seen to end empty (`cleared` > 0) that a typing followed or a read-back verified.
          if (v.sent?.what === 'characters') expect([(facts?.cleared ?? 0) > 0, typed > 0 || v.did === 'filled']).toEqual([true, true]);
          if (v.did === 'cleared') expect(v.sent?.what).toBe('deletes');
          // Nobody saw it end empty (`cleared` 0) and deletes went out: said in deletes when not verified, not at all when verified.
          if (facts?.cleared === 0 && facts.deletes > 0) expect(v.sent).toEqual(v.did === 'filled' ? undefined : { what: 'deletes', n: facts.deletes });
          // Deletes are said only of an unverified fill.
          if (v.sent?.what === 'deletes') expect(v.did).not.toBe('filled');
          if (readBack.kind === 'landed') expect(v.reasons).toEqual([]);
          expect(v.reasons.filter((r) => r.code.startsWith('clear-')).length).toBeLessThanOrEqual(1);
          if (facts?.end.kind === 'unchanged' && readBack.kind !== 'landed') expect(v.reasons.at(-1)).toEqual({ code: 'clear-unchanged', shows: 9 });
        }
  });
});
