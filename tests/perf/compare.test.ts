import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { comparisonTable, compareBlocks, exitCodeOf, main, parseCompareArgs, type Block, type BlockJson } from '../../scripts/perf/compare.js';
import type { DeviceCall, Window } from '../../scripts/perf/stats.js';

// compare.ts: two builds' baseline JSONs, scenario by scenario. A block is one JSON; the walls below are written so each
// median can be read off by eye.

type RunOf = BlockJson['scenarios'][number]['runs'][number];
const shot = (ms: number): DeviceCall => ({ kind: 'simctl', label: 'simctl io screenshot', startMs: 0, endMs: ms, ok: true });
const run = (wallMs: number, over: { status?: RunOf['status']; deviceCalls?: number; sleptMs?: number; calls?: DeviceCall[] } = {}): RunOf => {
  const window: Window = { calls: over.calls ?? [], sleeps: [] };
  return { status: over.status ?? 'ok', wallMs, cpuMs: 1, deviceCalls: over.deviceCalls ?? 4, calls: {}, deviceMs: 0, deviceBusyMs: 0, hostCalls: 0, hostMs: 0, sleeps: 0, sleptMs: over.sleptMs ?? 500, unaccountedMs: 0, window };
};

const META: BlockJson['meta'] = {
  platform: 'ios', device: 'U-1', described: 'averi-lab iPhone 17, iOS 27', app: 'native', treeSource: 'auto', autoFallback: false, repeat: 3, env: {}, node: 'v22.1.0', cpus: 10,
  commit: { head: 'aaaaaaaa1', dirty: false },
};
let n = 0;
/** A block of one scenario, `tap`, unless it says otherwise. */
const block = (runs: RunOf[], meta: Partial<BlockJson['meta']> = {}): Block => ({
  file: `${++n}.json`,
  json: { meta: { ...META, ...meta }, scenarios: [{ id: 'tap', tool: 'tap', args: { selector: 'a' }, runs }] },
});
const AFTER = { commit: { head: 'bbbbbbbb2', dirty: false } };
const before = (...walls: number[]) => block(walls.map((w) => run(w)));
const after = (...walls: number[]) => block(walls.map((w) => run(w)), AFTER);
const tap = (b: Block[], a: Block[]) => compareBlocks(b, a).scenarios[0];

describe('faster and slower are said only where the blocks show it', () => {
  it('faster: every after-block below every before-block, by more than the blocks of one build differ', () => {
    const s = tap([before(1000, 1010, 1020), before(1030, 1040, 1050)], [after(800, 810, 820), after(790, 800, 805)]);
    expect(s).toMatchObject({
      verdict: 'faster',
      lostOk: false,
      before: { ok: 6, planned: 6, blockWallMs: [1010, 1040], wallMs: 1025 },
      after: { ok: 6, planned: 6, blockWallMs: [810, 800], wallMs: 802.5 },
      wallMs: -222.5,
    });
    expect(s.wallPct).toBeCloseTo(-21.707, 2);
  });
  it('slower: the same the other way', () => {
    expect(tap([before(800, 810, 820), before(790, 800, 810)], [after(1000, 1010, 1020), after(1030, 1040, 1050)]).verdict).toBe('slower');
  });
  it('not shown where one after-block lies among the before-blocks', () => {
    expect(tap([before(1000, 1000, 1000), before(1040, 1040, 1040)], [after(700, 700, 700), after(1020, 1020, 1020)]).verdict).toBe('not shown');
  });
  it('not shown where the delta is no larger than the gap between blocks of one build, on either side', () => {
    // Apart, but the before-blocks lie 100 from each other and the sides 75.
    expect(tap([before(1000, 1000, 1000), before(1100, 1100, 1100)], [after(975, 975, 975), after(975, 975, 975)])).toMatchObject({ verdict: 'not shown', wallMs: -75 });
    expect(tap([before(975, 975, 975), before(975, 975, 975)], [after(1000, 1000, 1000), after(1100, 1100, 1100)])).toMatchObject({ verdict: 'not shown', wallMs: 75 });
  });
  it('not shown where the delta equals that gap', () => {
    expect(tap([before(1000, 1000, 1000), before(1100, 1100, 1100)], [after(950, 950, 950), after(950, 950, 950)])).toMatchObject({ verdict: 'not shown', wallMs: -100 });
  });
  it('not shown on one block a side, or on one side, whatever the delta: nothing says what a build varies by', () => {
    expect(tap([before(1000, 1000, 1000)], [after(100, 100, 100)]).verdict).toBe('not shown');
    expect(tap([before(1000, 1000, 1000), before(1000, 1000, 1000)], [after(100, 100, 100)]).verdict).toBe('not shown');
    expect(tap([before(100, 100, 100)], [after(1000, 1000, 1000), after(1000, 1000, 1000)]).verdict).toBe('not shown');
  });
  it('not shown where a block has no ok run to time', () => {
    const failed = block([run(5, { status: 'failed' }), run(5, { status: 'failed' }), run(5, { status: 'failed' })]);
    const s = tap([before(1000, 1000, 1000), failed], [after(100, 100, 100), after(100, 100, 100)]);
    expect(s).toMatchObject({ verdict: 'not shown', before: { ok: 3, planned: 6, blockWallMs: [1000, undefined] } });
  });
});

