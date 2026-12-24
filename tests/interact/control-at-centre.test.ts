import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { judgeTap, type Aim } from '../../src/interact/tap-judgement.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { screenOf } from '../../src/ui-tree/geometry.js';
import { tapPoint } from '../../src/ui-tree/selectors.js';
import { lookAt } from '../../src/ui-tree/look.js';
import { seenOrderOf } from '../../src/ui-tree/seen-order.js';
import { parseDump } from '../helpers/android-dumps.js';
import { androidTrees } from '../helpers/android-trees.js';
import { byId } from '../helpers/covers.js';
import { node } from '../helpers/fake.js';
import { iosTrees } from '../helpers/ios-trees.js';

/**
 * A tap on a target whose centre a control inside it holds goes to the centre, as before, and the reply names that
 * control (backlog A236, ADR 0015's amendment). The first dumps are SYNTHETIC: T `[100,400][900,800]`, its centre
 * (500,600). What each verb says of it: control-at-centre-said.test.ts.
 */
const CLICKABLE = 'class="android.view.ViewGroup" clickable="true"';
const BUTTON = 'class="android.widget.Button" clickable="true" text="Go"';
const ON_CENTRE = '[400,550][700,650]';
type Inner = readonly [bounds: string, attributes: string];
const BOX = { x: 0, y: 0, width: 1080, height: 2220 };

const view = ([bounds, attributes]: Inner, children = ''): string => `<node ${attributes} bounds="${bounds}">${children}</node>`;
const dump = (run: string): UiNode =>
  parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]"><node class="android.view.ViewGroup" resource-id="run" bounds="[0,200][1080,1200]">${run}</node></node></hierarchy>`);
const T: Inner = ['[100,400][900,800]', `${CLICKABLE} resource-id="T"`];
/** `inner` as T's children. */
const child = (...inner: Inner[]): UiNode => dump(view(T, inner.map((i) => view(i)).join('')));
/** `inner` as T's siblings, listed after it in a run marked in reading order. */
const beside = (...inner: Inner[]): UiNode => {
  const tree = dump([T, ...inner].map((i) => view(i)).join(''));
  expect(byId(tree, 'run').readingOrder).toBe(true);
  return tree;
};

const aimAt = async (tree: UiNode, target = byId(tree, 'T')): Promise<Aim> => {
  const look = lookAt(tree, { ofKeyboard: () => false, remedy: { dismissal: 'none' } } as never);
  return (await judgeTap({ viewport: async () => BOX }, { id: 'T' }, { node: target, look }, undefined)).aim();
};
const CENTRE = { x: 500, y: 600 };
/** What the tap says where T takes a tap itself: the control on top took it, or — `untold` — which of the two did is not told. */
const on = (named: string, untold = false): Aim => ({ point: CENTRE, landsOn: { said: `its centre (500,600) is on ${named} inside it${untold ? ', and either may have taken the tap' : ': the tap went to that'}`, targetTakesTap: true } });
/** T made a plain View, which takes no tap. */
const plain = (tree: UiNode): UiNode => {
  delete byId(tree, 'T').clickable;
  return tree;
};

