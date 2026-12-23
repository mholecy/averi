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

// The one sleep owner (util/sleep.ts) is recorded, not waited on: a cadence is a sequence of delays, and asserting the
// sequence is exact where a wall clock is a flake. Every test in this file runs on virtual time
// (tests/helpers/virtual-time.ts: the clocks faked, no timer) that each recorded sleep moves by its own length —
// tests/helpers/sleep-recorder.ts's clock rule — so the deadline-based ones end in virtual time and every fake read
// takes exactly 0 ms: the settle pause is `pauseAfterRead` of the read (ui-tree/read-tree.ts, ADR 0029), and on a real
// clock a millisecond tick inside a fake read would shorten a pinned 500 to 499.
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

/** Tests must not pay the real focus delay; the default is pinned once below. */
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

/**
 * A field that groups what it holds in `groupSize`s, spaces between, and shows `placeholder` as its value while empty —
 * as idb reads a field whose placeholder it does not name (D29, D61). Typing and deleting act on the held text alone.
 */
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
  // D18 (docs/adr/0034-a-fill-passes-a-field-that-reformats-as-it-is-typed.md): the lab's IBAN field groups what it is
  // typed in fours — the model and the tree both show `SK31 1200 0000` for a typed `SK3112000000`.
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

  // D29: idb names no placeholder, so the SwiftUI lab's UIKit iban field reads its placeholder `SK00 0000 0000 …` as
  // its value while empty, and drops it at the first key. f7 on the owner's iOS run: a fill, a clear alone, a fill —
  // the app held `CZ65 0800 0000`, the fills failed "typed 6 characters but the field shows 7" and "typed 12
  // characters but the field shows 14".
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
    expect(fake.typed).toEqual(['SK3112', '', 'CZ6508000000']); // nothing typed again
  });

  // D61: the form-grouped cell's phoneGrouped (format phone3, placeholder `+421`) on idb, which names no placeholder:
  // `+421` is the empty field's value, and its letters and digits start the typed value's. batch-9 g3: typed
  // `421903123456` without clear, the app held `421 903 123 456`, and the fill failed "typed 12 characters but the
  // field shows 15" after the whole poll budget.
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
    // Derived from the code: resolveSettled reads twice with one sleep(500)
    // between (DEFAULT_POLL_MS); the focus tap is followed by sleep(350);
    // a fill whose text never lands runs pollValue's five reads, sleep(400)
    // (DEFAULT_VALUE_POLL_MS) between each two and none after the last (A104:
    // nothing reads after it); without `clear` there is no retry. Had the
    // value poll quietly taken the settle default, the last four would read 500.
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
    expect(fake.deletes).toEqual([4]); // "2.50".length
    expect(fake.typed).toEqual(['7']);
  });

  it('clear on an empty field skips deleting', async () => {
    const fake = formFake(null);
    await fillField(fake, { id: 'amount_input' }, '1.00', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([]);
    expect(fake.typed).toEqual(['1.00']);
  });

  it('verifies the typed value landed and retries a clear-fill whose input was dropped', async () => {
    // Compose async state can swallow synthetic input (measured 2026-08-05:
    // bulk typing landed 3 of 11 chars). First typeText drops chars; the
    // verify pass must wipe and retype.
    const fake = formFake('9.99');
    let drops = 1;
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      if (drops-- > 0) return origType(text.slice(-1)); // only the last char lands
      return origType(text);
    };
    await fillField(fake, { id: 'amount_input' }, '12.34', { ...FAST, clear: true });
    // cleared prefill (4), dropped attempt left "4", verify wiped it (1) and retyped
    expect(fake.deletes).toEqual([4, 1]);
    expect(fake.typed).toEqual(['4', '12.34']);
  });

  it('re-clears once when the first clear leaves content behind, and fails after the second if the deletes keep landing short', async () => {
    const fake = formFake('2.50');
    let swallow = 1;
    const origClear = fake.clearText.bind(fake);
    fake.clearText = async (count: number) => {
      if (swallow-- > 0) return origClear(Math.max(0, count - 2)); // 2 deletes dropped
      return origClear(count);
    };
    await fillField(fake, { id: 'amount_input' }, '7', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([2, 2]); // first pass left "2.", second cleared the remainder
    expect(fake.typed).toEqual(['7']);

    // Every round CHANGES the field (one delete of each lands), and none
    // empties it: deletes are being dropped — still the clear-twice failure,
    // before anything is typed.
    const leaky = formFake('2.50');
    const leakyClear = leaky.clearText.bind(leaky);
    leaky.clearText = async (count: number) => {
      await leakyClear(1);
      leaky.deletes.splice(-1, 1, count); // record what was SENT
    };
    await expect(fillField(leaky, { id: 'amount_input' }, '7', { ...FAST, clear: true })).rejects.toThrow(
      'fill: field still shows 2 characters after clearing twice',
    );
    expect(leaky.deletes).toEqual([4, 3]);
    expect(leaky.typed).toEqual([]);
  });

  // docs/bugs/2026-10-09-android-clear-reads-edittext-hint-as-content.md.
  // A field whose deletes change NOTHING is indistinguishable, in the tree,
  // from an EMPTY field showing its hint or placeholder as its value — which
  // every tree source reports. So the clear stops on the unchanged round and
  // the exact read-back decides: a field that truly ignores deletes still
  // fails, but only after the value was typed into it (twice: the mismatch
  // retry's wipe is ignored as well).
  it('a field whose deletes change nothing (indistinguishable from an empty hinted field): one round, then typed, and the exact read-back fails it', async () => {
    const stubborn = formFake('2.50');
    stubborn.clearText = async (count: number) => {
      stubborn.deletes.push(count); // nothing ever leaves the field
    };
    await expect(fillField(stubborn, { id: 'amount_input' }, '7', { ...FAST, clear: true })).rejects.toThrow(
      'fill: typed 1 character (after one wipe and retype) but the field shows 6 (content withheld from this error)',
    );
    expect(stubborn.deletes).toEqual([4, 5]); // the unchanged round, then the retry's wipe of "2.507"
    expect(stubborn.typed).toEqual(['7', '7']);
  });

  it('fill WITHOUT clear never wipes the field when verification mismatches — it fails instead, lengths only', async () => {
    const fake = formFake('9.99');
    fake.typeText = async (text: string) => {
      fake.typed.push(text); // drop everything: value never changes
    };
    // The field still shows what it showed before typing: the error says so
    // instead of leaving two bare lengths.
    await expect(fillField(fake, { id: 'amount_input' }, '12.34', FAST)).rejects.toThrow(
      'fill: typed 5 characters but the field shows 4 — the field did not change: the typing did not reach it, or the field refused it (content withheld from this error)',
    );
    expect(fake.deletes).toEqual([]); // clear stays opt-in even during verification
  });

  it('an empty value types nothing to verify and returns at once', async () => {
    const fake = formFake('9.99');
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++, real());
    await fillField(fake, { id: 'amount_input' }, '', FAST);
    expect(fake.typed).toEqual(['']); // deliberate: the "" reaches the adapter, whose contract makes it a no-op — fillField adds no second guard
    expect(reads).toBe(2); // the settle wait only — no value poll
  });

  // docs/bugs/2026-10-07-ios-fill-empty-value-fails-in-idb.md: a `fill` with
  // value "" is "clear this field" with clear and "focus without typing"
  // without. On iOS it threw idb's bare error after the tap — and after the
  // clear, so the field ended as asked and the step failed. The guard is the
  // adapter's (DeviceAdapter.typeText: "" types nothing); what is pinned here
  // is that the fill still hands "" over, clears, and asks nothing more.
  it('value "" with clear: true clears the field and passes — the "" goes to the adapter, nothing is read back or retyped', async () => {
    const fake = formFake('2.50');
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++, real());
    const result = await fillField(fake, { id: 'amount_input' }, '', { ...FAST, clear: true });
    expect(fake.taps).toEqual(['amount_input']);
    expect(fake.deletes).toEqual([4]); // "2.50".length
    expect(fake.typed).toEqual(['']); // deliberate: the "" reaches the adapter, whose contract makes it a no-op — fillField adds no second guard
    expect(fake.focused?.value ?? '').toBe(''); // the fake appends the "" to a cleared (null) field: nothing held
    expect(reads).toBe(4); // the settle wait, the post-focus read the loop counts from, the one that confirms the clear — no value poll
    expect(result).toEqual({ note: undefined, maskedAppend: undefined, role: 'textfield', typed: 0, clear: { cleared: 4, deletes: 4, end: { kind: 'empty' } }, readBack: { kind: 'nothing-typed' } });
  });

  it('value "" with clear: true clears what the field holds AFTER focus — a field that autofills on focus ends empty', async () => {
    // A clear alone has no read-back to catch an autofill (Android, measured
    // 2026-09-18, populates a password field on focus), so the loop
    // counts from a post-focus read, not the pre-tap tree that showed nothing.
    const fake = formFake(null);
    const origTap = fake.tap.bind(fake);
    fake.tap = async (x: number, y: number) => {
      await origTap(x, y);
      if (fake.focused) fake.focused.value = '•'.repeat(20); // autofill on focus
    };
    await fillField(fake, { id: 'amount_input' }, '', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([20]);
    expect(fake.focused?.value ?? '').toBe('');
  });

  it('value "" without clear is the focus tap alone: nothing deleted, no post-focus re-read, and no append warning on a held masked field', async () => {
    // The masked-append warning names a typing; a focus-only fill did none,
    // so the post-focus re-read that feeds it (and the length rule, which an
    // empty value never runs) is skipped too.
    const fake = formFake('•'.repeat(20));
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++, real());
    const result = await fillField(fake, { id: 'amount_input' }, '', FAST);
    expect(fake.taps).toEqual(['amount_input']);
    expect(fake.deletes).toEqual([]);
    expect(fake.typed).toEqual(['']); // deliberate: the "" reaches the adapter, whose contract makes it a no-op — fillField adds no second guard
    expect(fake.focused?.value).toHaveLength(20);
    expect(reads).toBe(2); // the settle wait only
    expect(result).toEqual({ note: undefined, maskedAppend: undefined, role: 'textfield', typed: 0, readBack: { kind: 'nothing-typed' } });
  });

  it("in 'refuse' mode a second match appearing MID-fill is a refusal in its own wording, not a device hint", async () => {
    resetLayout();
    const field = el({ role: 'textfield', identifier: 'amount_input' });
    const before = screen(field);
    const after = screen(field, el({ role: 'textfield', identifier: 'amount_input' })); // a suggestion row / duplicated field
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
      if (reads++ >= 2) throw new Error('adb: device offline'); // the settle wait succeeded; the value poll cannot read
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

  // D21: a read no wait cures (PersistentReadError — idb's wedged accessibility service) is not a
  // FillValueFailure('reread-failed'): it passes through unchanged, so `optional:` does not take it for a fill whose
  // value did not land, and the flow engine's isTerminal still sees its class.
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

  // D39: notInput's own read (value '' on a non-input, no read-back tree to reuse) goes through the read seam. A miss
  // stays a hint ('unread'); a read no wait cures stops the fill as it came, instead of a "filled" the wedge then
  // contradicts one call later. Settle (2 reads) + the finding's one read; a fourth read fails the test fast.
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
    // The focus tap lies between the settle reads and the finding's read: one tap and three reads put the failure on
    // the finding's read, not on a third settle read.
    expect(fake.taps).toHaveLength(1);
    expect(fake.reads()).toBe(3);
  });

  it("notInput's read that throws a PersistentReadError with clear: true: the same read, rejected as it came", async () => {
    const wedged = new PersistentReadError('wedged until a reboot');
    const fake = notInputReadFails(wedged);
    await expect(fillField(fake, 'text:"IBAN*"', '', { ...FAST, clear: true })).rejects.toBe(wedged);
    expect(fake.taps).toHaveLength(1); // as above: the tap lies between the settle reads and the finding's read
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
  // Measured 2026-09-17 (finportal login, both platforms): a password field reads
  // back as bullets, so `observed === value` could never pass — "typed 16
  // characters but the field shows 16" for a fill that had landed.
  it('a MASKED field (bullets read-back) is verified by LENGTH, so a password fill passes', async () => {
    const fake = formFake(null);
    appendBullets(fake);
    await fillField(fake, { id: 'amount_input' }, 's3cret-passw0rd!', { ...FAST, clear: true });
    expect(fake.typed).toEqual(['s3cret-passw0rd!']);
    expect(fake.deletes).toEqual([]); // nothing to clear, nothing retyped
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
    appendBullets(fake, 4); // the emulator swallowed 4 of 16
    await expect(fillField(fake, { id: 'amount_input' }, 'hunter2-password', FAST)).rejects.toThrow(
      /typed 16 characters but the field shows 32 \(masked field — compared by length; it held 20 after focus\)/,
    );
  });

  it('typing onto a pre-filled masked field without clear is a legal APPEND — it passes, with a warning', async () => {
    // The length rule cannot see content, so it cannot tell this from a correct
    // fill (finportal 2026-09-17: the backend said invalid_grant). The caller says it.
    const fake = formFake('•'.repeat(20));
    appendBullets(fake);
    const { maskedAppend } = await fillField(fake, { id: 'amount_input' }, 'hunter2-password', FAST);
    expect(fake.focused?.value).toHaveLength(36);
    expect(maskedAppend).toEqual({ held: 20 }); // its sentence is fill-text.ts's (fill-text.test.ts)
  });

  // The pre-tap read is stale for both shapes below, and a
  // length taken from it failed two correct fills.
  it('autofill that POPULATES a masked field on focus does not fail the fill (pre-fill re-read after focus)', async () => {
    const fake = formFake(null);
    const origTap = fake.tap.bind(fake);
    fake.tap = async (x: number, y: number) => {
      await origTap(x, y);
      if (fake.focused) fake.focused.value = '•'.repeat(20); // autofill on focus
    };
    appendBullets(fake);
    const { maskedAppend } = await fillField(fake, { id: 'amount_input' }, 'hunter2-password', FAST);
    expect(fake.focused?.value).toHaveLength(36);
    expect(maskedAppend).toEqual({ held: 20 }); // and the append is still named — what autofill put there, read after focus
  });

  it('a re-entry screen that CLEARS the masked field on focus does not fail the fill', async () => {
    const fake = formFake('•'.repeat(20));
    const origTap = fake.tap.bind(fake);
    fake.tap = async (x: number, y: number) => {
      await origTap(x, y);
      if (fake.focused) fake.focused.value = null; // wrong-PIN re-entry clears on focus
    };
    appendBullets(fake);
    const { maskedAppend } = await fillField(fake, { id: 'amount_input' }, 'hunter2-password', FAST);
    expect(fake.focused?.value).toHaveLength(16);
    expect(maskedAppend).toBeUndefined(); // nothing was held after focus
  });
});
/**
 * The post-focus re-read is skipped where nothing it feeds can change the verdict
 * (docs/adr/0028-a-fill-re-reads-after-focus-only-where-focus-can-change-the-count.md): a value typed without `clear`
 * into an EMPTY input its source says is plain (`secure: false`), named by a sole `id` selector, on an adapter that
 * never types a dropped tail again (`may-arrive-late`: Android). The other rows are fill-landing.ts#postFocusReadOf's
 * table: a field holding plain text, or one a value is typed into after a clear, is read after focus unless by a sole
 * `id`.
 * Each case logs what the fill asks of the device in order; between the focus tap and the typing a `read` is the
 * re-read.
 */
