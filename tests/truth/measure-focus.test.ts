import { describe, expect, it } from 'vitest';
import { IDB_HELPER_CALL_END, IDB_HELPER_CALL_START } from '../../src/adapters/idb.js';
import { loadCatalog } from '../../scripts/truth/catalog.js';
import { ANDROID_FIELDS, byHelper, focus, focusAnswer, focusMain, groupsOf, IOS_FIELDS, judgeFocus, NOW, SITUATION_LEAST, WAITS, WANTED, wrongWith, type Field, type FocusGround, type FocusReading, type FocusTrial } from '../../scripts/truth/measure-focus.js';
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
  /** A tap on it never gives it the focus. */
  deaf?: string;
  /** The keyboard never comes up. */
  noKeyboard?: true;
  /** Typing lowers the keyboard, as on iOS. */
  typingLowers?: true;
  /** The keyboard lies over all of the screen below this. */
  keyboardTop?: number;
  /** The launches that fail, counted from 1. */
  broken?: (launch: number, cell: string) => boolean;
  /** Launched with a text already in every field. */
  filled?: true;
  bound?: number;
}
function fake(fields: readonly Field[], o: Fake = {}) {
  let clock = 0;
  let launches = 0;
  let cell = '';
  let values: Record<string, string> = {};
  let focused: string | undefined;
  let up = false;
  let tapped = -Infinity;
  let previous: string | undefined;
  let owed: { tag: string; text: string; at: number } | undefined;
  let events: LabState['events'] = [];
  const did: string[] = [];
  const tagsOf = (c: string) => [...new Set(fields.filter((f) => f.cell === c).flatMap((f) => [f.tag, f.from]))];
  const state = (): LabState => {
    if (owed !== undefined && clock >= owed.at) [values, owed] = [{ ...values, [owed.tag]: owed.text }, undefined];
    return {
      cell,
      frames: Object.fromEntries(tagsOf(cell).map((t, i) => [t, { x: 0, y: 100 * i, width: 10, height: 10 }])),
      fields: Object.fromEntries(tagsOf(cell).map((t) => [t, { value: values[t] ?? '', focused: focused === t, error: null }])),
      events: [...events],
    } as unknown as LabState;
  };
  const g: FocusGround = {
    fields,
    lab: () => ({
      launch: async (c) => {
        did.push(`launch ${c}`);
        clock += 3000;
        if (o.broken?.(++launches, c) === true) throw new Error('no start');
        [cell, focused, up, events, owed] = [c, undefined, false, [], undefined];
        values = o.filled === true ? Object.fromEntries(tagsOf(c).map((t) => [t, 'x'])) : {};
        return state();
      },
      state: async () => ((clock += 20), state()),
    }),
    adapter: {
      tap: async (_x, y) => {
        const tag = tagsOf(cell)[Math.floor(y / 100)];
        did.push(`tap ${tag}`);
        clock += 50;
        if (tag === o.deaf) return;
        [previous, focused, tapped] = [focused, tag, clock];
        events.push({ kind: 'focus', tag, at: 0 });
        if (o.noKeyboard !== true) up = true;
      },
      typeText: async (text) => {
        did.push(`type ${clock - tapped}`);
        if (focused === undefined) return;
        const waited = clock - tapped;
        // A key each 10 ms.
        const early = Math.min(text.length, Math.max(0, Math.ceil(((o.ready?.(focused) ?? 0) - waited) / 10)));
        if (o.strays === true && previous !== undefined) values = { ...values, [previous]: (values[previous] ?? '') + text.slice(0, early) };
        const whole = (values[focused] ?? '') + (o.taken?.(focused, text, waited) ?? text.slice(early));
        clock += 10 * text.length;
        values = { ...values, [focused]: o.lateMs === undefined ? whole : whole.slice(0, -1) };
        if (o.lateMs !== undefined) owed = { tag: focused, text: whole, at: clock + o.lateMs };
        if (o.typingLowers === true) up = false;
      },
    },
    keyboard: async () => (up ? { x: 0, y: o.keyboardTop ?? 1000, width: 10, height: 1000 } : undefined),
    over: () => clock > (o.bound ?? Infinity),
    pause: async (ms) => void (clock += ms),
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

describe('the leg over a fake app', () => {
  it('a field that takes keys at once: 200 ms, over the trials wanted, the waits in turn; what the count can bound is said', async () => {
    const { readings, judged, uncounted, givenUp, cut, missing, notJudged } = await run();
    expect(WAITS.map((w) => count(readings, w))).toEqual([WANTED.shorter, WANTED.shorter, WANTED.now]);
    expect([uncounted, givenUp, cut, missing, notJudged]).toEqual([[], [], false, [], []]);
    expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/^the wait can be 200 ms: .*none in 100 still allows 3 in 100 \(3\.0 %\) over all, and 3 in 10 \(30\.0 %\) for one field and situation/) });
    // Drift meets every wait alike: any thirty trials in a row hold both shorter waits, the first ones the control too.
    for (let i = 0; i + 30 <= readings.length; i++) expect(new Set(readings.slice(i, i + 30).map((t) => t.wait)).size).toBeGreaterThanOrEqual(2);
    expect(new Set(readings.slice(0, 30).map((t) => t.wait))).toEqual(new Set(WAITS));
    for (const f of ANDROID_FIELDS) for (const situation of ['down', 'up']) for (const wait of [100, 200]) expect(readings.filter((t) => t.field === f.field && t.situation === situation && t.wait === wait)).toHaveLength(10);
    expect(readings.every((t) => t.waited === t.wait)).toBe(true);
  });

  it('early keys lost turn the verdict: after 100 ms alone, and after both', async () => {
    const at100 = await run({ ready: () => 150 });
    expect(at100.judged).toMatchObject({ verdict: 'WARN', why: expect.stringMatching(/^LEAVE it at 350 ms, keys went wrong after 100 ms in 10 of 10 \(Compose name, keyboard down: 5 lost\).*wrong 100 of 100 at 100 ms, 0 of 100 at 200 ms, 0 of 40 at 350 ms/) });
    expect(at100.judged.why).not.toContain('200 ms in');
    const both = await run({ ready: () => 250 });
    expect(both.judged).toMatchObject({ verdict: 'WARN', why: expect.stringContaining('200 ms in 10 of 10') });
    expect(both.missing).toEqual([]);
  });

  it('one field alone, and keys put into the field that had the focus', async () => {
    const one = await run({ ready: (tag) => (tag === 'pin' ? 120 : 0), strays: true });
    expect(one.judged.verdict).toBe('WARN');
    expect(one.judged.why).toContain('(Compose PIN (secure), keyboard up: 2 lost, keys in name)');
    expect(one.judged.why).not.toContain('IBAN');
  });

  it('a late key has come: counted, and said', async () => {
    for (const lateMs of [300, 2000]) {
      const { readings, judged } = await run({ lateMs });
      expect(readings.every((t) => t.late && t.wrong === undefined)).toBe(true);
      expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('late but whole: 240') });
    }
  });

  it("a field that goes wrong at today's wait tells nothing: named with its count, tried no more, the others make up for it", async () => {
    const { judged, readings, notJudged } = await run({ taken: (tag, text) => (tag === 'N' ? text.slice(0, -1) : text) });
    expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('350 ms itself goes wrong, a finding of its own that tells nothing about the wait: React Native in 1 of 1 (1 lost)') });
    expect(readings.some((t) => t.field === 'React Native')).toBe(false);
    expect(notJudged.every((t) => t.field === 'React Native')).toBe(true);
    for (const w of [100, 200]) expect(count(readings, w)).toBeGreaterThanOrEqual(WANTED.shorter);
    const all = await run({ taken: (_, text) => text.slice(1) });
    expect(all.judged.verdict).toBe('INCONCLUSIVE');
    expect(all.missing).toEqual([expect.stringContaining('0 of 100 trials at 100 ms')]);
  });

  it("a field that goes wrong at today's wait only later: the trials it had are made up for too", async () => {
    let typings = 0;
    const { judged, readings, notJudged } = await run({ taken: (tag, text, waited) => (tag === 'N' && waited === NOW && ++typings > 4 ? text.slice(1) : text) });
    expect(notJudged.length).toBeGreaterThan(20);
    for (const w of WAITS) expect(count(readings, w)).toBeGreaterThanOrEqual(w === NOW ? WANTED.now : WANTED.shorter);
    expect(judged.verdict).toBe('PASS');
  });

  it('a field no tap focuses is given up after three and named, the others judged over the trials wanted', async () => {
    const { judged, readings, uncounted, givenUp } = await run({ deaf: 'iban' });
    expect(givenUp).toEqual(['Compose IBAN (formats itself), keyboard down: the tap did not focus it', expect.stringMatching(/^Compose IBAN \(formats itself\), keyboard up: /)]);
    expect(uncounted).toHaveLength(6);
    expect(count(readings, 100)).toBeGreaterThanOrEqual(WANTED.shorter);
    expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/given up: Compose IBAN.*not counted: \d at 100 ms/) });
  });

  it('a start that fails now and then costs its trial alone', async () => {
    const { judged, uncounted, givenUp } = await run({ broken: (n) => n % 11 === 0 });
    expect(givenUp).toEqual([]);
    expect(uncounted.length).toBeGreaterThan(5);
    expect(uncounted[0]).toMatchObject({ why: 'no start' });
    expect(judged.verdict).toBe('PASS');
  });

  it('a start from another state does not count: a filled field, a keyboard that never comes, one that lies over the field', async () => {
    const filled = await run({ filled: true });
    expect([filled.readings, filled.judged.verdict]).toEqual([[], 'INCONCLUSIVE']);
    expect(filled.uncounted[0].why).toBe('not the state wanted: the field is not empty');
    const down = await run({ noKeyboard: true });
    expect(down.readings.every((t) => t.situation === 'down')).toBe(true);
    expect(down.uncounted[0].why).toBe('not the state wanted: the keyboard is down');
    // One situation never met is no answer, whatever the count.
    expect(down.judged).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringContaining(`0 of ${SITUATION_LEAST} with the keyboard up at 100 ms`) });
    const over = await run({ keyboardTop: 0 });
    expect(over.uncounted[0].why).toBe('not the state wanted: the keyboard lies over it');
  });

  it('a keyboard left up by the trial before is used without a launch; one the typing lowered is raised again', async () => {
    const kept = fake(ANDROID_FIELDS);
    await focus(kept.g);
    expect(kept.did.slice(0, 5).map((d) => d.replace(/\d+$/, ''))).toEqual(['launch form-basic', 'tap name', 'type ', 'tap pin', 'type ']);
    const lowered = fake(IOS_FIELDS, { typingLowers: true });
    const { trials, uncounted } = await focus(lowered.g);
    expect(lowered.did.slice(3, 7).map((d) => d.replace(/\d+$/, ''))).toEqual(['launch form-basic', 'tap email', 'tap pin', 'type ']);
    expect(lowered.did.filter((d) => d.startsWith('launch'))).toHaveLength(trials.length);
    expect(uncounted).toEqual([]);
  });

  it('past the bound what was read is judged and said to be partial: a loss still answers, none does not', async () => {
    const clean = await run({ bound: 300_000 });
    expect([clean.cut, clean.judged.verdict]).toEqual([true, 'INCONCLUSIVE']);
    expect(clean.judged.why).toContain('PARTIAL, cut at 30 minutes');
    expect(clean.readings.length).toBeGreaterThan(50);
    expect(Math.abs(count(clean.readings, 100) - count(clean.readings, 200))).toBeLessThanOrEqual(10);
    const lossy = await run({ bound: 300_000, ready: () => 150 });
    expect(lossy.judged).toMatchObject({ verdict: 'WARN', why: expect.stringContaining('PARTIAL') });
  });
});

