import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAlive, leftovers, staleRoots, tempRoot } from './temp-root.js';

// tests/setup/temp-root.ts: what a run may leave in its temporary root — the fixed-name caches and the toolchains' own
// folders — and everything else, which the run's teardown names and fails on (A131); the roots of runs no longer alive,
// which a run's setup removes; the setup and its teardown themselves, run in this process; and a whole vitest run
// under the suite's globalSetup, its exit code read from outside.

describe('leftovers — what a run left in its temporary root that nothing allows', () => {
  it('the fixed-name caches, the WDA logs and the toolchains\' folders are allowed', () => {
    expect(
      leftovers([
        'averi-ocr-bin',
        'averi-golden-ocr-probe',
        'averi-wda-AAAA-1111.log',
        'averi-wda-BUILD-FAIL-1.log',
        `tsx-${process.geteuid?.() ?? 'user'}`,
        'node-compile-cache',
        'TemporaryDirectory.26r06u',
      ]),
    ).toEqual([]);
  });

  it('what a test made and did not remove is named, in order', () => {
    expect(
      leftovers([
        'averi-wda-test-05rf31',
        'averi-ocr-bin',
        'averi-differential-4242',
        'averi-live-4243',
        'averi-device-sh-Ab12Cd',
        'averi-baseline-Ab12Cd',
        'batch-Ab12Cd',
      ]),
    ).toEqual(['averi-wda-test-05rf31', 'averi-differential-4242', 'averi-live-4243', 'averi-device-sh-Ab12Cd', 'averi-baseline-Ab12Cd', 'batch-Ab12Cd']);
  });

  it('only the exact names: a cache\'s name inside a longer one, or a log that is not a WDA log, is a leftover', () => {
    expect(
      leftovers(['averi-ocr-bin-old', 'x-averi-golden-ocr-probe', 'averi-wda-test-abc', 'averi-wda-.log', 'averi-wda-AAAA.txt', 'node-compile-cache2', 'tsx-', 'TemporaryDirectory']),
    ).toEqual(['averi-ocr-bin-old', 'x-averi-golden-ocr-probe', 'averi-wda-test-abc', 'averi-wda-.log', 'averi-wda-AAAA.txt', 'node-compile-cache2', 'tsx-', 'TemporaryDirectory']);
  });
});

describe('staleRoots — the roots, among the host temporary folder\'s entries, of runs no longer alive', () => {
  it('a root whose run is gone is named; a live run\'s root and every other entry are kept', () => {
    const asked: number[] = [];
    const alive = (pid: number) => {
      asked.push(pid);
      return pid === 202;
    };
    expect(staleRoots(['averi-test-run-101-aB3dEf', 'averi-ocr-bin', 'averi-test-run-202-x1y2z3', 'averi-test-run-303-Qq9Zz0'], alive)).toEqual([
      'averi-test-run-101-aB3dEf',
      'averi-test-run-303-Qq9Zz0',
    ]);
    expect(asked).toEqual([101, 202, 303]);
  });

  it('only a root of that shape: no pid, a name inside a longer one, or no random part is never removed', () => {
    expect(staleRoots(['averi-test-run-Ab12Cd', 'x-averi-test-run-101-aB3dEf', 'averi-test-run-101', 'averi-test-run--aB3dEf', 'averi-test-run-1x-aB3dEf'], () => false)).toEqual([]);
  });
});

describe('isAlive — whether a pid names a running process', () => {
  it('this process is alive; one that has ended is not; one this process may not signal (pid 1) is alive', () => {
    const ended = spawnSync(process.execPath, ['-e', '']).pid;
    expect(isAlive(process.pid)).toBe(true);
    expect(ended).toBeDefined();
    expect(isAlive(ended as number)).toBe(false);
    expect(isAlive(1)).toBe(true);
  });
});