describe('a control inside the target over its centre: tapped at the centre, the control named', () => {
  it.each([
    ['a clickable ViewGroup, its child', child([ON_CENTRE, `${CLICKABLE} resource-id="B"`]), 'other id:B (400,550 300x100)'],
    ['the same, listed beside it in a marked run', beside([ON_CENTRE, `${CLICKABLE} resource-id="B"`]), 'other id:B (400,550 300x100)'],
    ['a Button, its child', child([ON_CENTRE, BUTTON]), 'button "Go" (400,550 300x100)'],
    ['a Button deeper in it', dump(view(T, view(['[300,500][800,700]', 'class="android.view.ViewGroup"'], view([ON_CENTRE, BUTTON])))), 'button "Go" (400,550 300x100)'],
    ['of two nested ones, the inner', dump(view(T, view(['[300,500][800,700]', `${CLICKABLE} resource-id="B"`], view([ON_CENTRE, BUTTON])))), 'button "Go" (400,550 300x100)'],
    ['a frame two px less than the target\'s', child(['[100,400][900,798]', `${CLICKABLE} resource-id="B"`]), 'other id:B (100,400 800x398)'],
  ])('%s', async (_, tree, named) => {
    // In a run marked in reading order which of two siblings is on top is not told.
    expect(await aimAt(tree)).toEqual(on(named, byId(tree, 'run').readingOrder === true));
  });

  it('a clickable sibling in a run not marked: named, the order not taken for told (a run of Views may fail the sort check)', async () => {
    const tree = beside([ON_CENTRE, `${CLICKABLE} resource-id="B"`]);
    delete byId(tree, 'run').readingOrder;
    expect(await aimAt(tree)).toEqual(on('other id:B (400,550 300x100)', true));
    // T takes no tap: whichever is on top, B alone does.
    expect((await aimAt(plain(tree))).landsOn?.said).toBe('its centre (500,600) is on other id:B (400,550 300x100) inside it: the tap went to that');
  });

  // What fired there was measured on API 33 and 37 (docs/truth/live-records/android-measure/): the one on top, in all eight.
  it.each([
    // API 33: a run marked in reading order does not tell which of the two is on top.
    ['averi_lab-api33', { 'view.beside': ', and either may have taken the tap', 'view.beneath': ', and either may have taken the tap' }],
    // API 37: the dump names the drawing order (backlog A244).
    ['averi_lab37-api37', { 'view.beside': ': the tap went to that', 'view.beneath': undefined }],
  ])('the lab\'s nested cell, as captured on %s: the tap went to the control only where it did', async (device, views) => {
    const [, tree] = (await androidTrees()).find(([name]) => name === `android-${device}/views-nested.xml`)!;
    const said = async (tag: string) => (await aimAt(tree, byId(tree, `lab.views-nested.${tag}`))).landsOn?.said.replace(`its centre (540,${tapPoint(byId(tree, `lab.views-nested.${tag}`)).y}) is on `, '').replace(/^other "(\S+)\.over" \(.*\) inside it/, (all, on) => (on === tag ? '' : all));
    const rows = ['view.inside', 'view.beside', 'view.handler', 'view.beneath', 'compose.inside', 'compose.beside', 'compose.handler', 'compose.beneath'];
    expect(Object.fromEntries(await Promise.all(rows.map(async (row) => [row, await said(row)])))).toEqual({
      'view.inside': ': the tap went to that',
      ...views,
      'view.handler': undefined, // a view that takes touches with no clickable mark: the dump does not tell it
      'compose.inside': ': the tap went to that',
      'compose.beside': ', and either may have taken the tap',
      'compose.handler': undefined,
      'compose.beneath': undefined,
    });
    expect(byId(tree, 'lab.views-nested.compose.beneath.over')).toBeUndefined(); // Compose lists no node that others hide whole
  });

  it('a role alone is enough where the source gives no clickable flag', async () => {
    const tree = child([ON_CENTRE, BUTTON]);
    delete [...everyNode(tree)].find((n) => n.label === 'Go')!.clickable;
    expect(await aimAt(tree)).toEqual(on('button "Go" (400,550 300x100)', true));
  });

  it('a password field labelled by its own text: said by its length, never quoted', async () => {
    const { landsOn } = await aimAt(child([ON_CENTRE, 'class="android.widget.EditText" clickable="true" password="true" text="hunter2"']));
    expect(landsOn?.said).toContain('is on textfield <its text, 7 characters> (400,550 300x100) inside it');
    expect(landsOn?.said).not.toContain('hunter2');
  });

  it('a target that takes no tap of its own: the fact alone', async () => {
    const tree = plain(child([ON_CENTRE, BUTTON]));
    expect(await aimAt(tree)).toEqual({ point: CENTRE, landsOn: { said: 'its centre (500,600) is on button "Go" (400,550 300x100) inside it: the tap went to that' } });
    byId(tree, 'T').clickable = true;
    byId(tree, 'T').disabled = true;
    expect((await aimAt(tree)).landsOn).toEqual({ said: 'its centre (500,600) is on button "Go" (400,550 300x100) inside it: the tap went to that' });
  });

  it('the same on a source that does not tell which nodes take a click (WDA, idb): no word of where the tap went', async () => {
    const tree = plain(child([ON_CENTRE, BUTTON]));
    delete tree.paddedTouchTargets;
    for (const n of everyNode(tree)) delete n.clickable;
    expect((await aimAt(tree)).landsOn).toEqual({ said: 'its centre (500,600) is on button "Go" (400,550 300x100) inside it' });
  });

  describe('where the tap went is said only as far as the dump tells', () => {
    const control = view([ON_CENTRE, `${CLICKABLE} resource-id="B"`]);
    const overlay = ['[350,500][750,700]', CLICKABLE] as const;
    const ON_B = 'its centre (500,600) is on other id:B (400,550 300x100) inside it';
    const said = async (tree: UiNode) => (await aimAt(plain(tree))).landsOn?.said;

    it.each([
      ['an unnamed one', view(overlay) + control],
      ['a named one', view([overlay[0], `${CLICKABLE} resource-id="X"`]) + control],
      ['one in a plain View', view([overlay[0], 'class="android.view.ViewGroup"'], view(overlay)) + control],
      ['one beside the View that holds the control', view(overlay) + view(['[360,510][740,690]', 'class="android.view.ViewGroup"'], control)],
    ])('%s that takes a tap there, listed before the control in reading order, may be on top: not said', async (_, inner) => {
      const tree = dump(view(T, inner));
      expect(byId(tree, 'T').readingOrder).toBe(true);
      expect(await said(tree)).toBe(ON_B);
    });

    it('the same in draw order is beneath the control: said', async () => {
      const tree = dump(view(T, view(overlay) + control));
      for (const n of everyNode(tree)) delete n.readingOrder;
      expect(await said(tree)).toBe(`${ON_B}: the tap went to that`);
    });

    it.each([
      ['off the centre', view(['[120,420][300,500]', CLICKABLE]) + control],
      ['that takes no tap', view([overlay[0], 'class="android.view.ViewGroup"']) + control],
      ['round the control', view(overlay, control)],
    ])('one listed before it %s: said', async (_, inner) => {
      expect(await said(dump(view(T, inner)))).toBe(`${ON_B}: the tap went to that`);
    });

    it('one round the control whose own children are in reading order: said', async () => {
      const tree = dump(view(T, view([overlay[0], `${CLICKABLE} resource-id="X"`], view(['[360,510][390,540]', 'class="android.view.View"']) + control)));
      expect(byId(tree, 'X').readingOrder).toBe(true);
      expect(await said(tree)).toBe(`${ON_B}: the tap went to that`);
    });

    it('a Button the dump marks not clickable: not said', async () => {
      expect(await said(child([ON_CENTRE, 'class="android.widget.Button" clickable="false" text="Go"']))).toBe('its centre (500,600) is on button "Go" (400,550 300x100) inside it');
    });
  });

  it('a named row over its own unnamed CheckBox, which the dump marks not clickable: the row', async () => {
    const tree = dump(view(T, view([ON_CENTRE, `${CLICKABLE} resource-id="B"`], view(['[470,570][530,630]', 'class="android.widget.CheckBox" clickable="false"']))));
    expect(await aimAt(tree)).toEqual(on('container id:B (400,550 300x100)'));
  });

  it('a named Compose control over its own unnamed button, which the dump marks not clickable: the control', async () => {
    const tree = dump(view(T, view([ON_CENTRE, `${CLICKABLE} resource-id="B"`], view(['[400,560][700,640]', 'class="android.widget.Button"']))));
    expect(await aimAt(tree)).toEqual(on('container id:B (400,550 300x100)'));
  });
});

