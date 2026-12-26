import { describe, expect, it, vi } from 'vitest';
import type { UiNode } from '../../src/adapters/types.js';
import type { FieldRead } from '../../src/interact/fill-facts.js';
import { MAX_TAIL_RETYPES, retypesTail, typeAndConfirm, type FieldIo, type TypingIntent } from '../../src/interact/fill-type.js';
import { node } from '../helpers/fake.js';

const { sleeps } = vi.hoisted(() => ({ sleeps: [] as number[] }));
vi.mock('../../src/util/sleep.js', () => ({
  sleep: async (ms: number) => {
    sleeps.push(ms);
  },
}));

const shows = (value: string | null): FieldRead => ({ node: node({ role: 'textfield', identifier: 'f', rect: { x: 0, y: 0, width: 100, height: 20 }, value }) });

function scripted(opts: { keep?: number[]; elsewhere?: (text: string) => string | null; grows?: boolean; moves?: boolean; otherHeld?: string; format?: (text: string) => string; unnamed?: string; prefilled?: string } = {}) {
  const keeps = [...(opts.keep ?? [])];
  const field = node({ role: 'textfield', identifier: 'f', rect: { x: 0, y: 0, width: 100, height: 20 }, value: opts.prefilled ?? null });
  const other = node({ role: 'textfield', identifier: 'o', rect: { x: 0, y: 40, width: 100, height: 20 }, value: opts.otherHeld ?? null });
  const tree = node({ role: 'container', rect: { x: 0, y: 0, width: 400, height: 800 }, children: [field, other] });
  const typed: string[] = [];
  const dropped: number[] = [];
  let pending = '';
  const snapshot = (): UiNode => structuredClone(tree);
  let last: UiNode | undefined = snapshot();
  const io: FieldIo = {
    type: async (text) => {
      typed.push(text);
      const keep = keeps.shift() ?? text.length;
      if (opts.grows) pending += text;
      else field.value = (field.value ?? '') + text.slice(0, keep);
      if (opts.format) field.value = opts.format(field.value ?? '');
      if (opts.elsewhere) other.value = opts.elsewhere(text);
      if (opts.moves) other.rect = { ...other.rect, y: other.rect.y + 10 };
    },
    wipe: async (count) => {
      field.value = (field.value ?? '').slice(0, Math.max(0, (field.value ?? '').length - count)) || null;
    },
    read: async () => {
      if (opts.grows && pending.length > 1) {
        field.value = (field.value ?? '') + pending[0];
        pending = pending.slice(1);
      }
      last = snapshot();
      return shows(field.value || (opts.unnamed ?? ''));
    },
    screen: () => last,
    reportDroppedTail: () => dropped.push(typed.length),
  };
  const intent: TypingIntent = {
    value: 'Jan Novak',
    clear: false,
    isInput: true,
    resolvedValue: null,
    before: null,
    placeholder: undefined,
    held: 0,
    pollMs: 1,
    field,
    delivery: 'on-return',
  };
  return { io, intent, typed, field, dropped };
}

