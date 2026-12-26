import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RawImage, ScreenCapture } from '../../src/adapters/types.js';
import { encodePng } from '../../src/adapters/png-encode.js';
import { loadCatalog } from '../../scripts/truth/catalog.js';
import { LAB_APP } from '../../scripts/truth/lab-device.js';
import { ANDROID_MOTIONS, androidHands, digestsOf, IOS_MOTIONS, iosHands, pair, pairAnswer, pairMain, type Motion, type PairGround } from '../../scripts/truth/measure-pair.js';
import { keepBetter } from '../../scripts/truth/measure-records.js';
import { GO, PAUSES } from '../../scripts/truth/pair-replay.js';
import type { LabState } from '../../scripts/truth/schema.js';

// A253's capture pair off the device: the recording over a fake screen that moves for a while after each start, and
// the command line. What a real screen does in the pauses is what the device run is for.

const [W, H] = [10, 20];
/** A screen of one grey, its status bar (2 rows) of another, the element's two pixels of a third. */
const picture = (body: number, bar = 0, element = body): RawImage => {
  const data = Buffer.alloc(W * H * 4, body);
  data.fill(bar, 0, 2 * W * 4);
  data.fill(element, (10 * W + 4) * 4, (10 * W + 6) * 4);
  return { width: W, height: H, data };
};
const ELEMENT = { x: 4, y: 10, width: 2, height: 1 };

interface Fake {
  /** How long the screen moves after a start. */
  moves?: number;
  /** Starts of this cell do nothing. */
  dead?: string;
  /** Acts that begin so do nothing. */
  quick?: string;
  /** Launches of this cell fail. */
  broken?: string;
  captureMs?: number;
  /** The screen changes once more, this long after a start. */
  again?: number;
  /** Each act moves the app's targets on by a unit. */
  shifts?: true;
  /** No launch, no start: past this the bound has passed. */
  bound?: number;
}
function fake(motions: readonly Motion[], o: Fake = {}) {
  let clock = 0;
  let began = -Infinity;
  let cell = '';
  const did: string[] = [];
  const act = (what: string) => {
    did.push(what);
    clock += 50;
    if (cell !== o.dead && !(o.quick !== undefined && what.startsWith(o.quick))) began = clock;
  };
  const rect = { x: 2, y: 8, width: 6, height: 6 };
  const state = (): LabState => {
    const target = o.shifts === true && did.length > 1 ? { ...ELEMENT, x: ELEMENT.x - 1 } : ELEMENT;
    return {
      cell,
      screen: { x: 0, y: 0, width: W, height: H },
      frames: new Proxy({}, { get: () => target }),
      scrollViews: { list: rect, upper: rect, carousel: rect },
      events: [{ kind: 'phase', tag: 'spinner', at: 0 }],
    } as unknown as LabState;
  };
  const g: PairGround = {
    motions,
    statusBand: 2,
    capture: async (): Promise<ScreenCapture> => {
      const since = clock - began;
      const image = picture(255);
      // No picture of a motion comes twice, the element's neither.
      if (since < (o.moves ?? 700) || since > (o.again ?? Infinity)) for (const at of [3 * W, 10 * W + 4]) image.data.writeUInt32LE(Math.floor(since), at * 4);
      clock += o.captureMs ?? 80;
      return { kind: 'rgba', image };
    },
    hands: {
      launch: async (c) => {
        did.push(`launch ${c}`);
        if (c === o.broken) throw new Error('no start');
        clock += 1000;
        cell = c;
        // The spinner's motion follows its launch by itself.
        if (c === 'held-no-spinner' && c !== o.dead) began = clock;
        return state();
      },
      state: async () => state(),
      stop: async () => void did.push('stop'),
      start: async (c) => {
        cell = c;
        act(`start ${c}`);
      },
      tap: async ({ x, y }) => act(`tap ${x},${y}`),
      swipe: async (from, to, ms) => act(`swipe ${[from.x, from.y, to.x, to.y].map((n) => n.toFixed(1)).join(' ')} ${ms}`),
      back: async () => act('back'),
    },
    over: () => clock > (o.bound ?? Infinity),
    pause: async (ms) => void (clock += ms),
    now: () => clock,
  };
  return { g, did };
}

describe('the digests of a capture', () => {
  const of = (image: RawImage) => digestsOf({ kind: 'rgba', image }, W, 2, ELEMENT);
  it('the status bar is in the whole screen alone, the element in all three', () => {
    const base = of(picture(9));
    const clock = of(picture(9, 7));
    expect([clock.body, clock.region]).toEqual([base.body, base.region]);
    expect(clock.screen).not.toBe(base.screen);
    const element = of(picture(9, 0, 3));
    expect(new Set([element.screen, element.body, element.region, base.screen, base.body, base.region]).size).toBe(6);
    const around = of(picture(8, 0, 9));
    expect(around.region).toBe(base.region);
    expect(around.body).not.toBe(base.body);
  });

  it("a PNG by its bytes and its pixels, at its own scale; an element off the screen throws", async () => {
    const image = picture(9);
    const png = digestsOf({ kind: 'png', bytes: await encodePng(image) }, W, 2, ELEMENT);
    expect([png.body, png.region]).toEqual([of(image).body, of(image).region]);
    // Points half a pixel wide: the same pixels asked for in them.
    const halved = digestsOf({ kind: 'rgba', image }, W / 2, 1, { x: 2, y: 5, width: 1, height: 0.5 });
    expect(halved).toEqual(of(image));
    expect(() => digestsOf({ kind: 'rgba', image }, W, 2, { ...ELEMENT, y: 50 })).toThrow('off the screen');
  });
});

