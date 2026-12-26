import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claim, parseCap, parseTools, refusePartial, selectTrees, uncalledLine, unreadLine } from '../../scripts/differential/run-selection.js';

const trees = [{ id: 'ios-a/open.wda.json' }, { id: 'ios-a/form.idb.json' }, { id: 'android-b/open.xml' }];

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'averi-run-selection-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('the differential run compares what it was asked to, or fails', () => {
  it('--only keeps the trees its regex matches; none given, every tree', () => {
    expect(selectTrees(trees, '/open\\.')).toEqual([trees[0], trees[2]]);
    expect(selectTrees(trees, undefined)).toEqual(trees);
  });

  it('a selection of no tree is refused: a regex that matches none, a corpus with none', () => {
    expect(() => selectTrees(trees, 'nomatch')).toThrow('differential --only: /nomatch/ matches none of the 3 trees of the corpus');
    expect(() => selectTrees([], undefined)).toThrow('differential: the corpus holds no tree');
  });

  it('--tools takes tool names only, --cap a whole number: a typo would compare the snapshots alone', () => {
    expect(parseTools('tap,scroll_until')).toEqual(new Set(['tap', 'scroll_until']));
    expect(parseTools(undefined)).toBeUndefined();
    expect(() => parseTools('tap,scrol_until')).toThrow('differential --tools: scrol_until is none of ui_snapshot, tap,');
    expect(() => parseTools('')).toThrow('differential --tools: "" is none of');
    expect([parseCap('0'), parseCap('12'), parseCap(undefined)]).toEqual([0, 12, undefined]);
    for (const wrong of ['ten', '', '1.5', '-1']) expect(() => parseCap(wrong)).toThrow(`differential --cap: ${JSON.stringify(wrong)} is no whole number`);
  });

  it('a tree is claimed once; any failure but "already claimed" is thrown, not read as claimed', async () => {
    await expect(claim(dir, 0)).rejects.toThrow('ENOENT');
    await mkdir(join(dir, 'claims'));
    expect([await claim(dir, 0), await claim(dir, 0), await claim(dir, 1)]).toEqual([true, false, true]);
  });

  it('results that are not exactly the selected trees are refused, naming what is missing, strange or doubled', () => {
    const ids = trees.map((t) => t.id);
    expect(() => refusePartial(ids, [...ids].reverse())).not.toThrow();
    expect(() => refusePartial(ids, ids.slice(1))).toThrow('differential: 1 of 3 selected trees not compared: ios-a/open.wda.json');
    expect(() => refusePartial(ids, [...ids, 'x/y.xml'])).toThrow('differential: compared but not selected: x/y.xml');
    expect(() => refusePartial(ids, [...ids, ids[0]])).toThrow('differential: compared twice: ios-a/open.wda.json');
  });

  it('trees neither side could read are named in one warning; none, no warning', () => {
    expect(unreadLine([{ recording: 'a' }, { recording: 'b', unread: true }, { recording: 'c', unread: true }])).toBe(
      'WARNING: 2 trees neither side could read (ui_snapshot failed on both), so no element of them was compared: b, c',
    );
    expect(unreadLine([{ recording: 'a' }])).toBeUndefined();
  });
});

describe('uncalledLine: a tool asked for by --tools that made no call', () => {
  it('each is named in one warning; all called, or no --tools: no warning', () => {
    expect(uncalledLine(new Set(['tap', 'type_text', 'launch_app']), ['ui_snapshot', 'tap'])).toBe(
      'WARNING: --tools type_text, launch_app: no call made on the selected trees, so nothing was compared for it',
    );
    expect(uncalledLine(new Set(['tap']), ['ui_snapshot', 'tap'])).toBeUndefined();
    expect(uncalledLine(undefined, ['ui_snapshot'])).toBeUndefined();
  });
});

describe('run.ts reads its corpus and selection before it checks out a side', () => {
  const ROOT = fileURLToPath(new URL('../../', import.meta.url));
  const run = (...args: string[]) => promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/differential/run.ts', '--old', 'no-such-ref', '--out', join(dir, 'out'), ...args], { cwd: ROOT });

  it("a missing corpus and an empty --only fail as themselves, not as git's error on the side", async () => {
    await expect(run('--corpus', join(dir, 'no-corpus'))).rejects.toThrow(/ENOENT.*no-corpus/);
    await expect(run('--corpus', 'tests/fixtures/truth', '--only', 'nomatch')).rejects.toThrow('differential --only: /nomatch/ matches none');
    await expect(run('--corpus', 'tests/fixtures/truth', '--tools', 'typo')).rejects.toThrow('differential --tools: typo is none of');
    await expect(run('--corpus', 'tests/fixtures/truth', '--cap', 'ten')).rejects.toThrow('differential --cap: "ten" is no whole number');
  }, 60_000);

  const OPEN = ['--corpus', 'tests/fixtures/truth', '--only', 'ios-iphone17-ios27/open\\.wda'];

  it('a run whose shards compared no tree fails', async () => {
    const old = join(dir, 'old');
    await mkdir(join(old, 'src/mcp'), { recursive: true });
    await writeFile(join(old, 'src/mcp/tools.ts'), '');
    await expect(run(...OPEN, '--old', old, '--shards', '0')).rejects.toThrow('differential: 1 of 1 selected trees not compared: ios-iphone17-ios27/open.wda.json');
  }, 60_000);

  it('a --tools name no call was made for is a WARNING on stdout, exit 0', async () => {
    const old = join(dir, 'old');
    await mkdir(old);
    await symlink(join(ROOT, 'src'), join(old, 'src'));
    const { stdout } = await run(...OPEN, '--old', old, '--shards', '1', '--tools', 'type_text');
    expect(stdout).toContain('1 calls, 0 differing');
    expect(stdout).toContain('WARNING: --tools type_text: no call made');
  }, 60_000);
});
