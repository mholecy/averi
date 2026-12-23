import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UiNode } from '../../src/adapters/types.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { scrollUntilVisible } from '../../src/interact/scroll.js';
import { tapElement } from '../../src/interact/tap.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { pairQuestion } from '../../src/ui-tree/eyes.js';
import { seenOrderOf } from '../../src/ui-tree/seen-order.js';
import { sceneOf } from '../../src/ui-tree/standing.js';
import { Verifier } from '../../src/verify/assert.js';
import { eyesOn, judgeOrder } from '../../src/verify/eyes.js';
import { byId } from '../helpers/covers.js';
import { FakeAdapter, node } from '../helpers/fake.js';
import { usableOf } from '../helpers/pixels.js';
import { resetSleeps } from '../helpers/sleep-recorder.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

// WHAT REACT NATIVE MOUNTS BESIDE A `testID` VIEW, UNDER WebDriverAgent, on the pixels the owner's measure run took
// (iPhone 17 simulator, iOS 27.0; ADR 0015, 0019 and 0024, their amendments of 2026-12-23). rn-wrapper is the corpus'
// capture; rn-row is read from the measure record, docs/truth/live-records/ios-measure/a230: its P is blurred by the
// scroll edge, so that capture is no ground truth (index.txt there).
vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
beforeEach(() => {
  resetSleeps();
  useVirtualTime();
});
afterEach(() => {
  vi.useRealTimers();
});

type CellId = 'rn-wrapper' | 'rn-row' | 'rn-banner';
const CORPUS = '../fixtures/truth/ios-rn-iphone17-ios27/';
const DIRS: Record<CellId, string> = { 'rn-wrapper': CORPUS, 'rn-banner': CORPUS, 'rn-row': '../../docs/truth/live-records/ios-measure/a230/' };
const fileOf = (cell: CellId, ext: string): URL => new URL(`${DIRS[cell]}${cell}.${ext}`, import.meta.url);
const treeOf = async (cell: CellId): Promise<UiNode> => parseWdaSource(await readFile(fileOf(cell, 'wda.json'), 'utf8'));
const IPHONE = { x: 0, y: 0, width: 402, height: 874 };
const USABLE = usableOf(IPHONE);

const fakeOf = async (cell: CellId): Promise<FakeAdapter> => {
  const fake = new FakeAdapter({ s: await treeOf(cell) }, 's');
  fake.viewportSize = { width: IPHONE.width, height: IPHONE.height };
  fake.nextScreenshot = await readFile(fileOf(cell, 'png'));
  return fake;
};
const tap = async (cell: CellId, tag: string) => {
  const fake = await fakeOf(cell);
  return tapElement(fake, `id:"lab.${cell}.${tag}"`, { eyes: eyesOn(fake), ambiguous: 'refuse', timeoutMs: 2_000 });
};
const colour = async (cell: CellId, tag: string, expected: string) => new Verifier(await fakeOf(cell), { pollMs: 300 }).assert({ element: { id: `lab.${cell}.${tag}` }, color: { expected }, timeout: '1s' });

describe('rn-wrapper under WDA', () => {
  // `seen`: what the screenshot shows at the target, its cover's own colour.
  it.each([
    ['K', '#263238'],
    ['V', '#BFAEE0'],
    ['I', '#1F2933'],
  ])('%s, held whole by a visible cover and itself not visible: refused, tap, colour and scroll_until alike', async (tag, seen) => {
    await expect(tap('rn-wrapper', tag)).rejects.toThrow(`id:lab.rn-wrapper.${tag}.cover`);
    const r = await colour('rn-wrapper', tag, seen);
    expect(r.pass).toBe(false);
    expect(JSON.stringify(r)).toContain(`lab.rn-wrapper.${tag}.cover`);
    const fake = await fakeOf('rn-wrapper');
    await expect(scrollUntilVisible(fake, `id:"lab.rn-wrapper.${tag}"`, { maxSwipes: 2, timeoutMs: 2_000, settleMs: 1, eyes: eyesOn(fake) })).rejects.toThrow(`lab.rn-wrapper.${tag}.cover`);
  });

  it.each(['P', 'H', 'L', 'A', 'N', 'D', 'O', 'B'])('%s, in its own wrapper: tapped', async (tag) => {
    await expect(tap('rn-wrapper', tag)).resolves.toBeDefined();
  });

  it('O, its wrapper starting inside it and not visible: no cover, no screenshot', async () => {
    const t = await treeOf('rn-wrapper');
    expect(drawOrder(t).exposure(byId(t, 'lab.rn-wrapper.O'), IPHONE).covers).toEqual([]);
  });

  it('no pair asks whether the peer is the target\'s own wrapper: the flags tell it', async () => {
    const t = await treeOf('rn-wrapper');
    const target = byId(t, 'lab.rn-wrapper.K');
    const q = pairQuestion(t, target, sceneOf(t).standing(target, USABLE, { of: 'tap' }))!;
    if (q.asks !== 'order') throw new Error('K asks which is on top');
    expect(q.pairs.map((p) => [p.peer.identifier, p.wrapper])).toEqual([['lab.rn-wrapper.K.cover', undefined]]);
  });
});

