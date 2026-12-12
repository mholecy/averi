import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, matchesGlob, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { filesOf, GROUPS, GROUP_ENV, groupScope, isGroup, readScopeFile, scopeErrors, scopeOf } from '../../scripts/mutation/group.mjs';

// scripts/mutation/group.mjs: the mutation run's groups (ADR 0038, the T2 amendment's T2b-2 part).

const entry = (group: unknown, tests = ['tests/a.test.ts']) => ({ tests, floor: 90, baseline: '', group });
const scope = { 'src/a.ts': entry('core'), 'src/ui-tree/draw-order.ts': entry('draw-order', ['tests/z.test.ts']), 'src/interact/i.ts': entry('interact', ['tests/i.test.ts']), 'src/adapters/d.ts': entry('adapters', ['tests/d.test.ts']), 'src/verify/o.ts': entry('ocr-fold', ['tests/o.test.ts']), 'scripts/truth/batch/run-y.ts': entry('batch', ['tests/y.test.ts']), 'src/adapters/android-w.ts': entry('android', ['tests/w.test.ts']), 'src/adapters/wda-v.ts': entry('wda', ['tests/v.test.ts']), 'src/ui-tree/r.ts': entry('reading', ['tests/r.test.ts']), 'src/ui-tree/s.ts': entry('scene', ['tests/s.test.ts']), 'scripts/truth/batch/lab-x.ts': entry('lab', ['tests/x.test.ts']) };

describe('scopeErrors — every scope.json entry names exactly one known group (T2b-2)', () => {
  it('a scope where every entry names core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab has no error', () => {
    expect(GROUPS).toEqual(['core', 'draw-order', 'interact', 'adapters', 'ocr-fold', 'batch', 'android', 'wda', 'reading', 'scene', 'lab']);
    expect(scopeErrors(scope)).toEqual([]);
  });

  it('a missing group, an unknown one or a list of groups is an error naming the entry', () => {
    const bad = { 'src/a.ts': entry(undefined), 'src/b.ts': entry('Core'), 'src/c.ts': entry(['core', 'lab']), 'src/d.ts': entry('lab'), 'src/e.ts': entry('core'), 'src/f.ts': entry('scene'), 'src/g.ts': entry('android'), 'src/h.ts': entry('batch'), 'src/i.ts': entry('ocr-fold'), 'src/j.ts': entry('wda'), 'src/k.ts': entry('reading'), 'src/l.ts': entry('interact'), 'src/m.ts': entry('adapters'), 'src/n.ts': entry('draw-order') };
    expect(scopeErrors(bad)).toEqual([
      'src/a.ts: has no group in scripts/mutation/scope.json (core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab)',
      'src/b.ts: group "Core" in scripts/mutation/scope.json is not core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab',
      'src/c.ts: group ["core","lab"] in scripts/mutation/scope.json is not core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab',
    ]);
  });

  it('a group no entry names is an error: its run would mutate nothing', () => {
    expect(scopeErrors({ 'src/a.ts': entry('core') })).toEqual([
      'group draw-order: no module in scripts/mutation/scope.json',
      'group interact: no module in scripts/mutation/scope.json',
      'group adapters: no module in scripts/mutation/scope.json',
      'group ocr-fold: no module in scripts/mutation/scope.json',
      'group batch: no module in scripts/mutation/scope.json',
      'group android: no module in scripts/mutation/scope.json',
      'group wda: no module in scripts/mutation/scope.json',
      'group reading: no module in scripts/mutation/scope.json',
      'group scene: no module in scripts/mutation/scope.json',
      'group lab: no module in scripts/mutation/scope.json',
    ]);
  });

  it('scope.json itself: every entry in a known group, and every group used', () => {
    expect(scopeErrors(readScopeFile())).toEqual([]);
  });
});

