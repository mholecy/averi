import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/process-temp-dir.ts: a script's folder in the temporary folder, made on first use and removed on its exit
// (scripts/truth/live.ts's averi.yaml files, A131). Each case runs a node process of its own over a temporary folder
// of its own, and reads what that process left there.

const MODULE = fileURLToPath(new URL('../../scripts/process-temp-dir.ts', import.meta.url));

describe('processTempDir — made on first use, removed on exit', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'averi-process-temp-dir-'));
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));
  /** What the process left under its prefix (tsx keeps its own cache beside it). */
  const ours = () => readdirSync(tmp).filter((e) => e.startsWith('averi-x'));

  /** Runs `body` in a node process whose temporary folder is `tmp`, `dir` the processTempDir('averi-x') it made. */
  const run = (body: string) => {
    const script = `import { writeFileSync } from 'node:fs'; import { join } from 'node:path'; import { processTempDir } from ${JSON.stringify(MODULE)}; const dir = processTempDir('averi-x'); ${body}`;
    return spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { env: { ...process.env, TMPDIR: tmp }, encoding: 'utf8' });
  };

  it('a process that wrote there and ended leaves nothing; while it ran, every call answered one folder, <prefix>-<pid>-<random>', () => {
    const child = run(`const a = dir(); writeFileSync(join(a, 'one.yaml'), '{}'); writeFileSync(join(dir(), 'two.yaml'), '{}'); console.log(JSON.stringify({ a, b: dir(), pid: process.pid, ls: (await import('node:fs')).readdirSync(a) }));`);
    expect(child.status, child.stderr).toBe(0);
    const seen = JSON.parse(child.stdout) as { a: string; b: string; pid: number; ls: string[] };
    expect(seen.b).toBe(seen.a);
    expect(dirname(seen.a)).toBe(tmp);
    expect(basename(seen.a)).toMatch(new RegExp(`^averi-x-${seen.pid}-\\w{6}$`));
    expect(seen.ls.sort()).toEqual(['one.yaml', 'two.yaml']);
    expect(ours()).toEqual([]);
  });

  it('a process that threw after writing there leaves nothing either', () => {
    const child = run(`writeFileSync(join(dir(), 'one.yaml'), '{}'); throw new Error('boom');`);
    expect(child.status).not.toBe(0);
    expect(ours()).toEqual([]);
  });

  it('nothing is made until the first call: a process that never asks makes nothing (a rejudge, an import alone)', () => {
    const child = run(`console.log(JSON.stringify((await import('node:fs')).readdirSync(${JSON.stringify(tmp)}).filter((e) => e.startsWith('averi-x'))));`);
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual([]);
    expect(ours()).toEqual([]);
  });
});
