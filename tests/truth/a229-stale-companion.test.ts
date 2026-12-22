import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exec, ExecError } from '../../src/adapters/exec.js';
import { ROOT } from '../helpers/path-hygiene.js';

// The helpers of A229's owner script (docs/truth/live-records/a229-stale-companion/run.sh): what it does to other
// simulators' registry entries, and what it takes for a landed tap. On files of the test's own; no simulator, no idb.

const DIR = join(ROOT, 'docs/truth/live-records/a229-stale-companion');
const has = (cmd: string) => spawnSync(cmd, ['--version']).status === 0;
const MINE = 'MINE';

let dir: string;
let server: Server | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'averi-a229-'));
});
afterEach(() => {
  server?.close();
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});
const listening = () =>
  new Promise<number>((r) => {
    server = createServer((s) => s.destroy()).listen(0, '127.0.0.1', () => r((server!.address() as { port: number }).port));
  });
const run = (cmd: string, args: string[]) =>
  exec(cmd, args, { timeoutMs: 20_000 }).then(
    (r) => ({ code: 0 as number | null, out: r.stdout.toString() + r.stderr }),
    (e: ExecError) => ({ code: e.exitCode, out: e.stdout.toString() + e.stderr }),
  );
const put = (name: string, entries: unknown) => writeFileSync(join(dir, name), typeof entries === 'string' ? entries : JSON.stringify(entries));
const state = () => JSON.parse(readFileSync(join(dir, 'state'), 'utf8')) as { udid: string; pid: number }[];
const tcp = (udid: string, pid: number, port: number) => ({ udid, is_local: true, pid, host: '127.0.0.1', port });

describe.skipIf(!has('python3'))('registry.py restore', () => {
  const restore = () => run('python3', [join(DIR, 'registry.py'), 'restore', join(dir, 'state'), join(dir, 'backup'), MINE]);

  it('never replaces an entry that exists now, though the one of the start still answers', async () => {
    const port = await listening();
    put('backup', [tcp('A', 1, port)]);
    put('state', [tcp('A', 2, 1)]);
    const r = await restore();
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^A: changed since the start, left as it is$/m);
    expect(state()).toEqual([tcp('A', 2, 1)]);
  });

  it('puts a missing entry back only when its companion answers; one that does not is only said', async () => {
    const port = await listening();
    put('backup', [tcp('LIVE', 1, port), tcp('GONE', 2, 1), { udid: 'NOSOCK', is_local: true, pid: 3, path: join(dir, 'x.sock') }, tcp(MINE, 4, port)]);
    put('state', [tcp('NEW', 5, 1)]);
    const r = await restore();
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^LIVE: lost since the start, put back/m);
    expect(r.out).toMatch(/^GONE: missing now, its companion does not answer, left out$/m);
    expect(r.out).not.toMatch(/pid|127\.0\.0\.1|x\.sock/); // it lands in the committed run.log.txt
    expect(r.out).toMatch(/^NOSOCK: missing now, its companion does not answer/m);
    expect(state().map((e) => e.udid)).toEqual(['LIVE', 'NEW']);
    expect(existsSync(join(dir, 'state.lock'))).toBe(false);
  });

  it('leaves a registry it cannot read as it is, and one that stays locked: a failure', async () => {
    put('backup', [tcp('A', 1, await listening())]);
    put('state', '[{"udid": "A", ');
    expect((await restore()).code).not.toBe(0);
    expect(readFileSync(join(dir, 'state'), 'utf8')).toBe('[{"udid": "A", ');
    put('state', []);
    put('state.lock', '');
    const locked = await restore();
    expect(locked.code).not.toBe(0);
    expect(locked.out).toContain('stayed locked');
    expect(state()).toEqual([]);
  }, 20_000);
});

describe.skipIf(!has('zsh'))('checks.zsh', () => {
  const zsh = (script: string) =>
    run('zsh', ['-f', '-c', `O=${DIR}; LOG=${dir}/log; STATE=${dir}/state; BACKUP=${dir}/backup; U=${MINE}; SETTLE=0; FAILS=0; : > $LOG; source $O/checks.zsh; ${script}`]);

  it.each([
    ['201 434', 'PASS t', 0],
    ['none', 'FAIL t: got none', 1],
    ['', "FAIL t: got ''", 1],
    ['Command failed (exit 1): idb ui describe-all --json', 'FAIL t: got Command', 1],
    ['idb exited 1: 12 34', 'FAIL t: got idb', 1],
    ['201 434\nmore', 'FAIL t: got', 1],
  ])('landed on the read %j: %s', async (said, want, fails) => {
    put('said', said);
    const r = await zsh(`averi() { cat ${dir}/said; }; landed t; echo "fails $FAILS"`);
    expect(r.out.startsWith(want)).toBe(true);
    expect(r.out).toContain(`fails ${fails}`);
  });

  it('put_back deletes the backup after a restore that worked', async () => {
    put('backup', []);
    put('state', []);
    await zsh('put_back');
    expect(existsSync(join(dir, 'backup'))).toBe(false);
  });

  it('put_back keeps the backup when the restore failed, and names it on the log too', async () => {
    put('backup', []);
    put('state', 'broken');
    const r = await zsh('put_back');
    expect(existsSync(join(dir, 'backup'))).toBe(true);
    for (const text of [r.out, readFileSync(join(dir, 'log'), 'utf8')]) expect(text).toMatch(/restore FAILED.*backup is kept: \S*backup/);
  });
});
