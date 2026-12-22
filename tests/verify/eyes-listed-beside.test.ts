import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rect } from '../../src/adapters/types.js';
import { describeScrollResult, scrollUntilVisible } from '../../src/interact/scroll.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { pairQuestion, type PairQuestion } from '../../src/ui-tree/eyes.js';
import { rectCentre } from '../../src/ui-tree/geometry.js';
import { seenOrderOf, type OrderSeen } from '../../src/ui-tree/seen-order.js';
import { sceneOf } from '../../src/ui-tree/standing.js';
import { Verifier } from '../../src/verify/assert.js';
import { eyesOn, judgeOrder } from '../../src/verify/eyes.js';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { parseDump } from '../helpers/android-dumps.js';
import { byId, coverNodes } from '../helpers/covers.js';
import { NO_EYES } from '../helpers/eyes.js';
import { FakeAdapter } from '../helpers/fake.js';
import { usableOf } from '../helpers/pixels.js';
import { resetSleeps } from '../helpers/sleep-recorder.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

// WHAT REACT NATIVE MOUNTS BESIDE A `testID` VIEW, ON REAL PIXELS (ui-tree/listed-beside.ts; ADR 0015 and 0024, their
// A230 amendments): the lab's rn-wrapper and rn-row on averi_lab, API 33 — a target's own wrapper told under it, a
// row's own link told its content, and each cell's real covers (K, S) still covers.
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
  ])('%s, a pixel or two past its wrapper: the wrapper shows only the screen around it, the overlap the header — seen on top, tapped at its centre', async (tag, own) => {
    const { t, target, seen, told } = await looked('rn-wrapper', tag, 'tap');
    expect(seen).toEqual([{ peer: byId(t, `lab.rn-wrapper.${tag}.slot`), seen: 'over', overlap: own, own, other: '#FFFFFF' }]);
    expect(told.covers).toEqual([]);
    expect(told.tapAt).toEqual({ point: rectCentre(target.rect), moved: false });
  });

  it('K, an opaque cover at the same two frames: untold, still covered', async () => {
    const { t, seen, told } = await looked('rn-wrapper', 'K', 'tap');
    expect(seen).toEqual([{ peer: byId(t, 'lab.rn-wrapper.K.cover'), seen: 'untold', why: expect.any(String) }]);
    expect(told.tapAt).toBeUndefined();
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
    for (const s of seen) expect(s).toMatchObject({ seen: 'clear', overlap: own, beside: own, link: true });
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
    expect(describeScrollResult(await scroll(fake, 'lab.rn-wrapper.H'))).toBe('fully visible after 0 swipes');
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

describe('O: the wrapper starts inside the header, so its own order tells it on top — refused, with the way to check', () => {
  const MAY_BE_WRAPPER = "(React Native may list an element's own wrapper beside it: compare the two in ui_snapshot)";
  it('the colour assert says it may be its own wrapper', async () => {
    const fake = await fakeOf('rn-wrapper');
    const r = await new Verifier(fake, { pollMs: 300 }).assert({ element: { id: 'lab.rn-wrapper.O' }, color: { expected: '#6D4C41' }, timeout: '1s' });
    expect(r.pass).toBe(false);
    expect(r.detail).toContain(`is drawn over the element (element 73,1529 935x121) ${MAY_BE_WRAPPER} — `);
  });
  it('and the row\'s link, no wrapper, is not said to be one', async () => {
    const fake = await fakeOf('rn-row');
    const r = await new Verifier(fake, { pollMs: 300 }).assert({ element: { id: 'lab.rn-row.K' }, color: { expected: '#C0CA33' }, timeout: '1s' });
    expect(r.pass).toBe(false);
    expect(r.detail).not.toContain(MAY_BE_WRAPPER);
  });
});
