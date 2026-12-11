import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createConnection, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WdaRunner, type FetchFn, type SpawnFn } from '../../src/adapters/wda-runner.js';
import { exec as realExec, ExecError, type ExecFn } from '../../src/adapters/exec.js';
import { fakeExec, fakeFetch, fakeSpawn, IMPOSTER_STATUS, WDA_STATUS } from '../helpers/fake-wda.js';
import { resetSleeps } from '../helpers/sleep-recorder.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

// The one sleep owner, recorded and not waited on: under virtual time each sleep moves both clocks by its length, so
// the ready poll and the drain play out at once.
vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));

type Reply = 'refused' | 'reset' | 'timeout' | { status: number; body?: unknown };

const LOG = join(tmpdir(), 'averi-wda-RUNNER-TEST.log');

/** A lsof that lists `listeners()` (exit 1 when none), and an event log the lsof and the kills write to in order. */
function seams(listeners: () => number[], events: string[]) {
  const exec: ExecFn = async (cmd) => {
    if (cmd !== 'lsof') return { stdout: Buffer.alloc(0), stderr: '' };
    events.push('lsof');
    const pids = listeners();
    if (pids.length === 0) throw new ExecError({ command: 'lsof', exitCode: 1, stderr: 'Command failed: lsof\n' });
    return { stdout: Buffer.from(pids.map((p) => `${p}\n`).join('')), stderr: '' };
  };
  const killProcess = (pid: number, signal: NodeJS.Signals) => { events.push(`${signal} ${pid}`); };
  return { exec, killProcess };
}

/** Every runner a test made, stopped after it: each spawn adds a process 'exit' hook until stop() removes it. */
const made: WdaRunner[] = [];

/** A runner on port 8100 over the fakes; every seam may be swapped. */
function runnerWith(o: { fetchFn: FetchFn; spawnFn?: ReturnType<typeof fakeSpawn>['fn']; exec?: ExecFn; killProcess?: (pid: number, signal: NodeJS.Signals) => void; readyTimeoutMs?: number }) {
  return track(new WdaRunner({
    udid: 'AAAA-1111', port: 8100, logPath: LOG,
    exec: o.exec ?? fakeExec().fn, fetchFn: o.fetchFn, spawnFn: o.spawnFn ?? fakeSpawn().fn,
    killProcess: o.killProcess ?? (() => undefined),
    readyTimeoutMs: o.readyTimeoutMs ?? 5_000, pollIntervalMs: 100,
  }));
}

function track(runner: WdaRunner): WdaRunner {
  made.push(runner);
  return runner;
}

const go = (): void => undefined;

beforeEach(() => {
  resetSleeps();
  useVirtualTime();
});
afterEach(() => {
  for (const runner of made.splice(0)) runner.stop();
  vi.useRealTimers();
});

describe('WdaRunner.look — one GET /status, classified; a stranger answering disowns the port there', () => {
  it.each<[string, Reply | (() => ReturnType<FetchFn>), string]>([
    ['a refused connection', 'refused', 'refused'],
    ['a WebDriverAgent', { status: 200, body: WDA_STATUS }, 'wda'],
    ['another bundle id', { status: 200, body: IMPOSTER_STATUS }, 'stranger'],
    ['an HTTP error', { status: 503 }, 'stranger'],
    ['a timeout', 'timeout', 'held'],
    ['a reset', 'reset', 'held'],
    ['a 200 whose body was cut short', () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new TypeError('terminated')) }), 'held'],
    ['a 200 whose whole body is not JSON', () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError('Unexpected token')) }), 'stranger'],
  ])('%s reads as %s', async (_what, reply, kind) => {
    const fetchFn: FetchFn = typeof reply === 'function' ? reply : fakeFetch(() => reply).fn;
    const look = await runnerWith({ fetchFn }).look(1_000);
    expect(look.kind).toBe(kind);
  });

  it('a stranger names what answered: its bundle id, or its HTTP status', async () => {
    expect(await runnerWith({ fetchFn: fakeFetch(() => ({ status: 200, body: IMPOSTER_STATUS })).fn }).look(1_000))
      .toEqual({ kind: 'stranger', what: 'productBundleIdentifier="com.example.something-else"' });
    expect(await runnerWith({ fetchFn: fakeFetch(() => ({ status: 404 })).fn }).look(1_000)).toEqual({ kind: 'stranger', what: 'HTTP 404' });
  });

  it('asks http://127.0.0.1:<port>/status, nothing else', async () => {
    const fetcher = fakeFetch(() => 'refused');
    await runnerWith({ fetchFn: fetcher.fn }).look(1_000);
    expect(fetcher.urls).toEqual(['http://127.0.0.1:8100/status']);
  });
});

