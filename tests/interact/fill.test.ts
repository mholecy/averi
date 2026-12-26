import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import { PersistentReadError, type UiNode } from '../../src/adapters/types.js';
import { DEFAULT_FOCUS_DELAY_MS, DEFAULT_VALUE_POLL_MS, FillValueFailure, fillField } from '../../src/interact/fill.js';
import { readAdviceCarried } from '../../src/ui-tree/miss.js';
import type { ReadBack } from '../../src/interact/fill-facts.js';
import { judgeFill } from '../../src/interact/fill-verdict.js';
import { fillReply, fillStepText, wordingOf } from '../../src/interact/fill-text.js';
import { el, FakeAdapter, idbFloatingLabelFake, node, PERMISSIVE, resetLayout, screen } from '../helpers/fake.js';
import { WDA_TYPEABLE } from '../../src/adapters/ios-typing.js';
import { NO_EYES } from '../helpers/eyes.js';
import { parseDump } from '../helpers/android-dumps.js';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';

// Virtual time, so a fake read takes exactly 0 ms: on a real clock a tick inside a read shortens a pinned settle pause
// by 1 ms.
const { sleeps } = vi.hoisted(() => ({ sleeps: [] as number[] }));
vi.mock('../../src/util/sleep.js', () => ({
  sleep: async (ms: number) => {
    sleeps.push(ms);
    if (vi.isFakeTimers()) vi.advanceTimersByTime(ms);
  },
}));
beforeEach(() => {
  useVirtualTime();
});
afterEach(() => {
  vi.useRealTimers();
});

const FAST = { eyes: NO_EYES, ambiguous: 'first' as const, timeoutMs: 200, pollMs: 2 };

function formFake(amountValue: string | null = null) {
  resetLayout();
  return new FakeAdapter(
    {
      form: screen(
        el({ role: 'textfield', identifier: 'amount_input', value: amountValue }),
        el({ role: 'button', identifier: 'submit_button' }),
      ),
    },
    'form',
  );
}

const appendBullets = (fake: FakeAdapter, drop = 0) => {
  fake.typeText = async (text: string) => {
    fake.typed.push(text);
    if (fake.focused) fake.focused.value = (fake.focused.value ?? '') + '•'.repeat(text.length - drop);
  };
};

function groupingFake(placeholder: string, groupSize: number) {
  const fake = formFake(placeholder);
  const held = () => (fake.focused === undefined || fake.focused.value === placeholder ? '' : (fake.focused.value ?? ''));
  const group = (t: string) => (t.replace(/ /g, '').match(new RegExp(`.{1,${groupSize}}`, 'g')) ?? []).join(' ');
  fake.typeText = async (text: string) => {
    fake.typed.push(text);
    if (fake.focused) fake.focused.value = group(held() + text) || placeholder;
  };
  fake.clearText = async (count: number) => {
    fake.deletes.push(count);
    if (fake.focused) fake.focused.value = held().slice(0, Math.max(0, held().length - count)) || placeholder;
  };
  return fake;
}

describe('fillField — focus, clear, type, verify', () => {
  it('a field that groups the typing in fours is filled, said reformatted — no wipe and retype, with clear or without', async () => {
    for (const clear of [false, true]) {
      const fake = formFake(clear ? 'CZ65' : null);
      const origType = fake.typeText.bind(fake);
      fake.typeText = async (text: string) => {
        await origType(text);
        if (fake.focused) fake.focused.value = ((fake.focused.value ?? '').replace(/ /g, '').match(/.{1,4}/g) ?? []).join(' ');
      };
      const result = await fillField(fake, { id: 'amount_input' }, 'SK3112000000', { ...FAST, clear });
      expect(result).toMatchObject({ readBack: { kind: 'landed' }, reformatted: { added: 2, respaced: 0 } });
      expect(fake.typed).toEqual(['SK3112000000']);
      expect(fillReply(result, 'id:amount_input')).toContain('the field shows them reformatted: 2 separators added');
    }
  });

  it('f7: a grouping field whose unnamed placeholder shows while empty — fill, clear alone, fill: both fills land reformatted', async () => {
    const PH = 'SK00 0000 0000 \u2026';
    const fake = groupingFake(PH, 4);
    const first = await fillField(fake, { id: 'amount_input' }, 'SK3112', FAST);
    expect(fillReply(first, 'id:amount_input')).toContain('the field shows them reformatted: 1 separator added');
    expect(fake.focused?.value).toBe('SK31 12');
    await fillField(fake, { id: 'amount_input' }, '', { ...FAST, clear: true });
    expect(fake.focused?.value).toBe(PH);
    const last = await fillField(fake, { id: 'amount_input' }, 'CZ6508000000', FAST);
    expect(fillReply(last, 'id:amount_input')).toContain('the field shows them reformatted: 2 separators added');
    expect(fake.focused?.value).toBe('CZ65 0800 0000');
    expect(fake.typed).toEqual(['SK3112', '', 'CZ6508000000']);
  });

  it('g3: a field that groups in threes under an unnamed `+421` placeholder — a fill without clear lands reformatted, nothing deleted or typed again', async () => {
    const fake = groupingFake('+421', 3);
    const result = await fillField(fake, { id: 'amount_input' }, '421903123456', FAST);
    expect(fillReply(result, 'id:amount_input')).toContain('Filled');
    expect(fillReply(result, 'id:amount_input')).toContain('the field shows them reformatted: 3 separators added');
    expect(fake.focused?.value).toBe('421 903 123 456');
    expect(fake.typed).toEqual(['421903123456']);
    expect(fake.deletes).toEqual([]);
  });

  it('taps the field then types; no clearing by default (pre-filled login fields must survive)', async () => {
    const fake = formFake('9.99');
    const result = await fillField(fake, { id: 'amount_input' }, '2.50', FAST);
    expect(fake.taps).toEqual(['amount_input']);
    expect(fake.deletes).toEqual([]);
    expect(fake.typed).toEqual(['2.50']);
    expect(result).toEqual({ note: undefined, maskedAppend: undefined, role: 'textfield', typed: 4, readBack: { kind: 'landed' } });
  });

  it('accepts the selector-string vocabulary too', async () => {
    const fake = formFake();
    await fillField(fake, 'id:amount_input', '1', FAST);
    expect(fake.typed).toEqual(['1']);
  });

  it('the default focus delay is the measured 350 ms, and the value poll keeps the 400 ms the type_text tool always had', () => {
    expect(DEFAULT_FOCUS_DELAY_MS).toBe(350);
    expect(DEFAULT_VALUE_POLL_MS).toBe(400);
  });

  it('with no timing options the delays are: one settle pause (500), the focus delay (350), then the four pauses between five value reads at 400', async () => {
    const fake = formFake('9.99');
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
    };
    sleeps.length = 0;
    await expect(fillField(fake, { id: 'amount_input' }, '12.34', { eyes: NO_EYES, ambiguous: 'first' })).rejects.toThrow(/typed 5 characters/);
    expect(sleeps).toEqual([500, 350, 400, 400, 400, 400]);
  });

  it('clear: true deletes the existing value length before typing', async () => {
    const fake = formFake('2.50');
    await fillField(fake, { id: 'amount_input' }, '7', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([4]);
    expect(fake.typed).toEqual(['7']);
  });

  it('clear on an empty field skips deleting', async () => {
    const fake = formFake(null);
    await fillField(fake, { id: 'amount_input' }, '1.00', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([]);
    expect(fake.typed).toEqual(['1.00']);
  });

  it('verifies the typed value landed and retries a clear-fill whose input was dropped', async () => {
    const fake = formFake('9.99');
    let drops = 1;
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      if (drops-- > 0) return origType(text.slice(-1));
      return origType(text);
    };
    await fillField(fake, { id: 'amount_input' }, '12.34', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([4, 1]);
    expect(fake.typed).toEqual(['4', '12.34']);
  });

  it('re-clears once when the first clear leaves content behind, and fails after the second if the deletes keep landing short', async () => {
    const fake = formFake('2.50');
    let swallow = 1;
    const origClear = fake.clearText.bind(fake);
    fake.clearText = async (count: number) => {
      if (swallow-- > 0) return origClear(Math.max(0, count - 2));
      return origClear(count);
    };
    await fillField(fake, { id: 'amount_input' }, '7', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([2, 2]);
    expect(fake.typed).toEqual(['7']);

    const leaky = formFake('2.50');
    const leakyClear = leaky.clearText.bind(leaky);
    leaky.clearText = async (count: number) => {
      await leakyClear(1);
      leaky.deletes.splice(-1, 1, count);
    };
    await expect(fillField(leaky, { id: 'amount_input' }, '7', { ...FAST, clear: true })).rejects.toThrow(
      'fill: field still shows 2 characters after clearing twice',
    );
    expect(leaky.deletes).toEqual([4, 3]);
    expect(leaky.typed).toEqual([]);
  });

  it('a field whose deletes change nothing (indistinguishable from an empty hinted field): one round, then typed, and the exact read-back fails it', async () => {
    const stubborn = formFake('2.50');
    stubborn.clearText = async (count: number) => {
      stubborn.deletes.push(count);
    };
    await expect(fillField(stubborn, { id: 'amount_input' }, '7', { ...FAST, clear: true })).rejects.toThrow(
      'fill: typed 1 character (after one wipe and retype) but the field shows 6 (content withheld from this error)',
    );
    expect(stubborn.deletes).toEqual([4, 5]);
    expect(stubborn.typed).toEqual(['7', '7']);
  });

  it('fill WITHOUT clear never wipes the field when verification mismatches — it fails instead, lengths only', async () => {
    const fake = formFake('9.99');
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
    };
    await expect(fillField(fake, { id: 'amount_input' }, '12.34', FAST)).rejects.toThrow(
      'fill: typed 5 characters but the field shows 4 — the field did not change: the typing did not reach it, or the field refused it (content withheld from this error)',
    );
    expect(fake.deletes).toEqual([]);
  });

  it('an empty value types nothing to verify and returns at once', async () => {
    const fake = formFake('9.99');
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++, real());
    await fillField(fake, { id: 'amount_input' }, '', FAST);
    expect(fake.typed).toEqual(['']);
    expect(reads).toBe(2);
  });

  it('value "" with clear: true clears the field and passes — the "" goes to the adapter, nothing is read back or retyped', async () => {
    const fake = formFake('2.50');
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++, real());
    const result = await fillField(fake, { id: 'amount_input' }, '', { ...FAST, clear: true });
    expect(fake.taps).toEqual(['amount_input']);
    expect(fake.deletes).toEqual([4]);
    expect(fake.typed).toEqual(['']);
    expect(fake.focused?.value ?? '').toBe('');
    expect(reads).toBe(4);
    expect(result).toEqual({ note: undefined, maskedAppend: undefined, role: 'textfield', typed: 0, clear: { cleared: 4, deletes: 4, end: { kind: 'empty' } }, readBack: { kind: 'nothing-typed' } });
  });

  it('value "" with clear: true clears what the field holds AFTER focus — a field that autofills on focus ends empty', async () => {
    const fake = formFake(null);
    const origTap = fake.tap.bind(fake);
    fake.tap = async (x: number, y: number) => {
      await origTap(x, y);
      if (fake.focused) fake.focused.value = '•'.repeat(20);
    };
    await fillField(fake, { id: 'amount_input' }, '', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([20]);
    expect(fake.focused?.value ?? '').toBe('');
  });

  it('value "" without clear is the focus tap alone: nothing deleted, no post-focus re-read, and no append warning on a held masked field', async () => {
    const fake = formFake('•'.repeat(20));
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++, real());
    const result = await fillField(fake, { id: 'amount_input' }, '', FAST);
    expect(fake.taps).toEqual(['amount_input']);
    expect(fake.deletes).toEqual([]);
    expect(fake.typed).toEqual(['']);
    expect(fake.focused?.value).toHaveLength(20);
    expect(reads).toBe(2);
    expect(result).toEqual({ note: undefined, maskedAppend: undefined, role: 'textfield', typed: 0, readBack: { kind: 'nothing-typed' } });
  });

  it("in 'refuse' mode a second match appearing MID-fill is a refusal in its own wording, not a device hint", async () => {
    resetLayout();
    const field = el({ role: 'textfield', identifier: 'amount_input' });
    const before = screen(field);
    const after = screen(field, el({ role: 'textfield', identifier: 'amount_input' }));
    class SplittingFake extends FakeAdapter {
      override async uiTree(): Promise<UiNode> {
        return structuredClone(this.typed.length > 0 ? after : before);
      }
    }
    const fake = new SplittingFake({ before }, 'before');
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
    };
    const error = await fillField(fake, { id: 'amount_input' }, '1', { ...FAST, ambiguous: 'refuse' }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/^Selector matches 2 elements: id:"amount_input"/);
    expect((error as Error).message).not.toMatch(/could not re-read|still online/);
  });

  it('a tree that cannot be read mid-fill THROWS rather than passing the fill unverified', async () => {
    const fake = formFake();
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      if (reads++ >= 2) throw new Error('adb: device offline');
      return real();
    };
    await expect(fillField(fake, { id: 'amount_input' }, '1', FAST)).rejects.toThrow(
      'fill: could not re-read id:"amount_input" after focusing it — last UI tree read failed: adb: device offline. The field was tapped and may hold partial text; ' +
        'check the device is still online (adb devices / xcrun simctl list), then retry with clear: true so the field is reset',
    );
  });

  it('…its read error quoted by its first line, the later lines once on a `↳ read error` line beneath, carried (A165)', async () => {
    const fake = formFake();
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      if (reads++ >= 2) throw new Error('adb: device offline\n  Reconnect it:\n  adb reconnect');
      return real();
    };
    const error = (await fillField(fake, { id: 'amount_input' }, '1', FAST).catch((e: unknown) => e)) as FillValueFailure;
    expect(error).toBeInstanceOf(FillValueFailure);
    expect(error.fillValue).toBe('did-not-land');
    const [sentence, ...beneath] = error.message.split('\n');
    expect(sentence).toMatch(/^fill: could not re-read id:"amount_input" after focusing it — last UI tree read failed: adb: device offline\. The field was tapped/);
    expect(beneath).toEqual(['↳ read error: Reconnect it: adb reconnect']);
    expect(readAdviceCarried(error)).toBe('Reconnect it: adb reconnect');
  });

  it('a re-read that throws a PersistentReadError: thrown as it came, not a reread-failed FillValueFailure', async () => {
    const fake = formFake();
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    const wedged = new PersistentReadError('wedged until a reboot');
    fake.uiTree = async () => {
      if (reads++ >= 2) throw wedged;
      return real();
    };
    await expect(fillField(fake, { id: 'amount_input' }, '1', FAST)).rejects.toBe(wedged);
  });

  const notInputReadFails = (err: Error): FakeAdapter & { reads: () => number } => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      reads++;
      if (reads > 3) throw new Error(`unexpected read #${reads}`);
      if (reads === 3) throw err;
      return real();
    };
    return Object.assign(fake, { reads: () => reads });
  };

  it("notInput's read that throws a PersistentReadError: the fill rejects with it as it came", async () => {
    const wedged = new PersistentReadError('wedged until a reboot');
    const fake = notInputReadFails(wedged);
    await expect(fillField(fake, 'text:"IBAN*"', '', FAST)).rejects.toBe(wedged);
    expect(fake.taps).toHaveLength(1);
    expect(fake.reads()).toBe(3);
  });

  it("notInput's read that throws a PersistentReadError with clear: true: the same read, rejected as it came", async () => {
    const wedged = new PersistentReadError('wedged until a reboot');
    const fake = notInputReadFails(wedged);
    await expect(fillField(fake, 'text:"IBAN*"', '', { ...FAST, clear: true })).rejects.toBe(wedged);
    expect(fake.taps).toHaveLength(1);
    expect(fake.reads()).toBe(3);
  });

  it("notInput's read that misses: still a hint, the fill resolves with input 'unread'", async () => {
    const fake = notInputReadFails(new Error('transient'));
    const result = await fillField(fake, 'text:"IBAN*"', '', FAST);
    expect(result.notInput).toEqual({ input: 'unread' });
    expect(fake.reads()).toBe(3);
  });
});

