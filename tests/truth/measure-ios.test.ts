import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Run } from '../../scripts/truth/batch/bounded.js';
import { dragsOver, idbPointOf, measure, SECRET, SECURE_CELLS, toldApartBy, type Leg, type MeasureLab } from '../../scripts/truth/measure-ios.js';
import { keep, keepBetter } from '../../scripts/truth/measure-records.js';
import { labId, type LabState } from '../../scripts/truth/schema.js';
import { notScratch, OWNER_LAB_SIMULATOR, pickRuntime, SCRATCH_PREFIX, ScratchSims } from '../../scripts/truth/scratch-sims.js';

// The owner's iOS measurement off the device: which simulators it may touch, what it makes of the raw trees, and each
// leg over a fake lab. The trees here are made up to walk the code; what iOS lists is what the owner's run is for.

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
});

const rect = { x: 0, y: 0, width: 402, height: 874 };
const list = { ...rect, y: 100, height: 700 };
interface Fake {
  /** Typing reaches no field. */
  deaf?: boolean;
  /** A drag from the edge leaves the app. */
  leaves?: boolean;
  /** No touch of a drag is logged: one that starts in the bottom inset, or any. */
  drops?: 'inset' | 'all';
  /** A drag lands turned, as one said in the other orientation's points. */
  turned?: boolean;
  /** The trees list another screen: SpringBoard's by WDA, nothing by idb. */
  elsewhere?: boolean;
  /** The first launch throws. */
  cold?: boolean;
  /** idb's reads of the screen fail. */
  noIdb?: boolean;
  /** What the list holds: bare rows unless said, nothing, or rows with a name. */
  rows?: 'none' | 'named';
  /** Where the app says its list is. */
  listAt?: typeof rect;
  /** WDA's answer, as recorded. */
  wda?: unknown;
}
/** A fake lab and what it wrote; `launches`: the cells launched, in order. */
function fakeLeg(o: Fake = {}) {
  let s: LabState;
  let front = 'dev.averi.lab';
  const files = new Map<string, string | Buffer>();
  const launches: string[] = [];
  const touch = (x: number, y: number) => {
    s.events.push({ kind: 'touch', tag: `${x},${y}`, at: 0 });
    for (const [t, f] of Object.entries(s.frames)) if (s.fields && y >= f.y && y <= f.y + f.height) for (const k of Object.keys(s.fields)) s.fields[k].focused = k === t;
  };
  const drag = (x: number, y: number) => {
    if (o.leaves && y > s.screen.height - 5) front = 'com.apple.springboard';
    if (o.drops === 'all' || (o.drops === 'inset' && y > s.screen.height - 20)) return;
    if (o.turned) touch(y, x);
    else touch(x, y);
  };
  const nodes = () => Object.entries(s.fields ?? {}).map(([t, f]) => ({ AXUniqueId: labId(s.cell, t), AXValue: '••••', ...(f.value === '' ? { placeholder: '••••' } : {}), ...(f.focused ? { help: 'editing' } : {}) }));
  const title = () => (s.cell.includes('bare') ? 'Bare rows' : s.cell);
  const wdaTree = () => {
    if (o.wda !== undefined) return o.wda;
    if (o.elsewhere) return { value: { type: 'Application', name: 'SpringBoard', rect, children: [] } };
    const table = { type: 'Table', rect: list, children: o.rows === 'none' ? [] : [{ type: 'Cell', rect: { ...rect, y: 100, height: 88 }, ...(o.rows === 'named' ? { label: 'A row' } : {}), children: [] }] };
    return { value: { type: 'Application', rect, children: [{ type: 'StaticText', label: title(), rect }, table, ...nodes().map((n) => ({ type: 'SecureTextField', rawIdentifier: n.AXUniqueId, value: n.AXValue, rect }))] } };
  };
  const describeAll = async () => {
    if (o.noIdb) throw new Error('No translation object returned');
    return JSON.stringify(o.elsewhere ? [] : [{ AXLabel: title() }, ...nodes()]);
  };
  const lab = {
    async launch(cell: string) {
      launches.push(cell);
      if (o.cold && launches.length === 1) throw new Error('the app did not report ready within 10 s');
      front = 'dev.averi.lab';
      const tags = Object.values(SECURE_CELLS).find((c) => c.cell === cell)?.tags ?? [];
      const screen = cell === 'insets-landscape' ? { ...rect, width: 874, height: 402 } : rect;
      s = {
        cell,
        ready: true,
        screen,
        scale: 3,
        frames: Object.fromEntries(tags.map((t, i) => [t, { x: 0, y: 100 + 50 * i, width: 300, height: 40 }])),
        events: [],
        safeArea: { top: 0, left: 0, right: 0, bottom: 20 },
        scrollViews: { list: o.listAt ?? list },
        fields: Object.fromEntries(tags.map((t) => [t, { value: '', focused: false, error: null }])),
      } as unknown as LabState;
      return s;
    },
    state: async () => structuredClone(s),
    describeAll,
    trees: async () => [
      { source: 'wda', suffix: '.wda.json', payload: JSON.stringify(wdaTree()) },
      { source: 'idb', suffix: '.idb.json', payload: await describeAll() },
    ],
    tap: async (x: number, y: number) => touch(x, y),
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
      front: async () => front,
      async post(_route, body) {
        const { x, y } = (body as { actions: { actions: { x: number; y: number }[] }[] }).actions[0].actions[0];
        drag(x, y);
        return 200;
      },
    },
    write: (f, d) => void files.set(f, d),
    wait: async () => {},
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
    // The clip React Native lays out: under the 80-pt padding and the title, to the screen's bottom.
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
    // A219's insets are the app's own word: read all the same, its trees missing.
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

  it('a219: a drag from the inset that the app saw nothing of is an outcome of its own, shown, and the app launched again', async () => {
    const { leg, files, launches } = fakeLeg({ drops: 'inset' });
    const a = await measure('a219', leg, { apps: ['native'], drags: true });
    expect(a.missing).toEqual([]);
    const drags = (a.readings as { drags: { driver: string; name: string; outcome: string }[] }[])[0].drags;
    for (const d of drags) expect(d.outcome, `${d.driver} ${d.name}`).toBe(d.name.endsWith('above') ? 'stayed, touch seen' : 'stayed, no touch');
    expect([...files.keys()].filter((f) => /^insets\.idb\..*png$/.test(f))).toEqual(['up-middle', 'sideways-middle', 'up-edge', 'sideways-edge'].map((n) => `insets.idb.${n}.png`));
    // The first launch, then one after every drag of either driver but the control drawn sideways.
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

  it("a219: idb's read failing loses its tree alone, the insets and the drags are read", async () => {
    const a = await measure('a219', fakeLeg({ noIdb: true }).leg, { apps: ['native'], drags: true });
    expect(a.missing).toEqual(['insets', 'insets-landscape'].map((c) => `${c} idb tree: No translation object returned`));
    expect((a.readings as { drags: unknown[] }[]).map((x) => x.drags.length)).toEqual([12, 12]);
  });

  it('a219 without drags reads the insets alone; an unknown leg is refused', async () => {
    const a = await measure('a219', fakeLeg().leg, { apps: ['native'], drags: false });
    expect((a.readings as { drags: unknown[] }[]).map((r) => r.drags)).toEqual([[], []]);
    await expect(measure('a1', fakeLeg().leg, { apps: ['native'], drags: false })).rejects.toThrow('no leg a1');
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
      // One app's cells alone: nothing missing of what it was asked, and yet less.
      expect(keepBetter(run('half', 'answer.json', { missing: [], readings: [1] }), to, [])).toHaveProperty('left');
      expect(keepBetter(run('cut', 'other.json', {}), to, [])).toHaveProperty('left');
      expect(JSON.parse(readFileSync(join(to, 'answer.json'), 'utf8'))).toEqual({ missing: [], readings: [1, 2, 3] });
      expect(keepBetter(good, to, [])).toEqual({ files: 1 });
      // What is missing counts first, how many were read only between equals.
      const full = join(dir, 'full');
      expect(keepBetter(run('nine', 'answer.json', { missing: Array(9).fill('x'), readings: Array(9).fill(1) }), full, [])).toEqual({ files: 1 });
      expect(keepBetter(run('eight', 'answer.json', { missing: ['x'], readings: Array(8).fill(1) }), full, [])).toEqual({ files: 1 });
      expect(keepBetter(join(dir, 'nine'), full, [])).toHaveProperty('left');
      // A capture's word is its manifest.
      const cap = join(dir, 'cap');
      expect(keepBetter(run('c1', 'manifest.json', { captures: [1, 2] }), cap, [])).toEqual({ files: 1 });
      expect(keepBetter(run('c2', 'manifest.json', { captures: [1], failed: [{}] }), cap, [])).toHaveProperty('left');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
