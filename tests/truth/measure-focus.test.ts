import { describe, expect, it } from 'vitest';
import { IDB_HELPER_CALL_END, IDB_HELPER_CALL_START } from '../../src/adapters/idb.js';
import { loadCatalog } from '../../scripts/truth/catalog.js';
import { ANDROID_FIELDS, byHelper, focus, focusAnswer, focusMain, groupsOf, IOS_FIELDS, judgeFocus, CONTROL, SITUATION_LEAST, WAITS, WANTED, wrongWith, type Field, type FocusGround, type FocusReading, type FocusTrial } from '../../scripts/truth/measure-focus.js';
import type { UiNode } from '../../src/adapters/types.js';
import { appOf, type LabState } from '../../scripts/truth/schema.js';

// A259's leg off the device: a fake app whose field takes the focus some time after the tap, and the rules that judge
// what it held. How long a real field takes is what the device run is for.

interface Fake {
  /** How long after its tap a field takes keys; those sent before are lost, or go where the focus was. */
  ready?: (tag: string) => number;
  /** Early keys go to the field that had the focus. */
  strays?: true;
  /** The keys as this field takes them. */
  taken?: (tag: string, text: string, waited: number) => string;
  /** The last key shows only this long after the typing. */
  lateMs?: number;
  /** A tap on it, its `nth`, does not give it the focus. */
  deaf?: (tag: string, nth: number) => boolean;
  /** The `nth` tap on it never reaches the app. */
  dropped?: (tag: string, nth: number) => boolean;
  /** The device answers nothing between these two times. */
  outage?: readonly [number, number];
  /** After the typing the app reports no value of this field. */
  mute?: (tag: string, waited: number) => boolean;
  /** The app's state cannot be read this often after a typing. */
  unread?: number;
  /** After a typing its state is read once, and never again until a launch. */
  blinded?: true;
  /** The app logs no touch. */
  untold?: true;
  /** How much longer than asked the `nth` wait before a typing is. */
  overshoot?: (nth: number) => number;
  /** The call that types it fails, its keys sent all the same. */
  failing?: (tag: string, waited: number) => boolean;
  /** The tree cannot be read. */
  treeless?: true;
  /** The keyboard never comes up. */
  noKeyboard?: true;
  /** Typing lowers the keyboard, as on iOS. */
  typingLowers?: true;
  /** As Android: a launch after typed keys, with no touch between, focuses the first field and raises the keyboard. */
  keysEndTouch?: true;
  /** The keyboard lies over all of the screen below this. */
  keyboardTop?: number;
  /** The launches that fail, counted from 1. */
  broken?: (launch: number, cell: string) => boolean;
  /** Launched with a text already in every field. */
  filled?: true;
  launchMs?: number;
  bound?: number;
}
function fake(fields: readonly Field[], o: Fake = {}) {
  let clock = 0;
  let launches = 0;
  let waits = 0;
  let silent: string | undefined;
  let unread = 0;
  let blind = false;
  let glimpsed = 0;
  const taps = new Map<string, number>();
  let cell = '';
  let values: Record<string, string> = {};
  let focused: string | undefined;
  let up = false;
  let tapped = -Infinity;
  let previous: string | undefined;
  let keyed = false;
  let owed: { tag: string; text: string; at: number } | undefined;
  let events: LabState['events'] = [];
  const did: string[] = [];
  const out = () => o.outage !== undefined && clock >= o.outage[0] && clock < o.outage[1];
  const reach = () => {
    clock += 50;
    if (out()) throw new Error('device offline');
  };
  const tagsOf = (c: string) => [...new Set(fields.filter((f) => f.cell === c).flatMap((f) => [f.tag, f.from]))];
  const state = (): LabState => {
    if (owed !== undefined && clock >= owed.at) [values, owed] = [{ ...values, [owed.tag]: owed.text }, undefined];
    return {
      cell,
      frames: Object.fromEntries(tagsOf(cell).map((t, i) => [t, { x: 0, y: 100 * i, width: 10, height: 10 }])),
      fields: Object.fromEntries(tagsOf(cell).filter((t) => t !== silent).map((t) => [t, { value: values[t] ?? '', focused: focused === t, error: null }])),
      events: [...events],
    } as unknown as LabState;
  };
  const g: FocusGround = {
    fields,
    keysEndTouch: o.keysEndTouch === true,
    lab: () => ({
      launch: async (c) => {
        reach();
        did.push(`launch ${c}`);
        blind = false;
        clock += o.launchMs ?? 3000;
        if (o.broken?.(++launches, c) === true) throw new Error('no start');
        [cell, focused, up, events, owed, silent] = [c, undefined, false, [], undefined, undefined];
        if (o.keysEndTouch === true && keyed) [focused, up] = [tagsOf(c)[0], true];
        values = o.filled === true ? Object.fromEntries(tagsOf(c).map((t) => [t, 'x'])) : {};
        return state();
      },
      state: async () => ((clock += 20), out() || unread-- > 0 || (blind && glimpsed++ > 0) ? undefined : state()),
    }),
    adapter: {
      uiTree: async () => {
        reach();
        did.push('tree');
        clock += 1000;
        if (o.treeless === true) throw new Error('no tree');
        return {} as UiNode;
      },
      tap: async (_x, y) => {
        const tag = tagsOf(cell)[Math.floor(y / 100)];
        reach();
        did.push(`tap ${tag}`);
        tapped = clock;
        keyed = false;
        taps.set(tag, (taps.get(tag) ?? 0) + 1);
        if (o.dropped?.(tag, taps.get(tag)!) === true) return;
        if (o.untold !== true) events.push({ kind: 'touch', tag: `5,${y}`, at: 0 });
        if (o.deaf?.(tag, taps.get(tag)!) === true) return;
        [previous, focused] = [focused, tag];
        // As the lab: this cell tells a focus by the field's flag alone.
        if (cell !== 'secure-fields') events.push({ kind: 'focus', tag, at: 0 });
        if (o.noKeyboard !== true) up = true;
      },
      typeText: async (text) => {
        const waited = clock - tapped;
        if (out()) throw new Error('device offline');
        did.push(`type ${waited}`);
        keyed = true;
        if (focused === undefined) return;
        // A key each 10 ms.
        const early = Math.min(text.length, Math.max(0, Math.ceil(((o.ready?.(focused) ?? 0) - waited) / 10)));
        if (o.strays === true && previous !== undefined) values = { ...values, [previous]: (values[previous] ?? '') + text.slice(0, early) };
        const whole = (values[focused] ?? '') + (o.taken?.(focused, text, waited) ?? text.slice(early));
        clock += 10 * text.length;
        values = { ...values, [focused]: o.lateMs === undefined ? whole : whole.slice(0, -1) };
        if (o.lateMs !== undefined) owed = { tag: focused, text: whole, at: clock + o.lateMs };
        if (o.typingLowers === true) up = false;
        if (o.mute?.(focused, waited) === true) silent = focused;
        unread = o.unread ?? 0;
        [blind, glimpsed] = [o.blinded === true, 0];
        if (o.failing?.(focused, waited) === true) throw new Error('not by the helper');
      },
    },
    keyboard: async () => (up ? { x: 0, y: o.keyboardTop ?? 1000, width: 10, height: 1000 } : undefined),
    over: () => clock > (o.bound ?? Infinity),
    pause: async (ms) => void (clock += ms + (WAITS.includes(ms) && ms !== 100 ? (o.overshoot?.(++waits) ?? 0) : 0)),
    now: () => clock,
  };
  return { g, did, clock: () => clock };
}
const count = (trials: readonly FocusTrial[], wait: number) => trials.filter((t) => t.wait === wait).length;
const run = async (o: Fake = {}, fields = ANDROID_FIELDS) => {
  const { answer, judged } = await focusAnswer(fake(fields, o).g);
  return { ...answer, judged };
};