describe('typeAndConfirm — type, confirm, and send again only what the field provably dropped', () => {
  it('D64b-3: the answer\'s focusUnread is handed on with the landing, and only then', async () => {
    const around = scripted({ prefilled: '+421 ' });
    expect(await typeAndConfirm(around.io, { ...around.intent, value: '421', before: '', held: 'unread', delivery: 'may-arrive-late' })).toEqual({
      kind: 'landed',
      observed: '+421 421',
      again: [],
      focusUnread: { shows: 8 },
    });
    const exact = scripted();
    expect(await typeAndConfirm(exact.io, { ...exact.intent, held: 'unread', delivery: 'may-arrive-late' })).toEqual({ kind: 'landed', observed: 'Jan Novak', again: [] });
  });

  it('a landed typing sends nothing again', async () => {
    const { io, intent, typed, dropped } = scripted();
    expect(await typeAndConfirm(io, intent)).toEqual({ kind: 'landed', observed: 'Jan Novak', again: [] });
    expect(typed).toEqual(['Jan Novak']);
    expect(dropped).toEqual([]);
  });

  it('a dropped tail is typed again, and every retype is in `again`, in order', async () => {
    const { io, intent, typed, dropped } = scripted({ keep: [3, 3] });
    expect(await typeAndConfirm(io, intent)).toEqual({
      kind: 'landed',
      observed: 'Jan Novak',
      again: [
        { kind: 'tail', length: 6 },
        { kind: 'tail', length: 3 },
      ],
    });
    expect(typed).toEqual(['Jan Novak', ' Novak', 'vak']);
    expect(dropped).toEqual([3]);
  });

  it('a capped field (its retype moves nothing) is not reported as a drop', async () => {
    const { io, intent, typed, dropped } = scripted({ keep: [5, 0] });
    expect((await typeAndConfirm(io, intent)).kind).toBe('missed');
    expect(typed).toEqual(['Jan Novak', 'ovak']);
    expect(dropped).toEqual([]);
  });

  it('a tail retype that moved the field but never landed it whole is not reported either', async () => {
    const { io, intent, dropped } = scripted({ keep: [3, 3, 0] });
    expect((await typeAndConfirm(io, intent)).kind).toBe('missed');
    expect(dropped).toEqual([]);
  });

  it(`at most ${MAX_TAIL_RETYPES} tails; then, with clear, the one wipe and retype — still in the order sent`, async () => {
    const { io, intent, typed } = scripted({ keep: [3, 1, 1, 2] });
    const out = await typeAndConfirm(io, { ...intent, clear: true });
    expect(out).toEqual({
      kind: 'missed',
      observed: 'Ja',
      differs: { kind: 'length' },
      again: [
        { kind: 'tail', length: 6 },
        { kind: 'tail', length: 5 },
        { kind: 'whole', wiped: true },
      ],
    });
    expect(typed).toEqual(['Jan Novak', ' Novak', 'Novak', 'Jan Novak']);
  });

  it('a reading still growing at the end of the poll is not typed into again', async () => {
    const { io, intent, typed } = scripted({ grows: true });
    const out = await typeAndConfirm(io, intent);
    expect(out.kind).toBe('missed');
    expect(typed).toEqual(['Jan Novak']);
  });

  it('another input that changed while typing stops every send-again, and is named', async () => {
    const { io, intent, typed } = scripted({ keep: [3], elsewhere: (t) => t.slice(3) });
    expect(await typeAndConfirm(io, { ...intent, clear: true })).toEqual({
      kind: 'missed',
      observed: 'Jan',
      again: [],
      differs: { kind: 'length' },
      elsewhere: { role: 'textfield', identifier: 'o', rect: { x: 0, y: 40, width: 100, height: 20 } },
    });
    expect(typed).toEqual(['Jan Novak']);
  });

  it('a sibling the app replaced or recomputed proves nothing: no tail, and the clear\'s wipe and retype still runs', async () => {
    const recomputed = scripted({ keep: [3], elsewhere: () => 'EUR 18' });
    expect(await typeAndConfirm(recomputed.io, recomputed.intent)).toEqual({ kind: 'missed', observed: 'Jan', again: [], differs: { kind: 'length' } });
    expect(recomputed.typed).toEqual(['Jan Novak']);
    const cleared = scripted({ keep: [3], elsewhere: () => 'EUR 18' });
    expect(await typeAndConfirm(cleared.io, { ...cleared.intent, clear: true })).toEqual({
      kind: 'landed',
      observed: 'Jan Novak',
      again: [{ kind: 'whole', wiped: true }],
    });
  });

  it('only an APPENDED part of the missing text is proof: a sibling shortened to such a part, or one that gained it after other text, is not', async () => {
    const shrunk = scripted({ keep: [3], otherHeld: 'Novak!', elsewhere: () => 'Nov' });
    expect((await typeAndConfirm(shrunk.io, { ...shrunk.intent, clear: true })).kind).toBe('landed');
    const appended = scripted({ keep: [3], otherHeld: 'x', elsewhere: () => 'x Nov' });
    expect(await typeAndConfirm(appended.io, { ...appended.intent, clear: true })).toMatchObject({ kind: 'missed', again: [], elsewhere: { identifier: 'o' } });
  });

  it('an input of then that the read-back cannot find again (moved, gone) proves nothing: no tail typed again', async () => {
    const { io, intent, typed } = scripted({ keep: [3], moves: true });
    expect(await typeAndConfirm(io, intent)).toEqual({ kind: 'missed', observed: 'Jan', again: [], differs: { kind: 'length' } });
    expect(typed).toEqual(['Jan Novak']);
  });

  it('nothing read before typing proves nothing: no tail typed again', async () => {
    const { io, intent, typed } = scripted({ keep: [3] });
    let reads = 0;
    const blind: FieldIo = { ...io, screen: () => (reads++ === 0 ? undefined : io.screen()) };
    expect((await typeAndConfirm(blind, intent)).kind).toBe('missed');
    expect(typed).toEqual(['Jan Novak']);
  });

  it('an adapter whose keys may arrive late gets no tail typed again', async () => {
    const { io, intent, typed } = scripted({ keep: [3] });
    expect((await typeAndConfirm(io, { ...intent, delivery: 'may-arrive-late' })).kind).toBe('missed');
    expect(typed).toEqual(['Jan Novak']);
  });

  const group4 = (t: string) => (t.replace(/ /g, '').match(/.{1,4}/g) ?? []).join(' ');

  it('a field that groups the typing in fours lands, said reformatted — nothing typed again, with clear or without', async () => {
    for (const clear of [false, true]) {
      const { io, intent, typed } = scripted({ format: group4 });
      expect(await typeAndConfirm(io, { ...intent, value: 'SK3112000000', clear })).toEqual({
        kind: 'landed',
        observed: 'SK31 1200 0000',
        again: [],
        reformatted: { added: 2, respaced: 0 },
      });
      expect(typed).toEqual(['SK3112000000']);
    }
  });

  it('without clear the field\'s earlier text comes first: the reformat is of it and the typing appended', async () => {
    const { io, intent, field } = scripted({ format: group4 });
    field.value = 'SK31 12';
    expect(await typeAndConfirm(io, { ...intent, value: '000000', before: 'SK31 12' })).toMatchObject({ kind: 'landed', observed: 'SK31 1200 0000', reformatted: { added: 1 } });
  });

  it('a grouping field that dropped the tail gets the tail alone, reported, and lands reformatted — with clear or without', async () => {
    for (const clear of [false, true]) {
      const { io, intent, typed, dropped } = scripted({ format: group4, keep: [11] });
      expect(await typeAndConfirm(io, { ...intent, value: 'SK3112000000', clear })).toEqual({
        kind: 'landed',
        observed: 'SK31 1200 0000',
        again: [{ kind: 'tail', length: 1 }],
        reformatted: { added: 2, respaced: 0 },
      });
      expect(typed).toEqual(['SK3112000000', '0']);
      expect(dropped).toEqual([2]);
    }
  });

  it('a grouping field whose unnamed placeholder vanished lands reformatted without clear — and its dropped tail is typed again', async () => {
    const PH = 'SK00 0000 0000 \u2026';
    const landed = scripted({ format: group4, unnamed: PH });
    expect(await typeAndConfirm(landed.io, { ...landed.intent, value: 'SK3112000000', before: PH })).toEqual({
      kind: 'landed',
      observed: 'SK31 1200 0000',
      again: [],
      reformatted: { added: 2, respaced: 0 },
    });
    expect(landed.typed).toEqual(['SK3112000000']);
    const dropping = scripted({ format: group4, unnamed: PH, keep: [9] });
    expect(await typeAndConfirm(dropping.io, { ...dropping.intent, value: 'SK3112000000', before: PH })).toEqual({
      kind: 'landed',
      observed: 'SK31 1200 0000',
      again: [{ kind: 'tail', length: 3 }],
      reformatted: { added: 2, respaced: 0 },
    });
    expect(dropping.typed).toEqual(['SK3112000000', '000']);
    expect(dropping.dropped).toEqual([2]);
  });

  it('a reformatted prefix whose missing part another input gained: the typing left the field — nothing sent again', async () => {
    for (const clear of [false, true]) {
      const { io, intent, typed } = scripted({ format: group4, keep: [10], elsewhere: () => '00' });
      expect(await typeAndConfirm(io, { ...intent, value: 'SK3112000000', clear })).toMatchObject({ kind: 'missed', observed: 'SK31 1200 00', again: [], elsewhere: { identifier: 'o' } });
      expect(typed).toEqual(['SK3112000000']);
    }
  });

  const thousandsNbsp = (t: string) => {
    const [whole, ...fraction] = t.replace(/\u00A0/g, '').split(',');
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
    return fraction.length === 0 ? grouped : `${grouped},${fraction.join(',')}`;
  };

  it('an amount grouped by thousands that dropped `89` gets `89` typed again, nothing wiped', async () => {
    const { io, intent, typed, dropped } = scripted({ format: thousandsNbsp, keep: [8] });
    expect(await typeAndConfirm(io, { ...intent, value: '1234567,89', clear: true })).toEqual({
      kind: 'landed',
      observed: '1\u00A0234\u00A0567,89',
      again: [{ kind: 'tail', length: 2 }],
      reformatted: { added: 2, respaced: 0 },
    });
    expect(typed).toEqual(['1234567,89', '89']);
    expect(dropped).toEqual([2]);
  });

  it('a grouping field that keeps its prefix for good (capped): the tail once, then with clear the wipe and retype — missed, not reported', async () => {
    const capped = (t: string) => group4(t.replace(/ /g, '').slice(0, 11));
    const { io, intent, typed, dropped } = scripted({ format: capped });
    expect(await typeAndConfirm(io, { ...intent, value: 'SK3112000000', clear: true })).toEqual({
      kind: 'missed',
      observed: 'SK31 1200 000',
      differs: { kind: 'dropped-tail', landed: 11, dropped: 1, grouped: true },
      again: [
        { kind: 'tail', length: 1 },
        { kind: 'whole', wiped: true },
      ],
    });
    expect(typed).toEqual(['SK3112000000', '0', 'SK3112000000']);
    expect(dropped).toEqual([]);
  });

  it('a grouping field that changed a character is no prefix: no tail, with clear wiped and typed again once', async () => {
    const swapped = (t: string) => group4(t.replace(/ /g, '').replace('SK31', 'SK13'));
    const { io, intent, typed } = scripted({ format: swapped });
    expect(await typeAndConfirm(io, { ...intent, value: 'SK3112000000', clear: true })).toEqual({
      kind: 'missed',
      observed: 'SK13 1200 0000',
      again: [{ kind: 'whole', wiped: true }],
      differs: { kind: 'length' },
    });
    expect(typed).toEqual(['SK3112000000', 'SK3112000000']);
  });

  const IBAN = 'SK3112000000';
  const eager4 = (atEnd = false) => (t: string) => {
    const plain = t.replace(/ /g, '');
    const groups = plain.match(/.{1,4}/g) ?? [];
    const marked = (k: number) => k < groups.length - 1 || (groups[k].length === 4 && (atEnd || plain.length < IBAN.length));
    return groups.map((g, k) => (marked(k) ? `${g} ` : g)).join('');
  };

  it('an eager field that dropped the tail after its mark (iOS): the tail alone, reported, landed — with clear or without', async () => {
    for (const clear of [false, true]) {
      const { io, intent, typed, dropped } = scripted({ format: eager4(), keep: [8] });
      expect(await typeAndConfirm(io, { ...intent, value: IBAN, clear })).toEqual({
        kind: 'landed',
        observed: 'SK31 1200 0000',
        again: [{ kind: 'tail', length: 4 }],
        reformatted: { added: 2, respaced: 0 },
      });
      expect(typed).toEqual([IBAN, '0000']);
      expect(dropped).toEqual([2]);
    }
  });

  it('an eager field that keeps its prefix for good (capped): the tail once, then missed as a dropped tail — not reported', async () => {
    const capped = (t: string) => eager4()(t.replace(/ /g, '').slice(0, 8));
    const { io, intent, typed, dropped } = scripted({ format: capped });
    expect(await typeAndConfirm(io, { ...intent, value: IBAN })).toEqual({
      kind: 'missed',
      observed: 'SK31 1200 ',
      differs: { kind: 'dropped-tail', landed: 8, dropped: 4, grouped: true },
      again: [{ kind: 'tail', length: 4 }],
    });
    expect(typed).toEqual([IBAN, '0000']);
    expect(dropped).toEqual([]);
  });

  it('an eager field that adds its mark at the end too: the tail once, then missed as separated — no loop', async () => {
    const { io, intent, typed, dropped } = scripted({ format: eager4(true), keep: [8] });
    expect(await typeAndConfirm(io, { ...intent, value: IBAN })).toEqual({
      kind: 'missed',
      observed: 'SK31 1200 0000 ',
      differs: { kind: 'separated', added: 3 },
      again: [{ kind: 'tail', length: 4 }],
    });
    expect(typed).toEqual([IBAN, '0000']);
    expect(dropped).toEqual([]);
  });

  it('on Android an eager field\'s dropped tail is named, never typed; a sibling that gained part of it stops the clear', async () => {
    const plain = scripted({ format: eager4(), keep: [8] });
    expect(await typeAndConfirm(plain.io, { ...plain.intent, value: IBAN, delivery: 'may-arrive-late' })).toEqual({
      kind: 'missed',
      observed: 'SK31 1200 ',
      differs: { kind: 'dropped-tail', landed: 8, dropped: 4, grouped: true },
      again: [],
    });
    expect(plain.typed).toEqual([IBAN]);
    const moved = scripted({ format: eager4(), keep: [8], elsewhere: () => '00' });
    expect(await typeAndConfirm(moved.io, { ...moved.intent, value: IBAN, clear: true, delivery: 'may-arrive-late' })).toMatchObject({
      kind: 'missed',
      again: [],
      elsewhere: { identifier: 'o' },
    });
    expect(moved.typed).toEqual(['SK3112000000']);
  });

  it('a non-input that ends on its own resolved text after the wipe and retype has not landed', async () => {
    const { io, intent, field } = scripted();
    field.value = 'X';
    expect(await typeAndConfirm(io, { ...intent, value: 'SK31', isInput: false, resolvedValue: 'SK31', clear: true })).toMatchObject({
      kind: 'missed',
      observed: 'SK31',
      again: [{ kind: 'whole', wiped: true }],
    });
  });

  it('a non-input proves it took the text only by showing it exactly: no reformat there', async () => {
    const { io, intent } = scripted({ format: group4 });
    expect((await typeAndConfirm(io, { ...intent, value: 'SK3112000000', isInput: false })).kind).toBe('not-taken');
  });
});

