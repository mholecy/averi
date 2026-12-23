import { describe, expect, it } from 'vitest';
import type { Rect, UiNode } from '../../src/adapters/types.js';
import type { Cover } from '../../src/ui-tree/cover.js';
import { linkOnRow, mayBeWrapper, ownContent, ownContentText, ownWrapper } from '../../src/ui-tree/listed-beside.js';
import { node } from '../helpers/fake.js';

// The shapes alone (ui-tree/listed-beside.ts), each bound from both sides; what the pixels then say:
// tests/verify/eyes-listed-beside.test.ts.
const SCREEN: Rect = { x: 0, y: 0, width: 1080, height: 2220 };
const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const run = (children: UiNode[], over: Partial<UiNode> = {}, root: Partial<UiNode> = {}): UiNode =>
  node({ role: 'application', rect: SCREEN, paddedTouchTargets: true, children: [node({ role: 'scrollable', rect: SCREEN, readingOrder: true, children, ...over })], ...root });

describe('ownWrapper: a bare sibling that holds the target, to within rounding', () => {
  const target = node({ role: 'button', identifier: 'h', rect: rect(73, 408, 935, 121) });
  const slot = (r: Rect, more: Partial<UiNode> = {}) => node({ role: 'container', identifier: 'h.slot', rect: r, ...more });
  const asked = (peer: UiNode, over: Partial<UiNode> = {}, root: Partial<UiNode> = {}) => ownWrapper(run([peer, target], over, root), target, peer) !== undefined;
  const HELD = rect(73, 391, 935, 137);

  it('1 and 2 units short of it: its wrapper; 3 short: none', () => {
    expect(asked(slot(HELD))).toBe(true);
    expect(asked(slot(rect(73, 391, 935, 136)))).toBe(true);
    expect(asked(slot(rect(73, 391, 935, 135)))).toBe(false);
    expect(asked(slot(rect(76, 391, 932, 137))), 'a side').toBe(false);
  });
  it('a label does not matter; a role that draws, a control, or content of its own does', () => {
    expect(asked(slot(HELD, { label: 'Notes' }))).toBe(true);
    expect(asked(slot(HELD, { role: 'image' }))).toBe(false);
    expect(asked(slot(HELD, { role: 'button' }))).toBe(false);
    expect(asked(slot(HELD, { children: [node({ role: 'text', rect: rect(80, 400, 50, 20) })] }))).toBe(false);
  });
  it('only in a nested run in reading order, and only of a sibling', () => {
    expect(asked(slot(HELD), { readingOrder: undefined })).toBe(false);
    expect(asked(slot(HELD), {}, { flatList: true, paddedTouchTargets: undefined }), 'idb\'s flat list').toBe(false);
    expect(asked(slot(HELD), {}, { unclippedFrames: true, paddedTouchTargets: undefined }), 'WDA: its visibility tells a wrapper (frame-shown.ts)').toBe(false);
    const peer = slot(HELD);
    expect(ownWrapper(node({ role: 'application', rect: SCREEN, paddedTouchTargets: true, children: [peer, node({ role: 'container', rect: SCREEN, readingOrder: true, children: [target] })] }), target, peer)).toBeUndefined();
  });
  it('in a run listed after another container', () => {
    const peer = slot(HELD);
    const t = run([peer, target]);
    t.children.unshift(node({ role: 'container', rect: rect(0, 0, 1080, 60), children: [node({ role: 'text', label: 'Reports', rect: rect(0, 0, 200, 60) })] }));
    expect(ownWrapper(t, target, peer)).toBeDefined();
  });
  it('gives the rects of the others in the run, whose ink is not the target\'s', () => {
    const peer = slot(HELD);
    const text = node({ role: 'text', label: 'Saved', rect: rect(200, 440, 120, 40) });
    expect(ownWrapper(run([peer, target, text]), target, peer)).toEqual({ others: [text.rect], texts: [] });
  });
  it('and those of the target\'s own listed texts, however deep; one with no words is none', () => {
    const peer = slot(HELD);
    const title = node({ role: 'text', label: 'Notes', rect: rect(90, 440, 300, 49) });
    const own = node({ role: 'button', rect: rect(73, 408, 935, 121), children: [node({ role: 'container', rect: rect(80, 420, 400, 90), children: [title, node({ role: 'text', label: ' ', rect: rect(500, 440, 9, 9) }), node({ role: 'text', rect: rect(520, 440, 9, 9) }), node({ role: 'image', label: 'Logo', rect: rect(400, 440, 40, 40) })] })] });
    expect(ownWrapper(run([peer, own]), own, peer)).toEqual({ others: [], texts: [title.rect] });
    const itself = node({ role: 'text', label: 'Notes', rect: rect(73, 408, 935, 121) });
    expect(ownWrapper(run([peer, itself]), itself, peer)?.texts, 'a text has none of its own').toEqual([]);
  });
});