describe('fillField — masked fields verify by length', () => {
  it('a MASKED field (bullets read-back) is verified by LENGTH, so a password fill passes', async () => {
    const fake = formFake(null);
    appendBullets(fake);
    await fillField(fake, { id: 'amount_input' }, 's3cret-passw0rd!', { ...FAST, clear: true });
    expect(fake.typed).toEqual(['s3cret-passw0rd!']);
    expect(fake.deletes).toEqual([]);
  });

  it('a masked field that DROPPED characters still fails, and says the comparison was by length', async () => {
    const fake = formFake(null);
    appendBullets(fake, 1);
    await expect(fillField(fake, { id: 'amount_input' }, '12345', FAST)).rejects.toThrow(
      'fill: typed 5 characters but the field shows 4 (masked field — compared by length; it held 0 after focus)',
    );
  });

  it('dropped keystrokes are caught even on a PRE-FILLED masked field (length must reach held + typed)', async () => {
    const fake = formFake('•'.repeat(20));
    appendBullets(fake, 4);
    await expect(fillField(fake, { id: 'amount_input' }, 'hunter2-password', FAST)).rejects.toThrow(
      /typed 16 characters but the field shows 32 \(masked field — compared by length; it held 20 after focus\)/,
    );
  });

  it('typing onto a pre-filled masked field without clear is a legal APPEND — it passes, with a warning', async () => {
    const fake = formFake('•'.repeat(20));
    appendBullets(fake);
    const { maskedAppend } = await fillField(fake, { id: 'amount_input' }, 'hunter2-password', FAST);
    expect(fake.focused?.value).toHaveLength(36);
    expect(maskedAppend).toEqual({ held: 20 });
  });

  it('autofill that POPULATES a masked field on focus does not fail the fill (pre-fill re-read after focus)', async () => {
    const fake = formFake(null);
    const origTap = fake.tap.bind(fake);
    fake.tap = async (x: number, y: number) => {
      await origTap(x, y);
      if (fake.focused) fake.focused.value = '•'.repeat(20);
    };
    appendBullets(fake);
    const { maskedAppend } = await fillField(fake, { id: 'amount_input' }, 'hunter2-password', FAST);
    expect(fake.focused?.value).toHaveLength(36);
    expect(maskedAppend).toEqual({ held: 20 });
  });

  it('a re-entry screen that CLEARS the masked field on focus does not fail the fill', async () => {
    const fake = formFake('•'.repeat(20));
    const origTap = fake.tap.bind(fake);
    fake.tap = async (x: number, y: number) => {
      await origTap(x, y);
      if (fake.focused) fake.focused.value = null;
    };
    appendBullets(fake);
    const { maskedAppend } = await fillField(fake, { id: 'amount_input' }, 'hunter2-password', FAST);
    expect(fake.focused?.value).toHaveLength(16);
    expect(maskedAppend).toBeUndefined();
  });
});
describe('fillField — the post-focus re-read, only where focus can change the count', () => {
  const field = (partial: Partial<UiNode>, delivery: FakeAdapter['typingDelivery'] = 'may-arrive-late') => {
    resetLayout();
    const fake = new FakeAdapter(
      { form: screen(el({ role: 'textfield', identifier: 'amount_input', label: 'Amount', ...partial }), el({ role: 'button', identifier: 'submit_button' })) },
      'form',
    );
    fake.typingDelivery = delivery;
    return fake;
  };
  const logged = (fake: FakeAdapter): string[] => {
    const log: string[] = [];
    const [read, tap, type] = [fake.uiTree.bind(fake), fake.tap.bind(fake), fake.typeText.bind(fake)];
    fake.uiTree = async (...a: Parameters<FakeAdapter['uiTree']>) => (log.push('read'), read(...a));
    fake.tap = async (x: number, y: number) => (log.push('tap'), tap(x, y));
    fake.typeText = async (text: string) => (log.push(`type:${text}`), type(text));
    return log;
  };
  const betweenTapAndType = (log: string[]) => log.slice(log.indexOf('tap') + 1, log.findIndex((e) => e.startsWith('type:')));
  const onFocus = (fake: FakeAdapter, then: (f: UiNode) => void) => {
    const origTap = fake.tap.bind(fake);
    fake.tap = async (x: number, y: number) => {
      await origTap(x, y);
      if (fake.focused) then(fake.focused);
    };
  };

  it.each([
    ['an empty plain field, by an id spec', {}, { id: 'amount_input' }],
    ['an empty plain field, by an id selector string', {}, 'id:amount_input'],
    ['a plain field showing its named placeholder (empty)', { value: '0,00', placeholder: '0,00' }, { id: 'amount_input' }],
  ] as const)('skipped: %s — tap, then type, no read between', async (_name, partial, target) => {
    const fake = field({ secure: false, ...partial });
    const log = logged(fake);
    const result = await fillField(fake, target, '12', FAST);
    expect(betweenTapAndType(log)).toEqual([]);
    expect(result.readBack).toEqual({ kind: 'landed' });
    expect(result.maskedAppend).toBeUndefined();
  });

  it.each([
    ['a secure field', { secure: true }, { id: 'amount_input' }],
    ['a field whose source said nothing (unknown)', {}, { id: 'amount_input' }],
    ['a plain field held by a label selector', { secure: false }, 'label:Amount'],
    ['a plain field held by an id AND a role', { secure: false }, { id: 'amount_input', role: 'textfield' }],
    ['a node of another role said plain (`secure` is an input\'s word)', { role: 'other', secure: false }, { id: 'amount_input' }],
  ] as const)('kept: %s — one read between tap and type', async (_name, partial, target) => {
    const fake = field(partial);
    const log = logged(fake);
    await fillField(fake, target, '12', FAST);
    expect(betweenTapAndType(log)).toEqual(['read']);
  });

  it.each([
    ['an empty field by a label selector: one read, and the clear ends on it', 'label:Amount', null, ['read']],
    ['a field holding text by a label selector: one read before the deletes', 'label:Amount', '9.99', ['read', 'delete', 'read']],
    ['an empty field by a sole id: no read', 'id:amount_input', null, []],
    ['a field holding text by a sole id: no read before the deletes', 'id:amount_input', '9.99', ['delete', 'read']],
  ] as const)('a value after a clear: %s', async (_name, target, value, between) => {
    const fake = field({ secure: false, value });
    const log = logged(fake);
    const clearText = fake.clearText.bind(fake);
    fake.clearText = async (count: number) => (log.push('delete'), clearText(count));
    const result = await fillField(fake, target, '12', { ...FAST, clear: true });
    expect(betweenTapAndType(log)).toEqual(between);
    expect(result.readBack).toEqual({ kind: 'landed' });
  });

  it.each([
    ['a field holding text by a label selector: one read', 'label:Amount', ['read']],
    ['a field holding text by its value: one read', 'role:textfield value:"9.99"', ['read']],
    ['a field holding text by a sole id: no read', 'id:amount_input', []],
  ] as const)('a value typed onto plain text: %s', async (_name, target, between) => {
    const fake = field({ secure: false, value: '9.99' });
    const log = logged(fake);
    const result = await fillField(fake, target, '12', FAST);
    expect(betweenTapAndType(log)).toEqual(between);
    expect(result.readBack).toEqual({ kind: 'landed' });
  });

  it('kept: an empty plain field by id on an adapter that types a dropped tail again (on-return: iOS)', async () => {
    const fake = field({ secure: false }, 'on-return');
    const log = logged(fake);
    await fillField(fake, { id: 'amount_input' }, '12', FAST);
    expect(betweenTapAndType(log)).toEqual(['read']);
  });

  it('kept on-return: a layout that moves on focus (keyboard avoidance) still has its dropped tail typed again — the other inputs are compared as read after focus', async () => {
    resetLayout();
    const fake = new FakeAdapter(
      {
        form: screen(
          el({ role: 'textfield', identifier: 'phone', secure: false }),
          el({ role: 'textfield', identifier: 'note', secure: false }),
          el({ role: 'button', identifier: 'submit_button' }),
        ),
      },
      'form',
    );
    const origTap = fake.tap.bind(fake);
    fake.tap = async (x: number, y: number) => {
      await origTap(x, y);
      for (const n of fake.live().children) n.rect = { ...n.rect, y: n.rect.y - 100 };
    };
    let first = true;
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      const sent = first ? text.slice(0, 3) : text;
      first = false;
      return origType(sent);
    };
    const result = await fillField(fake, { id: 'phone' }, '903123456', FAST);
    expect(result).toMatchObject({ readBack: { kind: 'landed' }, retyped: [6] });
  });

  it.each([
    ['by a sole id: no read, the other inputs gone from where the pre-tap tree had them — unproven, no retype, a mismatch', 'id:name', { message: expect.stringMatching(/^fill: typed 6 characters but the field shows 5/) }],
    ['by a label: read after focus, the other inputs where that read found them — the tail typed again, landed', 'label:Name', { readBack: { kind: 'landed' }, retyped: [4] }],
  ] as const)('on-return, plain text, a layout that moves on focus: %s', async (_name, target, outcome) => {
    resetLayout();
    const fake = new FakeAdapter(
      {
        form: screen(
          el({ role: 'textfield', identifier: 'name', label: 'Name', value: 'Jan', secure: false }),
          el({ role: 'textfield', identifier: 'note', secure: false }),
        ),
      },
      'form',
    );
    fake.typingDelivery = 'on-return';
    const origTap = fake.tap.bind(fake);
    fake.tap = async (x: number, y: number) => {
      await origTap(x, y);
      for (const n of fake.live().children) n.rect = { ...n.rect, y: n.rect.y - 150 };
    };
    let first = true;
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      const sent = first ? text.slice(0, 2) : text;
      first = false;
      return origType(sent);
    };
    expect(await fillField(fake, target, ' Novak', FAST).catch((e: unknown) => e)).toMatchObject(outcome);
  });

  it('kept: a plain-said field reading MASKED before the tap (the masked pre-read is the re-read\'s own case)', async () => {
    const fake = field({ secure: false, value: '••••' });
    appendBullets(fake);
    const log = logged(fake);
    const { maskedAppend } = await fillField(fake, { id: 'amount_input' }, '12', FAST);
    expect(betweenTapAndType(log)).toEqual(['read']);
    expect(maskedAppend).toEqual({ held: 4 });
  });

  it('kept: a plain field that is NOT empty is not read at all (`includes` needs no count)', async () => {
    const fake = field({ secure: false, value: '9.99' });
    const log = logged(fake);
    await fillField(fake, { id: 'amount_input' }, '12', FAST);
    expect(betweenTapAndType(log)).toEqual([]);
  });

  const SAID_PLAIN = '(masked field, though its source said it is plain: what it held after focus was not read, so only the typed length passes — retry with clear: true)';

  it('skipped: a field said plain that shows BULLETS of another length FAILS, saying so — five autofilled bullets and two dropped keys are no pass', async () => {
    const fake = field({ secure: false });
    onFocus(fake, (f) => (f.value = '•'.repeat(5)));
    appendBullets(fake, 2);
    await expect(fillField(fake, { id: 'amount_input' }, 'password', FAST)).rejects.toThrow(`fill: typed 8 characters but the field shows 11 ${SAID_PLAIN}`);
  });

  it('skipped: every key landing on an autofilled field said plain fails the same way — what it held is unknown', async () => {
    const fake = field({ secure: false });
    onFocus(fake, (f) => (f.value = '•'.repeat(20)));
    appendBullets(fake);
    await expect(fillField(fake, { id: 'amount_input' }, 'hunter2-password', FAST)).rejects.toThrow(`fill: typed 16 characters but the field shows 36 ${SAID_PLAIN}`);
  });

  it('skipped: a field said plain that shows FEWER bullets than typed fails with the same words', async () => {
    const fake = field({ secure: false });
    appendBullets(fake, 2);
    await expect(fillField(fake, { id: 'amount_input' }, 'password', FAST)).rejects.toThrow(`fill: typed 8 characters but the field shows 6 ${SAID_PLAIN}`);
  });

  it('skipped: a field said plain failing on bullets reads no more of the tree than before — at once when longer, the whole poll when shorter', async () => {
    const counted = (fake: FakeAdapter) => {
      const reads = { n: 0 };
      const read = fake.uiTree.bind(fake);
      fake.uiTree = async (...a: Parameters<FakeAdapter['uiTree']>) => (reads.n++, read(...a));
      return reads;
    };
    const longer = field({ secure: false });
    onFocus(longer, (f) => (f.value = '•'.repeat(5)));
    appendBullets(longer, 2);
    const longerReads = counted(longer);
    await expect(fillField(longer, { id: 'amount_input' }, 'password', FAST)).rejects.toThrow(SAID_PLAIN);
    expect(longerReads.n).toBe(3);
    const shorter = field({ secure: false });
    appendBullets(shorter, 2);
    const shorterReads = counted(shorter);
    await expect(fillField(shorter, { id: 'amount_input' }, 'password', FAST)).rejects.toThrow(SAID_PLAIN);
    expect(shorterReads.n).toBe(7);
  });

  it('skipped: a field said plain that shows FEWER bullets, another input changed meanwhile — the same reply, nothing named elsewhere', async () => {
    resetLayout();
    const fake = new FakeAdapter(
      { form: screen(el({ role: 'textfield', identifier: 'amount_input', secure: false }), el({ role: 'textfield', identifier: 'note', secure: false })) },
      'form',
    );
    fake.typingDelivery = 'may-arrive-late';
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      if (fake.focused) fake.focused.value = (fake.focused.value ?? '') + '•'.repeat(text.length - 2);
      const note = fake.live().children.find((n) => n.identifier === 'note');
      if (note) note.value = text.slice(-2);
    };
    const failed = await fillField(fake, { id: 'amount_input' }, 'password', FAST).then(
      () => undefined,
      (e: Error) => e.message,
    );
    expect(failed).toBe(`fill: typed 8 characters but the field shows 6 ${SAID_PLAIN}`);
  });

  it('accepted residual (R1, ADR 0028): a field WRONGLY said plain, autofilled with N bullets on focus, dropping exactly N keys, passes silently', async () => {
    const fake = field({ secure: false });
    onFocus(fake, (f) => (f.value = '•'.repeat(3)));
    appendBullets(fake, 3);
    const { readBack, maskedAppend } = await fillField(fake, { id: 'amount_input' }, '12345', FAST);
    expect(readBack).toEqual({ kind: 'landed' });
    expect(maskedAppend).toBeUndefined();
  });

  it('cost C1 (ADR 0028): a "+421 " prefix inserted on focus, none of the typing taken — a length mismatch, not "did not change"', async () => {
    const fake = field({ secure: false });
    onFocus(fake, (f) => (f.value = '+421 '));
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
    };
    await expect(fillField(fake, { id: 'amount_input' }, '903123456', FAST)).rejects.toThrow(
      'fill: typed 9 characters but the field shows 5 (content withheld from this error)',
    );
  });

  it('accepted residual 3 (ADR 0028\'s D64 amendment): a "+421 " prefix inserted on focus that holds the typed `421`, none of the typing taken, passes', async () => {
    const fake = field({ secure: false });
    onFocus(fake, (f) => (f.value = '+421 '));
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
    };
    const { readBack, focusUnread } = await fillField(fake, { id: 'amount_input' }, '421', FAST);
    expect(readBack).toEqual({ kind: 'landed' });
    expect(focusUnread).toEqual({ shows: 5 });
    expect(fake.typed).toEqual(['421']);
  });

  it('D64b-3: only the skipped re-read says its text went unread — not a reading that is the value, a clear fill, or a selector that keeps the re-read', async () => {
    expect((await fillField(field({ secure: false }), { id: 'amount_input' }, '421', FAST)).focusUnread).toBeUndefined();
    const reread = field({});
    onFocus(reread, (f) => (f.value = '+421 '));
    const readBack = await fillField(reread, { id: 'amount_input' }, '421', FAST);
    expect(readBack.readBack).toEqual({ kind: 'landed' });
    expect(readBack.focusUnread).toBeUndefined();
    const byLabel = field({ secure: false });
    onFocus(byLabel, (f) => (f.value = '+421 '));
    const labelled = await fillField(byLabel, 'label:Amount', '421', FAST);
    expect(labelled.readBack).toEqual({ kind: 'landed' });
    expect(labelled.focusUnread).toBeUndefined();
    const cleared = field({ secure: false });
    expect((await fillField(cleared, { id: 'amount_input' }, '421', { ...FAST, clear: true })).focusUnread).toBeUndefined();
  });

  it('D64b-3: the caveat costs no read: as many tree reads with text around the value as with the value alone', async () => {
    const reads = async (around: boolean): Promise<number> => {
      const fake = field({ secure: false });
      if (around) onFocus(fake, (f) => (f.value = '+421 '));
      const uiTree = fake.uiTree.bind(fake);
      let n = 0;
      fake.uiTree = async () => {
        n++;
        return uiTree();
      };
      await fillField(fake, { id: 'amount_input' }, '421', FAST);
      return n;
    };
    expect(await reads(true)).toBe(await reads(false));
  });

  it('skipped: a masked read-back of exactly the typed length passes, with no append', async () => {
    const fake = field({ secure: false });
    appendBullets(fake);
    const { maskedAppend, readBack } = await fillField(fake, { id: 'amount_input' }, '1234', FAST);
    expect(readBack).toEqual({ kind: 'landed' });
    expect(maskedAppend).toBeUndefined();
  });

  it('skipped: a PLAIN read-back longer than typed (a prefix inserted on focus, every key landed) passes, with no append', async () => {
    const fake = field({ secure: false });
    onFocus(fake, (f) => (f.value = '+421 '));
    const { maskedAppend, readBack } = await fillField(fake, { id: 'amount_input' }, '903123456', FAST);
    expect(readBack).toEqual({ kind: 'landed' });
    expect(maskedAppend).toBeUndefined();
  });

  it('skipped: a code box that navigates on its last digit reads `lost` as the screen changing, against the screen it was resolved on', async () => {
    resetLayout();
    const fake = new FakeAdapter(
      {
        otp: screen(el({ role: 'textfield', identifier: 'otp', secure: false }), el({ role: 'text', identifier: 'otp_title', label: 'Enter the code' })),
        home: screen(el({ role: 'text', identifier: 'home_title', label: 'Welcome' })),
      },
      'otp',
    );
    fake.typingDelivery = 'may-arrive-late';
    const log = logged(fake);
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      await origType(text);
      fake.current = 'home';
    };
    const result = await fillField(fake, { id: 'otp' }, '123456', FAST);
    expect(betweenTapAndType(log)).toEqual([]);
    expect(result.readBack).toEqual({ kind: 'lost', why: 'screen-changed' });
  });

  it('skipped: the field still listed but no longer a target (zero-area) on the same screen reads `unmatched`', async () => {
    const fake = field({ secure: false });
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      await origType(text);
      const f = fake.live().children[0];
      f.rect = { ...f.rect, width: 0, height: 0 };
    };
    const result = await fillField(fake, { id: 'amount_input' }, '12', FAST);
    expect(result.readBack).toEqual({ kind: 'lost', why: 'unmatched' });
  });
});

