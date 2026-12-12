import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { GROUP_ENV, GROUPS } from '../../scripts/mutation/group.mjs';
import {
  checkFloors, GROUP_BOUND_MS, LOCK_LOST, main, planRuns, readScope, scoreOf, spawnBounded,
  type MutateDeps, type MutationReport, type Scope, type Spawned,
} from '../../scripts/mutation/mutate.js';

// scripts/mutation/mutate.ts: the floors `npm run mutate` holds each mutated module to (ADR 0038). The run itself
// (Stryker) is not started here; importing the script does nothing. Its entry guard, isMain, has its own tests
// (tests/scripts/is-main.test.ts: a script started through a symlink runs).

const mutants = (statuses: Record<string, number>) => Object.entries(statuses).flatMap(([status, n]) => Array.from({ length: n }, () => ({ status })));
const scope: Scope = { 'src/a.ts': { tests: ['tests/a.test.ts'], floor: 90, baseline: '', group: 'core' } };
const report = (statuses: Record<string, number>): MutationReport => ({ files: { 'src/a.ts': { mutants: mutants(statuses) } } });

describe('scoreOf — Stryker\'s score: detected over valid mutants', () => {
  it('a Timeout is detected; Ignored and errors leave the denominator', () => {
    expect(scoreOf(mutants({ Killed: 2, Timeout: 1, Survived: 1 }))).toBe(75);
    expect(scoreOf(mutants({ Killed: 3, NoCoverage: 1, Ignored: 5, CompileError: 2, RuntimeError: 1 }))).toBe(75);
    expect(scoreOf([])).toBe(100);
  });
});

describe('checkFloors — the failure lines of a run', () => {
  it('a module at its floor passes; one below it fails, naming it', () => {
    expect(checkFloors(report({ Killed: 9, Survived: 1 }), scope)).toEqual([]);
    const failures = checkFloors(report({ Killed: 8, Survived: 1, NoCoverage: 1 }), scope);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/^src\/a\.ts: 80\.00 % \(floor 90 %\) — below its floor/);
  });

  it('a Timeout counts as detected: 9 timeouts and 1 survivor reach a 90 floor', () => {
    expect(checkFloors(report({ Timeout: 9, Survived: 1 }), scope)).toEqual([]);
  });

  it('a mutated module without a floor fails', () => {
    const r: MutationReport = { files: { ...report({ Killed: 1 }).files, 'src/b.ts': { mutants: mutants({ Killed: 1 }) } } };
    expect(checkFloors(r, scope)).toEqual(['src/b.ts: mutated, but has no floor in scripts/mutation/scope.json']);
  });

  it('a floor whose module was not mutated fails', () => {
    expect(checkFloors({ files: {} }, scope)).toEqual(['src/a.ts: has a floor, but Stryker did not mutate it']);
  });

  it('scope.json: every module names its tests and a floor between 0 and 100', () => {
    for (const [file, m] of Object.entries(readScope())) {
      // scripts/release/: the release gate's pure modules (T24), in stryker.config.mjs's allowlist too; of
      // scripts/differential/, the harnesses' in-process connection alone (A33), the one file that allowlist takes.
      expect(file).toMatch(/^((src|scripts\/truth\/batch)\/[^/]+(\/[^/]+)*|scripts\/(truth|release)\/[^/]+|scripts\/differential\/connection)\.ts$/);
      expect(m.tests.length).toBeGreaterThan(0);
      expect(m.floor).toBeGreaterThan(0);
      expect(m.floor).toBeLessThanOrEqual(100);
    }
  });
});

// T2b-2: the run in groups (ADR 0038, the T2 amendment's T2b-2 part). planRuns and main over a fake spawner; no
// Stryker starts here.

const groups: Scope = {
  'src/a.ts': { tests: ['tests/a.test.ts'], floor: 90, baseline: '', group: 'core' },
  'src/ui-tree/draw-order.ts': { tests: ['tests/z.test.ts'], floor: 90, baseline: '', group: 'draw-order' },
  'src/interact/i.ts': { tests: ['tests/i.test.ts'], floor: 90, baseline: '', group: 'interact' },
  'src/adapters/d.ts': { tests: ['tests/d.test.ts'], floor: 90, baseline: '', group: 'adapters' },
  'src/verify/o.ts': { tests: ['tests/o.test.ts'], floor: 90, baseline: '', group: 'ocr-fold' },
  'scripts/truth/batch/run-y.ts': { tests: ['tests/y.test.ts'], floor: 90, baseline: '', group: 'batch' },
  'src/adapters/android-w.ts': { tests: ['tests/w.test.ts'], floor: 90, baseline: '', group: 'android' },
  'src/adapters/wda-v.ts': { tests: ['tests/v.test.ts'], floor: 90, baseline: '', group: 'wda' },
  'src/ui-tree/r.ts': { tests: ['tests/r.test.ts'], floor: 90, baseline: '', group: 'reading' },
  'src/ui-tree/s.ts': { tests: ['tests/s.test.ts'], floor: 90, baseline: '', group: 'scene' },
  'scripts/truth/batch/lab-x.ts': { tests: ['tests/x.test.ts'], floor: 90, baseline: '', group: 'lab' },
};

/** planRuns, each run its group and Stryker arguments only: its incremental file and force have their own test. */
function plan(...a: Parameters<typeof planRuns>) {
  const planned = planRuns(...a);
  return 'refusal' in planned ? planned : { runs: planned.runs.map(({ group, args }) => ({ group, args })) };
}

