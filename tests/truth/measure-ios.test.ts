import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Run } from '../../scripts/truth/batch/bounded.js';
import { BAND_YS, bandPoints, bandTaker, dragsOver, idbPointOf, measure, NESTED_TAGS, SECRET, SECURE_CELLS, toldApartBy, tookTap, type Leg, type MeasureLab } from '../../scripts/truth/measure-ios.js';
import { keep, keepBetter } from '../../scripts/truth/measure-records.js';
import { labId, type LabState } from '../../scripts/truth/schema.js';
import { notScratch, OWNER_LAB_SIMULATOR, pickRuntime, SCRATCH_PREFIX, ScratchSims } from '../../scripts/truth/scratch-sims.js';

describe('the simulators of a measurement', () => {
  it("refuses the owner's lab simulator whatever its name, and any simulator of another name", () => {
    expect(notScratch(OWNER_LAB_SIMULATOR.toLowerCase(), `${SCRATCH_PREFIX}iPhone 17 (m)`)).toMatch(/the owner's lab simulator/);
    expect(notScratch('X', 'averi-lab iPhone 17')).toMatch(/not a measurement's/);
    expect(notScratch('X', undefined)).toMatch(/no simulator X/);
    expect(notScratch('X', `${SCRATCH_PREFIX}iPhone 17 (m)`)).toBeUndefined();
  });

  it("takes the truth's runtime when installed, else the newest iOS, never an unavailable one", () => {
    const ios = (version: string, isAvailable = true) => ({ identifier: `com.apple.CoreSimulator.SimRuntime.iOS-${version.replace('.', '-')}`, version, isAvailable });
    expect(pickRuntime([ios('27.2'), ios('27.0')])?.version).toBe('27.0');
    expect(pickRuntime([ios('9.3'), ios('26.10'), ios('26.9'), ios('27.0', false)])?.version).toBe('26.10');
    expect(pickRuntime([{ identifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-13-0', version: '13.0' }])).toBeUndefined();
  });

  it("ends this run's simulators alone: another run's, the owner's and a stranger's are not named by any call", async () => {
    const sims = new ScratchSims('mine');
    const devices = { rt: [['MINE', sims.nameOf('iPhone 17')], ['OTHER', `${SCRATCH_PREFIX}iPhone 17 (theirs)`], [OWNER_LAB_SIMULATOR, 'averi-lab iPhone 17'], ['STRANGER', 'iPhone 17 (mine)']].map(([udid, name]) => ({ udid, name })) };
    const words: string[] = [];
    const run = (async (cmd: string, args: readonly string[]) => {
      words.push(`${cmd} ${args.join(' ')}`);
      return { code: 0, out: args[1] === 'list' ? JSON.stringify({ devices }) : '', err: '', timedOut: false };
    }) as unknown as Run;
    expect(await sims.end(run)).toEqual({ ended: 1, whys: [] });
    expect(words.slice(1)).toEqual([
      'pkill -f xcodebuild .*id=MINE',
      'pkill -f Devices/MINE/.*WebDriverAgentRunner',
      'pkill -f idb_companion --udid MINE',
      'idb disconnect MINE',
      'xcrun simctl shutdown MINE',
      'xcrun simctl delete MINE',
    ]);
  });
});

describe("a simulator's end that is not whole", () => {
  it("a companion or its entry not ended is said, though the simulator is deleted; one not deleted, with the command", async () => {
    const sims = new ScratchSims('mine');
    const devices = { rt: [{ udid: 'MINE', name: sims.nameOf('iPhone 17') }] };
    const failing = (what: string) =>
      (async (cmd: string, args: readonly string[]) => {
        const bad = `${cmd} ${args.join(' ')}`.includes(what);
        return { code: bad ? 3 : 0, out: args[1] === 'list' ? JSON.stringify({ devices }) : '', err: bad ? 'refused' : '', timedOut: false };
      }) as unknown as Run;
    expect(await sims.end(failing('disconnect'))).toEqual({ ended: 1, whys: [expect.stringContaining('idb disconnect: exit 3 refused')] });
    expect(await sims.end(failing('idb_companion'))).toEqual({ ended: 1, whys: ['pkill: exit 3 refused'] });
    expect(await sims.end(failing('simctl delete'))).toEqual({ ended: 0, whys: ['exit 3 refused — by hand: xcrun simctl delete MINE'] });
  });
});

describe('what a reading is made of', () => {
  it('toldApartBy: the attributes that differ, one only one node has among them; geometry and focus aside', () => {
    expect(toldApartBy({ AXValue: '••••', frame: { x: 0 }, isFocused: false, type: 'TextField' }, { AXValue: '••••', frame: { x: 1 }, isFocused: true, type: 'TextField', placeholder: 'x' })).toEqual(['placeholder']);
  });

  it('dragsOver: none without an inset; else above it, in its middle and at the edge, all on the screen', () => {
    const screen = { width: 874, height: 402 };
    expect(dragsOver(screen, 0)).toEqual([]);
    const drags = dragsOver(screen, 20);
    expect(drags.map((d) => [d.name, d.from[1]])).toEqual([['up-above', 370], ['sideways-above', 370], ['up-middle', 392], ['sideways-middle', 392], ['up-edge', 399], ['sideways-edge', 399]]);
    for (const [x, y] of drags.flatMap((d) => [d.from, d.to])) expect(x > 0 && x < 874 && y > 0 && y < 402).toBe(true);
  });

  it('idbPointOf: each way a screen may be turned is undone; a point no turn explains gives none', () => {
    const screen = { width: 874, height: 402 };
    const turns: ((p: readonly [number, number]) => [number, number])[] = [([x, y]) => [x, y], ([x, y]) => [y, 402 - x], ([x, y]) => [874 - y, x], ([x, y]) => [874 - x, 402 - y]];
    for (const turn of turns) {
      const back = idbPointOf(screen, [100, 150], turn([100, 150]))!;
      expect(turn(back([437, 390]) as [number, number])).toEqual([437, 390]);
    }
    expect(idbPointOf(screen, [100, 150], [7, 7])).toBeUndefined();
  });

  it('bandPoints: each height under the clock, in the middle and under the battery, clear of the side insets', () => {
    const points = bandPoints({ width: 1133, height: 744 }, { left: 0, right: 0 });
    expect(points).toHaveLength(3 * BAND_YS.length);
    expect(points.slice(0, 3)).toEqual([{ under: 'clock', at: [36, 4] }, { under: 'middle', at: [567, 4] }, { under: 'battery', at: [1102, 4] }]);
    expect([...new Set(points.map((p) => p.at[1]))]).toEqual([4, 10, 16, 22, 28, 32, 36]);
    expect(bandPoints({ width: 874, height: 402 }, { left: 62, right: 62 }).slice(0, 3).map((p) => p.at[0])).toEqual([98, 437, 781]);
  });

  it('bandTaker: the control only for a tap logged where it was sent; no log at all tells nothing', () => {
    const [control, bar, touch] = [{ kind: 'tap', tag: '36.0,4.0' }, { kind: 'statusbar', tag: '' }, { kind: 'touch', tag: '36.0,4.0' }] as const;
    expect(bandTaker([touch, control], [36, 4], true)).toBe("the app's control");
    expect(bandTaker([bar], [36, 4], true)).toBe('the status bar');
    expect(bandTaker([bar, control], [36, 4], true)).toBe('both');
    expect(bandTaker([], [36, 4], false)).toBe('left the app');
    expect(bandTaker([], [36, 4], true)).toBeUndefined();
    expect(bandTaker([touch], [36, 4], true)).toBeUndefined();
    expect(bandTaker([control], [36, 40], true)).toBeUndefined();
  });

  it('tookTap: which of the two logged the tap, both, or — nothing logged, or by another row — not told', () => {
    const tap = (...tags: string[]) => tags.map((tag) => ({ kind: 'tap' as const, tag }));
    expect(tookTap(tap('uikit.beside.over'), 'uikit.beside')).toBe('the control');
    expect(tookTap(tap('uikit.beside'), 'uikit.beside')).toBe('the target');
    expect(tookTap(tap('uikit.beside', 'uikit.beside.over'), 'uikit.beside')).toBe('both');
    expect(tookTap([{ kind: 'touch', tag: '1,1' }], 'uikit.beside')).toBeUndefined();
    expect(tookTap(tap('uikit.inside'), 'uikit.beside')).toBeUndefined();
  });
});

const rect = { x: 0, y: 0, width: 402, height: 874 };
const list = { ...rect, y: 100, height: 700 };
interface Fake {
  deaf?: boolean;
  leaves?: boolean;
  drops?: 'inset' | 'all';
  turned?: boolean;
  elsewhere?: boolean;
  cold?: boolean;
  noIdb?: boolean;
  rows?: 'none' | 'named';
  listAt?: typeof rect;
  wda?: unknown;
  bar?: { y: number; mute?: boolean; leaves?: number };
  frontSaid?: string;
  /** The first tap sent there brings the lab app back and is logged by none, as in the app switcher. */
  comesBack?: boolean;
  /** A drag's touch is logged this much later, in ms. */
  lateDrags?: number;
  deadAfterDrag?: boolean;
  offReads?: number;
  loses?: (at: string) => boolean;
  lateBy?: (at: string) => number;
  staysUpright?: boolean;
  controlFrom?: number;
  dead?: boolean;
  frameless?: boolean;
}
const TOP_CELLS = ['top-control', 'top-control-landscape'];
const NESTED_FRAMES = Object.fromEntries(
  NESTED_TAGS.flatMap((t, i) => [[t, { x: 51, y: 80 + 84 * i, width: 300, height: 64 }], [`${t}.over`, { x: 151, y: 92 + 84 * i, width: 100, height: 40 }]]),
);
function fakeLeg(o: Fake = {}) {
  let s: LabState;
  let front = 'dev.averi.lab';
  let [left, reads, now] = [0, 0, 0];
  let dragged = false;
  let late: { due: number; events: LabState['events'] }[] = [];
  const files = new Map<string, string | Buffer>();
  const launches: string[] = [];
  const within = (f: typeof rect, x: number, y: number) => x >= f.x && x < f.x + f.width && y >= f.y && y < f.y + f.height;
  const tap = (tag: string) => s.events.push({ kind: 'tap', tag, at: 0 });
  const press = (x: number, y: number) => {
    const had = s.events.length;
    pressNow(x, y);
    const by = o.lateBy?.(`${x},${y}`) ?? 0;
    if (by > 0) late.push({ due: now + by, events: s.events.splice(had) });
  };
  const pressNow = (x: number, y: number) => {
    if (front !== 'dev.averi.lab' && o.comesBack) return void (front = 'dev.averi.lab');
    if (front !== 'dev.averi.lab' || (o.deadAfterDrag && dragged) || o.loses?.(`${x},${y}`)) return;
    if (TOP_CELLS.includes(s.cell) && o.bar !== undefined && y < o.bar.y) {
      if (left < (o.bar.leaves ?? 0)) {
        left++;
        front = 'com.apple.springboard';
      } else if (!o.bar.mute) s.events.push({ kind: 'statusbar', tag: '', at: 0 });
      return;
    }
    touch(x, y);
    if (TOP_CELLS.includes(s.cell)) tap(`${x}.0,${y}.0`);
    if (s.cell !== 'nested-controls') return;
    const row = NESTED_TAGS.find((t) => within(NESTED_FRAMES[t], x, y))!;
    const onOver = within(NESTED_FRAMES[`${row}.over`], x, y);
    if (!(onOver && o.dead)) tap(onOver && !row.endsWith('beneath') ? `${row}.over` : row);
  };
  const touch = (x: number, y: number) => {
    s.events.push({ kind: 'touch', tag: `${x},${y}`, at: 0 });
    for (const [t, f] of Object.entries(s.frames)) if (s.fields && y >= f.y && y <= f.y + f.height) for (const k of Object.keys(s.fields)) s.fields[k].focused = k === t;
  };
  const drag = (x: number, y: number) => {
    if (o.leaves && y > s.screen.height - 5) front = 'com.apple.springboard';
    if (o.drops === 'all' || (o.drops === 'inset' && y > s.screen.height - 20)) return;
    dragged = true;
    if (o.turned) touch(y, x);
    else touch(x, y);
    if (o.lateDrags !== undefined) late.push({ due: now + o.lateDrags, events: s.events.splice(-1) });
  };
  const nested = () => (s.cell === 'nested-controls' && !o.elsewhere ? Object.entries(NESTED_FRAMES).map(([t, frame]) => ({ id: labId(s.cell, t), frame })) : []);
  const nodes = () => Object.entries(s.fields ?? {}).map(([t, f]) => ({ AXUniqueId: labId(s.cell, t), AXValue: '••••', ...(f.value === '' ? { placeholder: '••••' } : {}), ...(f.focused ? { help: 'editing' } : {}) }));
  const title = () => (s.cell.includes('bare') ? 'Bare rows' : s.cell);
  const wdaTree = () => {
    if (o.wda !== undefined) return o.wda;
    if (o.elsewhere || reads++ < (o.offReads ?? 0)) return { value: { type: 'Application', name: 'SpringBoard', rect, children: [] } };
    const table = { type: 'Table', rect: list, children: o.rows === 'none' ? [] : [{ type: 'Cell', rect: { ...rect, y: 100, height: 88 }, ...(o.rows === 'named' ? { label: 'A row' } : {}), children: [] }] };
    return { value: { type: 'Application', rect, children: [{ type: 'StaticText', label: title(), rect }, table, ...nodes().map((n) => ({ type: 'SecureTextField', rawIdentifier: n.AXUniqueId, value: n.AXValue, rect })), ...nested().map((n) => ({ type: 'Button', rawIdentifier: n.id, name: n.id, label: n.id, rect: n.frame }))] } };
  };
  const describeAll = async () => {
    if (o.noIdb) throw new Error('No translation object returned');
    return JSON.stringify(o.elsewhere ? [] : [{ AXLabel: title() }, ...nodes(), ...nested().map((n) => ({ AXUniqueId: n.id, AXLabel: n.id, type: 'Button', role: 'AXButton', enabled: true, frame: n.frame }))]);
  };
  const lab = {
    async launch(cell: string) {
      launches.push(cell);
      if (o.cold && launches.length === 1) throw new Error('the app did not report ready within 10 s');
      front = 'dev.averi.lab';
      [late, dragged] = [[], false];
      const tags = Object.values(SECURE_CELLS).find((c) => c.cell === cell)?.tags ?? [];
      const screen = cell.endsWith('-landscape') && !(o.staysUpright && launches.filter((c) => c === cell).length > 1) ? { ...rect, width: 874, height: 402 } : rect;
      s = {
        cell,
        ready: true,
        screen,
        scale: 3,
        frames: {
          ...Object.fromEntries(tags.map((t, i) => [t, { x: 0, y: 100 + 50 * i, width: 300, height: 40 }])),
          ...(cell === 'nested-controls' && !o.frameless ? NESTED_FRAMES : {}),
          ...(TOP_CELLS.includes(cell) ? { control: { ...screen, y: o.controlFrom ?? 0 } } : {}),
        },
        events: [],
        safeArea: { top: 0, left: 0, right: 0, bottom: 20 },
        scrollViews: { list: o.listAt ?? list },
        fields: Object.fromEntries(tags.map((t) => [t, { value: '', focused: false, error: null }])),
      } as unknown as LabState;
      return s;
    },
    async state() {
      for (const l of late.filter((x) => x.due <= now)) s.events.push(...l.events);
      late = late.filter((x) => x.due > now);
      return structuredClone(s);
    },
    describeAll,
    trees: async () => [
      { source: 'wda', suffix: '.wda.json', payload: JSON.stringify(wdaTree()) },
      { source: 'idb', suffix: '.idb.json', payload: await describeAll() },
    ],
    tap: async (x: number, y: number) => press(x, y),
    async idb(...args: string[]) {
      if (args[1] === 'swipe') drag(Number(args[2]), Number(args[3]));
      if (args[1] === 'text' && !o.deaf) for (const f of Object.values(s.fields!)) if (f.focused) f.value += args[2];
      return { stdout: '[]', stderr: '' };
    },
    screenshot: async () => Buffer.from('png'),
    close: async () => {},
  } as unknown as MeasureLab;
  const leg: Leg = {
    lab: () => lab,
    wda: {
      source: async () => wdaTree(),
      front: async () => o.frontSaid ?? front,
      async post(route, body) {
        if (route === '/orientation') return 200;
        const { x, y } = (body as { actions: { actions: { x: number; y: number }[] }[] }).actions[0].actions[0];
        drag(x, y);
        return 200;
      },
    },
    write: (f, d) => void files.set(f, d),
    wait: async (ms) => void (now += ms),
  };
  return { leg, files, launches };
}

describe('the legs over a fake lab', () => {
  it('a188: each list as WDA gives it, and whether averi leaves it out; the raw trees beside the answer', async () => {
    const { leg, files } = fakeLeg();
    const a = await measure('a188', leg, { apps: ['native', 'react-native'], drags: true });
    expect(a.missing).toEqual([]);
    expect(a.readings).toHaveLength(3);
    expect(a.readings[0]).toMatchObject({ cell: 'bare-rows', wdaScrollViews: [{ nodesUnder: 1, namedUnder: 0, bareRows: 1, leftOutAsEmpty: true }], list: 'left out as empty', bareRows: 1 });
    expect([...files.keys()]).toEqual(expect.arrayContaining(['bare-rows.wda.json', 'bare-rows.idb.json', 'rn-bare-rows.wda.json', 'answer.json']));
    expect(JSON.parse(String(files.get('answer.json')))).toEqual(a);
  });

  it("a188: React Native's bare rows as WebDriverAgent listed them, the app reporting its list: 24 bare rows, the list kept", async () => {
    const wda: unknown = JSON.parse(readFileSync(new URL('../../docs/truth/live-records/ios-measure/a188/rn-bare-rows.wda.json', import.meta.url), 'utf8'));
    const listAt = { x: 0, y: 124.33, width: 402, height: 749.67 };
    const a = await measure('a188', fakeLeg({ wda, listAt }).leg, { apps: ['react-native'], drags: true });
    expect(a.missing).toEqual([]);
    expect(a.readings).toEqual([expect.objectContaining({ cell: 'rn-bare-rows', list: 'kept', bareRows: 24 })]);
  });

  it("a188: no scroll view of WDA's where the app's list is: said as the answer", async () => {
    const a = await measure('a188', fakeLeg({ listAt: { ...rect, y: 300, height: 100 } }).leg, { apps: ['react-native'], drags: true });
    expect(a.readings).toEqual([expect.objectContaining({ list: 'no scroll view matches', bareRows: 0 })]);
    expect(a.missing).toEqual([expect.stringMatching(/^no cell's list held a bare row/)]);
  });

  it('a188: a list with nothing under it is not called left out as empty; with no bare row in any cell the leg is not whole', async () => {
    const none = await measure('a188', fakeLeg({ rows: 'none' }).leg, { apps: ['native', 'react-native'], drags: true });
    expect(none.readings).toHaveLength(3);
    expect(none.readings[0]).toMatchObject({ list: 'listed with nothing under it', bareRows: 0 });
    expect(none.missing).toEqual([expect.stringMatching(/^no cell's list held a bare row/)]);
    const named = await measure('a188', fakeLeg({ rows: 'named' }).leg, { apps: ['native'], drags: true });
    expect(named.readings[0]).toMatchObject({ list: 'kept', bareRows: 0 });
    expect(named.missing).toHaveLength(1);
  });

  it("an app that was not built: what it would have shown is missing, field by field; the simulator's model and runtime in the answer", async () => {
    const device = { model: 'iPhone-17', runtime: 'iOS 27.0' };
    const { leg, files } = fakeLeg();
    const a = await measure('a188', leg, { apps: ['native'], unbuilt: ['react-native'], drags: true, device });
    expect(a.missing).toEqual(['rn-bare-rows: the react-native app was not built and installed']);
    expect(JSON.parse(String(files.get('answer.json')))).toMatchObject({ device });
    const b = await measure('a192', fakeLeg().leg, { apps: ['native'], unbuilt: ['react-native'], drags: true });
    expect(b.missing).toEqual(['rn-word', 'rn-dots', 'rn-none'].map((t) => `rn-secure ${t}: the react-native app was not built and installed`));
  });

  it('trees of another screen are missing in every leg, never a reading', async () => {
    const o = { apps: ['react-native'], drags: false } as const;
    const a188 = await measure('a188', fakeLeg({ elsewhere: true }).leg, o);
    expect(a188).toMatchObject({ readings: [], missing: [expect.stringMatching(/^rn-bare-rows: the wda and idb trees do not show/)] });
    expect(await measure('a192', fakeLeg({ elsewhere: true }).leg, o)).toMatchObject({ readings: [], missing: [expect.stringMatching(/^rn-secure: the wda and idb trees do not show/)] });
    expect(await measure('drivers', fakeLeg({ elsewhere: true }).leg, o)).toMatchObject({ readings: [], missing: [expect.stringMatching(/^insets: the wda and idb trees do not show/)] });
    const a219 = await measure('a219', fakeLeg({ elsewhere: true }).leg, o);
    expect(a219.readings).toHaveLength(2);
    expect(a219.missing).toEqual(['insets wda tree', 'insets idb tree', 'insets-landscape wda tree', 'insets-landscape idb tree'].map((w) => expect.stringContaining(`${w}: does not show`)));
  });

  it('a cold launch that fails is asked once more, in every leg', async () => {
    for (const name of ['drivers', 'a188', 'a192', 'a219']) {
      const { leg, launches } = fakeLeg({ cold: true });
      expect((await measure(name, leg, { apps: ['native'], drags: false })).missing, name).toEqual([]);
      expect(launches[1], name).toBe(launches[0]);
    }
  });

  it('a192: every field read empty and typed, with what tells the two apart', async () => {
    const a = await measure('a192', fakeLeg().leg, { apps: ['native', 'react-native'], drags: true });
    expect(a.missing).toEqual([]);
    expect(a.readings).toHaveLength(9);
    expect(a.readings[1]).toMatchObject({ tag: 'swiftui-dots', model: SECRET, idb: { emptyFromTypedBy: ['placeholder'], byFocusAlone: ['help'] }, wda: { emptyFromTypedBy: [] } });
  });

  it('a192: text that never reached a field is missing, never a reading of a typed one', async () => {
    const a = await measure('a192', fakeLeg({ deaf: true }).leg, { apps: ['react-native'], drags: true });
    expect(a.missing).toEqual(['rn-word', 'rn-dots', 'rn-none'].map((t) => `rn-secure ${t}: the model holds "", not the text typed`));
  });

  it('a219: both orientations, each drag by idb and by WebDriverAgent, and which of them left the app', async () => {
    const a = await measure('a219', fakeLeg({ leaves: true }).leg, { apps: ['native'], drags: true });
    expect(a.missing).toEqual([]);
    const readings = a.readings as { held: string; safeArea: { bottom: number }; drags: { driver: string; name: string; leftApp: boolean }[] }[];
    expect(readings.map((r) => [r.held, r.safeArea.bottom, r.drags.length])).toEqual([['upright', 20, 12], ['sideways', 20, 12]]);
    for (const d of readings.flatMap((r) => r.drags)) expect(d.leftApp, `${d.driver} ${d.name}`).toBe(d.name.endsWith('edge'));
  });

  it('a219: where another app is said in front, the picture is taken before the tap that tells, which may open another app', async () => {
    const { leg } = fakeLeg({ leaves: true });
    const lab = leg.lab('native');
    const log: string[] = [];
    leg.lab = () => ({
      ...lab,
      launch: async (cell) => (log.push('launch'), lab.launch(cell)),
      idb: async (...args) => (log.push('drag'), lab.idb(...args)),
      tap: async (x, y) => (log.push('tap'), lab.tap(x, y)),
      screenshot: async () => (log.push('shot'), lab.screenshot()),
    });
    const { post } = leg.wda;
    leg.wda.post = async (route, body) => (log.push('drag'), post(route, body));
    await measure('a219', leg, { apps: ['native'], drags: true });
    expect(log.join(' ')).toContain('drag shot tap tap tap launch');
    expect(log.join(' ')).not.toMatch(/drag tap|tap tap tap shot/);
  });

  it("a219: a drag that left for a screen whose first tap brings the app back is missing, never 'stayed', its picture kept", async () => {
    const { leg, files } = fakeLeg({ leaves: true, comesBack: true });
    const a = await measure('a219', leg, { apps: ['native'], drags: true });
    const untold = ['insets', 'insets-landscape'].flatMap((cell) => ['idb', 'wda'].flatMap((by) => ['up-edge', 'sideways-edge'].map((d) => `${cell} ${by} ${d}`)));
    expect(a.missing).toEqual(untold.map((what) => `${what}: WebDriverAgent names com.apple.springboard in front, and no tap tells whether the app was left`));
    expect((a.readings as { drags: { name: string }[] }[]).flatMap((r) => r.drags).filter((d) => d.name.endsWith('edge'))).toEqual([]);
    for (const what of untold) expect([...files.keys()]).toContain(`${what.replaceAll(' ', '.')}.png`);
  });

  it('a219: where the picture before the telling tap failed, none is taken after it', async () => {
    const { leg, files } = fakeLeg({ leaves: true });
    const lab = leg.lab('native');
    let gone = false;
    const { front } = leg.wda;
    leg.wda.front = async () => {
      const f = await front();
      gone = f !== 'dev.averi.lab';
      return f;
    };
    leg.lab = () => ({
      ...lab,
      screenshot: async () => {
        if (!gone) return lab.screenshot();
        gone = false;
        throw new Error('no picture');
      },
    });
    const a = await measure('a219', leg, { apps: ['native'], drags: true });
    expect(a.missing).toEqual([]);
    const pictured = [...files.keys()].filter((f) => /^insets\..*-(above|middle|edge)\.png$/.test(f));
    expect(pictured).toEqual(['idb', 'wda'].flatMap((by) => ['up', 'sideways'].map((d) => `insets.${by}.${d}-middle.png`)));
  });

  it("a219: another app said in front while the lab app still takes taps: stayed, never 'left the app'", async () => {
    const { leg, launches } = fakeLeg({ frontSaid: 'com.apple.springboard' });
    const a = await measure('a219', leg, { apps: ['native'], drags: true });
    expect(a.missing).toEqual([]);
    const drags = (a.readings as { drags: { outcome: string; front: string; leftApp: boolean; touches: unknown[] }[] }[]).flatMap((r) => r.drags);
    expect(drags).toHaveLength(24);
    for (const d of drags) expect(d).toMatchObject({ outcome: 'stayed, touch seen', front: 'com.apple.springboard', leftApp: false, touches: [expect.anything()] });
    expect(launches.filter((c) => c === 'insets')).toHaveLength(1 + 12);
  });

  it("a219: another app said in front, and idb's points unknown or its tap logged elsewhere: missing, no outcome", async () => {
    const blind = await measure('a219', fakeLeg({ loses: () => true, leaves: true }).leg, { apps: ['native'], drags: true });
    const drags = (blind.readings as { drags: { name: string; outcome: string }[] }[]).flatMap((r) => r.drags);
    expect(drags.filter((d) => d.outcome === 'left the app' || d.name.endsWith('edge'))).toEqual([]);
    expect(drags).toHaveLength(2 * 4);
    expect(blind.missing).toContain('insets wda up-edge: WebDriverAgent names com.apple.springboard in front, and no tap tells whether the app was left');
    const late = await measure('a219', fakeLeg({ lateDrags: 1500, frontSaid: 'com.apple.springboard', deadAfterDrag: true }).leg, { apps: ['native'], drags: true });
    expect((late.readings as { drags: unknown[] }[]).map((r) => r.drags)).toEqual([[], []]);
    expect(late.missing).toHaveLength(24);
  });

  it('a219: a drag from the inset that the app saw nothing of is an outcome of its own, shown, and the app launched again', async () => {
    const { leg, files, launches } = fakeLeg({ drops: 'inset' });
    const a = await measure('a219', leg, { apps: ['native'], drags: true });
    expect(a.missing).toEqual([]);
    const drags = (a.readings as { drags: { driver: string; name: string; outcome: string }[] }[])[0].drags;
    for (const d of drags) expect(d.outcome, `${d.driver} ${d.name}`).toBe(d.name.endsWith('above') ? 'stayed, touch seen' : 'stayed, no touch');
    expect([...files.keys()].filter((f) => /^insets\.idb\..*png$/.test(f))).toEqual(['up-middle', 'sideways-middle', 'up-edge', 'sideways-edge'].map((n) => `insets.idb.${n}.png`));
    expect(launches.filter((c) => c === 'insets')).toHaveLength(1 + 2 * 5);
  });

  it('a219: a control drag never seen, or any seen elsewhere than sent, is missing', async () => {
    const none = await measure('a219', fakeLeg({ drops: 'all' }).leg, { apps: ['native'], drags: true });
    expect(none.missing).toHaveLength(2 * 2 * 2);
    expect(none.missing[0]).toBe('insets idb up-above: the app saw no touch of the control drag sent from 201,842');
    const turned = await measure('a219', fakeLeg({ turned: true }).leg, { apps: ['native'], drags: true });
    expect(turned.missing).toHaveLength(2 * 2 * 6);
    expect(turned.missing[0]).toBe('insets idb up-above: sent from 201,842, seen at 842,201');
  });

  it("a219: the tap that tells idb's points is sent again when lost or late, its late line no drag's", async () => {
    let sent = 0;
    for (const o of [{ loses: () => sent++ % 2 === 0 }, { lateBy: () => 700 }]) {
      const a = await measure('a219', fakeLeg(o).leg, { apps: ['native'], drags: true });
      expect(a.missing).toEqual([]);
      expect((a.readings as { drags: unknown[] }[]).map((x) => x.drags.length)).toEqual([12, 12]);
    }
  });

  it("a219: idb's read failing loses its tree alone, the insets and the drags are read", async () => {
    const a = await measure('a219', fakeLeg({ noIdb: true }).leg, { apps: ['native'], drags: true });
    expect(a.missing).toEqual(['insets', 'insets-landscape'].map((c) => `${c} idb tree: No translation object returned`));
    expect((a.readings as { drags: unknown[] }[]).map((x) => x.drags.length)).toEqual([12, 12]);
  });

  it("a held cell's WDA tree of another screen is read again, once", async () => {
    for (const leg of ['a219', 'a243']) {
      const { leg: fake, files } = fakeLeg({ offReads: 1 });
      const a = await measure(leg, fake, { apps: ['native'], drags: false });
      expect(a.missing, leg).toEqual([]);
      expect(String(files.get(leg === 'a219' ? 'insets.wda.json' : 'top-control.wda.json')), leg).not.toContain('SpringBoard');
    }
    expect((await measure('a219', fakeLeg({ offReads: 2 }).leg, { apps: ['native'], drags: false })).missing).toEqual(['insets wda tree: does not show the cell']);
  });

  it('a219 without drags reads the insets alone; an unknown leg is refused', async () => {
    const a = await measure('a219', fakeLeg().leg, { apps: ['native'], drags: false });
    expect((a.readings as { drags: unknown[] }[]).map((r) => r.drags)).toEqual([[], []]);
    await expect(measure('a1', fakeLeg().leg, { apps: ['native'], drags: false })).rejects.toThrow('no leg a1');
  });
});

describe('a245: which of two overlapping controls takes the tap', () => {
  const run = (o: Fake = {}) => measure('a245', fakeLeg(o).leg, { apps: ['native'], drags: false });

  it("every row: the one that fired, both raw nodes by each source, and averi's reply over that source's tree", async () => {
    const { leg, files } = fakeLeg();
    const a = await measure('a245', leg, { apps: ['native'], drags: false });
    expect(a.missing).toEqual([]);
    expect((a.readings as { tag: string; took: string }[]).map((r) => [r.tag, r.took])).toEqual(NESTED_TAGS.map((t) => [t, t.endsWith('beneath') ? 'the target' : 'the control']));
    const id = 'lab.nested-controls.uikit.beside';
    expect(a.readings.find((r) => (r as { tag: string }).tag === 'uikit.beside')).toMatchObject({
      tappedAt: [201, 532],
      wda: { target: { rawIdentifier: id }, over: { rawIdentifier: `${id}.over` }, averi: expect.stringContaining(`Tapped id:"${id}"`) },
      idb: { target: { AXUniqueId: id }, over: { AXUniqueId: `${id}.over` }, averi: expect.stringContaining(id) },
    });
    expect([...files.keys()]).toEqual(expect.arrayContaining(['nested-controls.wda.json', 'nested-controls.idb.json', 'nested-controls.png']));
  });

  it('a tap neither logged, or a row the app tells no frame of, is missing and no reading', async () => {
    const dead = await run({ dead: true });
    expect(dead.readings).toEqual([]);
    expect(dead.missing).toHaveLength(NESTED_TAGS.length);
    expect(dead.missing[0]).toMatch(/^nested-controls swiftui\.inside: neither/);
    expect(await run({ frameless: true })).toMatchObject({ readings: [], missing: NESTED_TAGS.map((t) => `nested-controls ${t}: the app reports no frame`) });
  });

  it('a tap nothing logged is sent again, a bounded number of times; one that was logged never is', async () => {
    const sent: string[] = [];
    const firstLost = await run({ loses: (at) => sent.push(at) > 0 && sent.filter((x) => x === at).length === 1 });
    expect(firstLost.missing).toEqual([]);
    expect(sent).toHaveLength(NESTED_TAGS.length * 2 * 2);
    const all: string[] = [];
    expect((await run({ loses: (at) => all.push(at) > 0 })).missing).toHaveLength(NESTED_TAGS.length);
    expect(all).toHaveLength(NESTED_TAGS.length * 3);
    const dead: string[] = [];
    await run({ dead: true, loses: (at) => dead.push(at) < 0 });
    expect(dead).toHaveLength(NESTED_TAGS.length * 2);
  });

  it("a clear tap logged late and sent again is never the centre tap's", async () => {
    const a = await run({ lateBy: (at) => (at.startsWith('81,') ? 700 : 0) });
    expect(a.missing).toEqual([]);
    expect((a.readings as { tag: string; took: string }[]).map((r) => r.took)).toEqual(NESTED_TAGS.map((t) => (t.endsWith('beneath') ? 'the target' : 'the control')));
  });

  it('a row not told is shown, a bounded number of them', async () => {
    const { leg, files } = fakeLeg({ dead: true });
    await measure('a245', leg, { apps: ['native'], drags: false });
    expect([...files.keys()].filter((f) => f.includes('untold'))).toEqual(NESTED_TAGS.slice(0, 6).map((t) => `nested-controls.untold.${t}.png`));
  });

  it('trees of another screen: missing, though what fired is kept', async () => {
    const a = await run({ elsewhere: true });
    expect(a.missing).toEqual([expect.stringMatching(/^nested-controls trees: the wda and idb trees do not show/)]);
    expect(a.readings).toHaveLength(NESTED_TAGS.length);
  });
});

describe("a243: whose is a tap at an iPad's top", () => {
  interface Held { cell: string; held: string; safeArea: { bottom: number }; taps: { at: [number, number]; took?: string }[] }
  const run = async (o: Fake = {}, upright = true) => {
    const a = await measure('a243', fakeLeg(o).leg, { apps: ['native'], drags: false, upright });
    return { missing: a.missing, readings: a.readings as Held[] };
  };

  it('every point upright and sideways, the insets beside them', async () => {
    const { missing, readings } = await run({ bar: { y: 24 } });
    expect(missing).toEqual([]);
    expect(readings.map((r) => [r.held, r.safeArea.bottom, r.taps.length])).toEqual([['upright', 20, 21], ['sideways', 20, 21]]);
    for (const t of readings.flatMap((r) => r.taps)) expect(t.took, t.at.join()).toBe(t.at[1] < 24 ? 'the status bar' : "the app's control");
  });

  it('sideways alone where upright is not asked', async () => {
    expect((await run({}, false)).readings.map((r) => r.cell)).toEqual(['top-control-landscape']);
  });

  it('a tap nothing logged is missing, never the status bar for want of a word', async () => {
    const { missing, readings } = await run({ bar: { y: 5, mute: true } });
    expect(missing).toHaveLength(2 * 3);
    expect(missing[0]).toMatch(/^top-control clock 36,4: neither/);
    expect(readings[0].taps.filter((t) => t.took === undefined)).toHaveLength(3);
  });

  it("another app said in front with the control still taking taps: not told, never 'left the app'", async () => {
    const { missing, readings } = await run({ bar: { y: 5, mute: true }, frontSaid: 'com.apple.springboard' });
    expect(readings.flatMap((r) => r.taps).filter((t) => t.took === undefined)).toHaveLength(2 * 3);
    expect(missing).toHaveLength(2 * 3);
    expect(missing[0]).toContain('com.apple.springboard');
  });

  it('left the app: only when both asks say so and the control takes no tap after either; asks that differ tell nothing', async () => {
    const tops = (r: Held[]) => r[0].taps.slice(0, 3).map((t) => t.took);
    const left = await run({ bar: { y: 5, leaves: 99 } });
    expect(left.missing).toEqual([]);
    expect(tops(left.readings)).toEqual(Array(3).fill('left the app'));
    const once = await run({ bar: { y: 5, leaves: 1 } });
    expect(once.missing).toHaveLength(1);
    expect(tops(once.readings)).toEqual([undefined, 'the status bar', 'the status bar']);
  });

  it('the tap that tells the orientation, and the one that tells whether the control still takes taps, are sent again when lost', async () => {
    let sent = 0;
    expect((await run({ bar: { y: 24 }, loses: (at) => at === '100,150' && sent++ % 2 === 0 })).missing).toEqual([]);
  });

  it("a line logged late is never the next point's, and tells that the app was not left", async () => {
    const bar = await run({ bar: { y: 24 }, lateBy: (at) => (Number(at.split(',')[1]) < 24 ? 1200 : 0) });
    for (const t of bar.readings.flatMap((r) => r.taps)) expect(t.took, t.at.join()).toBe(t.at[1] < 24 ? undefined : "the app's control");
    const all = await run({ lateBy: () => 700, frontSaid: 'com.apple.springboard' });
    expect(all.readings.flatMap((r) => r.taps).filter((t) => t.took !== undefined)).toEqual([]);
    expect(all.missing).toHaveLength(2 * 21);
  });

  it('launched again and held the other way, a cell is measured no further', async () => {
    const { missing, readings } = await run({ bar: { y: 5, mute: true }, staysUpright: true }, false);
    expect(readings[0].taps).toEqual([]);
    expect(missing).toHaveLength(21);
    expect(missing[20]).toContain('held upright');
  });

  it('a point whose tap threw has the cell launched again before the next', async () => {
    const { leg, launches } = fakeLeg({ loses: (at) => {
      if (at === '36,4') throw new Error('idb failed');
      return false;
    } });
    const a = await measure('a243', leg, { apps: ['native'], drags: false, upright: true });
    expect(a.missing[0]).toBe('top-control clock 36,4: idb failed');
    expect(launches.filter((c) => c === 'top-control')).toHaveLength(2);
  });

  it('a point not told is shown, a bounded number of them in each cell', async () => {
    const { leg, files } = fakeLeg({ bar: { y: 24, mute: true } });
    await measure('a243', leg, { apps: ['native'], drags: false });
    const shots = [...files.keys()].filter((f) => f.includes('untold'));
    expect(shots).toHaveLength(2 * 6);
    expect(shots[0]).toBe('top-control.untold.clock-4.png');
  });

  it('a control that does not lie up to the top, or that never logs, is measured no further', async () => {
    const low = await run({ controlFrom: 32 });
    expect(low.missing).toEqual(TOP_CELLS.map((c) => expect.stringMatching(new RegExp(`^${c}: the control does not`))));
    expect(low.readings.map((r) => r.taps)).toEqual([[], []]);
    expect((await run({ bar: { y: 999, mute: true } })).missing).toEqual(TOP_CELLS.map((c) => expect.stringMatching(new RegExp(`^${c}: a tap at 100,150`))));
  });
});

describe('the records kept in the repo', () => {
  it("in place of an earlier run's, every text without the host's paths, a log under a name git takes", () => {
    const dir = mkdtempSync(join(tmpdir(), 'measure-records-'));
    try {
      const [from, to] = [join(dir, 'from'), join(dir, 'to')];
      mkdirSync(join(from, 'sub'), { recursive: true });
      mkdirSync(to);
      writeFileSync(join(to, 'old.json'), '{}');
      writeFileSync(join(from, 'answer.json'), `at ${from}/x`);
      writeFileSync(join(from, 'sub', 'run.log'), 'ran');
      writeFileSync(join(from, 'a.png'), Buffer.from([0xff, 0x00, 0xfe]));
      expect(keep(from, to, [[from, '<a188>']])).toBe(3);
      expect(readFileSync(join(to, 'answer.json'), 'utf8')).toBe('at <a188>/x');
      expect(readFileSync(join(to, 'sub', 'run.log.txt'), 'utf8')).toBe('ran');
      expect([...readFileSync(join(to, 'a.png'))]).toEqual([0xff, 0x00, 0xfe]);
      expect(() => readFileSync(join(to, 'old.json'))).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an earlier record is replaced by one that measured as much or more, never by a poorer one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'measure-records-'));
    try {
      const to = join(dir, 'to');
      const run = (name: string, file: string, v: unknown) => {
        mkdirSync(join(dir, name), { recursive: true });
        writeFileSync(join(dir, name, file), JSON.stringify(v));
        return join(dir, name);
      };
      const good = run('good', 'answer.json', { missing: [], readings: [1, 2, 3] });
      expect(keepBetter(good, to, [])).toEqual({ files: 1 });
      const lost = run('lost', 'answer.json', { missing: ['x'], readings: [1, 2, 3] });
      expect(keepBetter(lost, to, [])).toEqual({ left: expect.stringContaining('1 missing') });
      expect(keepBetter(run('half', 'answer.json', { missing: [], readings: [1] }), to, [])).toHaveProperty('left');
      expect(keepBetter(run('cut', 'other.json', {}), to, [])).toHaveProperty('left');
      expect(JSON.parse(readFileSync(join(to, 'answer.json'), 'utf8'))).toEqual({ missing: [], readings: [1, 2, 3] });
      expect(keepBetter(good, to, [])).toEqual({ files: 1 });
      const full = join(dir, 'full');
      expect(keepBetter(run('nine', 'answer.json', { missing: Array(9).fill('x'), readings: Array(9).fill(1) }), full, [])).toEqual({ files: 1 });
      expect(keepBetter(run('eight', 'answer.json', { missing: ['x'], readings: Array(8).fill(1) }), full, [])).toEqual({ files: 1 });
      expect(keepBetter(join(dir, 'nine'), full, [])).toHaveProperty('left');
      const taps = join(dir, 'taps');
      const tapped = (name: string, missing: string[], ...cells: number[]) => run(name, 'answer.json', { missing, readings: cells.map((n) => ({ taps: [...Array(n).fill({ took: 'both' }), {}] })) });
      expect(keepBetter(tapped('t1', ['x', 'y'], 21, 19), taps, [])).toEqual({ files: 1 });
      expect(keepBetter(tapped('t2', ['x'], 21, 0), taps, [])).toEqual({ left: expect.stringContaining('40 taps told') });
      expect(keepBetter(run('t3', 'other.json', {}), taps, [])).toHaveProperty('left');
      expect(keepBetter(tapped('t4', ['x', 'y', 'z'], 21, 20), taps, [])).toEqual({ files: 1 });
      const cap = join(dir, 'cap');
      expect(keepBetter(run('c1', 'manifest.json', { captures: [1, 2] }), cap, [])).toEqual({ files: 1 });
      expect(keepBetter(run('c2', 'manifest.json', { captures: [1], failed: [{}] }), cap, [])).toHaveProperty('left');
      const judged = join(dir, 'judged');
      const told = (name: string, verdict: string, readings: number, missing: string[] = []) => run(name, 'answer.json', { judged: { verdict, why: '' }, missing, readings: Array(readings).fill(1) });
      expect(keepBetter(told('v1', 'PASS', 61), judged, [])).toEqual({ files: 1 });
      expect(keepBetter(told('v2', 'INCONCLUSIVE', 60), judged, [])).toHaveProperty('left');
      expect(keepBetter(told('v3', 'FAIL', 60, ['x']), judged, [])).toEqual({ files: 1 });
      expect(keepBetter(told('v4', 'FAIL', 9, ['x']), judged, [])).toHaveProperty('left');
      expect(keepBetter(told('v5', 'INCONCLUSIVE', 59, ['x']), judged, [])).toHaveProperty('left');
      expect(keepBetter(run('v6', 'answer.json', { missing: ['x'], readings: [1] }), judged, [])).toHaveProperty('left');
      expect(keepBetter(run('v7', 'other.json', {}), judged, [])).toHaveProperty('left');
      expect(keepBetter(told('v8', 'FAIL', 65), judged, [])).toEqual({ files: 1 });
      expect(keepBetter(told('v9', 'PASS', 61), judged, [])).toEqual({ files: 1 });
      expect(keepBetter(told('v10', 'PASS', 60), judged, [])).toHaveProperty('left');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
