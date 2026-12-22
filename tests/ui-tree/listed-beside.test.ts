import { describe, expect, it } from 'vitest';
import type { Rect, UiNode } from '../../src/adapters/types.js';
import type { Cover } from '../../src/ui-tree/cover.js';
import { linkOnRow, offsetWrapper, ownContent, ownWrapper } from '../../src/ui-tree/listed-beside.js';
import { node } from '../helpers/fake.js';

// The shapes alone (ui-tree/listed-beside.ts), each bound from both sides; what the pixels then say:
// tests/verify/eyes-listed-beside.test.ts.
const SCREEN: Rect = { x: 0, y: 0, width: 1080, height: 2220 };
const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const run = (children: UiNode[], over: Partial<UiNode> = {}, root: Partial<UiNode> = {}): UiNode =>
  node({ role: 'application', rect: SCREEN, children: [node({ role: 'scrollable', rect: SCREEN, readingOrder: true, children, ...over })], ...root });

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
    expect(asked(slot(HELD), {}, { flatList: true }), 'idb\'s flat list').toBe(false);
    const peer = slot(HELD);
    expect(ownWrapper(node({ role: 'application', rect: SCREEN, children: [peer, node({ role: 'container', rect: SCREEN, readingOrder: true, children: [target] })] }), target, peer)).toBeUndefined();
  });
  it('gives the rects of the others in the run, whose ink is not the target\'s', () => {
    const peer = slot(HELD);
    const text = node({ role: 'text', label: 'Saved', rect: rect(200, 440, 120, 40) });
    expect(ownWrapper(run([peer, target, text]), target, peer)).toEqual({ others: [text.rect] });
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
    expect(asked(link(), { root: { flatList: true } })).toBeUndefined();
  });
  it('a control, a picture, a row with children of its own: none', () => {
    expect(asked(link(LINK, { role: 'button' }))).toBeUndefined();
    expect(asked(link(LINK, { role: 'image' }))).toBeUndefined();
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
  });
  it('more than half of it over the row', () => {
    expect(asked(link(rect(800, 692, 175, 24)))).toBeUndefined();
    expect(asked(link(rect(800, 691, 175, 24)))).toBeDefined();
  });
  it('up to 6 dp past the row (18 px of a 1080 px screen), above and below', () => {
    expect(asked(link(rect(800, 598, 175, 106)))).toBeDefined();
    expect(asked(link(rect(800, 597, 175, 107)))).toBeUndefined();
    expect(asked(link(rect(800, 616, 175, 106)))).toBeDefined();
    expect(asked(link(rect(800, 616, 175, 107)))).toBeUndefined();
  });
  it('never over the row\'s centre, which a tap presses', () => {
    expect(asked(link(rect(542, 600, 175, 121)))).toBeDefined();
    expect(asked(link(rect(541, 600, 175, 121)))).toBeUndefined();
  });
});

describe('offsetWrapper: a bare named sibling on the target\'s own columns', () => {
  // rn-wrapper's O: the wrapper starts 11 px below the header's top.
  const target = node({ role: 'button', identifier: 'o', rect: rect(73, 1529, 935, 121) });
  const slot = (r: Rect, more: Partial<UiNode> = {}) => node({ role: 'container', identifier: 'o.slot', rect: r, ...more });
  const asked = (peer: UiNode, { ancestry = true, marked = true } = {}) => offsetWrapper(node({ role: 'scrollable', rect: SCREEN, ...(marked && { readingOrder: true as const }), children: [target, peer] }), ancestry, target, peer);
  const AT = rect(73, 1540, 935, 110);

  it('on its columns to within 2 units each side: it may be; 3 off: not', () => {
    expect(asked(slot(AT))).toBe(true);
    expect(asked(slot(rect(75, 1540, 931, 110)))).toBe(true);
    expect(asked(slot(rect(76, 1540, 932, 110))), 'the left').toBe(false);
    expect(asked(slot(rect(73, 1540, 932, 110))), 'the right').toBe(false);
  });
  it('unnamed, with content of its own, or in no nested run in reading order: not', () => {
    expect(asked(slot(AT, { identifier: undefined }))).toBe(false);
    expect(asked(slot(AT, { role: 'text' }))).toBe(false);
    expect(asked(slot(AT), { ancestry: false })).toBe(false);
    expect(asked(slot(AT), { marked: false })).toBe(false);
  });
});

describe('ownContent: what the sentences name of what was read as content', () => {
  it('a link and its text are one: the text; what was not cleared as a link is not named', () => {
    const text = node({ role: 'text', label: 'Clear', rect: rect(0, 0, 10, 10) });
    const l = node({ role: 'container', label: 'Clear', rect: rect(0, 0, 20, 20), children: [text] });
    const other = node({ role: 'text', label: 'Title', rect: rect(0, 0, 10, 10) });
    const clear = { seen: 'clear', overlap: '#FFFFFF', beside: '#FFFFFF' } as const;
    expect(ownContent([{ peer: l, ...clear, link: true }, { peer: text, ...clear, link: true }, { peer: other, ...clear }])).toEqual([text]);
    expect(ownContent([{ peer: l, ...clear, link: true }])).toEqual([l]);
    expect(ownContent([{ peer: l, seen: 'untold', why: 'x', link: true }])).toEqual([]);
  });
});
