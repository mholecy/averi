import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { everyNode, type Rect, type UiNode } from '../../src/adapters/types.js';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { mainScrollerOf } from '../../src/interact/scroll-read.js';
import { keyboardSideNodes } from '../../src/ui-tree/soft-keyboard.js';
import { sceneOf } from '../../src/ui-tree/standing.js';
import { parseDump } from '../helpers/android-dumps.js';
import { node } from '../helpers/fake.js';

/**
 * The screen's own scroll view a stroke for no known target goes over (interact/scroll-read.ts#mainScrollerOf,
 * `TreeFacts.mainScroller`, A178): the first of ui-tree/scroll-clips.ts#Clips.mainScrollViews' ranked candidates that
 * no presented screen covers — none under a typed presented layer — over the committed captures of each dialect.
 */

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const wda = (path: string): UiNode => parseWdaSource(read(path));
const IOS_TRUTH = '../fixtures/truth/ios-iphone17-ios27/';
const mainOf = (tree: UiNode): Rect | undefined => {
  const keys = keyboardSideNodes(tree);
  return mainScrollerOf(tree, sceneOf(tree), (n) => keys.has(n), 'vertical');
};
const r = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
/** `tree` with no node marked hidden (`UiNode.hidden`): a read in which WDA did not report the presenting list hidden. */
const unhidden = (n: UiNode): UiNode => {
  const { hidden: _hidden, ...rest } = n;
  return { ...rest, children: n.children.map(unhidden) };
};

describe('mainScrollerOf — WDA: the scroll view drawn largest that no presented screen covers (A178)', () => {
  it('scroll-bounded: `upper`, the larger drawn of its two lists', () => {
    expect(mainOf(wda('../fixtures/wda-capture-lab-scroll-bounded.json'))).toEqual(r(0, 110, 402, 220));
  });

  it('Account Detail: its transaction list, not the carousel above it', () => {
    expect(mainOf(wda('../fixtures/wda-capture-account-detail-bar-shown.json'))).toEqual(r(0, 180, 402, 694));
  });

  it('tabbar-floating: its list below the 200-pt header', () => {
    expect(mainOf(wda(`${IOS_TRUTH}tabbar-floating.wda.json`))).toEqual(r(0, 200, 402, 674));
  });

  it('form-picker\'s country sheet (a `screen` layer): the sheet\'s own list — and so too when WDA does not report the presenting list hidden: the sheet covers it (draw-order.ts#DrawOrder.presentedOver)', () => {
    const tree = wda(`${IOS_TRUTH}form-picker.wda.json`);
    expect(sceneOf(tree).order.presentation.topmost).toEqual({ kind: 'screen' });
    expect(mainOf(tree)).toEqual(r(0, 62, 402, 812));
    const shown = unhidden(tree);
    const scene = sceneOf(shown);
    const presenting = [...everyNode(shown)].find((n) => n.role === 'scrollable' && n.rect.y === 0 && n.rect.height === 874)!;
    // Ranked first, it is drawn the largest — and covered.
    const ranked = scene.clips.mainScrollViews(r(0, 0, 402, 874), () => false);
    expect(ranked.kind === 'drawn' && ranked.views[0]).toBe(presenting);
    expect(scene.order.presentedOver(presenting)).toBeDefined();
    expect(mainOf(shown)).toEqual(r(0, 62, 402, 812));
  });

  it('Contacts\' New Contact sheet: its form', () => {
    expect(mainOf(wda('../fixtures/wda-capture-contacts-new-contact.json'))).toEqual(r(0, 62, 402, 812));
  });

  it('a TYPED layer the source lists ALONE (its root marked: Presentation.alone) — none: its own list is not '
    + 'stroked either', () => {
    const row = node({ role: 'text', label: 'Row', rect: r(0, 500, 402, 44) });
    const list = node({ role: 'scrollable', rect: r(0, 500, 402, 300), children: [row] });
    const element = node({ role: 'other', presentationElement: true, label: 'Share', rect: r(0, 400, 402, 474),
      children: [list] });
    const sheet = node({ role: 'container', unclippedFrames: true, presentation: 'actionSheet', rect: r(0, 0, 402, 874),
      children: [element] });
    expect(sceneOf(sheet).order.presentation.alone?.kind).toBe('actionSheet');
    expect(mainOf(sheet)).toBeUndefined();
    // A `screen` layer listed alone (a sheet) holds its own list: that one.
    const screen = { ...sheet, presentation: 'screen' as const };
    expect(sceneOf(screen).order.presentation.alone?.kind).toBe('screen');
    expect(mainOf(screen)).toEqual(r(0, 500, 402, 300));
  });

  it('under a TYPED presented layer — an alert, an action sheet — none: the screen box, and the stroke guard\'s presented stop', () => {
    for (const path of ['../fixtures/wda-capture-contacts-open-in-alert.json', '../fixtures/wda-synthetic-alert-over-form.json', `${IOS_TRUTH}alert-dim.wda.json`, '../fixtures/wda-capture-contacts-discard-popover.json']) {
      const tree = wda(path);
      expect(sceneOf(tree).order.presentation.topmost?.kind, path).toMatch(/^(alert|actionSheet)$/);
      expect(mainOf(tree), path).toBeUndefined();
    }
  });
});

describe('mainScrollerOf — the other dialects', () => {
  it('Android: the largest clipping container, as before', () => {
    const tree = parseDump(read('../fixtures/truth/android-averi_lab-api33/tabbar-floating.xml'));
    expect(mainOf(tree)).toEqual(r(0, 550, 1080, 1670));
  });

  it('Android with nothing clipping: none, as before — the form\'s ScrollView, which uiautomator marks '
    + '`scrollable="false"`, is not the screen\'s own scroll view', () => {
    for (const name of ['form-prefilled.xml', 'form-shared-id.xml']) {
      const tree = parseDump(read(`../fixtures/truth/android-averi_lab-api33/${name}`));
      expect([...everyNode(tree)].some((n) => n.role === 'scrollable'), name).toBe(true);
      expect(mainOf(tree), name).toBeUndefined();
    }
  });

  it('a clipping one is taken as it is: no presented layer is asked of it', () => {
    const list = node({ role: 'container', clipsDescendants: true, rect: r(0, 300, 1080, 1700) });
    const alert = node({ role: 'container', label: 'Alert', presentation: 'alert', rect: r(100, 800, 880, 400), children: [node({ role: 'other', presentationElement: true, label: 'Alert', rect: r(100, 800, 880, 400) })] });
    const tree = node({ role: 'container', rect: r(0, 0, 1080, 2220), children: [list, alert] });
    expect(sceneOf(tree).order.presentation.topmost?.kind).toBe('alert');
    expect(mainOf(tree)).toEqual(r(0, 300, 1080, 1700));
  });

  it('idb\'s flat list: none — it lists no scroll view', () => {
    expect(mainOf(parseIdbDescribeAll(read(`${IOS_TRUTH}scroll-bounded.idb.json`)))).toBeUndefined();
  });
});