describe('fillField and the keyboard dismissal are two calls', () => {
  it('fillField itself never presses a key — the caller dismisses after it has the warning in hand', async () => {
    const fake = formFake();
    fake.attachKeyboard({ state: 'shown', frame: { x: 0, y: 1285, width: 1080, height: 935 } }, 'shown');
    await fillField(fake, { id: 'amount_input' }, '2.50', FAST);
    expect(fake.keys).toEqual([]);
  });
});

describe('fillField — resolution is the shared policy', () => {
  it('prefers the interactive match when the title label shares the field id, and reports it', async () => {
    resetLayout();
    const fake = new FakeAdapter(
      {
        form: screen(
          el({ role: 'text', identifier: 'amount_input', label: 'Amount' }),
          el({ role: 'textfield', identifier: 'amount_input' }),
        ),
      },
      'form',
    );
    const { note } = await fillField(fake, 'id:amount_input', '5', FAST);
    expect(fake.taps).toEqual(['amount_input']);
    expect(fake.focused?.role).toBe('textfield');
    expect(note).toBe('2 matches; picked the only interactive one (textfield)');
  });

  it('a field that never appears fails with the settle wording before anything is typed', async () => {
    const fake = formFake();
    await expect(fillField(fake, { id: 'nope' }, '1', { ...FAST, timeoutMs: 10 })).rejects.toThrow(
      /Timed out after 10ms waiting for element id:"nope" to appear/,
    );
    expect(fake.typed).toEqual([]);
  });

  it("in 'refuse' mode two password-shaped fields are refused, and nothing is tapped or typed", async () => {
    resetLayout();
    const fake = new FakeAdapter(
      { s: screen(el({ role: 'textfield', identifier: 'username' }), el({ role: 'textfield', identifier: 'password' })) },
      's',
    );
    await expect(fillField(fake, 'role:textfield', 'hunter2', { ...FAST, ambiguous: 'refuse' })).rejects.toThrow(
      /Selector matches 2 elements: role:textfield\n  textfield id=username label=null\n  textfield id=password label=null/,
    );
    expect(fake.taps).toEqual([]);
    expect(fake.typed).toEqual([]);
  });
});

describe('fillField refuses a control character before anything is sent', () => {
  const recorded = (fake: FakeAdapter) => {
    const calls: string[] = [];
    const proxy = new Proxy(fake, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (typeof v !== 'function') return v;
        return (...args: unknown[]) => {
          calls.push(String(prop));
          return (v as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    return { proxy, calls };
  };
  const cases: [string, string][] = [
    ['\n', 'U+000A'],
    ['\r', 'U+000D'],
    ['\t', 'U+0009'],
    ['\x1b', 'U+001B'],
    ['\v', 'U+000B'],
    ['\f', 'U+000C'],
    ['\x00', 'U+0000'],
    ['\x7f', 'U+007F'],
  ];
  for (const platform of ['android', 'ios'] as const) {
    for (const [ch, code] of cases) {
      it(`${platform}: ${code} with clear: true → refused, no tree read, no tap, no clear, nothing typed; the field keeps its text`, async () => {
        const fake = formFake('9.99');
        fake.platform = platform;
        const { proxy, calls } = recorded(fake);
        const fill = fillField(proxy, { id: 'amount_input' }, `ab${ch}cd`, { ...FAST, clear: true });
        await expect(fill).rejects.toThrow(`cannot type ${code}`);
        await expect(fill).rejects.toThrow(ch === '\n' || ch === '\r' ? /pressKey\('enter'\)/ : /^(?!.*pressKey).*cannot be typed\.$/);
        expect(calls).toEqual([]);
        expect(fake.taps).toEqual([]);
        expect(fake.deletes).toEqual([]);
        expect(fake.typed).toEqual([]);
      });
    }
  }

  it('the error names the character by code point and never quotes the value around it (values may be credentials)', async () => {
    const fake = formFake();
    await expect(fillField(fake, { id: 'amount_input' }, 'hunter2\n', FAST)).rejects.toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('hunter2') }),
    );
  });

  it('the refusal is a FillValueFailure marked `refused`, carrying type-text.ts\'s own error as its cause', async () => {
    const error = await fillField(formFake(), { id: 'amount_input' }, 'ab\ncd', FAST).catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'FillValueFailure', fillValue: 'refused' });
    const { cause, message } = error as Error;
    expect(cause).toBeInstanceOf(Error);
    expect((cause as Error).message).toBe(message);
  });

  it('printable text — a space, non-ASCII, a C1-range letter — passes the control check: an adapter that types it gets it whole', async () => {
    const fake = formFake();
    fake.typeable = PERMISSIVE;
    await fillField(fake, { id: 'amount_input' }, 'a b é\u0085', FAST);
    expect(fake.typed).toEqual(['a b é\u0085']);
  });
});

describe('fillField refuses a character the adapter cannot type before anything is sent', () => {
  const recorded = (fake: FakeAdapter) => {
    const calls: string[] = [];
    const proxy = new Proxy(fake, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (typeof v !== 'function') return v;
        return (...args: unknown[]) => {
          calls.push(String(prop));
          return (v as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    return { proxy, calls };
  };
  for (const platform of ['android', 'ios'] as const) {
    for (const clear of [false, true]) {
      it(`${platform}, clear: ${clear} — Š into a prefilled field: refused, no device call at all, the prefill kept`, async () => {
        const fake = formFake('Jan');
        fake.platform = platform;
        const { proxy, calls } = recorded(fake);
        const error = await fillField(proxy, { id: 'amount_input' }, ' Šťastný', { ...FAST, clear }).catch((e: unknown) => e);
        expect(error).toMatchObject({ name: 'FillValueFailure', fillValue: 'refused' });
        expect((error as Error).message).toMatch(/^cannot type U\+0160 'Š': .*only printable ASCII.*Refused before anything was sent — nothing tapped, cleared or typed\./);
        expect(calls).toEqual([]);
        expect(fake.taps).toEqual([]);
        expect(fake.deletes).toEqual([]);
        expect(fake.typed).toEqual([]);
        expect(fake.live().children.find((n) => n.identifier === 'amount_input')?.value).toBe('Jan');
      });
    }
  }

  it('the message never contains the value (a credential): heslo-Š-123', async () => {
    const error = (await fillField(formFake(), { id: 'amount_input' }, 'heslo-Š-123', FAST).catch((e: unknown) => e)) as Error;
    expect(error.message).toContain('U+0160');
    expect(error.message).not.toContain('heslo');
    expect(error.message).not.toContain('123');
  });

  it('the adapter\'s own declaration decides: a fake that types Š gets it typed', async () => {
    const fake = formFake();
    fake.typeable = PERMISSIVE;
    await fillField(fake, { id: 'amount_input' }, 'Šťastný', FAST);
    expect(fake.typed).toEqual(['Šťastný']);
  });
});

describe('fillField over an adapter that types non-ASCII (WDA_TYPEABLE, D43)', () => {
  const wdaFake = () => {
    const fake = formFake(null);
    fake.platform = 'ios';
    fake.typeable = WDA_TYPEABLE;
    return fake;
  };

  it('Jan Šťastný: typed once, whole, lands — `Filled … (11 characters)`', async () => {
    const fake = wdaFake();
    const result = await fillField(fake, { id: 'amount_input' }, 'Jan Šťastný', FAST);
    expect(fake.typed).toEqual(['Jan Šťastný']);
    expect(result.readBack).toEqual({ kind: 'landed' });
    expect(fillReply(result, 'id:amount_input')).toBe('Filled id:amount_input (11 characters)');
  });

  it('a dropped tail `ný` is typed again whole, lands, and the reply says so', async () => {
    const fake = wdaFake();
    const keeps = [9];
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      const keep = keeps.shift() ?? text.length;
      if (fake.focused) fake.focused.value = (fake.focused.value ?? '') + text.slice(0, keep);
    };
    const result = await fillField(fake, { id: 'amount_input' }, 'Jan Šťastný', FAST);
    expect(fake.typed).toEqual(['Jan Šťastný', 'ný']);
    expect(result).toMatchObject({ readBack: { kind: 'landed' }, retyped: [2] });
    expect(fillReply(result, 'id:amount_input')).toBe('Filled id:amount_input (11 characters, the last 2 characters typed again after the field dropped them)');
  });

  it('a garbled landing (Jan Stastny for Jan Šťastný) fails as the same length, the content withheld', async () => {
    const fake = wdaFake();
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      if (fake.focused) fake.focused.value = (fake.focused.value ?? '') + text.normalize('NFD').replace(/\p{M}/gu, '');
    };
    const result = await fillField(fake, { id: 'amount_input' }, 'Jan Šťastný', FAST).catch((e: unknown) => e);
    const text = result instanceof Error ? result.message : fillReply(result as never, 'id:amount_input');
    expect(text).toContain('typed 11 characters but the field shows 11 — as many characters as were typed, 3 differing');
    expect(text).not.toContain('Stastny');
    expect(text).not.toContain('Šťastný');
  });

  it('an emoji is still refused before anything is sent, as not measured through /wda/keys', async () => {
    const fake = wdaFake();
    const error = await fillField(fake, { id: 'amount_input' }, 'Jan 😀', FAST).catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'FillValueFailure', fillValue: 'refused' });
    expect((error as Error).message).toMatch(/^cannot type U\+1F600 '😀': on iOS with WebDriverAgent .*not measured through `\/wda\/keys`/);
    expect(fake.typed).toEqual([]);
    expect(fake.taps).toEqual([]);
  });
});