describe('typeAndConfirm — the arms after a retry', () => {
  function byRounds(rounds: string[][], siblingAfter: (string | null)[] = []) {
    const typed: string[] = [];
    const sibling = (): UiNode =>
      node({ role: 'textfield', identifier: 'o', rect: { x: 0, y: 40, width: 100, height: 20 }, value: typed.length === 0 ? null : (siblingAfter[typed.length - 1] ?? null) });
    let reads = 0;
    let dropped = 0;
    const field = node({ role: 'textfield', identifier: 'f', rect: { x: 0, y: 0, width: 100, height: 20 }, value: null });
    const io: FieldIo = {
      type: async (text) => {
        typed.push(text);
        reads = 0;
      },
      wipe: async () => undefined,
      read: async () => {
        const round = rounds[Math.min(typed.length - 1, rounds.length - 1)];
        return shows(round[Math.min(reads++, round.length - 1)]);
      },
      screen: () => node({ role: 'container', rect: { x: 0, y: 0, width: 400, height: 800 }, children: [field, sibling()] }),
      reportDroppedTail: () => {
        dropped++;
      },
    };
    const intent: TypingIntent = { value: 'abcd', clear: false, isInput: true, resolvedValue: null, before: null, placeholder: undefined, held: 0, pollMs: 1, field, delivery: 'on-return' };
    return { io, intent, typed, reported: () => dropped };
  }

  it('said-plain after a tail typed again keeps what was sent, and reports no drop', async () => {
    const { io, intent, typed, reported } = byRounds([['ab'], ['•••••••']]);
    expect(await typeAndConfirm(io, { ...intent, held: 'unread' })).toEqual({
      kind: 'missed',
      observed: '•••••••',
      again: [{ kind: 'tail', length: 2 }],
      differs: { kind: 'masked-said-plain' },
    });
    expect(typed).toEqual(['abcd', 'cd']);
    expect(reported()).toBe(0);
  });

  it('a first tail on a reading unchanged by the whole retype is still typed: no tail was sent to have moved nothing', async () => {
    const { io, intent, typed, reported } = byRounds([['a', 'a', 'a', 'a', 'ab'], ['ab'], ['abcd']]);
    expect(await typeAndConfirm(io, { ...intent, clear: true })).toEqual({
      kind: 'landed',
      observed: 'abcd',
      again: [
        { kind: 'whole', wiped: true },
        { kind: 'tail', length: 2 },
      ],
    });
    expect(typed).toEqual(['abcd', 'abcd', 'cd']);
    expect(reported()).toBe(1);
  });

  it('a non-input not-taken after the whole retype, a sibling gaining the missing part: missed, elsewhere', async () => {
    const { io, intent, typed } = byRounds([['xabcd'], ['ab']], [null, 'cd']);
    expect(await typeAndConfirm(io, { ...intent, clear: true, isInput: false, resolvedValue: 'Name' })).toEqual({
      kind: 'missed',
      observed: 'ab',
      again: [{ kind: 'whole', wiped: true }],
      differs: { kind: 'length' },
      elsewhere: { role: 'textfield', identifier: 'o', rect: { x: 0, y: 40, width: 100, height: 20 } },
    });
    expect(typed).toEqual(['abcd', 'abcd']);
  });

  it('a placeholder landing through a tail typed again reports the drop', async () => {
    const { io, intent, typed, reported } = byRounds([['Sea'], ['Search']]);
    expect(await typeAndConfirm(io, { ...intent, value: 'Search', placeholder: 'Search' })).toEqual({
      kind: 'landed',
      observed: 'Search',
      again: [{ kind: 'tail', length: 3 }],
      placeholder: true,
    });
    expect(typed).toEqual(['Search', 'rch']);
    expect(reported()).toBe(1);
  });
});