describe('WdaRunner.claimFree — resolves only on a refused port, never drains', () => {
  it('a refused port is free: it resolves, and the state is untouched', async () => {
    const runner = runnerWith({ fetchFn: fakeFetch(() => 'refused').fn });
    await expect(runner.claimFree()).resolves.toBeUndefined();
    expect(runner.state.kind).toBe('none');
    expect(runner.claim()).toBe('none');
  });

  it('a WebDriverAgent answering is not ours: refused, with today\'s words', async () => {
    const runner = runnerWith({ fetchFn: fakeFetch(() => ({ status: 200, body: WDA_STATUS })).fn });
    const err = await runner.claimFree().then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/^A WebDriverAgent answers \/status on port 8100, but this session did not start it \(udid AAAA-1111\)/);
    expect(err?.message).toContain('`pkill -f WebDriverAgentRunner`');
  });

  it('something that is not WebDriverAgent is a stranger: refused naming what answered', async () => {
    const runner = runnerWith({ fetchFn: fakeFetch(() => ({ status: 200, body: IMPOSTER_STATUS })).fn });
    await expect(runner.claimFree()).rejects.toThrow(
      'Port 8100 answers /status but is not WebDriverAgent (productBundleIdentifier="com.example.something-else"). ' +
        'WDA ports are allocated per UDID starting at 8100 (8100 for AAAA-1111); free the port.',
    );
  });

  it('a listener that does not answer in time is held: refused as one that does not answer, naming the other session', async () => {
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [4242], events);
    const runner = runnerWith({ fetchFn: fakeFetch(() => 'timeout').fn, exec, killProcess });
    const err = await runner.claimFree().then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/^Port 8100 is held by a listener that does not answer \/status \(udid AAAA-1111\)/);
    expect(err?.message).toContain('close the other averi session');
    expect(events).toEqual([]);
  });
});

/**
 * A runner whose port answers as `port()` says once something was spawned (refused before), with the lsof/kill event
 * log, the spawner and the fetcher in hand.
 */
function scripted(port: () => Reply, o: { listeners?: () => number[]; readyTimeoutMs?: number } = {}) {
  const spawner = fakeSpawn();
  const events: string[] = [];
  const { exec, killProcess } = seams(o.listeners ?? (() => [66260]), events);
  const fetcher = fakeFetch((): Reply => (spawner.spawns.length === 0 ? 'refused' : port()));
  const runner = runnerWith({ fetchFn: fetcher.fn, spawnFn: spawner.fn, exec, killProcess, ...(o.readyTimeoutMs !== undefined && { readyTimeoutMs: o.readyTimeoutMs }) });
  return { runner, spawner, events, fetcher };
}

const ANSWERS: Reply = { status: 200, body: WDA_STATUS };
const STRANGER: Reply = { status: 200, body: IMPOSTER_STATUS };

/** A runner up on its first spawn; `port` then answers as the test sets it. */
async function upRunner(o: { listeners?: () => number[] } = {}) {
  let reply: Reply = ANSWERS;
  const t = scripted(() => reply, o);
  const spawn = await t.runner.spawnOntoFreePort('x.xctestrun', undefined, go);
  await t.runner.awaitReady(spawn, go);
  return { ...t, spawn, set: (r: Reply) => { reply = r; } };
}

