import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appUnderSpringBoard, parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import { WdaTreeSource } from '../../src/adapters/wda-tree-source.js';
import { FOREGROUND_WAIT_MS } from '../../src/adapters/types.js';
import { absenceVerdict } from '../../src/ui-tree/verdict.js';
import { findAll } from '../../src/ui-tree/selectors.js';
import { fakeExec, fakeFetch, fakeSpawn, opensSession, SESSION_OPENED, tempDerivedData, WDA_STATUS } from '../helpers/fake-wda.js';
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

// Under virtual time each sleep moves the clocks by its length, so the re-read's bound plays out without waiting.
vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));

interface Raw { type?: string; label?: string | null; rawIdentifier?: string | null; value?: unknown; isVisible?: string; rect?: { x: number; y: number; width: number; height: number }; children?: Raw[] }

/** A recorded `/source`, its session taken out: fakeFetch stamps the one the test's start opened. */
const load = (path: string): { value: Raw; sessionId: null } => {
  const { value } = JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')) as { value: Raw };
  return { value, sessionId: null };
};
const record = (device: string, cell = 'insets') => load(`docs/truth/live-records/ios-measure/${device}/${cell}.wda.json`);
const fixture = (name: string) => load(`tests/fixtures/${name}.json`);

const IPHONE = 'a219-iphone-17';
const IPAD = 'a219-ipad-pro-11';
const LAB = { label: 'AveriLab', bundleId: 'dev.averi.lab' };
const everyRaw = (n: Raw): Raw[] => [n, ...(n.children ?? []).flatMap(everyRaw)];
const cardOf = (p: { value: Raw }): Raw => everyRaw(p.value).find((n) => n.rawIdentifier?.startsWith('card:'))!;

