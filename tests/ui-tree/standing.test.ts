import { readdir, readFile } from 'node:fs/promises';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { everyNode, type Rect, type UiNode } from '../../src/adapters/types.js';
import { farEdgeFrames, sceneOf, type PixelPurpose, type PixelStanding, type Purpose, type Standing, type TapStanding, type TouchPurpose } from '../../src/ui-tree/standing.js';
import type { Cover } from '../../src/ui-tree/cover.js';
import { drawnPart, toldFrame } from '../../src/ui-tree/scroll-clips.js';
import { keyboardPosition, type KeyboardLine } from '../../src/ui-tree/keyboard-position.js';
import { judgedScreen, type DeviceUsableScreen, type UsableScreen } from '../../src/ui-tree/usable-screen.js';
import { COMPOSE, parseDump } from '../helpers/android-dumps.js';
import { node } from '../helpers/fake.js';
import { stackedLayers } from '../helpers/stacked-layers.js';
import { colorSampleRect } from '../../src/verify/color-parity.js';
import { tapPoint } from '../../src/ui-tree/selectors.js';
import { seenOrderOf, type PairSeen } from '../../src/ui-tree/seen-order.js';
import { CLASSIC_VIEWS, SETTINGS_ROW_SLIVER } from '../helpers/synthetic-android-trees.js';

const box = (width: number, height: number) => ({ x: 0, y: 0, width, height });
const byId = (tree: UiNode, id: string): UiNode => {
  const found = [...everyNode(tree)].find((n) => n.identifier === id || n.label === id);
  if (found === undefined) throw new Error(`no ${id}`);
  return found;
};

const swiftIdb = async (): Promise<UiNode> => parseIdbDescribeAll(await readFile(new URL('../fixtures/idb-swift-form-continue.json', import.meta.url), 'utf8'));

const swiftIdbAt = async (y: number): Promise<UiNode> => {
  const tree = await swiftIdb();
  const row = byId(tree, 'swift_payment.form.priority_select');
  (row as { rect: Rect }).rect = { ...row.rect, y };
  return tree;
};

const swiftAndroid = (depth = 55, covered = false) => `<hierarchy rotation="0">
<node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
  <node class="android.widget.ScrollView" scrollable="true" resource-id="swift_payment.form" bounds="[0,242][1080,1978]">
    <node class="android.view.View" resource-id="swift_payment.form.details_toggle" bounds="[66,${1979 - depth}][1014,1979]">
      <node class="android.widget.TextView" text="Payment details" bounds="[66,${1991 - depth}][1014,1978]" />
    </node>
  </node>
  <node class="android.widget.Button" text="CONTINUE" resource-id="swift_payment.form.continue_button" bounds="[66,1979][1014,2111]" />${
    covered ? '\n  <node class="android.widget.Button" text="Help" resource-id="help" bounds="[400,1900][700,1978]" />' : ''
  }
</node>
</hierarchy>`;
const SWIFT_ANDROID = swiftAndroid();

const fixture = async (name: string): Promise<string> => readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const idbAt = async (name: string, ...path: string[]): Promise<UiNode> =>
  parseIdbDescribeAll(JSON.stringify(path.reduce<any>((j, k) => j[k], JSON.parse(await fixture(name)))));

const labFormKeyboardIdb = async (): Promise<UiNode> => parseIdbDescribeAll(await fixture('truth/ios-iphone17-ios27/form-keyboard.idb.json'));

type Bare = Omit<DeviceUsableScreen, 'oriented' | 'from'>;
const usable = (screen: Bare): DeviceUsableScreen => ({ ...screen, oriented: screen.box, from: 'device' });
const IPHONE = usable({ box: box(402, 874), boxes: [box(402, 874)], statusBand: 62 });
const PIXEL = usable({ box: box(1080, 2220), boxes: [box(1080, 2220)], statusBand: 66 });
const PLAIN = { of: 'stop' } as const;
const wda = (y: number): KeyboardLine => ({ y, witnessed: true });
const idb = (y: number): KeyboardLine => ({ y, witnessed: false });
const FULLY = { of: 'fully' } as const;

const said = (s: Standing | PixelStanding): unknown => {
  switch (s.kind) {
    case 'reachable':
      return { kind: s.kind, at: s.at, ...('moved' in s && s.moved !== undefined && { moved: { piece: s.moved.piece, cover: s.moved.cover.node.identifier ?? s.moved.cover.node.label, aboveKeyboard: s.moved.aboveKeyboard } }) };
    case 'offScreen': {
      const outside = s.scroller === undefined ? {} : { scroller: s.scroller.identifier };
      return 'box' in s ? { kind: s.kind, box: s.box, ...outside } : { kind: s.kind, at: s.at, visible: s.visible, ...outside };
    }
    case 'systemBar':
      return { kind: s.kind, at: s.at, bar: s.bar, ...('band' in s && { band: s.band }) };
    case 'clipped':
      return { kind: s.kind, edges: s.edges };
    case 'cut':
      if (!('cut' in s)) return { kind: s.kind, bar: s.bar, container: s.container };
      return { kind: s.kind, edge: s.cut.edge, depth: s.cut.depth, ...(s.cut.within !== undefined && { within: s.cut.within }), ...(s.cut.by !== undefined && { by: s.cut.by.identifier }) };
    case 'covered':
      return {
        kind: s.kind,
        cover: s.cover.node.identifier ?? s.cover.node.label,
        ...('largest' in s && s.largest !== undefined && { largest: s.largest }),
        ...('overRoot' in s && s.overRoot === true && { overRoot: true }),
      };
    case 'underKeyboard':
      return { kind: s.kind, top: s.line.y, witnessed: s.line.witnessed, ...('band' in s && { band: s.band }) };
  }
};

const pixelSaid = (s: PixelStanding): unknown => (s.kind === 'covered' ? { ...(said(s) as object), reach: s.cover.reach } : said(s));

describe('Scene.standing for scroll_until\'s stop — measured cases, fixture × purpose → kind', () => {
  it.each([
    ['idb SWIFT form, priority_select at rest under CONTINUE, plain', () => swiftIdb(), 'swift_payment.form.priority_select', IPHONE, PLAIN, { kind: 'covered', cover: 'swift_payment.form.continue_button' }],
    ['…fully: true', () => swiftIdb(), 'swift_payment.form.priority_select', IPHONE, FULLY, { kind: 'covered', cover: 'swift_payment.form.continue_button' }],
    ['…at 740, the centre clear of the bar, plain', () => swiftIdbAt(740), 'swift_payment.form.priority_select', IPHONE, PLAIN, { kind: 'reachable', at: { x: 201, y: 766 } }],
    ['…at 740, fully: true', () => swiftIdbAt(740), 'swift_payment.form.priority_select', IPHONE, FULLY, { kind: 'covered', cover: 'swift_payment.form.continue_button' }],
    ['…flung to -20, plain: the status band', () => swiftIdbAt(-20), 'swift_payment.form.priority_select', IPHONE, PLAIN, { kind: 'systemBar', at: { x: 201, y: 6 }, bar: { edge: 'top', bottom: 62 } }],
    ['…flung to -20, fully: true: a cut edge leads', () => swiftIdbAt(-20), 'swift_payment.form.priority_select', IPHONE, FULLY, { kind: 'clipped', edges: ['top'] }],
    ['…at 860, its centre below the screen, plain', () => swiftIdbAt(860), 'swift_payment.form.priority_select', IPHONE, PLAIN, { kind: 'offScreen', at: { x: 201, y: 886 }, visible: 14 / 52 }],
    ['Android SWIFT form, the toggle cut to 66,1924 948x55, plain: cut at the bottom', async () => parseDump(SWIFT_ANDROID), 'swift_payment.form.details_toggle', PIXEL, PLAIN, { kind: 'cut', edge: 'bottom', depth: 55 }],
    ['…fully: true: the flush probe is the stop\'s rule, not the cut', async () => parseDump(SWIFT_ANDROID), 'swift_payment.form.details_toggle', PIXEL, FULLY, { kind: 'reachable', at: { x: 540, y: 1952 } }],
    ['…the toggle 64 deep: a sliver', async () => parseDump(swiftAndroid(64)), 'swift_payment.form.details_toggle', PIXEL, PLAIN, { kind: 'cut', edge: 'bottom', depth: 64 }],
    ['…the toggle 65 deep: no sliver, a stop', async () => parseDump(swiftAndroid(65)), 'swift_payment.form.details_toggle', PIXEL, PLAIN, { kind: 'reachable', at: { x: 540, y: 1947 } }],
    ['…the toggle cut and a button over its centre, plain: cut, not covered', async () => parseDump(swiftAndroid(55, true)), 'swift_payment.form.details_toggle', PIXEL, PLAIN, { kind: 'cut', edge: 'bottom', depth: 55 }],
    ['…its leaf label 66,1936 948x42: the toggle\'s cut, inherited', async () => parseDump(SWIFT_ANDROID), 'Payment details', PIXEL, PLAIN, { kind: 'cut', edge: 'bottom', depth: 42, within: { x: 66, y: 1924, width: 948, height: 55 } }],
    ['Settings row cut at its list\'s top, plain', async () => parseDump(SETTINGS_ROW_SLIVER), 'apps_row', PIXEL, PLAIN, { kind: 'cut', edge: 'top', depth: 33 }],
    ['…the whole row below it, plain', async () => parseDump(SETTINGS_ROW_SLIVER), 'next_row', PIXEL, PLAIN, { kind: 'reachable', at: { x: 540, y: 440 } }],
    ['idb number pad: value_date_select under the lifted CONTINUE, plain', () => idbAt('idb-swift-form-number-pad.json', 'elements'), 'swift_payment.form.value_date_select', IPHONE, PLAIN, { kind: 'covered', cover: 'swift_payment.form.continue_button' }],
    ['idb scrolled under the top bar, position 2: Back, plain', () => idbAt('idb-swift-form-scrolled-under-top-bar.json', 'positions', 'pos2'), 'BackButton', IPHONE, PLAIN, { kind: 'reachable', at: { x: 44, y: 84 } }],
    ['…position 6: payee_country_select under CONTINUE, plain', () => idbAt('idb-swift-form-scrolled-under-top-bar.json', 'positions', 'pos6'), 'swift_payment.form.payee_country_select', IPHONE, PLAIN, { kind: 'covered', cover: 'swift_payment.form.continue_button' }],
    ['idb modal listed before content: the chooser\'s SWIFT row, plain: row_0 holds its centre, order untold', () => idbAt('idb-modal-listed-before-content.json', 'screens', 'chooser'), 'accounts.detail.payment_type_sheet.row_swift', IPHONE, PLAIN, { kind: 'covered', cover: 'transactions.list.row_0' }],
    ['…the value-date picker, plain', () => idbAt('idb-modal-listed-before-content.json', 'screens', 'valueDatePicker'), 'swift_payment.form.value_date_picker', IPHONE, PLAIN, { kind: 'reachable', at: { x: 205, y: 479 } }],
    ['Android Compose snapshot, logged out: LOGIN, plain', async () => ({ ...(JSON.parse(await fixture('android-ui-snapshot-compose.json')).screens.loggedOut as UiNode), paddedTouchTargets: true as const }), 'LOGIN', PIXEL, PLAIN, { kind: 'reachable', at: { x: 540, y: 1463 } }],
    ['idb lab form-keyboard: phone under the lifted Continue, plain', () => labFormKeyboardIdb(), 'lab.form-keyboard.phone', IPHONE, PLAIN, { kind: 'covered', cover: 'lab.form-keyboard.submit' }],
    ['…fully: true', () => labFormKeyboardIdb(), 'lab.form-keyboard.phone', IPHONE, FULLY, { kind: 'covered', cover: 'lab.form-keyboard.submit' }],
    ['WDA RN screen: placeholder_screen, plain', async () => parseWdaSource(await fixture('wda-source-rn-myport.json')), 'placeholder_screen', IPHONE, PLAIN, { kind: 'reachable', at: { x: 201, y: 495 } }],
  ] as const)('%s', async (_name, tree, id, screen, purpose, expected) => {
    const t = await tree();
    expect(said(sceneOf(t).standing(byId(t, id), screen, purpose))).toEqual(expected);
  });
});

const TAP = { of: 'tap' } as const;
const PIXEL_NAV = { ...PIXEL, navigationBand: 2154 };
const compose = async (name: string): Promise<UiNode> => ({ ...(JSON.parse(await fixture('android-ui-snapshot-compose.json')).screens[name] as UiNode), paddedTouchTargets: true as const });
const SETTINGS_FLUSH = `<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
  <node class="androidx.recyclerview.widget.RecyclerView" scrollable="true" resource-id="list" bounds="[0,596][1080,2154]">
    <node class="android.widget.LinearLayout" clickable="true" resource-id="row" bounds="[0,2072][1080,2154]"><node class="android.widget.TextView" resource-id="title" text="Sound &amp; vibration" bounds="[198,2105][626,2154]" /></node>
  </node></node></hierarchy>`;

describe('Scene.standing for the tap — measured cases, fixture × purpose → kind (one order with the stop: off screen, bands, cut, covered)', () => {
  it.each([
    ['idb SWIFT form, priority_select at rest under CONTINUE: covered, the strip above it too small', () => swiftIdb(), 'swift_payment.form.priority_select', IPHONE, { kind: 'covered', cover: 'swift_payment.form.continue_button', largest: { x: 24, y: 771, width: 354, height: 9 } }],
    ['…at 740, its centre clear: reachable at the centre', () => swiftIdbAt(740), 'swift_payment.form.priority_select', IPHONE, { kind: 'reachable', at: { x: 201, y: 766 } }],
    ['…flung to -20: under the status bar at (201,6)', () => swiftIdbAt(-20), 'swift_payment.form.priority_select', IPHONE, { kind: 'systemBar', at: { x: 201, y: 6 }, bar: { edge: 'top', bottom: 62 } }],
    ['…at 860: off the screen, 14 of its 52 on it', () => swiftIdbAt(860), 'swift_payment.form.priority_select', IPHONE, { kind: 'offScreen', at: { x: 201, y: 886 }, visible: 14 / 52 }],
    ['Android SWIFT form, the toggle cut to 66,1924 948x55: cut at the bottom', async () => parseDump(SWIFT_ANDROID), 'swift_payment.form.details_toggle', PIXEL, { kind: 'cut', edge: 'bottom', depth: 55 }],
    ['…the toggle cut and a button over its centre: cut, as for the stop', async () => parseDump(swiftAndroid(55, true)), 'swift_payment.form.details_toggle', PIXEL, { kind: 'cut', edge: 'bottom', depth: 55 }],
    ['…its leaf label: the toggle\'s cut, inherited', async () => parseDump(SWIFT_ANDROID), 'Payment details', PIXEL, { kind: 'cut', edge: 'bottom', depth: 42, within: { x: 66, y: 1924, width: 948, height: 55 } }],
    ['…the toggle 65 deep: reachable at its centre', async () => parseDump(swiftAndroid(65)), 'swift_payment.form.details_toggle', PIXEL, { kind: 'reachable', at: { x: 540, y: 1947 } }],
    ['idb scrolled under the top bar, position 2: Back, reachable', () => idbAt('idb-swift-form-scrolled-under-top-bar.json', 'positions', 'pos2'), 'BackButton', IPHONE, { kind: 'reachable', at: { x: 44, y: 84 } }],
    ['idb lab form-keyboard: phone under the lifted Continue: covered', () => labFormKeyboardIdb(), 'lab.form-keyboard.phone', IPHONE, { kind: 'covered', cover: 'lab.form-keyboard.submit' }],
    ['Android Compose snapshot, logged out: LOGIN, reachable', () => compose('loggedOut'), 'LOGIN', PIXEL, { kind: 'reachable', at: { x: 540, y: 1463 } }],
  ] as const)('%s', async (_name, tree, id, screen, expected) => {
    const t = await tree();
    expect(said(sceneOf(t).standing(byId(t, id), screen, TAP))).toEqual(expected);
  });

  describe('the move to an uncovered piece, above a keyboard line', () => {
    const row = () => {
      const r = node({ role: 'button', identifier: 'row', rect: { x: 0, y: 400, width: 402, height: 100 } });
      const t = node({ role: 'container', rect: box(402, 874), children: [r, node({ role: 'button', identifier: 'bar', rect: { x: 0, y: 440, width: 402, height: 20 } })] });
      return { t, r };
    };
    it('no keyboard: moved to the largest uncovered piece', () => {
      const { t, r } = row();
      expect(said(sceneOf(t).standing(r, IPHONE, TAP))).toEqual({ kind: 'reachable', at: { x: 201, y: 420 }, moved: { piece: { x: 0, y: 400, width: 402, height: 40 }, cover: 'bar', aboveKeyboard: false } });
    });
    it('a keyboard line at 430: the piece above it, 402x30', () => {
      const { t, r } = row();
      expect(said(sceneOf(t).standing(r, IPHONE, { ...TAP, keyboardTop: wda(430) }))).toEqual({ kind: 'reachable', at: { x: 201, y: 415 }, moved: { piece: { x: 0, y: 400, width: 402, height: 30 }, cover: 'bar', aboveKeyboard: true } });
    });
    it('a keyboard line at 420: what shows above it is under the minimum — covered, above the keyboard', () => {
      const { t, r } = row();
      const s = sceneOf(t).standing(r, IPHONE, { ...TAP, keyboardTop: wda(420) });
      expect(said(s)).toEqual({ kind: 'covered', cover: 'bar', largest: { x: 0, y: 400, width: 402, height: 20 } });
      expect(s.kind === 'covered' && s.aboveKeyboard).toBe(true);
    });
    it('a line at or below the box\'s bottom cuts nothing', () => {
      const { t, r } = row();
      expect(said(sceneOf(t).standing(r, IPHONE, { ...TAP, keyboardTop: wda(874) }))).toEqual(said(sceneOf(t).standing(r, IPHONE, TAP)));
    });
  });

  describe('the boxes judged in, and no screen at all', () => {
    const at = (x: number, y: number, root = box(402, 874)) => {
      const r = node({ role: 'button', identifier: 'row', rect: { x: x - 10, y: y - 10, width: 20, height: 20 } });
      return { t: node({ role: 'container', rect: root, children: [r] }), r };
    };
    const EITHER_WAY = usable({ box: box(402, 874), boxes: [box(402, 874), box(874, 402)], statusBand: 62 });
    it('the tap judges in ANY of the boxes — a point inside the turned box only is reachable; the stop judges the first box alone', () => {
      const { t, r } = at(600, 200);
      expect(said(sceneOf(t).standing(r, EITHER_WAY, TAP))).toEqual({ kind: 'reachable', at: { x: 600, y: 200 } });
      expect(said(sceneOf(t).standing(r, EITHER_WAY, PLAIN))).toMatchObject({ kind: 'offScreen' });
    });
    it('the stop, its centre in the status band of the first box, inside the turned one: under the status bar — the bands judged on the stop\'s box alone', () => {
      const { t, r } = at(201, 6);
      expect(said(sceneOf(t).standing(r, EITHER_WAY, PLAIN))).toEqual({ kind: 'systemBar', at: { x: 201, y: 6 }, bar: { edge: 'top', bottom: 62 } });
      expect(said(sceneOf(t).standing(r, EITHER_WAY, FULLY))).toEqual({ kind: 'clipped', edges: ['top'] });
    });
    describe('a centre in the first box\'s status band, clear of it in the turned one: the covers are judged where the centre is clear', () => {
      const covered = (y: number, height: number, screen: UsableScreen = EITHER_WAY) => {
        const go = node({ role: 'button', identifier: 'go', rect: { x: 50, y, width: 100, height } });
        const banner = node({ role: 'button', identifier: 'banner', rect: { x: 0, y: 0, width: 874, height: 200 } });
        const card = node({ role: 'text', label: 'Card', rect: { x: 800, y: 300, width: 400, height: 40 } });
        const window = node({ role: 'container', rect: box(874, 402), children: [go, banner, card] });
        return sceneOf(node({ role: 'container', rect: box(0, 0), children: [window] })).standing(go, screen, TAP);
      };
      it.each([[10, 40], [0, 30], [20, 80], [100, 40]])('at y %d, %d high, under a banner: covered, and what shows is counted there', (y, height) => {
        const s = covered(y, height);
        expect(said(s)).toMatchObject({ kind: 'covered', cover: 'banner' });
        expect(s.facts.visible).toBe(1);
        expect(s.facts.screen).toEqual(y === 100 ? { x: 0, y: 62, width: 402, height: 812 } : box(874, 402));
      });
      it('the turned box first, its own band sideways: judged in the box as built', () => {
        const turnedFirst = usable({ box: box(874, 402), boxes: [box(874, 402), box(402, 874)], sidewaysStatusBand: 40 });
        const s = covered(10, 40, turnedFirst);
        expect(said(s)).toMatchObject({ kind: 'covered', cover: 'banner' });
        expect(s.facts.screen).toEqual(box(402, 874));
      });
      it('in the band of both: under the status bar', () => {
        expect(said(covered(0, 30, { ...EITHER_WAY, sidewaysStatusBand: 40 }))).toMatchObject({ kind: 'systemBar' });
      });
    });
    it('off both: off the screen, with the most of it inside either box', () => {
      const { t, r } = at(900, 900);
      expect(said(sceneOf(t).standing(r, EITHER_WAY, TAP))).toEqual({ kind: 'offScreen', at: { x: 900, y: 900 }, visible: 0 });
    });
    it('no screen: judged in the tree\'s root rect — and a root of no area leaves every point on the screen (fail open)', () => {
      const off = at(201, 1000);
      expect(said(sceneOf(off.t).standing(off.r, undefined, TAP))).toEqual({ kind: 'offScreen', at: { x: 201, y: 1000 }, visible: 0 });
      const open = at(201, 1000, box(0, 0));
      expect(said(sceneOf(open.t).standing(open.r, undefined, TAP))).toEqual({ kind: 'reachable', at: { x: 201, y: 1000 } });
    });
  });
});