describe('WdaRunner.spawnOntoFreePort and awaitReady — one xcodebuild of ours, up under a start number', () => {
  it('claims the port, passes the checkpoint, spawns xcodebuild onto the port: spawned, the port claimed, not up yet', async () => {
    const { runner, spawner } = scripted(() => 'refused');
    const spawn = await runner.spawnOntoFreePort('/dd/x.xctestrun', { DEVELOPER_DIR: '/X.app' }, go);
    expect(spawner.spawns).toHaveLength(1);
    expect(spawner.spawns[0].args).toEqual(['test-without-building', '-xctestrun', '/dd/x.xctestrun', '-destination', 'id=AAAA-1111']);
    expect(spawner.spawns[0].env.TEST_RUNNER_USE_PORT).toBe('8100');
    expect(spawner.spawns[0].env.DEVELOPER_DIR).toBe('/X.app');
    expect(runner.state).toEqual({ kind: 'spawned', spawn });
    expect(runner.claim()).toBe('spawned');
    expect(runner.upGeneration()).toBeUndefined();
    runner.stop();
  });

  it('the checkpoint runs after the claim\'s look, and one that throws spawns nothing', async () => {
    const { runner, spawner, fetcher } = scripted(() => 'refused');
    const looksAtCheckpoint: number[] = [];
    const checkpoint = (): void => {
      looksAtCheckpoint.push(fetcher.urls.length);
      throw new Error('stopped');
    };
    await expect(runner.spawnOntoFreePort('x.xctestrun', undefined, checkpoint)).rejects.toThrow('stopped');
    expect(looksAtCheckpoint).toEqual([1]);
    expect(spawner.spawns).toEqual([]);
    expect(runner.state.kind).toBe('none');
  });

  it('a stop during the pre-spawn claim look spawns nothing', async () => {
    const spawner = fakeSpawn();
    let stopped = false;
    const runner = runnerWith({ fetchFn: fakeFetch(() => { stopped = true; return 'refused'; }).fn, spawnFn: spawner.fn });
    await expect(runner.spawnOntoFreePort('x', undefined, () => { if (stopped) throw new Error('stopped'); })).rejects.toThrow('stopped');
    expect(spawner.spawns).toEqual([]);
  });

  it('a spawn that throws while one of ours is up leaves that one killed and a drain owed, never up', async () => {
    const spawner = fakeSpawn();
    let fail = false;
    const spawnFn: SpawnFn = (...args) => {
      if (fail) throw new Error('spawn EAGAIN');
      return spawner.fn(...args);
    };
    let reply: Reply = 'refused';
    const runner = runnerWith({ fetchFn: fakeFetch(() => reply).fn, spawnFn });
    const first = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    reply = ANSWERS;
    await runner.awaitReady(first, go);
    reply = 'refused'; // the runner died in the simulator; xcodebuild lives, the port refuses
    fail = true;
    await expect(runner.spawnOntoFreePort('x.xctestrun', undefined, go)).rejects.toThrow('spawn EAGAIN');
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(runner.upGeneration()).toBeUndefined();
    expect(runner.state.kind).toBe('exited');
    expect(runner.claim()).toBe('spawned');
  });

  it('a WebDriverAgent answering /status is up, under start number 1; a later start under 2', async () => {
    const { runner, spawn, set } = await upRunner({ listeners: () => [] });
    expect(runner.state).toEqual({ kind: 'up', spawn, gen: 1 });
    expect(runner.upGeneration()).toBe(1);
    expect(runner.claim()).toBe('spawned');
    runner.stop();
    expect(runner.upGeneration()).toBeUndefined();
    set('refused');
    await runner.drain();
    const again = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    set(ANSWERS);
    await runner.awaitReady(again, go);
    expect(runner.upGeneration()).toBe(2);
    runner.stop();
  });

  // ADR 0046's A90 amendment named this kill unreachable from WdaServer: its up fast path never lets a start begin
  // while one of ours is up. The runner's surface reaches it: a runner that died in the simulator while xcodebuild
  // lives on refuses the port, so the claim passes.
  it('a spawn while one of ours is up kills that xcodebuild first: one child of ours at a time', async () => {
    const { runner, spawner, set } = await upRunner();
    set('refused'); // the runner died in the simulator; xcodebuild lives, the port refuses
    const second = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(runner.state).toEqual({ kind: 'spawned', spawn: second });
    expect(spawner.spawns).toHaveLength(2);
    spawner.children[0].exit.forEach((l) => l()); // the killed one's late exit moves nothing
    spawner.children[0].error.forEach((l) => l(new Error('late')));
    expect(runner.state).toEqual({ kind: 'spawned', spawn: second });
    runner.stop();
  });

  it('a stop during the ready look that a WebDriverAgent answers is not up: the wait fails, and the stop\'s drain stays owed', async () => {
    const spawner = fakeSpawn();
    let runner: WdaRunner | undefined;
    const fetcher = fakeFetch((): Reply => {
      if (spawner.spawns.length === 0) return 'refused';
      runner!.stop();
      return ANSWERS;
    });
    runner = runnerWith({ fetchFn: fetcher.fn, spawnFn: spawner.fn });
    const spawn = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    await expect(runner.awaitReady(spawn, go)).rejects.toThrow(/^WDA's start on port 8100 was given up before it answered \/status/);
    expect(runner.upGeneration()).toBeUndefined();
    expect(runner.state.kind).toBe('exited');
  });

  it('a start stopped during its ready look spends no number: the next start to come up is number 1', async () => {
    const spawner = fakeSpawn();
    let runner: WdaRunner | undefined;
    let stopOnce = true;
    const fetcher = fakeFetch((): Reply => {
      if (runner!.state.kind !== 'spawned') return 'refused';
      if (stopOnce) { stopOnce = false; runner!.stop(); }
      return ANSWERS;
    });
    runner = runnerWith({ fetchFn: fetcher.fn, spawnFn: spawner.fn });
    const stopped = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    await expect(runner.awaitReady(stopped, go)).rejects.toThrow(/was given up before it answered \/status/);
    await runner.drain();
    const next = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    await runner.awaitReady(next, go);
    expect(runner.upGeneration()).toBe(1);
  });

  it('the ready timeout fails naming the port, the bound, the log and the first build', async () => {
    const { runner } = scripted(() => 'refused', { readyTimeoutMs: 1_000, listeners: () => [] });
    const spawn = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    const err = await runner.awaitReady(spawn, go).then(() => undefined, (e: Error) => e);
    expect(err?.message).toBe(
      `WDA did not answer /status on port 8100 within 1 s — xcodebuild log: ${LOG}. First install on a fresh simulator is slow. ` +
        'Note: the first WDA build per Xcode version takes minutes (cached in DerivedData afterwards).',
    );
  });
});

describe('WdaRunner — a stranger\'s look disowns the port, whoever looked', () => {
  // ADR 0046's A173 amendment: our xcodebuild is killed at that look, so nothing of ours reads as up while a stranger
  // answers on the port.
  it('while ours is up: our xcodebuild is killed at the look — none, no start number, and no drain may kill the stranger', async () => {
    const { runner, spawner, events, fetcher, set } = await upRunner();
    set(STRANGER);
    expect((await runner.look(1_000)).kind).toBe('stranger');
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(runner.state).toEqual({ kind: 'none' });
    expect(runner.upGeneration()).toBeUndefined();
    expect(runner.claim()).toBe('none');
    spawner.children[0].exit.forEach((l) => l()); // the killed xcodebuild's late exit moves and drains nothing
    expect(runner.state).toEqual({ kind: 'none' });
    const asked = fetcher.urls.length;
    runner.stop();
    await runner.drain();
    expect(fetcher.urls).toHaveLength(asked);
    expect(events).toEqual([]);
    expect(spawner.kills).toEqual(['SIGTERM']);
  });

  it('while ours is spawned: our xcodebuild is killed at the look, and its ready poll fails — it is never up', async () => {
    let reply: Reply = 'refused';
    const { runner, spawner, events, fetcher } = scripted(() => reply);
    const spawn = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    reply = STRANGER;
    await runner.look(1_000);
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(runner.state).toEqual({ kind: 'none' });
    reply = ANSWERS; // a WebDriverAgent answering later is not the spawn the look killed
    const asked = fetcher.urls.length;
    await expect(runner.awaitReady(spawn, go)).rejects.toThrow(
      `WDA's start on port 8100 was given up before it answered /status: its xcodebuild was killed (a server that is ` +
        `not WebDriverAgent answered on the port, or the start was stopped or ` +
        `replaced) — xcodebuild log: ${LOG}`,
    );
    expect(fetcher.urls).toHaveLength(asked); // the poll sent the port no look
    expect(runner.state).toEqual({ kind: 'none' });
    expect(runner.upGeneration()).toBeUndefined();
    expect(events).toEqual([]);
  });

  it('after stop() (a drain owed): the claim goes, and the drain lists and kills nothing', async () => {
    const { runner, events, fetcher, set } = await upRunner();
    runner.stop();
    expect(runner.state.kind).toBe('exited');
    expect(runner.claim()).toBe('spawned');
    set(STRANGER);
    await runner.look(1_000);
    expect(runner.state.kind).toBe('none');
    const asked = fetcher.urls.length;
    await runner.drain();
    expect(fetcher.urls).toHaveLength(asked);
    expect(events).toEqual([]);
  });

  it('a drain that meets a stranger ends drained, unkilled — no lsof', async () => {
    const { runner, events, set } = await upRunner();
    runner.stop();
    set(STRANGER);
    await runner.drain();
    expect(runner.state.kind).toBe('drained');
    expect(events).toEqual([]);
  });

  it('after a drain that left the port held (stayed): the claim goes, and a held port is then refused as not answering', async () => {
    const { runner, set } = await upRunner({ listeners: () => [] });
    set('timeout');
    runner.stop();
    await runner.drain();
    expect(runner.state.kind).toBe('stayed');
    expect(runner.claim()).toBe('stayed');
    set(STRANGER);
    await runner.look(1_000);
    expect(runner.state.kind).toBe('none');
    set('timeout');
    await expect(runner.claimFree()).rejects.toThrow(/^Port 8100 is held by a listener that does not answer/);
  });
});

describe('WdaRunner — a spawn\'s own events move the state only while the state holds it', () => {
  it('xcodebuild quitting while up enters the drain in the same tick: a start waits for it, and it kills the wedged listener', async () => {
    const { runner, spawner, spawn, events, set } = await upRunner();
    set('timeout'); // its runner stays on the port, wedged
    spawner.children[0].exit.forEach((l) => l());
    const s = runner.state;
    expect(s.kind).toBe('draining');
    expect(s.kind === 'draining' && s.from).toBe(spawn);
    expect(runner.upGeneration()).toBeUndefined();
    expect(runner.claim()).toBe('none');
    await runner.whenDrained();
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);
    expect(spawner.kills).toEqual([]); // it had exited: no signal to a reaped pid
  });

  it('xcodebuild quitting while the port is a stranger\'s goes to none: nothing probed, listed or killed', async () => {
    const { runner, spawner, events, fetcher, set } = await upRunner();
    set(STRANGER);
    await runner.look(1_000);
    const asked = fetcher.urls.length;
    spawner.children[0].exit.forEach((l) => l());
    expect(runner.state.kind).toBe('none');
    await runner.whenDrained();
    expect(fetcher.urls).toHaveLength(asked);
    expect(events).toEqual([]);
  });

  // ADR 0046's A154 amendment: the claim of a spawn that never started goes at its 'error' event, not at the ready
  // poll's next pass, so a shutdown in between drains nothing — not even the one look at a refused port it sent before.
  it('a spawn that never started (ENOENT) gives up the claim at its error event: a drain then sends nothing', async () => {
    const { runner, spawner, fetcher } = scripted(() => 'refused');
    await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    spawner.children[0].error.forEach((l) => l(new Error('spawn xcodebuild ENOENT')));
    expect(runner.state.kind).toBe('none');
    expect(runner.claim()).toBe('none');
    const asked = fetcher.urls.length;
    runner.stop();
    await runner.drain();
    expect(fetcher.urls).toHaveLength(asked);
    expect(spawner.kills).toEqual([]);
  });

  it('an error event of ours once up (the defensive arm: unreached) leaves a drain owed: exited, the claim kept', async () => {
    const { runner, spawner } = await upRunner();
    spawner.children[0].error.forEach((l) => l(new Error('EPIPE')));
    expect(runner.state.kind).toBe('exited');
    expect(runner.claim()).toBe('spawned');
    expect(runner.upGeneration()).toBeUndefined();
  });
});

