import { describe, expect, it } from 'vitest';
import { batchedWipe, FIELDS, GO, judgeWipe, recordOf, repeatOf, toldBy, TYPED, wipe, type WipeGround, type WipeTrial } from '../../scripts/truth/measure-wipe.js';
import type { LabApp, LabState } from '../../scripts/truth/schema.js';

// A253's clearText leg off the device: a fake app whose field takes the keys as sent, one of which it can lose or take
// late. Whether a device loses one is what the owner's run is for.

interface Fake {
  /** Loses one delete of every batched call. */
  loses?: boolean;
  /** Takes the last delete of a batched wipe only after the next key typed. */
  late?: boolean;
  perKeyMs?: number;
  /** The field of this tag takes no text. */
  deaf?: string;
  slow?: number;
  /** Every so many texts put in, one loses a character. */
  drops?: number;
  /** The app reports no value after a batched wipe. */
  gone?: boolean;
}
function fake(o: Fake = {}) {
  let clock = 0;
  let value = '';
  let tag = '';
  let owed = 0;
  let texts = 0;
  let silent = false;
  const sent: string[][] = [];
  const type = (text: string) => {
    if (tag === o.deaf) return;
    for (const c of text) {
      value += c;
      if (owed > 0) [value, owed] = [value.slice(0, -1), owed - 1];
    }
  };
  const keys = (codes: readonly string[]) => {
    let dels = codes.filter((c) => c === '67').length;
    if (codes.length > 1 && dels > 0) {
      if (o.loses === true) dels = Math.min(dels, value.length) - 1;
      if (o.late === true) [dels, owed] = [dels, 1];
    }
    value = value.slice(0, Math.max(0, value.length - dels));
  };
  const lab = (app: LabApp): WipeGround['labs'][LabApp] => ({
    adb: async (...args: string[]) => {
      clock += o.slow ?? 30;
      if (args[2] === 'text') throw new Error('a bulk text drops characters');
      if (args[2] === 'keyevent') (sent.push(args.slice(3)), keys(args.slice(3)), (silent = o.gone === true));
      return { stdout: '' };
    },
    launch: async (cell: string) => {
      [value, silent] = ['', false];
      return { frames: Object.fromEntries(FIELDS.filter((f) => f.cell === cell && f.app === app).map((f) => [f.tag, { x: 0, y: FIELDS.indexOf(f), width: 10, height: 0 }])) } as unknown as LabState;
    },
    tap: async (_x: number, y: number) => void (tag = FIELDS[y].tag),
    state: async () => ({ fields: { [tag]: { value: silent ? undefined : value, focused: true } } }) as unknown as LabState,
  });
  const g: WipeGround = {
    labs: { native: lab('native'), 'react-native': lab('react-native') },
    adapter: {
      clearText: async (count: number) => {
        clock += (2 * count + 1) * (o.perKeyMs ?? 30);
        for (let i = 0; i < count; i++) keys(['67']);
      },
      typeText: async (text: string) => type(text !== TYPED && o.drops !== undefined && ++texts % o.drops === 0 ? text.slice(1) : text),
    },
    repeat: 4,
    over: () => clock > 600_000,
    pause: async (ms) => void (clock += ms),
    now: () => clock,
  };
  return { g, sent };
}

describe('the keys', () => {
  it("batchedWipe: clearText's own keys in two calls, in more past 64 codes, none lost at a cut", () => {
    expect(batchedWipe(0)).toEqual([]);
    expect(batchedWipe(2)).toEqual([['123', '67', '67'], ['112', '112']]);
    const long = batchedWipe(100);
    expect(long.map((c) => c.length)).toEqual([64, 37, 64, 36]);
    expect(long.flat()).toEqual(['123', ...Array<string>(100).fill('67'), ...Array<string>(100).fill('112')]);
  });

  it('toldBy: what is left of the text, what was taken of the typed, separators aside', () => {
    expect(toldBy('', false)).toEqual({ left: 0, eaten: 0 });
    expect(toldBy(TYPED, true)).toEqual({ left: 0, eaten: 0 });
    expect(toldBy('S42', true)).toEqual({ left: 1, eaten: 0 });
    expect(toldBy('1\u00A0342', true)).toEqual({ left: 2, eaten: 0 });
    expect(toldBy('4', true)).toEqual({ left: 0, eaten: 1 });
    expect(FIELDS.every((f) => ![...TYPED].some((c) => f.text.includes(c)))).toBe(true);
  });

  it('repeatOf: a whole number, 20 when unset', () => {
    expect([undefined, '', '60', '0', '-1', '2.5', 'x'].map(repeatOf)).toEqual([20, 20, 60, undefined, undefined, undefined, undefined]);
  });
});

