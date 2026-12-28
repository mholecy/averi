import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PNG } from 'pngjs';
import type { UiNode } from '../../src/adapters/types.js';
import { fillField } from '../../src/interact/fill.js';
import { describeScrollResult, scrollUntilVisible } from '../../src/interact/scroll.js';
import { tapElement } from '../../src/interact/tap.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { Verifier } from '../../src/verify/assert.js';
import { parseDump } from '../helpers/android-dumps.js';
import { byId, coverNodes } from '../helpers/covers.js';
import { DEV_OVERLAY, devBuildDump, dumpNode, FIELD, overlayLayer, OVERLAY_VIEW, TARGET } from '../helpers/dev-overlay.js';
import { FakeAdapter, FAST } from '../helpers/fake.js';
import { paint, type Rgb } from '../helpers/pixels.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
beforeEach(() => useVirtualTime());
afterEach(() => {
  vi.useRealTimers();
});

const PHONE = { x: 0, y: 0, width: 1080, height: 2220 };
const CENTRE = { x: 540, y: 666 };
const BLUE: Rgb = [30, 136, 229];
const WHITE: Rgb = [255, 255, 255];

const judged = (tree: UiNode, id = TARGET) => {
  const target = byId(tree, id);
  const order = drawOrder(tree);
  return { order, target, exposure: order.exposure(target, PHONE) };
};
const coversWith = (...layers: string[]) => judgedIn({ layers });
const judgedIn = (dump: Parameters<typeof devBuildDump>[0]) => {
  const { order, target, exposure } = judged(parseDump(devBuildDump(dump)));
  return { presented: order.presentedOver(target) !== undefined, tapped: exposure.tapAt !== undefined };
};
const REFUSED = { presented: true, tapped: false };
const CLEAR = { presented: false, tapped: true };

const phone = (...trees: string[]): FakeAdapter => {
  const fake = new FakeAdapter(Object.fromEntries(trees.map((xml, i) => [String(i), parseDump(xml)])), '0');
  fake.viewportSize = { width: 1080, height: 2220 };
  fake.nextScreenshot = PNG.sync.write(paint(PHONE, WHITE, [[{ x: 55, y: 600, width: 970, height: 132 }, BLUE]]));
  return fake;
};

describe('a React Native development build: its DebuggingOverlay, drawn last, is no presented screen', () => {
  it('covers nothing: the target shows whole, is tapped at its centre, and no surface lies over it at any point', () => {
    const { order, target, exposure } = judged(parseDump(devBuildDump()));
    expect(exposure).toMatchObject({ shows: 1, covers: [], tapAt: { point: CENTRE, moved: false } });
    expect(order.presentedOver(target)).toBeUndefined();
    expect(order.presentedAt(target, CENTRE)).toBeUndefined();
    expect(order.coversOf(target, target.rect)).toEqual([]);
    expect(coverNodes(order.paintsOver(target, PHONE))).toEqual([]);
  });

  it('nor where a warning toast is drawn after it', () => {
    const toast = dumpNode({ 'drawing-order': '3', bounds: '[27,2000][1053,2130]' }, dumpNode({ class: 'android.widget.TextView', text: 'Warning', bounds: '[60,2020][1000,2110]' }));
    expect(judged(parseDump(devBuildDump({ after: [toast] }))).exposure.tapAt).toEqual({ point: CENTRE, moved: false });
  });

  it('tap, fill, a colour and an OCR assert reach the target', async () => {
    const fake = phone(devBuildDump());
    await tapElement(fake, { id: TARGET }, FAST);
    expect(fake.tapPoints).toEqual([CENTRE]);
    expect(await new Verifier(fake, FAST).assert({ element: { id: TARGET }, color: { expected: '#1E88E5' } })).toMatchObject({ pass: true });
    const engine = { recognize: async (_png: Buffer, regions: { id: string }[]) => regions.map(({ id }) => ({ id, lines: [{ text: 'Continue', confidence: 1, x: 0, y: 0, w: 200, h: 30 }] })) };
    expect(await new Verifier(fake, { ...FAST, ocr: { engine } }).assert({ element: { id: TARGET }, ocr: { text: 'Continue' } })).toMatchObject({ pass: true });
    await fillField(fake, { id: FIELD }, 'abc', FAST);
    expect(fake.typed).toEqual(['abc']);
  });

  it('scroll_until stops on a target that shows, and strokes to one below the fold', async () => {
    const options = { ...FAST, maxSwipes: 4, timeoutMs: 5_000, settleMs: 1 };
    const there = phone(devBuildDump());
    expect(describeScrollResult(await scrollUntilVisible(there, `id:"${TARGET}"`, options))).toBe('fully visible after 0 swipes');
    const below = phone(devBuildDump({ targetY: 2300 }), devBuildDump());
    const swipe = below.swipe.bind(below);
    below.swipe = async (...stroke) => {
      await swipe(...stroke);
      below.current = '1';
    };
    expect(describeScrollResult(await scrollUntilVisible(below, `id:"${TARGET}"`, options))).toBe('fully visible after 1 swipe');
  });
});