describe('WdaRunner.awaitReady — a failure drains only a spawn the state still holds', () => {
  it('a timeout kills its xcodebuild and drains the port before it rejects: stayed when the listener does not go', async () => {
    const { runner, spawner, events } = scripted(() => 'timeout', { readyTimeoutMs: 1_000 });
    const spawn = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    const order: string[] = [];
    await runner.awaitReady(spawn, go).catch(() => order.push(`rejected after ${events.join(',')}`));
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(order).toEqual(['rejected after lsof,SIGKILL 66260']);
    expect(runner.state.kind).toBe('stayed');
  });

  it('an xcodebuild that quits mid-poll: the failure waits for its exit\'s drain, then rejects naming the exit', async () => {
    let exited = false;
    const t = scripted(() => {
      if (!exited) {
        exited = true;
        t.spawner.children[0].exit.forEach((l) => l());
      }
      return 'timeout';
    });
    const spawn = await t.runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    const order: string[] = [];
    await t.runner.awaitReady(spawn, go).catch((e: Error) => order.push(`${e.message.split(' — ')[0]} after ${t.events.join(',')}`));
    expect(order).toEqual(['xcodebuild test-without-building exited before WDA answered /status after lsof,SIGKILL 66260']);
    expect(t.spawner.kills).toEqual([]);
  });

  it('a stopped start (its checkpoint throws) drains nothing: stop\'s caller drains', async () => {
    let stopped = false;
    const t = scripted(() => {
      if (!stopped) { stopped = true; t.runner.stop(); }
      return 'timeout';
    });
    const spawn = await t.runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    await expect(t.runner.awaitReady(spawn, () => { if (stopped) throw new Error('was stopped during startup'); })).rejects.toThrow('was stopped during startup');
    expect(t.runner.state.kind).toBe('exited');
    expect(t.events).toEqual([]);
  });

  it('a stranger mid-poll: refused, its xcodebuild killed, the port never drained', async () => {
    const { runner, spawner, events, fetcher } = scripted(() => STRANGER);
    const spawn = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    await expect(runner.awaitReady(spawn, go)).rejects.toThrow(/^Port 8100 answers \/status but is not WebDriverAgent/);
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(runner.state.kind).toBe('none');
    const asked = fetcher.urls.length;
    await runner.drain();
    expect(fetcher.urls).toHaveLength(asked);
    expect(events).toEqual([]);
  });

  it('a spawn that never started fails naming its error, and drains nothing', async () => {
    const spawner = fakeSpawn({ spawnError: new Error('spawn xcodebuild ENOENT') });
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [66260], events);
    const runner = runnerWith({ fetchFn: fakeFetch((): Reply => (spawner.spawns.length === 0 ? 'refused' : 'timeout')).fn, spawnFn: spawner.fn, exec, killProcess });
    const spawn = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    await expect(runner.awaitReady(spawn, go)).rejects.toThrow(`xcodebuild test-without-building failed to start: spawn xcodebuild ENOENT — xcodebuild log: ${LOG}`);
    await runner.drain();
    expect(events).toEqual([]);
    expect(spawner.kills).toEqual([]);
  });
});