const made: WdaTreeSource[] = [];
beforeEach(() => {
  resetSleeps();
  useVirtualTime();
});
afterEach(() => {
  for (const source of made.splice(0)) (source as unknown as { server: { stop(): void } }).server.stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A source over a WebDriverAgent whose `/source` answers `payloads` in turn, the last one for good. */
async function setup(...payloads: unknown[]) {
  const { dd } = await tempDerivedData(true);
  const spawner = fakeSpawn();
  let reads = 0;
  const fetcher = fakeFetch((url, req) => {
    if (url.endsWith('/status')) return spawner.kills.length < spawner.spawns.length ? { status: 200, body: WDA_STATUS } : 'refused';
    if (opensSession(url, req)) return SESSION_OPENED;
    return { status: 200, body: payloads[Math.min(reads++, payloads.length - 1)] };
  });
  const source = new WdaTreeSource({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
  made.push(source);
  const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await source.bringUp();
  resetSleeps(); // the start's own pauses
  return { source, reads: () => reads, said };
}

describe('WdaTreeSource.read — SpringBoard\'s tree while an app is in front (A237)', () => {
  it.each([[IPHONE], [IPAD]])('%s: the recorded wrong tree is read again until the app\'s comes', async (device) => {
    const { source, reads, said } = await setup(record(device), record(device), record('a219-iphone-air'));
    const tree = await source.read();
    expect(tree.label).toBe('AveriLab');
    expect(findAll(tree, 'text:insets')).toHaveLength(1);
    expect(reads()).toBe(3);
    expect(sleeps).toEqual([200, 200]);
    expect(said.mock.calls.flat().join('\n')).toMatch(/read SpringBoard's tree \(2 reads\) with dev\.averi\.lab's card .* came 0\.4 s after the first/);
  });

  it('the wrong tree to the bound: the read fails naming the app, so no `absent:` can pass on it', async () => {
    const { source, reads } = await setup(record(IPHONE));
    const began = performance.now();
    await expect(source.read()).rejects.toThrow(/^WebDriverAgent read SpringBoard's tree for .*the card of AveriLab \(dev\.averi\.lab\) fills the screen.*not used\nRead again, or take a screenshot/);
    expect(performance.now() - began).toBeLessThanOrEqual(FOREGROUND_WAIT_MS);
    expect(reads()).toBe(15);
  });

  it('the wait is paid once: later reads fail at their first wrong answer, and the right tree says when it came', async () => {
    const wrong = Array.from({ length: 17 }, () => record(IPHONE));
    const { source, reads, said } = await setup(...wrong, record('a219-iphone-air'), record(IPHONE), record('a219-iphone-air'));
    await expect(source.read()).rejects.toThrow(/SpringBoard's tree/);
    expect(reads()).toBe(15);
    resetSleeps();
    await expect(source.read()).rejects.toThrow(/SpringBoard's tree/);
    await expect(source.read()).rejects.toThrow(/SpringBoard's tree/);
    expect(reads()).toBe(17);
    expect(sleeps).toEqual([]);
    expect((await source.read()).label).toBe('AveriLab');
    expect(said.mock.calls.flat().join('\n')).toMatch(/\(17 reads\).* came 2\.8 s after/);
    expect((await source.read()).label).toBe('AveriLab'); // a right tree ended the run: the next waits again
    expect(sleeps).toEqual([200]);
  });

  it('a new WebDriverAgent start waits afresh, and counts its own wrong reads only', async () => {
    const { source, reads, said } = await setup(...Array.from({ length: 16 }, () => record(IPHONE)), record('a219-iphone-air'));
    await expect(source.read()).rejects.toThrow(/SpringBoard's tree/);
    (source as unknown as { server: { stop(): void } }).server.stop();
    await source.bringUp();
    resetSleeps();
    said.mockClear();
    expect((await source.read()).label).toBe('AveriLab');
    expect(reads()).toBe(17);
    expect(sleeps).toEqual([200]);
    expect(said.mock.calls.flat().join('\n')).toMatch(/\(1 read\)/);
  });

  it('what it guards: handed on, that tree answers `absent:` of the app\'s own text with yes', () => {
    const tree = parseWdaSourceValue(record(IPHONE));
    expect(absenceVerdict(findAll(tree, 'text:insets'), { width: 402, height: 874 } as never, tree)).toBe('yes');
  });

  it('a later read is judged too: a restart in mid-session starts the same way', async () => {
    const { source, reads } = await setup(record('a219-iphone-air'), record(IPHONE), record('a219-iphone-air'));
    await source.read();
    expect((await source.read()).label).toBe('AveriLab');
    expect(reads()).toBe(3);
  });

  it.each([
    ['the app\'s own tree', record('a219-iphone-air')],
    ['the home screen', fixture('wda-capture-springboard-after-open-in-cancel')],
    ['a system alert over the home screen', fixture('wda-capture-springboard-open-in-alert')],
    ['a system alert over an app', fixture('wda-capture-contacts-open-in-alert')],
  ])('%s is returned from its one read, with no pause', async (_what, payload) => {
    const { source, reads, said } = await setup(payload);
    await source.read();
    expect(reads()).toBe(1);
    expect(sleeps).toEqual([]);
    expect(said).not.toHaveBeenCalled();
  });

  it('released between two reads: the released error, no further read', async () => {
    const { source, reads } = await setup(record(IPHONE));
    const reading = source.read().catch((e: unknown) => e as Error);
    while (reads() === 0) await new Promise((r) => setImmediate(r));
    await source.dispose();
    expect(((await reading) as Error).message).toMatch(/has been released/);
  });
});

describe('appUnderSpringBoard — told by the app switcher\'s card, not by words', () => {
  it.each([[IPHONE], [IPAD]])('%s: the app whose card fills the screen', (device) => {
    expect(appUnderSpringBoard(record(device))).toEqual(LAB);
  });

  it('a screen turned under a card not yet turned is still filled', () => {
    const p = record(IPHONE);
    cardOf(p).rect = { x: 0, y: 0, width: 874, height: 402 };
    expect(appUnderSpringBoard(p)).toEqual(LAB);
  });

  it('a card with no name is named by its bundle id', () => {
    const p = record(IPHONE);
    cardOf(p).label = null;
    expect(appUnderSpringBoard(p)).toEqual({ label: null, bundleId: 'dev.averi.lab' });
  });

  it('the app switcher open: its cards are smaller than the screen', () => {
    const p = record(IPHONE);
    cardOf(p).rect = { x: 60, y: 130, width: 281, height: 612 };
    expect(appUnderSpringBoard(p)).toBeUndefined();
  });

  it.each([
    ['label', { label: 'Notification Centre' }],
    ['value', { value: '20 %' }],
  ])('something of SpringBoard\'s shown over the app, by its %s (Notification Centre, Control Centre, a sheet)', (_by, shown) => {
    const p = record(IPHONE);
    const own = p.value.children![0].children![0];
    Object.assign(own, shown);
    expect(appUnderSpringBoard(p)).toEqual(LAB); // listed but not visible: nothing is over the app
    own.isVisible = '1';
    expect(appUnderSpringBoard(p)).toBeUndefined();
  });

  it('a card outside the app switcher\'s window is not the switcher\'s', () => {
    const p = record(IPHONE);
    const card = { ...cardOf(p), children: [] };
    everyRaw(p.value).find((n) => n.rawIdentifier === 'SBSwitcherWindow:Main')!.children = [];
    p.value.children!.push({ type: 'Window', isVisible: '0', children: [card] });
    expect(appUnderSpringBoard(p)).toBeUndefined();
  });

  it('an app with a blank name is not SpringBoard: it lists no card', () => {
    const p = record('a219-iphone-air');
    p.value.label = ' ';
    expect(appUnderSpringBoard(p)).toBeUndefined();
  });

  it('an app\'s tree is told by its label alone, whatever it lists', () => {
    const p = record(IPHONE);
    p.value.label = 'AveriLab';
    expect(appUnderSpringBoard(p)).toBeUndefined();
  });
});