describe('groupScope — a group\'s own entries', () => {
  it('keeps only the entries of the group asked', () => {
    expect(Object.keys(groupScope(scope, 'core'))).toEqual(['src/a.ts']);
    expect(Object.keys(groupScope(scope, 'draw-order'))).toEqual(['src/ui-tree/draw-order.ts']);
    expect(Object.keys(groupScope(scope, 'interact'))).toEqual(['src/interact/i.ts']);
    expect(Object.keys(groupScope(scope, 'adapters'))).toEqual(['src/adapters/d.ts']);
    expect(Object.keys(groupScope(scope, 'ocr-fold'))).toEqual(['src/verify/o.ts']);
    expect(Object.keys(groupScope(scope, 'batch'))).toEqual(['scripts/truth/batch/run-y.ts']);
    expect(Object.keys(groupScope(scope, 'android'))).toEqual(['src/adapters/android-w.ts']);
    expect(Object.keys(groupScope(scope, 'scene'))).toEqual(['src/ui-tree/s.ts']);
    expect(Object.keys(groupScope(scope, 'lab'))).toEqual(['scripts/truth/batch/lab-x.ts']);
  });
});

describe('scopeOf — what stryker.config.mjs and vitest.mutation.config.ts read for one Stryker process', () => {
  it('a group from the env: its entries, its tests and its own incremental file, reports and temp dir', () => {
    const of = scopeOf({ [GROUP_ENV]: 'lab' }, scope);
    expect(of.group).toBe('lab');
    expect(Object.keys(of.scope)).toEqual(['scripts/truth/batch/lab-x.ts']);
    expect(of.tests).toEqual(['tests/x.test.ts']);
    expect(of.files).toEqual({
      incremental: 'reports/mutation/stryker-incremental-lab.json',
      json: 'reports/mutation/mutation-lab.json',
      html: 'reports/mutation/mutation-lab.html',
      tempDir: 'reports/mutation/stryker-tmp-lab',
    });
  });

  it('no group in the env (Stryker started by hand): the whole scope, under the unsuffixed names', () => {
    const of = scopeOf({}, scope);
    expect(of.group).toBeUndefined();
    expect(Object.keys(of.scope)).toEqual(Object.keys(scope));
    expect(of.tests).toEqual(['tests/a.test.ts', 'tests/z.test.ts', 'tests/i.test.ts', 'tests/d.test.ts', 'tests/o.test.ts', 'tests/y.test.ts', 'tests/w.test.ts', 'tests/v.test.ts', 'tests/r.test.ts', 'tests/s.test.ts', 'tests/x.test.ts']);
    expect(of.files).toEqual({
      incremental: 'reports/mutation/stryker-incremental.json',
      json: 'reports/mutation/mutation.json',
      html: 'reports/mutation/mutation.html',
      tempDir: 'reports/mutation/stryker-tmp',
    });
  });

  it('a test two entries of one group list is included once', () => {
    const shared = { 'src/a.ts': entry('core', ['tests/s.test.ts']), 'src/b.ts': entry('core', ['tests/s.test.ts', 'tests/b.test.ts']), 'src/c.ts': entry('lab'), 'src/d.ts': entry('scene'), 'src/e.ts': entry('android'), 'src/f.ts': entry('batch'), 'src/g.ts': entry('ocr-fold'), 'src/h.ts': entry('wda'), 'src/i.ts': entry('reading'), 'src/j.ts': entry('interact'), 'src/k.ts': entry('adapters'), 'src/l.ts': entry('draw-order') };
    expect(scopeOf({ [GROUP_ENV]: 'core' }, shared).tests).toEqual(['tests/s.test.ts', 'tests/b.test.ts']);
  });

  it('an unknown group in the env, or a scope with an error, throws: no Stryker run over the wrong modules', () => {
    expect(() => scopeOf({ [GROUP_ENV]: 'all' }, scope)).toThrow(`${GROUP_ENV}=all: not a mutation group (core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab)`);
    expect(() => scopeOf({ [GROUP_ENV]: '' }, scope)).toThrow(`${GROUP_ENV}=: not a mutation group (core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab)`);
    expect(() => scopeOf({ [GROUP_ENV]: 'core' }, { 'src/a.ts': entry('x'), 'src/b.ts': entry('lab') })).toThrow(
      'scripts/mutation/scope.json: src/a.ts: group "x" in scripts/mutation/scope.json is not core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene or lab',
    );
  });

  it('reads scope.json when no scope is given', () => {
    expect(Object.keys(scopeOf({}).scope)).toEqual(Object.keys(readScopeFile()));
  });
});