describe('WdaRunner.stop, drain and whenDrained', () => {
  it('stop() kills our xcodebuild and leaves a drain owed; the drain waits out the teardown, kills the listener and ends drained once the port refuses', async () => {
    let gone = false;
    const t = await upRunner({ listeners: () => (gone ? [] : [66260]) });
    t.set('timeout');
    t.runner.stop();
    expect(t.spawner.kills).toEqual(['SIGTERM']);
    expect(t.runner.state.kind).toBe('exited');
    const drained = t.runner.drain();
    expect(t.runner.state.kind).toBe('draining');
    await drained;
    expect(t.events).toEqual(['lsof', 'SIGKILL 66260']);
    gone = true;
    expect(t.runner.state.kind).toBe('stayed');
  });

  it('a drain whose port refuses after the teardown ends drained: no lsof, the claim gone', async () => {
    const { runner, events, set } = await upRunner();
    runner.stop();
    set('refused');
    await runner.drain();
    expect(runner.state.kind).toBe('drained');
    expect(runner.claim()).toBe('none');
    expect(events).toEqual([]);
  });

  it('whenDrained never starts a drain: from exited it resolves with no look', async () => {
    const { runner, fetcher } = await upRunner();
    runner.stop();
    const asked = fetcher.urls.length;
    await runner.whenDrained();
    expect(fetcher.urls).toHaveLength(asked);
    expect(runner.state.kind).toBe('exited');
  });

  it('a drain with nothing of ours on the port sends nothing', async () => {
    const fetcher = fakeFetch(() => 'refused');
    const runner = runnerWith({ fetchFn: fetcher.fn });
    await runner.drain();
    expect(fetcher.urls).toEqual([]);
    expect(runner.state.kind).toBe('none');
  });

  it('two drains at once share one: one lsof, one SIGKILL', async () => {
    const { runner, events, set } = await upRunner();
    set('timeout');
    runner.stop();
    const first = runner.drain();
    expect(runner.drain()).toBe(first);
    await first;
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);
  });

  it('a port our drain could not free is refused as ours, never another session\'s', async () => {
    const { runner, set } = await upRunner();
    set('timeout');
    runner.stop();
    await runner.drain();
    expect(runner.state.kind).toBe('stayed');
    const err = await runner.claimFree().then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/^Port 8100 is still held by this session's WebDriverAgent \(udid AAAA-1111\): averi stopped it/);
    expect(err?.message).toContain(LOG);
    expect(err?.message).not.toContain('another averi session');
  });

  // WdaServer never spawns during a drain (its start waits for it); the runner's own surface can, and the drain's end
  // must not then overwrite the new spawn's state.
  it('a drain\'s end moves only the state it began: a spawn made while it ran stays spawned', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let reply: Reply = 'refused';
    const listed: string[] = [];
    // The lsof waits on the gate, then finds nothing listening (exit 1): the drain is held mid-way.
    const exec: ExecFn = async (cmd) => {
      if (cmd === 'lsof') { listed.push('lsof'); await gate; }
      throw new ExecError({ command: cmd, exitCode: 1, stderr: '' });
    };
    const runner = runnerWith({ fetchFn: fakeFetch(() => reply).fn, exec });
    const first = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    reply = ANSWERS;
    await runner.awaitReady(first, go);
    reply = 'timeout';
    runner.stop();
    const drained = runner.drain();
    while (listed.length === 0) await new Promise((r) => setTimeout(r, 0));
    reply = 'refused';
    const next = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    release();
    await drained;
    expect(runner.state).toEqual({ kind: 'spawned', spawn: next });
    runner.stop();
  });

  it('a drain from a spawn still held kills it first', async () => {
    const { runner, spawner, set } = await upRunner({ listeners: () => [] });
    set('refused');
    await runner.drain();
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(runner.state.kind).toBe('drained');
  });

  it('one process exit hook per runner, added at its first spawn and removed by stop()', async () => {
    const before = process.listenerCount('exit');
    const { runner, set } = await upRunner({ listeners: () => [] });
    expect(process.listenerCount('exit')).toBe(before + 1);
    set('refused');
    runner.stop();
    await runner.drain();
    expect(process.listenerCount('exit')).toBe(before);
    const again = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    expect(process.listenerCount('exit')).toBe(before + 1);
    expect(again.ended).toBe('killed');
    runner.stop();
    expect(process.listenerCount('exit')).toBe(before);
  });

  it('the process exit hook kills our xcodebuild: SIGTERM, and a drain owed', async () => {
    const { runner, spawner } = await upRunner({ listeners: () => [] });
    const hook = process.listeners('exit').at(-1) as () => void;
    hook();
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(runner.state.kind).toBe('exited');
  });

  // Nothing awaits the drain an exit begins, so a rejection there would be unhandled and end the MCP server.
  it('the drain an exit begins never surfaces as an unhandled rejection, even when it fails', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const spawner = fakeSpawn();
      let broken = false;
      const fetchFn: FetchFn = async () => {
        if (spawner.spawns.length === 0) throw new Error('ECONNREFUSED');
        // A fetch that resolves to no response at all: the look itself throws.
        if (broken) return undefined as unknown as Awaited<ReturnType<FetchFn>>;
        return { ok: true, status: 200, json: async () => WDA_STATUS };
      };
      const runner = runnerWith({ fetchFn, spawnFn: spawner.fn });
      const spawn = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
      await runner.awaitReady(spawn, go);
      broken = true;
      spawner.children[0].exit.forEach((l) => l());
      // Waited on through the state alone: a handler on the drain's promise here would handle its rejection itself.
      while (runner.state.kind === 'draining') await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      expect(runner.state.kind).toBe('drained');
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

// The group kill reaches xcodebuild, not the WebDriverAgentRunner under launchd_sim (measured 2026-09-18): a drain
// waits for the PORT to go quiet and, failing that, kills the listener on our port itself.
describe('WdaRunner.drain — the listener our teardown did not take, SIGKILLed by port', () => {
  /**
   * A runner up and then stopped, its port answering `port` from then on; its lsof lists `listed` (exit 1 when empty)
   * or throws it, each lsof recorded with the elapsed clock's reading.
   */
  async function stoppedWith(port: Reply, listed: number[] | Error) {
    const events: string[] = [];
    const lsof: { line: string; at: number; timeoutMs?: number }[] = [];
    const spawner = fakeSpawn();
    let reply: Reply = ANSWERS;
    const fetcher = fakeFetch((): Reply => (spawner.spawns.length === 0 ? 'refused' : reply));
    const exec: ExecFn = async (cmd, args, opts) => {
      if (cmd !== 'lsof') return { stdout: Buffer.alloc(0), stderr: '' };
      lsof.push({ line: [cmd, ...args].join(' '), at: performance.now(), ...(opts?.timeoutMs !== undefined && { timeoutMs: opts.timeoutMs }) });
      if (listed instanceof Error) throw listed;
      if (listed.length === 0) throw new ExecError({ command: 'lsof', exitCode: 1, stderr: 'Command failed: lsof\n' });
      return { stdout: Buffer.from(listed.map((p) => `${p}\n`).join('')), stderr: '' };
    };
    const runner = runnerWith({ fetchFn: fetcher.fn, spawnFn: spawner.fn, exec, killProcess: (pid, signal) => { events.push(`${signal} ${pid}`); } });
    const spawn = await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    await runner.awaitReady(spawn, go);
    reply = port;
    runner.stop();
    return { runner, events, lsof };
  }

  it('a listener that keeps answering past the teardown\'s chance: one lsof of our port\'s listeners, each pid it lists SIGKILLed', async () => {
    const { runner, events, lsof } = await stoppedWith(ANSWERS, [66260, 66261]);
    await runner.drain();
    expect(lsof.map(({ line, timeoutMs }) => ({ line, timeoutMs }))).toEqual([{ line: 'lsof -t -n -P -sTCP:LISTEN -i tcp:8100', timeoutMs: 300 }]);
    expect(events).toEqual(['SIGKILL 66260', 'SIGKILL 66261']);
  });

  it('never SIGKILLs its own process, even when lsof lists it (the client end of our own probes)', async () => {
    const { runner, events } = await stoppedWith(ANSWERS, [process.pid, 66260]);
    await runner.drain();
    expect(events).toEqual(['SIGKILL 66260']);
  });

  it('a WEDGED listener (its look times out) is not quiet: waited out 500 ms, then killed, the whole drain under 1.2 s', async () => {
    const { runner, events, lsof } = await stoppedWith('timeout', [66260]);
    const t0 = performance.now();
    await runner.drain();
    expect(events).toEqual(['SIGKILL 66260']);
    expect(lsof[0].at - t0).toBeGreaterThanOrEqual(500);
    expect(performance.now() - t0).toBeLessThan(1_200);
  });

  it('a listener that went between the last look and lsof (lsof exits 1) is no error: nothing killed, nothing said', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { runner, events, lsof } = await stoppedWith(ANSWERS, []);
    await expect(runner.drain()).resolves.toBeUndefined();
    expect(lsof).toHaveLength(1);
    expect(events).toEqual([]);
    expect(said).not.toHaveBeenCalled();
    said.mockRestore();
  });

  it.each([
    ['timed out', new ExecError({ command: 'lsof', exitCode: 1, stderr: '', timedOut: true })],
    ['exited 2', new ExecError({ command: 'lsof', exitCode: 2, stderr: 'lsof: bad option' })],
    ['could not run', new Error('spawn lsof ENOENT')],
  ])('an lsof that %s cannot clear the port: nothing killed, one stderr line naming the port and the cure', async (_what, failure) => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { runner, events } = await stoppedWith(ANSWERS, failure);
    await expect(runner.drain()).resolves.toBeUndefined();
    expect(events).toEqual([]);
    expect(said.mock.calls).toEqual([[expect.stringMatching(/^averi: could not list the listener on port 8100 \(.+\) — a WebDriverAgent may be left behind; `pkill -f WebDriverAgentRunner` before the next iOS call$/)]]);
    said.mockRestore();
  });
});