describe('Scene.standing — the Android navigation band: a centre in it is under the navigation bar, for the tap and both stops; for `fully: true`, any of it past the slack', () => {
  it.each([
    ['accountDetailTop row_4, tap', () => compose('accountDetailTop'), 'transactions.list.row_4', PIXEL_NAV, TAP, { kind: 'systemBar', at: { x: 540, y: 2186 }, bar: { edge: 'bottom', top: 2154 } }],
    ['…plain stop', () => compose('accountDetailTop'), 'transactions.list.row_4', PIXEL_NAV, PLAIN, { kind: 'systemBar', at: { x: 540, y: 2186 }, bar: { edge: 'bottom', top: 2154 } }],
    ['…fully: true', () => compose('accountDetailTop'), 'transactions.list.row_4', PIXEL_NAV, FULLY, { kind: 'systemBar', at: { x: 540, y: 2186 }, bar: { edge: 'bottom', top: 2154 } }],
    ['…with no navigation band read (an immersive app, a dump that does not say): tapped', () => compose('accountDetailTop'), 'transactions.list.row_4', PIXEL, TAP, { kind: 'reachable', at: { x: 540, y: 2186 } }],
    ['contactsCreateStaged "Add fields", tap: reachable', () => compose('contactsCreateStaged'), 'Add fields', PIXEL_NAV, TAP, { kind: 'reachable', at: { x: 288, y: 2130 } }],
    ['…plain stop: reachable', () => compose('contactsCreateStaged'), 'Add fields', PIXEL_NAV, PLAIN, { kind: 'reachable', at: { x: 288, y: 2130 } }],
    ['Settings title flush with the band, tap: reachable', async () => parseDump(SETTINGS_FLUSH), 'title', PIXEL_NAV, TAP, { kind: 'reachable', at: { x: 412, y: 2130 } }],
    ['accountDetail row_30 reaching 33 px into the band, fully: true: under the navigation bar, as a region', () => compose('accountDetail'), 'transactions.list.row_30', PIXEL_NAV, FULLY, { kind: 'systemBar', at: { x: 540, y: 2138 }, bar: { edge: 'bottom', top: 2154 }, band: { x: 0, y: 2154, width: 1080, height: 66 } }],
    ['…plain stop: reachable (its centre clear)', () => compose('accountDetail'), 'transactions.list.row_30', PIXEL_NAV, PLAIN, { kind: 'reachable', at: { x: 540, y: 2138 } }],
    ['…tap: reachable', () => compose('accountDetail'), 'transactions.list.row_30', PIXEL_NAV, TAP, { kind: 'reachable', at: { x: 540, y: 2138 } }],
    ['contactsSyncPromo "Close sheet" 0,0 1080x1087 (full-bleed), fully: true: reachable', () => compose('contactsSyncPromo'), 'Close sheet', PIXEL, FULLY, { kind: 'reachable', at: { x: 540, y: 544 } }],
    ['…plain stop: reachable', () => compose('contactsSyncPromo'), 'Close sheet', PIXEL, PLAIN, { kind: 'reachable', at: { x: 540, y: 544 } }],
  ] as const)('%s', async (_name, tree, id, screen, purpose, expected) => {
    const t = await tree();
    expect(said(sceneOf(t).standing(byId(t, id), screen, purpose))).toEqual(expected);
  });

  const tree = (y: number, root = box(1080, 2220)) => {
    const r = node({ role: 'button', identifier: 'row', rect: { x: 0, y: y - 10, width: root.width, height: 20 } });
    return { t: node({ role: 'container', rect: root, children: [r] }), r };
  };
  it('its edge: a centre at y 2153 is reachable, at 2154 under the bar — whatever the band\'s height (a three-button bar from 2088 too)', () => {
    const above = tree(2153);
    expect(said(sceneOf(above.t).standing(above.r, PIXEL_NAV, TAP))).toMatchObject({ kind: 'reachable' });
    const on = tree(2154);
    expect(said(sceneOf(on.t).standing(on.r, PIXEL_NAV, TAP))).toEqual({ kind: 'systemBar', at: { x: 540, y: 2154 }, bar: { edge: 'bottom', top: 2154 } });
    const buttons = tree(2100);
    expect(said(sceneOf(buttons.t).standing(buttons.r, { ...PIXEL, navigationBand: 2088 }, TAP))).toMatchObject({ kind: 'systemBar', bar: { edge: 'bottom', top: 2088 } });
  });
  it('the status bar before the navigation bar when a centre lies in both (a screen shorter than its two bands)', () => {
    const both = tree(100, box(100, 200));
    const tiny = usable({ box: box(100, 200), boxes: [box(100, 200)], statusBand: 120, navigationBand: 80 });
    expect(said(sceneOf(both.t).standing(both.r, tiny, TAP))).toMatchObject({ kind: 'systemBar', bar: { edge: 'top', bottom: 120 } });
  });
  it('a reading that leaves nothing above it is no band (fails open): at or above the box\'s top, or above the status band\'s bottom — nothing refused, nothing cut', () => {
    const row = tree(1000);
    for (const top of [0, -5]) expect(said(sceneOf(row.t).standing(row.r, { ...PIXEL, navigationBand: top }, TAP))).toEqual({ kind: 'reachable', at: { x: 540, y: 1000 } });
    expect(said(sceneOf(row.t).standing(row.r, { ...PIXEL, navigationBand: 50 }, TAP))).toEqual({ kind: 'reachable', at: { x: 540, y: 1000 } });
  });
  it('`fully: true` and the 2-unit slack (geometry.ts#PIXEL_OVERLAP_SLACK, the pixel assert\'s): a row 2 px into either band stops, 3 px does not — its centre clear either way', () => {
    const row = (y: number, height: number) => {
      const r = node({ role: 'button', identifier: 'row', rect: { x: 0, y, width: 1080, height } });
      return said(sceneOf(node({ role: 'container', rect: box(1080, 2220), children: [r] })).standing(r, PIXEL_NAV, FULLY));
    };
    expect(row(2056, 100)).toMatchObject({ kind: 'reachable' });
    expect(row(2057, 100)).toMatchObject({ kind: 'systemBar', bar: { edge: 'bottom', top: 2154 }, band: { x: 0, y: 2154, width: 1080, height: 66 } });
    expect(row(64, 100)).toMatchObject({ kind: 'reachable' });
    expect(row(63, 100)).toMatchObject({ kind: 'systemBar', bar: { edge: 'top', bottom: 66 }, band: { x: 0, y: 0, width: 1080, height: 66 } });
  });
  it('portrait only: on a landscape box a band read upright is not judged', () => {
    const turned = tree(1050, box(2220, 1080));
    const landscape = usable({ box: box(2220, 1080), boxes: [box(2220, 1080)], statusBand: 66, navigationBand: 1014 });
    expect(said(sceneOf(turned.t).standing(turned.r, landscape, TAP))).toMatchObject({ kind: 'reachable' });
  });
  it('a moved tap is never aimed into the band: the piece is chosen above it', () => {
    const r = node({ role: 'button', identifier: 'row', rect: { x: 0, y: 1900, width: 1080, height: 320 } });
    const t = node({ role: 'container', rect: box(1080, 2220), children: [r, node({ role: 'button', identifier: 'bar', rect: { x: 0, y: 1980, width: 1080, height: 150 } })] });
    expect(said(sceneOf(t).standing(r, PIXEL, TAP))).toMatchObject({ kind: 'reachable', at: { x: 540, y: 2175 }, moved: { piece: { x: 0, y: 2130, width: 1080, height: 90 } } });
    expect(said(sceneOf(t).standing(r, PIXEL_NAV, TAP))).toMatchObject({ kind: 'reachable', at: { x: 540, y: 1940 }, moved: { piece: { x: 0, y: 1900, width: 1080, height: 80 } } });
  });
});

const WHOLE = (r: Rect): Rect => r;
const OCR = (_n: UiNode, keyboardTop?: KeyboardLine): PixelPurpose => ({ of: 'pixel', reads: WHOLE, glyphs: true, ...(keyboardTop !== undefined && { keyboardTop }) });
const COLOUR = (_n: UiNode, keyboardTop?: KeyboardLine): PixelPurpose => ({ of: 'pixel', reads: colorSampleRect, glyphs: false, ...(keyboardTop !== undefined && { keyboardTop }) });
const PINNED_BOTTOM_BAR = `<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2154]">
  <node class="androidx.recyclerview.widget.RecyclerView" scrollable="true" resource-id="list" bounds="[0,66][1080,2000]"><node class="android.widget.TextView" resource-id="row" text="Row" bounds="[0,1900][1080,2000]" /></node>
  <node class="android.widget.LinearLayout" resource-id="bottom_bar" bounds="[0,2000][1080,2154]"><node class="android.widget.TextView" resource-id="bar_title" text="Pay" bounds="[400,2100][680,2154]" /></node>
</node></hierarchy>`;

describe('Scene.standing for the pixel assert — measured cases, fixture × reader → kind (its region, not its centre)', () => {
  it.each([
    ['idb SWIFT form, priority_select at rest under CONTINUE, colour', () => swiftIdb(), 'swift_payment.form.priority_select', IPHONE, COLOUR, { kind: 'covered', cover: 'swift_payment.form.continue_button', reach: { x: 24, y: 780, width: 354, height: 94 } }],
    ['…at 700, its sample (706–746) clear of the bar from 780: colour measures', () => swiftIdbAt(700), 'swift_payment.form.priority_select', IPHONE, COLOUR, { kind: 'reachable', at: { x: 201, y: 726 } }],
    ['…flung to -20: the status band over what it reads, the band\'s rect quoted', () => swiftIdbAt(-20), 'swift_payment.form.priority_select', IPHONE, OCR, { kind: 'systemBar', at: { x: 201, y: 6 }, bar: { edge: 'top', bottom: 62 }, band: { x: 0, y: 0, width: 402, height: 62 } }],
    ['idb number pad: the Application root, colour: content on its background', () => idbAt('idb-swift-form-number-pad.json', 'elements'), 'Skeleton Internal', IPHONE, COLOUR, { kind: 'covered', cover: 'TextFieldWithComponentStyle', reach: { x: 42, y: 425, width: 318, height: 20 }, overRoot: true }],
    ['idb number pad: value_date_select at rest (545), its bottom 8 pt into the band: under the keyboard', () => idbAt('idb-swift-form-number-pad.json', 'elements'), 'swift_payment.form.value_date_select', IPHONE, (n: UiNode) => OCR(n, idb(589)), { kind: 'underKeyboard', top: 589, witnessed: false, band: { x: 0, y: 589, width: 402, height: 285 } }],
    ['accountDetailTop row_4 66,2152 948x68, ocr: under the navigation bar', () => compose('accountDetailTop'), 'transactions.list.row_4', PIXEL_NAV, OCR, { kind: 'systemBar', at: { x: 540, y: 2186 }, bar: { edge: 'bottom', top: 2154 }, band: { x: 0, y: 2154, width: 1080, height: 66 } }],
    ['…colour too: its sample 2160–2212 lies in the band', () => compose('accountDetailTop'), 'transactions.list.row_4', PIXEL_NAV, COLOUR, { kind: 'systemBar', at: { x: 540, y: 2186 }, bar: { edge: 'bottom', top: 2154 }, band: { x: 0, y: 2154, width: 1080, height: 66 } }],
    ['…its text "Loan repayment" 254,2199 298x21 wholly in the band', () => compose('accountDetailTop'), 'Loan repayment@2199', PIXEL_NAV, OCR, { kind: 'systemBar', at: { x: 403, y: 2210 }, bar: { edge: 'bottom', top: 2154 }, band: { x: 0, y: 2154, width: 1080, height: 66 } }],
    ['…with no navigation band read (an immersive app): measured', () => compose('accountDetailTop'), 'transactions.list.row_4', PIXEL, OCR, { kind: 'reachable', at: { x: 540, y: 2186 } }],
    ['Settings title flush with the band in a list flush with it, ocr: cut at the navigation bar', async () => parseDump(SETTINGS_FLUSH), 'title', PIXEL_NAV, OCR, { kind: 'cut', bar: { edge: 'bottom', top: 2154 }, container: { x: 0, y: 596, width: 1080, height: 1558 } }],
    ['…colour: measured on what shows (D5)', async () => parseDump(SETTINGS_FLUSH), 'title', PIXEL_NAV, COLOUR, { kind: 'reachable', at: { x: 412, y: 2130 } }],
    ['…no navigation band (an immersive app): measured', async () => parseDump(SETTINGS_FLUSH), 'title', PIXEL, OCR, { kind: 'reachable', at: { x: 412, y: 2130 } }],
    ['contactsCreateStaged "Add fields", ocr: cut at the navigation bar', () => compose('contactsCreateStaged'), 'Add fields', PIXEL_NAV, OCR, { kind: 'cut', bar: { edge: 'bottom', top: 2154 }, container: { x: 0, y: 242, width: 1080, height: 1912 } }],
    ['a pinned bottom bar ending at the band, in no scroller, ocr: measured', async () => parseDump(PINNED_BOTTOM_BAR), 'bottom_bar', PIXEL_NAV, OCR, { kind: 'reachable', at: { x: 540, y: 2077 } }],
    ['…its title flush with it too: measured', async () => parseDump(PINNED_BOTTOM_BAR), 'bar_title', PIXEL_NAV, OCR, { kind: 'reachable', at: { x: 540, y: 2127 } }],
  ] as const)('%s', async (_name, tree, id, screen, purpose, expected) => {
    const t = await tree();
    const [label, y] = id.split('@');
    const n = y === undefined ? byId(t, id) : [...everyNode(t)].find((m) => m.label === label && m.rect.y === Number(y))!;
    expect(pixelSaid(sceneOf(t).standing(n, screen, purpose(n)))).toEqual(expected);
  });

  it('the 2-unit edge (geometry.ts#PIXEL_OVERLAP_SLACK) for the navigation band too: 2 px into it measured, 3 px under the bar', () => {
    const at = (bottom: number) => {
      const r = node({ role: 'text', identifier: 'r', rect: { x: 100, y: bottom - 50, width: 400, height: 50 } });
      return { t: node({ role: 'container', rect: box(1080, 2220), children: [r] }), r };
    };
    const two = at(2156);
    expect(said(sceneOf(two.t).standing(two.r, PIXEL_NAV, OCR(two.r)))).toMatchObject({ kind: 'reachable' });
    const three = at(2157);
    expect(said(sceneOf(three.t).standing(three.r, PIXEL_NAV, OCR(three.r)))).toMatchObject({ kind: 'systemBar', bar: { edge: 'bottom', top: 2154 } });
  });

  it('a navigation band reading that leaves nothing above it (its top above the status band\'s bottom) is no band, as for the tap: fails open', () => {
    const r = node({ role: 'text', identifier: 'r', rect: { x: 100, y: 1000, width: 400, height: 50 } });
    const t = node({ role: 'container', rect: box(1080, 2220), children: [r] });
    expect(said(sceneOf(t).standing(r, { ...PIXEL, navigationBand: 50 }, OCR(r)))).toMatchObject({ kind: 'reachable' });
  });

  it('idb\'s band meets the element at ANY overlap, no 2-unit edge (the keyboard\'s own rule): value_date_select 2 pt into it is under the keyboard; flush, measured', async () => {
    const t = await idbAt('idb-swift-form-number-pad.json', 'elements');
    const row = byId(t, 'swift_payment.form.value_date_select');
    (row as { rect: Rect }).rect = { ...row.rect, y: 539 };
    expect(said(sceneOf(t).standing(row, IPHONE, OCR(row, idb(589))))).toMatchObject({ kind: 'underKeyboard' });
    (row as { rect: Rect }).rect = { ...row.rect, y: 537 };
    expect(sceneOf(t).standing(row, IPHONE, OCR(row, idb(589))).kind).not.toBe('underKeyboard');
  });

  it('a colour assert whose RECT meets idb\'s band while its sample does not still fails closed under the keyboard: value_date_select at 539, its sample ending at 585', async () => {
    const t = await idbAt('idb-swift-form-number-pad.json', 'elements');
    const row = byId(t, 'swift_payment.form.value_date_select');
    (row as { rect: Rect }).rect = { ...row.rect, y: 539 };
    const purpose = COLOUR(row, idb(589));
    const sample = purpose.reads(row.rect, box(402, 874));
    expect(sample.y + sample.height).toBeLessThan(589);
    expect(said(sceneOf(t).standing(row, IPHONE, purpose))).toEqual({ kind: 'underKeyboard', top: 589, witnessed: false, band: { x: 0, y: 589, width: 402, height: 285 } });
  });

  it('portrait only (N-c): the Settings shape on a landscape box is measured', async () => {
    const t = parseDump(SETTINGS_FLUSH);
    const landscape = usable({ box: box(2400, 2200), boxes: [box(2400, 2200)], statusBand: 66, navigationBand: 2154 });
    expect(said(sceneOf(t).standing(byId(t, 'title'), landscape, OCR(byId(t, 'title'))))).toMatchObject({ kind: 'reachable' });
  });

  it('flush within a unit either way: the title ending at 2153 or 2155 is cut; at 2152, in a list ending at 2152, it is not (the list ends off the band)', () => {
    const shape = (titleBottom: number, listBottom: number) => {
      const title = node({ role: 'text', identifier: 'title', rect: { x: 198, y: titleBottom - 49, width: 428, height: 49 } });
      const list = node({ role: 'container', identifier: 'list', clipsDescendants: true, rect: { x: 0, y: 596, width: 1080, height: listBottom - 596 }, children: [title] });
      return { t: node({ role: 'container', rect: box(1080, 2220), children: [list] }), title };
    };
    for (const [titleBottom, listBottom, kind] of [[2153, 2154, 'cut'], [2155, 2154, 'cut'], [2154, 2155, 'cut'], [2152, 2154, 'reachable'], [2152, 2152, 'reachable']] as const) {
      const { t, title } = shape(titleBottom, listBottom);
      expect([titleBottom, listBottom, sceneOf(t).standing(title, PIXEL_NAV, OCR(title)).kind]).toEqual([titleBottom, listBottom, kind]);
    }
  });

  it('the order: idb\'s band before the status band (its remedy, hiding it, is no scroll), the status band before the navigation band, before any cover', async () => {
    const t = await idbAt('idb-swift-form-number-pad.json', 'elements');
    const root = byId(t, 'Skeleton Internal');
    expect(said(sceneOf(t).standing(root, IPHONE, OCR(root, idb(589))))).toMatchObject({ kind: 'underKeyboard' });
    expect(said(sceneOf(t).standing(root, IPHONE, OCR(root)))).toMatchObject({ kind: 'systemBar', bar: { edge: 'top' } });
    const tall = node({ role: 'container', identifier: 'tall', rect: { x: 0, y: 0, width: 1080, height: 2220 } });
    const over = node({ role: 'button', identifier: 'over', rect: { x: 0, y: 1000, width: 1080, height: 200 } });
    const android = node({ role: 'container', rect: box(1080, 2220), children: [tall, over] });
    expect(said(sceneOf(android).standing(tall, { ...PIXEL_NAV }, OCR(tall)))).toMatchObject({ kind: 'systemBar', bar: { edge: 'top' } });
    expect(said(sceneOf(android).standing(tall, usable({ box: box(1080, 2220), boxes: [box(1080, 2220)], navigationBand: 2154 }), OCR(tall)))).toMatchObject({ kind: 'systemBar', bar: { edge: 'bottom' } });
    expect(said(sceneOf(android).standing(tall, usable({ box: box(1080, 2220), boxes: [box(1080, 2220)] }), OCR(tall)))).toMatchObject({ kind: 'covered', cover: 'over' });
  });

  it('`covered.aboveKeyboard` is filled: false — the pixel judges no cover above a line, an element the band meets being under the keyboard first', async () => {
    const t = await swiftIdb();
    const s = sceneOf(t).standing(byId(t, 'swift_payment.form.priority_select'), IPHONE, COLOUR(byId(t, 'swift_payment.form.priority_select')));
    expect(s.kind === 'covered' && s.aboveKeyboard).toBe(false);
  });
});

