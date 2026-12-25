import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
import type { Rect, UiNode } from '../../src/adapters/types.js';
import { HANDOFF_MAX_AGE_MS, ReadHandOff } from '../../src/ui-tree/read-handoff.js';
import { Verifier, type AssertSpec, type VerifierOptions } from '../../src/verify/assert.js';
import { FakeAdapter, node } from '../helpers/fake.js';
import { paint, type Rgb } from '../helpers/pixels.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

// Pixel asserts in a row share the settled frame of the one before (docs/adr/0030-a-read-is-handed-on-only-as-a-first-
// sample-or-a-positive-verdict.md, amendment A250): only a pass is taken from it, and only a frame its tree describes
// is given.

beforeEach(() => useVirtualTime());
afterEach(() => {
  vi.useRealTimers();
});

const SIZE = { width: 100, height: 200 };
const WHITE: Rgb = [255, 255, 255];
const RED: Rgb = [200, 0, 0];
const BLUE: Rgb = [0, 0, 200];
const GREY: Rgb = [90, 90, 90];

type Part = { readonly id: string; readonly rect: Rect; readonly colour: Rgb };
const at = (y: number, height = 20): Rect => ({ x: 0, y, width: 100, height });
const TITLE: Part = { id: 'title', rect: at(0), colour: BLUE };
const CARD: Part = { id: 'card', rect: at(60), colour: RED };

/**
 * A device whose tree and frame both come from `parts` as they stand at that moment; `over` is painted on the frame and
 * is in no tree (an Android keyboard, a clock). `onCapture` runs before the nth capture is taken, `onRead` after the
 * nth read has its tree.
 */
interface Costs {
  readonly readMs: number;
  /** When in a read its tree is taken. */
  readonly snapMs: number;
  readonly captureMs: number;
}

function device(parts: Part[] = [TITLE, CARD], costs: Costs = { readMs: 500, snapMs: 0, captureMs: 100 }) {
  const self = {
    parts,
    /** What the screen shows now, where a test drives it by the clock. */
    now: undefined as (() => Part[]) | undefined,
    over: [] as (readonly [Rect, Rgb])[],
    trees: 0,
    captures: 0,
    onRead: (_n: number): void => {},
    onCapture: (_n: number): void => {},
    fake: new FakeAdapter({ s: node({}) }, 's'),
  };
  self.fake.viewportSize = SIZE;
  self.fake.uiTree = async (): Promise<UiNode> => {
    vi.advanceTimersByTime(costs.snapMs);
    const tree = node({ role: 'container', rect: { x: 0, y: 0, ...SIZE }, children: (self.now?.() ?? self.parts).map(({ id, rect }) => node({ identifier: id, label: id, rect: { ...rect } })) });
    vi.advanceTimersByTime(costs.readMs - costs.snapMs);
    self.onRead(++self.trees);
    return tree;
  };
  Object.assign(self.fake, {
    capture: async () => {
      vi.advanceTimersByTime(costs.captureMs);
      self.onCapture(++self.captures);
      const { width, height, data } = paint(SIZE, WHITE, [...(self.now?.() ?? self.parts).map(({ rect, colour }) => [rect, colour] as const), ...self.over]);
      return { kind: 'rgba', image: { width, height, data } };
    },
  });
  return self;
}

const hex = (c: Rgb): string => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const colour = (id: string, c: Rgb, timeout?: string): AssertSpec => ({ element: { id }, color: { expected: hex(c) }, ...(timeout !== undefined && { timeout }) });
const title = colour('title', BLUE);
const card = colour('card', RED);
/** Reads the text each element's colour stands for: `READY` where the region is red, nothing elsewhere. */
const reading = (text: () => string, tookMs = 0): VerifierOptions['ocr'] => ({
  engine: {
    recognize: async (_png, regions) => {
      vi.advanceTimersByTime(tookMs);
      return regions.map((r) => ({ id: r.id, lines: text() === '' ? [] : [{ text: text(), confidence: 1, x: 0, y: 0, w: 50, h: 10 }] }));
    },
  },
});
const ocr = (id: string, text: string): AssertSpec => ({ element: { id }, ocr: { text } });

const run = async (d: ReturnType<typeof device>, specs: AssertSpec[], opts: VerifierOptions = {}) => (await new Verifier(d.fake, opts).assertAll(specs)).map((r) => r.pass);
const cost = (d: ReturnType<typeof device>) => ({ trees: d.trees, captures: d.captures });

