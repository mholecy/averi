import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExecError } from '../../src/adapters/exec.js';
import { PersistentReadError, type Rect, type UiNode } from '../../src/adapters/types.js';
import { markWdaDialect } from '../../src/adapters/wda-source.js';
import { describeScrollResult, scrollUntilVisible } from '../../src/interact/scroll.js';
import type { ScrollUntilResult } from '../../src/interact/scroll-text.js';
import { fillField, FillValueFailure } from '../../src/interact/fill.js';
import { tapElement } from '../../src/interact/tap.js';
import { tapText } from '../../src/mcp/tool-text.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { pairQuestion, type PairQuestion } from '../../src/ui-tree/eyes.js';
import { rectCentre } from '../../src/ui-tree/geometry.js';
import { ownContent } from '../../src/ui-tree/listed-beside.js';
import { seenOrderOf, type OrderSeen } from '../../src/ui-tree/seen-order.js';
import { sceneOf } from '../../src/ui-tree/standing.js';
import { Verifier } from '../../src/verify/assert.js';
import { eyesOn, judgeOrder } from '../../src/verify/eyes.js';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { parseDump } from '../helpers/android-dumps.js';
import { byId, coverNodes } from '../helpers/covers.js';
import { typingExecError } from '../helpers/exec-error.js';
import { NO_EYES } from '../helpers/eyes.js';
import { FakeAdapter, node } from '../helpers/fake.js';
import { usableOf } from '../helpers/pixels.js';
import { resetSleeps } from '../helpers/sleep-recorder.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

// WHAT REACT NATIVE MOUNTS BESIDE A `testID` VIEW, ON REAL PIXELS (ui-tree/listed-beside.ts; ADR 0015 and 0024, their
// A230 amendments): the lab's rn-wrapper and rn-row on averi_lab, API 33 — a target's own wrapper told under it, a
// row's own link told its content, and each cell's real covers (K, V, I, S) still covers.
vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
beforeEach(() => {
  resetSleeps();
  useVirtualTime();
});
afterEach(() => {
  vi.useRealTimers();
});

type CellId = 'rn-wrapper' | 'rn-row';
const RUN = new URL('../fixtures/truth/android-rn-averi_lab-api33/', import.meta.url);
const xmlOf = async (cell: CellId): Promise<string> => readFile(new URL(`${cell}.xml`, RUN), 'utf8');
const pngOf = async (cell: CellId): Promise<Buffer> => readFile(new URL(`${cell}.png`, RUN));
const PHONE = { x: 0, y: 0, width: 1080, height: 2220 };
const USABLE = usableOf(PHONE);

/** `png` with each rect painted over it. */
const painted = (png: Buffer, fills: readonly (readonly [Rect, readonly [number, number, number]])[]): Buffer => {
  const img = PNG.sync.read(png);
  for (const [r, rgb] of fills) for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) img.data.set([...rgb, 255], (y * img.width + x) * 4);
  return PNG.sync.write(img);
};

const looked = async (cell: CellId, tag: string, of: 'tap' | 'fully', png?: Buffer) => {
  const t = parseDump(await xmlOf(cell));
  const target = byId(t, `lab.${cell}.${tag}`);
  const q: PairQuestion | undefined = pairQuestion(t, target, sceneOf(t).standing(target, USABLE, { of }));
  const seen: readonly OrderSeen[] = q === undefined ? [] : judgeOrder(PNG.sync.read(png ?? (await pngOf(cell))), 1, q);
  const told = drawOrder(t, seenOrderOf(target, seen)).exposure(target, PHONE);
  return { t, target, q, seen, told };
};

