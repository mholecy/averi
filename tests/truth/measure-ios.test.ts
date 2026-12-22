import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Run } from '../../scripts/truth/batch/bounded.js';
import { dragsOver, idbPointOf, measure, SECRET, SECURE_CELLS, toldApartBy, type Leg, type MeasureLab } from '../../scripts/truth/measure-ios.js';
import { keep } from '../../scripts/truth/measure-records.js';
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
      'pkill -f idb_companion --udid MINE',
      'idb disconnect MINE',
      'xcrun simctl shutdown MINE',
      'xcrun simctl delete MINE',
    ]);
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
/** A fake lab and what it wrote. `deaf`: typing reaches no field. `leaves`: a drag from the edge leaves the app. */
function fakeLeg(o: { deaf?: boolean; leaves?: boolean } = {}) {
  let s: LabState;
  let front = 'dev.averi.lab';
  const files = new Map<string, string | Buffer>();
  const touch = (x: number, y: number) => {
    s.events.push({ kind: 'touch', tag: `${x},${y}`, at: 0 });
    for (const [t, f] of Object.entries(s.frames)) if (s.fields && y >= f.y && y <= f.y + f.height) for (const k of Object.keys(s.fields)) s.fields[k].focused = k === t;
    if (o.leaves && y > s.screen.height - 5) front = 'com.apple.springboard';
  };
  const nodes = () => Object.entries(s.fields ?? {}).map(([t, f]) => ({ AXUniqueId: labId(s.cell, t), AXValue: '••••', ...(f.value === '' ? { placeholder: '••••' } : {}) }));
  const lab = {
    async launch(cell: string) {
      front = 'dev.averi.lab';
      const tags = Object.values(SECURE_CELLS).find((c) => c.cell === cell)?.tags ?? [];
      const screen = cell === 'insets-landscape' ? { ...rect, width: 874, height: 402 } : rect;
      s = { cell, ready: true, screen, scale: 3, frames: Object.fromEntries(tags.map((t, i) => [t, { x: 0, y: 100 + 50 * i, width: 300, height: 40 }])), events: [], safeArea: { top: 0, left: 0, right: 0, bottom: 20 }, fields: Object.fromEntries(tags.map((t) => [t, { value: '', focused: false, error: null }])) } as unknown as LabState;
      return s;
    },
    state: async () => structuredClone(s),
    trees: async () => [
      { source: 'idb', suffix: '.idb.json', payload: JSON.stringify(nodes()) },
      { source: 'wda', suffix: '.wda.json', payload: JSON.stringify({ value: { type: 'Application', rect, children: [{ type: 'Table', rect: { ...rect, y: 100, height: 700 }, children: [{ type: 'Cell', rect: { ...rect, y: 100, height: 80 }, children: [] }] }, ...nodes().map((n) => ({ type: 'SecureTextField', rawIdentifier: n.AXUniqueId, value: n.AXValue, rect }))] } }) },
    ],
    tap: async (x: number, y: number) => touch(x, y),
    async idb(...args: string[]) {
      if (args[1] === 'swipe') touch(Number(args[2]), Number(args[3]));
      if (args[1] === 'text' && !o.deaf) for (const f of Object.values(s.fields!)) if (f.focused) f.value += args[2];
      return { stdout: '[]', stderr: '' };
    },
    screenshot: async () => Buffer.from('png'),
    close: async () => {},
  } as unknown as MeasureLab;
  const leg: Leg = {
    lab: () => lab,
    wda: {
      source: async () => ({}),
      front: async () => front,
      async post(_route, body) {
        const { x, y } = (body as { actions: { actions: { x: number; y: number }[] }[] }).actions[0].actions[0];
        touch(x, y);
        return 200;
      },
    },
    write: (f, d) => void files.set(f, d),
    wait: async () => {},
  };
  return { leg, files };
}

describe('the legs over a fake lab', () => {
  it('a188: each list as WDA gives it, and whether averi leaves it out; the raw trees beside the answer', async () => {
    const { leg, files } = fakeLeg();
    const a = await measure('a188', leg, { apps: ['native', 'react-native'], drags: true });
    expect(a.missing).toEqual([]);
    expect(a.readings).toHaveLength(3);
    expect(a.readings[0]).toMatchObject({ cell: 'bare-rows', wdaScrollViews: [{ nodesUnder: 1, namedUnder: 0, leftOutAsEmpty: true }] });
    expect([...files.keys()]).toEqual(expect.arrayContaining(['bare-rows.wda.json', 'bare-rows.idb.json', 'rn-bare-rows.wda.json', 'answer.json']));
    expect(JSON.parse(String(files.get('answer.json')))).toEqual(a);
  });

  it('a192: every field read empty and typed, with what tells the two apart', async () => {
    const a = await measure('a192', fakeLeg().leg, { apps: ['native', 'react-native'], drags: true });
    expect(a.missing).toEqual([]);
    expect(a.readings).toHaveLength(9);
    expect(a.readings[1]).toMatchObject({ tag: 'swiftui-dots', model: SECRET, idb: { emptyFromTypedBy: ['placeholder'] }, wda: { emptyFromTypedBy: [] } });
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
});