describe('what the walls are measured on', () => {
  const stalled = (wallMs: number) => run(wallMs, { calls: [shot(1400)] });
  const clean = (wallMs: number) => run(wallMs, { calls: [shot(400)] });
  it('the runs with no stalled screenshot, when every block has some', () => {
    const s = tap([block([clean(1000), stalled(2000), stalled(2100)]), before(1010, 1010, 1010)], [block([clean(800), clean(810), stalled(1900)], AFTER), after(805, 805, 805)]);
    expect(s).toMatchObject({ stallFree: true, before: { blockWallMs: [1000, 1010] }, after: { blockWallMs: [805, 805] }, verdict: 'faster' });
  });
  it('every ok run, on both sides, when a block has only stalled ones', () => {
    const s = tap([block([stalled(2000), stalled(2000), stalled(2000)]), before(1000, 1000, 1000)], [block([clean(800), stalled(1900), stalled(1900)], AFTER), after(800, 800, 800)]);
    expect(s).toMatchObject({ stallFree: false, before: { blockWallMs: [2000, 1000] }, after: { blockWallMs: [1900, 800] } });
  });
  it('gives the change in device calls and slept time, as medians over the ok runs', () => {
    const s = tap(
      [block([run(1000, { deviceCalls: 6, sleptMs: 700 }), run(1000, { deviceCalls: 6, sleptMs: 700 }), run(9, { status: 'failed', deviceCalls: 99, sleptMs: 9000 })])],
      [block([run(900, { deviceCalls: 4, sleptMs: 750 }), run(900, { deviceCalls: 4, sleptMs: 750 }), run(900, { deviceCalls: 4, sleptMs: 750 })], AFTER)],
    );
    expect(s).toMatchObject({ deviceCalls: -2, sleptMs: 50 });
  });
});

describe('a lost ok run', () => {
  const some = (ok: number, meta = {}) => block([0, 1, 2].map((i) => run(100, { status: i < ok ? 'ok' : 'failed' })), meta);
  it('is a smaller share of ok runs after than before, over the runs asked for', () => {
    expect(tap([some(3)], [some(2, AFTER)]).lostOk).toBe(true);
    expect(tap([some(2)], [some(2, AFTER)]).lostOk).toBe(false);
    expect(tap([some(3)], [some(3, AFTER), some(3, AFTER)]).lostOk).toBe(false);
  });
  it('counts the repeats a run that ended early never made', () => {
    expect(tap([before(100, 100, 100)], [after(100, 100)])).toMatchObject({ lostOk: true, after: { ok: 2, planned: 3 } });
  });
});

describe('what is refused', () => {
  const refuse = (b: Block[], a: Block[]) => () => compareBlocks(b, a);
  it.each([
    ['platform', 'android'],
    ['device', 'U-2'],
    ['described', 'averi-lab iPhone 17, iOS 26'],
    ['app', 'react-native'],
    ['treeSource', 'wda'],
    ['repeat', 5],
    ['env', { AVERI_IDB_HELPER: 'off' }],
    ['node', 'v20.0.0'],
    ['cpus', 8],
  ])('blocks whose %s differs', (key, value) => {
    expect(refuse([before(1, 1, 1)], [block([], { ...AFTER, [key]: value })])).toThrow(new RegExp(`\\.json: its ${key} is .*, `));
  });
  it('a block whose `auto` fell back to idb, or never said it did not', () => {
    expect(refuse([before(1)], [block([], { ...AFTER, autoFallback: true })])).toThrow(/did not read through WebDriverAgent/);
    expect(refuse([before(1)], [block([], { ...AFTER, autoFallback: undefined })])).toThrow(/did not read through WebDriverAgent/);
  });
  it('takes a pinned source, which has no fallback to say', () => {
    const wda = { treeSource: 'wda', autoFallback: undefined };
    expect(refuse([block([run(1)], wda)], [block([run(1)], { ...wda, ...AFTER })])).not.toThrow();
  });
  it('a dirty commit, or none', () => {
    expect(refuse([block([], { commit: { head: 'a', dirty: true } })], [after(1)])).toThrow(/not a clean commit/);
    expect(refuse([block([], { commit: undefined })], [after(1)])).toThrow(/not a clean commit/);
  });
  it('two builds on one side', () => {
    expect(refuse([before(1), after(1)], [after(1)])).toThrow(/two builds on the before side/);
  });
  it('scenarios that are not the same calls', () => {
    const other = after(1);
    other.json.scenarios[0].args = { selector: 'b' };
    expect(refuse([before(1)], [other])).toThrow(/its scenarios are not those of/);
  });
});