describe('isGroup and filesOf', () => {
  it('group.d.mts declares GROUPS as group.mjs defines it: the hand-written tuple cannot drift', () => {
    const types = readFileSync(new URL('../../scripts/mutation/group.d.mts', import.meta.url), 'utf8');
    const declared = /export declare const GROUPS: readonly \[([^\]]*)\];/.exec(types)?.[1];
    expect(declared?.split(',').map((g) => g.trim().replace(/^'|'$/g, ''))).toEqual([...GROUPS]);
  });

  it('isGroup: core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene and lab only', () => {
    expect(GROUPS.every(isGroup)).toBe(true);
    for (const name of ['Core', 'all', '', undefined, 1]) expect(isGroup(name)).toBe(false);
  });

  it('filesOf: a group\'s files suffixed, none: the unsuffixed names', () => {
    expect(filesOf('core').json).toBe('reports/mutation/mutation-core.json');
    expect(filesOf(undefined).json).toBe('reports/mutation/mutation.json');
  });

  it('A37: every temp dir is in the checkout\'s own reports/mutation/, never in node_modules (worktrees share it)', () => {
    const own = /^reports\/mutation\/stryker-tmp(-[a-z-]+)?$/;
    for (const group of [...GROUPS, undefined]) expect(filesOf(group).tempDir).toMatch(own);
  });
});

describe('vitest.config.ts — `npx vitest run` collects no test a mutation sandbox copied (A37)', () => {
  it('its exclude covers a leftover sandbox under each temp dir, and keeps vitest\'s defaults', async () => {
    const { configDefaults } = await import('vitest/config');
    // Should group.mjs ever join scope.json, this import breaks in Stryker's sandbox: vitest.config.ts is not in its
    // allowlist.
    const exclude = (await import('../../vitest.config.js')).default.test?.exclude ?? [];
    expect(exclude).toEqual(expect.arrayContaining(configDefaults.exclude));
    for (const group of [...GROUPS, undefined]) {
      const copied = `${filesOf(group).tempDir}/sandbox-AbC123/tests/mutation/group.test.ts`;
      expect(exclude.some((glob) => matchesGlob(copied, glob))).toBe(true);
    }
    expect(exclude.some((glob) => matchesGlob('tests/mutation/group.test.ts', glob))).toBe(false);
  });
});