describe('what went wrong with the keys', () => {
  it('nothing, whatever separators the field put in', () => {
    expect(wrongWith('SK3142', 'SK31 42', [])).toBeUndefined();
    expect(wrongWith('135798', '135\u00A0798', [])).toBeUndefined();
  });
  it('lost, doubled, reordered, another text, and keys in another field, whole or not', () => {
    expect(wrongWith('7391', '391', [])).toBe('1 lost');
    expect(wrongWith('7391', '', [])).toBe('4 lost');
    expect(wrongWith('7391', '77391', [])).toBe('1 doubled');
    expect(wrongWith('7391', '3791', [])).toBe('reordered');
    expect(wrongWith('7391', '739x', [])).toBe('1 lost, 1 not typed');
    expect(wrongWith('7391', '91', ['email'])).toBe('2 lost, keys in email');
    expect(wrongWith('7391', '7391', ['email'])).toBe('keys in email');
  });
});

describe('the fields', () => {
  for (const [platform, fields] of [['android', ANDROID_FIELDS], ['ios', IOS_FIELDS]] as const) {
    it(`${platform}: its cells are the lab's there, each text holds no character twice, each has another field to come from`, async () => {
      const { cells } = await loadCatalog();
      for (const f of fields) {
        const cell = cells.find((c) => c.id === f.cell);
        expect(cell, f.cell).toBeDefined();
        expect(cell!.platforms ?? [platform]).toContain(platform);
        expect(appOf(cell!.family)).toBe(f.app);
        const tags = cell!.form?.fields.map((x) => x.tag) ?? (f.cell === 'rn-field' ? cell!.targets.map((t) => t.tag) : ['uikit-word', 'uikit-dots']);
        expect(tags).toEqual(expect.arrayContaining([f.tag, f.from]));
        expect(f.from).not.toBe(f.tag);
        expect(new Set(f.text).size).toBe(f.text.length);
      }
      expect(new Set(fields.map((f) => f.field)).size).toBe(fields.length);
      const groups = groupsOf(fields).map(({ field, situation }) => `${field.field} ${situation}`);
      expect(new Set(groups).size).toBe(2 * fields.length);
    });
  }
});