describe('rn-wrapper: a header the dump lists its own testID wrapper beside', () => {
  it.each([
    ['H', '#8E24AA'],
    ['L', '#FB8C00'],
    ['D', '#D81B60'],
  ])('%s, a pixel or two past its wrapper: the wrapper shows only the screen around it, the overlap the header — seen on top of its wrapper, tapped at its centre', async (tag, own) => {
    const { t, target, seen, told } = await looked('rn-wrapper', tag, 'tap');
    expect(seen).toEqual([{ peer: byId(t, `lab.rn-wrapper.${tag}.slot`), as: 'wrapper', seen: 'over', overlap: own, own, other: '#FFFFFF' }]);
    expect(told.covers).toEqual([]);
    expect(told.tapAt).toEqual({ point: rectCentre(target.rect), moved: false });
  });

  it.each([
    ['K', 'opaque'],
    ['V', 'a 60 % white scrim'],
    ['I', 'the screen\'s own white, with an icon no node is listed for'],
  ])('%s, a cover at the same two frames, %s: untold, still covered', async (tag) => {
    const { t, seen, told } = await looked('rn-wrapper', tag, 'tap');
    expect(seen).toEqual([{ peer: byId(t, `lab.rn-wrapper.${tag}.cover`), as: 'order', seen: 'untold', why: expect.any(String) }]);
    expect(told.tapAt).toBeUndefined();
  });

  it('B, a transparent header on the white screen: on top by its title alone', async () => {
    const { t, seen, told } = await looked('rn-wrapper', 'B', 'tap');
    expect(seen).toEqual([{ peer: byId(t, 'lab.rn-wrapper.B.slot'), as: 'wrapper', seen: 'over', overlap: '#1F2933', own: '#1F2933', other: '#FFFFFF' }]);
    expect(told.covers).toEqual([]);
  });

  // An outlined button: the line that sticks out has the title's own colour, yet the title's antialiased pixels, between
  // that colour and the white, still show it.
  it.each([
    ['at its bottom', [[73, 2143, 291, 3]]],
    ['on all four sides', [[73, 2143, 291, 3], [73, 2025, 291, 3], [73, 2025, 3, 121], [361, 2025, 3, 121]]],
  ] as const)('B with a border in its title\'s colour, %s: on top, the wrapper named', async (_where, border) => {
    const png = painted(await pngOf('rn-wrapper'), border.map(([x, y, width, height]) => [{ x, y, width, height }, [0x1f, 0x29, 0x33]] as const));
    const { t, seen, told } = await looked('rn-wrapper', 'B', 'tap', png);
    const slot = byId(t, 'lab.rn-wrapper.B.slot');
    expect(seen).toMatchObject([{ peer: slot, as: 'wrapper', seen: 'over', other: '#FFFFFF' }]);
    expect(told.covers).toEqual([]);
    expect(ownContent(seen)).toEqual([{ node: slot, as: 'wrapper' }]);
  });

  const SLOT_H = { x: 73, y: 391, width: 935, height: 137 };
  const H = { x: 73, y: 408, width: 935, height: 121 };
  it('H, the overlap the colour around the wrapper too: a cover painted as the screen is not told from one that paints nothing — untold', async () => {
    const { seen } = await looked('rn-wrapper', 'H', 'tap', painted(await pngOf('rn-wrapper'), [[H, [255, 255, 255]]]));
    expect(seen).toMatchObject([{ seen: 'untold' }]);
  });

  it('H, the wrapper of a colour of its own where the header does not lie: a drawn surface, no bare wrapper — untold', async () => {
    const { seen } = await looked('rn-wrapper', 'H', 'tap', painted(await pngOf('rn-wrapper'), [[{ ...SLOT_H, height: 17 }, [250, 235, 200]]]));
    expect(seen).toMatchObject([{ seen: 'untold' }]);
  });

  it('H, a third of the wrapper\'s own band painted, the screen around it plain: it draws there — untold', async () => {
    const { seen } = await looked('rn-wrapper', 'H', 'tap', painted(await pngOf('rn-wrapper'), [[{ x: 300, y: 391, width: 320, height: 17 }, [250, 235, 200]]]));
    expect(seen).toMatchObject([{ seen: 'untold' }]);
  });

  it('L under a labelled white cover whose own text is listed beside it: that ink is the text\'s, not the header\'s — untold', async () => {
    const L = { x: 73, y: 639, width: 935, height: 121 };
    const ink = { x: 200, y: 680, width: 120, height: 40 };
    const xml = (await xmlOf('rn-wrapper')).replace(
      /(<node [^>]*resource-id="lab\.rn-wrapper\.A\.slot")/,
      `<node index="9" text="Saved" resource-id="" class="android.widget.TextView" package="dev.averi.lab.rn" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[${ink.x},${ink.y}][${ink.x + ink.width},${ink.y + ink.height}]" />$1`,
    );
    const t = parseDump(xml);
    const target = byId(t, 'lab.rn-wrapper.L');
    const q = pairQuestion(t, target, sceneOf(t).standing(target, USABLE, { of: 'tap' }))!;
    const png = PNG.sync.read(painted(await pngOf('rn-wrapper'), [[L, [255, 255, 255]], [ink, [20, 20, 20]]]));
    expect(judgeOrder(png, 1, q).find((s) => s.peer.identifier === 'lab.rn-wrapper.L.slot')).toMatchObject({ seen: 'untold' });
  });
});

// The lab's chooser: a white card's rows over a dimmed list of white rows. Judged as a wrapper, any childless peer of
// the overlap's shape would read the card's row as painting nothing, and R, beneath the card, as tappable.
describe('chooser-over-list under idb: R, beneath the card, is asked no wrapper question', () => {
  it('its pairs carry no wrapper, and no peer is seen under it — refused', async () => {
    const ios = new URL('../fixtures/truth/ios-iphone17-ios27/', import.meta.url);
    const t = parseIdbDescribeAll(await readFile(new URL('chooser-over-list.idb.json', ios), 'utf8'));
    const target = byId(t, 'lab.chooser-over-list.R');
    const usable = usableOf({ x: 0, y: 0, width: 402, height: 874 });
    const q = pairQuestion(t, target, sceneOf(t).standing(target, usable, { of: 'tap' }))!;
    if (q.asks !== 'order') throw new Error('R asks which is on top');
    expect(q.pairs.length).toBeGreaterThan(0);
    expect(q.pairs.filter((p) => p.wrapper !== undefined)).toEqual([]);
    const seen = judgeOrder(PNG.sync.read(await readFile(new URL('chooser-over-list.png', ios))), 3, q);
    expect(seen.filter((s) => s.seen === 'over')).toEqual([]);
    expect(sceneOf(t, seenOrderOf(target, seen)).standing(target, usable, { of: 'tap' }).kind).toBe('covered');
  });
});

describe('rn-row: a row the dump lists its own link beside', () => {
  it.each([
    ['H', '#8E24AA'],
    ['T', '#FB8C00'],
    ['B', '#3949AB'],
    ['W', '#00897B'],
    ['L', '#D81B60'],
  ])('%s: the row\'s colour runs on under the link, and past the row the link shows the screen — clear, its content', async (tag, own) => {
    const { seen, told } = await looked('rn-row', tag, 'fully');
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) expect(s).toMatchObject({ as: 'link', seen: 'clear', overlap: own, beside: own });
    expect(coverNodes(told.covers)).toEqual([]);
  });

  it('S, a real cover in the row\'s own colour on a white screen: past the row it shows that colour, not the screen — drawn over it', async () => {
    const { seen, told } = await looked('rn-row', 'S', 'fully');
    expect(seen.map((s) => s.seen)).toEqual(['under', 'under']);
    expect(told.covers).toHaveLength(2);
  });

  it('M, the same cover on a panel of that colour too: read as content — ADR 0024\'s stated residual, no frame tells it', async () => {
    const { seen } = await looked('rn-row', 'M', 'fully');
    expect(seen.map((s) => s.seen)).toEqual(['clear', 'clear']);
  });

  it('T under a link of another colour: drawn over it', async () => {
    const png = painted(await pngOf('rn-row'), [[{ x: 800, y: 616, width: 175, height: 88 }, [255, 255, 255]]]);
    expect((await looked('rn-row', 'T', 'fully', png)).seen.map((s) => s.seen)).toEqual(['under', 'under']);
  });

  it.each([
    ['above', { x: 315, y: 2090, width: 187, height: 17 }],
    ['below', { x: 315, y: 1986, width: 187, height: 16 }],
  ] as const)('S, the cover seen past the row %s it alone: drawn over it', async (_side, other) => {
    const { seen } = await looked('rn-row', 'S', 'fully', painted(await pngOf('rn-row'), [[other, [255, 255, 255]]]));
    expect(seen.map((s) => s.seen)).toEqual(['under', 'under']);
  });

  it('T, the row of no one colour beside the link: untold', async () => {
    const stripes = Array.from({ length: 88 }, (_, i): [Rect, [number, number, number]] => [{ x: 73, y: 616 + i, width: 727, height: 1 }, [(i * 37) % 256, (i * 91) % 256, (i * 53) % 256]]);
    expect((await looked('rn-row', 'T', 'fully', painted(await pngOf('rn-row'), stripes))).seen.map((s) => s.seen)).toEqual(['untold', 'untold']);
  });

  it('T, no plain screen beside the link past the row: untold', async () => {
    const stripes = Array.from({ length: 16 }, (_, i): [Rect, [number, number, number]] => [{ x: 73, y: 600 + i, width: 727, height: 1 }, [(i * 16) % 256, 255 - i * 16, 90]]);
    const right = stripes.map(([r, c]): [Rect, [number, number, number]] => [{ ...r, x: 975, width: 33 }, c]);
    expect((await looked('rn-row', 'T', 'fully', painted(await pngOf('rn-row'), [...stripes, ...right]))).seen.map((s) => s.seen)).toEqual(['untold', 'untold']);
  });

  it.each(['tap', 'fully'] as const)('K, a cover over the row\'s centre: nothing is asked (%s), it stands', async (of) => {
    const { q, told } = await looked('rn-row', 'K', of);
    expect(q).toBeUndefined();
    expect(told.covers.length).toBeGreaterThan(0);
  });
});