describe('vitest.mutation.config.ts — a group\'s Stryker runs that group\'s tests (T2b-2)', () => {
  it('its include is scopeOf\'s tests for the group in the env, or every module\'s with none', async () => {
    try {
      for (const group of [...GROUPS, undefined]) {
        vi.resetModules();
        vi.unstubAllEnvs();
        if (group !== undefined) vi.stubEnv(GROUP_ENV, group);
        const config = (await import('../../vitest.mutation.config.js')).default;
        expect(config.test?.include).toEqual(scopeOf(group === undefined ? {} : { [GROUP_ENV]: group }).tests);
      }
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
    expect(scopeOf({ [GROUP_ENV]: 'core' }).tests).not.toEqual(scopeOf({ [GROUP_ENV]: 'lab' }).tests);
  });
});

describe('scope.json\'s groups by family (A98: batch split out of core, as ADR 0038\'s T2b-2 part planned; A193: draw-order, interact and adapters)', () => {
  const scope = readScopeFile();
  const keysOf = (group: string) => Object.keys(groupScope(scope, group));

  it('core holds src/ leaves only; batch holds scripts/truth/batch/\'s runner core, every module of that folder lab does not hold; wda the WebDriverAgent server and runner', () => {
    expect(keysOf('core').filter((m) => !m.startsWith('src/'))).toEqual([]);
    // A193: core's src/interact/ and src/adapters/ leaves went to interact and adapters, its draw order to draw-order.
    expect(keysOf('core').filter((m) => /^src\/(interact|adapters)\//.test(m))).toEqual([]);
    expect(keysOf('draw-order')).toEqual(['src/ui-tree/draw-order.ts']);
    expect(keysOf('interact').filter((m) => !m.startsWith('src/interact/'))).toEqual([]);
    expect(keysOf('adapters').filter((m) => !m.startsWith('src/adapters/'))).toEqual([]);
    expect(keysOf('batch').filter((m) => !m.startsWith('scripts/truth/batch/'))).toEqual([]);
    const folder = Object.keys(scope).filter((m) => m.startsWith('scripts/truth/batch/'));
    expect(folder.filter((m) => scope[m].group !== 'batch' && scope[m].group !== 'lab')).toEqual([]);
    expect(keysOf('batch')).toHaveLength(14);
    expect(keysOf('wda')).toEqual(['src/adapters/wda-runner.ts', 'src/adapters/wda.ts']);
  });
});

describe('a group\'s tests: every scoped test that imports a module of a group is in that group (T2b-2)', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const scope = readScopeFile();
  const inGroup = (test: string, group?: string) =>
    Object.values(scope).some((m) => (group === undefined || m.group === group) && m.tests.some((glob) => matchesGlob(test, glob)));
  const testFiles = readdirSync(join(root, 'tests'), { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.test.ts'))
    .map((f) => `tests/${f.split('\\').join('/')}`);

  it('a scoped test importing a module of another group is in a group above it: core, then draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene, lab', () => {
    // Narrowing a group's include can only lower a score (fewer tests to kill a mutant): a loud floor failure, never a
    // false pass. So a scoped test that imports a module of a group runs in that group — unless the test's group builds
    // on the module's (GROUPS' order: core, draw-order, interact, adapters, ocr-fold, batch, android, wda, reading, scene,
    // lab). Draw-order's, interact's and adapters' (A193) sit right after core: interact's tests import core's geometry
    // and screen identity, and the adapters' tests that import draw-order.ts are in its list too. Lab's tests import
    // batch's modules, what the lab is built on (runner, bounded, io …), and may kill batch mutants too (in main's
    // single run lab-batch.test.ts was the first killer of some); batch's own tests must suffice for batch's floors.
    // T2b-2's per-mutant compare with the single run found every status unchanged, and A98's, splitting batch out of
    // core, found no kill the split took (ADR 0038, its T2b-2 part and A98 amendment). Lab's
    // tests/truth/replies.test.ts imports core's src/ leaves too. The same for scene's (A25): its tests build scenes
    // on core's draw order and geometry, and core's own tests hold core's floors. Android's (A27) sits below scene and
    // lab because their tests read its parsers: scene's tests/ui-tree/keyboard-position.test.ts imports android-wm.ts,
    // lab's tests/truth/batch/lab-emu.test.ts too; android's own tests import core's modules only. Ocr-fold's (A159)
    // sits right after core: tests/verify/ocr-fold.test.ts imports ocr-fold.ts and util/user-regex.ts, both its own
    // (A195), and the one other scoped test that imports user-regex.ts, core's tests/ui-tree/selectors.test.ts, is in
    // ocr-fold's list too. Reading's (A168) sits below scene and lab because their tests read its words and misses:
    // scene's tests/ui-tree/keyboard-position.test.ts imports keyboard-cover.ts, lab's tests/truth/replies.test.ts
    // miss.ts; the one core test that imports miss.ts, tests/flow/bare-tree-ladder.test.ts, is in miss.ts's list too.
    const misplaced: string[] = [];
    for (const test of testFiles.filter((t) => inGroup(t))) {
      const source = readFileSync(join(root, test), 'utf8');
      for (const [, a, b] of source.matchAll(/from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]/g)) {
        const spec = a ?? b;
        if (!spec.startsWith('.')) continue;
        const module = relative(root, join(root, dirname(test), spec)).split('\\').join('/').replace(/\.js$/, '.ts');
        const group = scope[module]?.group;
        if (group === undefined || inGroup(test, group)) continue;
        if (GROUPS.some((above) => GROUPS.indexOf(above) > GROUPS.indexOf(group) && inGroup(test, above))) continue;
        misplaced.push(`${test} imports ${module} (${group}) but is not in ${group}'s tests`);
      }
    }
    expect(misplaced).toEqual([]);
    expect(testFiles.length).toBeGreaterThan(100);
  });
});