describe('Scene.standing for the stop — its covers judged below the status band', () => {
  const tree = () => {
    const row = node({ role: 'button', identifier: 'row', rect: { x: 0, y: 60, width: 402, height: 100 } });
    const inBand = node({ role: 'image', identifier: 'in_band', rect: { x: 0, y: 0, width: 402, height: 62 } });
    return { t: node({ role: 'container', rect: box(402, 874), children: [row, inBand] }), row };
  };
  it('a node lying only in the band no longer blocks a `fully: true` stop, nor lowers what shows', () => {
    const { t, row } = tree();
    const s = sceneOf(t).standing(row, IPHONE, FULLY);
    expect(said(s)).toEqual({ kind: 'reachable', at: { x: 201, y: 110 } });
    expect([s.facts.covers, s.facts.shows]).toEqual([[], 1]);
  });
  it('a cover reaching into the band and below it is not dropped: what shows is exactly what it was — its part in the band still hidden', () => {
    const row = node({ role: 'button', identifier: 'row', rect: { x: 0, y: 60, width: 402, height: 100 } });
    const over = node({ role: 'image', identifier: 'over', rect: { x: 0, y: 30, width: 402, height: 50 } });
    const t = node({ role: 'container', rect: box(402, 874), children: [row, over] });
    const s = sceneOf(t).standing(row, IPHONE, FULLY);
    expect([said(s), s.facts.shows]).toEqual([{ kind: 'covered', cover: 'over' }, sceneOf(t).standing(row, usable({ box: box(402, 874), boxes: [box(402, 874)] }), FULLY).facts.shows]);
    expect(s.facts.shows).toBeCloseTo(0.8);
  });
  it('under a keyboard line high enough that the frame above it is landscape-shaped (402x300), the band is still cut — judged on the box\'s shape', () => {
    const { t, row } = tree();
    const s = sceneOf(t).standing(row, IPHONE, { ...FULLY, keyboardTop: wda(300) });
    expect(s.facts.screen).toEqual({ x: 0, y: 0, width: 402, height: 300 });
    expect(said(s)).toEqual({ kind: 'reachable', at: { x: 201, y: 110 } });
  });
  it('with no band read, a node in the band covers the row', () => {
    const { t, row } = tree();
    const s = sceneOf(t).standing(row, usable({ box: box(402, 874), boxes: [box(402, 874)] }), FULLY);
    expect(said(s)).toEqual({ kind: 'covered', cover: 'in_band' });
    expect(s.facts.shows).toBeCloseTo(0.98);
  });
});

/**
 * The lab's carousel-in-list dump with its C moved to x 586: uiautomator cuts its bounds at the screen's edge, not the
 * carousel's.
 */
describe('Scene.standing — a side uiautomator cut at the screen\'s edge (D17): `unknownPast`, its visible fraction an upper bound', () => {
  const carousel = async (cRect: Rect): Promise<{ t: UiNode; c: UiNode }> => {
    const t = parseDump(await readFile(new URL('../fixtures/truth/android-averi_lab-api33/carousel-in-list.xml', import.meta.url), 'utf8'));
    const c = byId(t, 'lab.carousel-in-list.C');
    (c as { rect: Rect }).rect = cRect;
    return { t, c };
  };

  it("C moved to `[586,380][1080,614]`: its right side unknown, 428 of its 494 listed px drawn in the carousel — at most that share", async () => {
    const { t, c } = await carousel({ x: 586, y: 380, width: 494, height: 234 });
    const s = sceneOf(t).standing(c, PIXEL, PLAIN);
    expect(s.facts.unknownPast).toEqual(['right']);
    expect(s.facts.visible).toBeCloseTo(428 / 494);
    expect(s.facts.clipped).toEqual(['right']);
  });

  it('C whole inside the carousel: none', async () => {
    const { t, c } = await carousel({ x: 66, y: 380, width: 948, height: 234 });
    expect(sceneOf(t).standing(c, PIXEL, PLAIN).facts.unknownPast).toBeUndefined();
  });
});

const everyFixture = async (): Promise<[string, UiNode, 'ios' | 'android'][]> => {
  const trees: [string, UiNode, 'ios' | 'android'][] = [];
  for (const f of (await readdir(new URL('../fixtures/', import.meta.url))).filter((f) => f.startsWith('wda-source')).sort()) trees.push([f, parseWdaSource(await fixture(f)), 'ios']);
  trees.push(['idb continue', await swiftIdb(), 'ios'], ['idb number pad', await idbAt('idb-swift-form-number-pad.json', 'elements'), 'ios']);
  for (const k of Object.keys(JSON.parse(await fixture('idb-modal-listed-before-content.json')).screens)) trees.push([`idb modal ${k}`, await idbAt('idb-modal-listed-before-content.json', 'screens', k), 'ios']);
  for (const k of Object.keys(JSON.parse(await fixture('idb-swift-form-scrolled-under-top-bar.json')).positions)) trees.push([`idb top bar ${k}`, await idbAt('idb-swift-form-scrolled-under-top-bar.json', 'positions', k), 'ios']);
  for (const k of Object.keys(JSON.parse(await fixture('android-ui-snapshot-compose.json')).screens)) trees.push([`compose ${k}`, await compose(k), 'android']);
  for (const [k, xml] of Object.entries({ ...COMPOSE, ...CLASSIC_VIEWS, SETTINGS_ROW_SLIVER, SWIFT_ANDROID, SETTINGS_FLUSH, SWIFT_ANDROID_COVERED: swiftAndroid(55, true) })) trees.push([`uiautomator ${k}`, parseDump(xml), 'android']);
  return trees;
};

describe('parity — `scroll_until X` then `tap X`: a plain stop that is reachable is a tap at the same centre, unmoved', () => {
  it('every node of every fixture, on the screen with no band, the status band, and the status band with a navigation band (2154 gesture, 2088 three buttons) — one box, and either way up (a turn suggested, not witnessed)', async () => {
    let judged = 0;
    let reachable = 0;
    const broken: string[] = [];
    for (const [name, tree, os] of await everyFixture()) {
      const box: Rect = os === 'ios' ? { x: 0, y: 0, width: 402, height: 874 } : { x: 0, y: 0, width: 1080, height: 2220 };
      const status = os === 'ios' ? 62 : 66;
      const bands = [{}, { statusBand: status }, ...(os === 'android' ? [{ statusBand: status, navigationBand: 2154 }, { statusBand: status, navigationBand: 2088 }] : [])];
      const scene = sceneOf(tree);
      const turned: Rect = { x: 0, y: 0, width: box.height, height: box.width };
      for (const band of bands) for (const boxes of [[box], [box, turned]]) {
        const screen = usable({ box, boxes, ...band });
        for (const n of everyNode(tree)) {
          if (n === tree) continue;
          judged++;
          const stop = scene.standing(n, screen, PLAIN);
          if (stop.kind !== 'reachable') continue;
          reachable++;
          const tap = scene.standing(n, screen, TAP);
          if (tap.kind !== 'reachable' || tap.moved !== undefined || tap.at.x !== stop.at.x || tap.at.y !== stop.at.y) {
            broken.push(`${name} ${JSON.stringify(band)} ${boxes.length} box(es) ${n.role} ${JSON.stringify(n.rect)}: tap ${tap.kind}${tap.kind === 'reachable' && tap.moved !== undefined ? ' moved' : ''}`);
          }
        }
      }
    }
    expect(broken).toEqual([]);
    expect(judged).toBeGreaterThan(8000);
    expect(reachable).toBeGreaterThan(judged / 2);
  });
});

describe('parity — `scroll_until X fully: true` then a pixel assert on X: a `fully` stop that is reachable leaves nothing of the app, and no system band, over what the assert reads', () => {
  it('every node of every fixture, every screen of the first half, one box (the pixel assert judges one): never covered; never under a system bar but for content no scroll lifts out of it — a full-bleed header or footer, or a screen-sized node, in no scroll view: the stated exemption (one way: the pixel assert is stricter)', async () => {
    let judged = 0;
    let reachable = 0;
    let exempt = 0;
    const broken: string[] = [];
    for (const [name, tree, os] of await everyFixture()) {
      const box: Rect = os === 'ios' ? { x: 0, y: 0, width: 402, height: 874 } : { x: 0, y: 0, width: 1080, height: 2220 };
      const status = os === 'ios' ? 62 : 66;
      const bands = [{}, { statusBand: status }, ...(os === 'android' ? [{ statusBand: status, navigationBand: 2154 }, { statusBand: status, navigationBand: 2088 }] : [])];
      const scene = sceneOf(tree);
      for (const band of bands) {
        const screen = usable({ box, boxes: [box], ...band });
        for (const n of everyNode(tree)) {
          if (n === tree) continue;
          judged++;
          const stop = scene.standing(n, screen, FULLY);
          if (stop.kind !== 'reachable') continue;
          reachable++;
          for (const purpose of [OCR(n), COLOUR(n)]) {
            const pixel = scene.standing(n, screen, purpose);
            if (pixel.kind === 'systemBar' && pixel.remedy.of === 'fixed') {
              exempt++;
              continue;
            }
            if (pixel.kind === 'systemBar' || pixel.kind === 'covered') broken.push(`${name} ${JSON.stringify(band)} ${n.role} ${JSON.stringify(n.rect)}: pixel ${pixel.kind}`);
          }
        }
      }
    }
    expect(broken).toEqual([]);
    expect(judged).toBeGreaterThan(4000);
    expect(reachable).toBeGreaterThan(judged / 2);
    expect(exempt).toBeGreaterThan(0);
  });
});

describe('Scene.standing for the tap — a keyboard line and a system band together: the moved piece stays out of the band', () => {
  const covered = (screen: Rect, row: Rect, bar: Rect) => {
    const r = node({ role: 'button', identifier: 'row', rect: row });
    return { t: node({ role: 'container', rect: screen, children: [r, node({ role: 'button', identifier: 'bar', rect: bar })] }), r };
  };
  it('the status band: a row 30–200 under a bar at 90–140, the keyboard from 170 — the piece 140–170 below the bar, not 30–90 reaching into the band', () => {
    const { t, r } = covered(box(402, 874), { x: 0, y: 30, width: 402, height: 170 }, { x: 0, y: 90, width: 402, height: 50 });
    expect(said(sceneOf(t).standing(r, IPHONE, { ...TAP, keyboardTop: wda(170) }))).toEqual({
      kind: 'reachable',
      at: { x: 201, y: 155 },
      moved: { piece: { x: 0, y: 140, width: 402, height: 30 }, cover: 'bar', aboveKeyboard: true },
    });
  });
  it('the navigation band cuts the piece box (the keyboard line at 2210 lies below it, inert): a row 1900–2220 under a bar at 1950–2130 — what shows above the band is under the minimum: covered, never moved to 2130–2210', () => {
    const { t, r } = covered(box(1080, 2220), { x: 0, y: 1900, width: 1080, height: 320 }, { x: 0, y: 1950, width: 1080, height: 180 });
    expect(said(sceneOf(t).standing(r, PIXEL_NAV, { ...TAP, keyboardTop: wda(2210) }))).toEqual({ kind: 'covered', cover: 'bar', largest: { x: 0, y: 1900, width: 1080, height: 50 } });
  });
});

describe('Scene.standing for the tap — the on-screen point rule (the in-tree keyboard dismissal picker asks the same standing)', () => {
  const tapAt = (x: number, y: number, screen: UsableScreen | undefined, rect = box(1080, 2220)): Standing['kind'] => {
    const n = node({ role: 'text', rect: { x: x - 1, y: y - 1, width: 2, height: 2 } });
    return sceneOf(node({ role: 'container', rect, children: [n] })).standing(n, screen, TAP).kind;
  };
  it('inside a box less both system bands; with no screen inside the root rect, or anywhere for a root of no area', () => {
    expect([tapAt(540, 100, PIXEL_NAV), tapAt(540, 30, PIXEL_NAV), tapAt(540, 2190, PIXEL_NAV), tapAt(540, 2300, PIXEL_NAV)]).toEqual(['reachable', 'systemBar', 'systemBar', 'offScreen']);
    expect([tapAt(540, 2300, undefined), tapAt(540, 2300, undefined, box(0, 0))]).toEqual(['offScreen', 'reachable']);
  });
});

describe('Scene.standing with no screen — one "no device screen" for the tap, both stops and the pixel assert', () => {
  const judgedAt = (x: number, y: number, rect: Rect, purpose: (n: UiNode) => Purpose): Standing | PixelStanding => {
    const n = node({ role: 'button', identifier: 'n', rect: { x, y, width: 100, height: 100 } });
    const t = node({ role: 'container', rect, children: rect.width * rect.height > 0 ? [n] : [node({ role: 'other', rect: box(402, 874) }), n] });
    return sceneOf(t).standing(n, undefined, purpose(n));
  };
  it('a rooted tree: the tap and both stops judge in the root rect — a node past it is off the screen', () => {
    for (const purpose of [TAP, PLAIN, FULLY]) {
      expect(said(judgedAt(150, 1000, box(402, 874), () => purpose))).toMatchObject({ kind: 'offScreen', at: { x: 200, y: 1050 } });
      expect(said(judgedAt(150, 300, box(402, 874), () => purpose))).toEqual({ kind: 'reachable', at: { x: 200, y: 350 } });
    }
  });
  it('a root of no area: the tap and both stops fail open, judged in the node\'s own rect — reachable wherever it lies', () => {
    for (const purpose of [TAP, PLAIN, FULLY]) {
      const s = judgedAt(150, 1000, box(0, 0), () => purpose);
      expect([said(s), s.facts.screen]).toEqual([{ kind: 'reachable', at: { x: 200, y: 1050 } }, { x: 150, y: 1000, width: 100, height: 100 }]);
    }
  });
  it('a root of no area: the pixel assert\'s box is the largest node (402x874)', () => {
    const s = judgedAt(150, 300, box(0, 0), (n) => OCR(n));
    expect([said(s), s.facts.screen]).toEqual([{ kind: 'reachable', at: { x: 200, y: 350 } }, box(402, 874)]);
  });
  it('the judged screen handed in — usable-screen.ts#judgedScreen of no usable screen, or a spread copy of it — judges as no screen: on a root of no area the tap fails open and the pixel assert measures past the largest node', () => {
    const n = node({ role: 'button', identifier: 'n', rect: { x: 150, y: 1000, width: 100, height: 100 } });
    const t = node({ role: 'container', rect: box(0, 0), children: [node({ role: 'other', rect: box(402, 874) }), n] });
    const judged = judgedScreen(undefined, t);
    for (const screen of [judged, { ...judged }]) {
      expect(said(sceneOf(t).standing(n, screen, TAP))).toEqual({ kind: 'reachable', at: { x: 200, y: 1050 } });
      expect(sceneOf(t).standing(n, screen, { of: 'pixel', reads: (r) => r, glyphs: false }).kind).toBe('reachable');
    }
  });
});

describe('Scene.standing for the pixel assert — it takes the usable screen and judges its single `oriented` box', () => {
  it('a crowned child turning `oriented` but not `boxes` (402x874 as built, 874x402 oriented): judged on the turned box, not `box`', () => {
    const n = node({ role: 'text', identifier: 'n', rect: { x: 500, y: 100, width: 200, height: 50 } });
    const t = node({ role: 'container', rect: box(874, 402), children: [n] });
    const usable: UsableScreen = { box: box(402, 874), boxes: [box(402, 874)], oriented: box(874, 402), from: 'device', statusBand: 62 };
    const s = sceneOf(t).standing(n, usable, OCR(n));
    expect([said(s), s.facts.screen, s.facts.visible]).toEqual([{ kind: 'reachable', at: { x: 600, y: 125 } }, box(874, 402), 1]);
  });
});

describe('Scene.standing for the stop — which cover a covered row names', () => {
  const bar = (id: string, y: number) => node({ role: 'button', label: id, identifier: id, rect: { x: 0, y, width: 402, height: 20 } });
  const judged = (purpose: Purpose, ...bars: UiNode[]) => {
    const row = node({ role: 'button', identifier: 'row', rect: { x: 0, y: 400, width: 402, height: 100 } });
    const t = node({ role: 'container', rect: box(402, 874), children: [row, ...bars] });
    return said(sceneOf(t).standing(row, IPHONE, purpose));
  };
  it('the one over its centre, when one is — not the last drawn', () => {
    expect(judged(PLAIN, bar('over_centre', 440), bar('over_bottom', 490))).toEqual({ kind: 'covered', cover: 'over_centre' });
  });
  it('fully: true with its centre clear: the last drawn of its covers', () => {
    expect(judged(FULLY, bar('over_top', 390), bar('over_bottom', 490))).toEqual({ kind: 'covered', cover: 'over_bottom' });
  });
});