describe('fillField — the post-focus re-read, only where focus can change the count', () => {
  /** An Android-style fake (typing may arrive late: no tail is typed again) unless `delivery` says otherwise. */
  const field = (partial: Partial<UiNode>, delivery: FakeAdapter['typingDelivery'] = 'may-arrive-late') => {
    resetLayout();
    const fake = new FakeAdapter(
      { form: screen(el({ role: 'textfield', identifier: 'amount_input', label: 'Amount', ...partial }), el({ role: 'button', identifier: 'submit_button' })) },
      'form',
    );
    fake.typingDelivery = delivery;
    return fake;
  };
  /** The device calls in order: `read`, `tap`, `type:<text>`. */
  const logged = (fake: FakeAdapter): string[] => {
    const log: string[] = [];
    const [read, tap, type] = [fake.uiTree.bind(fake), fake.tap.bind(fake), fake.typeText.bind(fake)];
    fake.uiTree = async (...a: Parameters<FakeAdapter['uiTree']>) => (log.push('read'), read(...a));
    fake.tap = async (x: number, y: number) => (log.push('tap'), tap(x, y));
    fake.typeText = async (text: string) => (log.push(`type:${text}`), type(text));
    return log;
  };
  /** What the fill asked between its focus tap and its first typing. */
  const betweenTapAndType = (log: string[]) => log.slice(log.indexOf('tap') + 1, log.findIndex((e) => e.startsWith('type:')));
  /** Run `then` on the live field right after the focus tap lands. */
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

  // A107: the read finds a field keyboard avoidance moved on focus before the clear changes the text a `value:`, `text:`
  // or `label:` selector matches. Its cost is this one tree read, on this row alone; a sole `id` keeps matching, no read.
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

  // A125: as after a clear, the read finds a field moved on focus before the typing changes the text a `value:`, `text:`
  // or `label:` selector matches; a sole `id` keeps matching, no read. The count and the earlier text stay the pre-tap
  // field's; the read's screen feeds the twin fallback and `whereTyped` (the on-return cases below).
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
    // Every rect moves up 100 on focus and the first typing keeps 3 of 9. With the other inputs taken from the pre-tap
    // tree (keyed by rect), every one reads gone: `unproven`, no retype.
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

  // A125: the read after focus feeds more than the twin. Its screen is the one `whereTyped` (fill-type.ts) takes the
  // other inputs from, keyed by rect; with no read they come from the resolution's tree. On an adapter that types a
  // dropped tail again (on-return: iOS), a layout moved on focus proves the tail by a `label:` and leaves it unproven
  // by a sole `id`: the same field, typed onto the same plain text, lands by one selector and fails by the other.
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
      const sent = first ? text.slice(0, 2) : text; // the first typing keeps 2 of ` Novak`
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
    // The length rule's `held + typed` with a `held` of 0 passed 5 + 6 ≥ 8.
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

  // A2: the said-plain failure is a landing of its own (fill-landing.ts#Landing `said-plain`): a reading LONGER than
  // typed stops the poll at once, a shorter one polls the whole budget (it may still be arriving).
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
    expect(longerReads.n).toBe(3); // the settle wait (2), the first value poll — it stops there
    const shorter = field({ secure: false });
    appendBullets(shorter, 2);
    const shorterReads = counted(shorter);
    await expect(fillField(shorter, { id: 'amount_input' }, 'password', FAST)).rejects.toThrow(SAID_PLAIN);
    expect(shorterReads.n).toBe(7); // the settle wait (2), the whole value poll (5)
  });

  // A2: this failure leaves through the typing's `missed`; the reply must stay the same even when another
  // input changed while typing (a masked reading proves no missing tail, so nothing reads as typed elsewhere).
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
      if (note) note.value = text.slice(-2); // the dropped `rd` appended to another input
    };
    const failed = await fillField(fake, { id: 'amount_input' }, 'password', FAST).then(
      () => undefined,
      (e: Error) => e.message,
    );
    expect(failed).toBe(`fill: typed 8 characters but the field shows 6 ${SAID_PLAIN}`);
  });

  it('accepted residual (R1, ADR 0028): a field WRONGLY said plain, autofilled with N bullets on focus, dropping exactly N keys, passes silently', async () => {
    // With the re-read the count would start at 3 and `3 + 5` fail; skipped, the field shows 3 + (5 − 3) = 5 bullets,
    // the typed length — the one reading no read-back can tell from a landed fill. Recorded, not wanted: if this ever
    // fails, the residual is closed and ADR 0028 must say so.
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
      fake.typed.push(text); // nothing reaches the field
    };
    await expect(fillField(fake, { id: 'amount_input' }, '903123456', FAST)).rejects.toThrow(
      'fill: typed 9 characters but the field shows 5 (content withheld from this error)',
    );
  });

  it('accepted residual 3 (ADR 0028\'s D64 amendment): a "+421 " prefix inserted on focus that holds the typed `421`, none of the typing taken, passes', async () => {
    // With the re-read, `before` would be `+421 ` and the unchanged reading fail as "did not change"; skipped, `before`
    // is the pre-tap `''`, so the whole reading is the typing and holds the value. Recorded, not wanted (residual 3 as
    // ADR 0028's D64b-3 amendment restates it): if this ever fails, the residual is closed and ADR 0028 must say so.
    const fake = field({ secure: false });
    onFocus(fake, (f) => (f.value = '+421 '));
    fake.typeText = async (text: string) => {
      fake.typed.push(text); // nothing reaches the field
    };
    const { readBack, focusUnread } = await fillField(fake, { id: 'amount_input' }, '421', FAST);
    expect(readBack).toEqual({ kind: 'landed' });
    expect(focusUnread).toEqual({ shows: 5 }); // D64b-3: it lands saying so, with no read more
    expect(fake.typed).toEqual(['421']);
  });

  it('D64b-3: only the skipped re-read says its text went unread — not a reading that is the value, a clear fill, or a selector that keeps the re-read', async () => {
    // Skipped, the reading exactly the value: nothing to say.
    expect((await fillField(field({ secure: false }), { id: 'amount_input' }, '421', FAST)).focusUnread).toBeUndefined();
    // The re-read ran (a source that does not say plain): the inserted text is `before`, and the keys land past it.
    const reread = field({});
    onFocus(reread, (f) => (f.value = '+421 '));
    const readBack = await fillField(reread, { id: 'amount_input' }, '421', FAST);
    expect(readBack.readBack).toEqual({ kind: 'landed' });
    expect(readBack.focusUnread).toBeUndefined();
    // The re-read ran (a plain field by a label selector, which may stop matching): the same.
    const byLabel = field({ secure: false });
    onFocus(byLabel, (f) => (f.value = '+421 '));
    const labelled = await fillField(byLabel, 'label:Amount', '421', FAST);
    expect(labelled.readBack).toEqual({ kind: 'landed' });
    expect(labelled.focusUnread).toBeUndefined();
    // With clear: the reading must equal the value.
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

// The dismissal itself (`dismissKeyboard`) is keyboard.ts's and is pinned per
// model in tests/interact/keyboard-window.test.ts and keyboard-in-tree.test.ts.
// What stays here is the seam between the two calls.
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

/**
 * What text averi types (interact/type-text.ts): a
 * value holding a control character is refused BEFORE any device call: a
 * refusal reached after the fill's focus tap and clear would wipe the field
 * and then fail. Every adapter method is recorded through a proxy, so "no
 * device call" means none at all, a tree read included.
 */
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
        // The remedy names pressKey('enter') for a newline and a return only.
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
    fake.typeable = PERMISSIVE; // the control check is the platform-free rule; what the adapter types is its own (below)
    await fillField(fake, { id: 'amount_input' }, 'a b é\u0085', FAST);
    expect(fake.typed).toEqual(['a b é\u0085']);
  });
});