describe('fillField — what it did, not what was asked (measured iOS idb shapes, 2026-10-08)', () => {
  const inputOf = (fake: FakeAdapter) => fake.live().children.find((n) => n.role === 'textfield');

  it('a floated label (value held, label above the input): no delete, nothing typed — NOT verified, clear unmeasured, the input named', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    const result = await fillField(fake, 'text:"IBAN*"', 'DE89370400440532013000', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([]);
    expect(inputOf(fake)?.value).toBe('XX12345');
    expect(result).toMatchObject({ role: 'text', clear: 'unmeasured', readBack: { kind: 'no-value' } });
    expect(result.notInput).toEqual({
      input: { identifier: 'TextFieldWithComponentStyle', rect: { x: 26, y: 366, width: 350, height: 30 }, overlaps: false },
    });
  });

  it('a label over the empty input: the tap focuses the field and the text lands — still NOT verified (the label is read back), warned not refused', async () => {
    const fake = idbFloatingLabelFake('Value*', null);
    const result = await fillField(fake, 'text:"Value*"', '7.25', { ...FAST, clear: true });
    expect(inputOf(fake)?.value).toBe('7.25');
    expect(result).toMatchObject({ role: 'text', clear: 'unmeasured', readBack: { kind: 'no-value' } });
    expect(result.notInput).toEqual({ input: expect.objectContaining({ overlaps: true }) });
  });

  it('the input itself by its old value: the clear and the read-back find it again by identity, so the fill is verified', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    const result = await fillField(fake, 'role:textfield value:"XX12345"', 'DE89370400440532013000', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([7]);
    expect(inputOf(fake)?.value).toBe('DE89370400440532013000');
    expect(result).toMatchObject({ role: 'textfield', clear: { cleared: 7 }, readBack: { kind: 'landed' }, notInput: undefined });
  });

  describe('a field that MOVED on focus (the keyboard pushed the form up)', () => {
    const pushedUp: FakeAdapter['onTap'] = (_id, self) => {
      const input = self.live().children.find((n) => n.role === 'textfield');
      if (input !== undefined) input.rect = { ...input.rect, y: 200 };
    };

    it('a role selector still matches the moved field: verified', async () => {
      const fake = idbFloatingLabelFake('IBAN*', null);
      fake.onTap = pushedUp;
      expect(await fillField(fake, 'role:textfield', 'abc', FAST)).toMatchObject({ role: 'textfield', readBack: { kind: 'landed' } });
    });

    it('by its placeholder, typed without a clear: the read after focus finds it moved, and the twin is looked for there once the text no longer matches — verified', async () => {
      resetLayout();
      const fake = new FakeAdapter(
        { form: screen(node({ role: 'textfield', identifier: 'TextFieldWithComponentStyle', value: 'Email', placeholder: 'Email', rect: { x: 26, y: 366, width: 350, height: 30 } })) },
        'form',
      );
      fake.platform = 'ios';
      fake.keyboard = undefined;
      fake.onTap = pushedUp;
      fake.typeText = async (text: string) => {
        fake.typed.push(text);
        const f = fake.focused!;
        f.value = (f.value === f.placeholder ? '' : (f.value ?? '')) + text;
      };
      const result = await fillField(fake, 'role:textfield text:"Email"', 'abc', FAST);
      expect(fake.focused?.value).toBe('abc');
      expect(result).toMatchObject({ readBack: { kind: 'landed' } });
    });

    it('a clear alone by its old value: the read after focus finds it moved, the read after the delete finds it there — cleared, nothing lost', async () => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX');
      fake.onTap = pushedUp;
      const result = await fillField(fake, 'role:textfield value:"XX"', '', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([2]);
      expect(result).toMatchObject({ clear: { cleared: 2 }, readBack: { kind: 'nothing-typed' } });
    });

    it('a value typed after a clear, by its old value: the read after focus finds it moved, the clear and the read-back find it there — verified', async () => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX');
      fake.onTap = pushedUp;
      const moved = await fillField(fake, 'role:textfield value:"XX"', 'abc', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([2]);
      expect(inputOf(fake)?.value).toBe('abc');
      expect(moved).toMatchObject({ clear: { cleared: 2 }, readBack: { kind: 'landed' } });
    });

    it('a value typed onto plain text without a clear, by its old value: the read after focus finds it moved, the read-back finds it there — verified', async () => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX');
      fake.onTap = pushedUp;
      const moved = await fillField(fake, 'role:textfield value:"XX"', 'abc', FAST);
      expect(inputOf(fake)?.value).toBe('XXabc');
      expect(moved).toMatchObject({ readBack: { kind: 'landed' } });
    });

    it('a value typed after a clear, by a sole id: no read after focus — the id keeps matching the moved field — verified', async () => {
      resetLayout();
      const fake = new FakeAdapter({ form: screen(node({ role: 'textfield', identifier: 'iban', value: 'XX', rect: { x: 26, y: 366, width: 350, height: 30 } })) }, 'form');
      fake.onTap = pushedUp;
      const log: string[] = [];
      const [read, tap, clearText, type] = [fake.uiTree.bind(fake), fake.tap.bind(fake), fake.clearText.bind(fake), fake.typeText.bind(fake)];
      fake.uiTree = async (...a: Parameters<FakeAdapter['uiTree']>) => (log.push('read'), read(...a));
      fake.tap = async (x: number, y: number) => (log.push('tap'), tap(x, y));
      fake.clearText = async (count: number) => (log.push('delete'), clearText(count));
      fake.typeText = async (text: string) => (log.push('type'), type(text));
      const moved = await fillField(fake, 'id:iban', 'abc', { ...FAST, clear: true });
      expect(log.slice(log.indexOf('tap') + 1, log.indexOf('type'))).toEqual(['delete', 'read']);
      expect(fake.focused?.value).toBe('abc');
      expect(moved).toMatchObject({ clear: { cleared: 2 }, readBack: { kind: 'landed' } });
    });
  });

  it('a node of another role whose value TOOK the text is an input whatever its role: no not-input finding', async () => {
    resetLayout();
    const search = el({ role: 'other', identifier: 'search', value: null });
    const fake = new FakeAdapter({ s: screen(search) }, 's');
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      const live = fake.live().children[0];
      live.value = (live.value ?? '') + text;
    };
    const result = await fillField(fake, 'id:search', 'milk', FAST);
    expect(result).toMatchObject({ role: 'other', readBack: { kind: 'landed' }, notInput: undefined });
  });

  it('a non-input whose value never changes is NOT the field: no throw, no delete, readBack not-taken, the input named', async () => {
    resetLayout();
    const fake = new FakeAdapter(
      { s: screen(node({ role: 'text', identifier: 'title', value: 'Meno', rect: { x: 0, y: 0, width: 100, height: 10 } }), el({ role: 'textfield', identifier: 'name' })) },
      's',
    );
    const appended = await fillField(fake, 'id:title', 'e', FAST);
    expect(appended).toMatchObject({ role: 'text', readBack: { kind: 'not-taken' }, notInput: { input: expect.objectContaining({ identifier: 'name' }) } });
    const cleared = await fillField(fake, 'id:title', 'abc', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([]);
    expect(cleared).toMatchObject({ clear: 'unmeasured', readBack: { kind: 'not-taken' } });
  });

  it('a label whose value changes on focus (`Name` → `Name*`) is not the field: no delete into the focused one, not-taken', async () => {
    resetLayout();
    const label = node({ role: 'text', identifier: 'name_label', value: 'Name', rect: { x: 0, y: 0, width: 100, height: 10 } });
    const field = node({ role: 'textfield', identifier: 'name', value: 'jan.novak', rect: { x: 0, y: 20, width: 100, height: 10 } });
    const fake = new FakeAdapter({ s: screen(label, field) }, 's');
    const liveField = () => fake.live().children[1];
    fake.onTap = (_id, self) => {
      self.live().children[0].value = 'Name*';
      self.focused = liveField();
    };
    const result = await fillField(fake, 'id:name_label', 'abc', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([]);
    expect(liveField().value).toBe('jan.novakabc');
    expect(result).toMatchObject({ clear: 'unmeasured', readBack: { kind: 'not-taken' }, notInput: { input: expect.objectContaining({ identifier: 'name' }) } });
  });

  it('a non-input showing its own `55` again after the retype: worded as unchanged, never bare equal counts (D79)', async () => {
    resetLayout();
    const title = node({ role: 'text', identifier: 'title', value: '55', rect: { x: 0, y: 0, width: 100, height: 10 } });
    const fake = new FakeAdapter({ s: screen(title, el({ role: 'textfield', identifier: 'name' })) }, 's');
    const live = () => fake.live().children[0];
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      live().value = fake.typed.length === 1 ? `55${text}` : '55';
    };
    await expect(fillField(fake, 'id:title', '55', { ...FAST, clear: true })).rejects.toThrow(
      /^fill: typed 2 characters \(after one wipe and retype\) but the field shows 2 — the field did not change: the typing did not reach it, or the field refused it \(content withheld from this error\); the matched node is role text/,
    );
    expect(fake.typed).toEqual(['55', '55']);
  });

  it('a non-input that shows the typed text but never exactly the value fails after the retry, and the error names the input it is not', async () => {
    resetLayout();
    const title = node({ role: 'text', identifier: 'title', value: null, rect: { x: 0, y: 0, width: 100, height: 10 } });
    const fake = new FakeAdapter({ s: screen(title, el({ role: 'textfield', identifier: 'name' })) }, 's');
    const live = () => fake.live().children[0];
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      live().value = (live().value ?? '') + text + '!';
    };
    fake.clearText = async (count: number) => {
      fake.deletes.push(count);
      live().value = (live().value ?? '').slice(0, -count) || null;
    };
    await expect(fillField(fake, 'id:title', 'abc', { ...FAST, clear: true })).rejects.toThrow(
      /^fill: typed 3 characters \(after one wipe and retype\) but the field shows 4 \(content withheld from this error\); the matched node is role text, not a textfield — .* the nearest input is textfield id:"name"/,
    );
    expect(fake.deletes).toEqual([4]);
  });

  it('a clear ALONE on a label with no value sends no delete and says so — not an empty field', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    const result = await fillField(fake, 'text:"IBAN*"', '', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([]);
    expect(inputOf(fake)?.value).toBe('XX12345');
    expect(result).toMatchObject({ role: 'text', clear: 'unmeasured', readBack: { kind: 'nothing-typed' } });
  });

  it('an input-like node of another role (an iOS search field reads `other`) with clear still ends as the value: the retry wipes it', async () => {
    resetLayout();
    const search = el({ role: 'other', identifier: 'search', value: 'old' });
    const fake = new FakeAdapter({ s: screen(search) }, 's');
    const live = () => fake.live().children[0];
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      live().value = (live().value ?? '') + text;
    };
    fake.clearText = async (count: number) => {
      fake.deletes.push(count);
      live().value = (live().value ?? '').slice(0, -count) || null;
    };
    const result = await fillField(fake, 'id:search', 'milk', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([7]);
    expect(live().value).toBe('milk');
    expect(result).toMatchObject({ role: 'other', clear: 'unmeasured', readBack: { kind: 'landed' }, notInput: undefined });
  });

  it('the identity fallback does not read a NEXT screen whose field shares the id and rect', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    const next = node({
      role: 'container',
      rect: { x: 0, y: 0, width: 402, height: 874 },
      children: [
        node({ role: 'textfield', identifier: 'TextFieldWithComponentStyle', value: 'DE89370400440532013000', rect: { x: 26, y: 366, width: 350, height: 30 } }),
        node({ role: 'button', identifier: 'confirm', rect: { x: 26, y: 600, width: 350, height: 40 } }),
      ],
    });
    (fake as unknown as { screens: Record<string, UiNode> }).screens.next = next;
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      await origType(text);
      fake.current = 'next';
    };
    const result = await fillField(fake, 'role:textfield value:"XX12345"', 'abc', { ...FAST, clear: true });
    expect(result).toMatchObject({ readBack: { kind: 'lost', why: 'screen-changed' } });
  });

  it('the screen\'s ids change while typing (an inline error goes, a notice comes): readBack lost, screen-changed — not no-value, no not-input finding', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    const children = () => fake.live().children;
    children().push(node({ role: 'text', identifier: 'iban_input_error', label: 'Invalid IBAN', rect: { x: 26, y: 400, width: 350, height: 15 } }));
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      await origType(text);
      const at = children().findIndex((n) => n.identifier === 'iban_input_error');
      children().splice(at, 1, node({ role: 'text', identifier: 'iban_notice', label: 'Check the IBAN', rect: { x: 26, y: 400, width: 350, height: 15 } }));
    };
    const result = await fillField(fake, 'role:textfield value:"XX12345"', 'DE89370400440532013000', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([7]);
    expect(inputOf(fake)?.value).toBe('DE89370400440532013000');
    expect(result).toMatchObject({ role: 'textfield', clear: { cleared: 7 }, readBack: { kind: 'lost', why: 'screen-changed' }, notInput: undefined });
    expect(judgeFill(result)).toMatchObject({ did: 'typed', reasons: [{ code: 'lost', why: 'screen-changed' }], caveats: [] });
  });

  it('counts are singular for one: `1 character` in the clear-twice error', async () => {
    resetLayout();
    const fake = new FakeAdapter({ s: screen(el({ role: 'textfield', identifier: 'pin', value: 'xyz' })) }, 's');
    fake.clearText = async (count: number) => {
      fake.deletes.push(count);
      const f = fake.live().children[0];
      f.value = (f.value ?? '').slice(0, -1);
    };
    await expect(fillField(fake, 'id:pin', '', { ...FAST, clear: true })).rejects.toThrow('fill: field still shows 1 character after clearing twice');
  });

  it('a first read after typing that misses the field, then one that finds it with no value: no-value, no `lost`', async () => {
    const fake = idbFloatingLabelFake('IBAN*', null);
    const real = fake.uiTree.bind(fake);
    let typed = false;
    let hidden = false;
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      await origType(text);
      typed = true;
    };
    fake.uiTree = async () => {
      const tree = await real();
      if (!typed || hidden) return tree;
      hidden = true;
      return { ...tree, children: tree.children.filter((n) => n.role !== 'text') };
    };
    const result = await fillField(fake, 'text:"IBAN*"', 'DE89', FAST);
    expect(hidden).toBe(true);
    expect(result.readBack.kind).toBe('no-value');
    expect(result.readBack).toEqual({ kind: 'no-value' });
  });

  describe('a clear whose read after the delete does not find the field', () => {
    const probe = () => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
      const input = () => fake.live().children.find((n) => n.role === 'textfield')!;
      fake.clearText = async (count: number) => {
        fake.deletes.push(count);
        const f = input();
        f.value = (f.value ?? '').slice(0, -5) || null;
        f.rect = { ...f.rect, y: 200 };
      };
      return { fake, input };
    };

    it('a clear alone is NOT verified: readBack lost, unmatched — never a verified empty field', async () => {
      const { fake, input } = probe();
      const result = await fillField(fake, 'role:textfield value:"XX12345"', '', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([7]);
      expect(input().value).toBe('XX');
      expect(result).toMatchObject({ role: 'textfield', clear: { cleared: 0, deletes: 7 }, readBack: { kind: 'lost', why: 'unmatched' }, notInput: undefined });
      expect(judgeFill(result)).toMatchObject({ did: 'cleared', sent: { what: 'deletes', n: 7 }, reasons: [{ code: 'lost', why: 'unmatched' }] });
    });

    it('with a value, the read-back decides: not landed, and still lost — the clear said in the deletes it sent', async () => {
      const { fake } = probe();
      const result = await fillField(fake, 'role:textfield value:"XX12345"', 'DE89', { ...FAST, clear: true });
      expect(result).toMatchObject({ clear: { cleared: 0, deletes: 7 }, readBack: { kind: 'lost' } });
      expect(judgeFill(result)).toMatchObject({ did: 'typed', sent: { what: 'deletes', n: 7 } });
      expect(fillReply(result, 'role:textfield value:"XX12345"')).toBe(
        'Typed 4 characters into role:textfield value:"XX12345" (7 deletes sent) — NOT verified: the field could not be found again (the selector no longer matches it)',
      );
    });
  });

  it('a lost read-back carries its reason into the verdict — a lost without one does not compile', () => {
    expect(judgeFill({ role: 'textfield', typed: 3, readBack: { kind: 'lost', why: 'unmatched' } }).reasons).toEqual([{ code: 'lost', why: 'unmatched' }]);
    expect(judgeFill({ role: 'textfield', typed: 3, readBack: { kind: 'lost', why: 'screen-changed' } }).reasons).toEqual([{ code: 'lost', why: 'screen-changed' }]);
    // @ts-expect-error — the reason is part of the kind: a `lost` read-back cannot be built without it.
    const reasonless: ReadBack = { kind: 'lost' };
    expect(reasonless.kind).toBe('lost');
  });

  it('a node that IS found but shows no value is still no-value, with no `lost`', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    const result = await fillField(fake, 'text:"IBAN*"', 'DE89', FAST);
    expect(result.readBack.kind).toBe('no-value');
    expect(result.readBack).toEqual({ kind: 'no-value' });
  });

  it('the identity fallback is asked after typing onto plain text by a value selector: the read after focus guards it', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX');
    const result = await fillField(fake, 'role:textfield value:"XX"', 'abc', FAST);
    expect(inputOf(fake)?.value).toBe('XXabc');
    expect(result).toMatchObject({ readBack: { kind: 'landed' } });
  });

  it('a value after a clear that never reaches the field: the earlier text is the cleared one — worded "did not change"', async () => {
    resetLayout();
    const fake = new FakeAdapter({ form: screen(node({ role: 'textfield', identifier: 'iban', value: 'XX', rect: { x: 26, y: 366, width: 350, height: 30 } })) }, 'form');
    fake.typeText = async (text: string) => void fake.typed.push(text);
    await expect(fillField(fake, 'id:iban', 'abc', { ...FAST, clear: true })).rejects.toThrow(/the field did not change/);
    expect(fake.deletes).toEqual([2]);
  });

  it.each([
    ['reformats it', 'XX 1'],
    ['masks it', '••'],
  ] as const)('typed onto plain text that focus %s, its count and earlier text are as before the tap: the reply is the one a sole id gives', async (_name, onFocus) => {
    const outcomeOf = async (target: string) => {
      resetLayout();
      const fake = new FakeAdapter({ form: screen(node({ role: 'textfield', identifier: 'iban', label: 'IBAN', value: 'XX', rect: { x: 26, y: 366, width: 350, height: 30 } })) }, 'form');
      fake.onTap = (_id, self) => {
        self.live().children[0].value = onFocus;
      };
      fake.typeText = async (text: string) => void fake.typed.push(text);
      const error = await fillField(fake, target, 'abc', FAST).catch((e: unknown) => e);
      return error instanceof Error ? error.message.replace(target, '<target>') : error;
    };
    const bySoleId = await outcomeOf('id:iban');
    expect(bySoleId).toMatch(/^fill: typed 3 characters but the field shows/);
    expect(await outcomeOf('label:IBAN')).toBe(bySoleId);
  });

  describe('sameField matches exactly one node of the same role, id and rect', () => {
    const at = { x: 26, y: 366, width: 350, height: 30 };
    const fill = (extra: UiNode) => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
      fake.live().children.push(extra);
      return fillField(fake, 'role:textfield value:"XX12345"', 'DE89', { ...FAST, clear: true });
    };
    it('a second twin (same role, id, rect) makes it refuse: NOT verified', async () => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
      fake.live().children.push(node({ role: 'textfield', identifier: 'TextFieldWithComponentStyle', value: 'other', rect: { ...at } }));
      const result = await fillField(fake, 'role:textfield value:"XX12345"', 'DE89', { ...FAST, clear: true });
      expect(result).toMatchObject({ readBack: { kind: 'lost', why: 'unmatched' } });
    });
    it('a node at the same rect with another role, or another id, is not a twin: verified', async () => {
      expect((await fill(node({ role: 'text', identifier: 'TextFieldWithComponentStyle', rect: { ...at } }))).readBack.kind).toBe('landed');
      expect((await fill(node({ role: 'textfield', identifier: 'other_id', rect: { ...at } }))).readBack.kind).toBe('landed');
    });
  });

  it('the nearest input is named by its identifier only — never its label or value, which may be a credential', async () => {
    resetLayout();
    const fake = new FakeAdapter(
      {
        s: screen(
          node({ role: 'text', identifier: 'pw_label', label: 'Password', rect: { x: 0, y: 0, width: 100, height: 10 } }),
          node({ role: 'textfield', identifier: null, label: 'hunter2', value: 'hunter2', rect: { x: 0, y: 20, width: 100, height: 10 } }),
          node({ role: 'textfield', identifier: 'collapsed', rect: { x: 50, y: 0, width: 0, height: 10 } }),
        ),
      },
      's',
    );
    const result = await fillField(fake, 'id:pw_label', 'x', FAST);
    expect(result.notInput).toEqual({ input: { identifier: null, rect: { x: 0, y: 20, width: 100, height: 10 }, overlaps: false } });
    const sentence = wordingOf(judgeFill(result)).caveats.join('\n');
    expect(sentence).not.toContain('hunter2');
    expect(sentence).toContain('the nearest input is textfield at 0,20 100x10');
  });

  it('the not-input finding reuses the read-back\'s tree; only a fill with no read at all reads one', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++, real());
    await fillField(fake, 'text:"IBAN*"', 'a', FAST);
    expect(reads).toBe(5);
    reads = 0;
    await fillField(fake, 'text:"IBAN*"', '', FAST);
    expect(reads).toBe(3);
  });

  it('a dropped clear re-cleared on its second pass still reports what the field held when the clear BEGAN', async () => {
    const fake = formFake('2.50');
    let swallow = 1;
    const origClear = fake.clearText.bind(fake);
    fake.clearText = async (count: number) => {
      if (swallow-- > 0) return origClear(Math.max(0, count - 2));
      return origClear(count);
    };
    const result = await fillField(fake, { id: 'amount_input' }, '7', { ...FAST, clear: true });
    expect(result.clear).toMatchObject({ cleared: 4 });
  });

  it('Android: an EditText resolved directly is verified, says what it cleared, and carries no finding', async () => {
    const fake = formFake('2.50');
    const result = await fillField(fake, { id: 'amount_input' }, '7', { ...FAST, clear: true });
    expect(result).toEqual({ note: undefined, keyboardHidden: undefined, maskedAppend: undefined, role: 'textfield', typed: 1, clear: { cleared: 4, deletes: 4, end: { kind: 'empty' } }, readBack: { kind: 'landed' }, notInput: undefined });
  });
});