describe('planRuns — which groups run, each with its Stryker arguments (T2b-2)', () => {
  it('no --group: core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene then lab, each given the same arguments', () => {
    expect(plan([], groups)).toEqual({
      runs: [{ group: 'core', args: [] }, { group: 'draw-order', args: [] }, { group: 'interact', args: [] }, { group: 'adapters', args: [] }, { group: 'ocr-fold', args: [] }, { group: 'batch', args: [] }, { group: 'android', args: [] }, { group: 'wda', args: [] }, { group: 'reading', args: [] }, { group: 'scene', args: [] }, { group: 'lab', args: [] }],
    });
    expect(plan(['--force'], groups)).toEqual({
      runs: [
        { group: 'core', args: ['--force'] },
        { group: 'draw-order', args: ['--force'] },
        { group: 'interact', args: ['--force'] },
        { group: 'adapters', args: ['--force'] },
        { group: 'ocr-fold', args: ['--force'] },
        { group: 'batch', args: ['--force'] },
        { group: 'android', args: ['--force'] },
        { group: 'wda', args: ['--force'] },
        { group: 'reading', args: ['--force'] },
        { group: 'scene', args: ['--force'] },
        { group: 'lab', args: ['--force'] },
      ],
    });
  });

  it('--group <name> or --group=<name>: that group alone, the option not passed on to Stryker', () => {
    expect(plan(['--group', 'lab', '--force'], groups)).toEqual({ runs: [{ group: 'lab', args: ['--force'] }] });
    expect(plan(['--force', '--group=core'], groups)).toEqual({ runs: [{ group: 'core', args: ['--force'] }] });
  });

  it('an unknown group, a --group without its name, or two of them: a refusal naming it', () => {
    expect(plan(['--group', 'all'], groups)).toEqual({ refusal: 'npm run mutate: --group all: not a group (core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab)' });
    expect(plan(['--group=Core'], groups)).toEqual({ refusal: 'npm run mutate: --group Core: not a group (core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab)' });
    expect(plan(['--group'], groups)).toEqual({ refusal: 'npm run mutate: --group needs a group (core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab)' });
    expect(plan(['--group', '--force'], groups)).toEqual({ refusal: 'npm run mutate: --group needs a group (core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab)' });
    expect(plan(['--group', 'core', '--group', 'lab'], groups)).toEqual({ refusal: 'npm run mutate: --group given twice: give one, or none for all' });
  });

  it('--tempDirName <name>: each group its own, the name suffixed with the group', () => {
    expect(plan(['--force', '--tempDirName', '.stryker-tmp-7'], groups)).toEqual({
      runs: [
        { group: 'core', args: ['--force', '--tempDirName', '.stryker-tmp-7-core'] },
        { group: 'draw-order', args: ['--force', '--tempDirName', '.stryker-tmp-7-draw-order'] },
        { group: 'interact', args: ['--force', '--tempDirName', '.stryker-tmp-7-interact'] },
        { group: 'adapters', args: ['--force', '--tempDirName', '.stryker-tmp-7-adapters'] },
        { group: 'ocr-fold', args: ['--force', '--tempDirName', '.stryker-tmp-7-ocr-fold'] },
        { group: 'batch', args: ['--force', '--tempDirName', '.stryker-tmp-7-batch'] },
        { group: 'android', args: ['--force', '--tempDirName', '.stryker-tmp-7-android'] },
        { group: 'wda', args: ['--force', '--tempDirName', '.stryker-tmp-7-wda'] },
        { group: 'reading', args: ['--force', '--tempDirName', '.stryker-tmp-7-reading'] },
        { group: 'scene', args: ['--force', '--tempDirName', '.stryker-tmp-7-scene'] },
        { group: 'lab', args: ['--force', '--tempDirName', '.stryker-tmp-7-lab'] },
      ],
    });
    expect(plan(['--tempDirName=t', '--group', 'lab'], groups)).toEqual({ runs: [{ group: 'lab', args: ['--tempDirName', 't-lab'] }] });
    expect(plan(['--tempDirName'], groups)).toEqual({ refusal: 'npm run mutate: --tempDirName needs a name' });
  });

  it('--incrementalFile <file>: each group its own, the group before the extension (A37)', () => {
    expect(plan(['--incrementalFile', 'reports/inc.json'], groups)).toEqual({
      runs: [
        { group: 'core', args: ['--incrementalFile', 'reports/inc-core.json'] },
        { group: 'draw-order', args: ['--incrementalFile', 'reports/inc-draw-order.json'] },
        { group: 'interact', args: ['--incrementalFile', 'reports/inc-interact.json'] },
        { group: 'adapters', args: ['--incrementalFile', 'reports/inc-adapters.json'] },
        { group: 'ocr-fold', args: ['--incrementalFile', 'reports/inc-ocr-fold.json'] },
        { group: 'batch', args: ['--incrementalFile', 'reports/inc-batch.json'] },
        { group: 'android', args: ['--incrementalFile', 'reports/inc-android.json'] },
        { group: 'wda', args: ['--incrementalFile', 'reports/inc-wda.json'] },
        { group: 'reading', args: ['--incrementalFile', 'reports/inc-reading.json'] },
        { group: 'scene', args: ['--incrementalFile', 'reports/inc-scene.json'] },
        { group: 'lab', args: ['--incrementalFile', 'reports/inc-lab.json'] },
      ],
    });
    expect(plan(['--incrementalFile=inc', '--group', 'lab'], groups)).toEqual({ runs: [{ group: 'lab', args: ['--incrementalFile', 'inc-lab'] }] });
    expect(plan(['--incrementalFile'], groups)).toEqual({ refusal: 'npm run mutate: --incrementalFile needs a file' });
  });

  it('--mutate without --group: each file to its own group, a group none names not run', () => {
    expect(plan(['--mutate', 'src/a.ts,scripts/truth/batch/lab-x.ts:3-9'], groups)).toEqual({
      runs: [
        { group: 'core', args: ['--mutate', 'src/a.ts'] },
        { group: 'lab', args: ['--mutate', 'scripts/truth/batch/lab-x.ts:3-9'] },
      ],
    });
    expect(plan(['-m', 'scripts/truth/batch/lab-x.ts', '--force'], groups)).toEqual({
      runs: [{ group: 'lab', args: ['--mutate', 'scripts/truth/batch/lab-x.ts', '--force'] }],
    });
    expect(plan(['-m=src/a.ts'], groups)).toEqual({ runs: [{ group: 'core', args: ['--mutate', 'src/a.ts'] }] });
    expect(plan(['--mutate=src/a.ts:1:2-3:4'], groups)).toEqual({ runs: [{ group: 'core', args: ['--mutate', 'src/a.ts:1:2-3:4'] }] });
  });

  it('--mutate without --group: a glob gives each group the modules it matches there, never the glob itself', () => {
    expect(plan(['--mutate', 'src/*.ts', '--force'], groups)).toEqual({ runs: [{ group: 'core', args: ['--mutate', 'src/a.ts', '--force'] }] });
    expect(plan(['--mutate', 'scripts/truth/batch/lab-*.ts'], groups)).toEqual({
      runs: [{ group: 'lab', args: ['--mutate', 'scripts/truth/batch/lab-x.ts'] }],
    });
    const more: Scope = { ...groups, 'src/b.ts': { tests: ['tests/b.test.ts'], floor: 90, baseline: '', group: 'core' } };
    expect(plan(['--mutate', '**/*.ts,src/a.ts:2-5'], more)).toEqual({
      runs: [
        { group: 'core', args: ['--mutate', 'src/a.ts,src/b.ts,src/a.ts:2-5'] },
        { group: 'draw-order', args: ['--mutate', 'src/ui-tree/draw-order.ts'] },
        { group: 'interact', args: ['--mutate', 'src/interact/i.ts'] },
        { group: 'adapters', args: ['--mutate', 'src/adapters/d.ts'] },
        { group: 'ocr-fold', args: ['--mutate', 'src/verify/o.ts'] },
        { group: 'batch', args: ['--mutate', 'scripts/truth/batch/run-y.ts'] },
        { group: 'android', args: ['--mutate', 'src/adapters/android-w.ts'] },
        { group: 'wda', args: ['--mutate', 'src/adapters/wda-v.ts'] },
        { group: 'reading', args: ['--mutate', 'src/ui-tree/r.ts'] },
        { group: 'scene', args: ['--mutate', 'src/ui-tree/s.ts'] },
        { group: 'lab', args: ['--mutate', 'scripts/truth/batch/lab-x.ts'] },
      ],
    });
  });

  it('--mutate without --group on a node without path.matchesGlob (before 20.17): exact paths work, a glob is refused', () => {
    expect(plan(['--mutate', 'src/a.ts,scripts/truth/batch/lab-x.ts:3-9'], groups, null)).toEqual({
      runs: [
        { group: 'core', args: ['--mutate', 'src/a.ts'] },
        { group: 'lab', args: ['--mutate', 'scripts/truth/batch/lab-x.ts:3-9'] },
      ],
    });
    for (const glob of ['src/*.ts', 'src/a.t?', 'src/[ab].ts', 'src/**']) {
      expect(plan(['--mutate', glob], groups, null)).toEqual({
        refusal: `npm run mutate: --mutate ${glob}: a glob needs Node 20.17 or later (path.matchesGlob); give scripts/mutation/scope.json paths, or --group`,
      });
    }
    // A scope.json key is looked up as itself first, glob characters and all (one a glob would not match).
    const bracketed: Scope = { ...groups, 'src/[id].ts': { tests: ['tests/id.test.ts'], floor: 90, baseline: '', group: 'core' } };
    for (const glob of [null, undefined]) {
      expect(plan(['--mutate', 'src/[id].ts'], bracketed, glob)).toEqual({ runs: [{ group: 'core', args: ['--mutate', 'src/[id].ts'] }] });
    }
    expect(plan(['--mutate', 'src/zz.ts'], groups, null)).toEqual({
      refusal: 'npm run mutate: --mutate src/zz.ts: matches no scripts/mutation/scope.json module (give --group to mutate it)',
    });
  });

  it('--mutate without --group: a pattern matching no scope entry, or no file, is a refusal', () => {
    expect(plan(['--mutate', 'src/a.ts,src/zz/*.ts'], groups)).toEqual({
      refusal: 'npm run mutate: --mutate src/zz/*.ts: matches no scripts/mutation/scope.json module (give --group to mutate it)',
    });
    expect(plan(['--mutate', 'src/a'], groups)).toEqual({
      refusal: 'npm run mutate: --mutate src/a: matches no scripts/mutation/scope.json module (give --group to mutate it)',
    });
    expect(plan(['--mutate'], groups)).toEqual({ refusal: 'npm run mutate: --mutate needs a file' });
    expect(plan(['-m', ''], groups)).toEqual({ refusal: 'npm run mutate: --mutate needs a file' });
  });

  it('each run\'s incremental file (--incrementalFile per group, or the default) and whether it is cold (A37)', () => {
    const fields = (args: string[]) => {
      const planned = planRuns(args, groups);
      return 'refusal' in planned ? planned : planned.runs.map(({ group, incremental, force }) => [group, incremental, force]);
    };
    const core = 'reports/mutation/stryker-incremental-core.json';
    expect(fields(['--group', 'core'])).toEqual([['core', core, false]]);
    expect(fields(['--group', 'lab', '--force'])).toEqual([['lab', 'reports/mutation/stryker-incremental-lab.json', true]]);
    expect(fields(['--force=true', '--incrementalFile', 'inc.json', '--mutate', 'src/a.ts'])).toEqual([['core', 'inc-core.json', true]]);
    expect(fields(['--force=false', '--group', 'core'])).toEqual([['core', core, false]]);
  });

  it('--mutate with --group: passed on as given, globs too', () => {
    expect(plan(['--group', 'core', '--mutate', 'src/*.ts'], groups)).toEqual({ runs: [{ group: 'core', args: ['--mutate', 'src/*.ts'] }] });
  });
});