/**
 * D43a (docs/adr/0037-a-value-the-adapter-cannot-type-is-refused-before-any-device-call.md): a value holding a
 * character the adapter cannot type is refused where a control character is — before the field is resolved, so no
 * tree read, no keyboard dismissal, no focus tap, no clear and nothing typed.
 */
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

/**
 * D43 (ADR 0037's D43 amendment): on an iOS project with the WDA tree source the adapter declares WDA_TYPEABLE and types
 * what idb cannot through `/wda/keys`. The fill is untouched in kind: it types once, reads back as before, types a
 * dropped tail again (by the tail's own characters, per call), and words a garbled landing without its content.
 */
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

// docs/bugs/2026-10-08-ios-fill-unverified-reports-filled-and-cleared.md:
// a floating-label `text` node selected by its label was reported "Filled …
// (22 characters, cleared first)" with nothing cleared and nothing typed.
describe('fillField — what it did, not what was asked (measured iOS idb shapes, 2026-10-08)', () => {
  const inputOf = (fake: FakeAdapter) => fake.live().children.find((n) => n.role === 'textfield');

  it('a floated label (value held, label above the input): no delete, nothing typed — NOT verified, clear unmeasured, the input named', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    const result = await fillField(fake, 'text:"IBAN*"', 'DE89370400440532013000', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([]); // the label has no value: no length, no delete
    expect(inputOf(fake)?.value).toBe('XX12345'); // nothing reached the field — as measured
    expect(result).toMatchObject({ role: 'text', clear: 'unmeasured', readBack: { kind: 'no-value' } });
    expect(result.notInput).toEqual({
      input: { identifier: 'TextFieldWithComponentStyle', rect: { x: 26, y: 366, width: 350, height: 30 }, overlaps: false },
    });
  });

  it('a label over the empty input: the tap focuses the field and the text lands — still NOT verified (the label is read back), warned not refused', async () => {
    const fake = idbFloatingLabelFake('Value*', null);
    const result = await fillField(fake, 'text:"Value*"', '7.25', { ...FAST, clear: true });
    expect(inputOf(fake)?.value).toBe('7.25'); // a refusal would have broken this fill
    expect(result).toMatchObject({ role: 'text', clear: 'unmeasured', readBack: { kind: 'no-value' } });
    expect(result.notInput).toEqual({ input: expect.objectContaining({ overlaps: true }) });
  });

  it('the input itself by its old value: the clear and the read-back find it again by identity, so the fill is verified', async () => {
    // Before 2026-10-08 the `value:` selector stopped matching after the
    // clear, which read as "empty" (clear done) and as "no value" (read-back).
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
        f.value = (f.value === f.placeholder ? '' : (f.value ?? '')) + text; // the placeholder goes with the first key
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
      expect(log.slice(log.indexOf('tap') + 1, log.indexOf('type'))).toEqual(['delete', 'read']); // no read before the deletes
      expect(fake.focused?.value).toBe('abc');
      expect(moved).toMatchObject({ clear: { cleared: 2 }, readBack: { kind: 'landed' } });
    });
  });

  it('a node of another role whose value TOOK the text is an input whatever its role: no not-input finding', async () => {
    resetLayout();
    const search = el({ role: 'other', identifier: 'search', value: null }); // constructed: no measured input reads `other`
    const fake = new FakeAdapter({ s: screen(search) }, 's');
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      const live = fake.live().children[0];
      live.value = (live.value ?? '') + text;
    };
    const result = await fillField(fake, 'id:search', 'milk', FAST);
    expect(result).toMatchObject({ role: 'other', readBack: { kind: 'landed' }, notInput: undefined });
  });

  // A WDA StaticText exposes its label as its value.
  it('a non-input whose value never changes is NOT the field: no throw, no delete, readBack not-taken, the input named', async () => {
    resetLayout();
    const fake = new FakeAdapter(
      { s: screen(node({ role: 'text', identifier: 'title', value: 'Meno', rect: { x: 0, y: 0, width: 100, height: 10 } }), el({ role: 'textfield', identifier: 'name' })) },
      's',
    );
    const appended = await fillField(fake, 'id:title', 'e', FAST); // "Meno".includes("e") — no proof
    expect(appended).toMatchObject({ role: 'text', readBack: { kind: 'not-taken' }, notInput: { input: expect.objectContaining({ identifier: 'name' }) } });
    const cleared = await fillField(fake, 'id:title', 'abc', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([]); // "Meno".length is not the field's
    expect(cleared).toMatchObject({ clear: 'unmeasured', readBack: { kind: 'not-taken' } });
  });

  // Taken for the field, the label would have the retry delete its length into the focused one.
  it('a label whose value changes on focus (`Name` → `Name*`) is not the field: no delete into the focused one, not-taken', async () => {
    resetLayout();
    const label = node({ role: 'text', identifier: 'name_label', value: 'Name', rect: { x: 0, y: 0, width: 100, height: 10 } });
    const field = node({ role: 'textfield', identifier: 'name', value: 'jan.novak', rect: { x: 0, y: 20, width: 100, height: 10 } });
    const fake = new FakeAdapter({ s: screen(label, field) }, 's');
    const liveField = () => fake.live().children[1];
    fake.onTap = (_id, self) => {
      self.live().children[0].value = 'Name*'; // the label marks focus
      self.focused = liveField(); // and the tap focused the field under it
    };
    const result = await fillField(fake, 'id:name_label', 'abc', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([]); // not clearText(5) into "jan.novak"
    expect(liveField().value).toBe('jan.novakabc'); // typed, unchecked — as the reply says
    expect(result).toMatchObject({ clear: 'unmeasured', readBack: { kind: 'not-taken' }, notInput: { input: expect.objectContaining({ identifier: 'name' }) } });
  });

  // D79: a `not-taken` reading (a non-input showing its own text) is worded only after a retry
  // (fill-type.ts). Through fillField its earlier text is its own text — what it showed before typing (fill.ts's
  // `shownBeforeTyping`) — so its own text again reads `unchanged`, an equal count that says why; no `equal`
  // clause reaches this route (the fill-landing rows of `55` after `5` and `1 ` after `1` are Differences no reply
  // words). Pinned: a text `55` that takes the typing (`5555`), then shows its own text after the wipe and retype.
  it('a non-input showing its own `55` again after the retype: worded as unchanged, never bare equal counts (D79)', async () => {
    resetLayout();
    const title = node({ role: 'text', identifier: 'title', value: '55', rect: { x: 0, y: 0, width: 100, height: 10 } });
    const fake = new FakeAdapter({ s: screen(title, el({ role: 'textfield', identifier: 'name' })) }, 's');
    const live = () => fake.live().children[0];
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      live().value = fake.typed.length === 1 ? `55${text}` : '55'; // it takes the first typing, then shows its own text again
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
      live().value = (live().value ?? '') + text + '!'; // it takes the text, and decorates it
    };
    fake.clearText = async (count: number) => {
      fake.deletes.push(count);
      live().value = (live().value ?? '').slice(0, -count) || null;
    };
    await expect(fillField(fake, 'id:title', 'abc', { ...FAST, clear: true })).rejects.toThrow(
      /^fill: typed 3 characters \(after one wipe and retype\) but the field shows 4 \(content withheld from this error\); the matched node is role text, not a textfield — .* the nearest input is textfield id:"name"/,
    );
    expect(fake.deletes).toEqual([4]); // the retry's wipe of what it showed: "abc!"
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
    expect(fake.deletes).toEqual([7]); // "oldmilk" — the observed value, not the unmeasured start
    expect(live().value).toBe('milk');
    expect(result).toMatchObject({ role: 'other', clear: 'unmeasured', readBack: { kind: 'landed' }, notInput: undefined });
  });

  // Identity is not screen identity.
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
      fake.current = 'next'; // typing submitted and navigated
    };
    const result = await fillField(fake, 'role:textfield value:"XX12345"', 'abc', { ...FAST, clear: true });
    expect(result).toMatchObject({ readBack: { kind: 'lost', why: 'screen-changed' } }); // not a false "landed" off screen B's field
  });

  // iOS device check (2026-10-08, re-run at e9e6509): the IBAN field held
  // `XX12345` with an inline `iban_input_error` under it; the clear and the
  // typing landed, the error went away and an `iban_notice` appeared — the
  // screen's id set changed, so the identity fallback rightly refused. The
  // reply then said the TEXTFIELD "exposes no value" — a node that had just
  // had 7 characters deleted. Not found is said as not found, and an input
  // that was not found gets no not-a-textfield ⚠.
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
    expect(inputOf(fake)?.value).toBe('DE89370400440532013000'); // the field DID hold the text — as measured
    expect(result).toMatchObject({ role: 'textfield', clear: { cleared: 7 }, readBack: { kind: 'lost', why: 'screen-changed' }, notInput: undefined });
    expect(judgeFill(result)).toMatchObject({ did: 'typed', reasons: [{ code: 'lost', why: 'screen-changed' }], caveats: [] });
  });

  it('counts are singular for one: `1 character` in the clear-twice error', async () => {
    resetLayout();
    const fake = new FakeAdapter({ s: screen(el({ role: 'textfield', identifier: 'pin', value: 'xyz' })) }, 's');
    fake.clearText = async (count: number) => {
      fake.deletes.push(count);
      const f = fake.live().children[0];
      f.value = (f.value ?? '').slice(0, -1); // one delete per round lands: "xy", then "x"
    };
    await expect(fillField(fake, 'id:pin', '', { ...FAST, clear: true })).rejects.toThrow('fill: field still shows 1 character after clearing twice');
  });

  // `lost` is the LAST read's finding, reset on every read.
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
      hidden = true; // only the first read after typing misses the label
      return { ...tree, children: tree.children.filter((n) => n.role !== 'text') };
    };
    const result = await fillField(fake, 'text:"IBAN*"', 'DE89', FAST);
    expect(hidden).toBe(true);
    expect(result.readBack.kind).toBe('no-value');
    expect(result.readBack).toEqual({ kind: 'no-value' }); // no reason rides on any kind but lost
  });

  // The read after the first
  // delete lost the field (the keyboard moved it, the value selector no
  // longer matches), which read as "empty" — `Filled … (0 characters,
  // cleared 7 characters first)` while the field still held `XX`.
  describe('a clear whose read after the delete does not find the field', () => {
    const probe = () => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
      const input = () => fake.live().children.find((n) => n.role === 'textfield')!;
      fake.clearText = async (count: number) => {
        fake.deletes.push(count);
        const f = input();
        f.value = (f.value ?? '').slice(0, -5) || null; // only 5 of the 7 went
        f.rect = { ...f.rect, y: 200 }; // and the keyboard pushed the form up
      };
      return { fake, input };
    };

    it('a clear alone is NOT verified: readBack lost, unmatched — never a verified empty field', async () => {
      const { fake, input } = probe();
      const result = await fillField(fake, 'role:textfield value:"XX12345"', '', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([7]); // sent once; the loop does not delete blind
      expect(input().value).toBe('XX');
      expect(result).toMatchObject({ role: 'textfield', clear: { cleared: 0, deletes: 7 }, readBack: { kind: 'lost', why: 'unmatched' }, notInput: undefined });
      expect(judgeFill(result)).toMatchObject({ did: 'cleared', sent: { what: 'deletes', n: 7 }, reasons: [{ code: 'lost', why: 'unmatched' }] });
    });

    // A104: nothing saw the field empty, so the typing after it is not said to follow "cleared 7 characters".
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
    expect(result.readBack).toEqual({ kind: 'no-value' }); // no reason rides on any kind but lost
  });

  // A125: without clear on a plain field holding text, a selector other than a sole `id` reads the field after focus —
  // the screen the twin is guarded by — so a value selector the typing stops matching is followed: verified.
  it('the identity fallback is asked after typing onto plain text by a value selector: the read after focus guards it', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX');
    const result = await fillField(fake, 'role:textfield value:"XX"', 'abc', FAST);
    expect(inputOf(fake)?.value).toBe('XXabc');
    expect(result).toMatchObject({ readBack: { kind: 'landed' } });
  });

  // After a clear the earlier text is what the clear left (its last read), not the field the typing would start from
  // without one: a typing that never reaches the emptied field reads "did not change", not a text that vanished.
  it('a value after a clear that never reaches the field: the earlier text is the cleared one — worded "did not change"', async () => {
    resetLayout();
    const fake = new FakeAdapter({ form: screen(node({ role: 'textfield', identifier: 'iban', value: 'XX', rect: { x: 26, y: 366, width: 350, height: 30 } })) }, 'form');
    fake.typeText = async (text: string) => void fake.typed.push(text); // the typing never reaches the field
    await expect(fillField(fake, 'id:iban', 'abc', { ...FAST, clear: true })).rejects.toThrow(/the field did not change/);
    expect(fake.deletes).toEqual([2]);
  });

  // A125: the count and the earlier text are the pre-tap field's whatever the selector, so what the field's text decides
  // is decided as for a sole `id` (no read) — not all of the verdict: `whereTyped` takes the read's screen (the on-return
  // cases of the post-focus re-read's describe). Here focus changes what the field shows and the typing never
  // reaches it: by the field read after focus, the reformatted one would be worded "did not change" and the masked one
  // counted from the bullets it showed then.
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
      fake.typeText = async (text: string) => void fake.typed.push(text); // the typing never reaches the field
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
      // With the twin the selector is two matches pre-tap; 'first' picks the real field.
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
          node({ role: 'textfield', identifier: 'collapsed', rect: { x: 50, y: 0, width: 0, height: 10 } }), // zero-area, touching the label: never a candidate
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
    expect(reads).toBe(5); // settle (2) + post-focus length read (1) + value poll (2) — no extra read for the finding
    reads = 0;
    await fillField(fake, 'text:"IBAN*"', '', FAST);
    expect(reads).toBe(3); // settle (2) + the one read the finding needs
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
    expect(result.clear).toMatchObject({ cleared: 4 }); // not the 2 the second pass deleted
  });

  it('Android: an EditText resolved directly is verified, says what it cleared, and carries no finding', async () => {
    const fake = formFake('2.50');
    const result = await fillField(fake, { id: 'amount_input' }, '7', { ...FAST, clear: true });
    expect(result).toEqual({ note: undefined, keyboardHidden: undefined, maskedAppend: undefined, role: 'textfield', typed: 1, clear: { cleared: 4, deletes: 4, end: { kind: 'empty' } }, readBack: { kind: 'landed' }, notInput: undefined });
  });
});