describe('Scene.standing for the stop — under a keyboard line (the WDA band\'s measured top, 589 of 874)', () => {
  const tree = (y: number) => node({ role: 'container', rect: box(402, 874), children: [node({ role: 'button', identifier: 'row', rect: { x: 66, y, width: 336, height: 52 } })] });
  const judged = (y: number, purpose: Purpose, top: number) => {
    const t = tree(y);
    return sceneOf(t).standing(t.children[0], IPHONE, { ...purpose, keyboardTop: wda(top) });
  };
  it('the measured row at 545, partly under the band: a plain stop on its centre, clear above; fully: true clipped at the keyboard\'s edge', () => {
    expect(said(judged(545, PLAIN, 589))).toEqual({ kind: 'reachable', at: { x: 234, y: 571 } });
    expect(said(judged(545, FULLY, 589))).toEqual({ kind: 'clipped', edges: ['bottom'] });
    expect(judged(545, FULLY, 589).facts.screen).toEqual(box(402, 589));
  });
  it('wholly under the band: under the keyboard, nothing of it in the frame', () => {
    const s = judged(700, PLAIN, 589);
    expect(said(s)).toEqual({ kind: 'underKeyboard', top: 589, witnessed: true });
    expect(s.facts.visible).toBe(0);
  });
  it('a line at the top edge leaves nothing to judge: under the keyboard, nothing shows', () => {
    const s = judged(300, PLAIN, 0);
    expect(said(s)).toEqual({ kind: 'underKeyboard', top: 0, witnessed: true });
    expect(s.facts).toMatchObject({ visible: 0, shows: 0, clipped: [], covers: [] });
  });
  it('a box that does not start at the origin: the frame runs from its top to the line, and a line at its top leaves nothing', () => {
    const t = tree(545);
    const shifted = usable({ box: { x: 0, y: 20, width: 402, height: 854 }, boxes: [{ x: 0, y: 20, width: 402, height: 854 }], statusBand: 62 });
    expect(sceneOf(t).standing(t.children[0], shifted, { ...FULLY, keyboardTop: wda(589) }).facts.screen).toEqual({ x: 0, y: 20, width: 402, height: 569 });
    const nothing = sceneOf(t).standing(t.children[0], shifted, { ...PLAIN, keyboardTop: wda(20) });
    expect(said(nothing)).toEqual({ kind: 'underKeyboard', top: 20, witnessed: true });
    expect(nothing.facts).toMatchObject({ screen: { x: 0, y: 20, width: 402, height: 0 }, visible: 0 });
    expect(nothing.facts.minPiece).toBeUndefined();
  });
  it('off the screen with a keyboard up is off the screen, not under the keyboard', () => {
    expect(said(judged(900, PLAIN, 589))).toEqual({ kind: 'offScreen', at: { x: 234, y: 926 }, visible: 0 });
  });
  it('a line below the box\'s bottom (a band quoted on a device taller than the tree) cuts nothing: the frame is the box, both stops', () => {
    for (const purpose of [PLAIN, FULLY]) {
      const s = judged(545, purpose, 1000);
      expect(s.facts.screen).toEqual(box(402, 874));
      const t = tree(545);
      expect(said(s)).toEqual(said(sceneOf(t).standing(t.children[0], IPHONE, purpose)));
    }
  });
});

describe('Scene.standing for the stop — a box that does not start at the origin', () => {
  it('a centre in the status band quotes the band\'s line, not its height inside the box', () => {
    const t = node({ role: 'container', rect: box(402, 874), children: [node({ role: 'button', identifier: 'row', rect: { x: 24, y: 10, width: 354, height: 52 } })] });
    const shifted = { x: 0, y: 20, width: 402, height: 854 };
    expect(said(sceneOf(t).standing(t.children[0], usable({ box: shifted, boxes: [shifted], statusBand: 62 }), PLAIN))).toEqual({ kind: 'systemBar', at: { x: 201, y: 36 }, bar: { edge: 'top', bottom: 62 } });
  });
});

const IPHONE_BARE = usable({ box: box(402, 874), boxes: [box(402, 874)] });
const PIXEL_BARE = usable({ box: box(1080, 2220), boxes: [box(1080, 2220)] });
const tapOf = (t: UiNode, n: UiNode): TouchPurpose => {
  const line = keyboardPosition(sceneOf(t).order).line(n);
  return { of: 'tap', ...(line !== undefined && { keyboardTop: line }) };
};
const idbEl = (type: string, AXLabel: string | null, x: number, y: number, width: number, height: number, AXUniqueId: string | null = null) => ({ type, AXLabel, AXUniqueId, frame: { x, y, width, height } });
const idbTree = (...elements: ReturnType<typeof idbEl>[]): UiNode => parseIdbDescribeAll(JSON.stringify(elements));
const QWERTY = (y: number) => ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'].map((k, i) => idbEl('Button', k, 2 + 40 * i, y, 38, 46));
const numberPad = async (edit: (t: UiNode) => void = () => {}): Promise<UiNode> => {
  const t = await idbAt('idb-swift-form-number-pad.json', 'elements');
  edit(t);
  return t;
};
const swiftClipped = (...inside: UiNode[]): UiNode =>
  node({
    role: 'container',
    rect: box(1080, 2220),
    children: [
      node({ role: 'container', clipsDescendants: true, rect: { x: 0, y: 242, width: 1080, height: 1736 }, children: inside }),
      node({ role: 'button', label: 'CONTINUE', identifier: 'swift_payment.form.continue_button', rect: { x: 66, y: 1979, width: 948, height: 132 } }),
    ],
  });
const toggleAt = (y: number, height: number) =>
  node({ role: 'container', identifier: 'swift_payment.form.details_toggle', rect: { x: 66, y, width: 948, height }, children: [node({ role: 'button', rect: { x: 66, y: y + 12, width: 948, height: Math.min(108, 1978 - (y + 12)) } })] });
const dumpedToggleAt = (y: number, height: number) => {
  const cut = (top: number, h: number) => ({ x: 66, y: top, width: 948, height: Math.min(h, 1978 - top) });
  return node({
    role: 'container',
    identifier: 'swift_payment.form.details_toggle',
    rect: { x: 66, y, width: 948, height },
    children: [node({ role: 'other', label: 'Payment details', rect: cut(y + 12, 108) }), node({ role: 'other', identifier: 'chevron', rect: { x: 926, y: y + 31, width: 88, height: Math.min(66, 1978 - (y + 31)) } }), node({ role: 'button', rect: cut(y + 12, 108) })],
  });
};
const on = (root: Rect, ...children: UiNode[]) => node({ role: 'container', rect: root, children });
const idbRow = (y: number) =>
  parseIdbDescribeAll(JSON.stringify([
    { type: 'Application', AXLabel: 'App', AXUniqueId: null, frame: { x: 0, y: 0, width: 402, height: 874 } },
    { type: 'Other', AXLabel: 'Hero', AXUniqueId: 'hero', frame: { x: 0, y, width: 402, height: 150 } },
    { type: 'Button', AXLabel: 'Go', AXUniqueId: null, frame: { x: 20, y: 600, width: 362, height: 50 } },
  ]));
const inList = (root: Rect, rect: Rect) => on(root, node({ role: 'container', rect: root, clipsDescendants: true, children: [node({ role: 'container', identifier: 'hero', rect })] }));
const swiftIdbWith = async (y: number, height: number, ...extra: UiNode[]): Promise<UiNode> => {
  const t = await swiftIdbAt(y);
  (byId(t, 'swift_payment.form.priority_select') as { rect: Rect }).rect = { ...byId(t, 'swift_payment.form.priority_select').rect, height };
  t.children.push(...extra);
  return t;
};

describe('Scene.standing for the tap — the screen\'s edges, the status band and the keyboard line', () => {
  it.each([
    ['above the top: off the screen', () => on(box(402, 874), node({ identifier: 'n', rect: { x: 42, y: -40, width: 103, height: 20 } })), 'n', IPHONE_BARE, { kind: 'offScreen', at: { x: 94, y: -30 }, visible: 0 }],
    ['past the right edge', () => on(box(402, 874), node({ identifier: 'n', rect: { x: 450, y: 400, width: 100, height: 20 } })), 'n', IPHONE_BARE, { kind: 'offScreen', at: { x: 500, y: 410 }, visible: 0 }],
    ['past the left edge', () => on(box(402, 874), node({ identifier: 'n', rect: { x: -200, y: 400, width: 100, height: 20 } })), 'n', IPHONE_BARE, { kind: 'offScreen', at: { x: -150, y: 410 }, visible: 0 }],
    ['the last column (401,101): on the screen', () => on(box(402, 874), node({ identifier: 'n', rect: { x: 400, y: 100, width: 2, height: 2 } })), 'n', IPHONE_BARE, { kind: 'reachable', at: { x: 401, y: 101 } }],
    ['the width (402,101): off it', () => on(box(402, 874), node({ identifier: 'n', rect: { x: 401, y: 100, width: 2, height: 2 } })), 'n', IPHONE_BARE, { kind: 'offScreen', at: { x: 402, y: 101 }, visible: 0.5 }],
    ['the height (101,874): off it', () => on(box(402, 874), node({ identifier: 'n', rect: { x: 100, y: 872, width: 2, height: 4 } })), 'n', IPHONE_BARE, { kind: 'offScreen', at: { x: 101, y: 874 }, visible: 0.5 }],
    ['priority_select at 35, its centre (201,61): under the status bar', () => swiftIdbAt(35), 'swift_payment.form.priority_select', IPHONE, { kind: 'systemBar', at: { x: 201, y: 61 }, bar: { edge: 'top', bottom: 62 } }],
    ['…at 36, its centre (201,62): reachable', () => swiftIdbAt(36), 'swift_payment.form.priority_select', IPHONE, { kind: 'reachable', at: { x: 201, y: 62 } }],
    ['…flung to -20 with no band read: reachable at (201,6)', () => swiftIdbAt(-20), 'swift_payment.form.priority_select', IPHONE_BARE, { kind: 'reachable', at: { x: 201, y: 6 } }],
    ['a row 30–100 under a banner at 62–102: covered, its uncovered piece all band', () => swiftIdbWith(30, 70, node({ role: 'button', label: 'Banner', identifier: 'banner', rect: { x: 0, y: 62, width: 402, height: 40 } })), 'swift_payment.form.priority_select', IPHONE, { kind: 'covered', cover: 'banner' }],
    ['a row 30–160 under a banner at 90–120: moved to the piece below the bar', () => swiftIdbWith(30, 130, node({ role: 'button', label: 'Banner', identifier: 'banner', rect: { x: 0, y: 90, width: 402, height: 30 } })), 'swift_payment.form.priority_select', IPHONE, { kind: 'reachable', at: { x: 201, y: 135 }, moved: { piece: { x: 24, y: 120, width: 354, height: 30 }, cover: 'banner', aboveKeyboard: false } }],
    ['a landscape box with the band read: (400,30) reachable', () => on(box(874, 402), node({ identifier: 'n', rect: { x: 300, y: 10, width: 200, height: 40 } })), 'n', usable({ box: box(874, 402), boxes: [box(874, 402)], statusBand: 62 }), { kind: 'reachable', at: { x: 400, y: 30 } }],
  ] as const)('%s', async (_name, tree, id, screen, expected) => {
    const t = await tree();
    expect(said(sceneOf(t).standing(byId(t, id), screen, TAP))).toEqual(expected);
  });
});

describe('Scene.standing for the tap — idb\'s chrome and its keyboard band, as the tap asks (its tree\'s own line)', () => {
  it.each([
    ['idb SWIFT form: CONTINUE itself, reachable', () => swiftIdb(), 'swift_payment.form.continue_button', { kind: 'reachable', at: { x: 201, y: 802 } }],
    ['…priority_select at 452, clear of the bar: reachable', () => swiftIdbAt(452), 'swift_payment.form.priority_select', { kind: 'reachable', at: { x: 201, y: 478 } }],
    [
      'scrolled form pos1, the bank-street label at 42,817 under CONTINUE\'s reach',
      async () => {
        const t = await idbAt('idb-swift-form-scrolled-under-top-bar.json', 'positions', 'pos1');
        (byId(t, 'Payee’s bank street & no.*') as { rect: Rect }).rect = { x: 42, y: 817, width: 186, height: 20 };
        return t;
      },
      'Payee’s bank street & no.*',
      { kind: 'covered', cover: 'swift_payment.form.continue_button' },
    ],
    ['idb modal: the chooser\'s own-transfer row, reachable', () => idbAt('idb-modal-listed-before-content.json', 'screens', 'chooser'), 'accounts.detail.payment_type_sheet.row_own', { kind: 'reachable', at: { x: 201, y: 423 } }],
    ['…its SWIFT row, covered by row_0 (order untold)', () => idbAt('idb-modal-listed-before-content.json', 'screens', 'chooser'), 'accounts.detail.payment_type_sheet.row_swift', { kind: 'covered', cover: 'transactions.list.row_0', largest: { x: 45, y: 487, width: 312, height: 18 } }],
    ['…the value-date picker, reachable', () => idbAt('idb-modal-listed-before-content.json', 'screens', 'valueDatePicker'), 'swift_payment.form.value_date_picker', { kind: 'reachable', at: { x: 205, y: 479 } }],
    ['…behind the picker, Payee’s name under CONTINUE', () => idbAt('idb-modal-listed-before-content.json', 'screens', 'valueDatePicker'), 'Payee’s name', { kind: 'covered', cover: 'swift_payment.form.continue_button' }],
    ['idb number pad: value_date_select under the lifted CONTINUE, nothing above the keyboard', () => numberPad(), 'swift_payment.form.value_date_select', { kind: 'covered', cover: 'swift_payment.form.continue_button' }],
    [
      '…a Fees row 570–630 under the keys: under the keyboard',
      () => numberPad((t) => t.children.splice(t.children.findIndex((n) => n.identifier === 'swift_payment.form.continue_button'), 0, node({ role: 'button', identifier: 'fees', label: 'Fees', rect: { x: 24, y: 570, width: 354, height: 60 } }))),
      'fees',
      { kind: 'underKeyboard', top: 589, witnessed: false },
    ],
    ['a row 520–680, its centre under key K: under the keyboard', async () => idbTree(idbEl('Application', 'App', 0, 0, 402, 874), idbEl('Button', 'Row', 20, 520, 362, 160, 'tall'), idbEl('Button', 'K', 180, 594, 44, 40), ...QWERTY(640), idbEl('Other', null, 0, 590, 402, 284)), 'tall', { kind: 'underKeyboard', top: 590, witnessed: false }],
    ['a login\'s Sign in at 20,700 362x50 before the keys: under the keyboard', async () => idbTree(idbEl('Application', 'App', 0, 0, 402, 874), idbEl('TextField', 'User', 20, 200, 362, 44, 'user'), idbEl('Button', 'Sign in', 20, 700, 362, 50, 'signin'), ...QWERTY(780).slice(0, 4), idbEl('Other', null, 0, 590, 402, 284)), 'signin', { kind: 'underKeyboard', top: 590, witnessed: false }],
    ['…its key Q: reachable, the keyboard\'s own', async () => idbTree(idbEl('Application', 'App', 0, 0, 402, 874), idbEl('TextField', 'User', 20, 200, 362, 44, 'user'), idbEl('Button', 'Sign in', 20, 700, 362, 50, 'signin'), ...QWERTY(780).slice(0, 4), idbEl('Other', null, 0, 590, 402, 284)), 'Q', { kind: 'reachable', at: { x: 21, y: 803 } }],
    ['a field and its placeholder behind the keyboard: under the keyboard', async () => idbTree(idbEl('Application', 'App', 0, 0, 402, 874), idbEl('TextField', null, 42, 700, 318, 20, 'field'), idbEl('StaticText', 'Placeholder', 42, 700, 60, 20), ...QWERTY(780).slice(0, 4), idbEl('Other', null, 0, 590, 402, 284)), 'field', { kind: 'underKeyboard', top: 590, witnessed: false }],
    [
      'a bottom sheet\'s background, no keyboard: moved to the uncovered part',
      async () => idbTree(idbEl('Application', 'App', 0, 0, 402, 874), idbEl('Other', null, 0, 400, 402, 474), idbEl('Button', 'Row', 24, 420, 354, 80, 'row'), idbEl('Button', 'Done', 24, 440, 354, 30)),
      'row',
      { kind: 'reachable', at: { x: 201, y: 485 }, moved: { piece: { x: 24, y: 470, width: 354, height: 30 }, cover: 'Done', aboveKeyboard: false } },
    ],
  ] as const)('%s', async (_name, tree, id, expected) => {
    const t = await tree();
    const n = byId(t, id);
    expect(said(sceneOf(t).standing(n, IPHONE_BARE, tapOf(t, n)))).toEqual(expected);
  });

  it.each([
    ['idb SWIFT form through the parser: priority_select at rest', () => swiftIdb(), 'swift_payment.form.priority_select', { x: 201, y: 797 }],
    ['idb number pad: value_date_select under the lifted CONTINUE', () => numberPad(), 'swift_payment.form.value_date_select', { x: 201, y: 571 }],
    ['idb modal: Payee\u2019s name behind the picker', () => idbAt('idb-modal-listed-before-content.json', 'screens', 'valueDatePicker'), 'Payee\u2019s name', { x: 94, y: 827 }],
    [
      'scrolled form pos1: the bank-street label 3 pt under CONTINUE',
      async () => {
        const t = await idbAt('idb-swift-form-scrolled-under-top-bar.json', 'positions', 'pos1');
        (byId(t, 'Payee\u2019s bank street & no.*') as { rect: Rect }).rect = { x: 42, y: 817, width: 186, height: 20 };
        return t;
      },
      'Payee\u2019s bank street & no.*',
      { x: 135, y: 827 },
    ],
  ] as const)('%s: covered by CONTINUE at the centre its refusal quotes', async (_name, tree, id, centre) => {
    const t = await tree();
    const n = byId(t, id);
    const s = sceneOf(t).standing(n, IPHONE_BARE, tapOf(t, n));
    expect([s.kind, s.facts.centre, s.facts.centreCover?.node.identifier]).toEqual(['covered', centre, 'swift_payment.form.continue_button']);
  });

  it('the number pad\'s covered row is judged above the keyboard (its 589–596 strip lies under the band): `aboveKeyboard`, nothing of it shows', async () => {
    const t = await numberPad();
    const n = byId(t, 'swift_payment.form.value_date_select');
    const s = sceneOf(t).standing(n, IPHONE_BARE, tapOf(t, n));
    expect(s.kind === 'covered' && { aboveKeyboard: s.aboveKeyboard, largest: s.largest }).toEqual({ aboveKeyboard: true, largest: undefined });
  });

  it.each(['pos1', 'pos2', 'pos3', 'pos4', 'pos5', 'pos6'])('idb, rows scrolled under the top bar, %s: Back and the title stand clear for the tap and the plain stop', async (pos) => {
    const t = await idbAt('idb-swift-form-scrolled-under-top-bar.json', 'positions', pos);
    for (const [id, at] of [['BackButton', { x: 44, y: 84 }], ['swift_payment.form.title', { x: 201, y: 84 }]] as const) {
      expect([said(sceneOf(t).standing(byId(t, id), IPHONE_BARE, TAP)), said(sceneOf(t).standing(byId(t, id), IPHONE_BARE, PLAIN))]).toEqual([
        { kind: 'reachable', at },
        { kind: 'reachable', at },
      ]);
    }
  });
});