describe('pixel asserts in a row', () => {
  it('two passing colours cost one tree and three captures, and so do four, an ocr among them; one alone costs no extra', async () => {
    const two = device();
    expect(await run(two, [title, card])).toEqual([true, true]);
    expect(cost(two)).toEqual({ trees: 1, captures: 3 });
    const alone = device();
    expect(await run(alone, [title])).toEqual([true]);
    expect(cost(alone)).toEqual({ trees: 1, captures: 2 });
    const four = device();
    expect(await run(four, [title, ocr('card', 'READY'), card, title], { ocr: reading(() => 'READY') })).toEqual([true, true, true, true]);
    expect(cost(four)).toEqual({ trees: 1, captures: 3 });
  });

  it('a miss on the shared frame is dropped: the assert polls afresh, with its whole timeout and the words it says alone', async () => {
    const wrong = colour('card', BLUE, '2s');
    const alone = device();
    const [said] = await new Verifier(alone.fake).assertAll([wrong]);
    const d = device();
    const [, after] = await new Verifier(d.fake).assertAll([title, wrong]);
    expect(after).toEqual(said);
    expect(after.pass).toBe(false);
    expect(cost(d)).toEqual({ trees: 1 + alone.trees, captures: 3 + alone.captures });
  });

  it('a recognizer that fails on the shared frame reads a fresh one', async () => {
    const d = device();
    let asked = 0;
    const engine = { recognize: async (_: Buffer, regions: { id: string }[]) => {
      if (asked++ === 0) throw new Error('recognizer gone');
      return regions.map((r) => ({ id: r.id, lines: [{ text: 'READY', confidence: 1, x: 0, y: 0, w: 50, h: 10 }] }));
    } };
    expect(await run(d, [title, ocr('card', 'READY')], { ocr: { engine } })).toEqual([true, true]);
    expect(cost(d)).toEqual({ trees: 2, captures: 5 });
  });

  it('a check of the shared frame that throws is dropped too', async () => {
    const d = device();
    const keyboard = d.fake.attachKeyboard({ state: 'hidden' });
    const state = keyboard.state.bind(keyboard);
    let asked = 0;
    keyboard.state = async () => {
      if (++asked === 2) throw new Error('adb gone');
      return state();
    };
    expect(await run(d, [title, card])).toEqual([true, true]);
    expect(cost(d)).toEqual({ trees: 2, captures: 5 });
  });

  it('something fading in after the frame: the next assert, missing it there, finds it on a fresh one', async () => {
    const d = device([TITLE, { ...CARD, colour: WHITE }]);
    const verifier = new Verifier(d.fake);
    expect((await verifier.assert(title, card)).pass).toBe(true);
    d.onRead = () => (d.parts = [TITLE, CARD]);
    expect((await verifier.assert(card)).pass).toBe(true);
    expect(cost(d)).toEqual({ trees: 2, captures: 5 });
  });
});