/**
 * docs/bugs/2026-10-09-android-clear-reads-edittext-hint-as-content.md: every
 * tree source reports an EMPTY field's hint or placeholder AS its value —
 * uiautomator's `text` on API 33 (`text="Last name"`, the Contacts editor),
 * idb's AXValue and WDA's `value` (`value 'Company'`, the iOS Contacts sheet),
 * all measured 2026-10-09 — and `clear: true` threw `field still shows 9
 * characters after clearing twice` on each, after the field had emptied.
 *
 * `hintedField` plays that widget: the field holds `content`, and the tree
 * shows `hint` whenever it holds nothing. `placeholder` set: the source also
 * NAMES the placeholder (WDA's placeholderValue, a dump's `hint` attribute);
 * unset: it does not (idb, the API 33 dump) — the measured shape.
 */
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
      expect(fake.deletes).toEqual([1, 9]); // "Q", then the hint's length into the empty field — measured as 1 + 9 DEL
      expect(fake.typed).toEqual(['Probe']);
      expect(real()).toBe('Probe');
      // Landed: the field shows the value. Nothing saw the clear end empty (the hint, or a field ignoring deletes), so
      // no "cleared 1 character first" (A104); a verified fill says no deletes either.
      expect(result).toMatchObject({ clear: { cleared: 0, deletes: 10, end: { kind: 'unchanged', shows: 9 } }, readBack: { kind: 'landed' } });
      expect(fillReply(result, 'id:last_name')).toBe('Filled id:last_name (5 characters)');
    });

    it('a clear ALONE on the EMPTY field: no throw — a clear that sent its deletes, NOT verified, naming hint and deaf field alike', async () => {
      const { fake, real } = hintedField('');
      const result = await fillField(fake, { id: 'last_name' }, '', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([9]); // one round, unchanged — not 2 × 9 and a throw
      expect(real()).toBe('');
      // Nothing was SEEN deleted (the first round changed nothing): cleared 0; the deletes that went out are counted apart.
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
      expect(fillReply(result, 'id:last_name')).toMatch(/^Cleared id:last_name \(14 deletes sent\) — NOT verified: the field still shows 9 characters/); // every round, not the first's 5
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
      expect(fake.deletes).toEqual([]); // `Company` was never content
      expect(real()).toBe('Acme');
      expect(result).toMatchObject({ clear: { cleared: 0 }, readBack: { kind: 'landed' } });
      expect(result.clear).toMatchObject({ end: { kind: 'empty' } });
    });

    // A116: WDA's search field as measured on mp-native's Account Detail (tests/fixtures/wda-capture-account-detail-bar-shown.json):
    // type `SearchField`, empty, its value its placeholderValue "Search". It reads as an input, so its placeholder is
    // no content to delete, and a fill into it is an input's fill.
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

    // A field that shows exactly its placeholder may be empty or may HOLD that
    // very text; a clear alone that deleted nothing never saw which. Not
    // verified — never "Filled".
    it('a clear ALONE on a field showing only its placeholder: nothing deleted, and NOT verified — empty, or holding that text', async () => {
      const { fake } = hintedField('', { hint: 'Company', named: true });
      const result = await fillField(fake, { id: 'last_name' }, '', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([]);
      expect(result).toMatchObject({ clear: { cleared: 0, end: { kind: 'empty', placeholder: 'shown' } }, readBack: { kind: 'nothing-typed' } }); // the facts; judgeFill makes them the placeholder reason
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
        fake.typed.push(t); // the typing never lands: the field still shows `Search`
      };
      await expect(fillField(fake, { id: 'last_name' }, 'ear', FAST)).rejects.toThrow(/^fill: typed 3 characters but the field shows 6/);
      // The one reading the tree cannot tell apart: the value IS the placeholder's text (without clear).
      const same = hintedField('', { hint: 'Search', named: true });
      await expect(fillField(same.fake, { id: 'last_name' }, 'Search', FAST)).resolves.toMatchObject({ readBack: { kind: 'placeholder' } });
    });

    it('the clear-fill retry wipes what the field HOLDS: a field showing only its placeholder gets no deletes', async () => {
      const { fake, real } = hintedField('', { hint: 'Company', named: true });
      const origType = fake.typeText.bind(fake);
      let drop = 1;
      fake.typeText = async (t: string) => {
        if (drop-- > 0) return void fake.typed.push(t); // the first typing is dropped whole
        return origType(t);
      };
      await fillField(fake, { id: 'last_name' }, 'Acme', { ...FAST, clear: true });
      expect(fake.deletes).toEqual([]);
      expect(fake.typed).toEqual(['Acme', 'Acme']);
      expect(real()).toBe('Acme');
    });
  });

  // D63: without clear, a reading still what the field showed when typing began passed whenever that text held the
  // value. The unnamed twin of the named `Search` above, as idb and the API 33 dump give it, and a prefilled field.
  describe('without clear, a field that never changed is no fill, though its earlier text holds the value (D63)', () => {
    const dropsEveryKey = (fake: FakeAdapter) => {
      fake.typeText = async (t: string) => {
        fake.typed.push(t); // the typing never lands: the field shows what it showed before
      };
    };

    it('a prefilled field that drops every key: did not change', async () => {
      const { fake, real } = hintedField('Hello world');
      dropsEveryKey(fake);
      await expect(fillField(fake, { id: 'last_name' }, 'world', FAST)).rejects.toThrow(/^fill: typed 5 characters but the field shows 11 — the field did not change/);
      expect(fake.typed).toEqual(['world']); // nothing typed again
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
        if (fake.focused) fake.focused.value = '•'.repeat(8); // autofill on focus (Android, measured 2026-09-18)
      };
      appendBullets(fake);
      await expect(fillField(fake, { id: 'pw' }, 'secret', FAST)).resolves.toMatchObject({ readBack: { kind: 'landed' }, maskedAppend: { held: 8 } });
    });

    describe('a placeholder of four bullets (measured on iOS 27.0, WebDriverAgent; ADR 0043, the A192 amendment)', () => {
      const dots = (value: string) => {
        resetLayout();
        return new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'pw', value, placeholder: '••••', secure: true })) }, 'form');
      };
      /** The field as iOS shows it: `held` characters and those typed, as bullets, or its placeholder with none. */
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

