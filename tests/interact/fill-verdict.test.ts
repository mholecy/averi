import { describe, expect, it } from 'vitest';
import type { ClearFacts, FillResult } from '../../src/interact/fill-facts.js';
import { judgeFill, type FillVerdict, type Reason } from '../../src/interact/fill-verdict.js';

const fact = (f: Partial<FillResult> & Pick<FillResult, 'readBack' | 'typed'>): FillResult => ({ role: 'textfield', ...f });
const landed = { kind: 'landed' } as const;
const nothingTyped = { kind: 'nothing-typed' } as const;
const seen = (cleared: number, deletes = cleared, end: ClearFacts['end'] = { kind: 'empty' }): ClearFacts => ({ cleared, deletes, end });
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
    expect(judgeFill(fact({ typed: 22, role: 'text', readBack: { kind: 'no-value' }, clear: 'unmeasured' }))).toEqual({
      did: 'typed',
      typed: 22,
      reasons: [
        { code: 'no-value', role: 'text' },
        { code: 'clear-unmeasured', role: 'text' },
      ],
      caveats: [],
    });
    expect(judgeFill(fact({ typed: 1, role: 'text', readBack: { kind: 'not-taken' } }))).toMatchObject({
      did: 'typed',
      reasons: [{ code: 'not-taken', role: 'text' }],
    });
  });

  it('a clear that deleted nothing adds no reason of its own: a lost field that held nothing is not blamed — and no reason says the node gave no length', () => {
    expect(judgeFill(fact({ typed: 3, readBack: { kind: 'lost', why: 'unmatched' }, clear: seen(0) })).reasons).toEqual([{ code: 'lost', why: 'unmatched' }]);
    // Fails in `npm run lint`, not in vitest: the directive reads as unused if the reason comes back.
    // @ts-expect-error — no such reason: a measured clear never meets a `no-value` read-back.
    ({ code: 'clear-no-length' }) satisfies Reason;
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
    expect(judgeFill(fact({ typed: 0, readBack: { kind: 'lost', why: 'unmatched' }, clear: unseen(0, lostEnd) }))).toMatchObject({ did: 'focused', reasons: [{ code: 'lost' }] });
  });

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
    expect(
      judgeFill(fact({ typed: 1, role: 'text', readBack: { kind: 'not-taken' }, notInput: { input: 'none' }, maskedAppend: { held: 2 } })).caveats.map((c) => c.code),
    ).toEqual(['not-input', 'masked-append']);
  });

  it('clear-unchanged: a reason only when the read-back did not land; an unverified clear is said in deletes, a clear alone `cleared`', () => {
    expect(judgeFill(fact({ typed: 0, readBack: nothingTyped, clear: unseen(9, stuck) }))).toEqual({
      did: 'cleared',
      typed: 0,
      sent: { what: 'deletes', n: 9 },
      reasons: [{ code: 'clear-unchanged', shows: 9 }],
      caveats: [],
    });
    expect(judgeFill(fact({ typed: 5, readBack: landed, clear: unseen(9, stuck) }))).toEqual({ did: 'filled', typed: 5, reasons: [], caveats: [] });
    expect(judgeFill(fact({ typed: 0, readBack: nothingTyped, clear: unseen(14, stuck) })).sent).toEqual({ what: 'deletes', n: 14 });
    expect(judgeFill(fact({ typed: 5, readBack: { kind: 'lost', why: 'unmatched' }, clear: unseen(9, stuck) })).reasons).toEqual([
      { code: 'lost', why: 'unmatched' },
      { code: 'clear-unchanged', shows: 9 },
    ]);
  });

  it('a clear nothing saw end empty is never said as characters cleared: in deletes when the fill is not verified, not at all when the read-back verified it', () => {
    const lost = { kind: 'lost', why: 'unmatched' } as const;
    expect(judgeFill(fact({ typed: 4, readBack: lost, clear: unseen(9, lostEnd) }))).toEqual({
      did: 'typed',
      typed: 4,
      sent: { what: 'deletes', n: 9 },
      reasons: [{ code: 'lost', why: 'unmatched' }],
      caveats: [],
    });
    expect(judgeFill(fact({ typed: 5, readBack: landed, clear: unseen(10, stuck) }))).toEqual({
      did: 'filled',
      typed: 5,
      reasons: [],
      caveats: [],
    });
    expect(judgeFill(fact({ typed: 4, readBack: landed, clear: seen(4, 6) })).sent).toEqual({ what: 'characters', n: 4 });
    expect(judgeFill(fact({ typed: 0, readBack: nothingTyped, clear: seen(4, 6) })).sent).toEqual({ what: 'characters', n: 4 });
  });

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

  it('a clear ended on the placeholder: `shown` and `prefix` make a clear alone NOT verified (placeholder); `other`, or anything typed, does not', () => {
    const rows: [Partial<FillResult> & Pick<FillResult, 'readBack' | 'typed'>, Pick<FillVerdict, 'did' | 'sent' | 'reasons'>][] = [
      [{ typed: 0, readBack: nothingTyped, clear: unseen(0, { kind: 'empty', placeholder: 'shown' }) }, { did: 'focused', sent: undefined, reasons: [{ code: 'placeholder' }] }],
      [{ typed: 0, readBack: nothingTyped, clear: unseen(10, { kind: 'empty', placeholder: 'prefix' }) }, { did: 'cleared', sent: { what: 'deletes', n: 10 }, reasons: [{ code: 'placeholder' }] }],
      [{ typed: 0, readBack: nothingTyped, clear: seen(3, 3, { kind: 'empty', placeholder: 'other' }) }, { did: 'filled', sent: { what: 'characters', n: 3 }, reasons: [] }],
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
          if (v.sent?.what === 'characters') expect([(facts?.cleared ?? 0) > 0, typed > 0 || v.did === 'filled']).toEqual([true, true]);
          if (v.did === 'cleared') expect(v.sent?.what).toBe('deletes');
          if (facts?.cleared === 0 && facts.deletes > 0) expect(v.sent).toEqual(v.did === 'filled' ? undefined : { what: 'deletes', n: facts.deletes });
          if (v.sent?.what === 'deletes') expect(v.did).not.toBe('filled');
          if (readBack.kind === 'landed') expect(v.reasons).toEqual([]);
          expect(v.reasons.filter((r) => r.code.startsWith('clear-')).length).toBeLessThanOrEqual(1);
          if (facts?.end.kind === 'unchanged' && readBack.kind !== 'landed') expect(v.reasons.at(-1)).toEqual({ code: 'clear-unchanged', shows: 9 });
        }
  });
});