/** Each group's module in `groups`. */
const moduleOf: Record<string, string> = {
  core: 'src/a.ts', 'draw-order': 'src/ui-tree/draw-order.ts', interact: 'src/interact/i.ts', adapters: 'src/adapters/d.ts', 'ocr-fold': 'src/verify/o.ts', batch: 'scripts/truth/batch/run-y.ts', android: 'src/adapters/android-w.ts', wda: 'src/adapters/wda-v.ts', reading: 'src/ui-tree/r.ts', scene: 'src/ui-tree/s.ts', lab: 'scripts/truth/batch/lab-x.ts',
};

/** A file on the fake disk: a report, or what JSON.parse throws on it (a truncated file). */
type OnDisk = MutationReport | Error;

/**
 * A fake run: each group's Stryker result and report, and what main did, in order. With `disk` (A37), the files are
 * there, and Stryker writes the group's report as its IncrementalDiffer does: the group's own module plus every module
 * its incremental file still names; the incremental file then holds that report.
 */
function fakeDeps(o: {
  spawned?: Partial<Record<string, Partial<Spawned>>>;
  reports?: Record<string, MutationReport | undefined>;
  scope?: Scope;
  disk?: Map<string, OnDisk>;
  /** The lock is another run's: main gets this refusal. */
  lockedBy?: string;
  /** The lock is found taken over when this group's update beats (the heartbeat between groups, or at its start). */
  lostAt?: string;
} = {}) {
  const events: string[] = [];
  /** What main did with the lock, apart from `events`: taken (its groups), each group's update, released. */
  const locks: string[] = [];
  const out: string[] = [];
  let clock = 0;
  const reportOf = (group: string): MutationReport => ({
    files: { [moduleOf[group]]: { mutants: mutants({ Killed: 9, Survived: 1 }) } },
  });
  const deps: MutateDeps = {
    readScope: () => o.scope ?? groups,
    spawn: (args, env, boundMs) => {
      const group = env[GROUP_ENV] ?? '';
      events.push(`spawn ${group} ${args.join(' ')} ${boundMs}`);
      clock += group === 'core' ? 212_400 : group === 'draw-order' ? 110_400 : group === 'interact' ? 100_300 : group === 'adapters' ? 70_200 : group === 'ocr-fold' ? 60_400 : group === 'batch' ? 120_100 : group === 'android' ? 180_300 : group === 'wda' ? 90_400 : group === 'reading' ? 30_200 : group === 'scene' ? 150_200 : 98_600;
      if (o.disk !== undefined) {
        const at = args.indexOf('--incrementalFile');
        const incremental = at === -1 ? `reports/mutation/stryker-incremental-${group}.json` : args[at + 1];
        const left = o.disk.get(incremental);
        const report = { files: { ...(left instanceof Error ? {} : left?.files), ...reportOf(group).files } };
        o.disk.set(`reports/mutation/mutation-${group}.json`, report);
        o.disk.set(incremental, report);
      }
      return Promise.resolve({ status: 0, signal: null, timedOut: false, interrupted: false, ...o.spawned?.[group] });
    },
    readJson: (path) => {
      events.push(`read ${path}`);
      if (o.disk !== undefined) {
        const file = o.disk.get(path);
        if (file instanceof Error) throw file;
        return file;
      }
      // No incremental file left from an earlier run.
      if (path.includes('stryker-incremental')) return undefined;
      const group = /mutation-([\w-]+)\.json$/.exec(path)?.[1] ?? '';
      if (o.reports !== undefined && group in o.reports) return o.reports[group];
      return reportOf(group);
    },
    removeFile: (path) => {
      events.push(`remove ${path}`);
      o.disk?.delete(path);
    },
    now: () => clock,
    log: (line) => out.push(line),
    error: (line) => out.push(`E ${line}`),
    lock: (planned) => {
      if (o.lockedBy !== undefined) return { refusal: o.lockedBy };
      locks.push(`lock ${planned.join(',')}`);
      let lost: string | undefined;
      return {
        lock: {
          update: (group) => {
            locks.push(`update ${group}`);
            if (group === o.lostAt) lost = 'npm run mutate: this run (pid 1) lost reports/mutation/.lock: it now names pid 7';
          },
          lost: () => lost,
          release: () => locks.push('release'),
        },
      };
    },
  };
  return { deps, events, out, locks };
}