describe('the leg over a fake screen', () => {
  for (const [platform, motions] of [['android', ANDROID_MOTIONS], ['ios', IOS_MOTIONS]] as const) {
    it(`${platform}: every motion met, over ${GO.trials} trials, an answer with the captures' times and digests`, async () => {
      const { g } = fake(motions);
      const { judged, answer } = await pairAnswer(g);
      expect([answer.missing, answer.thin, answer.notes, answer.uninformative]).toEqual([[], [], [], []]);
      expect(answer.readings.length).toBe(15 * motions.length);
      // Two motions lost leave enough.
      expect(15 * (motions.length - 2)).toBeGreaterThanOrEqual(GO.trials);
      expect(answer.readings.every((r) => r.seen === 'moved' && r.proof.length === 3 && r.captures.every((c) => /^\d+ \d+( [0-9a-f]+){3}$/.test(c)))).toBe(true);
      expect(answer.tallies).toHaveLength(2 * PAUSES.length);
      // A motion without a gap: even no pause sees it.
      expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/^the pause can be 0 ms/) });
    });

    it(`${platform}: the cells are the native app's there`, async () => {
      const { cells } = await loadCatalog();
      for (const m of motions) {
        const cell = cells.find((c) => c.id === m.cell);
        expect(cell, m.cell).toBeDefined();
        expect(cell!.platforms ?? [platform]).toContain(platform);
        if (platform === 'android' && m.cell !== 'form-picker') expect(LAB_APP.native.androidLayers).toContain(cell!.layer);
      }
    });
  }

  const KEYBOARD = ANDROID_MOTIONS.filter((m) => m.motion === 'keyboard');
  it('two motions in turn on one launch; where neither is met the cell is launched again, from its first', async () => {
    const { g, did } = fake(KEYBOARD);
    await pair(g);
    expect(did.slice(0, 5)).toEqual(['launch form-keyboard', 'back', 'tap 5,10.5', 'back', 'tap 5,10.5']);
    expect(did.filter((d) => d.startsWith('launch'))).toHaveLength(1);
    const dead = fake(KEYBOARD, { dead: 'form-keyboard' });
    const { thin, notes } = await pair(dead.g);
    expect(dead.did.slice(0, 6)).toEqual(['launch form-keyboard', 'back', 'tap 5,10.5', 'launch form-keyboard', 'back', 'tap 5,10.5']);
    expect(dead.did.filter((d) => d.startsWith('launch'))).toHaveLength(9);
    // One that outlasts its recording leaves an unknown screen: launched again at once.
    const restless = fake(KEYBOARD, { moves: 1e6 });
    await pair(restless.g);
    expect(restless.did.slice(0, 4)).toEqual(['launch form-keyboard', 'back', 'launch form-keyboard', 'back']);
    expect(notes[0]).toBe('keyboard, trial 1: no capture met the motion');
    expect(thin).toEqual([expect.stringMatching(/^keyboard: 0 trials seen moving, at least 5 wanted/)]);
  });

  it('a second half that met nothing is launched again at once: the next first half would act on another screen', async () => {
    const { g, did } = fake(KEYBOARD, { quick: 'tap' });
    await pair(g);
    expect(did.slice(0, 6)).toEqual(['launch form-keyboard', 'back', 'tap 5,10.5', 'launch form-keyboard', 'back', 'tap 5,10.5']);
  });

  it('a motion too quick to be met does not keep its counterpart from being met', async () => {
    const { g, did } = fake(KEYBOARD, { quick: 'back' });
    const { trials, thin } = await pair(g);
    expect(did.filter((d) => d.startsWith('launch'))).toHaveLength(1);
    expect(thin).toEqual([]);
    expect(trials).toHaveLength(18);
  });

  it('one motion lost: the others are judged, and it is named', async () => {
    for (const [motions, broken, name] of [[ANDROID_MOTIONS, 'keypad-slide', 'slide'], [IOS_MOTIONS, 'toolbar-dismiss', 'keyboard']] as const) {
      const { judged, answer } = await pairAnswer(fake(motions, { broken }).g);
      expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringContaining(`not met enough: ${name}: 0 trials`) });
      expect([answer.missing, answer.thin]).toEqual([[], [expect.stringContaining('no start')]]);
    }
  });

  it('a run with trials that tell nothing does not keep its record from a later clean one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'averi-pair-'));
    try {
      const run = async (name: string, o: Fake) => {
        const { answer } = await pairAnswer(fake(ANDROID_MOTIONS, o).g);
        mkdirSync(join(dir, name));
        writeFileSync(join(dir, name, 'answer.json'), JSON.stringify(answer));
        return answer;
      };
      const worse = await run('worse', { quick: 'back' });
      expect([worse.readings.length, worse.uninformative.length]).toEqual([99, 9]);
      await run('clean', {});
      const to = join(dir, 'record');
      expect(keepBetter(join(dir, 'worse'), to, [])).toEqual({ files: 1 });
      expect(keepBetter(join(dir, 'clean'), to, [])).toEqual({ files: 1 });
      expect(keepBetter(join(dir, 'worse'), to, [])).toHaveProperty('left');
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it('a change after the recording is met by the proof: the trial is not at rest', async () => {
    const slide = ANDROID_MOTIONS.filter((m) => m.motion === 'slide');
    const { notes } = await pair(fake(slide, { again: 2800 }).g);
    expect(notes[0]).toBe('slide, trial 1: still moving at its end');
  });

  it('a target that moves is asked for again; one that does not is tapped where the launch had it', async () => {
    const taps = async (motion: string) => {
      const { g, did } = fake(ANDROID_MOTIONS.filter((m) => m.motion === motion), { shifts: true });
      await pair(g);
      return did.filter((d) => d.startsWith('tap')).slice(0, 2);
    };
    expect(await taps('slide')).toEqual(['tap 5,10.5', 'tap 4,10.5']);
    expect(await taps('sheet')).toEqual(['tap 5,10.5', 'tap 5,10.5']);
  });

  it('a fling goes back and forth inside its view', async () => {
    const { g, did } = fake(IOS_MOTIONS.filter((m) => m.motion === 'list'));
    await pair(g);
    expect(did.slice(1, 3)).toEqual(['swipe 5.0 13.4 5.0 8.6 100', 'swipe 5.0 8.6 5.0 13.4 100']);
  });

  it('a cell that does not launch is given up after three, the others read; one that never rests gives no trial', async () => {
    const two = ANDROID_MOTIONS.filter((m) => ['slide', 'list'].includes(m.motion));
    const { g, did } = fake(two, { broken: 'keypad-slide' });
    const { trials, thin } = await pair(g);
    expect(did.filter((d) => d === 'launch keypad-slide')).toHaveLength(3);
    expect(thin).toEqual([expect.stringContaining('no start')]);
    expect(new Set(trials.map((t) => t.motion))).toEqual(new Set(['list']));
    const restless = await pairAnswer(fake(two, { moves: 1e6 }).g);
    expect(restless.answer.notes[0]).toContain('still moving at its end');
    expect(restless.judged.verdict).toBe('INCONCLUSIVE');
    expect(restless.answer.missing).toEqual(['0 informative trials of 60 wanted, 0 seen moving']);
  });

  it("past the leg's bound the rest is missing", async () => {
    const { g } = fake(ANDROID_MOTIONS, { bound: 60_000 });
    const { thin, notes } = await pair(g);
    expect(thin.at(-1)).toMatch(/^spinner: 0 trials/);
    expect(notes.at(-1)).toBe("spinner: 15 trials past the leg's bound");
  });
});