/** The capture served unchanged by every read, its screenshots counted. */
const fakeOf = async (cell: CellId, png?: Buffer): Promise<FakeAdapter> => {
  const fake = new FakeAdapter({ s: parseDump(await xmlOf(cell)) }, 's');
  fake.viewportSize = { width: 1080, height: 2220 };
  fake.nextScreenshot = png ?? (await pngOf(cell));
  return fake;
};
const scroll = (fake: FakeAdapter, id: string, more: object = {}) => scrollUntilVisible(fake, `id:"${id}"`, { maxSwipes: 2, timeoutMs: 2_000, settleMs: 1, eyes: eyesOn(fake), ...more });
const CONTENT = 'text "Zrušiť filter" (800,636 175x49) lies on it, read as its own content (React Native lists a row\'s link beside the row)';

describe('scroll_until and the pixel asserts over them', () => {
  it('H, scroll_until: fully visible, one screenshot', async () => {
    const fake = await fakeOf('rn-wrapper');
    expect(describeScrollResult(await scroll(fake, 'lab.rn-wrapper.H'))).toBe(
      'fully visible after 0 swipes — other id:lab.rn-wrapper.H.slot (73,391 935x137) lies on it, read as its own wrapper (React Native lists a View\'s wrapper beside it)',
    );
    expect(fake.screenshots).toHaveLength(1);
  });

  it('T, fully: true: fully visible, one screenshot, and the text that lies on it named once', async () => {
    const fake = await fakeOf('rn-row');
    expect(describeScrollResult(await scroll(fake, 'lab.rn-row.T', { fully: true }))).toBe(`fully visible after 0 swipes — ${CONTENT}`);
    expect(fake.screenshots).toHaveLength(1);
  });

  it('S, fully: true: refused, saying what the screenshot shows — no depth of an edge it does not lie at', async () => {
    const fake = await fakeOf('rn-row');
    const failure = (await scroll(fake, 'lab.rn-row.S', { fully: true }).catch((e: unknown) => e)) as Error;
    expect(failure.message).toMatch(/under (text|container) "Zrušiť filter" \([^)]*\), drawn over it — \d+% of it shows — a screenshot shows it drawn over it/);
    expect(failure.message).not.toContain(' px');
  });

  it.each([
    ['rn-row', 'T', { fully: true }],
    ['rn-wrapper', 'H', {}],
  ] as const)('%s %s with no screenshot to look at: the refusal it always was', async (cell, tag, more) => {
    const fake = await fakeOf(cell);
    fake.screenshot = async () => {
      throw new Error('the window is secure');
    };
    await expect(scroll(fake, `lab.${cell}.${tag}`, more)).rejects.toThrow('a screenshot could not tell');
    await expect(scroll(fake, `lab.${cell}.${tag}`, { ...more, eyes: NO_EYES })).rejects.toThrow('lab.');
  });

  // What passed before the eyes were asked anything of these still asks nothing.
  it.each([
    ['rn-row', 'T', {}],
    ['rn-row', 'P', { fully: true }],
    ['rn-row', 'N', { fully: true }],
    ['rn-wrapper', 'P', { fully: true }],
    ['rn-wrapper', 'A', { fully: true }],
    ['rn-wrapper', 'N', { fully: true }],
  ] as const)('%s %s %o: no screenshot', async (cell, tag, more) => {
    const fake = await fakeOf(cell);
    await scroll(fake, `lab.${cell}.${tag}`, more);
    expect(fake.screenshots).toEqual([]);
  });

  const colour = async (cell: CellId, tag: string, expected: string) => {
    const fake = await fakeOf(cell);
    const r = await new Verifier(fake, { pollMs: 300 }).assert({ element: { id: `lab.${cell}.${tag}` }, color: { expected }, timeout: '1s' });
    return { r, screenshots: fake.screenshots.length };
  };
  it('the colour assert on T passes on the pair it captures anyway, and names the text that lies on it', async () => {
    const { r, screenshots } = await colour('rn-row', 'T', '#FB8C00');
    expect(r.pass).toBe(true);
    expect(r.detail).toMatch(new RegExp(` — ${CONTENT.replace(/[()]/g, '\\$&')}$`));
    expect(screenshots).toBe(2);
  });
  it('on P, nothing cleared: the same two captures, nothing named', async () => {
    const { r, screenshots } = await colour('rn-row', 'P', '#43A047');
    expect(r.pass).toBe(true);
    expect(r.detail).not.toContain('lies on it');
    expect(screenshots).toBe(2);
  });
  it('a colour that is not the row\'s fails on the measurement, the text not named', async () => {
    const { r } = await colour('rn-row', 'T', '#000000');
    expect(r.pass).toBe(false);
    expect(r.detail).not.toContain('lies on it');
  });
  it('on S the cover stays: failed closed', async () => {
    const { r } = await colour('rn-row', 'S', '#5E35B1');
    expect(r.pass).toBe(false);
    expect(r.detail).toContain('is drawn over the element');
  });
});

