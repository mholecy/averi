import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { describeScrollResult, scrollUntilVisible } from '../../src/interact/scroll.js';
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
    const shots = vi.spyOn(fake, 'screenshot');
    await expect(tapElement(fake, `id:"lab.rn-wrapper.${tag}"`, { eyes: eyesOn(fake), ambiguous: 'refuse', timeoutMs: 2_000 })).rejects.toThrow('see a screenshot');
    await expect(scrollUntilVisible(fake, `id:"lab.rn-wrapper.${tag}"`, { maxSwipes: 2, timeoutMs: 2_000, settleMs: 1, eyes: eyesOn(fake) })).rejects.toThrow(`lab.rn-wrapper.${tag}.cover`);
    // Held whole by its cover, it shows no band beside it for the eyes to know it by.
    expect(shots).not.toHaveBeenCalled();
  });

  it.each(['P', 'H', 'L', 'A', 'N', 'D', 'O', 'B'])('%s, in its own wrapper: tapped', async (tag) => {
    await expect(tap('rn-wrapper', tag)).resolves.toBeDefined();
  });

  it('O, its wrapper starting inside it and not visible: no cover, no screenshot', async () => {
    const t = await treeOf('rn-wrapper');
    expect(drawOrder(t).exposure(byId(t, 'lab.rn-wrapper.O'), IPHONE).covers).toEqual([]);
  });

  it('O\'s wrapper, asked for itself, lies under O, its own content: tapped, as without the flags', async () => {
    await expect(tap('rn-wrapper', 'O.slot')).resolves.toBeDefined();
  });

  it('a pair the eyes could never order asks nothing, nor does another beside it', async () => {
    const t = await treeOf('rn-wrapper');
    const target = byId(t, 'lab.rn-wrapper.K');
    const standing = sceneOf(t).standing(target, USABLE, { of: 'tap' });
    expect(standing.kind).toBe('covered');
    expect(pairQuestion(t, target, standing)).toBeUndefined();
    const run = [...everyNode(t)].find((n) => n.children.includes(target))!;
    run.children.splice(run.children.indexOf(target), 0, node({ role: 'container', identifier: 'badge', rect: { x: 180, y: 650, width: 60, height: 30 }, sourceVisible: true }));
    const two = sceneOf(t).standing(target, USABLE, { of: 'tap' });
    expect(two.facts.covers.map((c) => [c.node.identifier, c.order.kind])).toEqual([['lab.rn-wrapper.K.cover', 'untold'], ['badge', 'untold']]);
    expect(pairQuestion(t, target, two)).toBeUndefined();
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

  const scroll = async (tag: string) => {
    const fake = await fakeOf('rn-row');
    return scrollUntilVisible(fake, `id:"lab.rn-row.${tag}"`, { fully: true, maxSwipes: 2, timeoutMs: 2_000, settleMs: 1, eyes: eyesOn(fake) });
  };
  it.each([
    ['T', '292,218 67x44'],
    ['B', '292,304 67x32'],
    ['W', '112,386 67x44'],
    ['L', '292,470 67x44'],
  ])('%s: scroll_until with fully finds it whole, no swipe, the reply naming the link', async (tag, at) => {
    const said = describeScrollResult(await scroll(tag));
    expect(said).toContain('fully visible after 0 swipes');
    expect(said).toContain(`(${at}) lies on it, read as its own content`);
  });
  it.each([
    ['K', '39,638 144x44'],
    ['S', '119,722 68x44'],
  ])('%s, under a real cover: scroll_until with fully refuses, naming it', async (tag, at) => {
    await expect(scroll(tag)).rejects.toThrow(at);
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
// row, its link and its title are added in the test, at rn-row T's offsets; no capture shows the two cells in one run.
it('rn-banner with a row and its link added: each cover still covers', async () => {
  const raw = JSON.parse(await readFile(fileOf('rn-banner', 'wda.json'), 'utf8')) as { value?: object };
  type El = { rawIdentifier?: string | null; children?: El[] };
  const root = (raw.value ?? raw) as El;
  const runOf = (el: El): El | undefined => ((el.children ?? []).some((c) => c.rawIdentifier === 'lab.rn-banner.C') ? el : (el.children ?? []).map(runOf).find((e) => e !== undefined));
  const run = runOf(root)!;
  const other = (rect: object, more: object) => ({ type: 'Other', isEnabled: '1', isVisible: '1', isAccessible: '0', rect, children: [], ...more });
  const after = run.children!.findIndex((c) => c.rawIdentifier === 'lab.rn-banner.C.cover') + 1;
  run.children!.splice(after, 0, other({ x: 31, y: 624, width: 340, height: 32 }, { rawIdentifier: 'row' }), other({ x: 292, y: 618, width: 67, height: 44 }, { label: 'Clear', isAccessible: '1' }), other({ x: 43, y: 632, width: 8, height: 16 }, { type: 'StaticText', label: 'F' }));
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
// WDA's two flags of a target and what lies beside it, on made trees with the lab's frames: a target header in its slot's
// frame, or under its cover's. Each shape the captures leave with two explanations is judged as with no flag at all.
describe('WDA\'s flags of a target and of a frame beside it', () => {
  const TARGET = { x: 31, y: 652, width: 340, height: 44 };
  const BEYOND = { x: 31, y: 646, width: 340, height: 50 };
  const at = (r: Partial<UiNode['rect']>, of = TARGET) => ({ ...of, ...r });
  const box = (more: Partial<UiNode>): UiNode => node({ role: 'container', rect: BEYOND, sourceVisible: true, ...more });
  const HIDDEN: Partial<UiNode> = { sourceVisible: false, sourceAccessible: true };
  const FRAME = box({ identifier: 'f' });
  /** What `exposure` says of a target listed after `before` and before `after`, `root` past the list. */
  const seen = ({ target = HIDDEN, before = [FRAME], after = [], root = [], list = {} }: { target?: Partial<UiNode>; before?: UiNode[]; after?: UiNode[]; root?: UiNode[]; list?: Partial<UiNode> } = {}) => {
    const t = node({ role: 'container', identifier: 't', rect: TARGET, ...target });
    const run = node({ role: 'scrollable', rect: IPHONE, readingOrder: true, children: [...before, t, ...after], ...list });
    const x = drawOrder(node({ role: 'application', rect: IPHONE, unclippedFrames: true, children: [run, ...root] })).exposure(t, IPHONE);
    return { covers: x.covers.map((c) => `${c.node.identifier ?? c.node.role} ${c.order.kind}`), tapAt: x.tapAt, clearOf: x.aimedClearOf.length };
  };
  const covers = (c: Parameters<typeof seen>[0]) => seen(c).covers;

  it('a visible frame reaching beyond a hidden accessibility element: a cover whose order is not told, named or not, labelled or not', () => {
    expect(covers({})).toEqual(['f untold']);
    expect(covers({ before: [box({})] })).toEqual(['container untold']);
    expect(covers({ before: [box({ identifier: 'f', label: 'Notes' })] })).toEqual(['f untold']);
    expect(covers({ before: [box({ identifier: 'f', rect: IPHONE })] }), 'the size of the screen').toEqual(['f untold']);
  });
  it('either flag otherwise, or unsaid: its wrapper, no cover', () => {
    expect(covers({ target: { ...HIDDEN, sourceVisible: true } })).toEqual([]);
    expect(covers({ target: { ...HIDDEN, sourceVisible: undefined } })).toEqual([]);
    expect(covers({ target: { ...HIDDEN, sourceAccessible: false } }), 'a View whose content may be listed beside it').toEqual([]);
    expect(covers({ target: { ...HIDDEN, sourceAccessible: undefined } })).toEqual([]);
    expect(covers({ before: [box({ identifier: 'f', sourceVisible: false })] })).toEqual([]);
    expect(covers({ before: [box({ identifier: 'f', sourceVisible: undefined })] })).toEqual([]);
  });
  it('a frame of the target\'s own size, or that does not hold it whole, one with content, of another role, listed elsewhere, or in a run not in reading order: judged as before', () => {
    expect(covers({ before: [box({ rect: TARGET })] })).toEqual([]);
    expect(covers({ before: [box({ identifier: 'f', rect: at({ height: 46 }) })] }), 'the same to within 2 points of rounding').toEqual([]);
    expect(covers({ before: [box({ identifier: 'f', rect: at({ height: 47 }) })] }), '3 beyond').toEqual(['f untold']);
    expect(covers({ before: [], after: [box({ rect: at({ height: 49 }, BEYOND) })] })).toEqual([]);
    expect(covers({ before: [box({ identifier: 'f', children: [box({ rect: at({ width: 10, height: 4 }, BEYOND) })] })] })).toEqual([]);
    expect(covers({ before: [box({ role: 'image' })] })).toEqual([]);
    expect(covers({ before: [], after: [box({ role: 'cell', readingOrder: true, sourceVisible: false, children: [box({})] })] })).toEqual(['cell drawn']);
    expect(covers({ list: { readingOrder: undefined } })).toEqual([]);
    expect(covers({ before: [], after: [FRAME], list: { readingOrder: undefined } })).toEqual([]);
  });

  describe('something else that is shown over all of the target explains its flag: the frame may be its own wrapper', () => {
    it.each<[string, UiNode[]]>([
      ['a button', [box({ role: 'button', label: 'Pay', rect: TARGET })]],
      ['an image', [box({ role: 'image', rect: TARGET })]],
      ['an unnamed View', [box({ rect: TARGET })]],
      ['a View a point short', [box({ rect: at({ height: 43 }) })]],
      ['a View 2 points larger', [box({ rect: at({ y: 650, height: 46 }) })]],
      ['two that fill it together', [box({ role: 'button', label: 'A', rect: at({ width: 170 }) }), box({ role: 'button', label: 'B', rect: at({ x: 201, width: 170 }) })]],
    ])('%s listed after it', (_, after) => expect(covers({ after })).not.toContain('f untold'));
    it('one that leaves part of it uncovered, or is not shown, explains nothing', () => {
      expect(covers({ after: [box({ role: 'image', rect: at({ y: 655, height: 41 }) })] })).toContain('f untold');
      expect(covers({ after: [box({ role: 'image', rect: TARGET, sourceVisible: false })] })).toContain('f untold');
      expect(covers({ after: [box({ role: 'image', rect: TARGET, sourceVisible: undefined })] })).toContain('f untold');
    });
    it('the keyboard and its bar, past the list, over all of it; not over a part', () => {
      const bar = box({ role: 'image', identifier: 'bar', rect: { x: 0, y: 640, width: 402, height: 40 } });
      const keyboard = box({ role: 'keyboard', rect: { x: 0, y: 680, width: 402, height: 194 } });
      expect(covers({ root: [bar, keyboard] })).not.toContain('f untold');
      expect(covers({ root: [bar] })).toEqual(['f untold', 'bar drawn']);
      expect(covers({ root: [keyboard] })).toContain('f untold');
      expect(covers({ root: [box({ rect: IPHONE })] }), 'a frame there that draws nothing').toEqual(['f untold']);
      expect(covers({ root: [box({ role: 'image', rect: IPHONE, sourceVisible: false })] }), 'not shown itself').toContain('f untold');
    });
    it('its centre past the list\'s edge, or off the screen', () => {
      expect(covers({ list: { rect: { ...IPHONE, height: 673 } } })).toEqual([]);
      expect(covers({ list: { rect: { ...IPHONE, height: 676 } } })).toEqual(['f untold']);
      const down = { y: 860 };
      expect(covers({ target: { ...HIDDEN, rect: at(down) }, before: [box({ identifier: 'f', rect: at({ y: 854 }, BEYOND) })], list: { rect: { ...IPHONE, height: 2000 } } })).toEqual([]);
    });
  });

  it('a button past the list over the target\'s centre: the frame stays a cover, and no tap is moved under it', () => {
    const fab = box({ role: 'button', identifier: 'fab', rect: { x: 173, y: 646, width: 56, height: 56 } });
    expect(seen({ root: [fab] })).toEqual({ covers: ['f untold', 'fab drawn'], tapAt: undefined, clearOf: 0 });
    // Explained by the image that fills it, the frame is no cover, but the tap still keeps off it.
    const image = box({ role: 'image', rect: TARGET });
    expect(seen({ after: [image], root: [fab] })).toEqual({ covers: ['fab drawn'], tapAt: undefined, clearOf: 1 });
    expect(seen({ after: [image] }), 'no tap to move').toMatchObject({ covers: [], tapAt: { moved: false }, clearOf: 0 });
    // A target that is shown lies on its wrapper: the tap moves as with no flag.
    expect(seen({ target: { sourceVisible: true, sourceAccessible: true }, root: [fab] }).tapAt).toMatchObject({ moved: true });
  });

  describe('a frame that is not shown, whole inside a target that is', () => {
    const INSIDE = at({ y: 656, height: 40 });
    const SHOWN = { sourceVisible: true };
    const hidden = (more: Partial<UiNode> = {}) => box({ identifier: 'f', rect: INSIDE, sourceVisible: false, ...more });
    it('no cover; else it draws', () => {
      expect(covers({ target: SHOWN, before: [], after: [hidden()] })).toEqual([]);
      expect(covers({ target: SHOWN, before: [], after: [hidden({ sourceVisible: true })] })).toEqual(['f drawn']);
      expect(covers({ target: { sourceVisible: false }, before: [], after: [hidden()] })).toEqual(['f drawn']);
      expect(covers({ target: SHOWN, before: [], after: [hidden({ rect: at({ y: 656, height: 48 }) })] }), 'past the target').toEqual(['f untold']);
    });
    it('with a label of its own it is content, whatever covers it', () => {
      expect(covers({ target: SHOWN, before: [], after: [hidden({ label: 'Offline' })] })).toEqual(['f drawn']);
      expect(covers({ target: SHOWN, before: [], after: [hidden({ label: 'Offline' })], root: [box({ rect: INSIDE })] })).toEqual(['f drawn']);
    });
    it('with a value of its own (a gauge) it is content too', () => {
      expect(covers({ target: SHOWN, before: [], after: [hidden({ value: '50%' })] })).toEqual(['f drawn']);
    });
    it('hidden by what else is shown over all of it, to within 2 points of rounding: it may be a cover filled by its content', () => {
      // The fill as an image, which no frame of its size wraps.
      const by = (...fill: Partial<UiNode['rect']>[]) => covers({ target: SHOWN, before: [], after: [hidden(), ...fill.map((r) => box({ role: 'image', identifier: 'i', rect: at(r, INSIDE), sourceVisible: true }))] }).includes('f drawn');
      const wide = { x: 30, width: 342 };
      expect(by(wide)).toBe(true);
      expect(by({ ...wide, height: 38 }), '2 short').toBe(true);
      expect(by({ ...wide, height: 37 }), '3 short').toBe(false);
      expect(by({ x: 30, width: 339 }), '2 narrower').toBe(true);
      expect(by({ x: 30, width: 338 }), '3 narrower').toBe(false);
      expect(by({ x: 30, width: 171 }, { x: 202, width: 170 }), 'two halves a point apart').toBe(true);
      expect(covers({ target: SHOWN, before: [], after: [hidden(), box({ role: 'image', rect: at(wide, INSIDE), sourceVisible: false })] }), 'not shown').not.toContain('f drawn');
    });
  });
});
