import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WdaServer } from '../../src/adapters/wda.js';
import type { ExecFn } from '../../src/adapters/exec.js';
import { fakeFetch, fakeSpawn, opensSession, SESSION_OPENED, tempDerivedData, WDA_STATUS } from '../helpers/fake-wda.js';
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

// The one sleep owner, recorded and not waited on: under virtual time each sleep moves both clocks by its length, so
// the server's deadlines play out in virtual time and its pauses are the record.
vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));

// The runner's deadlines, reached here through WdaServer — the start's ready deadline
// (wda-runner.ts#WdaRunner.awaitReady) and the drain's two (wda-runner.ts#WdaRunner.drain: the teardown's chance, then
// the kill's freed-by) — are on the elapsed clock (util/clock.ts#monotonicNow). A wall clock set under the process
// (vi.setSystemTime: NTP, a user, a VM resumed) neither cuts one nor stretches one.

const HOUR = 3_600_000;
const DAY = 86_400_000;

beforeEach(() => {
  resetSleeps();
  useVirtualTime();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('WdaServer.ensureRunning — the ready deadline is on the elapsed clock', () => {
  /** A server whose runner answers /status from its `answersFrom`-th probe after the spawn (1-based); `onProbe` runs in each. */
  async function starting(readyTimeoutMs: number, answersFrom: number, onProbe: (probe: number) => void) {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let probes = 0;
    const fetcher = fakeFetch((url, req) => {
      if (opensSession(url, req)) return SESSION_OPENED;
      if (!url.endsWith('/status') || spawner.spawns.length === 0) return 'refused';
      onProbe(++probes);
      return probes >= answersFrom ? { status: 200, body: WDA_STATUS } : 'refused';
    });
    const exec: ExecFn = async () => ({ stdout: Buffer.alloc(0), stderr: '' });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, readyTimeoutMs, pollIntervalMs: 100,
      killProcess: () => undefined,
    });
    return { server, probes: () => probes };
  }

  it('a wall clock set forward a day during the first probe cuts nothing: the runner that answers on the third is up', async () => {
    const { server, probes } = await starting(5_000, 3, (probe) => {
      if (probe === 1) vi.setSystemTime(Date.now() + DAY);
    });
    await expect(server.ensureRunning()).resolves.toBeUndefined();
    expect(probes()).toBe(3);
    server.stop();
  });

  it('a wall clock set back an hour during the first probe stretches nothing: the start times out on its own bound', async () => {
    // The runner answers from the 50th probe: a deadline stretched by the hour would reach it.
    const { server, probes } = await starting(1_000, 50, (probe) => {
      if (probe === 1) vi.setSystemTime(Date.now() - HOUR);
    });
    await expect(server.ensureRunning()).rejects.toThrow(/did not answer \/status on port \d+ within 1 s/);
    expect(probes()).toBeLessThan(50);
    server.stop();
  });
});

describe('WdaServer.shutdown — the drain\'s deadlines are on the elapsed clock', () => {
  /**
   * A server up and its runner answering /status for good, so a shutdown drains it whole: the teardown's chance, the
   * kill, the freed-by wait. `onProbe` runs in each /status probe of the drain, told whether lsof has run yet.
   */
  async function up(onProbe: (probe: number, killed: boolean) => 'refused' | void) {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let draining = false;
    let killed = false;
    let probes = 0;
    const fetcher = fakeFetch((url, req) => {
      if (opensSession(url, req)) return SESSION_OPENED;
      if (!url.endsWith('/status') || spawner.spawns.length === 0) return 'refused';
      if (draining && onProbe(++probes, killed) === 'refused') return 'refused';
      return { status: 200, body: WDA_STATUS };
    });
    const exec: ExecFn = async (cmd) => {
      if (cmd === 'lsof') killed = true;
      return { stdout: Buffer.from(cmd === 'lsof' ? '66260\n' : ''), stderr: '' };
    };
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 100,
      killProcess: () => undefined,
    });
    await server.ensureRunning();
    resetSleeps();
    draining = true;
    return server;
  }

  /** The drain's pauses on a runner that never goes: five of the teardown's 100 ms in its 600, then twelve of 25 ms in the kill's 300. */
  const WHOLE_DRAIN = [...Array<number>(5).fill(100), ...Array<number>(12).fill(25)];

  it('on its own: the teardown\'s chance waited out, then the freed-by wait (the pauses this file pins)', async () => {
    const server = await up(() => undefined);
    await server.shutdown();
    expect(sleeps).toEqual(WHOLE_DRAIN);
  });

  it('a wall clock set forward a day during the first probe cuts nothing: the teardown\'s chance is still waited out', async () => {
    const server = await up((probe) => {
      if (probe === 1) vi.setSystemTime(Date.now() + DAY);
    });
    await server.shutdown();
    expect(sleeps).toEqual(WHOLE_DRAIN);
  });

  it('a wall clock set back an hour after the kill stretches nothing: the freed-by wait ends on its own 300 ms', async () => {
    // The port refuses from the 40th probe after the kill: a freed-by wait stretched by the hour would reach it.
    let afterKill = 0;
    const server = await up((_probe, killed) => {
      if (!killed) return;
      if (++afterKill === 1) vi.setSystemTime(Date.now() - HOUR);
      if (afterKill >= 40) return 'refused';
    });
    await server.shutdown();
    expect(sleeps).toEqual(WHOLE_DRAIN);
    expect(afterKill).toBeLessThan(40);
  });

  it('a probe budget the elapsed clock leaves in fractions of a millisecond is still sent: the port that refuses then ends the wait', async () => {
    // Each probe after the kill takes 0.5 ms, so from the sixth on the time left is under DRAIN_PROBE_MS and fractional:
    // AbortSignal.timeout takes whole milliseconds only, and a budget it refused would be a probe never sent.
    let afterKill = 0;
    const server = await up((_probe, killed) => {
      if (!killed) return;
      vi.advanceTimersByTime(0.5);
      if (++afterKill >= 8) return 'refused';
    });
    await server.shutdown();
    expect(afterKill).toBe(8);
    expect(sleeps).toEqual([...Array<number>(5).fill(100), ...Array<number>(7).fill(25)]);
  });
});