// REAL COVERS OF EITHER SHAPE, PAINTED (A230's review): each paints ink where the target or the row lies, so ink alone
// proves nothing. The wrapper's answer needs the target seen running on under it; the link's, no edge of its own.
type Colour = readonly [number, number, number];
type Fill = readonly [readonly [number, number, number, number], Colour];
const WHITE: Colour = [255, 255, 255];
const INK: Colour = [20, 20, 20];
const PURPLE: Colour = [142, 36, 170];
const ORANGE: Colour = [251, 140, 0];
const at = ([x, y, width, height]: readonly [number, number, number, number]): Rect => ({ x, y, width, height });
const letters = (x: number, y: number, n: number): Fill[] => Array.from({ length: n }, (_, i): Fill => [[x + i * 14, y, 5, 24], INK]);

/** What the eyes see of `tag` in a run of `kids` painted so, and how it then stands. */
const paintedRun = (kids: UiNode[], tag: string, of: 'tap' | 'fully', fills: readonly Fill[], { ground = WHITE, wda = false } = {}) => {
  const screen = wda ? { x: 0, y: 0, width: 402, height: 874 } : PHONE;
  const t = node({ role: 'application', rect: screen, ...(!wda && { paddedTouchTargets: true as const }), children: [node({ role: 'scrollable', rect: screen, readingOrder: true, children: kids })] });
  if (wda) markWdaDialect(t);
  const target = byId(t, tag);
  const blank = PNG.sync.write(new PNG({ width: screen.width, height: screen.height }));
  const png = PNG.sync.read(painted(blank, [[screen, ground], ...fills.map(([r, c]) => [at(r), c] as const)]));
  const q = pairQuestion(t, target, sceneOf(t).standing(target, usableOf(screen), { of }));
  const seen = q === undefined ? [] : judgeOrder(png, 1, q);
  return { q, seen, stands: sceneOf(t, seenOrderOf(target, seen)).standing(target, usableOf(screen), { of }) };
};