describe('main — the groups one after the other, the run failing if any fails (T2b-2)', () => {
  it('no --group: core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene then lab, each its files removed first, its own env and 600 s bound; all pass: 0', async () => {
    const { deps, events, out } = fakeDeps();
    expect(GROUP_BOUND_MS).toBe(600_000);
    expect(await main(['--force'], deps)).toBe(0);
    expect(events).toEqual([
      'remove reports/mutation/mutation-core.json',
      'remove reports/mutation/stryker-incremental-core.json',
      'spawn core run --force 600000',
      'read reports/mutation/mutation-core.json',
      'remove reports/mutation/mutation-draw-order.json',
      'remove reports/mutation/stryker-incremental-draw-order.json',
      'spawn draw-order run --force 600000',
      'read reports/mutation/mutation-draw-order.json',
      'remove reports/mutation/mutation-interact.json',
      'remove reports/mutation/stryker-incremental-interact.json',
      'spawn interact run --force 600000',
      'read reports/mutation/mutation-interact.json',
      'remove reports/mutation/mutation-adapters.json',
      'remove reports/mutation/stryker-incremental-adapters.json',
      'spawn adapters run --force 600000',
      'read reports/mutation/mutation-adapters.json',
      'remove reports/mutation/mutation-ocr-fold.json',
      'remove reports/mutation/stryker-incremental-ocr-fold.json',
      'spawn ocr-fold run --force 600000',
      'read reports/mutation/mutation-ocr-fold.json',
      'remove reports/mutation/mutation-batch.json',
      'remove reports/mutation/stryker-incremental-batch.json',
      'spawn batch run --force 600000',
      'read reports/mutation/mutation-batch.json',
      'remove reports/mutation/mutation-android.json',
      'remove reports/mutation/stryker-incremental-android.json',
      'spawn android run --force 600000',
      'read reports/mutation/mutation-android.json',
      'remove reports/mutation/mutation-wda.json',
      'remove reports/mutation/stryker-incremental-wda.json',
      'spawn wda run --force 600000',
      'read reports/mutation/mutation-wda.json',
      'remove reports/mutation/mutation-reading.json',
      'remove reports/mutation/stryker-incremental-reading.json',
      'spawn reading run --force 600000',
      'read reports/mutation/mutation-reading.json',
      'remove reports/mutation/mutation-scene.json',
      'remove reports/mutation/stryker-incremental-scene.json',
      'spawn scene run --force 600000',
      'read reports/mutation/mutation-scene.json',
      'remove reports/mutation/mutation-lab.json',
      'remove reports/mutation/stryker-incremental-lab.json',
      'spawn lab run --force 600000',
      'read reports/mutation/mutation-lab.json',
    ]);
    expect(out).toEqual([
      'src/a.ts: 90.00 % (floor 90 %)',
      'src/ui-tree/draw-order.ts: 90.00 % (floor 90 %)',
      'src/interact/i.ts: 90.00 % (floor 90 %)',
      'src/adapters/d.ts: 90.00 % (floor 90 %)',
      'src/verify/o.ts: 90.00 % (floor 90 %)',
      'scripts/truth/batch/run-y.ts: 90.00 % (floor 90 %)',
      'src/adapters/android-w.ts: 90.00 % (floor 90 %)',
      'src/adapters/wda-v.ts: 90.00 % (floor 90 %)',
      'src/ui-tree/r.ts: 90.00 % (floor 90 %)',
      'src/ui-tree/s.ts: 90.00 % (floor 90 %)',
      'scripts/truth/batch/lab-x.ts: 90.00 % (floor 90 %)',
      'npm run mutate: core passed in 212 s',
      'npm run mutate: draw-order passed in 110 s',
      'npm run mutate: interact passed in 100 s',
      'npm run mutate: adapters passed in 70 s',
      'npm run mutate: ocr-fold passed in 60 s',
      'npm run mutate: batch passed in 120 s',
      'npm run mutate: android passed in 180 s',
      'npm run mutate: wda passed in 90 s',
      'npm run mutate: reading passed in 30 s',
      'npm run mutate: scene passed in 150 s',
      'npm run mutate: lab passed in 99 s',
    ]);
  });

  it('each group\'s floors only: a group\'s report without the other group\'s modules passes', async () => {
    const { deps } = fakeDeps();
    expect(await main(['--group', 'core'], deps)).toBe(0);
  });

  it('core below its floor: draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene and lab still run, and the run fails (exit 1) naming core', async () => {
    const { deps, events, out } = fakeDeps({ reports: { core: { files: { 'src/a.ts': { mutants: mutants({ Killed: 8, Survived: 2 }) } } } } });
    expect(await main([], deps)).toBe(1);
    expect(events).toContain('spawn lab run 600000');
    expect(out).toContain('E \nnpm run mutate (core) failed:\n  src/a.ts: 80.00 % (floor 90 %) — below its floor: a weakened test, or new code no test checks');
    expect(out.slice(-11)).toEqual(['npm run mutate: core failed (exit 1) in 212 s', 'npm run mutate: draw-order passed in 110 s', 'npm run mutate: interact passed in 100 s', 'npm run mutate: adapters passed in 70 s', 'npm run mutate: ocr-fold passed in 60 s', 'npm run mutate: batch passed in 120 s', 'npm run mutate: android passed in 180 s', 'npm run mutate: wda passed in 90 s', 'npm run mutate: reading passed in 30 s', 'npm run mutate: scene passed in 150 s', 'npm run mutate: lab passed in 99 s']);
  });

  it('lab\'s Stryker exits 3: the run exits 3, core\'s pass kept in the summary', async () => {
    const { deps, out } = fakeDeps({ spawned: { lab: { status: 3 } } });
    expect(await main([], deps)).toBe(3);
    expect(out.slice(-11)).toEqual(['npm run mutate: core passed in 212 s', 'npm run mutate: draw-order passed in 110 s', 'npm run mutate: interact passed in 100 s', 'npm run mutate: adapters passed in 70 s', 'npm run mutate: ocr-fold passed in 60 s', 'npm run mutate: batch passed in 120 s', 'npm run mutate: android passed in 180 s', 'npm run mutate: wda passed in 90 s', 'npm run mutate: reading passed in 30 s', 'npm run mutate: scene passed in 150 s', 'npm run mutate: lab failed (exit 3) in 99 s']);
  });

  it('both fail: the first failure\'s exit', async () => {
    const { deps } = fakeDeps({ spawned: { core: { status: 2 }, lab: { status: 3 } } });
    expect(await main([], deps)).toBe(2);
  });

  it('a group past its bound: stopped, a failure naming the bound; the next group still runs', async () => {
    const { deps, events, out } = fakeDeps({ spawned: { core: { status: null, signal: 'SIGTERM', timedOut: true } } });
    expect(await main([], deps)).toBe(1);
    expect(out).toContain('E npm run mutate: core: Stryker passed its 600 s bound and was stopped');
    expect(events).toContain('spawn lab run 600000');
    expect(events).not.toContain('read reports/mutation/mutation-core.json');
  });

  it('an interrupt: no later group runs, exit 130, the summary says it', async () => {
    const { deps, events, out } = fakeDeps({ spawned: { core: { status: null, signal: 'SIGINT', interrupted: true } } });
    expect(await main([], deps)).toBe(130);
    expect(events.filter((e) => e.startsWith('spawn'))).toEqual(['spawn core run 600000']);
    expect(out).toContain('E npm run mutate: core: Stryker did not run to an end: interrupted (SIGINT)');
    expect(out.slice(-11)).toEqual(['npm run mutate: core failed (exit 130) in 212 s', 'npm run mutate: draw-order not run: the run was interrupted', 'npm run mutate: interact not run: the run was interrupted', 'npm run mutate: adapters not run: the run was interrupted', 'npm run mutate: ocr-fold not run: the run was interrupted', 'npm run mutate: batch not run: the run was interrupted', 'npm run mutate: android not run: the run was interrupted', 'npm run mutate: wda not run: the run was interrupted', 'npm run mutate: reading not run: the run was interrupted', 'npm run mutate: scene not run: the run was interrupted', 'npm run mutate: lab not run: the run was interrupted']);
  });

  it('an interrupt Stryker handles itself (it exits, with 130): its exit, and no later group runs', async () => {
    const { deps, events, out } = fakeDeps({ spawned: { core: { status: 130, interrupted: true } } });
    expect(await main([], deps)).toBe(130);
    expect(events.filter((e) => e.startsWith('spawn'))).toEqual(['spawn core run 600000']);
    expect(out.slice(-11)).toEqual(['npm run mutate: core failed (exit 130) in 212 s', 'npm run mutate: draw-order not run: the run was interrupted', 'npm run mutate: interact not run: the run was interrupted', 'npm run mutate: adapters not run: the run was interrupted', 'npm run mutate: ocr-fold not run: the run was interrupted', 'npm run mutate: batch not run: the run was interrupted', 'npm run mutate: android not run: the run was interrupted', 'npm run mutate: wda not run: the run was interrupted', 'npm run mutate: reading not run: the run was interrupted', 'npm run mutate: scene not run: the run was interrupted', 'npm run mutate: lab not run: the run was interrupted']);
  });

  it('Stryker not started, or killed by a signal: a failure saying why', async () => {
    const started = fakeDeps({ spawned: { core: { status: null, error: 'spawn stryker ENOENT' } } });
    expect(await main(['--group', 'core'], started.deps)).toBe(1);
    expect(started.out).toContain('E npm run mutate: core: Stryker did not run to an end: spawn stryker ENOENT');
    const killed = fakeDeps({ spawned: { lab: { status: null, signal: 'SIGKILL' } } });
    expect(await main(['--group=lab'], killed.deps)).toBe(1);
    expect(killed.out).toContain('E npm run mutate: lab: Stryker did not run to an end: killed by SIGKILL');
  });

  it('no report from a group\'s Stryker: a failure naming the file', async () => {
    const { deps, out } = fakeDeps({ reports: { lab: undefined } });
    expect(await main(['--group', 'lab'], deps)).toBe(1);
    expect(out).toContain('E npm run mutate: lab: Stryker wrote no report at reports/mutation/mutation-lab.json: did it crash?');
  });

  it('a refusal, or a scope.json group error: exit 2, no Stryker started', async () => {
    const refused = fakeDeps();
    expect(await main(['--group', 'all'], refused.deps)).toBe(2);
    expect(refused.events).toEqual([]);
    expect(refused.out).toEqual(['E npm run mutate: --group all: not a group (core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab)']);
    // scope.json as read: its group not yet checked.
    const unchecked: Scope = JSON.parse(JSON.stringify({ ...groups, 'src/b.ts': { tests: ['tests/b.test.ts'], floor: 90, baseline: '', group: 'x' } }));
    const bad = fakeDeps({ scope: unchecked });
    expect(await main([], bad.deps)).toBe(2);
    expect(bad.events).toEqual([]);
    expect(bad.out).toEqual(['E npm run mutate: src/b.ts: group "x" in scripts/mutation/scope.json is not core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab']);
  });
});