describe('silent, the tap at the centre as before', () => {
  it.each([
    ['a child of the target\'s frame', child([T[0], `${CLICKABLE} resource-id="B"`])],
    ['the same, a pixel less', child(['[100,400][900,799]', `${CLICKABLE} resource-id="B"`])],
    ['an unnamed Compose button', child([ON_CENTRE, 'class="android.widget.Button" clickable="true"'])],
    ['a text that takes no tap', child([ON_CENTRE, 'class="android.widget.TextView" text="Label"'])],
    ['a control off the centre', child(['[600,550][800,650]', BUTTON])],
    ['a control reaching out of the target', child(['[400,550][901,650]', BUTTON])],
    ['a clickable sibling off the centre', beside(['[600,550][800,650]', `${CLICKABLE} resource-id="B"`])],
    ['nothing in it', child()],
  ])('%s', async (_, tree) => {
    expect(await aimAt(tree)).toEqual({ point: CENTRE });
  });

  const named = view([ON_CENTRE, `${CLICKABLE} resource-id="B"`]);
  const unnamed = view(['[300,500][800,700]', CLICKABLE]);
  it.each([
    ['a disabled control', view([ON_CENTRE, `${CLICKABLE} enabled="false" resource-id="B"`])],
    ['a named one under a disabled one', named + view([ON_CENTRE, `${CLICKABLE} enabled="false" resource-id="C"`])],
    ['a named one under a later unnamed one', named + unnamed],
    ['a named one under an unnamed slider, which takes touches though marked not clickable', named + view([ON_CENTRE, 'class="android.widget.SeekBar" clickable="false"'])],
    ['a named one under a later unnamed one reaching out of the target', named + view(['[300,500][950,700]', CLICKABLE])],
    ['a named one round an unnamed Button marked clickable', view(['[300,500][800,700]', `${CLICKABLE} resource-id="B"`], view([ON_CENTRE, 'class="android.widget.Button" clickable="true"']))],
    ['a named one round an unnamed one', view(['[300,500][800,700]', `${CLICKABLE} resource-id="B"`], view([ON_CENTRE, CLICKABLE]))],
  ])('%s', async (_, inner) => {
    expect(await aimAt(dump(view(T, inner)))).toEqual({ point: CENTRE });
  });

  it('a named one round an unnamed button, on a source that does not tell which nodes take a click', async () => {
    const tree = dump(view(T, view(['[300,500][800,700]', BUTTON], view([ON_CENTRE, 'class="android.widget.Button"']))));
    delete tree.paddedTouchTargets;
    expect(await aimAt(tree)).toEqual({ point: CENTRE });
  });

  it('a child under an unnamed clickable sibling of the target', async () => {
    const tree = dump(view(T, named) + unnamed);
    expect(byId(tree, 'run').readingOrder).toBe(true);
    expect(await aimAt(tree)).toEqual({ point: CENTRE });
  });

  it('a control its source says is not shown (WDA); one shown beneath it is named', async () => {
    const tree = child([ON_CENTRE, `${CLICKABLE} resource-id="B"`], [ON_CENTRE, `${CLICKABLE} resource-id="C"`]);
    byId(tree, 'C').hidden = true;
    expect(await aimAt(tree)).toEqual(on('other id:B (400,550 300x100)'));
    byId(tree, 'B').hidden = true;
    expect(await aimAt(tree)).toEqual({ point: CENTRE });
  });

  // WDA lists a scroll view's content where it is laid out, past the scroll view's frame too.
  it.each([[true, 40], [false, 200]])('a row of a scroll view in the target, not drawn at the centre: %s', async (silent, height) => {
    const row = node({ role: 'button', label: 'Row', rect: { x: 60, y: 280, width: 200, height: 40 } });
    const list = node({ role: 'scrollable', rect: { x: 50, y: 200, width: 300, height }, children: [row] });
    const target = node({ role: 'container', identifier: 'T', rect: { x: 50, y: 200, width: 300, height: 200 }, children: [list] });
    const tree = node({ role: 'application', rect: { x: 0, y: 0, width: 402, height: 874 }, unclippedFrames: true, children: [target] });
    expect(await aimAt(tree)).toEqual({ point: { x: 200, y: 300 }, ...(!silent && { landsOn: { said: 'its centre (200,300) is on button "Row" (60,280 200x40) inside it' } }) });
  });

  it('a label over its field, listed beside it', async () => {
    const tree = dump([['[100,400][900,800]', 'class="android.widget.EditText" clickable="true" resource-id="T"'], [ON_CENTRE, 'class="android.widget.TextView" text="Name"']].map((i) => view(i as [string, string])).join(''));
    expect(drawOrder(tree).exposure(byId(tree, 'T'), BOX).centreExcused).toHaveLength(1);
    expect(await aimAt(tree)).toEqual({ point: CENTRE });
  });

  it.each([
    ['after it', (b: string, x: string) => b + x],
    ['before it, the run in reading order', (b: string, x: string) => x + b],
  ])('a control that something in the target covers at the centre, listed %s', async (_, list) => {
    const tree = dump(view(T, list(view([ON_CENTRE, `${CLICKABLE} resource-id="B"`]), view(['[350,540][690,640]', 'class="android.view.ViewGroup" content-desc="Panel"']))));
    expect(byId(tree, 'T').readingOrder).toBe(true);
    expect(await aimAt(tree)).toEqual({ point: CENTRE });
  });

  it('a sibling a screenshot saw beneath the target; one it could not tell is named', () => {
    const tree = beside([ON_CENTRE, `${CLICKABLE} resource-id="B"`]);
    const [t, b] = [byId(tree, 'T'), byId(tree, 'B')];
    const colours = { overlap: '#1', own: '#1', other: '#2' };
    const control = (seen: Parameters<typeof seenOrderOf>[1]) => drawOrder(tree, seenOrderOf(t, seen)).exposure(t, BOX).centreControl?.node;
    expect(control([{ peer: b, as: 'order', seen: 'over', ...colours }])).toBeUndefined();
    expect(control([{ peer: b, as: 'order', seen: 'untold', why: 'alike' }])).toBe(b);
  });

  it('a control in a plain View listed beside it, no sibling of the target', async () => {
    const tree = dump(view(T) + view(['[300,500][800,700]', 'class="android.view.ViewGroup"'], view([ON_CENTRE, `${CLICKABLE} resource-id="B"`])));
    byId(tree, 'run').children[1].readingOrder = true;
    expect(drawOrder(tree).exposure(byId(tree, 'T'), BOX).centreExcused).toContain(byId(tree, 'B'));
    expect(await aimAt(tree)).toEqual({ point: CENTRE });
  });

  it('a centre covered, or cut out of the judged box: no control at it', () => {
    const button = beside([ON_CENTRE, BUTTON]);
    expect(drawOrder(button).exposure(byId(button, 'T'), BOX).centreControl).toBeUndefined();
    const covered = dump(view(T, view([ON_CENTRE, `${CLICKABLE} resource-id="B"`])) + view(['[90,590][910,620]', BUTTON]));
    expect(drawOrder(covered).exposure(byId(covered, 'T'), BOX)).toMatchObject({ tapAt: { moved: true } });
    expect(drawOrder(covered).exposure(byId(covered, 'T'), BOX).centreControl).toBeUndefined();
    const cut = child([ON_CENTRE, `${CLICKABLE} resource-id="B"`]);
    expect(drawOrder(cut).exposure(byId(cut, 'T'), { ...BOX, height: 590 }).centreControl).toBeUndefined();
  });

  it('a Button listed beside it is a cover: the tap is moved off it, said as before', async () => {
    const aim = await aimAt(beside([ON_CENTRE, BUTTON]));
    expect(aim.landsOn).toBeUndefined();
    expect(aim.moved).toContain('is under button "Go" (400,550 300x100), drawn over it; tapped the uncovered part');
  });
});