describe('a cover on its target\'s frame, the target sticking out a pixel past it', () => {
  const T = [73, 408, 935, 121] as const;
  const COVER = [73, 391, 935, 137] as const;
  const TITLE = [90, 440, 300, 49] as const;
  const kids = (children: UiNode[] = []) => [node({ role: 'container', identifier: 'cover', rect: at(COVER) }), node({ role: 'button', identifier: 't', rect: at(T), children })];
  const title = () => node({ role: 'text', label: 'Notes', rect: at(TITLE) });
  const icon: Fill = [[520, 450, 40, 40], INK];
  const DARK: Colour = [18, 18, 18];

  it.each<[string, readonly Fill[], { ground?: Colour }?]>([
    ['white with an icon the tree does not list', [[T, PURPLE], [COVER, WHITE], icon]],
    ['a 60 % white scrim', [[T, PURPLE], [[73, 408, 935, 120], [210, 167, 221]]]],
    ['white in a 1 px hairline, with an icon', [[T, PURPLE], [COVER, [200, 200, 200]], [[74, 392, 933, 135], WHITE], icon]],
    ['#121212 on a #121212 screen, with a white icon', [[T, PURPLE], [COVER, DARK], [[520, 450, 40, 40], WHITE]], { ground: DARK }],
  ])('%s: refused, its text listed or not', (_what, fills, more) => {
    for (const children of [[], [title()]]) {
      const { q, seen, stands } = paintedRun(kids(children), 't', 'tap', fills, more);
      expect(q?.asks === 'order' && q.pairs[0]?.wrapper).toBeTruthy();
      expect(seen).toMatchObject([{ seen: 'untold' }]);
      expect(stands.kind).toBe('covered');
    }
  });

  it('nothing over it: the target\'s own colour runs on under the wrapper — on top, marked as told of a wrapper', () => {
    const { seen, stands } = paintedRun(kids([title()]), 't', 'tap', [[T, PURPLE]]);
    expect(seen).toEqual([{ peer: expect.anything(), as: 'wrapper', seen: 'over', overlap: '#8E24AA', own: '#8E24AA', other: '#FFFFFF' }]);
    expect(stands.kind).toBe('reachable');
  });

  it.each<[string, readonly [number, number, number, number]]>([
    ['the left', [71, 391, 935, 137]],
    ['the right', [73, 391, 935, 137]],
  ])('sticking out past %s side alone: a white cover with an icon is told there', (_side, target) => {
    const cover = [73, 380, 933, 160] as const;
    const run = [node({ role: 'container', identifier: 'cover', rect: at(cover) }), node({ role: 'button', identifier: 't', rect: at(target) })];
    expect(paintedRun(run, 't', 'tap', [[target, PURPLE]]).seen).toMatchObject([{ seen: 'over' }]);
    expect(paintedRun(run, 't', 'tap', [[target, PURPLE], [cover, WHITE], icon]).seen).toMatchObject([{ seen: 'untold' }]);
  });

  // Its left column and its top row in colours of their own, so that only the line beside each seam matches it.
  it.each<[string, readonly [number, number, number, number]]>([
    ['above', [73, 389, 935, 151]],
    ['below', [73, 391, 935, 151]],
    ['left', [71, 391, 935, 149]],
    ['right', [73, 391, 935, 149]],
  ])('sticking out %s alone, no one colour of its own: each line is held against the one beside it', (side, target) => {
    const cover = side === 'above' || side === 'below' ? ([73, side === 'above' ? 391 : 380, 935, 160] as const) : ([73, 380, 933, 170] as const);
    const run = [node({ role: 'container', identifier: 'cover', rect: at(cover) }), node({ role: 'button', identifier: 't', rect: at(target) })];
    const [x, y, w, h] = target;
    const pattern: Fill[] = [[target, PURPLE], [[x, y, 60, h], ORANGE], [[x + w - 60, y, 60, h], INK], [[x + 60, y, w - 120, 30], [0, 137, 123]]];
    expect(paintedRun(run, 't', 'tap', pattern).seen).toMatchObject([{ seen: 'over' }]);
  });

  it('broken on one of two sides, or along half of one: refused', () => {
    const cover = [73, 380, 935, 160] as const;
    const target = [71, 391, 937, 151] as const;
    const run = [node({ role: 'container', identifier: 'cover', rect: at(cover) }), node({ role: 'button', identifier: 't', rect: at(target) })];
    expect(paintedRun(run, 't', 'tap', [[target, PURPLE]]).seen).toMatchObject([{ seen: 'over' }]);
    expect(paintedRun(run, 't', 'tap', [[target, PURPLE], [[90, 391, 918, 149], WHITE]]).seen).toMatchObject([{ seen: 'untold' }]);
    expect(paintedRun(kids(), 't', 'tap', [[T, PURPLE], [[73, 408, 460, 120], WHITE]]).seen).toMatchObject([{ seen: 'untold' }]);
  });

  // One line past the peer that runs on proves that line alone: what lies further in is asked too (A230's second review).
  describe('the line past the cover running on into it', () => {
    const GREY: Colour = [200, 200, 200];
    const border: Fill = [[73, 526, 935, 3], GREY];
    const bordered: Fill[] = [[COVER, WHITE], [[73, 525, 935, 3], GREY]];
    const title118 = () => node({ role: 'text', label: 'Notes', rect: at([118, 445, 90, 36]) });
    it.each<[string, UiNode[], readonly Fill[]]>([
      ['a white row in a grey bottom border under a white cover in the same, its text blanked', [title()], [[T, WHITE], ...letters(100, 450, 9), border, ...bordered]],
      ['the same, no text listed', [], [[T, WHITE], border, ...bordered]],
      ['a purple target under that cover', [title()], [[T, PURPLE], border, ...bordered]],
      ['the same, no text listed', [], [[T, PURPLE], border, ...bordered]],
      ['a see-through layer, a white panel across its middle', [title()], [[T, PURPLE], [[73, 408, 935, 100], WHITE]]],
      ['the same, no text listed', [], [[T, PURPLE], [[73, 408, 935, 100], WHITE]]],
      ['a white panel over the centre, the text beside it seen', [title118()], [[T, PURPLE], ...letters(120, 452, 6), [[240, 415, 600, 90], WHITE]]],
      ['a narrower one, a third of the target', [title118()], [[T, PURPLE], ...letters(120, 452, 6), [[340, 415, 400, 90], WHITE]]],
      ['the same, no text listed', [], [[T, PURPLE], [[240, 415, 600, 90], WHITE]]],
    ])('%s: refused', (_what, children, fills) => {
      const { seen, stands } = paintedRun(kids(children), 't', 'tap', fills);
      expect(seen).toMatchObject([{ seen: 'untold' }]);
      expect(stands.kind).toBe('covered');
    });
    it.each<[string, UiNode[], readonly Fill[]]>([
      ['a white row in a grey bottom border, its text shown', [title()], [[T, WHITE], ...letters(100, 450, 9), border]],
      ['a purple one, no text listed', [], [[T, PURPLE]]],
      ['the same, a fifth of it white', [], [[T, PURPLE], [[240, 415, 280, 80], WHITE]]],
      ['a purple one, its text laid out past the overlap', [node({ role: 'text', label: 'Notes', rect: at([90, 540, 300, 49]) })], [[T, PURPLE]]],
    ])('%s: on top', (_what, children, fills) => {
      expect(paintedRun(kids(children), 't', 'tap', fills).seen).toMatchObject([{ as: 'wrapper', seen: 'over' }]);
    });
    it('the colour told of the bordered row is its text\'s, not the border\'s', () => {
      expect(paintedRun(kids([title()]), 't', 'tap', [[T, WHITE], ...letters(100, 450, 9), border]).seen).toMatchObject([{ own: '#141414', other: '#FFFFFF' }]);
    });
    it('no line of its own past the cover and no text: refused, though it draws all the rest', () => {
      expect(paintedRun(kids(), 't', 'tap', [[[73, 408, 935, 120], PURPLE]]).seen).toMatchObject([{ seen: 'untold' }]);
    });
  });

  describe('a target drawn in the screen\'s own colour: only its listed text can show it', () => {
    it('its text shows: on top', () => {
      const { seen, stands } = paintedRun(kids([title()]), 't', 'tap', letters(100, 450, 9));
      expect(seen).toMatchObject([{ as: 'wrapper', seen: 'over', own: '#141414', other: '#FFFFFF' }]);
      expect(stands.kind).toBe('reachable');
    });
    it.each<[string, UiNode[], readonly Fill[]]>([
      ['a white cover with an icon beside where the text lies', [title()], [icon]],
      ['one of its two texts blanked', [title(), node({ role: 'text', label: 'All', rect: at([700, 440, 200, 49]) })], letters(100, 450, 9)],
      ['a speck where its text lies', [title()], [[[100, 450, 3, 5], INK]]],
      ['its text laid out past the overlap', [node({ role: 'text', label: 'Notes', rect: at([90, 540, 300, 49]) })], letters(100, 550, 9)],
      ['no text listed', [], letters(100, 450, 9)],
      ['a text with no words', [node({ role: 'text', label: ' ', rect: at(TITLE) })], letters(100, 450, 9)],
    ])('%s: refused', (_what, children, fills) => {
      const { seen, stands } = paintedRun(kids(children), 't', 'tap', fills);
      expect(seen).toMatchObject([{ seen: 'untold' }]);
      expect(stands.kind).toBe('covered');
    });
  });
});

it('a target seen past the peer nowhere (its band under another cover): nothing to tell by, its text shows or not', () => {
  const { q } = paintedRun([node({ role: 'container', identifier: 'cover', rect: at([73, 391, 935, 137]) }), node({ role: 'button', identifier: 't', rect: at([73, 408, 935, 121]), children: [node({ role: 'text', label: 'Notes', rect: at([90, 440, 300, 49]) })] })], 't', 'tap', []);
  if (q?.asks !== 'order') throw new Error('asks which is on top');
  const png = PNG.sync.read(painted(PNG.sync.write(new PNG({ width: 1080, height: 2220 })), [[PHONE, WHITE], ...letters(100, 450, 9).map(([r, c]) => [at(r), c] as const)]));
  expect(judgeOrder(png, 1, q)).toMatchObject([{ as: 'wrapper', seen: 'over' }]);
  expect(judgeOrder(png, 1, { ...q, pairs: q.pairs.map((p) => ({ ...p, nodeBands: [] })) })).toMatchObject([{ seen: 'untold' }]);
});