describe('comparisonTable and the exit code', () => {
  it('prints a scenario a row, the walls block by block', () => {
    const c = compareBlocks([before(1000, 1000, 1000), before(1010, 1010, 1010)], [after(800, 800, 800), after(810, 810, 810)]);
    expect(comparisonTable(c)).toEqual([
      'scenario  ok before  ok after  wall ms before  wall ms after       Δ wall ms  Δ dev calls  Δ slept ms  verdict',
      'tap             6/6       6/6       1000 1010        800 810  -200 (-19.9 %)            0           0  faster',
    ]);
    expect(exitCodeOf(c)).toBe(0);
  });
  it('marks a stall-free wall, a lost ok run, and dashes what no run measured', () => {
    const c = compareBlocks([block([run(1000, { calls: [shot(400)] }), run(2000, { calls: [shot(1400)] }), run(1000, { calls: [shot(400)] })])], [block([run(1, { status: 'failed' })], AFTER)]);
    const [, row] = comparisonTable(c);
    expect(row).toMatch(/^tap +3\/3 +0\/3 +1000 +— +— +— +— +not shown, ok runs lost$/);
    const free = compareBlocks([block([run(1000, { calls: [shot(400)] })])], [block([run(900, { calls: [shot(400)] })], AFTER)]);
    expect(comparisonTable(free).at(-1)).toBe('* walls over the runs with no stalled screenshot');
    expect(comparisonTable(free)[1]).toMatch(/^tap\* /);
  });
  it('is 1 on a slower scenario or a lost ok run', () => {
    expect(exitCodeOf(compareBlocks([before(800, 800, 800), before(800, 800, 800)], [after(1000, 1000, 1000), after(1000, 1000, 1000)]))).toBe(1);
    expect(exitCodeOf(compareBlocks([before(800, 800, 800)], [after(800, 800)]))).toBe(1);
  });
});

describe('the command line', () => {
  it('takes one or more files a side, and --json', () => {
    expect(parseCompareArgs(['--before', 'a1', 'a2', '--after', 'b1', '--json'])).toEqual({ before: ['a1', 'a2'], after: ['b1'], json: true });
  });
  it.each([
    [['--before', 'a']],
    [['--after', 'b']],
    [['--before', '--after', 'b']],
    [['a', '--before', 'b', '--after', 'c']],
    [['--before', 'a', '--after', 'b', '--target', '2']],
  ])('refuses %j with the usage', (argv) => {
    expect(() => parseCompareArgs(argv)).toThrow(/usage: compare\.ts --before/);
  });
  it('refuses one file given twice: it would pass for two blocks that agree', () => {
    expect(() => parseCompareArgs(['--before', 'a', './a', '--after', 'b'])).toThrow(/a is given twice/);
  });

  let dir: string;
  beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'averi-compare-'))));
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });
  const saved = async (...blocks: Block[]) => {
    for (const b of blocks) await writeFile(join(dir, b.file), JSON.stringify(b.json));
    return blocks.map((b) => join(dir, b.file));
  };
  it('exits 0 with the table, or the comparison as JSON', async () => {
    const [a, b] = await saved(before(1000, 1000, 1000), after(900, 900, 900));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await main(['--before', a, '--after', b])).toBe(0);
    expect(log.mock.calls.map(([l]) => String(l)).join('\n')).toMatch(/^aaaaaaaa → bbbbbbbb .*\nscenario/);
    log.mockClear();
    expect(await main(['--before', a, '--after', b, '--json'])).toBe(0);
    expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({ scenarios: [{ id: 'tap', wallMs: -100, verdict: 'not shown' }] });
  });
  it('exits 1 on a slower scenario', async () => {
    const [a1, a2, b1, b2] = await saved(before(800, 800, 800), before(810, 810, 810), after(1000, 1000, 1000), after(1010, 1010, 1010));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await main(['--before', a1, a2, '--after', b1, b2])).toBe(1);
  });
  it('exits 2, saying why, on a missing file, one that is no baseline JSON, and blocks it refuses', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const [a, b] = await saved(before(1), block([], { ...AFTER, device: 'U-2' }));
    await writeFile(join(dir, 'other.json'), '{"results":[]}');
    expect(await main(['--before', a, '--after', join(dir, 'none.json')])).toBe(2);
    expect(await main(['--before', a, '--after', join(dir, 'other.json')])).toBe(2);
    expect(await main(['--before', a, '--after', b])).toBe(2);
    expect(await main([])).toBe(2);
    expect(error.mock.calls.map(([l]) => String(l))).toEqual([expect.stringContaining('ENOENT'), expect.stringContaining('other.json: not a results JSON of baseline.ts'), expect.stringContaining('its device is'), expect.stringContaining('usage:')]);
  });
});