describe('over the committed captures', () => {
  const fixtures = new URL('../fixtures/', import.meta.url);
  const read = (file: string): string => readFileSync(new URL(file, fixtures), 'utf8');
  /** Every tree in averi's own snapshots, whatever holds it. */
  const snapshots = (): [string, UiNode][] => {
    const treesIn = (v: unknown): UiNode[] =>
      typeof v !== 'object' || v === null ? [] : 'role' in v && 'rect' in v && 'children' in v ? [v as UiNode] : Object.values(v).flatMap(treesIn);
    return readdirSync(fixtures).filter((f) => f.includes('-ui-snapshot-') && f.endsWith('.json')).flatMap((f) => treesIn(JSON.parse(read(f))).map((t): [string, UiNode] => [f, t]));
  };
  const dumps = (): [string, UiNode][] => readdirSync(fixtures).filter((f) => f.endsWith('.xml')).map((f) => [f, parseDump(read(f))]);

  it('the bottom bar names its Search tab', async () => {
    const tree = parseDump(read('truth/android-averi_lab-api33/views-chrome-swap.xml'));
    const bar = [...everyNode(tree)].find((n) => n.identifier?.endsWith('bottom_navigation') === true)!;
    const { landsOn, moved } = await aimAt(tree, bar);
    expect(moved).toBeUndefined();
    expect(landsOn).toEqual({ said: 'its centre (540,2077) is on container "Search" (360,1934 360x220) inside it: the tap went to that' });
  });

  it('the IBAN row names its field', async () => {
    const tree = snapshots().find(([f, t]) => f === 'ios-ui-snapshot-swift-iban-error.json' && byId(t, 'swift_payment.form.iban_input') !== undefined)![1];
    const { landsOn, moved } = await aimAt(tree, byId(tree, 'swift_payment.form.iban_input'));
    expect(moved).toBeUndefined();
    expect(landsOn).toEqual({ said: expect.stringMatching(/ is on textfield id:TextFieldWithComponentStyle \(42,364 280x21\) inside it$/) as string });
  });

  // Frozen, so a widened rule shows here. Those not beneath their target are its siblings, all of them views-nested's.
  it('of every target with an id or a label, how many taps name a control', async () => {
    const trees = [...(await androidTrees()), ...(await iosTrees()), ...dumps(), ...snapshots()];
    let [named, beneath, targetTakesTap] = [0, 0, 0];
    for (const [, tree] of trees) {
      for (const n of everyNode(tree)) {
        if (n === tree || !(n.identifier || n.label) || !(n.rect.width > 0 && n.rect.height > 0)) continue;
        const aim = await aimAt(tree, n).catch(() => undefined);
        if (aim?.landsOn === undefined) continue;
        named += 1;
        if (aim.landsOn.targetTakesTap === true) targetTakesTap += 1;
        expect(aim.point).toEqual(tapPoint(n));
        const control = drawOrder(tree).exposure(n, screenOf(tree)).centreControl!.node;
        if ([...everyNode(n)].includes(control)) beneath += 1;
      }
    }
    expect({ trees: trees.length, named, beneath, targetTakesTap }).toEqual({ trees: 289, named: 76, beneath: 69, targetTakesTap: 9 });
  });
});