function hintedField(content: string, { hint = 'Last name', named = false } = {}) {
  resetLayout();
  const field = el({ role: 'textfield', identifier: 'last_name', value: content || hint, ...(named ? { placeholder: hint } : {}) });
  const fake = new FakeAdapter({ form: screen(field) }, 'form');
  let real = content;
  const show = () => {
    if (fake.focused) fake.focused.value = real === '' ? hint : real;
  };
  fake.typeText = async (t: string) => {
    fake.typed.push(t);
    real += t;
    show();
  };
  fake.clearText = async (n: number) => {
    fake.deletes.push(n);
    real = real.slice(0, Math.max(0, real.length - n));
    show();
  };
  return { fake, real: () => real };
}

describe('fillField — a field that shows its hint or placeholder as its value (2026-10-09)', () => {
  describe('the source names no placeholder (API 33 dump, idb): the unchanged delete round', () => {
    it('clear + value on a field holding "Q": one round deletes it, the next finds the hint unchanged, the value is typed and lands', async () => {
      const { fake, real } = hintedField('Q');
      const result = await fillField(fake, { id: 'last_name' }, 'Probe', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([1, 9]);
      expect(fake.typed).toEqual(['Probe']);
      expect(real()).toBe('Probe');
      expect(result).toMatchObject({ clear: { cleared: 0, deletes: 10, end: { kind: 'unchanged', shows: 9 } }, readBack: { kind: 'landed' } });
      expect(fillReply(result, 'id:last_name')).toBe('Filled id:last_name (5 characters)');
    });

    it('a clear ALONE on the EMPTY field: no throw — a clear that sent its deletes, NOT verified, naming hint and deaf field alike', async () => {
      const { fake, real } = hintedField('');
      const result = await fillField(fake, { id: 'last_name' }, '', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([9]);
      expect(real()).toBe('');
      expect(result).toMatchObject({ clear: { cleared: 0, deletes: 9, end: { kind: 'unchanged', shows: 9 } }, readBack: { kind: 'nothing-typed' } });
      expect(judgeFill(result)).toMatchObject({ did: 'cleared', sent: { what: 'deletes', n: 9 }, reasons: [{ code: 'clear-unchanged', shows: 9 }] });
      expect(fillReply(result, 'id:last_name')).toBe(
        'Cleared id:last_name (9 deletes sent) — NOT verified: the field still shows 9 characters that the deletes did not change — ' +
          'its hint or placeholder (shown while empty), or a field that ignores deletes',
      );
    });

    it('a clear ALONE on a field holding "Probe": deleted, then the hint unchanged — same unverified clear', async () => {
      const { fake, real } = hintedField('Probe');
      const result = await fillField(fake, { id: 'last_name' }, '', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([5, 9]);
      expect(real()).toBe('');
      expect(result).toMatchObject({ clear: { cleared: 0, deletes: 14, end: { kind: 'unchanged', shows: 9 } } });
      expect(fillReply(result, 'id:last_name')).toMatch(/^Cleared id:last_name \(14 deletes sent\) — NOT verified: the field still shows 9 characters/);
    });

    it('an emptied field is not "unchanged": a clear that empties in one round ends `empty`', async () => {
      const fake = formFake('2.50');
      const result = await fillField(fake, { id: 'amount_input' }, '', { ...FAST, clear: true });
      expect(result.clear).toMatchObject({ end: { kind: 'empty' } });
      expect(judgeFill(result).did).toBe('filled');
    });
  });

  describe('the source names the placeholder (WDA placeholderValue, a dump hint): a value equal to it is empty', () => {
    it('clear + value on the EMPTY field: no delete at all, typed, landed', async () => {
      const { fake, real } = hintedField('', { hint: 'Company', named: true });
      const result = await fillField(fake, { id: 'last_name' }, 'Acme', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([]);
      expect(real()).toBe('Acme');
      expect(result).toMatchObject({ clear: { cleared: 0 }, readBack: { kind: 'landed' } });
      expect(result.clear).toMatchObject({ end: { kind: 'empty' } });
    });

    it("clear + value on WDA's empty search field: no delete, typed, Filled, no not-input", async () => {
      const tree = parseWdaSourceValue({
        type: 'Window',
        rect: { x: 0, y: 0, width: 402, height: 874 },
        children: [
          { type: 'SearchField', rawIdentifier: 'accounts.detail.search_field', value: 'Search', placeholderValue: 'Search', isVisible: '1', isEnabled: '1', rect: { x: 14, y: 67, width: 322, height: 48 } },
        ],
      });
      const fake = new FakeAdapter({ detail: tree }, 'detail');
      let real = '';
      fake.typeText = async (t: string) => {
        fake.typed.push(t);
        real += t;
        if (fake.focused) fake.focused.value = real;
      };
      const result = await fillField(fake, 'id:accounts.detail.search_field', 'Loan', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([]);
      expect(fake.typed).toEqual(['Loan']);
      expect(result).toMatchObject({ role: 'textfield', clear: { cleared: 0 }, readBack: { kind: 'landed' } });
      expect(result.notInput).toBeUndefined();
      expect(fillReply(result, 'id:accounts.detail.search_field')).toBe('Filled id:accounts.detail.search_field (4 characters)');
    });

    it('clear + value on a field holding "Zed": one round, stopped by the placeholder, no deletes into the empty field', async () => {
      const { fake, real } = hintedField('Zed', { hint: 'First name', named: true });
      await fillField(fake, { id: 'last_name' }, 'Ann', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([3]);
      expect(real()).toBe('Ann');
    });

    it('a clear ALONE on a field showing only its placeholder: nothing deleted, and NOT verified — empty, or holding that text', async () => {
      const { fake } = hintedField('', { hint: 'Company', named: true });
      const result = await fillField(fake, { id: 'last_name' }, '', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([]);
      expect(result).toMatchObject({ clear: { cleared: 0, end: { kind: 'empty', placeholder: 'shown' } }, readBack: { kind: 'nothing-typed' } });
      expect(fillReply(result, 'id:last_name')).toBe(
        "Focused id:last_name — NOT verified: the field shows exactly its placeholder's text — empty, or holding that very text; the tree cannot tell which",
      );
    });

    it('a clear ALONE that deleted INTO the placeholder saw the field empty: verified', async () => {
      const { fake } = hintedField('Zed', { hint: 'Company', named: true });
      const result = await fillField(fake, { id: 'last_name' }, '', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([3]);
      expect(fillReply(result, 'id:last_name')).toBe('Filled id:last_name (0 characters, cleared 3 characters first)');
    });

    it('without clear, a placeholder is not content: nothing typed does not pass for a substring of it; a value EQUAL to it is not verified', async () => {
      const { fake } = hintedField('', { hint: 'Search', named: true });
      fake.typeText = async (t: string) => {
        fake.typed.push(t);
      };
      await expect(fillField(fake, { id: 'last_name' }, 'ear', FAST)).rejects.toThrow(/^fill: typed 3 characters but the field shows 6/);
      const same = hintedField('', { hint: 'Search', named: true });
      await expect(fillField(same.fake, { id: 'last_name' }, 'Search', FAST)).resolves.toMatchObject({ readBack: { kind: 'placeholder' } });
    });

    it('the clear-fill retry wipes what the field HOLDS: a field showing only its placeholder gets no deletes', async () => {
      const { fake, real } = hintedField('', { hint: 'Company', named: true });
      const origType = fake.typeText.bind(fake);
      let drop = 1;
      fake.typeText = async (t: string) => {
        if (drop-- > 0) return void fake.typed.push(t);
        return origType(t);
      };
      await fillField(fake, { id: 'last_name' }, 'Acme', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([]);
      expect(fake.typed).toEqual(['Acme', 'Acme']);
      expect(real()).toBe('Acme');
    });
  });

  describe('without clear, a field that never changed is no fill, though its earlier text holds the value (D63)', () => {
    const dropsEveryKey = (fake: FakeAdapter) => {
      fake.typeText = async (t: string) => {
        fake.typed.push(t);
      };
    };

    it('a prefilled field that drops every key: did not change', async () => {
      const { fake, real } = hintedField('Hello world');
      dropsEveryKey(fake);
      await expect(fillField(fake, { id: 'last_name' }, 'world', FAST)).rejects.toThrow(/^fill: typed 5 characters but the field shows 11 — the field did not change/);
      expect(fake.typed).toEqual(['world']);
      expect(fake.deletes).toEqual([]);
      expect(real()).toBe('Hello world');
    });

    it('an empty field whose UNNAMED placeholder holds the value: did not change', async () => {
      const { fake } = hintedField('', { hint: 'Search' });
      dropsEveryKey(fake);
      await expect(fillField(fake, { id: 'last_name' }, 'ear', FAST)).rejects.toThrow(/^fill: typed 3 characters but the field shows 6 — the field did not change/);
      expect(fake.typed).toEqual(['ear']);
    });
  });

  describe('a masked field whose hint read as text before typing (inferred from the plain EditText, not seen on a device)', () => {
    const hintedPassword = (drop = 0) => {
      resetLayout();
      const fake = new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'pw', value: 'Password' })) }, 'form');
      let n = 0;
      fake.typeText = async (t: string) => {
        fake.typed.push(t);
        n += t.length - drop;
        if (fake.focused) fake.focused.value = '•'.repeat(n);
      };
      return fake;
    };

    it('the hint is not held bullets: a fill that landed passes (it read `typed 6 but the field shows 6 … it held 8 after focus`)', async () => {
      await expect(fillField(hintedPassword(), { id: 'pw' }, 'secret', FAST)).resolves.toMatchObject({ readBack: { kind: 'landed' }, maskedAppend: undefined });
    });

    it('a NAMED placeholder is an empty field before the tap, so the post-focus re-read runs and sees an autofill on focus', async () => {
      resetLayout();
      const fake = new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'pw', value: 'Password', placeholder: 'Password' })) }, 'form');
      const origTap = fake.tap.bind(fake);
      fake.tap = async (x: number, y: number) => {
        await origTap(x, y);
        if (fake.focused) fake.focused.value = '•'.repeat(8);
      };
      appendBullets(fake);
      await expect(fillField(fake, { id: 'pw' }, 'secret', FAST)).resolves.toMatchObject({ readBack: { kind: 'landed' }, maskedAppend: { held: 8 } });
    });

    describe('a placeholder of four bullets (measured on iOS 27.0, WebDriverAgent; ADR 0043, the A192 amendment)', () => {
      const dots = (value: string) => {
        resetLayout();
        return new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'pw', value, placeholder: '••••', secure: true })) }, 'form');
      };
      const masking = (fake: FakeAdapter, held: number, dropped = 0) => {
        fake.typeText = async (text: string) => {
          const count = held + text.length - dropped;
          if (fake.focused) fake.focused.value = '•'.repeat(count === 0 ? 4 : count);
        };
        return fake;
      };

      it('empty, six characters typed: landed, no append said', async () => {
        await expect(fillField(masking(dots('••••'), 0), { id: 'pw' }, 'secret', FAST)).resolves.toMatchObject({ readBack: { kind: 'landed' }, maskedAppend: undefined });
      });

      it('a dropped key: the error does not say the field held nothing, the tree could not tell', async () => {
        await expect(fillField(masking(dots('••••'), 0, 1), { id: 'pw' }, 'secret', FAST)).rejects.toThrow(
          'fill: typed 6 characters but the field shows 5 (masked field — compared by length; it held 0 or 4 after focus, its placeholder reading the same)',
        );
        await expect(fillField(masking(dots('••••'), 0, 1), { id: 'pw' }, 'secret', { ...FAST, clear: true })).rejects.toThrow('but the field shows 5 (masked field — compared by length)');
      });

      it.each([
        ['the mask the source names is another character: the field held nothing', '****', '•', 'it held 0 after focus)'],
        ['the placeholder is that mask', '••••', '•', 'it held 0 or 4 after focus, its placeholder reading the same)'],
        ['the source names no mask', '****', undefined, 'it held 0 or 4 after focus, its placeholder reading the same)'],
      ])('a dropped key, %s', async (_case, placeholder, maskChar, held) => {
        resetLayout();
        const fake = new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'pw', value: placeholder, placeholder, maskChar, secure: true })) }, 'form');
        await expect(fillField(masking(fake, 0, 1), { id: 'pw' }, 'secret', FAST)).rejects.toThrow(`(masked field — compared by length; ${held}`);
      });

      it('four characters held already: the reading outgrows the typing, so the append is said', async () => {
        await expect(fillField(masking(dots('••••'), 4), { id: 'pw' }, 'secret', FAST)).resolves.toMatchObject({ readBack: { kind: 'landed' }, maskedAppend: { held: 4 } });
      });

      it.each([[2], [4]])('%i characters typed and all dropped: the placeholder again, never landed', async (length) => {
        await expect(fillField(masking(dots('••••'), 0, length), { id: 'pw' }, 'x'.repeat(length), FAST)).resolves.toMatchObject({ readBack: { kind: 'placeholder' }, maskedAppend: undefined });
      });
    });

    it.each([[true], [false]])('a word placeholder that stays, as many characters typed as it has (clear: %s): not landed', async (clear) => {
      resetLayout();
      const fake = new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'pw', value: 'Password', placeholder: 'Password', secure: true })) }, 'form');
      fake.typeText = async () => {};
      await expect(fillField(fake, { id: 'pw' }, 'hunter22', { ...FAST, clear })).rejects.toThrow('typed 8 characters');
    });

    it('a dropped keystroke still fails, counted from nothing held', async () => {
      await expect(fillField(hintedPassword(1), { id: 'pw' }, 'secret', FAST)).rejects.toThrow(
        'fill: typed 6 characters but the field shows 5 (masked field — compared by length; it held 0 after focus)',
      );
    });
  });
});