describe('Scene.standing for the tap — the cut sliver\'s edges (synthetic SWIFT form)', () => {
  it.each([
    ['the toggle wholly on screen (66,1793 948x132): reachable at its centre', () => swiftClipped(toggleAt(1793, 132)), 'swift_payment.form.details_toggle', { kind: 'reachable', at: { x: 540, y: 1859 } }],
    ['…its leaf label, the toggle whole: reachable', () => swiftClipped(dumpedToggleAt(1793, 132)), 'Payment details', { kind: 'reachable', at: { x: 540, y: 1859 } }],
    ['…the cut toggle\'s chevron: the toggle\'s cut, inherited', () => swiftClipped(dumpedToggleAt(1924, 55)), 'chevron', { kind: 'cut', edge: 'bottom', depth: 23, within: { x: 66, y: 1924, width: 948, height: 55 } }],
    ['a whole button under the minimum touching the edge, its label inside: nothing cut', () => swiftClipped(node({ role: 'button', identifier: 'save', rect: { x: 66, y: 1930, width: 948, height: 48 }, children: [node({ role: 'text', label: 'Save', rect: { x: 480, y: 1942, width: 120, height: 24 } })] })), 'save', { kind: 'reachable', at: { x: 540, y: 1954 } }],
    [
      'a whole dense 40-px last row, its 2-px divider flush with its bottom: a divider is no evidence',
      () => swiftClipped(node({ role: 'button', identifier: 'last_row', rect: { x: 66, y: 1938, width: 948, height: 40 }, children: [node({ role: 'text', label: 'Row', rect: { x: 100, y: 1946, width: 200, height: 24 } }), node({ role: 'other', rect: { x: 66, y: 1976, width: 948, height: 2 } })] })),
      'last_row',
      { kind: 'reachable', at: { x: 540, y: 1958 } },
    ],
    ['a whole button whose background fills it, at the edge: no evidence of a cut', () => swiftClipped(node({ role: 'button', identifier: 'filled', rect: { x: 66, y: 1923, width: 400, height: 55 }, children: [node({ role: 'other', rect: { x: 66, y: 1923, width: 400, height: 55 } })] })), 'filled', { kind: 'reachable', at: { x: 266, y: 1951 } }],
    ['a leaf at the edge (the stated residual: a cut leaf reads the same)', () => swiftClipped(node({ role: 'button', identifier: 'leaf', rect: { x: 614, y: 1923, width: 400, height: 55 } })), 'leaf', { kind: 'reachable', at: { x: 814, y: 1951 } }],
    ['Compose\'s shape: a row cut to 948x33 at the list\'s TOP, its field running on above it', () => swiftClipped(node({ role: 'container', identifier: 'first_name_row', rect: { x: 132, y: 242, width: 948, height: 33 }, children: [node({ role: 'textfield', label: 'First name', rect: { x: 132, y: 115, width: 816, height: 160 } })] })), 'first_name_row', { kind: 'cut', edge: 'top', depth: 33 }],
    [
      'Create contact\'s "Company" 176,1373 190x25 flush with the IME-cut form\'s bottom, its field cut there 91 deep: not a sliver',
      () => {
        const field = node({ role: 'textfield', rect: { x: 132, y: 1307, width: 816, height: 91 }, children: [node({ role: 'other', rect: { x: 132, y: 1329, width: 816, height: 69 } }), node({ role: 'text', label: 'Company', identifier: 'company', rect: { x: 176, y: 1373, width: 190, height: 25 } }), node({ role: 'other', rect: { x: 176, y: 1340, width: 728, height: 58 } })] });
        const form = node({ role: 'container', clipsDescendants: true, rect: { x: 0, y: 242, width: 1080, height: 1156 }, children: [node({ role: 'container', rect: { x: 132, y: 1307, width: 948, height: 91 }, children: [field, node({ role: 'other', rect: { x: 948, y: 1346, width: 132, height: 52 } })] })] });
        return on(box(1080, 2220), form);
      },
      'company',
      { kind: 'reachable', at: { x: 271, y: 1386 } },
    ],
  ] as const)('%s', (_name, tree, id, expected) => {
    const t = tree();
    expect(said(sceneOf(t).standing(byId(t, id), PIXEL_BARE, TAP))).toEqual(expected);
  });

  it('a cut leaf shows no evidence (the stated residual): the plain stop stops on it', () => {
    const leaf = node({ role: 'container', identifier: 'details_toggle', rect: { x: 66, y: 1924, width: 948, height: 55 } });
    const t = swiftClipped(leaf);
    expect(said(sceneOf(t).standing(leaf, PIXEL_BARE, PLAIN))).toEqual({ kind: 'reachable', at: { x: 540, y: 1952 } });
  });
});

describe('Scene.standing — Compose labels under their own control, the snapshots of docs/bugs/2026-10-09-android-compose-button-text-refused-as-under-its-own-button.md', () => {
  it.each([
    ['login dump', () => parseDump(COMPOSE.login), 'LOGIN', { x: 540, y: 1463 }],
    ['signIn dump', () => parseDump(COMPOSE.signIn), 'SIGN IN', { x: 541, y: 1869 }],
    ['discard dump', () => parseDump(COMPOSE.discard), 'DISCARD', { x: 776, y: 1253 }],
    ['noThanks dump', () => parseDump(COMPOSE.noThanks), 'No thanks', { x: 541, y: 2023 }],
    ['accountDetailTop', () => compose('accountDetailTop'), 'PAY', { x: 541, y: 716 }],
    ['accountDetailTop', () => compose('accountDetailTop'), 'PAY ME', { x: 224, y: 716 }],
    ['accountDetailTop', () => compose('accountDetailTop'), 'SCAN QR', { x: 857, y: 716 }],
    ['accountDetail', () => compose('accountDetail'), 'PAY', { x: 541, y: 292 }],
    ['accountDetail, the row cut at the tab bar\'s top', () => compose('accountDetail'), '+493', { x: 782, y: 1836 }],
    ['contactsSyncPromo', () => compose('contactsSyncPromo'), 'No thanks', { x: 541, y: 2023 }],
    ['contactsSyncPromo', () => compose('contactsSyncPromo'), 'Sync device and SIM contacts', { x: 540, y: 1891 }],
    ['contactsCreateStaged', () => compose('contactsCreateStaged'), 'Save', { x: 828, y: 155 }],
    ['contactsCreateStaged', () => compose('contactsCreateStaged'), 'Add phone', { x: 236, y: 968 }],
    ['contactsCreateStaged', () => compose('contactsCreateStaged'), 'Add fields', { x: 288, y: 2130 }],
    ['contactsCreate', () => compose('contactsCreate'), 'Add phone', { x: 236, y: 2114 }],
    ['contactsCreateStaged, icon', () => compose('contactsCreateStaged'), 'Cancel', { x: 77, y: 154 }],
    ['contactsCreateStaged, icon', () => compose('contactsCreateStaged'), 'More options', { x: 1003, y: 154 }],
    ['contactsCreateStaged, icon', () => compose('contactsCreateStaged'), 'Delete', { x: 1014, y: 830 }],
    ['contactsCreate, icon', () => compose('contactsCreate'), 'Cancel', { x: 77, y: 154 }],
    ['contactsCreate, icon', () => compose('contactsCreate'), 'Delete', { x: 1014, y: 1976 }],
  ] as const)('%s — "%s": reachable at its centre for the tap and the plain stop', async (_name, tree, label, at) => {
    const t = await tree();
    const n = byId(t, label);
    expect([said(sceneOf(t).standing(n, PIXEL_BARE, TAP)), said(sceneOf(t).standing(n, PIXEL_BARE, PLAIN))]).toEqual([
      { kind: 'reachable', at },
      { kind: 'reachable', at },
    ]);
  });

  it('accountDetail: a row\'s label node clear of the tab bar is reachable for `fully: true`', async () => {
    const t = await compose('accountDetail');
    expect(said(sceneOf(t).standing(byId(t, 'Loan repayment, 04.01.2026, +91.00 EUR'), PIXEL_BARE, FULLY))).toMatchObject({ kind: 'reachable' });
  });
});

describe('Scene.standing for the stop — the status band and a keyboard line', () => {
  it.each([
    ['priority_select at 36, plain', () => swiftIdbAt(36), 'swift_payment.form.priority_select', IPHONE, PLAIN, { kind: 'reachable', at: { x: 201, y: 62 } }],
    ['…fully: true: under the status bar, as a region', () => swiftIdbAt(36), 'swift_payment.form.priority_select', IPHONE, FULLY, { kind: 'systemBar', at: { x: 201, y: 62 }, bar: { edge: 'top', bottom: 62 }, band: box(402, 62) }],
    ['…at -20 with no band read, plain', () => swiftIdbAt(-20), 'swift_payment.form.priority_select', IPHONE_BARE, PLAIN, { kind: 'reachable', at: { x: 201, y: 6 } }],
    ['a hero 0,0 402x300, plain', () => on(box(402, 874), node({ role: 'image', identifier: 'hero', rect: box(402, 300) })), 'hero', IPHONE, PLAIN, { kind: 'reachable', at: { x: 201, y: 150 } }],
    ['a hero 0,0 402x123, plain', () => on(box(402, 874), node({ role: 'image', identifier: 'hero', rect: box(402, 123) })), 'hero', IPHONE, PLAIN, { kind: 'reachable', at: { x: 201, y: 62 } }],
    ['a hero 0,0 402x122, plain: under the status bar', () => on(box(402, 874), node({ role: 'image', identifier: 'hero', rect: box(402, 122) })), 'hero', IPHONE, PLAIN, { kind: 'systemBar', at: { x: 201, y: 61 }, bar: { edge: 'top', bottom: 62 } }],
    ['a hero 0,0 402x300, fully: true: reachable — a full-bleed header in no scroll view, which no scroll lifts out of the band', () => on(box(402, 874), node({ role: 'image', identifier: 'hero', rect: box(402, 300) })), 'hero', IPHONE, FULLY, { kind: 'reachable', at: { x: 201, y: 150 } }],
    ['a hero 0,0 402x123, fully: true: likewise', () => on(box(402, 874), node({ role: 'image', identifier: 'hero', rect: box(402, 123) })), 'hero', IPHONE, FULLY, { kind: 'reachable', at: { x: 201, y: 62 } }],
    ['a card 10,0 382x300, fully: true: under the status bar, as a region', () => on(box(402, 874), node({ role: 'image', identifier: 'hero', rect: { x: 10, y: 0, width: 382, height: 300 } })), 'hero', IPHONE, FULLY, { kind: 'systemBar', at: { x: 201, y: 150 }, bar: { edge: 'top', bottom: 62 }, band: box(402, 62) }],
    ['an edge-to-edge app bar 0,0 1080x210, fully: true: reachable', () => on(box(1080, 2220), node({ role: 'container', identifier: 'hero', rect: box(1080, 210) })), 'hero', PIXEL_NAV, FULLY, { kind: 'reachable', at: { x: 540, y: 105 } }],
    ['a screen-sized node 0,40 1080x2180 into both bands, fully: true: reachable', () => on(box(1080, 2220), node({ role: 'container', identifier: 'hero', rect: { x: 0, y: 40, width: 1080, height: 2180 } })), 'hero', PIXEL_NAV, FULLY, { kind: 'reachable', at: { x: 540, y: 1130 } }],
    ['a list row 0,0 1080x150 in a scroll view, fully: true: under the status bar, as a region', () => inList(box(1080, 2220), { x: 0, y: 0, width: 1080, height: 150 }), 'hero', PIXEL_NAV, FULLY, { kind: 'systemBar', at: { x: 540, y: 75 }, bar: { edge: 'top', bottom: 66 }, band: box(1080, 66) }],
    ['a screen-sized 0,160 1080x2000 in a scroll view (it fits between the bands), fully: true: under the navigation bar, as a region', () => inList(box(1080, 2220), { x: 0, y: 160, width: 1080, height: 2000 }), 'hero', PIXEL_NAV, FULLY, { kind: 'systemBar', at: { x: 540, y: 1160 }, bar: { edge: 'bottom', top: 2154 }, band: { x: 0, y: 2154, width: 1080, height: 66 } }],
    ['a screen-sized 0,0 1080x2100 in a scroll view, taller than the room between the bands, fully: true: reachable', () => inList(box(1080, 2220), { x: 0, y: 0, width: 1080, height: 2100 }), 'hero', PIXEL_NAV, FULLY, { kind: 'reachable', at: { x: 540, y: 1050 } }],
    ['idb: a row 0,0 402x150 laid from the top edge at full width, fully: true: reachable (exempt)', () => idbRow(0), 'hero', IPHONE, FULLY, { kind: 'reachable', at: { x: 201, y: 75 } }],
    ['idb: the same row at 0,20, no full-bleed header, fully: true: under the status bar, as a region', () => idbRow(20), 'hero', IPHONE, FULLY, { kind: 'systemBar', at: { x: 201, y: 95 }, bar: { edge: 'top', bottom: 62 }, band: box(402, 62) }],
    ['a bottom sheet 0,1100 1080x1120 in no scroll view, fully: true: reachable', () => on(box(1080, 2220), node({ role: 'container', identifier: 'hero', rect: { x: 0, y: 1100, width: 1080, height: 1120 } })), 'hero', PIXEL_NAV, FULLY, { kind: 'reachable', at: { x: 540, y: 1660 } }],
    ['…the same surface in a scroll view: under the navigation bar, as a region', () => inList(box(1080, 2220), { x: 0, y: 1100, width: 1080, height: 1120 }), 'hero', PIXEL_NAV, FULLY, { kind: 'systemBar', at: { x: 540, y: 1660 }, bar: { edge: 'bottom', top: 2154 }, band: { x: 0, y: 2154, width: 1080, height: 66 } }],
    ['…a full-width surface short of the bottom edge (0,1100 1080x1100) in no scroll view: under the navigation bar, as a region', () => on(box(1080, 2220), node({ role: 'container', identifier: 'hero', rect: { x: 0, y: 1100, width: 1080, height: 1100 } })), 'hero', PIXEL_NAV, FULLY, { kind: 'systemBar', at: { x: 540, y: 1650 }, bar: { edge: 'bottom', top: 2154 }, band: { x: 0, y: 2154, width: 1080, height: 66 } }],
    ['a hero 0,0 402x122, fully: true: its centre under the status bar (the centre\'s rule, no region)', () => on(box(402, 874), node({ role: 'image', identifier: 'hero', rect: box(402, 122) })), 'hero', IPHONE, FULLY, { kind: 'systemBar', at: { x: 201, y: 61 }, bar: { edge: 'top', bottom: 62 } }],
  ] as const)('%s', async (_name, tree, id, screen, purpose, expected) => {
    const t = await tree();
    expect(said(sceneOf(t).standing(byId(t, id), screen, purpose))).toEqual(expected);
  });

  const BAR = (y: number, height: number) => node({ role: 'button', label: 'Bar', identifier: 'bar', rect: { x: 0, y, width: 402, height } });
  const ROW = (y: number, height: number) => node({ role: 'button', identifier: 'row', rect: { x: 24, y, width: 354, height } });
  it.each([
    ['a row 550–610, its centre under the band, a bar at 560–640: plain, reachable', () => on(box(402, 874), ROW(550, 60), BAR(560, 80)), PLAIN, { kind: 'reachable', at: { x: 201, y: 580 } }],
    ['a row 560–620 under the band, no bar: plain, reachable', () => on(box(402, 874), ROW(560, 60)), PLAIN, { kind: 'reachable', at: { x: 201, y: 590 } }],
    ['a row 400–452, CONTINUE at 780 under the band: fully: true, reachable', () => on(box(402, 874), ROW(400, 52), BAR(780, 44)), FULLY, { kind: 'reachable', at: { x: 201, y: 426 } }],
  ] as const)('under a witnessed keyboard line at 572: %s', (_name, tree, purpose, expected) => {
    const t = tree();
    expect(said(sceneOf(t).standing(byId(t, 'row'), IPHONE, { ...purpose, keyboardTop: wda(572) }))).toEqual(expected);
  });
});

describe('Scene.standing — the purpose names the answer\'s union', () => {
  it('the pixel purpose answers a PixelStanding (its band, bar and reach always there, its own cut at a bar); both stops a Standing; the tap a Standing never `clipped`', () => {
    const root = node({ rect: box(402, 874) });
    const scene = sceneOf(root);
    expectTypeOf(scene.standing(root, undefined, { of: 'pixel', reads: WHOLE, glyphs: true })).toEqualTypeOf<PixelStanding>();
    expectTypeOf(scene.standing(root, undefined, PLAIN)).toEqualTypeOf<Standing>();
    expectTypeOf(scene.standing(root, undefined, FULLY)).toEqualTypeOf<Standing>();
    expectTypeOf(scene.standing(root, undefined, { of: 'tap' })).toEqualTypeOf<TapStanding>();
    // @ts-expect-error
    void (() => scene.standing(root, { box: root.rect, boxes: [root.rect] }, { of: 'pixel', reads: WHOLE, glyphs: true }));
    expectTypeOf<TapStanding['kind']>().toEqualTypeOf<'reachable' | 'offScreen' | 'systemBar' | 'cut' | 'covered' | 'underKeyboard'>();
    expectTypeOf<Extract<TapStanding, { kind: 'reachable' }>>().toEqualTypeOf<Extract<Standing, { kind: 'reachable' }>>();
    expectTypeOf<Extract<PixelStanding, { kind: 'cut' }>['bar']>().toEqualTypeOf<{ readonly edge: 'bottom'; readonly top: number }>();
    expectTypeOf<Extract<PixelStanding, { kind: 'covered' }>['cover']>().toEqualTypeOf<Cover>();
    expectTypeOf<Extract<PixelStanding, { kind: 'systemBar' }>['band']>().toEqualTypeOf<Rect>();
    expectTypeOf<Extract<PixelStanding, { kind: 'underKeyboard' }>['band']>().toEqualTypeOf<Rect>();
    expectTypeOf<PixelStanding['kind']>().toEqualTypeOf<'reachable' | 'offScreen' | 'systemBar' | 'cut' | 'covered' | 'underKeyboard'>();
    expectTypeOf<Extract<PixelStanding, { kind: 'offScreen' }>['remedy']['of']>().toEqualTypeOf<'presented' | 'scroll'>();
  });
});

describe('farEdgeFrames — the far edge\'s frames, cut beside the rule that sets band', () => {
  const UPRIGHT = box(1080, 2220);
  const TURNED = box(2220, 1080);
  const ANDROID: UsableScreen = usable({ box: UPRIGHT, boxes: [UPRIGHT], statusBand: 66, navigationBand: 2154 });
  const rowAt = (y: number, height: number, purpose: TouchPurpose, screen: UsableScreen = ANDROID): Standing => {
    const r = node({ role: 'button', identifier: 'row', rect: { x: 0, y, width: 1080, height } });
    return sceneOf(node({ role: 'container', rect: UPRIGHT, children: [r] })).standing(r, screen, purpose);
  };
  const BELOW_STATUS = { x: 0, y: 66, width: 1080, height: 2154 };

  it('no bands, no cover, no best: every box as it is', () => {
    expect(farEdgeFrames(usable({ box: UPRIGHT, boxes: [UPRIGHT, TURNED] }), undefined)).toEqual({ frames: [UPRIGHT, TURNED], uncutFrames: [UPRIGHT, TURNED] });
  });
  it('each box below the status band on its own shape: the upright box cut, the turned one (landscape) not', () => {
    const screen: UsableScreen = usable({ box: UPRIGHT, boxes: [UPRIGHT, TURNED], statusBand: 66 });
    expect(farEdgeFrames(screen, undefined)).toEqual({ frames: [BELOW_STATUS, TURNED], uncutFrames: [BELOW_STATUS, TURNED] });
  });
  it('above an applied cover: the first box\'s x, y and width, the cover\'s top y as the HEIGHT (not the top less the box\'s y), below the status band', () => {
    const lowered = { x: 0, y: 100, width: 402, height: 874 };
    expect(farEdgeFrames(usable({ box: lowered, boxes: [lowered] }), undefined, { width: 402, height: 500 }).frames).toEqual([{ x: 0, y: 100, width: 402, height: 500 }]);
    expect(farEdgeFrames(IPHONE, undefined, { width: 402, height: 500 }).frames).toEqual([{ x: 0, y: 62, width: 402, height: 438 }]);
  });
  it('a cover leaving nothing above it (no `above`): every box, uncut by the keyboard', () => {
    const screen: UsableScreen = usable({ box: UPRIGHT, boxes: [UPRIGHT, TURNED], statusBand: 66 });
    expect(farEdgeFrames(screen, undefined, undefined).frames).toEqual([BELOW_STATUS, TURNED]);
  });
  it('a `fully` stop the navigation band\'s REGION refused (a row across its top, its centre clear): the frames cut above the band too, the short-of frames not', () => {
    const best = rowAt(2100, 100, FULLY);
    expect(said(best)).toMatchObject({ kind: 'systemBar', bar: { edge: 'bottom', top: 2154 }, band: { x: 0, y: 2154, width: 1080, height: 66 } });
    expect(farEdgeFrames(ANDROID, best)).toEqual({ frames: [{ x: 0, y: 66, width: 1080, height: 2088 }], uncutFrames: [BELOW_STATUS] });
  });
  it('no navigation cut for any other standing: the same row\'s plain stop (reachable), a centre in the band (no region), a `fully` region at the TOP', () => {
    const uncut = { frames: [BELOW_STATUS], uncutFrames: [BELOW_STATUS] };
    expect(farEdgeFrames(ANDROID, rowAt(2100, 100, PLAIN))).toEqual(uncut);
    const centreIn = rowAt(2160, 50, FULLY);
    expect(said(centreIn)).toMatchObject({ kind: 'systemBar', bar: { edge: 'bottom' } });
    expect(farEdgeFrames(ANDROID, centreIn)).toEqual(uncut);
    const top = rowAt(40, 200, FULLY);
    expect(said(top)).toMatchObject({ kind: 'systemBar', bar: { edge: 'top' }, band: { x: 0, y: 0, width: 1080, height: 66 } });
    expect(farEdgeFrames(ANDROID, top)).toEqual(uncut);
  });
  it('two boxes: the navigation band cut on the FIRST box\'s shape — a landscape first box cuts neither, the upright second box included', () => {
    const wide = box(1000, 600);
    const tall = box(600, 1000);
    const screen: UsableScreen = usable({ box: wide, boxes: [wide, tall], navigationBand: 900 });
    const best = rowAt(2100, 100, FULLY);
    expect(farEdgeFrames(screen, best)).toEqual({ frames: [wide, tall], uncutFrames: [wide, tall] });
    expect(farEdgeFrames(usable({ box: tall, boxes: [tall], navigationBand: 900 }), best).frames).toEqual([{ x: 0, y: 0, width: 600, height: 900 }]);
  });
});