// A37: a cold run is cold. Stryker (its IncrementalDiffer) keeps every mutant of its incremental file that this run
// did not produce, --force or not: a module the file names but the group no longer mutates comes back in the report.

describe('main — one mutation run at a time: the lock (A193)', () => {
  it('taken for the planned groups before any file is touched, updated as each group starts, released at the end', async () => {
    const { deps, locks } = fakeDeps();
    expect(await main(['--mutate', 'src/a.ts,scripts/truth/batch/lab-x.ts'], deps)).toBe(0);
    expect(locks).toEqual(['lock core,lab', 'update core', 'update lab', 'release']);
  });

  it('held by another run: its refusal, exit 2, nothing removed and no Stryker started', async () => {
    const { deps, events, out, locks } = fakeDeps({ lockedBy: 'npm run mutate: another mutation run holds reports/mutation/.lock (pid 7)' });
    expect(await main(['--force'], deps)).toBe(2);
    expect(events).toEqual([]);
    expect(locks).toEqual([]);
    expect(out).toEqual(['E npm run mutate: another mutation run holds reports/mutation/.lock (pid 7)']);
  });

  it('a refusal of the arguments comes first: no lock is taken', async () => {
    const { deps, locks } = fakeDeps();
    expect(await main(['--group', 'all'], deps)).toBe(2);
    expect(locks).toEqual([]);
  });

  it('released after a failing group, an interrupt, and a throw out of the run', async () => {
    const failed = fakeDeps({ spawned: { core: { status: 2 } } });
    expect(await main(['--group', 'core'], failed.deps)).toBe(2);
    expect(failed.locks.at(-1)).toBe('release');
    const interrupted = fakeDeps({ spawned: { core: { status: null, signal: 'SIGINT', interrupted: true } } });
    expect(await main([], interrupted.deps)).toBe(130);
    expect(interrupted.locks).toEqual([`lock ${GROUPS.join(',')}`, 'update core', 'release']);
    const thrown = fakeDeps();
    thrown.deps.readJson = () => {
      throw new SyntaxError('torn');
    };
    await expect(main(['--group', 'core', '--force'], thrown.deps)).rejects.toThrow('torn');
    expect(thrown.locks).toEqual(['lock core', 'update core', 'release']);
  });
});

