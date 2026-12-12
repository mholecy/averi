import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import type { Recording } from '../../scripts/differential/corpus.js';
import { PNG } from 'pngjs';
import { deviceCalls, installFakeDevice, paintFrame } from '../../scripts/differential/fake-device.js';
import { loadSide, recordedAdapter, type Side } from '../../scripts/differential/side.js';
import { RecordedTreeSource } from '../../scripts/differential/recorded-source.js';
import { COMPOSE, parseDump } from '../helpers/android-dumps.js';
import { IDB_TYPEABLE } from '../../src/adapters/ios-typing.js';
import { refusalOf } from '../../src/adapters/typeable.js';

// The recorded device: a side's own adapter over a recorded payload — the iOS tree-source seam (RecordedTreeSource
// for WDA, the side's IdbTreeSource over the fake device for idb) and Android's exec (the side's AndroidAdapter, its
// dump answered by the fake device). What a tool reads through it must be what the live source would have read.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const fixture = (name: string) => readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const IPHONE = { width: 402, height: 874 };
const PIXEL = { width: 1080, height: 2220 };

const recording = (over: Partial<Recording> & Pick<Recording, 'platform' | 'source' | 'form' | 'payload'>): Recording => ({
  id: 'sample/tree',
  run: 'sample',
  file: 'tree',
  ...over,
});

const all = (tree: UiNode): UiNode[] => [...everyNode(tree)];
const at = (n: UiNode) => `${n.rect.x},${n.rect.y} ${n.rect.width}x${n.rect.height}`;

let side: Side;
beforeAll(async () => {
  installFakeDevice();
  side = await loadSide(ROOT);
});

describe('a raw WDA capture is read through the side\'s own WDA parser', () => {
  it('the pushed SWIFT form: the tab host\'s four buttons a pushed screen hides are `hidden`, at their old place', async () => {
    const adapter = recordedAdapter(side, recording({ platform: 'ios', source: 'wda', form: 'raw', payload: await fixture('wda-capture-swift-form-pushed.json') }), { platform: 'ios', screen: IPHONE, frame: IPHONE });
    const tree = await adapter.uiTree();
    const tabs = all(tree).filter((n) => n.identifier?.startsWith('nav.tab_'));
    expect(tabs.map((n) => [n.identifier, at(n).split(' ')[0].split(',')[1], n.hidden])).toEqual([
      ['nav.tab_home', '711', true],
      ['nav.tab_transactions', '711', true],
      ['nav.tab_cards', '711', true],
      ['nav.tab_more', '711', true],
    ]);
    expect(tree.flatList).toBeUndefined();
  });

  it('Contacts New Contact: the content WDA parks at the sheet\'s origin is placed at its cell, below the screen', async () => {
    const adapter = recordedAdapter(side, recording({ platform: 'ios', source: 'wda', form: 'raw', payload: await fixture('wda-capture-contacts-new-contact.json') }), { platform: 'ios', screen: IPHONE, frame: IPHONE });
    const tree = await adapter.uiTree();
    expect(all(tree).filter((n) => n.role === 'text' && n.label === 'add instant message').map(at)).toEqual(['20,1306 362x52']);
  });

  it('each read is a fresh graph: a write into one tree is not in the next', async () => {
    const adapter = recordedAdapter(side, recording({ platform: 'ios', source: 'wda', form: 'raw', payload: await fixture('wda-source-skeleton-login.json') }), { platform: 'ios', screen: IPHONE, frame: IPHONE });
    const first = await adapter.uiTree();
    first.children.length = 0;
    expect((await adapter.uiTree()).children.length).toBeGreaterThan(0);
  });
});