describe('fillField — the mismatch error says what differs, without content (2026-10-09)', () => {
  const transforming = (held: string | null, transform: (s: string) => string) => {
    resetLayout();
    const fake = new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'notes', value: held })) }, 'form');
    fake.typeText = async (t: string) => {
      fake.typed.push(t);
      if (fake.focused) fake.focused.value = transform((fake.focused.value ?? '') + t);
    };
    return fake;
  };
  const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const failureOf = async (p: Promise<unknown>) => ((await p.catch((e: unknown) => e)) as Error).message;

  it('auto-capitalised, no clear: equal lengths, and the error says only the case differs, at how many characters — no content', async () => {
    const message = await failureOf(fillField(transforming(null, capitalise), { id: 'notes' }, 'hello', FAST));
    expect(message).toBe(
      'fill: typed 5 characters but the field shows 5 — the typed text is there but for letter case, 1 character differing: ' +
        'the app transformed the input (auto-capitalisation?); content withheld from this error',
    );
    expect(message).not.toMatch(/hello/i);
  });

  it('with clear: the same, after the retry (which the app transforms again)', async () => {
    const fake = transforming('old', capitalise);
    const message = await failureOf(fillField(fake, { id: 'notes' }, 'hello world', { ...FAST, clear: true }));
    expect(fake.typed).toEqual(['hello world', 'hello world']);
    expect(message).toMatch(/^fill: typed 11 characters \(after one wipe and retype\) but the field shows 11 — the typed text is there but for letter case, 1 character differing:/);
  });

  it('no clear onto held text: the typed text is found in the field but for case, however long the field', async () => {
    const message = await failureOf(fillField(transforming('Note: ', (s) => s.toUpperCase()), { id: 'notes' }, 'hi there', FAST));
    expect(message).toMatch(/^fill: typed 8 characters but the field shows 14 — the typed text is there but for letter case, 7 characters differing:/);
  });

  it('no clear: of several runs that match but for case, the closest one is counted', async () => {
    const fake = transforming('HELLO ', (s) => s.replace(/hello$/, 'Hello'));
    const message = await failureOf(fillField(fake, { id: 'notes' }, 'hello', FAST));
    expect(message).toMatch(/^fill: typed 5 characters but the field shows 11 — the typed text is there but for letter case, 1 character differing:/);
  });

  it('with clear the field must EQUAL the value: a longer field holding it but for case is a length difference, not a case one', async () => {
    const message = await failureOf(fillField(transforming(null, (s) => `Re: ${capitalise(s)}`), { id: 'notes' }, 'hello', { ...FAST, clear: true }));
    expect(message).toBe('fill: typed 5 characters (after one wipe and retype) but the field shows 9 (content withheld from this error)');
  });

  it('a masked field with clear says it compared by length, and names no held count (the clear emptied it)', async () => {
    resetLayout();
    const fake = new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'pw', value: '••••' })) }, 'form');
    appendBullets(fake, 1);
    const message = await failureOf(fillField(fake, { id: 'pw' }, 'secret', { ...FAST, clear: true }));
    expect(message).toBe('fill: typed 6 characters (after one wipe and retype) but the field shows 5 (masked field — compared by length)');
  });

  it('same length, more than case (autocorrect `teh` → `the`): how many characters differ', async () => {
    const message = await failureOf(fillField(transforming(null, (s) => s.replace('teh', 'the')), { id: 'notes' }, 'teh', FAST));
    expect(message).toBe(
      'fill: typed 3 characters but the field shows 3 — as many characters as were typed, 2 differing: ' +
        'the app transformed the input (autocorrect, smart punctuation, a mask?); content withheld from this error',
    );
  });

  it('a field that adds a `.` between thousands is filled, the point said as a caveat', async () => {
    const result = await fillField(transforming(null, (s) => s.replace(/\./g, '').replace(/^(\d)(\d{3})$/, '$1.$2')), { id: 'notes' }, '1234', FAST);
    expect(result).toMatchObject({ readBack: { kind: 'landed' }, reformatted: { added: 1, point: '.' } });
    expect(fillReply(result, 'id:notes')).toBe(
      "Filled id:notes (4 characters)\n⚠ the field shows them reformatted: 1 separator added — it added '.': check it is a thousands separator, not a decimal point",
    );
  });

  it('a cents mask that inserts a decimal point fails separated: every typed character there, the check, the remedy', async () => {
    const message = await failureOf(fillField(transforming(null, (s) => s.replace(/^(\d{3})(\d+)$/, '$1.$2')), { id: 'notes' }, '12345', FAST));
    expect(message).toBe(
      'fill: typed 5 characters but the field shows 6 — every typed character is there, in order, with 1 separator added (spaces or . , - /) ' +
        "that the fill does not take for the field's grouping (a decimal point or a sign, mixed or trailing marks, groups of one, a word split by autocorrect): " +
        'check the field holds the value you meant — a cents mask shows a typed 1234 as 12.34 — and if it does, type the value as the field shows it; ' +
        'content withheld from this error',
    );
    expect(message).not.toContain('12345');
    expect(message).not.toContain('123.45');
  });
});

describe('fillField — a textfield whose null value is empty: a dropped fill is a mismatch (2026-10-09)', () => {
  const digitsOnly = () => {
    const fake = formFake(null);
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      const kept = text.replace(/\D/g, '');
      if (fake.focused && kept !== '') fake.focused.value = (fake.focused.value ?? '') + kept;
    };
    return fake;
  };
  const failureOf = async (p: Promise<unknown>) => (await p.catch((e: unknown) => e)) as Error & { fillValue?: string };

  it('`abc` into the empty digits-only field: typed 3 but the field shows 0 — did not change; a did-not-land FillValueFailure, after the five value rounds', async () => {
    const fake = digitsOnly();
    sleeps.length = 0;
    const error = await failureOf(fillField(fake, { id: 'amount_input' }, 'abc', FAST));
    expect(error).toMatchObject({ name: 'FillValueFailure', fillValue: 'did-not-land' });
    expect(error.message).toBe(
      'fill: typed 3 characters but the field shows 0 — the field did not change: the typing did not reach it, or the field refused it (content withheld from this error)',
    );
    expect(sleeps.slice(sleeps.indexOf(DEFAULT_FOCUS_DELAY_MS) + 1)).toEqual([2, 2, 2, 2]);
  });

  it('with clear: no delete (nothing held), one retype, then the same mismatch', async () => {
    const fake = digitsOnly();
    const error = await failureOf(fillField(fake, { id: 'amount_input' }, 'abc', { ...FAST, clear: true }));
    expect(fake.deletes).toEqual([]);
    expect(fake.typed).toEqual(['abc', 'abc']);
    expect(error.message).toMatch(/^fill: typed 3 characters \(after typing it once more\) but the field shows 0 — the field did not change/);
  });

  it('digits into the same field still land', async () => {
    const result = await fillField(digitsOnly(), { id: 'amount_input' }, '250', FAST);
    expect(result.readBack).toEqual({ kind: 'landed' });
  });

  it('a field whose text appears late (empty for the first reads) still gets the polls, and lands', async () => {
    const fake = formFake(null);
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      reads = 0;
      const field = fake.focused;
      fake.uiTree = async () => {
        if (++reads === 3 && field) field.value = text;
        return real();
      };
    };
    const result = await fillField(fake, { id: 'amount_input' }, '250', FAST);
    expect(reads).toBe(3);
    expect(result.readBack).toEqual({ kind: 'landed' });
  });

  it('a non-input that shows no value is still `no-value` (the iOS floating-label fill, unchanged)', async () => {
    const result = await fillField(idbFloatingLabelFake('IBAN*', null), 'text:"IBAN*"', 'DE89', FAST);
    expect(result).toMatchObject({ role: 'text', readBack: { kind: 'no-value' } });
  });
});