describe('main — a lock taken over while the run goes stops it at the next group (A193 review)', () => {
  it('found lost as a group starts: that group and the rest not run, exit 3 (LOCK_LOST), the new holder named once', async () => {
    const { deps, events, out, locks } = fakeDeps({ lostAt: 'interact' });
    expect(LOCK_LOST).toBe(3);
    expect(await main(['--force'], deps)).toBe(LOCK_LOST);
    expect(events.filter((e) => e.startsWith('spawn')).map((e) => e.split(' ')[1])).toEqual(['core', 'draw-order']);
    expect(locks).toEqual(['lock ' + GROUPS.join(','), 'update core', 'update draw-order', 'update interact', 'release']);
    expect(out.filter((l) => l.startsWith('E '))).toEqual([
      'E npm run mutate: this run (pid 1) lost reports/mutation/.lock: it now names pid 7: the groups left are not run, as another run now measures this host',
    ]);
    expect(out.filter((l) => l.includes('not run: the lock was lost')).length).toBe(GROUPS.length - 2);
  });

  it('a failure before the loss: the exit is still LOCK_LOST, the loss being what stopped the run', async () => {
    const { deps } = fakeDeps({ lostAt: 'draw-order', spawned: { core: { status: 1 } } });
    expect(await main([], deps)).toBe(LOCK_LOST);
  });
});