describe('the rules', () => {
  const FIELDS = ['a', 'b'];
  const reading = (n: { 100: number; 200: number; 350: number }, change: (t: FocusTrial, i: number) => Partial<FocusTrial> = () => ({})): FocusReading => ({
    trials: Object.entries(n).flatMap(([wait, times]) => Array.from({ length: times }, (_, i): FocusTrial => {
      const t: FocusTrial = { field: FIELDS[i % 2], situation: i % 4 < 2 ? 'down' : 'up', wait: Number(wait), waited: Number(wait), held: 'x', late: false };
      return { ...t, ...change(t, i) };
    })),
    uncounted: [],
    givenUp: [],
    cut: false,
  });
  const enough = { 100: WANTED.shorter, 200: WANTED.shorter, 350: WANTED.now };
  const once = (wait: number) => (t: FocusTrial, i: number) => (t.wait === wait && i === 0 ? { wrong: '1 lost' } : {});

  it('one key wrong at 100, or at 200 with 100 clean, leaves 350', () => {
    expect(judgeFocus(reading(enough)).verdict).toBe('PASS');
    for (const wait of [100, 200]) expect(judgeFocus(reading(enough, once(wait)))).toMatchObject({ verdict: 'WARN', why: expect.stringMatching(new RegExp(`^LEAVE it at 350 ms, keys went wrong after ${wait} ms in 1 of 25 \\(a, keyboard down: 1 lost\\)`)) });
  });

  it("one at 350 takes its field's trials out, its own losses at the shorter waits among them", () => {
    const { verdict, counted, why } = judgeFocus(reading(enough, (t, i) => (t.field === 'a' && i === 0 ? { wrong: '1 lost' } : {})));
    expect(verdict).toBe('INCONCLUSIVE');
    expect(counted.every((t) => t.field === 'b')).toBe(true);
    expect(why).toContain('50 of 100 trials at 100 ms');
  });

  it('one trial too few at any wait is no answer', () => {
    for (const wait of WAITS as (100 | 200 | 350)[]) expect(judgeFocus(reading({ ...enough, [wait]: enough[wait] - 1 })).verdict).toBe('INCONCLUSIVE');
  });

  it('the bound of one field and situation is that of the one met least', () => {
    expect(judgeFocus(reading(enough, (t, i) => (t.wait === NOW ? {} : { field: i < 80 ? 'a' : 'b' }))).why).toContain('3 in 100 (3.0 %) over all, and 3 in 10 (30.0 %) for one');
  });

  it('a field without a control is not judged, its losses neither', () => {
    const r = reading({ 100: 200, 200: 200, 350: 80 }, (t) => (t.field === 'a' && t.wait === 100 ? { wrong: '1 lost' } : {}));
    const without = judgeFocus({ ...r, trials: r.trials.filter((t) => t.field === 'b' || t.wait !== NOW) });
    expect(without.why).toContain('no trial at 350 ms, so not judged: a');
    expect(without.why).not.toContain('LEAVE');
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