describe('under WDA the wrapper is not asked about, its visibility tells it; a link on a row is', () => {
  it('a labelled toast over a button a point past it: refused, no wrapper question', () => {
    const toast = [27, 145, 340, 49] as const;
    const button = [27, 151, 340, 44] as const;
    const kids = [node({ role: 'other', label: 'Payment saved', identifier: 'toast', rect: at(toast) }), node({ role: 'button', identifier: 't', rect: at(button) })];
    const { q, stands } = paintedRun(kids, 't', 'tap', [[button, PURPLE], [toast, WHITE], ...letters(120, 160, 9)], { wda: true });
    expect(q?.asks === 'order' && q.pairs.every((p) => p.wrapper === undefined)).toBe(true);
    expect(stands.kind).toBe('covered');
  });
  it('nor does a refusal say the cover may be the wrapper', () => {
    const run = (root: Partial<UiNode>): UiNode => node({ role: 'application', rect: PHONE, ...root, children: [node({ role: 'scrollable', rect: PHONE, readingOrder: true, children: [node({ role: 'button', identifier: 't', rect: at([73, 1529, 935, 121]) }), node({ role: 'container', identifier: 't.slot', rect: at([73, 1540, 935, 110]) })] })] });
    const said = (t: UiNode) => drawOrder(t).exposure(byId(t, 't'), PHONE).covers.map((c) => c.mayBeWrapper);
    expect(said(run({ paddedTouchTargets: true }))).toEqual([true]);
    expect(said(run({ unclippedFrames: true }))).toEqual([undefined]);
  });
  // Five points of the link lie below the row: white there, the screen, it is the row's; orange, a cover's own surface.
  it.each([
    ['the screen past the row: its content', [], 'clear', 'reachable'],
    ['the row\'s colour past the row: a cover', [[[290, 205, 60, 37], ORANGE]], 'under', 'covered'],
  ] as const)('a link on a row, %s', (_what, link, seenAs, kind) => {
    const kids = [node({ role: 'container', identifier: 'row', label: 'r', rect: at([27, 205, 340, 32]) }), node({ role: 'container', label: 'New', rect: at([290, 205, 60, 37]) })];
    const { q, seen, stands } = paintedRun(kids, 'row', 'fully', [[[27, 205, 340, 32], ORANGE], ...link], { wda: true });
    expect(q?.asks).toBe('clear');
    expect(seen).toMatchObject([{ as: 'link', seen: seenAs }]);
    expect(stands.kind).toBe(kind);
  });
});

describe('a cover on a row, in the row\'s own colour or most of it', () => {
  const ROW = [73, 616, 935, 88] as const;
  const seenOf = (link: readonly [number, number, number, number], fills: readonly Fill[]) =>
    paintedRun([node({ role: 'container', identifier: 'row', rect: at(ROW) }), node({ role: 'container', label: 'New', rect: at(link) })], 'row', 'fully', fills);
  const WIDE = [700, 600, 275, 121] as const;
  const TALL = [800, 600, 175, 121] as const;

  it.each<[string, readonly [number, number, number, number], readonly Fill[]]>([
    ['a white tooltip with a soft shadow on a white row', WIDE, [[[697, 597, 281, 128], [225, 225, 225]], [WIDE, WHITE], ...letters(740, 650, 9)]],
    ['a shadow down one side alone', WIDE, [[[697, 600, 3, 121], [225, 225, 225]], ...letters(740, 650, 9)]],
    ['a border down one side alone', WIDE, [[[700, 600, 2, 121], INK], ...letters(740, 650, 9)]],
    ['a white tooltip in a 2 px border on a white row', WIDE, [[WIDE, INK], [[702, 602, 271, 117], WHITE], ...letters(740, 650, 9)]],
    ['the same with round ends', WIDE, [[[740, 600, 195, 2], INK], [[740, 719, 195, 2], INK], ...letters(740, 650, 9)]],
    ['its top on the row\'s, a border along it alone', [700, 616, 275, 100], [[[700, 616, 275, 2], INK], ...letters(740, 650, 9)]],
    ['a border down its right side alone', WIDE, [[[973, 600, 2, 121], INK], ...letters(740, 650, 9)]],
    ['a 1 px border along its bottom alone', WIDE, [[[700, 720, 275, 1], INK], ...letters(740, 650, 9)]],
    ['a red badge filling less than half its box', TALL, [[ROW, ORANGE], [[815, 636, 140, 48], [220, 0, 0]]]],
    ['a white chip filling under half of it', TALL, [[ROW, PURPLE], [[810, 630, 150, 50], WHITE], ...letters(830, 645, 7)]],
    ['a pill in the row\'s colour over 45 % of its box', TALL, [[ROW, ORANGE], [[848, 600, 79, 121], ORANGE]]],
    ['the row\'s colour 5 px past it', [800, 611, 175, 98], [[ROW, ORANGE], [[800, 611, 175, 98], ORANGE], ...letters(830, 650, 7)]],
  ])('%s: drawn over it', (_what, link, fills) => {
    const { seen, stands } = seenOf(link, fills);
    expect(seen).toMatchObject([{ seen: 'under' }]);
    expect(stands.kind).toBe('covered');
  });
  it('plain text on the row: its content', () => {
    expect(seenOf(TALL, [[ROW, ORANGE], ...letters(830, 650, 7)]).seen).toMatchObject([{ seen: 'clear' }]);
    expect(seenOf(WIDE, [[[700, 630, 5, 60], INK]]).seen, 'a tall letter on the box\'s own edge').toMatchObject([{ seen: 'clear' }]);
  });
});