/** The `nth` typing into a field at `wait`, from 1. */
const nthAt = (wait: number, field: string, go: (nth: number) => boolean) => {
  let n = 0;
  return (tag: string, waited: number) => tag === field && waited === wait && go(++n);
};

describe('the leg over a fake app', () => {
  it('a field that takes keys at once: 200 ms, over the trials wanted, the waits in turn; what the count can bound is said', async () => {
    const { readings, judged, uncounted, givenUp, cut, missing } = await run();
    expect(WAITS.map((w) => count(readings, w))).toEqual([100, 100, 40]);
    expect([uncounted, givenUp, cut, missing]).toEqual([[], [], false, []]);
    expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/^the wait can be 200 ms: .*none in 100 still allows 3 in 100 \(3\.0 %\) over all, and 3 in 10 \(30\.0 %\) for one field and situation/) });
    // Each field and situation is first proven to take the focus, at today's wait; then drift meets every wait alike.
    expect(readings.slice(0, 10).every((t) => t.wait === CONTROL)).toBe(true);
    for (let i = 10; i + 30 <= readings.length; i++) expect(new Set(readings.slice(i, i + 30).map((t) => t.wait)).size).toBeGreaterThanOrEqual(2);
    expect(new Set(readings.slice(10, 40).map((t) => t.wait))).toEqual(new Set(WAITS));
    for (const f of ANDROID_FIELDS) for (const situation of ['down', 'up']) for (const wait of [100, 200]) expect(readings.filter((t) => t.field === f.field && t.situation === situation && t.wait === wait)).toHaveLength(10);
  });

  it('early keys lost turn the verdict: after 100 ms alone, and after both', async () => {
    const at100 = await run({ ready: () => 150 });
    expect(at100.judged).toMatchObject({ verdict: 'WARN', why: expect.stringMatching(/^LEAVE it at 350 ms, keys went wrong after 100 ms in 10 of 10 \(Compose name, keyboard down: 5 lost\).*wrong 100 of 100 at 100 ms, 0 of 100 at 200 ms, 0 of 40 at 350 ms/) });
    expect(at100.judged.why).not.toContain('200 ms in');
    const both = await run({ ready: () => 250 });
    expect(both.judged).toMatchObject({ verdict: 'WARN', why: expect.stringContaining('200 ms in 10 of 10') });
    expect(both.missing).toEqual([]);
  });

  it('a field wrong in every trial at 100 and 200 and once at 350: LEAVE it, whatever 350 did', async () => {
    const once = nthAt(350, 'pin', (nth) => nth === 3);
    const { judged } = await run({ taken: (tag, text, waited) => ((tag === 'pin' && waited < 350) || once(tag, waited) ? text.slice(1) : text) });
    expect(judged).toMatchObject({ verdict: 'WARN', why: expect.stringMatching(/^LEAVE it at 350 ms, keys went wrong after 100 ms in 10 of 10 \(Compose PIN/) });
    expect(judged.why).toContain('350 ms goes wrong too: Compose PIN 20 of 20 at 100 ms, 20 of 20 at 200 ms, 1 of 8 at 350 ms');
  });

  it('wrong at 350 alone: the line names it at each wait, and nothing is taken out or made up for', async () => {
    const once = nthAt(350, 'N', (nth) => nth === 2);
    const { judged, readings } = await run({ taken: (tag, text, waited) => (once(tag, waited) ? text.slice(1) : text) });
    expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('350 ms goes wrong too: React Native 0 of 20 at 100 ms, 0 of 20 at 200 ms, 1 of 8 at 350 ms') });
    expect(readings).toHaveLength(240);
  });

  it('keys put into the field that had the focus are wrong, the tapped one focused or not', async () => {
    const one = await run({ ready: (tag) => (tag === 'pin' ? 120 : 0), strays: true });
    expect(one.judged).toMatchObject({ verdict: 'WARN', why: expect.stringContaining('(Compose PIN, keyboard up: 2 lost, keys in name)') });
    expect(one.judged.why).not.toContain('IBAN');
    // The first tap of each proves it; one later tap is not taken, and the keys go to the field before.
    const missed = await run({ deaf: (tag, nth) => tag === 'pin' && nth === 6 });
    expect(missed.judged.verdict).toBe('WARN');
    expect(missed.judged.why).toMatch(/keyboard (up: 4 lost, keys in|down: 4 lost)/);
  });

  it('after the typing, no focus or no value is a wrong trial once the field had been focused', async () => {
    const unfocused = await run({ deaf: (tag, nth) => tag === 'N' && nth > 2 && nth % 5 === 0 });
    expect(unfocused.judged).toMatchObject({ verdict: 'WARN', why: expect.stringContaining('React Native, keyboard') });
    expect(unfocused.uncounted).toEqual([]);
    const mute = await run({ mute: nthAt(200, 'iban', (nth) => nth === 4) });
    expect(mute.judged).toMatchObject({ verdict: 'WARN', why: expect.stringMatching(/200 ms in 1 of 10 \(Compose IBAN, keyboard \w+: no value after the typing\)/) });
  });

  it('a typing that fails is not counted, whether its keys landed or not, and is named with its error by wait; keys in another field are wrong all the same', async () => {
    for (const lost of [0, 2]) {
      let sent = 0;
      const { uncounted, judged } = await run({ failing: nthAt(100, 'N', (nth) => nth === 2), taken: (tag, text, waited) => (tag === 'N' && waited === 100 && ++sent === 2 ? text.slice(lost) : text) });
      expect(uncounted).toMatchObject([{ field: 'React Native', wait: 100, why: 'not by the helper', took: true, touched: true }]);
      expect(judged.why).toContain('not counted, not by the helper: 1 at 100 ms, 0 at 200 ms, 0 at 350 ms');
    }
    const strayed = await run({ failing: nthAt(100, 'pin', () => true), ready: (tag) => (tag === 'pin' ? 120 : 0), strays: true });
    expect(strayed.judged).toMatchObject({ verdict: 'WARN', why: expect.stringContaining('(Compose PIN, keyboard up: 2 lost, keys in name (not by the helper))') });
  });

  it('a tap that never reached the app is not counted, wherever its keys went, and is named by wait; one that did and focused nothing is wrong', async () => {
    const { uncounted, judged, readings, givenUp } = await run({ dropped: (tag, nth) => tag === 'pin' && nth > 4 && nth % 5 === 0 });
    expect(uncounted.length).toBeGreaterThan(5);
    expect(uncounted.every((u) => u.why === 'no touch arrived' && u.touched === false && u.took === false && u.held === '')).toBe(true);
    expect(uncounted.some((u) => u.wrong!.includes('keys in '))).toBe(true);
    const by = WAITS.map((w) => `${uncounted.filter((u) => u.wait === w).length} at ${w} ms`).join(', ');
    expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringContaining(`not counted, no touch arrived: ${by}`) });
    expect([givenUp, readings.every((t) => t.touched && t.took)]).toEqual([[], true]);
    // Each reason has its own counts.
    const two = await run({ dropped: (tag, nth) => tag === 'pin' && nth === 6, failing: nthAt(100, 'N', (nth) => nth === 2) });
    expect(two.judged.why).toMatch(/not counted, not by the helper: 1 at 100 ms, 0 at 200 ms, 0 at 350 ms/);
    // A focus or a key proves the tap: a loss is not excused by a touch the app did not log.
    expect((await run({ untold: true, ready: () => 150 })).judged.verdict).toBe('WARN');
    const deaf = await run({ deaf: (tag, nth) => tag === 'N' && nth === 6 });
    expect(deaf.readings.filter((t) => t.wrong !== undefined)).toMatchObject([{ field: 'React Native', touched: true, took: false }]);
  });

  it('five seconds without the device, whenever they come, cost their trials and no field', async () => {
    for (let from = 5_000; from < 120_000; from += 3_700) {
      const { givenUp, uncounted, judged } = await run({ outage: [from, from + 5_000] });
      expect([from, givenUp, judged.verdict]).toEqual([from, [], 'PASS']);
      expect(uncounted.length).toBeLessThanOrEqual(2);
    }
  });

  it('a field that says its focus by its flag alone, and takes no key: focused, so its trials are wrong ones', async () => {
    const { givenUp, judged } = await run({ typingLowers: true, taken: (tag, text) => (tag === 'uikit-word' ? '' : text) }, IOS_FIELDS);
    expect(givenUp).toEqual([]);
    expect(judged).toMatchObject({ verdict: 'WARN', why: expect.stringContaining('(UIKit password, keyboard down: 6 lost)') });
  });

  it("the app's state not readable for a moment after the typing is no wrong trial", async () => {
    for (const unread of [3, 50]) {
      const { judged, readings } = await run({ unread });
      expect([judged.verdict, readings.length, readings.some((t) => t.late)]).toEqual(['PASS', 240, false]);
    }
    // Never readable again: nothing is known of the keys, so nothing is judged.
    const never = await run({ unread: 1000 });
    expect([never.readings, never.uncounted[0].why]).toEqual([[], 'the app reports no state after the typing']);
    // Keys seen in another field before it went are wrong all the same.
    const strayed = await run({ blinded: true, ready: () => 400, strays: true });
    expect(strayed.readings.length).toBeGreaterThan(0);
    expect(strayed.readings.every((t) => t.wrong!.endsWith('(the app reports no state after the typing)'))).toBe(true);
  });

  it('a late key has come: counted, and said', async () => {
    for (const lateMs of [300, 2000]) {
      const { readings, judged } = await run({ lateMs });
      expect(readings.every((t) => t.late && t.wrong === undefined)).toBe(true);
      expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('late but whole: 240') });
    }
  });

  it('a field no tap focuses is tried at 350 for a minute, given up and named; the verdict is for the others only', async () => {
    const { judged, readings, uncounted, givenUp } = await run({ deaf: (tag) => tag === 'iban' });
    expect(givenUp.map((g) => [g.field, g.situation, g.why])).toEqual([['Compose IBAN', 'down', 'no tap focused it'], ['Compose IBAN', 'up', 'no tap focused it']]);
    const its = readings.filter((t) => t.field === 'Compose IBAN');
    expect([...uncounted, ...its].every((t) => t.wait === 350)).toBe(true);
    // With the keyboard up its keys went into the field before: wrong, not dropped.
    expect(its.length).toBeGreaterThanOrEqual(3);
    expect(its.every((t) => t.situation === 'up' && t.wrong!.includes('keys in '))).toBe(true);
    expect(count(readings, 100)).toBe(104);
    expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/^for Compose name \(down, up\), Compose PIN \(down, up\), Compose amount \(down, up\), React Native \(down, up\) only: the wait can be 200 ms.*3 in 13 \(23\.1 %\) for one.*given up: Compose IBAN, keyboard down: no tap focused it/) });
  });

  it('given up only after three failures in a row that span a minute, five seconds after each', async () => {
    const { g, did, clock } = fake(ANDROID_FIELDS, { deaf: (tag) => tag === 'pin' });
    const seen: { clock: number; r: FocusReading }[] = [];
    await focus(g, (r) => void seen.push({ clock: clock(), r }));
    const tries = seen.filter(({ r }) => r.uncounted.length > 0 || r.trials.at(-1)?.field === 'Compose PIN');
    expect(tries.length).toBeGreaterThan(3);
    for (const [i, t] of tries.slice(1).entries()) expect(t.clock - tries[i].clock).toBeGreaterThanOrEqual(5_000);
    const gave = tries.findIndex(({ r }) => r.givenUp.length > 0);
    expect(tries[gave].clock - tries[0].clock).toBeGreaterThanOrEqual(60_000);
    expect(tries[gave - 1].clock - tries[0].clock).toBeLessThan(60_000);
    expect(did.filter((d) => d === 'tap pin')).toHaveLength(tries.length);
    // Slow failures: a minute is past after two, and two are not enough.
    const slow = await run({ broken: (n) => n === 1 || n === 2, launchMs: 70_000 });
    expect(slow.givenUp).toEqual([]);
    const third: FocusReading[] = [];
    await focus(fake(ANDROID_FIELDS, { broken: () => true, launchMs: 70_000 }).g, (r) => void third.push(r));
    expect(third.map((r) => r.givenUp.length).slice(0, 3)).toEqual([0, 0, 1]);
  });

  it('once no plain, no secure or no self-formatting field is left in a situation it stops there, and says so', async () => {
    for (const [tags, kind] of [[['pin'], 'secure'], [['iban', 'amount'], 'self-formatting'], [['name', 'N'], 'plain']] as const) {
      const { judged, readings, uncounted, givenUp, missing } = await run({ deaf: (tag) => (tags as readonly string[]).includes(tag) });
      expect(judged).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringMatching(new RegExp(`^for .* only: PARTIAL, stopped with no ${kind} field with the keyboard (down|up) left: no key went wrong`)) });
      expect([...readings, ...uncounted].every((t) => t.wait === CONTROL)).toBe(true);
      expect([givenUp.length <= 3, missing.length]).toEqual([true, 1]);
    }
    // Lost for good midway: no trial after it, and a loss seen before it still answers.
    const late = { deaf: (tag: string, nth: number) => tag === 'pin' && nth > 12, dropped: (tag: string, nth: number) => tag === 'pin' && nth > 12 };
    const midway = await run(late);
    expect(midway.givenUp).toHaveLength(1);
    expect(midway.uncounted.at(-1)).toMatchObject({ field: 'Compose PIN', why: 'no touch arrived' });
    expect(midway.readings.length).toBeLessThan(200);
    expect(midway.judged.verdict).toBe('INCONCLUSIVE');
    expect((await run({ ...late, ready: () => 150 })).judged).toMatchObject({ verdict: 'WARN', why: expect.stringMatching(/PARTIAL, stopped with no secure field/) });
  });

  it('a wait more than 30 ms over is not counted, and nothing is typed after it; the longest that counts is said', async () => {
    const { g, did } = fake(ANDROID_FIELDS, { overshoot: (nth) => (nth % 9 === 0 ? 31 : nth % 9 === 4 ? 30 : 0) });
    const { answer, judged } = await focusAnswer(g);
    expect(answer.uncounted.length).toBeGreaterThan(5);
    expect(answer.uncounted[0].why).toMatch(/^waited (231|381) ms for (200|350)$/);
    expect(did.filter((d) => d.startsWith('type'))).toHaveLength(answer.readings.length);
    expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('longest real wait 100, 230 and 380 ms') });
  });

  it('a start that fails now and then costs its trial alone', async () => {
    const { judged, uncounted, givenUp } = await run({ broken: (n) => n % 11 === 0 });
    expect(givenUp).toEqual([]);
    expect(uncounted.length).toBeGreaterThan(5);
    expect(uncounted[0]).toMatchObject({ why: 'no start' });
    expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/not counted for another reason: \w/) });
    expect(judged.why).not.toContain('wrong start');
  });

  it('a start from another state does not count, and is told apart by field: a filled field, a keyboard that never comes, one that lies over the field', async () => {
    const filled = await run({ filled: true });
    expect([filled.readings, filled.judged.verdict]).toEqual([[], 'INCONCLUSIVE']);
    expect(filled.uncounted[0].why).toBe('not the state wanted: the field is not empty');
    expect(filled.judged.why).toMatch(/not counted for a wrong start: Compose name \d+, Compose PIN \d+/);
    const down = await run({ noKeyboard: true });
    expect(down.readings.every((t) => t.situation === 'down')).toBe(true);
    expect(down.uncounted[0].why).toBe('not the state wanted: the keyboard is down');
    expect(down.judged).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringContaining('field with the keyboard up left') });
    expect((await run({ keyboardTop: 0 })).uncounted[0].why).toBe('not the state wanted: the keyboard lies over it');
  });

  it('the tree is read once before each focus tap, as a fill does; one that cannot be read costs the trial', async () => {
    const { g, did } = fake(IOS_FIELDS, { typingLowers: true });
    const { trials } = await focus(g);
    expect(did.filter((d) => d === 'tree')).toHaveLength(trials.length);
    for (const [i, d] of did.entries()) if (d.startsWith('type')) expect(did[i - 2]).toBe('tree');
    expect((await run({ treeless: true })).judged.verdict).toBe('INCONCLUSIVE');
  });

  it('Android raises the keyboard at a launch after typed keys: a touch before it, or one launch more, has it down', async () => {
    const twice = (did: readonly string[]) => did.filter((d, i) => d.startsWith('launch') && did[i - 1]?.startsWith('tap') && did[i - 2] === d).length;
    const { g, did } = fake(ANDROID_FIELDS, { keysEndTouch: true });
    const r = await focus(g);
    expect([r.uncounted, r.givenUp, r.cut, twice(did)]).toEqual([[], [], false, 0]);
    // After a failed trial what is in front is not known: nothing is touched, and the launch is made again.
    const failed = fake(ANDROID_FIELDS, { keysEndTouch: true, failing: () => failed.did.filter((d) => d.startsWith('type')).length === 2 });
    const after = await focus(failed.g);
    expect([after.uncounted.map((u) => u.why), after.givenUp, twice(failed.did)]).toEqual([['not by the helper'], [], 1]);
  });

  it('a keyboard left up by the trial before is used without a launch; one the typing lowered is raised again', async () => {
    const acts = (did: string[], from: number, to: number) => did.filter((d) => d !== 'tree').slice(from, to).map((d) => d.replace(/\d+$/, ''));
    const kept = fake(ANDROID_FIELDS);
    await focus(kept.g);
    expect(acts(kept.did, 0, 5)).toEqual(['launch form-basic', 'tap name', 'type ', 'tap pin', 'type ']);
    const lowered = fake(IOS_FIELDS, { typingLowers: true });
    const { trials, uncounted } = await focus(lowered.g);
    expect(acts(lowered.did, 3, 7)).toEqual(['launch form-basic', 'tap email', 'tap pin', 'type ']);
    expect(lowered.did.filter((d) => d.startsWith('launch'))).toHaveLength(trials.length);
    expect(uncounted).toEqual([]);
  });

  it('past the bound what was read is judged and said to be partial: a loss still answers, none does not', async () => {
    const clean = await run({ bound: 300_000 });
    expect([clean.cut, clean.judged.verdict]).toEqual([true, 'INCONCLUSIVE']);
    expect(clean.judged.why).toContain('PARTIAL');
    expect(clean.readings.length).toBeGreaterThan(40);
    expect(Math.abs(count(clean.readings, 100) - count(clean.readings, 200))).toBeLessThanOrEqual(10);
    expect(clean.judged.why).toMatch(/but only \d+ of 60 trials at 100 ms/);
    const most = await run({ bound: 700_000 });
    expect([most.cut, most.missing, count(most.readings, 200) < 100]).toEqual([true, [], true]);
    expect(most.judged).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('PARTIAL') });
    const lossy = await run({ bound: 300_000, ready: () => 150 });
    expect(lossy.judged).toMatchObject({ verdict: 'WARN', why: expect.stringContaining('PARTIAL') });
  });

  it('the answer is handed over after every trial, partial until the last: a process killed at any moment leaves what it read', async () => {
    const kept: Awaited<ReturnType<typeof focusAnswer>>[] = [];
    const last = await focusAnswer(fake(ANDROID_FIELDS, { broken: (n) => n === 3 }).g, (a) => void kept.push(a));
    expect(kept.map((a) => a.answer.readings.length + a.answer.uncounted.length)).toEqual(kept.map((_, i) => i + 1));
    expect(kept).toHaveLength(last.answer.readings.length + 1);
    expect(kept.every((a) => a.judged.why.includes('PARTIAL'))).toBe(true);
    expect(last.judged.why).not.toContain('PARTIAL');
  });
});