describe('tempRoot — the setup and its teardown, in this process over a private host folder', () => {
  let host: string;
  let before: string | undefined;
  /** The setup's teardown while it has not run: a test that fails before calling it leaves it to afterEach. */
  let pending: (() => void) | undefined;
  beforeEach(() => {
    before = process.env.TMPDIR;
    host = mkdtempSync(join(tmpdir(), 'averi-temp-root-host-'));
    process.env.TMPDIR = host;
  });
  afterEach(() => {
    pending?.();
    pending = undefined;
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    rmSync(host, { recursive: true, force: true });
  });

  it('the teardown removes the root, puts TMPDIR back and takes off the exit hook the setup added', () => {
    const listeners = process.listenerCount('exit');
    const teardown = tempRoot({ refuse: false })();
    pending = teardown;
    const root = process.env.TMPDIR as string;
    expect(dirname(root)).toBe(host);
    expect(basename(root)).toMatch(new RegExp(`^averi-test-run-${process.pid}-\\w{6}$`));
    expect(process.listenerCount('exit')).toBe(listeners + 1);
    pending = undefined;
    teardown();
    expect(process.listenerCount('exit')).toBe(listeners);
    expect(process.env.TMPDIR).toBe(host);
    expect(existsSync(root)).toBe(false);
  });
});

describe('a vitest run under the suite\'s globalSetup (tests/setup/suite.global.ts), read from outside', () => {
  const FIXTURE = fileURLToPath(new URL('../fixtures/temp-root', import.meta.url));
  const VITEST = fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url));
  let tmp: string;
  let host: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'averi-temp-root-run-'));
    host = join(tmp, 'host');
    mkdirSync(host);
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  const ARGS = [VITEST, 'run', '--root', FIXTURE, '--configLoader', 'runner'];
  /** The environment of a `vitest run` of tests/fixtures/temp-root over `host` as its temporary folder. */
  const envOf = (fixture: Record<string, string>) => {
    const own = Object.entries(process.env).filter(([k]) => !k.startsWith('VITEST') && !k.startsWith('AVERI_FIXTURE_'));
    return { ...Object.fromEntries(own), TMPDIR: host, AVERI_FIXTURE_CACHE: join(tmp, 'cache'), ...fixture };
  };
  /** One such run to its end; its test leaks when `leak`. */
  const run = (leak: boolean) => {
    const fixture = { AVERI_FIXTURE_ROOT: join(tmp, 'root'), ...(leak && { AVERI_FIXTURE_LEAK: '1' }) };
    const child = spawnSync(process.execPath, ARGS, { env: envOf(fixture), encoding: 'utf8' });
    return { pid: child.pid, status: child.status, output: `${child.stdout}${child.stderr}` };
  };
  const roots = () => readdirSync(host).filter((e) => e.startsWith('averi-test-run-'));

  it('a test that left a temporary folder fails the run, exit 1, naming it; the root, named for the run, is removed', () => {
    const { pid, status, output } = run(true);
    expect(status, output).toBe(1);
    expect(output).toMatch(/the run left 1 temporary entry .*: averi-fixture-leak-\w+/);
    expect(readFileSync(join(tmp, 'root'), 'utf8')).toMatch(new RegExp(`^averi-test-run-${pid}-\\w{6}$`));
    expect(roots()).toEqual([]);
  });

  it('a run stopped by SIGTERM in the middle of a test reaches no teardown and still removes its root', async () => {
    const child = spawn(process.execPath, ARGS, { env: envOf({ AVERI_FIXTURE_HANG: '1' }), stdio: 'ignore' });
    const ended = new Promise<number | null>((resolve) => child.on('close', resolve));
    await vi.waitFor(() => expect(roots().some((r) => existsSync(join(host, r, 'started')))).toBe(true), { timeout: 20_000, interval: 50 });
    child.kill('SIGTERM');
    expect(await ended).not.toBe(0);
    expect(roots()).toEqual([]);
  });

  it('a run that left nothing exits 0, having removed its root and a dead run\'s root, and kept a live run\'s', () => {
    const dead = spawnSync(process.execPath, ['-e', '']).pid as number;
    mkdirSync(join(host, `averi-test-run-${dead}-zZ9yY8`));
    mkdirSync(join(host, `averi-test-run-${process.pid}-zZ9yY8`));
    const { status, output } = run(false);
    expect(status, output).toBe(0);
    expect(output).not.toMatch(/error during close/);
    expect(roots()).toEqual([`averi-test-run-${process.pid}-zZ9yY8`]);
  });
}, 60_000);