describe("a recorded WDA source answers the launch's foreground question as the side's own WDA source would (D48)", () => {
  const wdaRaw = async () => recording({ platform: 'ios', source: 'wda', form: 'raw', payload: await fixture('wda-source-skeleton-login.json') });

  it('a side whose WdaServer asks activeAppInfo: the replayed app\'s bundle — the launch matches, no note, no read', async () => {
    expect(side.asksWdaBundle).toBe(true);
    const label = vi.spyOn(RecordedTreeSource.prototype, 'applicationLabel');
    const adapter = recordedAdapter(side, await wdaRaw(), { platform: 'ios', screen: IPHONE, frame: IPHONE });
    expect(await adapter.launch('differential.app')).toEqual({ holder: 'none' });
    await expect(label.mock.results[0].value).resolves.toEqual({ kind: 'bundle', bundleId: 'differential.app' });
    label.mockRestore();
    expect(deviceCalls().filter((c) => c.includes('tree read') || c.includes('appinfo'))).toEqual([]);
  });

  it('the source per side: this side gets the bundle; an older side (no activeAppInfo) declined, as its WdaTreeSource answered — never a bundle its wait cannot match', async () => {
    expect(await new RecordedTreeSource(await wdaRaw(), side.parseWdaSourceValue, () => {}, true).applicationLabel()).toEqual({ kind: 'bundle', bundleId: 'differential.app' });
    expect(await new RecordedTreeSource(await wdaRaw(), side.parseWdaSourceValue, () => {}, false).applicationLabel()).toEqual({ kind: 'declined' });
    const older: Side = { ...side, asksWdaBundle: false };
    const label = vi.spyOn(RecordedTreeSource.prototype, 'applicationLabel');
    await recordedAdapter(older, await wdaRaw(), { platform: 'ios', screen: IPHONE, frame: IPHONE }).launch('differential.app');
    await expect(label.mock.results[0].value).resolves.toEqual({ kind: 'declined' });
    label.mockRestore();
  });
});

describe('a recorded source types nothing: idb\'s set, and a text only WebDriverAgent types refused', () => {
  it.each([['wda', 'raw', 'wda-source-skeleton-login.json']] as const)('a recorded %s source: typeable IDB_TYPEABLE, typeWide refuses in idb\'s words', async (source, form, file) => {
    const recorded = new RecordedTreeSource(recording({ platform: 'ios', source, form, payload: await fixture(file) }), side.parseWdaSourceValue);
    expect(recorded.typeable).toBe(IDB_TYPEABLE);
    await expect(recorded.typeWide('Šťastný')).rejects.toThrow(new Error(refusalOf('Šťastný', IDB_TYPEABLE)));
  });
});

describe('a raw idb capture is read by the side\'s IdbTreeSource, its describe-all answered by the fake device', () => {
  it('the flat list under a synthetic 0x0 root marked flatList, one child per element', async () => {
    const adapter = recordedAdapter(side, recording({ platform: 'ios', source: 'idb', form: 'raw', payload: await fixture('idb-swift-form-continue.json') }), { platform: 'ios', screen: IPHONE, frame: IPHONE });
    const tree = await adapter.uiTree();
    expect([tree.flatList, at(tree), tree.children.length]).toEqual([true, '0,0 0x0', 9]);
    expect(deviceCalls()).toEqual(['idb ui describe-all --json']);
  });
});

describe('a raw uiautomator dump is read by the side\'s AndroidAdapter, the dump answered by the fake device', () => {
  it('the same tree the adapter\'s parser makes of the XML', async () => {
    const adapter = recordedAdapter(side, recording({ platform: 'android', source: 'uiautomator', form: 'raw', payload: COMPOSE.signIn }), { platform: 'android', screen: PIXEL, frame: PIXEL });
    expect(await adapter.uiTree()).toEqual(parseDump(COMPOSE.signIn));
    expect(deviceCalls()).toEqual(['adb uiautomator dump']);
  });
});

describe('a normalized capture is served as it is', () => {
  it('iOS and Android alike, a fresh copy per read — an iOS tree given the marks its parser sets (WDA: UiNode.unclippedFrames on its root; idb: UiNode.flatList and UiNode.readingOrder on its root), which older ui_snapshot captures lack', async () => {
    const tree = { role: 'container', label: null, identifier: 'root', value: null, rect: { x: 0, y: 0, width: 10, height: 10 }, children: [] };
    for (const [platform, source] of [['ios', 'wda'], ['ios', 'idb'], ['android', 'uiautomator']] as const) {
      const adapter = recordedAdapter(side, recording({ platform, source, form: 'normalized', payload: JSON.stringify(tree) }), { platform, screen: IPHONE, frame: IPHONE });
      const read = await adapter.uiTree();
      expect([platform, source, read]).toEqual([platform, source, source === 'wda' ? { ...tree, unclippedFrames: true } : source === 'idb' ? { ...tree, flatList: true, readingOrder: true } : tree]);
      read.identifier = 'written';
      expect((await adapter.uiTree()).identifier).toBe('root');
    }
  });
});