describe('the rules', () => {
  const reading = (n: Record<number, number>, change: (t: FocusTrial, i: number) => Partial<FocusTrial> = () => ({})): FocusReading => ({
    trials: Object.entries(n).flatMap(([wait, times]) => Array.from({ length: times }, (_, i): FocusTrial => {
      const t: FocusTrial = { field: ANDROID_FIELDS[i % 5].field, situation: i % 10 < 5 ? 'down' : 'up', wait: Number(wait), waited: Number(wait), held: 'x', late: false, took: true, touched: true };
      return { ...t, ...change(t, i) };
    })),
    uncounted: [],
    givenUp: [],
    cut: false,
  });
  const judge = (r: FocusReading) => judgeFocus(r, ANDROID_FIELDS);
  const enough: Record<number, number> = { ...WANTED };

  it('one key wrong at 100, or at 200 with 100 clean, leaves 350, with the same field wrong at 350 too', () => {
    expect(judge(reading(enough)).verdict).toBe('PASS');
    for (const wait of [100, 200]) for (const too of [wait, 350]) expect(judge(reading(enough, (t, i) => (i === 0 && (t.wait === wait || t.wait === too) ? { wrong: '1 lost' } : {})))).toMatchObject({ verdict: 'WARN', why: expect.stringMatching(new RegExp(`^LEAVE it at 350 ms, keys went wrong after ${wait} ms in 1 of 10 \\(Compose name, keyboard down: 1 lost\\)`)) });
  });

  it('one trial too few at any wait is no answer', () => {
    for (const wait of WAITS) expect(judge(reading({ ...enough, [wait]: enough[wait] - 1 })).verdict).toBe('INCONCLUSIVE');
  });

  it('a run cut by its bound answers from 60 trials at 100 and at 200, whatever 350 has, and says it is partial and its smaller bound', () => {
    const cut = (n: Record<number, number>, change?: Parameters<typeof reading>[1]) => judge({ ...reading(n, change), cut: true });
    expect(cut({ 100: 60, 200: 60, 350: 10 })).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/^PARTIAL, not every trial was made: the wait can be 200 ms.*3 in 60 \(5\.0 %\) over all/) });
    for (const wait of [100, 200]) expect(cut({ 100: 60, 200: 60, 350: 40, [wait]: 59 })).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringContaining(`only 59 of 60 trials at ${wait} ms`) });
    // Every kind in both situations, as a whole run.
    expect(cut({ 100: 60, 200: 60, 350: 40 }, (t) => (t.field === 'Compose PIN' ? { situation: 'down' } : {}))).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringContaining('no secure field with the keyboard up') });
    expect(judge(reading({ 100: 60, 200: 60, 350: 40 })).verdict).toBe('INCONCLUSIVE');
  });

  it('a situation met too seldom is no answer, whatever the count', () => {
    const few = (up: number) => judge(reading(enough, (_, i) => ({ situation: i < up ? 'up' : 'down' })));
    expect(few(SITUATION_LEAST).verdict).toBe('PASS');
    expect(few(SITUATION_LEAST - 1)).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringContaining(`14 of ${SITUATION_LEAST} with the keyboard up`) });
  });

  it('a field given up midway keeps its losses and is not one of those met', () => {
    const givenUp = [{ field: 'Compose PIN', situation: 'up' as const, wait: 100, why: 'x' }];
    expect(judge({ ...reading(enough), givenUp }).why).toMatch(/^for Compose name \(down, up\), Compose PIN \(down\), .* only: no key went wrong, but only no secure field with the keyboard up/);
    expect(judge({ ...reading(enough, (t, i) => (t.wait === 100 && i === 6 ? { wrong: '1 lost' } : {})), givenUp }).why).toMatch(/ only: LEAVE it/);
  });

  it('the bound of one field and situation is that of the one met least', () => {
    const { why } = judge(reading(enough, (t, i) => (t.wait === 200 && i === 9 ? { field: 'Compose name' } : {})));
    expect(why).toContain('3 in 100 (3.0 %) over all, and 3 in 9 (33.3 %) for one');
  });
});

describe('the hands', () => {
  it("only what averi's idb helper served counts: a call it did not take, or failed, throws", async () => {
    const served = (ok: boolean) => async () => {
      IDB_HELPER_CALL_START.publish({ argv: [] });
      IDB_HELPER_CALL_END.publish({ argv: [], ok });
    };
    await byHelper(served(true));
    await expect(byHelper(served(false))).rejects.toThrow("not averi's helper");
    await expect(byHelper(async () => undefined)).rejects.toThrow("not averi's helper");
    await expect(byHelper(() => Promise.reject(new Error('gone')))).rejects.toThrow('gone');
  });

  it('the command line: a folder that is not absolute is refused before any device is asked', async () => {
    expect(await focusMain({ serial: 'emulator-5556', out: 'here' })).toBe(2);
  });
});