describe('fillField — the review probes of the hint-aware clear (2026-10-09)', () => {
  it('A: a MASKED field the deletes and the typing never reach (the focus tap missed) fails as clear-twice — bullets are no hint', async () => {
    resetLayout();
    const fake = new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'pw', value: '••••••••' })) }, 'form');
    fake.onTap = (_id, self) => {
      self.focused = undefined;
    };
    await expect(fillField(fake, { id: 'pw' }, 'newpass1', { ...FAST, clear: true })).rejects.toThrow('fill: field still shows 8 characters after clearing twice');
    expect(fake.deletes).toEqual([8, 8]);
    expect(fake.typed).toEqual([]);
  });

  it('B: clear + a value EQUAL to the named placeholder, the typing dropped: the field shows the placeholder — NOT verified', async () => {
    const { fake, real } = hintedField('Zed', { hint: 'Company', named: true });
    fake.typeText = async (t: string) => {
      fake.typed.push(t);
    };
    const result = await fillField(fake, { id: 'last_name' }, 'Company', { ...FAST, clear: true });
    expect(real()).toBe('');
    expect(result).toMatchObject({ clear: { cleared: 3 }, readBack: { kind: 'placeholder' } });
    expect(fillReply(result, 'id:last_name')).toBe(
      "Typed 7 characters into id:last_name (cleared 3 characters first) — NOT verified: the field shows exactly its placeholder's text — empty, or holding that very text; the tree cannot tell which",
    );
  });

  it('K: a clear alone that ends on the placeholder from a reading that started with it is NOT verified — `Company` may be held text', async () => {
    const { fake, real } = hintedField('Companyabc', { hint: 'Company', named: true });
    const origClear = fake.clearText.bind(fake);
    fake.clearText = async (n: number) => {
      await origClear(3);
      fake.deletes.splice(-1, 1, n);
    };
    const result = await fillField(fake, { id: 'last_name' }, '', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([10]);
    expect(real()).toBe('Company');
    expect(result).toMatchObject({ clear: { cleared: 0, deletes: 10, end: { kind: 'empty', placeholder: 'prefix' } }, readBack: { kind: 'nothing-typed' } });
    expect(fillReply(result, 'id:last_name')).toBe(
      "Cleared id:last_name (10 deletes sent) — NOT verified: the field shows exactly its placeholder's text — empty, or holding that very text; the tree cannot tell which",
    );
  });

  it('K, with a value: the exact read-back sees the held text under the typing, and the retry wipes it', async () => {
    const { fake, real } = hintedField('Companyabc', { hint: 'Company', named: true });
    const origClear = fake.clearText.bind(fake);
    let short = 1;
    fake.clearText = async (n: number) => {
      if (short-- > 0) {
        await origClear(3);
        fake.deletes.splice(-1, 1, n);
        return;
      }
      return origClear(n);
    };
    const result = await fillField(fake, { id: 'last_name' }, 'Acme', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([10, 11]);
    expect(real()).toBe('Acme');
    expect(result.readBack).toEqual({ kind: 'landed' });
  });

  it('D: no clear, the typing dropped on a field showing only its named placeholder: "did not change", never "transformed"', async () => {
    const { fake } = hintedField('', { hint: 'Search', named: true });
    fake.typeText = async (t: string) => void fake.typed.push(t);
    await expect(fillField(fake, { id: 'last_name' }, 'search', FAST)).rejects.toThrow(
      'fill: typed 6 characters but the field shows 6 — the field did not change: the typing did not reach it, or the field refused it (content withheld from this error)',
    );
  });

  it('a field that falls back to its named placeholder is never "the typed text but for case": the placeholder holds no text', async () => {
    const { fake } = hintedField('Zed', { hint: 'Company', named: true });
    fake.typeText = async (t: string) => {
      fake.typed.push(t);
      if (fake.focused) fake.focused.value = 'Company';
    };
    await expect(fillField(fake, { id: 'last_name' }, 'company', FAST)).rejects.toThrow(
      'fill: typed 7 characters but the field shows 7, exactly its placeholder: empty, or the typing turned into that text — the tree cannot tell which (content withheld from this error)',
    );
  });

  it('`search` typed over `foo`, auto-capitalised to the named placeholder `Search`: the reply names both readings, no content (D79)', async () => {
    const { fake } = hintedField('foo', { hint: 'Search', named: true });
    fake.typingDelivery = 'may-arrive-late';
    fake.typeText = async (t: string) => {
      fake.typed.push(t);
      if (fake.focused) fake.focused.value = t.charAt(0).toUpperCase() + t.slice(1);
    };
    const error: Error = await fillField(fake, { id: 'last_name' }, 'search', FAST).then(
      () => {
        throw new Error('Filled');
      },
      (e: Error) => e,
    );
    expect(fake.focused?.value).toBe('Search');
    expect(error.message).toBe(
      'fill: typed 6 characters but the field shows 6, exactly its placeholder: empty, or the typing turned into that text — ' +
        'the tree cannot tell which (content withheld from this error)',
    );
    expect(error.message).not.toMatch(/search/i);
    expect(fake.typed).toEqual(['search']);
  });

  it('D2: no clear, the typing dropped on a field holding text that matches the value but for case: "did not change"', async () => {
    const fake = formFake('Hello');
    fake.typeText = async (t: string) => void fake.typed.push(t);
    await expect(fillField(fake, { id: 'amount_input' }, 'hello', FAST)).rejects.toThrow(
      'fill: typed 5 characters but the field shows 5 — the field did not change: the typing did not reach it, or the field refused it (content withheld from this error)',
    );
  });

  it('without clear only the text typed is compared: held `HELLo` is not read as a case-transformed `hello`', async () => {
    const fake = formFake('HELLo');
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (t: string) => origType(t.replace('hello', 'hxllo'));
    await expect(fillField(fake, { id: 'amount_input' }, 'hello', FAST)).rejects.toThrow(
      'fill: typed 5 characters but the field shows 10 — as many characters as were typed, 1 differing: ',
    );
  });

  it('a partly masked read-back (`•••••t`, show-the-last-character) is said by its lengths only', async () => {
    const fake = formFake(null);
    fake.typeText = async (t: string) => {
      fake.typed.push(t);
      if (fake.focused) fake.focused.value = '•'.repeat(t.length - 1) + t.slice(-1);
    };
    await expect(fillField(fake, { id: 'amount_input' }, 'secret', FAST)).rejects.toThrow(
      'fill: typed 6 characters but the field shows 6, some of them bullets: the typing cannot be compared with them (content withheld from this error)',
    );
  });

  it('I: an unchanged reading after the deletes costs one poll cadence and one tree read more — then the late deletes are seen', async () => {
    const fake = formFake('abc');
    let pending = 0;
    let readsSince = 0;
    fake.clearText = async (n: number) => {
      fake.deletes.push(n);
      pending = n;
      readsSince = 0;
    };
    const real = fake.uiTree.bind(fake);
    let reads = 0;
    fake.uiTree = async (...a: Parameters<FakeAdapter['uiTree']>) => {
      reads++;
      if (pending > 0 && ++readsSince === 2 && fake.focused) {
        fake.focused.value = (fake.focused.value ?? '').slice(0, -pending) || null;
        pending = 0;
      }
      return real(...a);
    };
    sleeps.length = 0;
    const result = await fillField(fake, { id: 'amount_input' }, '', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([3]);
    expect(sleeps).toEqual([FAST.pollMs, DEFAULT_FOCUS_DELAY_MS, FAST.pollMs]);
    expect(reads).toBe(5);
    expect(result).toMatchObject({ clear: { cleared: 3 }, readBack: { kind: 'nothing-typed' } });
    expect(result.clear).toMatchObject({ end: { kind: 'empty' } });
  });

  it('J: clear + value on an EMPTY hinted field (the headline device case): nothing claimed deleted — the deletes went into an empty field', async () => {
    const { fake } = hintedField('');
    const result = await fillField(fake, { id: 'last_name' }, 'Probe', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([9]);
    expect(fake.typed).toEqual(['Probe']);
    expect(result).toMatchObject({ clear: { cleared: 0, deletes: 9, end: { kind: 'unchanged', shows: 9 } }, readBack: { kind: 'landed' } });
    expect(fillReply(result, 'id:last_name')).toBe('Filled id:last_name (5 characters)');
  });

  it('E: a short first round, then the hint (not a shortening of what was left): one more round, and the unchanged rule decides', async () => {
    const { fake, real } = hintedField('Probe!');
    const origClear = fake.clearText.bind(fake);
    let short = 1;
    fake.clearText = async (n: number) => {
      if (short-- > 0) {
        await origClear(3);
        fake.deletes.splice(-1, 1, n);
        return;
      }
      return origClear(n);
    };
    const result = await fillField(fake, { id: 'last_name' }, 'Ann', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([6, 3, 9]);
    expect(real()).toBe('Ann');
    expect(result).toMatchObject({ clear: { cleared: 0, deletes: 18 }, readBack: { kind: 'landed' } });
  });

  it('a third round that still changes the field without emptying it fails, and says how many rounds', async () => {
    const fake = formFake('abc');
    const readings = ['Hint A', 'Hint B', 'Hint C'];
    fake.clearText = async (n: number) => {
      fake.deletes.push(n);
      if (fake.focused) fake.focused.value = readings.shift() ?? null;
    };
    await expect(fillField(fake, { id: 'amount_input' }, '', { ...FAST, clear: true })).rejects.toThrow('fill: field still shows 6 characters after clearing 3 times');
    expect(fake.deletes).toEqual([3, 6, 6]);
  });
});

describe('fillField — a field that drops the tail of the typing gets the tail typed again', () => {
  const dropping = (fake: FakeAdapter, ...keeps: number[]) => {
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      const keep = keeps.shift() ?? text.length;
      if (fake.focused) fake.focused.value = (fake.focused.value ?? '') + text.slice(0, keep);
    };
  };

  it('types only the missing tail, once, and says so: `Filled … (9 characters, the last 6 characters typed again …)`', async () => {
    const fake = formFake(null);
    dropping(fake, 3);
    const result = await fillField(fake, { id: 'amount_input' }, 'Jan Novak', FAST);
    expect(fake.typed).toEqual(['Jan Novak', ' Novak']);
    expect(fake.focused?.value).toBe('Jan Novak');
    expect(result.retyped).toEqual([6]);
    expect(result.readBack).toEqual({ kind: 'landed' });
    expect(fillReply(result, 'id:amount_input')).toBe(
      'Filled id:amount_input (9 characters, the last 6 characters typed again after the field dropped them)',
    );
  });

  it('tells the adapter the field dropped a tail (noteDroppedTail), once, when the typing landed through the tails typed again', async () => {
    const fake = formFake(null);
    dropping(fake, 3, 3);
    await fillField(fake, { id: 'amount_input' }, 'Jan Novak', FAST);
    expect(fake.typed).toEqual(['Jan Novak', ' Novak', 'vak']);
    expect(fake.droppedTails).toEqual([3]);
  });

  const groupingAmount = (fake: FakeAdapter, keeps: number[], space = ' ') => {
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      if (!fake.focused) return;
      const keep = keeps.shift() ?? text.length;
      const raw = (fake.focused.value ?? '').replace(/[ \u00A0]/g, '') + text.slice(0, keep);
      const [whole, ...fraction] = raw.split(',');
      const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, space);
      fake.focused.value = fraction.length === 0 ? grouped : `${grouped},${fraction.join(',')}`;
    };
  };

  it('a grouping field that dropped its tail gets the tail alone, and tells the adapter (D28)', async () => {
    const fake = formFake(null);
    groupingAmount(fake, [8]);
    const result = await fillField(fake, { id: 'amount_input' }, '1234567,89', { ...FAST, clear: true });
    expect(fake.typed).toEqual(['1234567,89', '89']);
    expect(fake.deletes).toEqual([]);
    expect(fake.focused?.value).toBe('1 234 567,89');
    expect(fake.droppedTails).toEqual([2]);
    expect(fillReply(result, 'id:amount_input')).toBe(
      'Filled id:amount_input (10 characters, the last 2 characters typed again after the field dropped them, the field shows them reformatted: 2 separators added)',
    );
  });

  it('a grouping field whose tail stays dropped (Android: no retype) fails saying the tail dropped, not "transformed" (D28)', async () => {
    const fake = formFake(null);
    fake.typingDelivery = 'may-arrive-late';
    groupingAmount(fake, [8, 8], '\u00A0');
    await expect(fillField(fake, { id: 'amount_input' }, '1234567,89', { ...FAST, clear: true })).rejects.toThrow(
      'fill: typed 10 characters (after one wipe and retype) but the field shows 10 — the first 8 typed characters are there, grouped by the field ' +
        '(separators of its own added), the last 2 did not land: dropped, or refused by the field (a length cap, a character it does not take) — ' +
        'not a transformed input; content withheld from this error',
    );
    expect(fake.droppedTails).toEqual([]);
  });

  it('a capped field (maxLength: the retype moves nothing, the fill fails) tells the adapter nothing', async () => {
    const fake = formFake(null);
    dropping(fake, 5, 0);
    await expect(fillField(fake, { id: 'amount_input' }, 'Jan Novak', FAST)).rejects.toThrow(/but the field shows 5/);
    expect(fake.typed).toEqual(['Jan Novak', 'ovak']);
    expect(fake.droppedTails).toEqual([]);
  });

  it('a fill that lands whole tells the adapter nothing', async () => {
    const fake = formFake(null);
    await fillField(fake, { id: 'amount_input' }, 'Jan Novak', FAST);
    expect(fake.droppedTails).toEqual([]);
  });

  it('a clear fill wiped and retyped whole (no prefix kept) tells the adapter nothing: only a dropped tail is reported', async () => {
    const fake = formFake('9.99');
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      if (fake.focused) fake.focused.value = fake.typed.length === 1 ? 'x' : text;
    };
    await fillField(fake, { id: 'amount_input' }, '12.34', { ...FAST, clear: true });
    expect(fake.typed).toEqual(['12.34', '12.34']);
    expect(fake.droppedTails).toEqual([]);
  });

  it('a retyped tail that loses its own end is typed again once more — never past the bound', async () => {
    const fake = formFake(null);
    dropping(fake, 3, 3);
    const result = await fillField(fake, { id: 'amount_input' }, 'Jan Novak', FAST);
    expect(fake.typed).toEqual(['Jan Novak', ' Novak', 'vak']);
    expect(result.retyped).toEqual([6, 3]);
  });

  it('after two retypes the field still short is the mismatch, and the error says what was typed again', async () => {
    const fake = formFake(null);
    dropping(fake, 3, 1, 1);
    await expect(fillField(fake, { id: 'amount_input' }, 'Jan Novak', FAST)).rejects.toThrow(
      'fill: typed 9 characters (the last 6 characters typed again after the field dropped them, then the last 5 characters) but the field shows 5',
    );
    expect(fake.typed).toEqual(['Jan Novak', ' Novak', 'Novak']);
  });

  it('a retype that moved nothing is not repeated (a field at its maxLength keeps a prefix too)', async () => {
    const fake = formFake(null);
    dropping(fake, 3, 0);
    await expect(fillField(fake, { id: 'amount_input' }, 'abcde', FAST)).rejects.toThrow(/typed 5 characters \(the last 2 characters typed again after the field dropped them\) but the field shows 3/);
    expect(fake.typed).toEqual(['abcde', 'de']);
  });

  it('with clear the tail is typed again too — no wipe: the clear deletes once, the prefix stays', async () => {
    const fake = formFake('9.99');
    dropping(fake, 2);
    const result = await fillField(fake, { id: 'amount_input' }, '12.34', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([4]);
    expect(fake.typed).toEqual(['12.34', '.34']);
    expect(result.retyped).toEqual([3]);
  });

  it('without clear the tail is what the field misses of its earlier text plus the value', async () => {
    const fake = formFake('9.99');
    dropping(fake, 2);
    const result = await fillField(fake, { id: 'amount_input' }, '12.34', FAST);
    expect(fake.focused?.value).toBe('9.9912.34');
    expect(fake.typed).toEqual(['12.34', '.34']);
    expect(result.retyped).toEqual([3]);
  });

  it('nothing of the typing landed: nothing is typed again (the focus may not be in the field)', async () => {
    const fake = formFake('9.99');
    dropping(fake, 0);
    await expect(fillField(fake, { id: 'amount_input' }, '12.34', FAST)).rejects.toThrow(/the field did not change/);
    expect(fake.typed).toEqual(['12.34']);
  });

  it('a reading that is no prefix (the app changed the text) is not typed into again', async () => {
    const fake = formFake(null);
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      if (fake.focused) fake.focused.value = 'Jan';
    };
    await expect(fillField(fake, { id: 'amount_input' }, 'jan novak', FAST)).rejects.toThrow(/typed 9 characters but the field shows 3/);
    expect(fake.typed).toEqual(['jan novak']);
  });

  it('a masked field that dropped characters is never typed into again — bullets show no prefix', async () => {
    const fake = formFake(null);
    appendBullets(fake, 2);
    await expect(fillField(fake, { id: 'amount_input' }, '12345', FAST)).rejects.toThrow(/typed 5 characters but the field shows 3/);
    expect(fake.typed).toEqual(['12345']);
  });

  it('an adapter whose keys may arrive late (Android\'s IME queue) gets no retype: a short reading proves no drop', async () => {
    const fake = formFake(null);
    fake.typingDelivery = 'may-arrive-late';
    dropping(fake, 3);
    await expect(fillField(fake, { id: 'amount_input' }, 'Jan Novak', FAST)).rejects.toThrow('fill: typed 9 characters but the field shows 3 (content withheld from this error)');
    expect(fake.typed).toEqual(['Jan Novak']);
    expect(fake.droppedTails).toEqual([]);
  });

  it('a prefilled `Hello world` whose earlier text holds `world`, the first typing keeping `w`: the tail typed again, landed (D64)', async () => {
    const fake = formFake('Hello world');
    dropping(fake, 1);
    const result = await fillField(fake, { id: 'amount_input' }, 'world', FAST);
    expect(fake.typed).toEqual(['world', 'orld']);
    expect(fake.focused?.value).toBe('Hello worldworld');
    expect(result).toMatchObject({ readBack: { kind: 'landed' }, retyped: [4] });
  });

  it('the same on an adapter whose keys may arrive late: no retype, the fill fails by length, not Filled (D64)', async () => {
    const fake = formFake('Hello world');
    fake.typingDelivery = 'may-arrive-late';
    dropping(fake, 1);
    await expect(fillField(fake, { id: 'amount_input' }, 'world', FAST)).rejects.toThrow('fill: typed 5 characters but the field shows 12 (content withheld from this error)');
    expect(fake.typed).toEqual(['world']);
  });

  it.each(['on-return', 'may-arrive-late'] as const)('%s: a prefilled `5`, `55` typed and one key dropped: not Filled, the select-all hedge, nothing typed again (D71)', async (delivery) => {
    const fake = formFake('5');
    fake.typingDelivery = delivery;
    dropping(fake, 1);
    await expect(fillField(fake, { id: 'amount_input' }, '55', FAST)).rejects.toHaveProperty(
      'message',
      'fill: typed 2 characters but the field shows only the typed text, where an append would show 3 — ' +
        'the field may have replaced its text (select-all): fill with `clear: true` (content withheld from this error)',
    );
    expect(fake.typed).toEqual(['55']);
  });

  it.each([
    ['55', '5', 3],
    ['1212', '12', 6],
    ['-5', '-', 3],
  ])('`%s` typed after `%s` into a select-all field: no equal counts, the append count %i, the hedge, no content (D79)', async (value, before, appended) => {
    const fake = formFake(before);
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      if (fake.focused) fake.focused.value = text;
    };
    const error: Error = await fillField(fake, { id: 'amount_input' }, value, FAST).then(
      () => {
        throw new Error('Filled');
      },
      (e: Error) => e,
    );
    expect(error.message).not.toMatch(new RegExp(`typed ${value.length} characters? but the field shows ${value.length}\\b`));
    expect(error.message).toBe(
      `fill: typed ${value.length} characters but the field shows only the typed text, where an append would show ${appended} — ` +
        'the field may have replaced its text (select-all): fill with `clear: true` (content withheld from this error)',
    );
    expect(error.message).not.toContain(value);
    expect(fake.typed).toEqual([value]);
  });

  it.each(['15', '1-', '1 '])('`11` typed after `1`, read `%s`: no bare equal counts, the count past the earlier text (D79)', async (shown) => {
    const fake = formFake('1');
    fake.typingDelivery = 'may-arrive-late';
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      if (fake.focused) fake.focused.value = shown;
    };
    await expect(fillField(fake, { id: 'amount_input' }, '11', FAST)).rejects.toHaveProperty(
      'message',
      'fill: typed 2 characters but the field shows 2, only 1 of them past its earlier text (content withheld from this error)',
    );
  });

  it('`12` typed after `1`, read `11` (the `2` dropped, nothing typed again): the count past the earlier text (D79)', async () => {
    const fake = formFake('1');
    fake.typingDelivery = 'may-arrive-late';
    dropping(fake, 1);
    await expect(fillField(fake, { id: 'amount_input' }, '12', FAST)).rejects.toHaveProperty(
      'message',
      'fill: typed 2 characters but the field shows 2, only 1 of them past its earlier text (content withheld from this error)',
    );
    expect(fake.typed).toEqual(['12']);
  });

  it('a short landing still reads its two counts (D79 pin)', async () => {
    const fake = formFake(null);
    fake.typingDelivery = 'may-arrive-late';
    dropping(fake, 3);
    await expect(fillField(fake, { id: 'amount_input' }, 'Jan Novak', FAST)).rejects.toHaveProperty(
      'message',
      'fill: typed 9 characters but the field shows 3 (content withheld from this error)',
    );
  });

  it('a reading longer than typed still reads its two counts (D79 pin)', async () => {
    const fake = formFake('12');
    fake.typingDelivery = 'may-arrive-late';
    dropping(fake, 1);
    await expect(fillField(fake, { id: 'amount_input' }, '34', FAST)).rejects.toHaveProperty(
      'message',
      'fill: typed 2 characters but the field shows 3 (content withheld from this error)',
    );
  });

  it.each([
    ['+447700900123', '+'],
    ['@michal', '@'],
    ['$5', '$'],
    ['11', '1'],
    ['0,000', '0,00'],
  ])('`%s` under an unnamed `%s`: without clear refused with the select-all hedge; with clear, as the hedge says, Filled (D71)', async (value, placeholder) => {
    const plain = groupingFake(placeholder, 100);
    await expect(fillField(plain, { id: 'amount_input' }, value, FAST)).rejects.toThrow(/the field may have replaced its text \(select-all\): fill with `clear: true`/);
    expect(plain.typed).toEqual([value]);
    const cleared = groupingFake(placeholder, 100);
    const result = await fillField(cleared, { id: 'amount_input' }, value, { ...FAST, clear: true });
    expect(result).toMatchObject({ clear: { cleared: 0, deletes: placeholder.length, end: { kind: 'unchanged', shows: placeholder.length } }, readBack: { kind: 'landed' } });
    expect(cleared.deletes).toEqual([placeholder.length]);
    expect(cleared.typed).toEqual([value]);
    expect(cleared.focused?.value).toBe(value);
    expect(fillReply(result, 'id:amount_input')).toBe(`Filled id:amount_input (${value.length} characters)`);
  });

  const otpFake = () => {
    resetLayout();
    const otp1 = el({ role: 'textfield', identifier: 'otp1', value: null });
    const otp2 = el({ role: 'textfield', identifier: 'otp2', value: null });
    const note = el({ role: 'textfield', identifier: 'note', value: null });
    const fake = new FakeAdapter({ form: screen(otp1, otp2, note) }, 'form');
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      for (const ch of text) {
        const box = fake.focused;
        if (box === undefined) return;
        box.value = (box.value ?? '') + ch;
        if (box === otp1) fake.focused = otp2;
        else if (box === otp2) fake.focused = note;
      }
    };
    return { fake, otp2, note };
  };

  it('typing that moved the focus to another input is never typed again — it would go there too — and the error names that input', async () => {
    const { fake, otp2, note } = otpFake();
    await expect(fillField(fake, { id: 'otp1' }, '1234', FAST)).rejects.toThrow(
      /^fill: typed 4 characters but the field shows 1 .*; the typing left the field: textfield id:"otp2" \(0,40 100x10\) changed while it typed \(the focus moved\), so nothing was typed again$/,
    );
    expect(fake.typed).toEqual(['1234']);
    expect([otp2.value, note.value]).toEqual(['2', '34']);
  });

  it.each([
    [
      '11 ',
      '11',
      '1',
      '1',
      'fill: typed 2 characters but the field shows 3 — the first 1 typed character is there, grouped by the field (separators of its own added), ' +
        'the last 1 did not land: dropped, or refused by the field (a length cap, a character it does not take) — not a transformed input; ' +
        'content withheld from this error',
    ],
    ['-5-', '-5', '-5', '5', 'fill: typed 2 characters but the field shows 3 (content withheld from this error)'],
    ['55', '55', '5', '5', 'fill: typed 2 characters but the field shows only the typed text, where an append would show 3 (content withheld from this error)'],
  ])('`%s` for `%s` after `%s`, a sibling gaining `%s`: the reply names the other input, without the select-all hedge', async (shown, value, before, gained, reply) => {
    resetLayout();
    const field = el({ role: 'textfield', identifier: 'f', value: before });
    const other = el({ role: 'textfield', identifier: 'o', value: null });
    const fake = new FakeAdapter({ form: screen(field, other) }, 'form');
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      field.value = shown;
      other.value = gained;
    };
    await expect(fillField(fake, { id: 'f' }, value, FAST)).rejects.toHaveProperty(
      'message',
      `${reply}; the typing left the field: textfield id:"o" (0,40 100x10) changed while it typed (the focus moved), so nothing was typed again`,
    );
    expect(fake.typed).toEqual([value]);
  });

  it('with clear, the clear\'s wipe and retype is not sent either: its deletes and its typing would go into the other input', async () => {
    const { fake, note } = otpFake();
    await expect(fillField(fake, { id: 'otp1' }, '1234', { ...FAST, clear: true })).rejects.toThrow(/the typing left the field: textfield id:"otp2"/);
    expect(fake.typed).toEqual(['1234']);
    expect(fake.deletes).toEqual([]);
    expect(note.value).toBe('34');
  });

  const fxFake = (sibling: (amount: string) => string | null, keep = 2) => {
    resetLayout();
    const amount = el({ role: 'textfield', identifier: 'amount', value: null });
    const converted = el({ role: 'textfield', identifier: 'converted', value: null });
    const fake = new FakeAdapter({ form: screen(amount, converted) }, 'form');
    let first = true;
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      amount.value = (amount.value ?? '') + (first ? text.slice(0, keep) : text);
      first = false;
      converted.value = sibling(amount.value);
    };
    return { fake, amount, converted };
  };
  const doubled = (a: string) => String(Number(a) * 2);

  it('a sibling the app recomputes proves nothing of where the typing went: with clear, the wipe and retype runs as it always did', async () => {
    const { fake, amount } = fxFake(doubled);
    const result = await fillField(fake, { id: 'amount' }, '1234', { ...FAST, clear: true });
    expect(fake.typed).toEqual(['1234', '1234']);
    expect(fake.deletes).toEqual([2]);
    expect(amount.value).toBe('1234');
    expect(result.readBack).toEqual({ kind: 'landed' });
  });

  it('without clear the recomputed sibling stops the tail too, and the error does not claim the focus moved', async () => {
    const { fake } = fxFake(doubled);
    await expect(fillField(fake, { id: 'amount' }, '1234', FAST)).rejects.toThrow(/^fill: typed 4 characters but the field shows 2 \(content withheld from this error\)$/);
    expect(fake.typed).toEqual(['1234']);
  });

  it('a sibling that by coincidence gains a part of the missing text reads as the typing gone there: nothing is sent again, the fill fails loudly', async () => {
    const { fake } = fxFake((a) => (a.length >= 2 ? '3' : null));
    await expect(fillField(fake, { id: 'amount' }, '1234', { ...FAST, clear: true })).rejects.toThrow(/the typing left the field: textfield id:"converted"/);
    expect(fake.typed).toEqual(['1234']);
    expect(fake.deletes).toEqual([]);
  });

  it('a prefix still growing at the end of the poll is not typed again (a late keystroke would be sent twice)', async () => {
    const fake = formFake(null);
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      if (fake.focused) fake.focused.value = 'J';
    };
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      if (fake.typed.length > 0 && fake.focused && (fake.focused.value ?? '').length < 8) fake.focused.value = 'Jan Novak'.slice(0, (fake.focused.value ?? '').length + 1);
      return real();
    };
    await expect(fillField(fake, { id: 'amount_input' }, 'Jan Novak', FAST)).rejects.toThrow('fill: typed 9 characters but the field shows 6 (content withheld from this error)');
    expect(fake.typed).toEqual(['Jan Novak']);
  });
});