describe('the fake device records what a tool would have sent', () => {
  it('a tap and a swipe on each platform: the log holds the coordinates sent', async () => {
    const ios = recordedAdapter(side, recording({ platform: 'ios', source: 'wda', form: 'raw', payload: await fixture('wda-source-skeleton-login.json') }), { platform: 'ios', screen: IPHONE, frame: IPHONE });
    await ios.tap(10, 20);
    await ios.swipe({ x: 1, y: 2 }, { x: 3, y: 4 });
    const [tap, swipe] = deviceCalls();
    expect([tap.match(/\btap\b.*\b10 20\b/) !== null, swipe.match(/\bswipe\b.*\b1 2 3 4\b/) !== null]).toEqual([true, true]);
    const android = recordedAdapter(side, recording({ platform: 'android', source: 'uiautomator', form: 'raw', payload: COMPOSE.signIn }), { platform: 'android', screen: PIXEL, frame: PIXEL });
    await android.tap(10, 20);
    expect(deviceCalls()).toHaveLength(1);
    expect(deviceCalls()[0]).toMatch(/\btap\b.*\b10 20\b/);
  });

  it('a command the fake does not model is logged as UNMODELLED, not answered silently', async () => {
    const ios = recordedAdapter(side, recording({ platform: 'ios', source: 'wda', form: 'raw', payload: await fixture('wda-source-skeleton-login.json') }), { platform: 'ios', screen: IPHONE, frame: IPHONE });
    await ios.openDeepLink('differential://x');
    expect(deviceCalls().filter((c) => c.startsWith('UNMODELLED ')).map((c) => c.includes('openurl'))).toEqual([true]);
  });

  it('the process boundary is closed: no process starts and no connection opens', async () => {
    const { spawn } = await import('node:child_process');
    expect(() => spawn('true')).toThrow(/not allowed/);
    expect(() => fetch('http://127.0.0.1:8100/status')).toThrow(/not allowed/);
  });

  it('a screenshot is a PNG of the device\'s screen; with no screen the size query fails', async () => {
    const ios = recordedAdapter(side, recording({ platform: 'ios', source: 'wda', form: 'raw', payload: await fixture('wda-source-skeleton-login.json') }), { platform: 'ios', screen: IPHONE, frame: IPHONE });
    const png = await ios.screenshot();
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([402, 874]);
    paintFrame({ rect: { x: 10, y: 20, width: 5, height: 5 }, rgb: [1, 2, 3] });
    const painted = PNG.sync.read(await ios.screenshot());
    const at = (x: number, y: number) => [...painted.data.subarray((y * 402 + x) * 4, (y * 402 + x) * 4 + 3)];
    expect([at(12, 22), at(9, 22), at(12, 25)]).toEqual([[1, 2, 3], [0x80, 0x80, 0x80], [0x80, 0x80, 0x80]]);
    expect(await ios.viewport()).toMatchObject(IPHONE);
    const blind = recordedAdapter(side, recording({ platform: 'android', source: 'uiautomator', form: 'raw', payload: COMPOSE.signIn }), { platform: 'android', screen: undefined, frame: PIXEL });
    await expect(blind.viewport()).rejects.toThrow(/wm size/);
  });

  it('Android: the floating Gboard is the collapse strip in the window state, its panel in the touchable region', async () => {
    const android = recordedAdapter(side, recording({ platform: 'android', source: 'uiautomator', form: 'raw', payload: COMPOSE.signIn }), { platform: 'android', screen: PIXEL, frame: PIXEL, keyboard: 'floating' });
    expect(await android.keyboard!.state()).toEqual({ state: 'shown', frame: { x: 0, y: 2088, width: 1080, height: 132 } });
    // The region [panel, strip] read and admitted beside the strip (src/adapters/android-wm.ts#panelsBeyond): the panel.
    expect(await android.keyboard!.panels({ x: 0, y: 2088, width: 1080, height: 132 })).toStrictEqual({ panels: [{ x: 359, y: 1269, width: 681, height: 643 }], whole: true, witness: 'shown' });
  });

  it('Android: a shown keyboard is the docked Gboard\'s band until `back` hides it', async () => {
    const android = recordedAdapter(side, recording({ platform: 'android', source: 'uiautomator', form: 'raw', payload: COMPOSE.signIn }), { platform: 'android', screen: PIXEL, frame: PIXEL, keyboard: 'shown' });
    expect(await android.keyboard!.state()).toEqual({ state: 'shown', frame: { x: 0, y: 1398, width: 1080, height: 822 } });
    await android.pressKey('back');
    expect((await android.keyboard!.state()).state).toBe('hidden');
    expect(deviceCalls().filter((c) => /keyevent/.test(c)).map((c) => /\b4\b/.test(c))).toEqual([true]);
  });

  it('Android: a capture\'s own IME answers (CellTruth.ime) are served in place of the stock dumps, `hidden` once `back` hid it', async () => {
    const stock = await fixture('dumpsys-window-displays-api33-keyboard-shown.txt');
    const reading = (top: number, shown: boolean) => ({
      displays: stock.replaceAll('frame=[0,1398][1080,2220]', `frame=[0,${top}][1080,2220]`).replaceAll('mIsImeShowing=true', `mIsImeShowing=${shown}`),
      inputShown: `  mShowRequested=${shown} mShowExplicitlyRequested=false mShowForced=false mInputShown=${shown}\n`,
      touchable: `  mShowRequested=${shown} mShowExplicitlyRequested=false mShowForced=false mInputShown=${shown}\n  touchable region=SkRegion((0,${top},1080,2220))\n`,
    });
    const ime = { shown: reading(1300, true), hidden: reading(1300, false) };
    const android = recordedAdapter(side, recording({ platform: 'android', source: 'uiautomator', form: 'raw', payload: COMPOSE.signIn }), { platform: 'android', screen: PIXEL, frame: PIXEL, keyboard: 'shown', ime });
    expect(await android.keyboard!.state()).toEqual({ state: 'shown', frame: { x: 0, y: 1300, width: 1080, height: 920 } });
    // The capture's region is its band, 0,1300 1080x920: nothing beyond it; beside the stock dump's docked band it holds
    // no rect of that band — refused, so the region served is the capture's, not the stock one.
    expect(await android.keyboard!.panels({ x: 0, y: 1300, width: 1080, height: 920 })).toStrictEqual({ panels: [], whole: true, witness: 'shown' });
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await android.keyboard!.panels({ x: 0, y: 1398, width: 1080, height: 822 })).toStrictEqual({ panels: [], whole: false, witness: 'shown' });
      expect(said.mock.calls[0]?.[0]).toContain('touchable region 0,1300 1080x920 beside its band 0,1398 1080x822 — no rect of it is the band');
    } finally {
      said.mockRestore();
    }
    expect(await android.keyboard!.witness()).toBe('shown');
    await android.pressKey('back');
    expect(await android.keyboard!.witness()).toBe('hidden');
  });

  it('Android: the dump after back (CellTruth.afterBack) is served once `input keyevent 4` is sent, not before', async () => {
    const texts = async (a: { uiTree(): Promise<UiNode> }) => all(await a.uiTree()).map((n) => n.label).filter((t): t is string => t !== null);
    const android = recordedAdapter(side, recording({ platform: 'android', source: 'uiautomator', form: 'raw', payload: COMPOSE.signIn }), { platform: 'android', screen: PIXEL, frame: PIXEL, keyboard: 'shown', afterBackXml: COMPOSE.login });
    expect(await texts(android)).toContain('SIGN IN');
    await android.pressKey('back');
    expect(await texts(android)).toContain('LOGIN');
    expect(await texts(android)).not.toContain('SIGN IN');
  });
});