describe('retypesTail — ADR 0023\'s retype condition, asked by the typing and by fill.ts\'s re-read gate', () => {
  it('only an adapter whose typing has arrived when its call returns types a dropped tail again', () => {
    expect(retypesTail('on-return')).toBe(true);
    expect(retypesTail('may-arrive-late')).toBe(false);
  });
});

describe('typeAndConfirm — a reading unchanged since typing began is no landing (D63)', () => {
  function arriving(before: string, value: string, arrives: number | 'never') {
    let reads = 0;
    const typed: string[] = [];
    const wipes: number[] = [];
    const field = node({ role: 'textfield', identifier: 'f', rect: { x: 0, y: 0, width: 100, height: 20 }, value: before });
    const io: FieldIo = {
      type: async (text) => {
        typed.push(text);
      },
      wipe: async (count) => {
        wipes.push(count);
      },
      read: async () => {
        reads++;
        return shows(arrives !== 'never' && reads >= arrives ? before + value : before);
      },
      screen: () => undefined,
      reportDroppedTail: () => {},
    };
    const intent: TypingIntent = { value, clear: false, isInput: true, resolvedValue: null, before, placeholder: undefined, held: 0, pollMs: 1, field, delivery: 'may-arrive-late' };
    return { io, intent, typed, wipes, reads: () => reads };
  }

  it('keys that arrive on the second read land there, not on the first, unchanged reading', async () => {
    const late = arriving('Hello world', 'world', 2);
    expect(await typeAndConfirm(late.io, late.intent)).toEqual({ kind: 'landed', observed: 'Hello worldworld', again: [] });
    expect(late.reads()).toBe(2);
  });

  it('keys that never arrive: the whole poll, then missed as unchanged — nothing wiped or sent again', async () => {
    const lost = arriving('Hello world', 'world', 'never');
    sleeps.length = 0;
    expect(await typeAndConfirm(lost.io, { ...lost.intent, delivery: 'on-return', pollMs: 400 })).toEqual({ kind: 'missed', observed: 'Hello world', again: [], differs: { kind: 'unchanged' } });
    expect(lost.typed).toEqual(['world']);
    expect(lost.wipes).toEqual([]);
    expect(lost.reads()).toBe(5);
    expect(sleeps).toEqual([400, 400, 400, 400]);
  });

  it('a poll that lands pauses only between its reads: none after the landing read', async () => {
    const late = arriving('Hello world', 'world', 3);
    sleeps.length = 0;
    expect(await typeAndConfirm(late.io, { ...late.intent, delivery: 'on-return', pollMs: 400 })).toMatchObject({ kind: 'landed' });
    expect(late.reads()).toBe(3);
    expect(sleeps).toEqual([400, 400]);
  });

  it('with clear, the whole retype polls again: four pauses for each poll\'s five reads, none after either last read', async () => {
    const lost = arriving('Hello world', 'world', 'never');
    sleeps.length = 0;
    expect(await typeAndConfirm(lost.io, { ...lost.intent, delivery: 'on-return', clear: true, pollMs: 400 })).toMatchObject({ kind: 'missed', again: [{ kind: 'whole', wiped: true }] });
    expect(lost.reads()).toBe(10);
    expect(sleeps).toEqual([400, 400, 400, 400, 400, 400, 400, 400]);
  });

  it('keys that went into another input: missed as unchanged, and the other input is named', async () => {
    const { io, intent, typed } = scripted({ prefilled: 'Hello world', keep: [0], elsewhere: (t) => t });
    expect(await typeAndConfirm(io, { ...intent, value: 'world', before: 'Hello world' })).toEqual({
      kind: 'missed',
      observed: 'Hello world',
      again: [],
      differs: { kind: 'unchanged' },
      elsewhere: { role: 'textfield', identifier: 'o', rect: { x: 0, y: 40, width: 100, height: 20 } },
    });
    expect(typed).toEqual(['world']);
  });
});

