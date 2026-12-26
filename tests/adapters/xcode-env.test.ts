import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const xcodeInApplications = vi.hoisted(() => ({ there: true }));
vi.mock('node:fs', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:fs')>()), existsSync: () => xcodeInApplications.there }));
import { ExecError, type ExecFn, type ExecOptions } from '../../src/adapters/exec.js';
import { detectXcodeEnv, simctl } from '../../src/adapters/xcode-env.js';

const FIND = 'xcrun --find simctl';
const notFound = () => new ExecError({ command: FIND, exitCode: 72, stderr: 'xcrun: error: unable to find utility "simctl"' });

describe('simctl', () => {
  beforeEach(() => vi.stubEnv('DEVELOPER_DIR', ''));
  afterEach(() => {
    vi.unstubAllEnvs();
    xcodeInApplications.there = true;
  });

  function fakeExec() {
    const calls: { cmd: string; args: string[]; opts?: ExecOptions }[] = [];
    const fn: ExecFn = async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      // As when xcode-select points at CommandLineTools.
      if (args[0] === '--find') throw notFound();
      return { stdout: Buffer.from('ok'), stderr: '' };
    };
    return { fn, calls };
  }

  const XCODE_ENV = { DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer' };

  it('runs `xcrun simctl <args>` under the probed DEVELOPER_DIR, with no timeout unless given one', async () => {
    const { fn, calls } = fakeExec();
    await simctl(fn, ['list', 'devices', '--json']);
    expect(calls.at(-1)).toStrictEqual({ cmd: 'xcrun', args: ['simctl', 'list', 'devices', '--json'], opts: { env: XCODE_ENV } });
  });

  it('passes a given timeout beside the env, and probes once per exec', async () => {
    const { fn, calls } = fakeExec();
    await simctl(fn, ['install', 'AAAA-1111', '/tmp/App.app'], 120_000);
    await simctl(fn, ['launch', 'AAAA-1111', 'com.example']);
    expect(calls.map((c) => [c.cmd, ...c.args].join(' '))).toEqual([
      'xcrun --find simctl',
      'xcrun simctl install AAAA-1111 /tmp/App.app',
      'xcrun simctl launch AAAA-1111 com.example',
    ]);
    expect(calls[1].opts).toStrictEqual({ env: XCODE_ENV, timeoutMs: 120_000 });
    expect(calls[2].opts).toStrictEqual({ env: XCODE_ENV });
  });

  /** Each probe takes the next failure; with none left `xcrun --find` answers. */
  function probing(...failures: Error[]) {
    let probes = 0;
    const fn: ExecFn = async () => {
      const failure = failures[probes++];
      if (failure !== undefined) throw failure;
      return { stdout: Buffer.from('/usr/bin/simctl'), stderr: '' };
    };
    return { fn, probes: () => probes };
  }
  it.each([
    ['timed out', new ExecError({ command: FIND, exitCode: null, stderr: '', timedOut: true })],
    ['was killed', new ExecError({ command: FIND, exitCode: null, stderr: '', signal: 'SIGKILL' })],
    ['could not be spawned', new ExecError({ command: FIND, exitCode: null, stderr: 'spawn EAGAIN' })],
  ])('a probe that %s serves its own call only: the next one probes again', async (_, failure) => {
    const { fn, probes } = probing(failure);
    expect(await detectXcodeEnv(fn)).toEqual(XCODE_ENV);
    expect(await detectXcodeEnv(fn)).toBeUndefined();
    expect(await detectXcodeEnv(fn)).toBeUndefined();
    expect(probes()).toBe(2);
  });

  it('a probe that found no Xcode is not remembered: once there is one, the next call finds it', async () => {
    xcodeInApplications.there = false;
    const { fn, probes } = probing(notFound(), notFound());
    await expect(detectXcodeEnv(fn)).rejects.toThrow(/^simctl not found/);
    xcodeInApplications.there = true;
    expect(await detectXcodeEnv(fn)).toEqual(XCODE_ENV);
    expect(await detectXcodeEnv(fn)).toEqual(XCODE_ENV);
    expect(probes()).toBe(2);
  });

  it('a probe that did not answer, with no Xcode in /Applications, is said as that: not as a wrong xcode-select', async () => {
    xcodeInApplications.there = false;
    const hung = new ExecError({ command: FIND, exitCode: null, stderr: '', timedOut: true });
    const failure = await detectXcodeEnv(probing(hung).fn).catch((e: unknown) => e as Error);
    expect(failure).toBe(hung);
  });

  it('gives the probe a timeout of its own, so a hanging xcrun does not hold every call for exec\'s 30 s', async () => {
    const { fn, calls } = fakeExec();
    await detectXcodeEnv(fn);
    expect(calls).toEqual([{ cmd: 'xcrun', args: ['--find', 'simctl'], opts: { timeoutMs: 10_000 } }]);
  });

  it('calls that overlap share one probe, a failing one too', async () => {
    xcodeInApplications.there = false;
    const { fn, probes } = probing(notFound());
    const both = await Promise.allSettled([detectXcodeEnv(fn), detectXcodeEnv(fn)]);
    expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(probes()).toBe(1);
  });
});