describe('WdaRunner.drain — real lsof (integration)', () => {
  // No fake can see what lsof lists: averi SIGKILLing itself was invisible
  // to every faked-exec test. Real lsof, a child process that listens, and a
  // connection from THIS process as the client end.
  const hasLsof = (() => {
    try {
      execFileSync('which', ['lsof'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  // Real timers: the probes' timeouts and lsof run on the wall clock. The recorded sleep only yields, so the drain's
  // 600 ms of teardown chance is spent in the probes' real 150 ms timeouts against the mute listener.
  beforeEach(() => {
    vi.useRealTimers();
  });

  /** A port nothing listens on now: bound by this process and let go. */
  async function freePort(): Promise<number> {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((r) => probe.close(() => r()));
    return port;
  }

  it.skipIf(!hasLsof)('kills only the LISTENER on the port — never the client end, never this process', async () => {
    const port = await freePort();
    let listener: ChildProcess | undefined;
    // The spawn stands in for xcodebuild: it starts, as a side effect, the runner that listens on the port — a plain
    // node, not vitest's (the worker's NODE_OPTIONS carry loaders the one-liner must not inherit). The child it hands
    // back only records its kill: xcodebuild goes and the runner stays, as on a device.
    const spawnFn: SpawnFn = () => {
      listener = spawn(
        process.execPath,
        ['-e', `const s=require('net').createServer(c=>{}).listen(${port},'127.0.0.1',()=>{process.stdout.write('ready\\n')});setInterval(()=>{},1000)`],
        { env: { ...process.env, NODE_OPTIONS: '' }, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      return { pid: undefined, kill: () => true, once: () => undefined, unref: () => undefined };
    };
    const killed: number[] = [];
    // REAL exec (the real lsof) and REAL fetch (a real refusal, then a real timeout against the mute listener) — only
    // the spawn and killProcess are seams.
    const runner = track(new WdaRunner({
      udid: 'REAL-LSOF', port, logPath: LOG, exec: realExec, fetchFn: (url, init) => fetch(url, init), spawnFn,
      killProcess: (pid) => { killed.push(pid); }, readyTimeoutMs: 1_000, pollIntervalMs: 100,
    }));
    await runner.spawnOntoFreePort('x.xctestrun', undefined, go);
    try {
      const child = listener!;
      let stderr = '';
      child.stderr!.on('data', (d) => { stderr += String(d); });
      await new Promise<void>((resolve, reject) => {
        child.stdout!.once('data', () => resolve());
        child.once('error', reject);
        child.once('exit', (code) => reject(new Error(`listener exited ${code} before it listened: ${stderr}`)));
        setTimeout(() => reject(new Error(`listener did not listen: ${stderr}`)), 5_000);
      });
      // Two client ends of the same port: THIS process (like our own /status
      // probes) and a SEPARATE process — the second is what proves the LISTEN
      // filter on its own, since the self-pid belt would hide the first.
      const client = createConnection({ port, host: '127.0.0.1' });
      await new Promise<void>((r) => client.once('connect', () => r()));
      const otherClient = spawn(
        process.execPath,
        ['-e', `require('net').createConnection({port:${port},host:'127.0.0.1'},()=>{process.stdout.write('c\\n')});setInterval(()=>{},1000)`],
        { env: { ...process.env, NODE_OPTIONS: '' }, stdio: ['ignore', 'pipe', 'ignore'] },
      );
      try {
        await new Promise<void>((resolve, reject) => {
          otherClient.stdout.once('data', () => resolve());
          setTimeout(() => reject(new Error('other client did not connect')), 5_000);
        });
        // Through stop() and drain(), as wda.ts#WdaServer.shutdown drains: the bare listener accepts and never
        // replies, so the REAL fetch times out → the look reads 'held' → the loop waits its 600 ms → the real lsof →
        // killProcess. One test, two proofs: a genuinely wedged socket is escalated, and only the listener is targeted.
        runner.stop();
        const t0 = Date.now();
        await runner.drain();
        const took = Date.now() - t0;
        expect(took).toBeGreaterThanOrEqual(500); // it waited for the teardown's chance (wedged, not refused)
        expect(took).toBeLessThan(1_400); // and stayed inside the lifecycle budget
        expect(killed).toEqual([child.pid]);
        expect(killed).not.toContain(process.pid);
        expect(killed).not.toContain(otherClient.pid);
      } finally {
        otherClient.kill('SIGKILL');
        client.destroy();
      }
    } finally {
      listener?.kill('SIGKILL');
    }
  }, 15_000);
});