// K's cover, repainted as a 60 % white scrim over the header drawn there: the tap landed on it (A230's review).
describe('what the verbs say', () => {
  const scrim = async (): Promise<Buffer> => painted(await pngOf('rn-wrapper'), [[{ x: 73, y: 1777, width: 935, height: 17 }, WHITE], [{ x: 73, y: 1794, width: 935, height: 120 }, [230, 234, 173]]]);
  it('K under a scrim: no tap, no stop', async () => {
    const fake = await fakeOf('rn-wrapper', await scrim());
    await expect(tapElement(fake, 'id:"lab.rn-wrapper.K"', { eyes: eyesOn(fake), ambiguous: 'refuse', timeoutMs: 2_000 })).rejects.toThrow('nothing was tapped');
    expect(fake.taps).toEqual([]);
    await expect(scroll(fake, 'lab.rn-wrapper.K')).rejects.toThrow();
  });

  const K_COVER = { x: 73, y: 1777, width: 935, height: 137 };
  const YELLOW: Colour = [192, 202, 51];
  it.each<[string, readonly (readonly [Rect, Colour])[]]>([
    ['a white cover in the header\'s own grey border', [[K_COVER, WHITE], [{ x: 73, y: 1911, width: 935, height: 4 }, [200, 200, 200]]]],
    ['a see-through layer, its white panel over the centre', [[K_COVER, WHITE], [{ x: 73, y: 1794, width: 935, height: 121 }, YELLOW], [{ x: 240, y: 1810, width: 600, height: 90 }, WHITE]]],
    ['the same, its panel across the header', [[K_COVER, WHITE], [{ x: 73, y: 1894, width: 935, height: 21 }, YELLOW]]],
  ])('K under %s: no tap, no stop', async (_what, fills) => {
    const fake = await fakeOf('rn-wrapper', painted(await pngOf('rn-wrapper'), fills));
    await expect(tapElement(fake, 'id:"lab.rn-wrapper.K"', { eyes: eyesOn(fake), ambiguous: 'refuse', timeoutMs: 2_000 })).rejects.toThrow('nothing was tapped');
    expect(fake.taps).toEqual([]);
    await expect(scroll(fake, 'lab.rn-wrapper.K')).rejects.toThrow();
  });

  // B, as the reports' header is drawn: transparent on the screen's white, its title the only thing that shows.
  const LAID = 'other id:lab.rn-wrapper.B.slot (73,2008 291x137) lies on it, read as its own wrapper (React Native lists a View\'s wrapper beside it)';
  it('a header in the screen\'s own colour: the tap goes on and names what lies on it', async () => {
    const fake = await fakeOf('rn-wrapper');
    const tapped = await tapElement(fake, 'id:"lab.rn-wrapper.B"', { eyes: eyesOn(fake), ambiguous: 'refuse', timeoutMs: 2_000 });
    expect(fake.taps).toHaveLength(1);
    expect(tapped.liesOn).toBe(LAID);
    expect(tapText('id:"lab.rn-wrapper.B"', tapped)).toBe(`Tapped id:"lab.rn-wrapper.B" (${LAID})`);
  });
  it('and says it after what else the resolution noted, once', async () => {
    const fake = new FakeAdapter({ s: parseDump((await xmlOf('rn-wrapper')).replace('"lab.rn-wrapper.I"', '"lab.rn-wrapper.B"')) }, 's');
    fake.viewportSize = { width: 1080, height: 2220 };
    fake.nextScreenshot = await pngOf('rn-wrapper');
    const { note } = await tapElement(fake, 'id:"lab.rn-wrapper.B"', { eyes: eyesOn(fake), ambiguous: 'first', timeoutMs: 2_000 });
    expect(note?.split(`; ${LAID}`)).toEqual([expect.stringContaining('2'), '']);
  });
  it('so do scroll_until and a passing assert', async () => {
    expect(describeScrollResult(await scroll(await fakeOf('rn-wrapper'), 'lab.rn-wrapper.B'))).toBe(`fully visible after 0 swipes — ${LAID}`);
    const fake = await fakeOf('rn-wrapper');
    const r = await new Verifier(fake, { pollMs: 300 }).assert({ element: { id: 'lab.rn-wrapper.B' }, color: { expected: '#FFFFFF' }, timeout: '1s' });
    expect(r).toMatchObject({ pass: true });
    expect(r.detail).toContain(` — ${LAID}`);
  });
  const LAID_ON_F = "container id:f.slot (73,391 935x137) lies on it, read as its own wrapper (React Native lists a View's wrapper beside it)";
  /** A fill of `f`, a `role` in its own wrapper, once `breaks` has broken the device: its error. */
  const failedFill = async (role: UiNode['role'], breaks: (fake: FakeAdapter, field: UiNode) => void, value = '1', clear = true): Promise<Error> => {
    const field = node({ role, identifier: 'f', rect: at([73, 408, 935, 121]), value: '', children: [node({ role: 'text', label: 'Notes', rect: at([90, 440, 300, 49]) })] });
    const wrapper = node({ role: 'container', identifier: 'f.slot', rect: at([73, 391, 935, 137]) });
    const list = node({ role: 'scrollable', rect: PHONE, readingOrder: true, children: [wrapper, field] });
    const fake = new FakeAdapter({ s: node({ role: 'application', rect: PHONE, paddedTouchTargets: true, children: [list] }) }, 's');
    fake.viewportSize = { width: 1080, height: 2220 };
    fake.nextScreenshot = painted(PNG.sync.write(new PNG({ width: 1080, height: 2220 })), [[PHONE, WHITE], ...letters(100, 450, 9).map(([r, c]) => [at(r), c] as const)]);
    breaks(fake, field);
    return (await fillField(fake, { id: 'f' }, value, { eyes: eyesOn(fake), ambiguous: 'refuse', timeoutMs: 2_000, clear }).catch((e: unknown) => e)) as Error;
  };
  // A fill that did not land says what lay on the field its focus tap went to: a misread there would be why.
  it.each<[string, string, (fake: FakeAdapter, field: UiNode) => void]>([
    ['the text shown is not the text typed', ' but the field shows 5', (fake, field) => void (fake.typeText = async () => void (field.value = 'other'))],
    ['the clear left the text', 'fill: field still shows ', (fake, field) => ((field.value = 'a long text'), void (fake.clearText = async () => void (field.value = field.value!.slice(1))))],
    ['the field could not be read again', 'fill: could not re-read ', (fake) => void (fake.tap = async () => void (fake.uiTree = async () => Promise.reject(new Error('adb: device offline'))))],
  ])('a fill that fails, %s: names it', async (_what, says, breaks) => {
    const failed = await failedFill('textfield', breaks);
    expect(failed).toBeInstanceOf(FillValueFailure);
    expect(failed.message).toContain(says);
    const [first] = failed.message.split('\n');
    expect(first!.split(`; ${LAID_ON_F}`)).toEqual([expect.any(String), '']);
    expect(failed.message.split(LAID_ON_F), 'once').toHaveLength(2);
  });
  // So does the device's own error while it types or clears, and the read that would name the input meant: the class, its
  // fields and the typed text's mask (ADR 0043) as they came, the sentence its last line, in the stack too.
  it.each<[string, (fake: FakeAdapter, field: UiNode, e: Error) => void]>([
    ['typing', (fake, _field, e) => void (fake.typeText = async () => Promise.reject(e))],
    ['clearing', (fake, field, e) => ((field.value = 'old'), void (fake.clearText = async () => Promise.reject(e)))],
    ['wiping what a first typing left', (fake, field, e) => {
      fake.typeText = async () => {
        field.value = 'other';
        fake.clearText = async () => Promise.reject(e);
      };
    }],
  ])('a device error while %s: names it, and stays the error it was', async (_what, breaks) => {
    const e = typingExecError('adb', ['shell', 'input', 'text', 's3cret'], [3], 1, 'error: device offline');
    const was = e.message;
    const failed = await failedFill('textfield', (fake, field) => breaks(fake, field, e), 's3cret');
    expect(failed).toBeInstanceOf(ExecError);
    expect(failed).toMatchObject({ exitCode: 1, stderr: 'error: device offline', message: `${was}\n${LAID_ON_F}` });
    expect(failed.stack).toContain(`${was}\n${LAID_ON_F}\n`);
    expect(`${failed.message}${failed.stack}`).not.toContain('s3cret');
  });
  // `1` typed: the read-back finds the wedge; nothing typed: the read that would name the input meant does.
  it.each([['the field', '1'], ['the input meant', '']])('a read of %s that no wait cures: names it, and stays terminal', async (_what, value) => {
    const wedged = new PersistentReadError('idb: the accessibility service is wedged');
    const failed = await failedFill('button', (fake) => void (fake.typeText = async () => void (fake.uiTree = async () => Promise.reject(wedged))), value, false);
    expect(failed).toBe(wedged);
    expect(failed.message).toBe(`idb: the accessibility service is wedged\n${LAID_ON_F}`);
  });
  it('nothing on the field: the device\'s error as it came', async () => {
    const fake = await fakeOf('rn-wrapper');
    fake.typeText = async () => Promise.reject(new Error('adb: device offline'));
    await expect(fillField(fake, { id: 'lab.rn-wrapper.P' }, '1', { eyes: eyesOn(fake), ambiguous: 'refuse', timeoutMs: 2_000 })).rejects.toThrow(/^adb: device offline$/);
  });
  it('a stop that claims less than all of it names it too', () => {
    const slot = { node: { role: 'container', identifier: 'b.slot', rect: at([73, 2008, 291, 137]) }, as: 'wrapper' } as const;
    expect(describeScrollResult({ swipes: 0, visible: 0.8, clipped: ['bottom'], ownContent: [slot] } as unknown as ScrollUntilResult)).toMatch(/b\.slot .* lies on it, read as its own wrapper .*\. A rect assert/);
  });
  it('H as captured, its own colour seen running on: named all the same', async () => {
    const fake = await fakeOf('rn-wrapper');
    expect((await tapElement(fake, 'id:"lab.rn-wrapper.H"', { eyes: eyesOn(fake), ambiguous: 'refuse', timeoutMs: 2_000 })).liesOn).toContain('id:lab.rn-wrapper.H.slot (73,391 935x137) lies on it, read as its own wrapper');
  });
});