describe('sceneOf — derived once', () => {
  it('its draw order and its clip facts are each derived once, whoever asks', async () => {
    const scene = sceneOf(await swiftIdb());
    expect(scene.order).toBe(scene.order);
    expect(scene.clips).toBe(scene.clips);
  });
});

describe('sceneOf(tree).clips.inScroller over every fixture — known on every nested tree, unknown on every idb flat list', () => {
  it('every node of every nested fixture is known; every node of every idb fixture is not', async () => {
    const nested: [string, UiNode][] = [];
    for (const f of (await readdir(new URL('../fixtures/', import.meta.url))).filter((f) => f.startsWith('wda-source')).sort()) nested.push([f, parseWdaSource(await fixture(f))]);
    for (const [k, v] of Object.entries(JSON.parse(await fixture('android-ui-snapshot-compose.json')).screens)) nested.push([`android ${k}`, v as UiNode]);
    for (const [k, xml] of Object.entries({ ...COMPOSE, ...CLASSIC_VIEWS, SETTINGS_ROW_SLIVER, SWIFT_ANDROID })) nested.push([`uiautomator ${k}`, parseDump(xml)]);
    const flat: [string, UiNode][] = [
      ['continue', await swiftIdb()],
      ['number pad', await idbAt('idb-swift-form-number-pad.json', 'elements')],
      ...(await Promise.all(Object.keys(JSON.parse(await fixture('idb-modal-listed-before-content.json')).screens).map(async (k) => [`modal ${k}`, await idbAt('idb-modal-listed-before-content.json', 'screens', k)] as [string, UiNode]))),
      ...(await Promise.all(Object.keys(JSON.parse(await fixture('idb-swift-form-scrolled-under-top-bar.json')).positions).map(async (k) => [`top bar ${k}`, await idbAt('idb-swift-form-scrolled-under-top-bar.json', 'positions', k)] as [string, UiNode]))),
    ];
    const unknown = nested.flatMap(([name, t]) => [...everyNode(t)].filter((n) => sceneOf(t).clips.inScroller(n) === undefined).map((n) => `${name} ${n.role}`));
    const known = flat.flatMap(([name, t]) => [...everyNode(t)].filter((n) => sceneOf(t).clips.inScroller(n) !== undefined).map((n) => `${name} ${n.role}`));
    expect({ unknown, known }).toEqual({ unknown: [], known: [] });
    const answers = nested.flatMap(([, t]) => [...everyNode(t)].map((n) => sceneOf(t).clips.inScroller(n)));
    expect([answers.includes(true), answers.includes(false), flat.length]).toEqual([true, true, 10]);
  });
});

describe('sceneOf(tree).clips.inScroller — the dialect asked of draw order (dialect.ts#TreeDialect.ancestry)', () => {
  it("idb's flat list cannot say; a nested tree can", async () => {
    const flat = await swiftIdb();
    expect(sceneOf(flat).clips.inScroller(byId(flat, 'swift_payment.form.priority_select'))).toBeUndefined();
    const android = parseDump(SWIFT_ANDROID);
    expect(sceneOf(android).clips.inScroller(byId(android, 'Payment details'))).toBe(true);
    expect(sceneOf(android).clips.inScroller(byId(android, 'swift_payment.form.continue_button'))).toBe(false);
  });
});

describe('Scene.standing — a centre under idb\'s band line is under the keyboard (D2)', () => {
  const pad = async (y: number) => {
    const t = parseIdbDescribeAll(JSON.stringify(JSON.parse(await fixture('idb-swift-form-number-pad.json')).elements));
    const row = byId(t, 'swift_payment.form.value_date_select');
    (row as { rect: Rect }).rect = { ...row.rect, y };
    return { t, row };
  };
  it('the 589–596 strip between the band\'s top and the keys: centre (201,591), under no key — the tap and the plain stop: under the keyboard; with no line, reachable (the residual D2 closes)', async () => {
    const { t, row } = await pad(565);
    expect(said(sceneOf(t).standing(row, IPHONE, TAP))).toEqual({ kind: 'reachable', at: { x: 201, y: 591 } });
    expect(said(sceneOf(t).standing(row, IPHONE, { ...TAP, keyboardTop: idb(589) }))).toEqual({ kind: 'underKeyboard', top: 589, witnessed: false });
    expect(said(sceneOf(t).standing(row, IPHONE, { ...PLAIN, keyboardTop: idb(589) }))).toEqual({ kind: 'underKeyboard', top: 589, witnessed: false });
    expect(said(sceneOf(t).standing(row, IPHONE, { ...FULLY, keyboardTop: idb(589) }))).toEqual({ kind: 'clipped', edges: ['bottom'] });
  });
  it('a centre under a key (`5`): under the keyboard, the key named by no kind — no tap moved above it either', async () => {
    const { t, row } = await pad(640);
    expect(said(sceneOf(t).standing(row, IPHONE, TAP))).toMatchObject({ kind: 'covered', cover: '5' });
    const tap = sceneOf(t).standing(row, IPHONE, { ...TAP, keyboardTop: idb(589) });
    expect(said(tap)).toEqual({ kind: 'underKeyboard', top: 589, witnessed: false });
    expect(tap.facts.covers).toEqual([]);
    expect(tap.facts.screen).toEqual({ x: 0, y: 62, width: 402, height: 527 });
    expect(said(sceneOf(t).standing(row, IPHONE, { ...PLAIN, keyboardTop: idb(589) }))).toEqual({ kind: 'underKeyboard', top: 589, witnessed: false });
  });
  it('the same centre under a WITNESSED line: the plain stop stays on it (the guard hides the keyboard); the tap is judged as with no line', async () => {
    const { t, row } = await pad(565);
    expect(said(sceneOf(t).standing(row, IPHONE, { ...PLAIN, keyboardTop: wda(589) }))).toEqual({ kind: 'reachable', at: { x: 201, y: 591 } });
    expect(said(sceneOf(t).standing(row, IPHONE, { ...TAP, keyboardTop: wda(589) }))).toEqual(said(sceneOf(t).standing(row, IPHONE, TAP)));
  });
  it('a centre above the line, covered by the lifted CONTINUE: covered, nothing above the keyboard shows', async () => {
    const { t, row } = await pad(545);
    const s = sceneOf(t).standing(row, IPHONE, { ...TAP, keyboardTop: idb(589) });
    expect(said(s)).toEqual({ kind: 'covered', cover: 'swift_payment.form.continue_button' });
    expect(s.kind === 'covered' && s.aboveKeyboard).toBe(true);
    expect(said(sceneOf(t).standing(row, IPHONE, { ...PLAIN, keyboardTop: idb(589) }))).toEqual({ kind: 'covered', cover: 'swift_payment.form.continue_button' });
  });
  it('the owner\'s decision: a centre under the band is refused even with a large piece above it — a row 520–680 (centre (201,600) under key `K`), 362x70 of it above the band: moved without the line, under the keyboard with it', () => {
    const el = (type: string, AXLabel: string | null, x: number, y: number, width: number, height: number, AXUniqueId: string | null = null) => ({ type, AXLabel, AXUniqueId, frame: { x, y, width, height } });
    const t = parseIdbDescribeAll(
      JSON.stringify([
        el('Application', 'App', 0, 0, 402, 874),
        el('Button', 'Row', 20, 520, 362, 160, 'tall'),
        el('Button', 'K', 180, 594, 44, 40),
        ...['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'].map((k, i) => el('Button', k, 2 + 40 * i, 640, 38, 46)),
        el('Other', null, 0, 590, 402, 284),
      ]),
    );
    const row = byId(t, 'tall');
    const without = sceneOf(t).standing(row, IPHONE, TAP);
    expect(without.kind === 'reachable' && without.moved !== undefined).toBe(true);
    const s = sceneOf(t).standing(row, IPHONE, { ...TAP, keyboardTop: idb(590) });
    expect(said(s)).toEqual({ kind: 'underKeyboard', top: 590, witnessed: false });
    expect(s.facts.screen).toEqual({ x: 0, y: 62, width: 402, height: 528 });
  });
  it('a centre above the line and clear: reachable at it, whatever lies under the line', async () => {
    const { t } = await pad(545);
    const iban = byId(t, 'IBAN*');
    expect(said(sceneOf(t).standing(iban, IPHONE, { ...TAP, keyboardTop: idb(589) }))).toEqual(said(sceneOf(t).standing(iban, IPHONE, TAP)));
  });
});

describe('the presented remedy\'s cover — the one scroll_until\'s `presented` stop records for a target beneath a screen presented over its own in the frame (ADR 0018)', () => {
  const screens = stackedLayers;
  const at = (tree: UiNode, r: Rect): UiNode => [...everyNode(tree)].find((n) => JSON.stringify(n.rect) === JSON.stringify(r))!;
  const remedyOf = (s: Standing | PixelStanding) => (s.kind === 'reachable' ? undefined : s.remedy);
  const named = (s: Standing | PixelStanding) => {
    const r = remedyOf(s);
    return r?.of === 'presented' ? { ...r, cover: r.cover?.node } : r;
  };
  it('covered: the cover over its centre, whichever surface is presented (the modal\'s card over the dim)', async () => {
    const tree = (await screens()).finportalForgot;
    const title = [...everyNode(tree)].find((n) => n.identifier === 'login_title')!;
    const standing = sceneOf(tree).standing(title, IPHONE, TAP);
    expect(named(standing)).toEqual({ of: 'presented', cover: [...everyNode(tree)].find((n) => n.identifier === 'forgot_modal') });
    expect(remedyOf(standing)).toMatchObject({ cover: standing.kind === 'covered' ? standing.cover : 'not covered' });
  });
  it('any other kind: the last presented surface among its covers — the header under the status bar names the modal\'s dim', async () => {
    const tree = (await screens()).finportalForgot;
    const header = at(tree, { x: 0, y: 0, width: 402, height: 102 });
    const standing = sceneOf(tree).standing(header, IPHONE, TAP);
    expect(standing.kind).toBe('systemBar');
    expect(named(standing)).toEqual({ of: 'presented', cover: [...everyNode(tree)].find((n) => n.identifier === 'forgot_overlay') });
  });
  it('judged of the node alone — nothing of the presented screen over what shows of it: the presented remedy, no cover (scroll_until\'s stroke asks it at its touch-down)', () => {
    const full = (children: UiNode[]) => node({ role: 'container', rect: box(402, 874), children });
    const target = node({ role: 'button', identifier: 't', rect: { x: 24, y: -300, width: 354, height: 52 } });
    const sheet = node({ role: 'scrollable', rect: { x: 0, y: 500, width: 402, height: 374 }, children: [node({ role: 'button', identifier: 'opt', label: 'Option', rect: { x: 20, y: 520, width: 362, height: 50 } })] });
    const tree = full([full([full([node({ role: 'scrollable', rect: box(402, 874), children: [target] })]), full([sheet])])]);
    expect(remedyOf(sceneOf(tree).standing(target, IPHONE, TAP))).toEqual({ of: 'presented' });
    const row = node({ role: 'button', identifier: 'row', rect: { x: 24, y: 200, width: 354, height: 52 } });
    const over = node({ role: 'button', identifier: 'over', rect: { x: 0, y: 190, width: 402, height: 80 } });
    const covered = full([full([full([node({ role: 'scrollable', rect: box(402, 874), children: [row] }), over]), full([sheet])])]);
    const standing = sceneOf(covered).standing(row, IPHONE, TAP);
    expect({ kind: standing.kind, remedy: remedyOf(standing) }).toEqual({ kind: 'covered', remedy: { of: 'presented' } });
  });
  it('under no presented screen: another remedy, whatever the kind — the same header on the login screen with no modal', async () => {
    const tree = (await screens()).finportalLogin;
    const header = at(tree, { x: 0, y: 0, width: 402, height: 102 });
    const standing = sceneOf(tree).standing(header, IPHONE, TAP);
    expect(standing.kind).toBe('systemBar');
    expect(remedyOf(standing)?.of).not.toBe('presented');
  });
});

describe('Scene.standing for the pixel assert — off the screen', () => {

  it('a row wholly below a 402x874 screen: off the screen, its box quoted — for the colour and the ocr reader alike', () => {
    const row = node({ role: 'button', identifier: 'row', rect: { x: 24, y: 1209, width: 354, height: 52 } });
    const t = node({ role: 'container', rect: box(402, 874), children: [node({ role: 'scrollable', rect: box(402, 874), children: [row] })] });
    for (const purpose of [COLOUR(row), OCR(row)]) {
      expect(said(sceneOf(t).standing(row, IPHONE, purpose))).toEqual({ kind: 'offScreen', box: box(402, 874) });
    }
  });

  it('idb\'s keyboard band first, as ADR 0010 orders it: a row at 24,873 354x52, a 1-pt sliver on the screen under idb\'s band from y 590, is under the keyboard — not the thin sliver — for the colour and the ocr reader', () => {
    const row = node({ role: 'button', identifier: 'row', rect: { x: 24, y: 873, width: 354, height: 52 } });
    const t = node({ role: 'container', rect: box(402, 874), children: [node({ role: 'scrollable', rect: box(402, 874), children: [row] })] });
    for (const purpose of [COLOUR(row, idb(590)), OCR(row, idb(590))]) {
      expect(said(sceneOf(t).standing(row, IPHONE, purpose))).toEqual({ kind: 'underKeyboard', top: 590, witnessed: false, band: { x: 0, y: 590, width: 402, height: 284 } });
    }
  });

  it('on a root of no area (no device size): the box is the largest node, and a bar laid past it is measured, not judged off the screen', () => {
    const bar = node({ role: 'button', identifier: 'bar', rect: { x: 0, y: 2000, width: 1080, height: 154 } });
    const t = node({ role: 'container', rect: { x: 0, y: 0, width: 0, height: 0 }, children: [node({ role: 'container', rect: { x: 0, y: 66, width: 1080, height: 1934 } }), bar] });
    expect(sceneOf(t).standing(bar, undefined, { of: 'pixel', reads: WHOLE, glyphs: false }).kind).toBe('reachable');
  });

  it('a rect of no area on the screen is judged by its place: a 926x0 row on the navigation bar\'s top edge in a list flush with it is cut there, not off the screen', () => {
    const row = node({ role: 'other', identifier: 'row', rect: { x: 154, y: 2154, width: 926, height: 0 } });
    const list = node({ role: 'scrollable', clipsDescendants: true, rect: { x: 0, y: 737, width: 1080, height: 1417 }, children: [node({ identifier: 'filler', rect: { x: 0, y: 800, width: 1080, height: 100 } }), row] });
    const t = node({ role: 'container', rect: box(1080, 2220), children: [list] });
    expect(sceneOf(t).standing(row, PIXEL_NAV, { of: 'pixel', reads: WHOLE, glyphs: true }).kind).toBe('cut');
  });
});