describe('rn-row under WDA: a row and the link listed beside it', () => {
  it.each([
    ['T', '#FB8C00', '292,218 67x44'],
    ['B', '#3949AB', '292,304 67x32'],
    ['W', '#00897B', '112,386 67x44'],
    ['L', '#D81B60', '292,470 67x44'],
  ])('%s: its colour passes, the reply naming the link', async (tag, own, at) => {
    const r = await colour('rn-row', tag, own);
    expect(r.pass).toBe(true);
    expect(JSON.stringify(r)).toContain(`(${at}) lies on it, read as its own content`);
  });

  it('S, a real cover in the row\'s own colour: refused, told by what it shows past the row', async () => {
    const r = await colour('rn-row', 'S', '#5E35B1');
    expect(r.pass).toBe(false);
    expect(JSON.stringify(r)).toContain('119,722 68x44');
  });

  it('K, a cover over the row\'s centre: refused', async () => {
    await expect(tap('rn-row', 'K')).rejects.toThrow('39,638 144x44');
  });
});

// The run is a sort check: one row whose link starts a few points above it must not unmark the covers beside it. The
// row and the link are added in the test, at rn-row T's offsets; no capture shows the two cells in one run.
it('rn-banner with a row and its link added: each cover still covers', async () => {
  const raw = JSON.parse(await readFile(fileOf('rn-banner', 'wda.json'), 'utf8')) as { value?: object };
  type El = { rawIdentifier?: string | null; children?: El[] };
  const root = (raw.value ?? raw) as El;
  const runOf = (el: El): El | undefined => ((el.children ?? []).some((c) => c.rawIdentifier === 'lab.rn-banner.C') ? el : (el.children ?? []).map(runOf).find((e) => e !== undefined));
  const run = runOf(root)!;
  const other = (rect: object, more: object) => ({ type: 'Other', isEnabled: '1', isVisible: '1', isAccessible: '0', rect, children: [], ...more });
  const after = run.children!.findIndex((c) => c.rawIdentifier === 'lab.rn-banner.C.cover') + 1;
  run.children!.splice(after, 0, other({ x: 31, y: 624, width: 340, height: 32 }, { rawIdentifier: 'row' }), other({ x: 292, y: 618, width: 67, height: 44 }, { label: 'Clear' }));
  const t = parseWdaSource(JSON.stringify(raw));
  const png = PNG.sync.read(await readFile(fileOf('rn-banner', 'png')));
  for (const tag of ['T', 'U', 'C']) {
    const target = byId(t, `lab.rn-banner.${tag}`);
    const q = pairQuestion(t, target, sceneOf(t).standing(target, USABLE, { of: 'tap' }));
    expect(q?.pairs.map((p) => p.peer.identifier), tag).toEqual([`lab.rn-banner.${tag}.cover`]);
    const covers = drawOrder(t, seenOrderOf(target, judgeOrder(png, 3, q!))).exposure(target, IPHONE).covers;
    expect(covers.map((c) => c.order.kind), tag).toEqual(['seenOver']);
  }
});