describe('fillField — a classic AutoCompleteTextView on Android (A83)', () => {
  it('fills and verifies the text a dumped AutoCompleteTextView shows', async () => {
    let held = '';
    const dump = () =>
      parseDump(
        `<hierarchy><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]"><node class="android.widget.AutoCompleteTextView" resource-id="app:id/city" text="${held}" bounds="[0,100][1080,220]" /></node></hierarchy>`,
      );
    const fake = new FakeAdapter({ form: dump() }, 'form');
    fake.uiTree = async () => dump();
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      held += text;
    };
    const result = await fillField(fake, 'id:city', 'Chisinau', FAST);
    expect(fake.typed).toEqual(['Chisinau']);
    expect(result).toMatchObject({ role: 'textfield', typed: 8, readBack: { kind: 'landed' } });
    expect(held).toBe('Chisinau');
  });
});

describe('fillField with clear — the reply and the flow line, for each way the clear ends', () => {
  const ID = 'id:amount_input';
  const hinted = (hint: string, value: string | null, named: boolean) => {
    resetLayout();
    const field = el({ role: 'textfield', identifier: 'amount_input', value: value ?? hint, ...(named && { placeholder: hint }) });
    const fake = new FakeAdapter({ form: screen(field) }, 'form');
    const held = () => (fake.focused === undefined || fake.focused.value === hint ? '' : (fake.focused.value ?? ''));
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      if (fake.focused) fake.focused.value = held() + text || hint;
    };
    fake.clearText = async (count: number) => {
      fake.deletes.push(count);
      if (fake.focused) fake.focused.value = held().slice(0, Math.max(0, held().length - count)) || hint;
    };
    return fake;
  };
  const lostOnDelete = () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    fake.clearText = async (count: number) => {
      fake.deletes.push(count);
      const f = fake.live().children.find((n) => n.role === 'textfield')!;
      f.value = (f.value ?? '').slice(0, -5) || null;
      f.rect = { ...f.rect, y: 200 };
    };
    return fake;
  };
  const short = (fake: FakeAdapter, lands: number) => {
    const real = fake.clearText.bind(fake);
    fake.clearText = async (count: number) => {
      await real(Math.min(lands, count));
      fake.deletes.splice(-1, 1, count);
    };
    return fake;
  };
  const screenChangesOnTyping = (fake: FakeAdapter) => {
    const type = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      await type(text);
      fake.live().children.push(el({ role: 'text', identifier: 'amount_error' }));
    };
    return fake;
  };
  const said = async (fake: FakeAdapter, selector: string, value: string) => {
    const result = await fillField(fake, selector, value, { ...FAST, clear: true });
    const step = fillStepText(result, { step: selector, shown: value });
    return { deletes: fake.deletes, reply: fillReply(result, selector), line: step.line, caveats: step.caveats };
  };

  const LOST = 'role:textfield value:"XX12345"';
  const UNMATCHED = 'NOT verified: the field could not be found again (the selector no longer matches it)';
  const UNCHANGED = 'the field still shows 6 characters that the deletes did not change — its hint or placeholder (shown while empty), or a field that ignores deletes';
  const PLACEHOLDER = "NOT verified: the field shows exactly its placeholder's text — empty, or holding that very text; the tree cannot tell which";
  const UNMEASURED = "clear sent no delete — a role text node's length is not the field's";
  const INPUT = 'textfield id:"TextFieldWithComponentStyle" at 26,366 350x30 — select the input itself (role:textfield with its id:, or its current value: when inputs share an id)';
  const NOTHING_DELETED = `the matched node is role text, not a textfield — nothing was deleted, and the focus is wherever the tap left it; the nearest input is ${INPUT}`;
  const TYPING_GOES = `the matched node is role text, not a textfield — typing goes wherever the focus tap left the focus; the input overlapping it is ${INPUT}`;
  const ok = (text: string) => ({ action: 'fill', text });
  const warned = (text: string) => ({ action: '⚠ fill', text });

  const cases: [string, () => FakeAdapter, string, string, { deletes: number[]; reply: string; line: { action: string; text: string }; caveats?: string[] }][] = [
    ['seen empty, a clear alone', () => formFake('2.50'), ID, '', { deletes: [4], reply: `Filled ${ID} (0 characters, cleared 4 characters first)`, line: ok(`${ID} =  (cleared 4 characters first)`) }],
    ['seen empty, then typed', () => formFake('2.50'), ID, '7', { deletes: [4], reply: `Filled ${ID} (1 character, cleared 4 characters first)`, line: ok(`${ID} = 7 (cleared 4 characters first)`) }],
    ['nothing held, a clear alone', () => formFake(null), ID, '', { deletes: [], reply: `Filled ${ID} (0 characters)`, line: ok(`${ID} = `) }],
    ['nothing held, then typed', () => formFake(null), ID, '1.00', { deletes: [], reply: `Filled ${ID} (4 characters)`, line: ok(`${ID} = 1.00`) }],
    [
      'lost after the deletes, a clear alone',
      lostOnDelete,
      LOST,
      '',
      { deletes: [7], reply: `Cleared ${LOST} (7 deletes sent) — ${UNMATCHED}`, line: warned(`${LOST} =  (7 deletes sent) — ${UNMATCHED}`) },
    ],
    [
      'lost after the deletes, then typed',
      lostOnDelete,
      LOST,
      'DE89',
      { deletes: [7], reply: `Typed 4 characters into ${LOST} (7 deletes sent) — ${UNMATCHED}`, line: warned(`${LOST} = DE89 (7 deletes sent) — ${UNMATCHED}`) },
    ],
    [
      'unchanged (an unnamed hint), a clear alone',
      () => hinted('Amount', null, false),
      ID,
      '',
      { deletes: [6], reply: `Cleared ${ID} (6 deletes sent) — NOT verified: ${UNCHANGED}`, line: warned(`${ID} =  (6 deletes sent) — NOT verified: ${UNCHANGED}`) },
    ],
    ['unchanged (an unnamed hint), then typed', () => hinted('Amount', null, false), ID, '7', { deletes: [6], reply: `Filled ${ID} (1 character)`, line: ok(`${ID} = 7`) }],
    [
      'unchanged (an unnamed hint), then typed and the field lost',
      () => screenChangesOnTyping(hinted('Amount', null, false)),
      'role:textfield value:"Amount"',
      '7',
      {
        deletes: [6],
        reply: `Typed 1 character into role:textfield value:"Amount" (6 deletes sent) — NOT verified: the field could not be found again (the screen changed while typing); ${UNCHANGED}`,
        line: warned(`role:textfield value:"Amount" = 7 (6 deletes sent) — NOT verified: the field could not be found again (the screen changed while typing); ${UNCHANGED}`),
      },
    ],
    [
      'the named placeholder before any delete, a clear alone',
      () => hinted('Amount', null, true),
      ID,
      '',
      { deletes: [], reply: `Focused ${ID} — ${PLACEHOLDER}`, line: warned(`${ID} =  — ${PLACEHOLDER}`) },
    ],
    ['the named placeholder before any delete, then typed', () => hinted('Amount', null, true), ID, '7', { deletes: [], reply: `Filled ${ID} (1 character)`, line: ok(`${ID} = 7`) }],
    [
      'deleted into the named placeholder its reading started with, a clear alone',
      () => short(hinted('Company', 'Companyabc', true), 3),
      ID,
      '',
      { deletes: [10], reply: `Cleared ${ID} (10 deletes sent) — ${PLACEHOLDER}`, line: warned(`${ID} =  (10 deletes sent) — ${PLACEHOLDER}`) },
    ],
    [
      'deleted into the named placeholder its reading started with, then typed',
      () => short(hinted('Company', 'Companyabc', true), 3),
      ID,
      'x',
      { deletes: [10], reply: `Filled ${ID} (1 character)`, line: ok(`${ID} = x`) },
    ],
    [
      'deleted into the named placeholder from another reading, a clear alone',
      () => hinted('Company', 'abc', true),
      ID,
      '',
      { deletes: [3], reply: `Filled ${ID} (0 characters, cleared 3 characters first)`, line: ok(`${ID} =  (cleared 3 characters first)`) },
    ],
    [
      'a node that is not an input, a clear alone',
      () => idbFloatingLabelFake('IBAN*', 'XX12345'),
      'text:"IBAN*"',
      '',
      {
        deletes: [],
        reply: `Focused text:"IBAN*" — NOT verified: ${UNMEASURED}\n⚠ ${NOTHING_DELETED}`,
        line: warned(`text:"IBAN*" =  — NOT verified: ${UNMEASURED}`),
        caveats: [`text:"IBAN*": ${NOTHING_DELETED}`],
      },
    ],
    [
      'a node that is not an input, then typed',
      () => idbFloatingLabelFake('Value*', null),
      'text:"Value*"',
      '7.25',
      {
        deletes: [],
        reply: `Typed 4 characters into text:"Value*" — NOT verified: the matched node exposes no value (role text); ${UNMEASURED}\n⚠ ${TYPING_GOES}`,
        line: warned(`text:"Value*" = 7.25 — NOT verified: the matched node exposes no value (role text); ${UNMEASURED}`),
        caveats: [`text:"Value*": ${TYPING_GOES}`],
      },
    ],
  ];
  it.each(cases)('%s', async (_name, fake, selector, value, expected) => {
    const { caveats, ...rest } = await said(fake(), selector, value);
    expect({ ...rest, caveats: caveats.map((c) => (expect(c.action).toBe('⚠ fill'), c.text)) }).toEqual({ caveats: [], ...expected });
  });
});

describe('fillField — a heading that repeats the field\'s text is never read as the field', () => {
  const editScreen = (heading: string, { held = '', hintAsText = '', dropsDeletes = 0 } = {}) => {
    resetLayout();
    const shownIn = (text: string) =>
      parseDump(
        `<?xml version='1.0' encoding='UTF-8'?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="a" content-desc="" enabled="true" bounds="[0,0][1080,2220]">` +
          `<node index="0" text="${heading}" resource-id="" class="android.widget.TextView" package="a" content-desc="" enabled="true" bounds="[60,300][400,360]"/>` +
          `<node index="1" text="${text}" resource-id="" class="android.widget.EditText" package="a" content-desc="" clickable="true" focusable="true" enabled="true" password="false" bounds="[60,380][1020,520]"/></node></hierarchy>`,
      );
    const app = { holds: held };
    const fake = new FakeAdapter({ form: screen(el({ role: 'text' })) }, 'form');
    fake.viewportSize = { width: 1080, height: 2220 };
    fake.uiTree = async () => shownIn(app.holds || hintAsText);
    fake.tap = async () => {};
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      app.holds += text;
    };
    let drop = dropsDeletes;
    fake.clearText = async (count: number) => {
      fake.deletes.push(count);
      app.holds = app.holds.slice(0, Math.max(0, app.holds.length - (count - drop)));
      drop = 0;
    };
    return { fake, app };
  };
  const EMAIL = 'text:"Email"';
  const STRICT = { ...FAST, ambiguous: 'refuse' as const };

  it('a clear alone whose deletes landed short: the rest is deleted, not reported cleared off the heading', async () => {
    const { fake, app } = editScreen('Email', { held: 'Email', dropsDeletes: 2 });
    const result = await fillField(fake, EMAIL, '', { ...STRICT, clear: true });
    expect(fake.deletes).toEqual([5, 2]);
    expect(app.holds).toBe('');
    expect(result.clear).toMatchObject({ end: { kind: 'empty' } });
  });

  it.each([false, true])('a hint dumped as text (API 33), clear: %s: typed once, and verified on the field', async (clear) => {
    const { fake, app } = editScreen('Email', { hintAsText: 'Email' });
    const result = await fillField(fake, EMAIL, 'a@b.c', { ...STRICT, clear });
    expect(fake.typed).toEqual(['a@b.c']);
    expect(app.holds).toBe('a@b.c');
    expect(result.readBack).toEqual({ kind: 'landed' });
  });

  it('a new value over the heading\'s: typed once, and verified on the field', async () => {
    const { fake, app } = editScreen('Alice', { held: 'Alice' });
    const result = await fillField(fake, 'text:"Alice"', 'Bob', { ...STRICT, clear: true });
    expect(fake.typed).toEqual(['Bob']);
    expect(app.holds).toBe('Bob');
    expect(result.readBack).toEqual({ kind: 'landed' });
  });
});