describe('a round is handed on only when a capture before its tree equals its frame', () => {
  const MOVED: Part = { ...CARD, rect: at(120), colour: GREY };
  /** The card moved down, something red where it was. It is never red itself in what follows. */
  const SHIFTED: Part[] = [TITLE, { id: 'banner', rect: CARD.rect, colour: RED }, MOVED];

  it('the screen changed between its tree and its frame: the next assert reads for itself', async () => {
    const d = device([TITLE, { ...CARD, colour: GREY }]);
    d.onRead = (n) => {
      if (n === 1) d.parts = SHIFTED;
    };
    expect(await run(d, [title, colour('card', RED, '1s')])).toEqual([true, false]);
  });

  it('the screen changed and came back while an earlier read missed: the last tree is of the screen between', async () => {
    // The card lies where the banner put it in both trees; the last frame is the first capture's again.
    const before: Part[] = [TITLE, { ...CARD, colour: GREY }, { id: 'red', rect: at(120), colour: RED }];
    const between: Part[] = [{ ...TITLE, colour: WHITE }, { ...CARD, rect: at(120), colour: GREY }];
    const d = device(before);
    d.onCapture = (n) => {
      if (n === 1) queueMicrotask(() => (d.parts = between));
    };
    d.onRead = (n) => {
      if (n === 2) d.parts = before;
    };
    expect(await run(d, [title, colour('card', RED, '1s')])).toEqual([true, false]);
  });

  it('the screen changed and came back between its tree and its frame, seen by its captures', async () => {
    const before: Part[] = [TITLE, { ...CARD, colour: GREY }, { id: 'red', rect: at(120), colour: RED }];
    const between: Part[] = [{ ...TITLE, colour: WHITE }, { ...CARD, rect: at(120), colour: GREY }];
    const d = device(before);
    d.onCapture = (n) => {
      if (n === 1) queueMicrotask(() => (d.parts = between));
      if (n === 3) d.parts = before;
    };
    expect(await run(d, [title, colour('card', RED, '1s')])).toEqual([true, false]);
  });

  it('a capture before the tree that fails hands nothing on and fails nothing', async () => {
    const d = device();
    d.onCapture = (n) => {
      if (n === 1) throw new Error('adb gone');
    };
    expect(await run(d, [title, card])).toEqual([true, true]);
    expect(cost(d)).toEqual({ trees: 2, captures: 5 });
  });

  it('a frame that settled over the element alone, a clock ticking elsewhere', async () => {
    const d = device();
    d.onCapture = (n) => (d.over = [[at(180), [n, n, n]]]);
    expect(await run(d, [title, card])).toEqual([true, true]);
    // Each reads twice: a region-only frame is measured at a rect two reads agree on.
    expect(d.trees).toBe(4);
  });

  // By source: what a read and a capture cost, when in a read its tree is taken, the times a change may land (all three
  // asserts' looks lie within them), and a timeout that fits the card's round.
  const SOURCES = {
    android: { costs: { readMs: 2300, snapMs: 1000, captureMs: 100 }, untilMs: 6000, timeout: '3s' },
    wda: { costs: { readMs: 700, snapMs: 350, captureMs: 200 }, untilMs: 3000, timeout: '1s' },
    idb: { costs: { readMs: 170, snapMs: 85, captureMs: 150 }, untilMs: 2000, timeout: '1s' },
  };
  const BEFORE: Part[] = [TITLE, { ...CARD, colour: GREY }];
  const TEXT: Part = { id: 'late', rect: at(30), colour: BLUE };
  /** Over the times a change may land, how many make the card pass as red: in a row, and each assert by itself. */
  const falsePasses = async ({ costs, untilMs }: { costs: Costs; untilMs: number }, specs: AssertSpec[], shown: (sinceMs: number) => Part[]) => {
    const wrong = { inARow: 0, apart: 0 };
    for (let changeAt = 0; changeAt <= untilMs; changeAt += 50) {
      for (const how of ['inARow', 'apart'] as const) {
        const d = device(BEFORE, costs);
        const t0 = performance.now();
        d.now = () => shown(performance.now() - t0 - changeAt);
        const passed: boolean[] = [];
        if (how === 'inARow') passed.push(...(await run(d, specs)));
        else for (const spec of specs) passed.push(...(await run(d, [spec])));
        if (passed.at(-1)) wrong[how]++;
      }
    }
    return wrong;
  };

  for (const [source, timing] of Object.entries(SOURCES)) {
    const red = colour('card', RED, timing.timeout);
    it(`${source}: a banner landing at any time makes the card pass falsely no more often than asserts apart`, async () => {
      const wrong = await falsePasses(timing, [title, red], (since) => (since < 0 ? BEFORE : SHIFTED));
      expect(wrong.apart).toBeGreaterThan(0);
      expect(wrong.inARow).toBeLessThanOrEqual(wrong.apart);
    }, 30_000);

    it(`${source}: nor does a layout that shifts 300 ms after the text an element assert waited for`, async () => {
      const wrong = await falsePasses(timing, [{ element: { id: 'late' }, timeout: '10s' }, title, red], (since) =>
        since < 0 ? BEFORE : since < 300 ? [...BEFORE, TEXT] : [...SHIFTED, TEXT],
      );
      expect(wrong.inARow).toBeLessThanOrEqual(wrong.apart);
    }, 30_000);
  }
});