describe('the leg over a fake app', () => {
  it('every field, both ways as often, half of them typed after the wipe; no key lost', async () => {
    const { g, sent } = fake();
    const { readings, missing } = await wipe(g);
    expect(missing).toEqual([]);
    const trials = readings as WipeTrial[];
    for (const { field, text } of FIELDS) for (const way of ['per call', 'batched']) {
      const mine = trials.filter((t) => t.field === field && t.way === way);
      expect(mine.map((t) => t.typed).sort()).toEqual([false, false, true, true]);
      expect(mine.every((t) => t.count === text.length && t.left === 0 && t.eaten === 0)).toBe(true);
    }
    expect(sent[0]).toEqual(['123', ...Array<string>(8).fill('67')]);
    expect(judgeWipe({ readings, missing }, 4)).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringContaining(`REPEAT=${GO.trials}`) });
  });

  it('a delete lost, or late, in a batched call alone: FAIL, and the fields named', async () => {
    for (const [o, key] of [[{ loses: true }, 'left'], [{ late: true }, 'eaten']] as const) {
      const reading = await wipe(fake(o).g);
      const trials = reading.readings as WipeTrial[];
      expect(trials.some((t) => t.way === 'batched' && t[key] > 0)).toBe(true);
      expect(judgeWipe(reading, 4)).toMatchObject({ verdict: 'FAIL', why: expect.stringMatching(/^LEAVE it, .*IBAN in \d of 4/) });
    }
  });

  it('a field that takes no text is given up and the others are read; past the bound the rest is missing', async () => {
    const off = await wipe(fake({ deaf: 'pin' }).g);
    expect(off.missing).toEqual(['masked PIN: given up with 8 trials to go: the field holds 0 characters after 3 tries, not the text typed']);
    expect((off.readings as WipeTrial[]).filter((t) => t.field === 'React Native')).toHaveLength(8);
    expect(judgeWipe(off, 4).verdict).toBe('INCONCLUSIVE');
    const slow = await wipe(fake({ slow: 40_000 }).g);
    expect(slow.missing.at(-1)).toMatch(/React Native: 8 trials past the leg's bound/);
  });
});

describe('a trial that breaks off', () => {
  it('a text that lost a character is emptied and typed again: every trial is still read, none counts as a loss', async () => {
    const reading = await wipe(fake({ drops: 3 }).g);
    const trials = reading.readings as WipeTrial[];
    expect(reading.missing).toEqual([]);
    expect(trials).toHaveLength(FIELDS.length * 2 * 4);
    expect(trials.every((t) => t.left === 0 && t.eaten === 0)).toBe(true);
    expect(trials.some((t) => t.setups === 2)).toBe(true);
    expect(judgeWipe(reading, 4).why).toMatch(/no key lost in 4 .*text typed again before \d+ trials/);
  });

  it('a start that fails is tried again; what breaks after the wipe is missing, for it may be the wipe', async () => {
    const { g } = fake();
    const launch = g.labs.native.launch;
    let failed = false;
    g.labs.native.launch = async (cell) => (failed ? launch(cell) : ((failed = true), Promise.reject(new Error('no start'))));
    const again = await wipe(g);
    expect(again).toMatchObject({ missing: [], notes: ['Compose name, per call: no start'] });
    expect(again.readings).toHaveLength(FIELDS.length * 2 * 4);
    const gone = await wipe(fake({ gone: true }).g);
    expect(gone.missing).toHaveLength(FIELDS.length * 4);
    expect(gone.missing[0]).toBe('Compose name, batched: the app reports no value');
  });
});

it('recordOf: a record for each repeat count, so that a longer run never yields to a shorter one', () => {
  expect([recordOf('averi_lab, API 33', 20), recordOf('averi_lab, API 33', 60), recordOf('?', 60)]).toEqual(['a253-api33-r20', 'a253-api33-r60', 'a253-api-unknown-r60']);
});

describe('the verdict at the go’s own count', () => {
  const trials = (batchedMs: number, over: Partial<WipeTrial> = {}): WipeTrial[] =>
    FIELDS.flatMap(({ field }) => (['per call', 'batched'] as const).flatMap((way) => Array.from({ length: GO.trials }, (_, i) => ({ field, way, typed: false, count: 9, setups: 1, ms: way === 'batched' ? batchedMs : 1000, held: '', left: 0, eaten: 0, ...(way === 'per call' && i === 0 && over) }))));
  it('PASS for a gain, WARN for one too small, and averi’s own losses said', () => {
    expect(judgeWipe({ readings: trials(100), missing: [] }, GO.trials)).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/^CHANGE averi, .*900 ms shorter/) });
    expect(judgeWipe({ readings: trials(801), missing: [] }, GO.trials)).toMatchObject({ verdict: 'WARN', why: expect.stringMatching(/^LEAVE it, safe/) });
    expect(judgeWipe({ readings: trials(100, { left: 1 }), missing: [] }, GO.trials)).toMatchObject({ verdict: 'PASS', why: expect.stringContaining("averi's own way lost or ate keys too: Compose name 1") });
    expect(judgeWipe({ readings: trials(100).slice(1), missing: [] }, GO.trials).verdict).toBe('INCONCLUSIVE');
  });
});