describe('O: the wrapper starts inside the header, so its own order tells it on top — refused, with the way to check', () => {
  const MAY_BE_WRAPPER = "(React Native may list an element's own wrapper beside it: compare the two in ui_snapshot)";
  it('the colour assert says it may be its own wrapper', async () => {
    const fake = await fakeOf('rn-wrapper');
    const r = await new Verifier(fake, { pollMs: 300 }).assert({ element: { id: 'lab.rn-wrapper.O' }, color: { expected: '#6D4C41' }, timeout: '1s' });
    expect(r.pass).toBe(false);
    expect(r.detail).toContain(`is drawn over the element (element 73,1529 935x121) ${MAY_BE_WRAPPER} — `);
  });
  it('a labelled layer that fills the screen is refused without it; a labelled panel at the header\'s corner keeps it', () => {
    const coversOf = (layer: Rect) => {
      const header = node({ role: 'button', identifier: 't', rect: at([0, 0, 1080, 160]) });
      const peer = node({ role: 'container', label: 'Loading', rect: layer });
      const t = node({ role: 'application', rect: PHONE, paddedTouchTargets: true, children: [node({ role: 'scrollable', rect: PHONE, readingOrder: true, children: [header, peer] })] });
      return drawOrder(t).exposure(header, PHONE).covers.map((c) => [c.node === peer, c.order.kind, c.mayBeWrapper]);
    };
    expect(coversOf(PHONE)).toEqual([[true, 'drawn', undefined]]);
    expect(coversOf(at([0, 0, 1080, 1998])), '90 % of the screen').toEqual([[true, 'drawn', undefined]]);
    expect(coversOf(at([0, 0, 1080, 1997]))).toEqual([[true, 'drawn', true]]);
  });
  it('and the row\'s link, no wrapper, is not said to be one', async () => {
    const fake = await fakeOf('rn-row');
    const r = await new Verifier(fake, { pollMs: 300 }).assert({ element: { id: 'lab.rn-row.K' }, color: { expected: '#C0CA33' }, timeout: '1s' });
    expect(r.pass).toBe(false);
    expect(r.detail).not.toContain(MAY_BE_WRAPPER);
  });
});