describe('linkOnRow: a row\'s own link, listed after it', () => {
  // rn-row's T: the row 32 dp tall, a 44-dp link on it, 16 px past its top and 17 past its bottom.
  const ROW = rect(73, 616, 935, 88);
  const LINK = rect(800, 600, 175, 121);
  const row = (r = ROW, more: Partial<UiNode> = {}) => node({ role: 'container', identifier: 't', rect: r, ...more });
  const link = (r = LINK, more: Partial<UiNode> = {}) => node({ role: 'container', label: 'Clear', rect: r, ...more });
  const cover = (n: UiNode, more: Partial<Cover> = {}): Cover => ({ node: n, reach: n.rect, order: { kind: 'drawn' }, presented: false, ...more });
  const asked = (l: UiNode, { r = row(), of = l, more = {}, over = {}, root = {} }: { r?: UiNode; of?: UiNode; more?: Partial<Cover>; over?: Partial<UiNode>; root?: Partial<UiNode> } = {}) =>
    linkOnRow(run([r, l], over, root), r, cover(of, more), SCREEN);

  it('the link, and its own text through it', () => {
    const text = node({ role: 'text', label: 'Clear', rect: rect(800, 636, 175, 49) });
    const l = link(LINK, { children: [text] });
    expect(asked(l)).toBe(l);
    expect(asked(l, { of: text })).toBe(l);
    expect(asked(link(LINK, { role: 'text' }))).toBeDefined();
  });
  it('listed before the row, or in no nested run in reading order: none', () => {
    const [r, l] = [row(), link()];
    expect(linkOnRow(run([l, r]), r, cover(l), SCREEN)).toBeUndefined();
    expect(asked(link(), { over: { readingOrder: undefined } })).toBeUndefined();
    expect(asked(link(), { root: { flatList: true, paddedTouchTargets: undefined } })).toBeUndefined();
    expect(asked(link(), { root: { paddedTouchTargets: undefined } }), 'a tree no source marked').toBeUndefined();
  });
  it('under WDA too, which lists it so (rn-row T: 32 points tall, a 44-point link 6 past it each way)', () => {
    const [r, l] = [row(rect(31, 224, 340, 32)), link(rect(292, 218, 67, 44))];
    const wda = { rect: rect(0, 0, 402, 874), paddedTouchTargets: undefined, unclippedFrames: true } as const;
    expect(linkOnRow(run([r, l], {}, wda), r, cover(l), wda.rect)).toBe(l);
  });
  it('a control, a picture, a row with children of its own: none', () => {
    expect(asked(link(LINK, { role: 'button' }))).toBeUndefined();
    expect(asked(link(LINK, { role: 'image' }))).toBeUndefined();
    expect(asked(link(LINK, { role: 'text', children: [node({ role: 'image', rect: LINK })] })), 'a text with a picture in it').toBeUndefined();
    const picture = node({ role: 'image', rect: LINK });
    expect(asked(link(LINK, { children: [picture] }), { of: picture })).toBeUndefined();
    expect(asked(link(), { r: row(ROW, { children: [node({ role: 'text', rect: rect(80, 620, 40, 20) })] }) })).toBeUndefined();
  });
  it('an order that is not told, or a presented screen\'s surface: none', () => {
    expect(asked(link(), { more: { order: { kind: 'untold' } } })).toBeUndefined();
    expect(asked(link(), { more: { presented: true } })).toBeUndefined();
  });
  it('within the row\'s columns', () => {
    expect(asked(link(rect(833, 600, 175, 121)))).toBeDefined();
    expect(asked(link(rect(834, 600, 175, 121)))).toBeUndefined();
    expect(asked(link(rect(72, 600, 175, 121)))).toBeUndefined();
    expect(asked(link(rect(73, 600, 175, 121)))).toBeDefined();
  });
  it('up to 6 dp past the row (18 px of a 1080 px screen), above and below', () => {
    expect(asked(link(rect(800, 598, 175, 120)))).toBeDefined();
    expect(asked(link(rect(800, 597, 175, 120)))).toBeUndefined();
    expect(asked(link(rect(800, 602, 175, 120)))).toBeDefined();
    expect(asked(link(rect(800, 603, 175, 120)))).toBeUndefined();
  });
  it('and a sixth of its own height, where the screen is a tablet: 88 px of a 44-dp link, 14 px past', () => {
    const TABLET: Rect = { x: 0, y: 0, width: 1600, height: 2560 };
    const at = (y: number) => {
      const [r, l] = [row(), link(rect(800, y, 175, 88))];
      return linkOnRow(run([r, l]), r, cover(l), TABLET);
    };
    expect(at(602)).toBeDefined();
    expect(at(601)).toBeUndefined();
  });
  it('never over the row\'s centre, which a tap presses', () => {
    expect(asked(link(rect(542, 600, 175, 121)))).toBeDefined();
    expect(asked(link(rect(541, 600, 175, 121)))).toBeUndefined();
  });
});