describe('main — a leftover incremental file cannot fail a run (A37)', () => {
  const moved = 'src/adapters/android-chooser.ts';
  const inc = 'reports/mutation/stryker-incremental-core.json';
  // An incremental file from before the module moved to android (A27): it names a module core no longer has.
  const stale = (): MutationReport => ({
    files: { 'src/a.ts': { mutants: mutants({ Killed: 10 }) }, [moved]: { mutants: mutants({ Killed: 3 }) } },
  });
  const current = (): MutationReport => ({ files: { 'src/a.ts': { mutants: mutants({ Killed: 10 }) } } });
  const mutatedIn = (disk: Map<string, OnDisk>) =>
    Object.keys((disk.get('reports/mutation/mutation-core.json') as MutationReport).files);

  it('--force: the group\'s incremental file is removed before Stryker starts, so the run is cold', async () => {
    const disk = new Map<string, OnDisk>([[inc, stale()]]);
    const { deps, events, out } = fakeDeps({ disk });
    expect(await main(['--group', 'core', '--force'], deps)).toBe(0);
    expect(out.filter((line) => line.includes('no floor'))).toEqual([]);
    expect(mutatedIn(disk)).toEqual(['src/a.ts']);
    expect(events.slice(0, 3)).toEqual([
      'remove reports/mutation/mutation-core.json',
      `remove ${inc}`,
      'spawn core run --force 600000',
    ]);
  });

  it('--force or --force=true: even an incremental file of the group\'s own modules goes, unread', async () => {
    for (const force of ['--force', '--force=true']) {
      const disk = new Map<string, OnDisk>([[inc, current()]]);
      const { deps, events } = fakeDeps({ disk });
      expect(await main(['--group', 'core', force], deps)).toBe(0);
      expect(events).toContain(`remove ${inc}`);
      expect(events).not.toContain(`read ${inc}`);
    }
  });

  it('no --force: an incremental file naming a module outside the group is removed, saying so', async () => {
    const disk = new Map<string, OnDisk>([[inc, stale()]]);
    const { deps, out } = fakeDeps({ disk });
    expect(await main(['--group', 'core'], deps)).toBe(0);
    expect(out).toContain(`npm run mutate: core: ${inc} names ${moved}, not in the group: removed, the run is cold`);
    expect(mutatedIn(disk)).toEqual(['src/a.ts']);
  });

  it('no --force: an unreadable incremental file (a run killed while writing it) is removed, saying why', async () => {
    const disk = new Map<string, OnDisk>([[inc, new SyntaxError('Unexpected end of JSON input')]]);
    const { deps, out } = fakeDeps({ disk });
    expect(await main(['--group', 'core'], deps)).toBe(0);
    const why = 'is unreadable (Unexpected end of JSON input)';
    expect(out).toContain(`npm run mutate: core: ${inc} ${why}: removed, the run is cold`);
  });

  it('no --force: an incremental file of the group\'s own modules is kept: a plain run stays incremental', async () => {
    const disk = new Map<string, OnDisk>([[inc, current()]]);
    const { deps, events, out } = fakeDeps({ disk });
    expect(await main(['--group', 'core'], deps)).toBe(0);
    expect(events.filter((e) => e.startsWith('remove'))).toEqual(['remove reports/mutation/mutation-core.json']);
    expect(out.filter((line) => line.includes('incremental'))).toEqual([]);
  });

  it('--incrementalFile: --force removes, and a plain run checks, the file Stryker will use', async () => {
    const given = 'reports/inc-core.json';
    const cold = new Map<string, OnDisk>([[given, stale()], [inc, stale()]]);
    const forced = fakeDeps({ disk: cold }).deps;
    expect(await main(['--group', 'core', '--force', '--incrementalFile', 'reports/inc.json'], forced)).toBe(0);
    expect(mutatedIn(cold)).toEqual(['src/a.ts']);
    const { deps, out } = fakeDeps({ disk: new Map<string, OnDisk>([[given, stale()]]) });
    expect(await main(['--group', 'core', '--incrementalFile', 'reports/inc.json'], deps)).toBe(0);
    expect(out).toContain(`npm run mutate: core: ${given} names ${moved}, not in the group: removed, the run is cold`);
  });
});