describe('Scene.standing — the drawn frame: what of a node its scroll views draw, on a tree of unclipped frames (WDA\'s)', () => {
  const r = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
  const wdaRoot = (children: UiNode[]): UiNode => ({ ...node({ role: 'container', rect: box(402, 874), children }), unclippedFrames: true });
  /** SYNTHETIC: the at-rest SWIFT form's shape under WDA. */
  const atRest = (...extra: UiNode[]) => {
    const name = node({ role: 'textfield', identifier: 'payee_name_input', rect: r(24, 801, 354, 52) });
    const street = node({ role: 'textfield', identifier: 'payee_street_input', rect: r(24, 869, 354, 52) });
    const form = node({ role: 'scrollable', identifier: 'form', rect: r(0, 0, 402, 780), children: [node({ role: 'other', rect: r(24, 801, 354, 52), children: [name] }), street, ...extra] });
    const tree = wdaRoot([form, node({ role: 'button', identifier: 'continue', label: 'Continue to summary', rect: r(24, 780, 354, 44) })]);
    return { tree, name, street, form };
  };
  const ALL: readonly Purpose[] = [TAP, PLAIN, FULLY];

  it('payee_name_input, wholly below its scroll view, its centre on the screen: off the screen for the tap and both stops — outside the form, nothing of it drawn', () => {
    const { tree, name } = atRest();
    for (const purpose of ALL) {
      expect(said(sceneOf(tree).standing(name, IPHONE, purpose as TouchPurpose))).toEqual({ kind: 'offScreen', at: { x: 201, y: 827 }, visible: 0, scroller: 'form' });
    }
    expect(sceneOf(tree).standing(name, IPHONE, ALL[0] as TouchPurpose).facts).toMatchObject({ drawn: { x: 0, y: 0, width: 402, height: 780 }, listedWhereItLies: true });
  });

  it('payee_street_input, 5 pt on the screen and none in its scroll view: the colour and the ocr reader judge it outside the form, not measured', () => {
    const { tree, street } = atRest();
    for (const purpose of [COLOUR(street), OCR(street)]) {
      expect(said(sceneOf(tree).standing(street, IPHONE, purpose))).toEqual({ kind: 'offScreen', box: box(402, 874), scroller: 'form' });
    }
  });

  it('off the screen is judged first: a row below the screen and below its scroll view is off the screen, no scroll view named', () => {
    const below = node({ role: 'button', identifier: 'below', rect: r(24, 1000, 354, 52) });
    const { tree } = atRest(below);
    expect(said(sceneOf(tree).standing(below, IPHONE, TAP))).toEqual({ kind: 'offScreen', at: { x: 201, y: 1026 }, visible: 0 });
    expect(said(sceneOf(tree).standing(below, IPHONE, COLOUR(below)))).toEqual({ kind: 'offScreen', box: box(402, 874) });
  });

  it('a row across the scroll view\'s edge, its centre outside it: the tap and the plain stop refuse it as the screen\'s edge would, what shows counted in the drawn part; fully: clipped at that edge', () => {
    const across = node({ role: 'button', identifier: 'across', rect: r(24, 760, 354, 60) });
    const { tree } = atRest(across);
    for (const purpose of [TAP, PLAIN]) {
      expect(said(sceneOf(tree).standing(across, IPHONE, purpose))).toEqual({ kind: 'offScreen', at: { x: 201, y: 790 }, visible: 20 / 60, scroller: 'form' });
    }
    const inside = node({ role: 'button', identifier: 'inside', rect: r(24, 720, 354, 70) });
    const t2 = atRest(inside).tree;
    expect(said(sceneOf(t2).standing(inside, IPHONE, TAP))).toEqual({ kind: 'reachable', at: { x: 201, y: 755 } });
    expect(said(sceneOf(t2).standing(inside, IPHONE, PLAIN))).toEqual({ kind: 'reachable', at: { x: 201, y: 755 } });
    expect(said(sceneOf(t2).standing(inside, IPHONE, FULLY))).toEqual({ kind: 'clipped', edges: ['bottom'] });
    expect(sceneOf(t2).standing(inside, IPHONE, PLAIN).facts.visible).toBeCloseTo(60 / 70);
  });

  it('one region for the judge and the sampler: what lies over only the UNDRAWN part covers nothing drawn — the tap, both stops and the colour and ocr asserts agree on the same node', () => {
    const tall = node({ role: 'button', identifier: 'tall_row', rect: r(24, 600, 354, 240) });
    const t1 = atRest(tall).tree;
    expect(said(sceneOf(t1).standing(tall, IPHONE, TAP))).toEqual({ kind: 'reachable', at: { x: 201, y: 720 } });
    expect(said(sceneOf(t1).standing(tall, IPHONE, PLAIN))).toEqual({ kind: 'reachable', at: { x: 201, y: 720 } });
    expect(said(sceneOf(t1).standing(tall, IPHONE, FULLY))).toEqual({ kind: 'clipped', edges: ['bottom'] });
    for (const reader of [COLOUR(tall), OCR(tall)]) expect(sceneOf(t1).standing(tall, IPHONE, reader).kind).toBe('reachable');
    const top30 = node({ role: 'button', identifier: 'top30', rect: r(24, 90, 100, 54) });
    const above = node({ role: 'button', identifier: 'above', rect: r(24, 62, 100, 54) });
    const t2 = wdaRoot([node({ role: 'scrollable', rect: r(0, 116, 402, 664), children: [top30, above] })]);
    for (const reader of [COLOUR(top30), OCR(top30)]) expect(sceneOf(t2).standing(top30, IPHONE, reader).kind).toBe('reachable');
    const cardB = node({ role: 'button', identifier: 'card_b', rect: r(340, 570, 300, 80) });
    const peek = node({ role: 'button', identifier: 'card_peek', rect: r(390, 570, 300, 80) });
    const t3 = wdaRoot([node({ role: 'scrollable', rect: r(0, 0, 402, 780), children: [node({ role: 'scrollable', rect: r(24, 560, 354, 100), children: [cardB, peek] })] })]);
    expect(said(sceneOf(t3).standing(cardB, IPHONE, COLOUR(cardB)))).toMatchObject({ kind: 'reachable' });
    const t4 = atRest(tall, node({ role: 'button', identifier: 'over', label: 'Over', rect: r(24, 700, 354, 60) })).tree;
    expect(said(sceneOf(t4).standing(tall, IPHONE, COLOUR(tall)))).toMatchObject({ kind: 'covered', cover: 'over' });
  });

  it('the pushed SWIFT form, as WDA dumps it: details_toggle 342,749 36x36 runs past its form\'s 780 onto CONTINUE — the plain stop and the ocr assert both measure its drawn part, fully: true is clipped at that edge', async () => {
    const tree = parseWdaSource(await fixture('wda-capture-swift-form-pushed.json'));
    const toggle = byId(tree, 'swift_payment.form.details_toggle');
    expect(sceneOf(tree).standing(toggle, IPHONE, PLAIN).kind).toBe('reachable');
    expect(said(sceneOf(tree).standing(toggle, IPHONE, FULLY))).toEqual({ kind: 'clipped', edges: ['bottom'] });
    expect(sceneOf(tree).standing(toggle, IPHONE, OCR(toggle)).kind).toBe('reachable');
  });

  it('the thin sliver at the scroll view\'s edge as at the screen\'s, the same slack: 2 pt drawn above 780 is too thin for the ocr crop, 3 pt is measured', () => {
    const two = node({ role: 'button', identifier: 'two', rect: r(24, 778, 354, 52) });
    const three = node({ role: 'button', identifier: 'three', rect: r(24, 777, 354, 52) });
    const { tree } = atRest(two, three);
    const sliver = sceneOf(tree).standing(two, IPHONE, OCR(two));
    expect(said(sliver)).toEqual({ kind: 'offScreen', box: box(402, 874), scroller: 'form' });
    expect(sliver.kind === 'offScreen' && 'sliver' in sliver && sliver.sliver).toEqual(r(24, 778, 354, 2));
    expect(sceneOf(tree).standing(three, IPHONE, OCR(three)).kind).toBe('reachable');
  });

  it('the country sheet\'s list ending at 811: its row `Ukraine` 31,825 340x43 is judged outside the list by every verb', () => {
    const ukraine = node({ role: 'button', identifier: 'Ukraine', rect: r(31, 825, 340, 43) });
    const list = node({ role: 'scrollable', identifier: 'countries', rect: r(31, 456, 340, 355), children: [node({ role: 'button', identifier: 'Uganda', rect: r(31, 768, 340, 43) }), ukraine] });
    const tree = wdaRoot([node({ role: 'other', rect: r(0, 400, 402, 474), children: [list] })]);
    for (const purpose of ALL) expect(sceneOf(tree).standing(ukraine, IPHONE, purpose as TouchPurpose)).toMatchObject({ kind: 'offScreen', scroller: list, remedy: { of: 'scroll' } });
    expect(sceneOf(tree).standing(ukraine, IPHONE, COLOUR(ukraine))).toMatchObject({ kind: 'offScreen', scroller: list, remedy: { of: 'scroll' } });
    expect(sceneOf(tree).standing(byId(tree, 'Uganda'), IPHONE, TAP).kind).toBe('reachable');
  });

  it('the frame is cut whatever the dialect (lab note LE1): WDA\'s parser marks its root unclipped, uiautomator\'s does not, and an Android web view and a list with scrollable="false" (no clipsDescendants anywhere) still draw nothing of a row past their frame', async () => {
    expect(parseWdaSource(await fixture('wda-capture-swift-form-pushed.json')).unclippedFrames).toBe(true);
    const android = parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
      <node class="android.webkit.WebView" scrollable="false" resource-id="web" bounds="[0,200][1080,1600]">
        <node class="android.view.View" text="In page" resource-id="inpage" bounds="[60,400][1020,520]" />
        <node class="android.view.View" text="Past page" resource-id="pastpage" bounds="[60,1650][1020,1770]" />
      </node>
      <node class="android.widget.ListView" scrollable="false" resource-id="fits" bounds="[0,1800][1080,2000]">
        <node class="android.widget.TextView" text="Fits row" resource-id="fitsrow" bounds="[0,1950][1080,2100]" />
      </node></node></hierarchy>`);
    expect(android.unclippedFrames).toBeUndefined();
    const scene = sceneOf(android);
    for (const [id, scroller, visible] of [['pastpage', 'web', 0], ['fitsrow', 'fits', 50 / 150]] as const) {
      const n = byId(android, id);
      expect(toldFrame(scene.clips.drawnIn(n))?.frame).toEqual(byId(android, scroller).rect);
      expect(said(scene.standing(n, PIXEL, TAP))).toEqual({ kind: 'offScreen', at: tapPoint(n), visible, scroller });
      expect(said(scene.standing(n, PIXEL, COLOUR(n)))).toMatchObject(visible === 0 ? { kind: 'offScreen', scroller } : { kind: 'reachable' });
    }
    expect(scene.pixelRegion(byId(android, 'fitsrow'), PIXEL)).toEqual({ x: 0, y: 1950, width: 1080, height: 50 });
  });

  it('a centre outside its scroll view and under a WITNESSED keyboard line is no stop: the plain and the fully stop judge it short of a stop — outside the scroll view, clipped at its edge (a stroke brings it up), never "visible, its centre clear"', () => {
    const deep = node({ role: 'button', identifier: 'deep', rect: r(230, 480, 141, 180) });
    const tree = wdaRoot([node({ role: 'scrollable', identifier: 'login', rect: r(0, 0, 402, 500), children: [node({ role: 'button', identifier: 'top', rect: r(36, 200, 330, 52) }), deep] })]);
    expect(sceneOf(tree).standing(deep, IPHONE, { of: 'stop', keyboardTop: wda(566) })).toMatchObject({ kind: 'offScreen', scroller: { identifier: 'login' } });
    expect(said(sceneOf(tree).standing(deep, IPHONE, { of: 'fully', keyboardTop: wda(566) }))).toEqual({ kind: 'clipped', edges: ['bottom'] });
  });

  it('a scroll view laid out above the keyboard (ending at its line, 566): a covered field\'s tap is moved to a piece still said to lie above the soft keyboard', () => {
    const field = node({ role: 'textfield', identifier: 'code', rect: r(36, 300, 330, 100) });
    const scroll = node({ role: 'scrollable', rect: r(0, 0, 402, 566), children: [field, node({ role: 'button', label: 'Show', rect: r(36, 340, 330, 52) })] });
    const tree = wdaRoot([scroll]);
    expect(said(sceneOf(tree).standing(field, IPHONE, { of: 'tap', keyboardTop: wda(566) }))).toMatchObject({ kind: 'reachable', moved: { aboveKeyboard: true } });
  });

  it('unchanged where nothing scrolls or no scroll view is listed: the same rows on a tree with nothing that scrolls and on idb\'s flat list; Android\'s dialect (a clipsDescendants scroller) is cut as WDA\'s is (lab note LE1)', () => {
    const { tree, name, street } = atRest();
    const [form, bar] = tree.children;
    const plain = wdaRoot([node({ role: 'other', rect: form.rect, children: form.children }), bar]);
    const android = node({ role: 'container', rect: box(402, 874), children: [{ ...form, clipsDescendants: true as const }, bar] });
    const flat = { ...node({ role: 'container', rect: box(402, 874), children: [form, ...form.children, name, street, bar] }), flatList: true as const };
    expect(said(sceneOf(plain).standing(name, IPHONE, TAP))).toEqual({ kind: 'reachable', at: { x: 201, y: 827 } });
    expect(said(sceneOf(flat).standing(name, IPHONE, TAP))).toEqual({ kind: 'covered', cover: 'continue' });
    for (const t of [plain, flat]) {
      for (const purpose of [PLAIN, FULLY]) expect(sceneOf(t).standing(name, IPHONE, purpose).kind).not.toBe('offScreen');
      expect(sceneOf(t).standing(street, IPHONE, COLOUR(street)).kind).toBe(t === flat ? 'covered' : 'reachable');
    }
    for (const purpose of ALL) expect(said(sceneOf(android).standing(name, IPHONE, purpose as TouchPurpose))).toEqual({ kind: 'offScreen', at: { x: 201, y: 827 }, visible: 0, scroller: 'form' });
    expect(said(sceneOf(android).standing(street, IPHONE, COLOUR(street)))).toEqual({ kind: 'offScreen', box: box(402, 874), scroller: 'form' });
  });
});

/**
 * Real captures of the lab app:
 * docs/bugs/2026-10-16-lab-android-uiautomator-bounds-past-the-scroll-container-read-as-drawn.md
 */
describe('Scene.standing — the drawn frame on Android: bounds uiautomator did not cut to their scroll container (lab note LE1)', () => {
  const lab = async (cell: string): Promise<UiNode> => parseDump(await fixture(`truth/android-averi_lab-api33/${cell}.xml`));
  const LOWER: Rect = { x: 0, y: 1046, width: 1080, height: 495 };
  const CAROUSEL: Rect = { x: 66, y: 380, width: 948, height: 234 };

  it('scroll-bounded S, its centre (541,1563) below `lower`: drawn in `lower` alone — the tap and the plain stop refuse it outside `lower`, 22 of its 88 px drawn; fully: true clipped at `lower`\'s bottom', async () => {
    const tree = await lab('scroll-bounded');
    const s = byId(tree, 'lab.scroll-bounded.S');
    const scene = sceneOf(tree);
    expect(scene.clips.drawnIn(s)).toMatchObject({ frame: LOWER, scrollers: [{ rect: LOWER }], listedWhereItLies: false });
    for (const purpose of [TAP, PLAIN] as const) {
      const standing = scene.standing(s, PIXEL, purpose);
      expect(standing).toMatchObject({ kind: 'offScreen', at: { x: 541, y: 1563 }, scroller: { rect: LOWER } });
      expect(standing.facts.visible).toBeCloseTo(22 / 88);
      expect(standing.facts.drawn).toEqual(LOWER);
      expect(standing.facts.listedWhereItLies).toBeUndefined();
    }
    expect(scene.standing(s, PIXEL, FULLY)).toMatchObject({ kind: 'clipped', edges: ['bottom'], byScrollView: { edges: ['bottom'], scroller: { rect: LOWER } } });
  });

  it('scroll-bounded P, dumped whole past `upper`\'s 908: the plain stop and the tap at its drawn centre; fully: true clipped at `upper`\'s bottom', async () => {
    const tree = await lab('scroll-bounded');
    const p = byId(tree, 'lab.scroll-bounded.P');
    const scene = sceneOf(tree);
    expect(said(scene.standing(p, PIXEL, TAP))).toEqual({ kind: 'reachable', at: tapPoint(p) });
    expect(said(scene.standing(p, PIXEL, PLAIN))).toEqual({ kind: 'reachable', at: tapPoint(p) });
    expect(scene.standing(p, PIXEL, FULLY)).toMatchObject({ kind: 'clipped', edges: ['bottom'], byScrollView: { edges: ['bottom'], scroller: { rect: { x: 0, y: 303, width: 1080, height: 605 } } } });
  });

  it('carousel-in-list C, nothing of it drawn in its carousel: the tap and both stops refuse it outside the carousel; the colour fails closed, never measuring the page\'s background', async () => {
    const tree = await lab('carousel-in-list');
    const c = byId(tree, 'lab.carousel-in-list.C');
    const scene = sceneOf(tree);
    expect(toldFrame(scene.clips.drawnIn(c))?.frame).toEqual(CAROUSEL);
    for (const purpose of [TAP, PLAIN, FULLY] as const) expect(scene.standing(c, PIXEL, purpose)).toMatchObject({ kind: 'offScreen', scroller: { rect: CAROUSEL } });
    expect(scene.standing(c, PIXEL, COLOUR(c))).toMatchObject({ kind: 'offScreen', scroller: { rect: CAROUSEL } });
  });

  it('a no-op where uiautomator did cut: over every Android capture, what of each node its scroll views draw is its whole rect, but for the rects measured past their scroll view', async () => {
    const root = new URL('../fixtures/', import.meta.url);
    const files = (await readdir(root, { recursive: true })).filter((f) => f.endsWith('.xml')).sort();
    const trees: [string, UiNode][] = [];
    for (const f of files) trees.push([f, parseDump(await readFile(new URL(f, root), 'utf8'))]);
    for (const name of Object.keys(JSON.parse(await fixture('android-ui-snapshot-compose.json')).screens).sort()) trees.push([`android-ui-snapshot-compose.json ${name}`, await compose(name)]);
    const cut: string[] = [];
    for (const [f, tree] of trees) {
      const clips = sceneOf(tree).clips;
      for (const n of everyNode(tree)) {
        if (n.rect.width <= 0 || n.rect.height <= 0) continue;
        const part = drawnPart(n.rect, clips.drawnIn(n));
        const off = part === undefined ? Infinity : Math.max(part.x - n.rect.x, part.y - n.rect.y, n.rect.x + n.rect.width - part.x - part.width, n.rect.y + n.rect.height - part.y - part.height);
        if (off > 1) cut.push(`${f} ${n.identifier ?? n.label ?? `${n.role} ${n.rect.x},${n.rect.y} ${n.rect.width}x${n.rect.height}`}`);
      }
    }
    expect(cut).toEqual([
      'android-lab-form-keyboard-k7-stop.xml lab.form-keyboard.reference',
      'truth/android-averi_lab-api33/carousel-in-list-cut.xml lab.carousel-in-list-cut.C',
      'truth/android-averi_lab-api33/carousel-in-list.xml lab.carousel-in-list.C',
      'truth/android-averi_lab-api33/dialog-carousel-cut.xml lab.dialog-carousel-cut.C',
      'truth/android-averi_lab-api33/dialog-carousel-lazy.xml lab.dialog-carousel-lazy.C',
      'truth/android-averi_lab-api33/form-picker.xml lab.form-picker.country.FO',
      'truth/android-averi_lab-api33/scroll-bounded-flush.xml Target P',
      'truth/android-averi_lab-api33/scroll-bounded-flush.xml Target S',
      'truth/android-averi_lab-api33/scroll-bounded.xml lab.scroll-bounded.P',
      'truth/android-averi_lab-api33/scroll-bounded.xml lab.scroll-bounded.S',
      'uiautomator-lab-form-picker.xml lab.form-picker.country.FO',
      'android-ui-snapshot-compose.json contactsCreate container 105,2047 261x132',
      'android-ui-snapshot-compose.json contactsCreateStaged container 132,100 816x175',
      'android-ui-snapshot-compose.json contactsCreateStaged container 132,100 816x175',
      'android-ui-snapshot-compose.json contactsCreateStaged container 132,115 816x160',
      'android-ui-snapshot-compose.json contactsCreateStaged First name',
      'android-ui-snapshot-compose.json contactsCreateStaged container 132,2067 312x132',
    ]);
  });
});

describe('Scene.standing — a sliver cut by a node drawn after it (Compose\'s bounds less what a later node covers)', () => {
  const keyboardUp = async () => parseDump(await fixture('android-lab-form-keyboard.xml'));
  const afterBack = async () => parseDump(await fixture('android-lab-form-keyboard-after-back.xml'));
  const SUBMIT = 'lab.form-keyboard.submit';
  it.each([
    ['phone, the IME up: cut at its top by the submit bar, 42 deep — tap', keyboardUp, 'lab.form-keyboard.phone', TAP, { kind: 'cut', edge: 'top', depth: 42, by: SUBMIT }],
    ['…the plain stop: cut, no stop', keyboardUp, 'lab.form-keyboard.phone', PLAIN, { kind: 'cut', edge: 'top', depth: 42, by: SUBMIT }],
    ['note after back: cut at its top, 14 deep — tap', afterBack, 'lab.form-keyboard.note', TAP, { kind: 'cut', edge: 'top', depth: 14, by: SUBMIT }],
    ['…the plain stop', afterBack, 'lab.form-keyboard.note', PLAIN, { kind: 'cut', edge: 'top', depth: 14, by: SUBMIT }],
    ['phone\'s title, cut to 14 px at Continue\'s top, is no control: tapped', keyboardUp, 'lab.form-keyboard.phone.title', TAP, { kind: 'reachable', at: { x: 193, y: 1231 } }],
    ['postcode\'s title, 56 px on its field\'s top, is no control: tapped', keyboardUp, 'lab.form-keyboard.postcode.title', TAP, { kind: 'reachable', at: { x: 132, y: 1070 } }],
    ['postcode, whole above the bar: reachable', keyboardUp, 'lab.form-keyboard.postcode', TAP, { kind: 'reachable', at: { x: 540, y: 1164 } }],
    ['phone after back, whole: reachable', afterBack, 'lab.form-keyboard.phone', TAP, { kind: 'reachable', at: { x: 540, y: 1346 } }],
    ['Continue itself, after back: reachable', afterBack, SUBMIT, TAP, { kind: 'reachable', at: { x: 540, y: 2060 } }],
    ['…`fully: true`: cut too', afterBack, 'lab.form-keyboard.note', FULLY, { kind: 'cut', edge: 'top', depth: 14, by: SUBMIT }],
  ] as const)('%s', async (_name, tree, id, purpose, expected) => {
    const t = await tree();
    expect(said(sceneOf(t).standing(byId(t, id), PIXEL, purpose))).toEqual(expected);
  });

  const shaped = ({ y = 300, height = 42, bar = { x: 0, y: 100, width: 400, height: 200 }, unclipped = false } = {}) => {
    const field = node({ role: 'textfield', identifier: 'field', rect: { x: 0, y, width: 400, height } });
    const root = node({ role: 'container', rect: box(1080, 2220), children: [field, node({ role: 'button', identifier: 'bar', rect: bar })] });
    return { t: unclipped ? { ...root, unclippedFrames: true as const } : root, field };
  };
  it('the minimum is the tap\'s (65 px on 1080): 64 deep is cut, 65 is not', () => {
    for (const [height, kind] of [[64, 'cut'], [65, 'reachable']] as const) {
      const { t, field } = shaped({ height });
      expect(sceneOf(t).standing(field, PIXEL, TAP).kind).toBe(kind);
    }
  });
  it('only a node that spans the strip along that edge cuts it — a narrower one leaves a rect Compose could not have cut', () => {
    const { t, field } = shaped({ bar: { x: 10, y: 100, width: 390, height: 200 } });
    expect(sceneOf(t).standing(field, PIXEL, TAP).kind).toBe('reachable');
  });
  it('only flush: a pixel of gap is no cut', () => {
    const { t, field } = shaped({ y: 301 });
    expect(sceneOf(t).standing(field, PIXEL, TAP).kind).toBe('reachable');
  });
  it('a later node holding the whole control is a cover, not a cutter (the cover rule judges it)', () => {
    const { t, field } = shaped({ bar: { x: 0, y: 100, width: 400, height: 400 } });
    expect(said(sceneOf(t).standing(field, PIXEL, TAP))).toMatchObject({ kind: 'covered', cover: 'bar' });
  });
  it('iOS cannot show it: a tree of unclipped frames (WDA\'s) lists a thin control whole — no cut', () => {
    const { t, field } = shaped({ unclipped: true });
    expect(sceneOf(t).standing(field, PIXEL, TAP).kind).toBe('reachable');
  });
});

describe('Scene.standing — a text in a control\'s touch margin, seen clear or not', () => {
  const afterBack = async () => parseDump(await fixture('android-lab-form-keyboard-after-back.xml'));
  const PHONE = 'lab.form-keyboard.phone';
  const VS_TITLE = 'lab.form-keyboard.vs.title';
  const told = (t: UiNode, seen: PairSeen) => sceneOf(t, seenOrderOf(byId(t, PHONE), [{ peer: byId(t, VS_TITLE), ...seen }]));

  it('the tree alone: `fully` and the ocr assert covered by the title, the colour assert reachable (its inset clears the band)', async () => {
    const t = await afterBack();
    const phone = byId(t, PHONE);
    expect(said(sceneOf(t).standing(phone, PIXEL, FULLY))).toMatchObject({ kind: 'covered', cover: VS_TITLE });
    expect(said(sceneOf(t).standing(phone, PIXEL, OCR(phone)))).toMatchObject({ kind: 'covered', cover: VS_TITLE });
    expect(sceneOf(t).standing(phone, PIXEL, COLOUR(phone)).kind).toBe('reachable');
  });

  it('told the eyes saw the overlap clear: reachable for `fully`, the ocr and the colour assert — the facts keep what was seen', async () => {
    const t = await afterBack();
    const scene = told(t, { as: 'margin', seen: 'clear', overlap: '#FFFFFF', beside: '#FFFFFF' });
    const phone = byId(t, PHONE);
    const fully = scene.standing(phone, PIXEL, FULLY);
    expect(fully.kind).toBe('reachable');
    expect(fully.facts.covers).toEqual([]);
    expect(fully.facts.peersSeen).toEqual([{ peer: byId(t, VS_TITLE), as: 'margin', seen: 'clear', overlap: '#FFFFFF', beside: '#FFFFFF' }]);
    expect(scene.standing(phone, PIXEL, OCR(phone)).kind).toBe('reachable');
    expect(scene.standing(phone, PIXEL, COLOUR(phone)).kind).toBe('reachable');
  });

  it('told the eyes saw it drawn over, or could not tell: covered, the answer kept in the facts', async () => {
    const t = await afterBack();
    const phone = byId(t, PHONE);
    for (const seen of [{ as: 'margin', seen: 'under', overlap: '#000000', own: '#FFFFFF', other: '#000000' }, { as: 'margin', seen: 'untold', why: 'no plain strip beside it' }] as const) {
      const fully = told(t, seen).standing(phone, PIXEL, FULLY);
      expect(said(fully)).toMatchObject({ kind: 'covered', cover: VS_TITLE });
      expect(fully.facts.peersSeen).toEqual([{ peer: byId(t, VS_TITLE), ...seen }]);
    }
  });

  it('told the eyes saw another pair only: covered as by the tree alone, and nothing seen in the facts', async () => {
    const t = await afterBack();
    const phone = byId(t, PHONE);
    const fully = sceneOf(t, seenOrderOf(phone, [{ peer: t, as: 'margin', seen: 'clear', overlap: '#FFFFFF', beside: '#FFFFFF' }])).standing(phone, PIXEL, FULLY);
    expect(said(fully)).toMatchObject({ kind: 'covered', cover: VS_TITLE });
    expect('peersSeen' in fully.facts).toBe(false);
  });
});

describe('Scene.standing — the facts its readers quote, on the smallest trees', () => {
  const PLAIN_SCREEN = usable({ box: box(400, 800), boxes: [box(400, 800)] });
  const root = (...children: UiNode[]): UiNode => node({ role: 'container', rect: box(400, 800), children });
  const scroller = (identifier: string, rect: Rect, ...children: UiNode[]): UiNode => node({ role: 'container', identifier, clipsDescendants: true, rect, children });
  const el = (identifier: string, rect: Rect, role = 'button'): UiNode => node({ role, identifier, rect });
  const ocr: PixelPurpose = { of: 'pixel', reads: WHOLE, glyphs: true };

  it('scroll views nested: the one named is the nearest whose frame leaves it — the list 100..500, not the carousel 400..600 inside it', () => {
    const nested = (rect: Rect) => {
      const a = el('a', rect);
      return { t: root(scroller('list', { x: 0, y: 100, width: 400, height: 400 }, scroller('carousel', { x: 0, y: 400, width: 400, height: 200 }, a))), a };
    };
    const { t, a } = nested({ x: 50, y: 520, width: 100, height: 40 });
    for (const purpose of [TAP, PLAIN] as const) expect(said(sceneOf(t).standing(a, PLAIN_SCREEN, purpose))).toEqual({ kind: 'offScreen', at: { x: 100, y: 540 }, visible: 0, scroller: 'list' });
    expect(said(sceneOf(t).standing(a, PLAIN_SCREEN, ocr))).toEqual({ kind: 'offScreen', box: box(400, 800), scroller: 'list' });
    const thin = nested({ x: 50, y: 498, width: 100, height: 50 });
    expect(sceneOf(thin.t).standing(thin.a, PLAIN_SCREEN, ocr)).toMatchObject({ kind: 'offScreen', sliver: { x: 50, y: 498, width: 100, height: 2 }, scroller: { identifier: 'list' } });
  });

  it('scroll views that share no area: nothing of the node can be drawn — off the screen, its nearest leaving scroll view named', () => {
    const a = el('a', { x: 50, y: 450, width: 100, height: 40 });
    const t = root(scroller('list', { x: 0, y: 100, width: 400, height: 200 }, scroller('carousel', { x: 0, y: 400, width: 400, height: 200 }, a)));
    expect(said(sceneOf(t).standing(a, PLAIN_SCREEN, TAP))).toEqual({ kind: 'offScreen', at: { x: 100, y: 470 }, visible: 0, scroller: 'list' });
  });

  it('a scroll view wholly below the screen: the tap judges nothing of the node drawn there — visible 0', () => {
    const a = el('a', { x: 50, y: 950, width: 100, height: 40 });
    expect(said(sceneOf(root(scroller('list', { x: 0, y: 900, width: 400, height: 400 }, a))).standing(a, PLAIN_SCREEN, TAP))).toEqual({ kind: 'offScreen', at: { x: 100, y: 970 }, visible: 0 });
  });

  it('two boxes (both orientations): off both, the most of it either shows; on the second, judged in that box', () => {
    const two = usable({ box: box(400, 800), boxes: [box(400, 800), box(800, 400)] });
    const off = el('a', { x: 0, y: 790, width: 100, height: 100 });
    expect(said(sceneOf(root(off)).standing(off, two, TAP))).toEqual({ kind: 'offScreen', at: { x: 50, y: 840 }, visible: 0.1 });
    const wide = el('a', { x: 600, y: 100, width: 100, height: 100 });
    expect(sceneOf(root(wide)).standing(wide, two, TAP).facts.screen).toEqual(box(800, 400));
  });

  it('a centre exactly on idb\'s keyboard line is under it', () => {
    const a = el('a', { x: 50, y: 580, width: 100, height: 40 });
    expect(said(sceneOf(root(a)).standing(a, PLAIN_SCREEN, { of: 'tap', keyboardTop: idb(600) }))).toMatchObject({ kind: 'underKeyboard', top: 600 });
  });

  it('a `fully` stop clipped by its scroll view\'s edge (inside the screen): the edges, the scroll view, whether it is longer than the frame, and where its content stops short', () => {
    const list = { x: 20, y: 100, width: 360, height: 400 };
    const clip = (rect: Rect) => {
      const a = el('a', rect);
      const s = sceneOf(root(scroller('list', list, a))).standing(a, PLAIN_SCREEN, FULLY);
      if (s.kind !== 'clipped') throw new Error(`not clipped: ${s.kind}`);
      return s.byScrollView === undefined ? undefined : { ...s.byScrollView, scroller: s.byScrollView.scroller.identifier };
    };
    expect(clip({ x: 50, y: 450, width: 100, height: 100 })).toEqual({ edges: ['bottom'], scroller: 'list', stopsShort: 'after' });
    expect(clip({ x: 50, y: 50, width: 100, height: 100 })).toEqual({ edges: ['top'], scroller: 'list', stopsShort: 'before' });
    expect(clip({ x: 50, y: 50, width: 100, height: 500 })).toEqual({ edges: ['top', 'bottom'], scroller: 'list', longer: 'taller', stopsShort: 'both' });
    expect(clip({ x: 350, y: 200, width: 100, height: 100 })).toEqual({ edges: ['right'], scroller: 'list', stopsShort: 'after' });
    expect(clip({ x: 0, y: 200, width: 100, height: 100 })).toEqual({ edges: ['left'], scroller: 'list', stopsShort: 'before' });
    expect(clip({ x: 0, y: 200, width: 400, height: 100 })).toEqual({ edges: ['left', 'right'], scroller: 'list', longer: 'wider', stopsShort: 'both' });
    expect(clip({ x: 50, y: 50, width: 100, height: 400 })).toEqual({ edges: ['top'], scroller: 'list', stopsShort: 'before' });
    expect(clip({ x: 0, y: 200, width: 360, height: 100 })).toEqual({ edges: ['left'], scroller: 'list', stopsShort: 'before' });
    expect(clip({ x: 300, y: 50, width: 150, height: 500 })).toEqual({ edges: ['top', 'bottom', 'right'], scroller: 'list', longer: 'taller', stopsShort: 'both' });
    expect(clip({ x: 0, y: 50, width: 400, height: 100 })).toEqual({ edges: ['top', 'left', 'right'], scroller: 'list', longer: 'wider', stopsShort: 'both' });
  });

  it('a `fully` stop clipped where its scroll view ends at the screen\'s edge: the screen\'s cut, not the scroll view\'s — on each side', () => {
    const clipIn = (list: Rect, rect: Rect) => {
      const a = el('a', rect);
      const s = sceneOf(root(scroller('list', list, a))).standing(a, PLAIN_SCREEN, FULLY);
      return s.kind === 'clipped' ? { edges: s.edges, byScrollView: s.byScrollView?.edges } : s.kind;
    };
    expect(clipIn({ x: 20, y: 0, width: 360, height: 500 }, { x: 50, y: -50, width: 100, height: 100 })).toEqual({ edges: ['top'], byScrollView: undefined });
    expect(clipIn({ x: 20, y: 100, width: 360, height: 700 }, { x: 50, y: 750, width: 100, height: 100 })).toEqual({ edges: ['bottom'], byScrollView: undefined });
    expect(clipIn({ x: 0, y: 100, width: 380, height: 400 }, { x: -50, y: 200, width: 100, height: 100 })).toEqual({ edges: ['left'], byScrollView: undefined });
    expect(clipIn({ x: 20, y: 100, width: 380, height: 400 }, { x: 350, y: 200, width: 100, height: 100 })).toEqual({ edges: ['right'], byScrollView: undefined });
    expect(clipIn({ x: 0, y: 100, width: 400, height: 900 }, { x: 50, y: 750, width: 100, height: 100 })).toEqual({ edges: ['bottom'], byScrollView: undefined });
  });

  it('a `fully` stop clipped at a side of its scroll view, which runs on under a keyboard line: the side is its scroll view\'s', () => {
    const at = (rect: Rect) => {
      const a = el('a', rect);
      const s = sceneOf(root(scroller('list', { x: 20, y: 100, width: 380, height: 700 }, a))).standing(a, PLAIN_SCREEN, { of: 'fully', keyboardTop: wda(600) });
      return s.kind === 'clipped' ? s.byScrollView?.edges : s.kind;
    };
    expect(at({ x: 0, y: 300, width: 100, height: 100 })).toEqual(['left']);
  });

  it('a `fully` stop clipped by the outer of two nested scroll views: the one whose frame does not hold it is named', () => {
    const a = el('a', { x: 50, y: 450, width: 100, height: 100 });
    const s = sceneOf(root(scroller('list', { x: 0, y: 100, width: 400, height: 400 }, scroller('carousel', { x: 0, y: 400, width: 400, height: 200 }, a)))).standing(a, PLAIN_SCREEN, FULLY);
    expect(s.kind === 'clipped' && s.byScrollView?.scroller.identifier).toBe('list');
  });

  it('a stop\'s cover: judged above a keyboard line when one applies (`aboveKeyboard`), else not', () => {
    const a = el('a', { x: 50, y: 300, width: 100, height: 100 }, 'text');
    const t = root(a, el('b', { x: 60, y: 320, width: 80, height: 60 }));
    const above = (s: Standing) => (s.kind === 'covered' ? s.aboveKeyboard : s.kind);
    expect(above(sceneOf(t).standing(a, PLAIN_SCREEN, PLAIN))).toBe(false);
    expect(above(sceneOf(t).standing(a, PLAIN_SCREEN, { of: 'stop', keyboardTop: wda(600) }))).toBe(true);
  });

  it('the drawn frame in the facts only for a node in a scroll view', () => {
    const alone = el('a', { x: 50, y: 300, width: 100, height: 100 });
    expect('drawn' in sceneOf(root(alone)).standing(alone, PLAIN_SCREEN, TAP).facts).toBe(false);
    const inList = el('a', { x: 50, y: 300, width: 100, height: 100 });
    expect(sceneOf(root(scroller('list', box(400, 800), inList))).standing(inList, PLAIN_SCREEN, TAP).facts.drawn).toEqual(box(400, 800));
  });

  it('a keyboard line at the box\'s top leaves no frame: under the keyboard, with facts of nothing shown', () => {
    const a = el('a', { x: 50, y: 300, width: 100, height: 100 });
    const s = sceneOf(root(a)).standing(a, PLAIN_SCREEN, { of: 'stop', keyboardTop: wda(0) });
    expect(s).toMatchObject({ kind: 'underKeyboard' });
    expect(s.facts).toEqual({ centre: { x: 100, y: 350 }, screen: { x: 0, y: 0, width: 400, height: 0 }, visible: 0, clipped: [], covers: [], centreExcused: [], shows: 0 });
  });

  it('a status band on a box laid lower than the screen\'s top: the band from the box\'s top to the band\'s bottom', () => {
    const a = el('a', { x: 50, y: 50, width: 100, height: 30 }, 'text');
    const lower = { x: 0, y: 30, width: 400, height: 770 };
    expect(said(sceneOf(root(a)).standing(a, usable({ box: lower, boxes: [lower], statusBand: 70 }), ocr))).toMatchObject({ kind: 'systemBar', band: { x: 0, y: 30, width: 400, height: 40 } });
  });

  it('the pixel assert at the screen\'s side: 2 px left on it is a sliver, 3 px is measured; a whole element 2 px wide is measured', () => {
    const at = (rect: Rect) => {
      const a = el('a', rect, 'text');
      return sceneOf(root(a)).standing(a, PLAIN_SCREEN, ocr);
    };
    expect(at({ x: 398, y: 300, width: 100, height: 50 })).toMatchObject({ kind: 'offScreen', sliver: { x: 398, y: 300, width: 2, height: 50 } });
    expect(at({ x: 397, y: 300, width: 100, height: 50 }).kind).toBe('reachable');
    expect(at({ x: 100, y: 300, width: 2, height: 50 }).kind).toBe('reachable');
  });
});

describe('Scene.standing — a strip under a later overlay: which node is a sliver', () => {
  const strip = (cls: string, top: number) =>
    parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
  <node class="${cls}" clickable="${cls.endsWith('TextView') ? 'false' : 'true'}" resource-id="strip" text="${cls.endsWith('TextView') ? 'Title' : ''}" bounds="[127,${top}][952,1956]" /><node class="android.view.View" clickable="true" resource-id="bar" bounds="[66,1956][1014,2110]"><node class="android.widget.TextView" text="Continue" bounds="[447,2000][633,2066]" /></node>
</node></hierarchy>`);
  const tapOn = (cls: string, top: number) => {
    const t = strip(cls, top);
    return sceneOf(t).standing(byId(t, 'strip'), PIXEL, TAP);
  };

  it('a role-less node 22 px tall is cut by the bar — its container the bar\'s rect; a control the same; a text is tapped', () => {
    const bar = { x: 66, y: 1956, width: 948, height: 154 };
    for (const cls of ['android.view.View', 'android.widget.Button']) {
      const s = tapOn(cls, 1934);
      expect([cls, s.kind === 'cut' && { depth: s.cut.depth, container: s.cut.container, by: s.cut.by?.identifier }]).toEqual([cls, { depth: 22, container: bar, by: 'bar' }]);
    }
    expect(tapOn('android.widget.TextView', 1934).kind).toBe('reachable');
  });

  it('a role-less node exactly the tap minimum tall (65 px) is no sliver', () => {
    const s = tapOn('android.view.View', 1891);
    expect(s.facts.minPiece).toBe(65);
    expect(s.kind).toBe('reachable');
  });

  it('the colour assert on the role-less strip: covered by the overlay, never above a keyboard', () => {
    const t = strip('android.view.View', 1934);
    const s = sceneOf(t).standing(byId(t, 'strip'), PIXEL, COLOUR(byId(t, 'strip')));
    expect(s.kind === 'covered' && { cover: s.cover.node.identifier, order: s.cover.order.kind, aboveKeyboard: s.aboveKeyboard }).toEqual({ cover: 'bar', order: 'overlaid', aboveKeyboard: false });
  });
});