describe('typeAndConfirm — an earlier text that holds the value is no landing for a typing that did not land past it (D64)', () => {
  const counted = (io: FieldIo) => {
    let reads = 0;
    const read = io.read;
    return { io: { ...io, read: async () => (reads++, read()) }, reads: () => reads };
  };

  it('on-return: an iOS React Native burst kept `he` of `hello` after `Note: hello` — the tail typed again, landed', async () => {
    const { io, intent, typed, dropped } = scripted({ prefilled: 'Note: hello', keep: [2] });
    expect(await typeAndConfirm(io, { ...intent, value: 'hello', before: 'Note: hello' })).toEqual({ kind: 'landed', observed: 'Note: hellohello', again: [{ kind: 'tail', length: 3 }] });
    expect(typed).toEqual(['hello', 'llo']);
    expect(dropped).toEqual([2]);
  });

  it('on-return: a 12-character cap kept `w` of `world` after `Hello world` — one tail retype that moved nothing, missed', async () => {
    const { io, intent, typed } = scripted({ prefilled: 'Hello world', keep: [1, 0] });
    expect(await typeAndConfirm(io, { ...intent, value: 'world', before: 'Hello world' })).toEqual({ kind: 'missed', observed: 'Hello worldw', again: [{ kind: 'tail', length: 4 }], differs: { kind: 'length' } });
    expect(typed).toEqual(['world', 'orld']);
  });

  it.each(['on-return', 'may-arrive-late'] as const)('%s: `w` landed and `orld` went into another input — missed, the other input named, nothing typed again', async (delivery) => {
    const { io, intent, typed } = scripted({ prefilled: 'Hello world', keep: [1], elsewhere: (t) => t.slice(1) });
    expect(await typeAndConfirm(io, { ...intent, value: 'world', before: 'Hello world', delivery })).toEqual({
      kind: 'missed',
      observed: 'Hello worldw',
      again: [],
      differs: { kind: 'length' },
      elsewhere: { role: 'textfield', identifier: 'o', rect: { x: 0, y: 40, width: 100, height: 20 } },
    });
    expect(typed).toEqual(['world']);
  });

  it('may-arrive-late: the lab date at its cap kept `1` of `12` after `31.12.202` — the whole poll, missed, nothing typed again', async () => {
    const s = scripted({ prefilled: '31.12.202', keep: [1] });
    const { io, reads } = counted(s.io);
    expect(await typeAndConfirm(io, { ...s.intent, value: '12', before: '31.12.202', delivery: 'may-arrive-late' })).toEqual({ kind: 'missed', observed: '31.12.2021', again: [], differs: { kind: 'length' } });
    expect(s.typed).toEqual(['12']);
    expect(reads()).toBe(5);
  });

  it('on-return: a reading that holds the value across the seam is not typed into again — missed', async () => {
    const { io, intent, typed } = scripted({ prefilled: '1', format: () => '11 ' });
    expect(await typeAndConfirm(io, { ...intent, value: '11', before: '1' })).toMatchObject({ kind: 'missed', differs: { kind: 'dropped-tail', wholeToo: true } });
    expect(typed).toEqual(['11']);
  });

  it.each(['on-return', 'may-arrive-late'] as const)('%s: `55` after `5`, the second key dropped — missed, a length that is a whole landing too, nothing typed again', async (delivery) => {
    const { io, intent, typed } = scripted({ prefilled: '5', keep: [1] });
    expect(await typeAndConfirm(io, { ...intent, value: '55', before: '5', delivery })).toEqual({ kind: 'missed', observed: '55', again: [], differs: { kind: 'length', wholeToo: true, equal: { why: 'value-itself', appendWouldShow: 3 } } });
    expect(typed).toEqual(['55']);
  });

  it.each(['on-return', 'may-arrive-late'] as const)('%s: `55` then `555` after `5` (a late key) — landed, nothing typed again', async (delivery) => {
    const s = scripted({ prefilled: '5', keep: [1] });
    let reads = 0;
    const io: FieldIo = { ...s.io, read: async () => (++reads === 2 && (s.field.value = '555'), s.io.read()) };
    expect(await typeAndConfirm(io, { ...s.intent, value: '55', before: '5', delivery })).toEqual({ kind: 'landed', observed: '555', again: [] });
    expect(s.typed).toEqual(['55']);
  });

  it.each([
    ['11 ', '11', '1', '1', { kind: 'dropped-tail', landed: 1, dropped: 1, grouped: true }],
    ['-5-', '-5', '-5', '5', { kind: 'length' }],
    ['55', '55', '5', '5', { kind: 'length', equal: { why: 'value-itself', appendWouldShow: 3 } }],
  ])('`%s` for `%s` after `%s`, a sibling gaining the missing `%s`: missed, elsewhere, no hedge', async (shown, value, before, gained, differs) => {
    const { io, intent, typed } = scripted({ prefilled: before, format: () => shown, elsewhere: () => gained });
    const missed = await typeAndConfirm(io, { ...intent, value, before });
    expect(missed).toEqual({ kind: 'missed', observed: shown, again: [], differs, elsewhere: { role: 'textfield', identifier: 'o', rect: { x: 0, y: 40, width: 100, height: 20 } } });
    expect(missed.kind === 'missed' && missed.differs).toStrictEqual(differs);
    expect(typed).toEqual([value]);
  });
});