describe('spawnBounded — a group\'s Stryker in a process group of its own, bounded (T2b-2)', () => {
  const node = spawnBounded(process.execPath, process.cwd());
  const quiet = { AVERI_TEST_QUIET: '1' };

  it('its exit code, and the env it was given', async () => {
    expect(await node(['-e', 'process.exit(process.env.AVERI_TEST_QUIET === "1" ? 3 : 4)'], quiet, 5000)).toEqual({
      status: 3, signal: null, timedOut: false, interrupted: false,
    });
  });

  it('past its bound: its whole group goes, a grandchild too', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mutate-bound-'));
    try {
      const pidFile = join(dir, 'grandchild');
      // The grandchild ignores SIGTERM: only the SIGKILL to the group once its leader has gone ends it.
      const grandchild = JSON.stringify("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)");
      const script = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${grandchild}], { stdio: 'ignore' });
        require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000);`;
      const run = await node(['-e', script], quiet, 400);
      expect(run).toMatchObject({ status: null, timedOut: true, interrupted: false });
      const pid = Number(readFileSync(pidFile, 'utf8'));
      await new Promise((r) => setTimeout(r, 100));
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    it(`${signal} to mutate.ts goes to the group, the run says it was interrupted, and its listeners go`, async () => {
      const signals = new EventEmitter();
      const running = spawnBounded(process.execPath, process.cwd(), signals)(['-e', 'setInterval(() => {}, 1000)'], quiet, 5000);
      await new Promise((r) => setTimeout(r, 200));
      signals.emit(signal, signal); // as node calls a signal's listener
      expect(await running).toEqual({ status: null, signal, timedOut: false, interrupted: true });
      expect([signals.listenerCount('SIGINT'), signals.listenerCount('SIGTERM')]).toEqual([0, 0]);
    });
  }
});