describe('the keyboard of the frame', () => {
  const KEYBOARD: Rect = at(50, 150);
  const DOCKED = { state: 'shown', frame: KEYBOARD } as const;
  /** The colour the keys show where the card lies. */
  const keys = colour('card', GREY, '1s');

  it('up in the frame, gone by the next assert: the keys are not measured as the card', async () => {
    const d = device();
    d.fake.attachKeyboard(DOCKED);
    d.over = [[KEYBOARD, GREY]];
    const verifier = new Verifier(d.fake);
    expect((await verifier.assert(title, card)).pass).toBe(true);
    d.fake.attachedKeyboard.windowAnswers.current = { state: 'hidden' };
    d.over = [];
    expect((await verifier.assert(keys)).pass).toBe(false);
  });

  it('risen between the reading and the frame: the keys are not measured as the card', async () => {
    const d = device();
    d.fake.attachKeyboard({ state: 'hidden' });
    d.onCapture = (n) => {
      if (n !== 1) return;
      d.fake.attachedKeyboard.windowAnswers.current = DOCKED;
      d.over = [[KEYBOARD, GREY]];
    };
    expect(await run(d, [title, keys])).toEqual([true, false]);
  });

  it('risen after the frame: the next assert reads afresh and says what covers it', async () => {
    const d = device();
    d.fake.attachKeyboard({ state: 'hidden' });
    const verifier = new Verifier(d.fake);
    await verifier.assert(title, card);
    d.fake.attachedKeyboard.windowAnswers.current = DOCKED;
    const r = await verifier.assert(colour('card', RED, '1s'));
    expect(r).toMatchObject({ pass: false, detail: expect.stringContaining('the soft keyboard covers the element') });
  });

  it('elsewhere on the screen than it was: read afresh', async () => {
    const d = device();
    d.fake.attachKeyboard({ state: 'shown', frame: at(150, 50) });
    const verifier = new Verifier(d.fake);
    await verifier.assert(title, card);
    d.fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: at(140, 60) };
    expect((await verifier.assert(card)).pass).toBe(true);
    expect(d.trees).toBe(2);
  });

  it('unread: read afresh', async () => {
    const d = device();
    d.fake.attachKeyboard({ state: 'unknown' });
    expect(await run(d, [title, card])).toEqual([true, true]);
    expect(d.trees).toBe(2);
  });

  it('still where it was, or still hidden: the frame is shared', async () => {
    for (const window of [{ state: 'hidden' }, { state: 'shown', frame: at(150, 50) }] as const) {
      const d = device();
      d.fake.attachKeyboard(window);
      expect(await run(d, [title, card])).toEqual([true, true]);
      expect(cost(d)).toEqual({ trees: 1, captures: 3 });
    }
  });
});

describe('how long a frame is handed on', () => {
  it('for a second from its last capture\'s end, whatever the measurement took, and no pass on it extends that', async () => {
    const d = device();
    const verifier = new Verifier(d.fake, { ocr: reading(() => 'READY', 600) });
    await verifier.assert(ocr('card', 'READY'), title);
    vi.advanceTimersByTime(HANDOFF_MAX_AGE_MS - 700);
    await verifier.assert(title, card);
    vi.advanceTimersByTime(100);
    await verifier.assert(card);
    expect(cost(d)).toEqual({ trees: 1, captures: 3 });
    vi.advanceTimersByTime(1);
    await verifier.assert(card);
    expect(cost(d)).toEqual({ trees: 2, captures: 5 });
  });

  it('until an action', async () => {
    const d = device();
    const handOff = new ReadHandOff();
    const verifier = new Verifier(d.fake, { handOff });
    await verifier.assert(title, card);
    await handOff.watch(d.fake).pressKey('back');
    await verifier.assert(card);
    expect(cost(d)).toEqual({ trees: 2, captures: 5 });
  });

  it('until a tree read or a capture: a rect, an absence and a baseline assert between them each drop it, taking nothing', async () => {
    const between: [AssertSpec, { trees: number; captures: number }][] = [
      [{ element: { id: 'card' }, rect: { x: 0, frameWidth: 100 } }, { trees: 1, captures: 0 }],
      [{ element: { id: 'gone' }, absent: true }, { trees: 1, captures: 0 }],
      [{ element: { id: 'card' }, text: 'other', timeout: '0s' }, { trees: 1, captures: 0 }],
      [{ screenshot: { baseline: 'new' } }, { trees: 0, captures: 6 }],
    ];
    for (const [spec, own] of between) {
      const d = device();
      const baselineDir = await mkdtemp(join(tmpdir(), 'averi-a250-'));
      await run(d, [title, card, spec, card], { baselineDir });
      await rm(baselineDir, { recursive: true });
      expect({ spec, ...cost(d) }).toEqual({ spec, trees: 2 + own.trees, captures: 5 + own.captures });
    }
  });

  it('an element assert that passes on the same tree leaves it', async () => {
    const d = device();
    expect(await run(d, [title, card, { element: { id: 'card' } }, card])).toEqual([true, true, true, true]);
    expect(cost(d)).toEqual({ trees: 1, captures: 3 });
  });

  it('never into another Verifier', async () => {
    const d = device();
    const handOff = new ReadHandOff();
    await run(d, [title, card], { handOff });
    await run(d, [card], { handOff });
    expect(cost(d)).toEqual({ trees: 2, captures: 5 });
  });
});