describe('the hands', () => {
  it("Android's are the lab's raw commands, on the lab app alone", async () => {
    const said: string[] = [];
    const say = (...args: unknown[]) => (said.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')), Promise.resolve({ stdout: '' }));
    const h = androidHands({ adb: say, tap: async (x: number, y: number) => void say('tap', x, y), swipe: async (...a: unknown[]) => void say('swipe', ...a), launch: say, state: say } as unknown as Parameters<typeof androidHands>[0]);
    await h.stop();
    await h.start('open');
    await h.back();
    await h.tap({ x: 1, y: 2 });
    expect(said).toEqual(['shell am force-stop dev.averi.lab', 'shell am start -n dev.averi.lab/.MainActivity --es cell open', 'shell input keyevent 4', 'tap 1 2']);
  });

  it("iOS's launch by simctl and touch by averi's adapter, in whole points; an app not running stops all the same", async () => {
    const said: string[] = [];
    const lab = { udid: 'U', simctl: async (...args: string[]) => (said.push(args.join(' ')), args[0] === 'terminate' ? Promise.reject(new Error('not running')) : { stdout: '' }) };
    const by = { tap: async (x: number, y: number) => void said.push(`tap ${x} ${y}`), swipe: async (a: object, b: object, ms?: number) => void said.push(`swipe ${JSON.stringify([a, b, ms])}`) };
    const h = iosHands(lab as unknown as Parameters<typeof iosHands>[0], by);
    await h.stop();
    await h.start('open');
    await h.tap({ x: 1.4, y: 2.6 });
    await h.swipe({ x: 1.2, y: 2 }, { x: 3, y: 4.9 }, 100);
    expect(said).toEqual(['terminate U dev.averi.lab', 'launch U dev.averi.lab -cell open', 'tap 1 3', 'swipe [{"x":1,"y":2},{"x":3,"y":5},100]']);
  });
});

it('the command line: a folder that is not absolute is refused before any device is asked', async () => {
  expect(await pairMain({ serial: 'emulator-5556', out: 'here' })).toBe(2);
});