describe('a later layer that is more than blank plain Views stays a presented screen', () => {
  it('the blank overlay itself, for comparison, is none, one wrapper down or two', () => {
    expect(coversWith(DEV_OVERLAY)).toEqual(CLEAR);
    expect(coversWith(overlayLayer(dumpNode({}, dumpNode(OVERLAY_VIEW))))).toEqual(CLEAR);
  });

  it.each([
    ['takes a tap', { clickable: 'true' }],
    ['takes a long press', { 'long-clickable': 'true' }],
    ['takes focus', { focusable: 'true' }],
    ['is disabled', { enabled: 'false' }],
    ['has a label', { 'content-desc': 'Dismiss' }],
    ['has a text', { text: 'Loading' }],
    ['has an id', { 'resource-id': 'lab.rn-dev.scrim' }],
    ['is a React Native View without a role, which may take touches the dump does not name', { class: 'android.view.ViewGroup' }],
    ['is a drawing surface', { class: 'android.view.SurfaceView' }],
    ['is an image', { class: 'android.widget.ImageView' }],
    ['is a spinner', { class: 'android.widget.ProgressBar' }],
  ])('its View %s', (_what, attributes) => {
    expect(coversWith(overlayLayer(dumpNode({ ...OVERLAY_VIEW, ...attributes }))).tapped).toBe(false);
  });

  const touched = [
    ['takes a tap', { clickable: 'true' }],
    ['takes a tap and is labelled', { clickable: 'true', 'content-desc': 'Dismiss' }],
    ['takes a tap and has an id', { clickable: 'true', 'resource-id': 'scrim' }],
    ['takes a tap and is disabled', { clickable: 'true', enabled: 'false' }],
    ['takes a long press', { 'long-clickable': 'true' }],
    ['takes focus', { focusable: 'true' }],
    ['is checkable', { checkable: 'true' }],
    ['is labelled', { 'content-desc': 'Dismiss' }],
    ['has an id', { 'resource-id': 'scrim' }],
    ['is disabled', { enabled: 'false' }],
    ['scrolls', { class: 'android.widget.ScrollView', scrollable: 'true' }],
  ] as const;

  it.each(touched)('the layer %s, though all it holds is blank', (_what, attributes) => {
    expect(coversWith(dumpNode({ 'drawing-order': '2', ...attributes }, dumpNode(OVERLAY_VIEW))).tapped).toBe(false);
  });

  it.each(touched)('a wrapper in it %s, though all that holds is blank', (_what, attributes) => {
    expect(coversWith(overlayLayer(dumpNode(attributes, dumpNode(OVERLAY_VIEW)))).tapped).toBe(false);
  });

  const scrim = dumpNode(OVERLAY_VIEW);
  const text = dumpNode({ class: 'android.widget.TextView', text: 'Forgot password?', bounds: '[100,1700][900,1800]' });
  const sheet = dumpNode({ 'drawing-order': '2', bounds: '[0,1600][1080,2220]' }, text);

  it('it holds a sheet beside the blank scrim, or in a wrapper of its own', () => {
    expect(coversWith(overlayLayer(scrim, sheet))).toEqual(REFUSED);
    expect(coversWith(overlayLayer(dumpNode({}, scrim), dumpNode({ 'drawing-order': '2' }, sheet)))).toEqual(REFUSED);
  });

  it('it holds a blank View a virtual node provider lists', () => {
    const provided = dumpNode({ class: 'android.view.View' }, dumpNode(OVERLAY_VIEW));
    expect(coversWith(overlayLayer(provided))).toEqual(REFUSED);
  });

  it('it is a Compose host with no semantics of its own: its View is listed with drawing order 0', () => {
    const compose = dumpNode({ class: 'androidx.compose.ui.platform.ComposeView', 'drawing-order': '2' }, dumpNode({ ...OVERLAY_VIEW, 'drawing-order': '0' }));
    expect(coversWith(compose)).toEqual(REFUSED);
  });

  it('the dump names no drawing order', () => {
    const { order, target } = judged(parseDump(devBuildDump({ layers: [], after: [DEV_OVERLAY] }).replaceAll(/ drawing-order="\d+"/g, '')));
    expect(order.presentedOver(target)).toBeDefined();
  });

  it('the dump names one drawing order twice, so which layer is on top is not told', () => {
    expect(judgedIn({ layers: [], after: [dumpNode({ 'drawing-order': '1' }, dumpNode(OVERLAY_VIEW))] })).toEqual(REFUSED);
  });

  it('the tree of a source that names no blank View', () => {
    const unmarked = (n: UiNode): UiNode => {
      const { blank: _, ...rest } = n;
      return { ...rest, children: n.children.map(unmarked) };
    };
    const { order, target } = judged(unmarked(parseDump(devBuildDump())));
    expect(order.presentedOver(target)).toBeDefined();
  });
});

describe('a sheet drawn as a later sibling of the wrapper of its dim', () => {
  const dim = (attributes = {}) => overlayLayer(dumpNode({ ...OVERLAY_VIEW, ...attributes }));
  const text = dumpNode({ class: 'android.widget.TextView', text: 'Forgot password?', bounds: '[100,1700][900,1800]' });
  const card = (order: string) => dumpNode({ 'drawing-order': order, bounds: '[0,1600][1080,2220]' }, text);
  const UNDER_THE_SHEET = 1700;

  describe.each([
    ['the sheet alone', card('3')],
    ['the sheet in a host of the screen\'s size', dumpNode({ 'drawing-order': '3' }, card('1'))],
  ])('%s', (_shape, sheet) => {
    it('a target under the sheet itself is refused', () => {
      expect(judgedIn({ layers: [dim()], after: [sheet], targetY: UNDER_THE_SHEET }).tapped).toBe(false);
    });

    it('a target above the sheet, under a dim that takes a tap, is refused', () => {
      expect(judgedIn({ layers: [dim({ clickable: 'true' })], after: [sheet] })).toEqual(REFUSED);
    });

    it('residual: under a blank dim it is tapped, though the dim may take touches through a listener the dump does not name', () => {
      expect(judgedIn({ layers: [dim()], after: [sheet] })).toEqual(CLEAR);
    });
  });
});