// THE FLAGS' RULE, each condition from both sides, on trees built here.
describe('WDA\'s visibility between two siblings', () => {
  const HELD = { x: 31, y: 652, width: 340, height: 44 };
  const FRAME = { x: 31, y: 646, width: 340, height: 50 };
  const coversOf = (target: Partial<UiNode>, frame: Partial<UiNode>, { order = 'first', run = {} }: { order?: 'first' | 'last'; run?: Partial<UiNode> } = {}) => {
    const t = node({ role: 'container', identifier: 't', rect: HELD, ...target });
    const f = node({ role: 'container', identifier: 'f', rect: FRAME, ...frame });
    const tree = node({ role: 'application', rect: IPHONE, unclippedFrames: true, children: [node({ role: 'scrollable', rect: IPHONE, readingOrder: true, children: order === 'first' ? [f, t] : [t, f], ...run })] });
    return drawOrder(tree).exposure(t, IPHONE).covers.map((c) => c.order.kind);
  };
  const [SHOWN, NOT] = [{ sourceVisible: true }, { sourceVisible: false }];

  it('a visible frame over a target that is not: a cover whose order is not told, named or not, labelled or not', () => {
    expect(coversOf(NOT, SHOWN)).toEqual(['untold']);
    expect(coversOf(NOT, { ...SHOWN, identifier: undefined })).toEqual(['untold']);
    expect(coversOf(NOT, { ...SHOWN, label: 'Notes' })).toEqual(['untold']);
    expect(coversOf(NOT, { ...SHOWN, rect: HELD }), 'on the very same frame').toEqual(['untold']);
    expect(coversOf(NOT, { ...SHOWN, rect: HELD }, { order: 'last' }), 'on the very same frame, listed after').toEqual(['untold']);
    expect(coversOf(NOT, { ...SHOWN, rect: IPHONE }), 'the size of the screen').toEqual(['untold']);
  });
  it('the target visible, the frame not, or either unsaid: its wrapper, no cover', () => {
    expect(coversOf(SHOWN, SHOWN)).toEqual([]);
    expect(coversOf(NOT, NOT)).toEqual([]);
    expect(coversOf({}, SHOWN)).toEqual([]);
    expect(coversOf(NOT, {})).toEqual([]);
  });
  it('a frame with content of its own, or in a run not in reading order: judged as before', () => {
    expect(coversOf(NOT, { ...SHOWN, children: [node({ role: 'container', rect: { x: 31, y: 646, width: 10, height: 4 } })] })).toEqual([]);
    expect(coversOf(NOT, SHOWN, { run: { readingOrder: undefined } })).toEqual([]);
    expect(coversOf(NOT, SHOWN, { order: 'last', run: { readingOrder: undefined } })).toEqual([]);
  });
  it('a node of another role, a frame that does not hold the target whole, or one listed elsewhere: judged as before', () => {
    expect(coversOf(NOT, { ...SHOWN, role: 'image' })).toEqual([]);
    expect(coversOf(NOT, { ...SHOWN, identifier: undefined, rect: { ...FRAME, height: 49 } }, { order: 'last' })).toEqual([]);
    const t = node({ role: 'container', identifier: 't', rect: HELD, ...NOT });
    const inGroup = node({ role: 'cell', rect: FRAME, readingOrder: true, children: [node({ role: 'container', rect: FRAME, ...SHOWN })] });
    const tree = node({ role: 'application', rect: IPHONE, unclippedFrames: true, children: [node({ role: 'scrollable', rect: IPHONE, readingOrder: true, children: [t, inGroup] })] });
    expect(drawOrder(tree).exposure(t, IPHONE).covers.filter((c) => c.node !== inGroup)).toEqual([]);
  });
  // A header under something else is not under its own wrapper, which shows past it.
  describe('the target not visible for another reason: its wrapper is no cover', () => {
    const wrapped = (more: { root?: UiNode[]; list?: Partial<UiNode>; target?: Partial<UiNode>; dy?: number }) => {
      const down = (r: typeof HELD) => ({ ...r, y: r.y + (more.dy ?? 0) });
      const t = node({ role: 'container', identifier: 't', rect: down(HELD), ...NOT, ...more.target });
      const f = node({ role: 'container', identifier: 'f', rect: down(FRAME), ...SHOWN });
      const list = node({ role: 'scrollable', rect: IPHONE, readingOrder: true, children: [f, t], ...more.list });
      return drawOrder(node({ role: 'application', rect: IPHONE, unclippedFrames: true, children: [list, ...(more.root ?? [])] })).exposure(t, IPHONE).covers.map((c) => c.node.identifier);
    };
    const BAR = { x: 0, y: 660, width: 402, height: 214 };
    it('none: the frame', () => expect(wrapped({})).toEqual(['f']));
    it('the keyboard over its centre; not one below it', () => {
      expect(wrapped({ root: [node({ role: 'keyboard', rect: BAR })] })).toEqual([]);
      expect(wrapped({ root: [node({ role: 'keyboard', rect: { ...BAR, y: 675 } })] })).toEqual(['f']);
    });
    it('a node past the list drawn over its centre: that one alone; one that draws nothing, or lies elsewhere: the frame', () => {
      expect(wrapped({ root: [node({ role: 'image', identifier: 'bar', rect: BAR })] })).toEqual(['bar']);
      expect(wrapped({ root: [node({ role: 'container', rect: BAR })] })).toEqual(['f']);
      expect(wrapped({ root: [node({ role: 'image', identifier: 'bar', rect: { ...BAR, y: 720 } })] })).toEqual(['f']);
    });
    it('its centre past the list\'s edge, or off the screen', () => {
      expect(wrapped({ list: { rect: { ...IPHONE, height: 673 } } })).toEqual([]);
      expect(wrapped({ list: { rect: { ...IPHONE, height: 676 } } })).toEqual(['f']);
      expect(wrapped({ dy: 205, list: { rect: { ...IPHONE, height: 2000 } } })).toEqual([]);
    });
    it('a toolbar with nothing in it to show; not one with a title', () => {
      expect(wrapped({ target: { role: 'toolbar' } })).toEqual([]);
      expect(wrapped({ target: { role: 'toolbar', children: [node({ role: 'text', label: 'Edit', rect: { x: 40, y: 660, width: 40, height: 20 } })] } })).toEqual(['f']);
    });
  });
  const INSIDE = { x: 31, y: 656, width: 340, height: 40 };
  it('a frame that is not visible, whole inside a visible target: no cover, labelled or not; else it draws', () => {
    const last = { order: 'last' } as const;
    expect(coversOf(SHOWN, { ...NOT, rect: INSIDE }, last)).toEqual([]);
    expect(coversOf(SHOWN, { ...NOT, rect: INSIDE, label: 'Notes' }, last)).toEqual([]);
    expect(coversOf(SHOWN, { ...SHOWN, rect: INSIDE }, last)).toEqual(['drawn']);
    expect(coversOf(NOT, { ...NOT, rect: INSIDE }, last)).toEqual(['drawn']);
    expect(coversOf(SHOWN, { ...NOT, rect: { ...INSIDE, height: 48 } }, last), 'past the target').toEqual(['untold']);
  });
});