describe('typeAndConfirm — the reading withheld, a wipe of nothing, and which nodes are other inputs (T9)', () => {
  const withScreen = (s: ReturnType<typeof scripted>, f: (tree: UiNode) => UiNode): FieldIo => ({
    ...s.io,
    screen: () => {
      const tree = s.io.screen();
      return tree === undefined ? undefined : f(tree);
    },
  });

  it('a field not found on two reads running is unread, said why (`lost`): two reads, nothing sent again', async () => {
    const s = scripted();
    let reads = 0;
    const io: FieldIo = { ...s.io, read: async () => (reads++, { lost: 'unmatched' }) };
    expect(await typeAndConfirm(io, { ...s.intent, clear: true })).toEqual({ kind: 'unread', lost: 'unmatched' });
    expect(reads).toBe(2);
    expect(s.typed).toEqual(['Jan Novak']);
  });

  it('a non-input that withholds its text on two reads running is unread, no `lost`: two reads, nothing sent again', async () => {
    const s = scripted();
    let reads = 0;
    const io: FieldIo = { ...s.io, read: async () => (reads++, shows(null)) };
    const out = await typeAndConfirm(io, { ...s.intent, clear: true, isInput: false });
    expect(out).toEqual({ kind: 'unread' });
    expect(out).not.toHaveProperty('lost');
    expect(reads).toBe(2);
    expect(s.typed).toEqual(['Jan Novak']);
  });

  it('A28: `lost` is the LAST read\'s — lost then withheld is no `lost`; withheld then lost is, with its why', async () => {
    const s = scripted();
    const twice = (first: FieldRead, second: FieldRead): FieldIo => {
      let reads = 0;
      return { ...s.io, read: async () => (reads++ === 0 ? first : second) };
    };
    const lostThenWithheld = await typeAndConfirm(twice({ lost: 'screen-changed' }, shows(null)), { ...s.intent, isInput: false });
    expect(lostThenWithheld).toEqual({ kind: 'unread' });
    expect(lostThenWithheld).not.toHaveProperty('lost');
    expect(await typeAndConfirm(twice(shows(null), { lost: 'screen-changed' }), { ...s.intent, isInput: false })).toEqual({ kind: 'unread', lost: 'screen-changed' });
  });

  it('an input whose value is null reads empty, not withheld: the poll goes on, missed as `shows 0`', async () => {
    const s = scripted();
    const io: FieldIo = { ...s.io, read: async () => shows(null) };
    expect(await typeAndConfirm(io, s.intent)).toMatchObject({ kind: 'missed', observed: '' });
  });

  it('a field not found on the first read is read again: found on the second with the value, it landed', async () => {
    const s = scripted();
    let reads = 0;
    const io: FieldIo = { ...s.io, read: async () => (++reads === 1 ? { lost: 'unmatched' } : s.io.read()) };
    expect(await typeAndConfirm(io, s.intent)).toEqual({ kind: 'landed', observed: 'Jan Novak', again: [] });
    expect(reads).toBe(2);
  });

  it('with clear, a field that shows only its placeholder gets no deletes: the whole retype, said not wiped', async () => {
    const s = scripted({ keep: [0], unnamed: 'Name' });
    const wipes: number[] = [];
    const io: FieldIo = { ...s.io, wipe: async (count) => (wipes.push(count), s.io.wipe(count)) };
    expect(await typeAndConfirm(io, { ...s.intent, clear: true, placeholder: 'Name' })).toEqual({
      kind: 'landed',
      observed: 'Jan Novak',
      again: [{ kind: 'whole', wiped: false }],
    });
    expect(wipes).toEqual([]);
    expect(s.typed).toEqual(['Jan Novak', 'Jan Novak']);
  });

  it('a read-back without a tree proves nothing: no tail typed again', async () => {
    const s = scripted({ keep: [3] });
    let screens = 0;
    const io: FieldIo = { ...s.io, screen: () => (screens++ === 0 ? s.io.screen() : undefined) };
    expect(await typeAndConfirm(io, s.intent)).toEqual({ kind: 'missed', observed: 'Jan', again: [], differs: { kind: 'length' } });
    expect(s.typed).toEqual(['Jan Novak']);
  });

  it('a sibling that gained text beside a reading that is no prefix proves nothing: no missing part to hold it to', async () => {
    const s = scripted({ keep: [3], format: (t) => t.toLowerCase(), elsewhere: () => 'x' });
    const out = await typeAndConfirm(s.io, s.intent);
    expect(out).toMatchObject({ kind: 'missed', observed: 'jan', again: [] });
    expect(out).not.toHaveProperty('elsewhere');
    expect(s.typed).toEqual(['Jan Novak']);
  });

  it('a non-input that echoes the typing (a live preview) is no other input: the dropped tail is still typed', async () => {
    const s = scripted({ keep: [3] });
    const io = withScreen(s, (tree) => {
      const echo = node({ role: 'text', identifier: 'preview', rect: { x: 0, y: 80, width: 100, height: 20 }, value: tree.children[0].value });
      return { ...tree, children: [...tree.children, echo] };
    });
    expect(await typeAndConfirm(io, s.intent)).toEqual({ kind: 'landed', observed: 'Jan Novak', again: [{ kind: 'tail', length: 6 }] });
    expect(s.typed).toEqual(['Jan Novak', ' Novak']);
  });

  it('an input laid over the field\'s own rect is told from it by its identifier: its gain of the missing part is proof', async () => {
    const s = scripted({ keep: [3], elsewhere: (t) => t.slice(3) });
    const fieldRect = { x: 0, y: 0, width: 100, height: 20 };
    const io = withScreen(s, (tree) => ({ ...tree, children: tree.children.map((c) => (c.identifier === 'o' ? { ...c, rect: fieldRect } : c)) }));
    expect(await typeAndConfirm(io, s.intent)).toEqual({
      kind: 'missed',
      observed: 'Jan',
      again: [],
      differs: { kind: 'length' },
      elsewhere: { role: 'textfield', identifier: 'o', rect: fieldRect },
    });
    expect(s.typed).toEqual(['Jan Novak']);
  });
});