describe('mayBeWrapper: a bare sibling that holds the target, or a named one on its own columns', () => {
  // rn-wrapper's O: the wrapper starts 11 px below the header's top.
  const target = node({ role: 'button', identifier: 'o', rect: rect(73, 1529, 935, 121) });
  const slot = (r: Rect, more: Partial<UiNode> = {}) => node({ role: 'container', identifier: 'o.slot', rect: r, ...more });
  const asked = (peer: UiNode, { beside = true, marked = true } = {}) => mayBeWrapper(node({ role: 'scrollable', rect: SCREEN, ...(marked && { readingOrder: true as const }), children: [target, peer] }), beside, target, peer, SCREEN.width * SCREEN.height);
  const AT = rect(73, 1540, 935, 110);

  it('on its columns to within 2 units each side: it may be; 3 off: not', () => {
    expect(asked(slot(AT))).toBe(true);
    expect(asked(slot(rect(75, 1540, 931, 110)))).toBe(true);
    expect(asked(slot(rect(76, 1540, 932, 110))), 'the left').toBe(false);
    expect(asked(slot(rect(73, 1540, 932, 110))), 'the right').toBe(false);
  });
  it('holding it to within 2 units, padded past its columns, named or not: it may be', () => {
    const padded = rect(40, 1500, 1000, 200);
    expect(asked(slot(padded))).toBe(true);
    expect(asked(slot(padded, { identifier: undefined, label: 'Notes' }))).toBe(true);
    expect(asked(slot(rect(40, 1531, 1000, 200), { identifier: undefined }))).toBe(true);
    expect(asked(slot(rect(40, 1532, 1000, 200), { identifier: undefined }))).toBe(false);
    expect(asked(slot(padded, { role: 'text' }))).toBe(false);
    expect(asked(slot(padded), { beside: false })).toBe(false);
  });
  it('unnamed and not holding it, with content of its own, or in no nested run in reading order: not', () => {
    expect(asked(slot(AT, { identifier: undefined }))).toBe(false);
    expect(asked(slot(AT, { role: 'text' }))).toBe(false);
    expect(asked(slot(AT), { beside: false })).toBe(false);
    expect(asked(slot(AT), { marked: false })).toBe(false);
  });
});

describe('ownContent: what the sentences name of what was read as content', () => {
  it('a link and its text are one: the text; what was not cleared as a link is not named', () => {
    const text = node({ role: 'text', label: 'Clear', rect: rect(0, 0, 10, 10) });
    const l = node({ role: 'container', label: 'Clear', rect: rect(0, 0, 20, 20), children: [text] });
    const other = node({ role: 'text', label: 'Title', rect: rect(0, 0, 10, 10) });
    const clear = { as: 'margin', seen: 'clear', overlap: '#FFFFFF', beside: '#FFFFFF' } as const;
    expect(ownContent([{ peer: l, ...clear, as: 'link' }, { peer: text, ...clear, as: 'link' }, { peer: other, ...clear }])).toEqual([{ node: text, as: 'link' }]);
    expect(ownContent([{ peer: l, ...clear, as: 'link' }])).toEqual([{ node: l, as: 'link' }]);
    expect(ownContent([{ peer: l, as: 'link', seen: 'untold', why: 'x' }])).toEqual([]);
  });
  it('a wrapper; a peer the target is simply drawn over is not named', () => {
    const w = node({ role: 'container', identifier: 'h.slot', rect: rect(0, 0, 10, 10) });
    const over = { peer: w, as: 'order', seen: 'over', overlap: '#141414', own: '#141414', other: '#FFFFFF' } as const;
    expect(ownContent([{ ...over, as: 'wrapper' }])).toEqual([{ node: w, as: 'wrapper' }]);
    expect(ownContent([over])).toEqual([]);
  });
});

it('ownContentText: the node, and what it was read as', () => {
  const n = node({ role: 'container', identifier: 'h.slot', rect: rect(73, 391, 935, 137) });
  expect(ownContentText({ node: n, as: 'wrapper' })).toBe("container id:h.slot (73,391 935x137) lies on it, read as its own wrapper (React Native lists a View's wrapper beside it)");
  expect(ownContentText({ node: n, as: 'link' })).toBe("container id:h.slot (73,391 935x137) lies on it, read as its own content (React Native lists a row's link beside the row)");
});