/**
 * docs/bugs/2026-10-09-fill-mismatch-error-says-equal-counts-when-app-transforms-text.md:
 * UIKit's sentence auto-capitalisation turned a typed `hello` into `Hello`
 * (iOS 27.0, Contacts Notes, measured 2026-10-09) and the error read `typed 5
 * characters but the field shows 5 (content withheld from this error)`. Still
 * a failure — the field does not hold the value asked for — but the message
 * says what differs, in counts, never in content.
 */
describe('fillField — the mismatch error says what differs, without content (2026-10-09)', () => {
  /** A Notes-like field: `transform` is the app's hand on the whole text after each change. */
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
    expect(message).toMatch(/^fill: typed 5 characters but the field shows 11 — the typed text is there but for letter case, 1 character differing:/); // not the 5 of `HELLO`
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

  // D18: a de-DE thousands mark reads as a 3-decimal mask's point would — passed, with a ⚠ caveat.
  it('a field that adds a `.` between thousands is filled, the point said as a caveat', async () => {
    const result = await fillField(transforming(null, (s) => s.replace(/\./g, '').replace(/^(\d)(\d{3})$/, '$1.$2')), { id: 'notes' }, '1234', FAST);
    expect(result).toMatchObject({ readBack: { kind: 'landed' }, reformatted: { added: 1, point: '.' } });
    expect(fillReply(result, 'id:notes')).toBe(
      "Filled id:notes (4 characters)\n⚠ the field shows them reformatted: 1 separator added — it added '.': check it is a thousands separator, not a decimal point",
    );
  });

  // A cents mask's decimal point changes the amount, so it fails — naming the check and the remedy, not the value.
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

/**
 * docs/bugs/2026-10-09-android-fill-into-a-field-that-drops-everything-reads-
 * exposes-no-value.md (round-6b device check, F-1.1): mp-native's SWIFT
 * `amount_input` (a Compose TextField, digits only) fed `abc` dropped all
 * three letters and stayed empty — and an empty field dumps no `text`, so
 * the read-back saw null and said "the matched node exposes no value (role
 * textfield)": NOT verified, never "did not land", so `optional:` passed
 * over it. An input's null value is empty (types.ts#UiNode.value).
 */
describe('fillField — a textfield whose null value is empty: a dropped fill is a mismatch (2026-10-09)', () => {
  /** The SWIFT amount field: empty (null), and it keeps only digits. */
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
    expect(sleeps.slice(sleeps.indexOf(DEFAULT_FOCUS_DELAY_MS) + 1)).toEqual([2, 2, 2, 2]); // the whole poll, five reads, not a stop on the second empty read
  });

  it('with clear: no delete (nothing held), one retype, then the same mismatch', async () => {
    const fake = digitsOnly();
    const error = await failureOf(fillField(fake, { id: 'amount_input' }, 'abc', { ...FAST, clear: true }));
    expect(fake.deletes).toEqual([]);
    expect(fake.typed).toEqual(['abc', 'abc']);
    expect(error.message).toMatch(/^fill: typed 3 characters \(after typing it once more\) but the field shows 0 — the field did not change/); // nothing held: no wipe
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
        if (++reads === 3 && field) field.value = text; // Compose state catches up on the third read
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

/**
 * The review of fix/r3-fill (2026-10-09) probed the hint-aware clear and the
 * mismatch wording with shapes the first round missed (its probes A–K; the
 * letters are kept in the test names). The clear's RULES behind A, E, I, J,
 * K and the third round are rows of tests/interact/fill-clear.test.ts
 * (clearStep, one reading at a time) and the mismatch's kinds rows of
 * fill-landing.test.ts (readingOf); what stays here for those is the
 * driver's part — the device calls in their order and count, and the facts
 * it hands on.
 */
describe('fillField — the review probes of the hint-aware clear (2026-10-09)', () => {
  it('A: a MASKED field the deletes and the typing never reach (the focus tap missed) fails as clear-twice — bullets are no hint', async () => {
    // Stopping on the unchanged bullets let the typing go nowhere too, and the
    // masked read-back (by length: 8 bullets for an 8-character value)
    // reported "Filled" with the OLD password in place — the finportal
    // `invalid_grant` class.
    resetLayout();
    const fake = new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'pw', value: '••••••••' })) }, 'form');
    fake.onTap = (_id, self) => {
      self.focused = undefined; // the tap focused nothing
    };
    await expect(fillField(fake, { id: 'pw' }, 'newpass1', { ...FAST, clear: true })).rejects.toThrow('fill: field still shows 8 characters after clearing twice');
    expect(fake.deletes).toEqual([8, 8]);
    expect(fake.typed).toEqual([]);
  });

  it('B: clear + a value EQUAL to the named placeholder, the typing dropped: the field shows the placeholder — NOT verified', async () => {
    const { fake, real } = hintedField('Zed', { hint: 'Company', named: true });
    fake.typeText = async (t: string) => {
      fake.typed.push(t); // dropped: the empty field keeps showing `Company`
    };
    const result = await fillField(fake, { id: 'last_name' }, 'Company', { ...FAST, clear: true });
    expect(real()).toBe('');
    expect(result).toMatchObject({ clear: { cleared: 3 }, readBack: { kind: 'placeholder' } });
    expect(fillReply(result, 'id:last_name')).toBe(
      "Typed 7 characters into id:last_name (cleared 3 characters first) — NOT verified: the field shows exactly its placeholder's text — empty, or holding that very text; the tree cannot tell which",
    );
  });

  // Deletes go from the end, so a reading that
  // STARTED with the placeholder's text can end on it with text left.
  it('K: a clear alone that ends on the placeholder from a reading that started with it is NOT verified — `Company` may be held text', async () => {
    const { fake, real } = hintedField('Companyabc', { hint: 'Company', named: true });
    const origClear = fake.clearText.bind(fake);
    fake.clearText = async (n: number) => {
      await origClear(3); // 3 of the 10 deletes land
      fake.deletes.splice(-1, 1, n);
    };
    const result = await fillField(fake, { id: 'last_name' }, '', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([10]);
    expect(real()).toBe('Company'); // held, not the placeholder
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
    expect(fake.deletes).toEqual([10, 11]); // the retry wipes `CompanyAcme`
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
      if (fake.focused) fake.focused.value = 'Company'; // the app rejected the input and emptied the field
    };
    await expect(fillField(fake, { id: 'last_name' }, 'company', FAST)).rejects.toThrow(
      // D79: the two counts are equal, and the reading is exactly the placeholder — an emptied field (as here) or
      // typing the app turned into that text; the tree cannot tell which, and the reply says so
      'fill: typed 7 characters but the field shows 7, exactly its placeholder: empty, or the typing turned into that text — the tree cannot tell which (content withheld from this error)',
    );
  });

  // D79: the other reading of the same shape — iOS auto-capitalisation turns a typed `search`
  // into `Search`, the named placeholder's text, in a field that selected its earlier `foo` on focus. The field holds the
  // typing; the reply must not say no key landed. (With clear the same first reading is typed once more and the last
  // reading is `unchanged`; without, it is the final one.)
  it('`search` typed over `foo`, auto-capitalised to the named placeholder `Search`: the reply names both readings, no content (D79)', async () => {
    const { fake } = hintedField('foo', { hint: 'Search', named: true });
    fake.typingDelivery = 'may-arrive-late';
    fake.typeText = async (t: string) => {
      fake.typed.push(t);
      if (fake.focused) fake.focused.value = t.charAt(0).toUpperCase() + t.slice(1); // select-all, auto-capitalised
    };
    const error: Error = await fillField(fake, { id: 'last_name' }, 'search', FAST).then(
      () => {
        throw new Error('Filled');
      },
      (e: Error) => e,
    );
    expect(fake.focused?.value).toBe('Search'); // the field holds the typing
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
    fake.typeText = async (t: string) => origType(t.replace('hello', 'hxllo')); // autocorrect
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
      // D79: the two counts are equal — the reply says some are bullets, not comparable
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
        fake.focused.value = (fake.focused.value ?? '').slice(0, -pending) || null; // lands now, a read late
        pending = 0;
      }
      return real(...a);
    };
    sleeps.length = 0;
    const result = await fillField(fake, { id: 'amount_input' }, '', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([3]);
    expect(sleeps).toEqual([FAST.pollMs, DEFAULT_FOCUS_DELAY_MS, FAST.pollMs]); // the settle pause, the focus delay, the re-read's cadence
    expect(reads).toBe(5); // settle (2), post-focus (1), after the deletes (1), the re-read (1)
    expect(result).toMatchObject({ clear: { cleared: 3 }, readBack: { kind: 'nothing-typed' } });
    expect(result.clear).toMatchObject({ end: { kind: 'empty' } });
  });

  it('J: clear + value on an EMPTY hinted field (the headline device case): nothing claimed deleted — the deletes went into an empty field', async () => {
    const { fake } = hintedField('');
    const result = await fillField(fake, { id: 'last_name' }, 'Probe', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([9]); // one round, then the re-read — no second round into the empty field
    expect(fake.typed).toEqual(['Probe']);
    expect(result).toMatchObject({ clear: { cleared: 0, deletes: 9, end: { kind: 'unchanged', shows: 9 } }, readBack: { kind: 'landed' } });
    expect(fillReply(result, 'id:last_name')).toBe('Filled id:last_name (5 characters)'); // no character claimed, and verified: no deletes said
  });

  it('E: a short first round, then the hint (not a shortening of what was left): one more round, and the unchanged rule decides', async () => {
    const { fake, real } = hintedField('Probe!');
    const origClear = fake.clearText.bind(fake);
    let short = 1;
    fake.clearText = async (n: number) => {
      if (short-- > 0) {
        await origClear(3); // half the deletes land: `Pro`
        fake.deletes.splice(-1, 1, n);
        return;
      }
      return origClear(n);
    };
    const result = await fillField(fake, { id: 'last_name' }, 'Ann', { ...FAST, clear: true });
    expect(fake.deletes).toEqual([6, 3, 9]); // it threw `still shows 9 characters after clearing twice` on the empty field
    expect(real()).toBe('Ann');
    expect(result).toMatchObject({ clear: { cleared: 0, deletes: 18 }, readBack: { kind: 'landed' } }); // ended unchanged on the hint: nothing saw it empty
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
  // docs/bugs/2026-10-19-ios-fill-loses-the-tail-of-its-text-in-a-react-native-single-line-field.md: React Native's
  // controlled single-line TextInput kept a prefix of an `idb ui text` burst in 6 of 12 fills (`Jan` of `Jan Novak`).
  /** typeText lands only the first `keep(text)` characters of each typing, in order of the calls. */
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

  // D24 (docs/adr/0023-fill-types-a-dropped-tail-again.md, amendment 2026-10-31): the fill tells the adapter what it
  // saw — once, after the first tail typed again — and the adapter decides how it types into that app from then on.
  it('tells the adapter the field dropped a tail (noteDroppedTail), once, when the typing landed through the tails typed again', async () => {
    const fake = formFake(null);
    dropping(fake, 3, 3);
    await fillField(fake, { id: 'amount_input' }, 'Jan Novak', FAST);
    expect(fake.typed).toEqual(['Jan Novak', ' Novak', 'vak']);
    expect(fake.droppedTails).toEqual([3]);
  });

  // D28 (docs/adr/0034-a-fill-passes-a-field-that-reformats-as-it-is-typed.md, amendment): iOS React Native's rf2 —
  // the amount field groups by thousands and the burst dropped `89`, leaving `1 234 567,`. Only `89` is typed again,
  // nothing wiped, the drop reported, and the reply says both.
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
    // Nothing is read after the focus tap here (the field held text, no clear): the tree that resolved it is the
    // proof of what the other inputs held before the typing.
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
    expect(fake.droppedTails).toEqual([]); // nothing learned: Android's typing stays as it is (D24)
  });

  // D64 (ADR 0034's D64 amendment): without clear, an earlier text that holds the value does not pass a typing that
  // kept only its head — the value must be in what was typed past the earlier text.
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

  // D71 (ADR 0034's D71 amendment): `55` typed after `5` that kept one key reads the value itself — it replied Filled
  // at once. It fails, naming the select-all reading and `clear: true`, and nothing is typed again.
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

  // D79: D71's refusal of a reading that is the value itself read as equal counts ("typed 2 characters but the field
  // shows 2"), the class of docs/bugs/2026-10-09-fill-mismatch-error-says-equal-counts-when-app-transforms-text.md. It
  // says what an append would have shown — the earlier text's count and the typed one — and no content.
  it.each([
    ['55', '5', 3],
    ['1212', '12', 6],
    ['-5', '-', 3],
  ])('`%s` typed after `%s` into a select-all field: no equal counts, the append count %i, the hedge, no content (D79)', async (value, before, appended) => {
    const fake = formFake(before);
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      if (fake.focused) fake.focused.value = text; // select-all: the typing replaced the text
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

  // D79: any `length` whose earlier text pads the reading up to the typed count would read as equal
  // counts too ("typed 2 characters but the field shows 2"). It says how many of them are past the earlier text.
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

  // D79: a reading shorter or longer than typed keeps its two counts — they differ, and say what is missing or added.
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

  // D71 (ADR 0034's residual 12): an UNNAMED placeholder (idb) with no letter or digit that the
  // value starts with, or whose skeleton the value repeats (`€5` after `€` is the same shape; the fake types ASCII
  // only), is read as the earlier text — a correct fill without clear fails, with the hedge. Its remedy,
  // `clear: true`, is traced here end to end: the clear's delete leaves the placeholder showing (`unchanged`, after the
  // re-read), the typing is judged by equality, and the fill lands.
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
    // the clear: one round deletes the placeholder's length, the re-read still shows it — it ends unchanged, not failed
    expect(result).toMatchObject({ clear: { cleared: 0, deletes: placeholder.length, end: { kind: 'unchanged', shows: placeholder.length } }, readBack: { kind: 'landed' } });
    expect(cleared.deletes).toEqual([placeholder.length]);
    expect(cleared.typed).toEqual([value]);
    expect(cleared.focused?.value).toBe(value);
    // `clear-unchanged` is a reason only of a read-back that did not land (fill-verdict.ts): a plain Filled
    expect(fillReply(result, 'id:amount_input')).toBe(`Filled id:amount_input (${value.length} characters)`);
  });

  /** Two auto-advancing one-digit code boxes and a note under them: a box that has its digit moves the focus on. */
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
    // `1234` into otp1 left `1` there, `2` in otp2 and `34` in the note, and the tail `234` typed again made the note
    // `34234`, the reply saying the field had dropped them.
    const { fake, otp2, note } = otpFake();
    await expect(fillField(fake, { id: 'otp1' }, '1234', FAST)).rejects.toThrow(
      /^fill: typed 4 characters but the field shows 1 .*; the typing left the field: textfield id:"otp2" \(0,40 100x10\) changed while it typed \(the focus moved\), so nothing was typed again$/,
    );
    expect(fake.typed).toEqual(['1234']);
    expect([otp2.value, note.value]).toEqual(['2', '34']);
  });

  // D64: `11 ` after `1` and `-5-` after `-5` read as whole landings too, and say so (select-all, `clear: true`);
  // keys proven typed elsewhere are no select-all, so the reply says where they went and not that.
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
    // D79: the value itself, the hedge gone, the append count kept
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

  /**
   * An exchange form: the amount typed, and a sibling the app recomputes from it (twice the amount) — the bank app's
   * send/receive pairs. The first typing lands only `keep` characters of the amount.
   */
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
    // Read as the focus moving, `converted` going "" → "24" would fail a clear fill that recovered.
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
      // after the typing, one more character arrives before every read: the reading never holds still
      if (fake.typed.length > 0 && fake.focused && (fake.focused.value ?? '').length < 8) fake.focused.value = 'Jan Novak'.slice(0, (fake.focused.value ?? '').length + 1);
      return real();
    };
    await expect(fillField(fake, { id: 'amount_input' }, 'Jan Novak', FAST)).rejects.toThrow('fill: typed 9 characters but the field shows 6 (content withheld from this error)');
    expect(fake.typed).toEqual(['Jan Novak']);
  });
});

describe('fillField — a classic AutoCompleteTextView on Android (A83)', () => {
  // Its dump carries the typed text in `text` like an EditText's; read as a text input, the fill's read-back sees it.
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

// The words each way a clear can end comes to, from the device's readings through fillField to both media: the MCP
// reply (fill-text.ts#fillReply) and the flow line (fill-text.ts#fillStepText). Pinned end to end, so that how
// FillResult carries the clear's facts (fill-clear.ts#clearStep) is free to change while every word stays.
describe('fillField with clear — the reply and the flow line, for each way the clear ends', () => {
  const ID = 'id:amount_input';
  /** A field that shows `hint` as its value while it holds nothing, named as its placeholder or not. */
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
  /** The keyboard moves the field on the first delete, 5 of its 7 landing: the read after it finds no field. */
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
  /** Only `lands` of each round's deletes reach the field. */
  const short = (fake: FakeAdapter, lands: number) => {
    const real = fake.clearText.bind(fake);
    fake.clearText = async (count: number) => {
      await real(Math.min(lands, count));
      fake.deletes.splice(-1, 1, count);
    };
    return fake;
  };
  /** Typing brings a node with an id of its own (an inline error): the screen read after it is another one. */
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
