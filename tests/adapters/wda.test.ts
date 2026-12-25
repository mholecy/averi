import { describe, expect, it, vi } from 'vitest';
import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  resetWdaPortAllocatorForTests,
  WdaServer,
  wdaPortFor,
  wdaProjectPath,
  keysTimeoutMs,
  type FetchFn,
} from '../../src/adapters/wda.js';
import { ExecError, type ExecFn } from '../../src/adapters/exec.js';
import { fakeExec, fakeFetch, fakeSessionId, fakeSpawn, IMPOSTER_STATUS, opensSession, SESSION_OPENED, tempDerivedData, WDA_STATUS, type FakeRequest } from '../helpers/fake-wda.js';

/** A /source answer as a handler gives it: WDA's envelope, its `sessionId: null` stamped with the active session (fakeFetch). */
const APP = { value: { type: 'Application' }, sessionId: null };
/** APP as source() returns it, read on the `n`-th session made. */
const readOn = (n: number) => ({ value: { type: 'Application' }, sessionId: fakeSessionId(n) });

describe('wdaPortFor / port selection', () => {
  it('allocates sequential ports from 8100 — first UDID 8100, second 8101', () => {
    resetWdaPortAllocatorForTests();
    expect(wdaPortFor('AAAA-1111')).toBe(8100);
    expect(wdaPortFor('BBBB-2222')).toBe(8101);
    expect(wdaPortFor('CCCC-3333')).toBe(8102);
  });

  it('same UDID always gets the same port back', () => {
    resetWdaPortAllocatorForTests();
    expect(wdaPortFor('AAAA-1111')).toBe(wdaPortFor('AAAA-1111'));
    expect(new WdaServer({ udid: 'AAAA-1111' }).port).toBe(wdaPortFor('AAAA-1111'));
  });

  it('distinct UDIDs can NEVER share a port (the old hash collided ~1% per pair)', () => {
    resetWdaPortAllocatorForTests();
    const ports = Array.from({ length: 150 }, (_, i) => wdaPortFor(`UDID-${i}`));
    expect(new Set(ports).size).toBe(150);
  });

  it('an explicit port wins over the allocator', () => {
    expect(new WdaServer({ udid: 'AAAA-1111', port: 9100 }).port).toBe(9100);
  });
});

describe('wdaProjectPath', () => {
  it('resolves the installed appium-webdriveragent project', () => {
    expect(wdaProjectPath()).toContain('WebDriverAgent.xcodeproj');
  });

  it('a missing package is its own error naming it as averi\'s optional dependency, not a build failure', () => {
    const failingResolve = () => {
      throw new Error("Cannot find module 'appium-webdriveragent/package.json'");
    };
    // The advice reinstalls averi with optional dependencies — never `npm i -D`
    // in the app repo, which an npx or global averi does not resolve from.
    expect(() => wdaProjectPath(failingResolve)).toThrow(
      /^WebDriverAgent requires the appium-webdriveragent package, an optional dependency of averi /,
    );
    expect(() => wdaProjectPath(failingResolve)).toThrow(/reinstall averi without --omit=optional/);
    expect(() => wdaProjectPath(failingResolve)).toThrow('clear its cache (`rm -rf ~/.npm/_npx`)');
    expect(() => wdaProjectPath(failingResolve)).not.toThrow(/npm i -D|devDependency/);
  });
});

describe('WdaServer.ensureRunning', () => {
  it('an answering WDA this session did NOT spawn is a loud error, never adopted', async () => {
    // /status carries no UDID — a stale WDA from a killed session (or another
    // device's server on this port) passes the bundle-id check. Adopting it
    // could deliver the wrong device's tree, so only OUR child counts.
    const spawner = fakeSpawn();
    const fetcher = fakeFetch(() => ({ status: 200, body: WDA_STATUS }));
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
    });
    const err = await server.ensureRunning().then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain('did not start it');
    expect(err?.message).toContain(String(server.port));
    expect(err?.message).toContain('AAAA-1111');
    // The way out names THIS simulator's reboot, from the one owner (simulator-reboot.ts, 2026-10-08).
    expect(err?.message).toContain(
      'Recover: `pkill -f WebDriverAgentRunner` or reboot the simulator ' +
        '(`xcrun simctl shutdown AAAA-1111 && xcrun simctl boot AAAA-1111`).',
    );
    expect(spawner.spawns).toHaveLength(0);
  });

  it('reuses OUR running server: one spawn, the second ensureRunning returns at once and asks nothing', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const fetcher = fakeFetch(() =>
      spawner.spawns.length === 0 ? 'refused' : { status: 200, body: WDA_STATUS },
    );
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });
    await server.ensureRunning();
    const asked = fetcher.urls.length;
    await server.ensureRunning();
    expect(spawner.spawns).toHaveLength(1);
    expect(fetcher.urls).toHaveLength(asked);
    server.stop();
  });

  // Measured 2026-09-18 (finportal): the WDA died overnight; `/source` failed with
  // "may have died mid-session" and `pkill -f WebDriverAgentRunner` + retry was
  // the manual cure. source() applies that cure once, on our own child.
  it('a DEAD server (nothing answers /status either): restart once (kill + respawn), then read again', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let sourceCalls = 0;
    let deadSince = -1; // the spawn count at which the server died; a newer spawn is alive again
    const fetcher = fakeFetch((url, req) => {
      const alive = spawner.spawns.length > 0 && spawner.spawns.length > deadSince;
      if (url.endsWith('/status')) return alive ? { status: 200, body: WDA_STATUS } : 'refused';
      if (opensSession(url, req)) return alive ? SESSION_OPENED : 'refused';
      sourceCalls++;
      if (sourceCalls === 1) {
        deadSince = spawner.spawns.length; // the process died: /source AND /status refuse from here on
        return 'refused';
      }
      return { status: 200, body: { value: { type: 'Application' }, sessionId: null } };
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });
    const body = await server.source();
    expect(body).toEqual({ value: { type: 'Application' }, sessionId: fakeSessionId(2) }); // the restart's own session
    expect(spawner.spawns).toHaveLength(2);
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(sourceCalls).toBe(2);
    server.stop();
  });

  it('a server that dies again after the one restart fails naming the restart, not a third spawn', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let deadSince = -1;
    const fetcher = fakeFetch((url, req) => {
      const alive = spawner.spawns.length > 0 && spawner.spawns.length > deadSince;
      if (url.endsWith('/status')) return alive ? { status: 200, body: WDA_STATUS } : 'refused';
      if (opensSession(url, req)) return alive ? SESSION_OPENED : 'refused';
      deadSince = spawner.spawns.length; // every /source kills it
      return 'refused';
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });
    await expect(server.source()).rejects.toThrow(/restarted once and still does not answer/);
    expect(spawner.spawns).toHaveLength(2);
    server.stop();
  });

  // A /source that times out on a deep tree is the documented WDA weakness — the
  // server is alive (answers /status). Killing it would lose the session and then
  // report "still does not answer", which is false.
  it('a /source TIMEOUT on a server that still answers /status is NOT a restart', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const fn: FetchFn = async (url, init) => {
      if (url.endsWith('/status')) {
        if (spawner.spawns.length === 0) throw new Error('ECONNREFUSED');
        return { ok: true, status: 200, json: async () => WDA_STATUS };
      }
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ value: {}, sessionId: 'S1' }) };
      throw new Error('TimeoutError: The operation was aborted due to timeout');
    };
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });
    await expect(server.source()).rejects.toThrow(/answered \/status but GET \/source did not complete.*deep tree/s);
    expect(spawner.spawns).toHaveLength(1);
    expect(spawner.kills).toEqual([]);
    server.stop();
  });

  it('single-flight: concurrent callers share one attempt (one spawn)', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const fetcher = fakeFetch(() =>
      spawner.spawns.length === 0 ? 'refused' : { status: 200, body: WDA_STATUS },
    );
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });
    await Promise.all([server.ensureRunning(), server.ensureRunning()]);
    expect(spawner.spawns).toHaveLength(1);
    server.stop();
  });

  it('fails loudly when a non-WDA server answers on the allocated port', async () => {
    const fetcher = fakeFetch(() => ({ status: 200, body: IMPOSTER_STATUS }));
    const server = new WdaServer({ udid: 'AAAA-1111', fetchFn: fetcher.fn, spawnFn: fakeSpawn().fn });
    const err = await server.ensureRunning().then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain('not WebDriverAgent');
    expect(err?.message).toContain(String(server.port));
    expect(err?.message).toContain('allocated per UDID');
    // No user-reachable path sets WDA's port (the registry passes no deps), so the advice names none.
    expect(err?.message).toMatch(/free the port\.$/);
  });

  it('skips the build when an xctestrun exists, and starts with TEST_RUNNER_USE_PORT', async () => {
    const { dd, xctestrun } = await tempDerivedData(true);

    const exec = fakeExec();
    const spawner = fakeSpawn();
    // Nothing listening until our child is spawned, then WDA answers.
    const fetcher = fakeFetch(() =>
      spawner.spawns.length === 0 ? 'refused' : { status: 200, body: WDA_STATUS },
    );
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: exec.fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });
    await server.ensureRunning();

    expect(exec.calls.filter((c) => c.startsWith('xcodebuild build-for-testing'))).toHaveLength(0);
    expect(spawner.spawns).toHaveLength(1);
    const spawn = spawner.spawns[0];
    expect(spawn.cmd).toBe('xcodebuild');
    expect(spawn.args).toEqual([
      'test-without-building', '-xctestrun', xctestrun, '-destination', 'id=AAAA-1111',
    ]);
    expect(spawn.env.TEST_RUNNER_USE_PORT).toBe(String(server.port));
    server.stop();
  });

  it('builds first when no xctestrun exists, announcing the first-build cost on stderr', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd, products } = await tempDerivedData();
    const exec = fakeExec(async (full) => {
      if (full.startsWith('xcodebuild build-for-testing')) {
        await mkdir(products, { recursive: true });
        await writeFile(join(products, 'WebDriverAgentRunner_iphonesimulator26.5-arm64.xctestrun'), '');
      }
    });
    const spawner = fakeSpawn();
    const fetcher = fakeFetch(() =>
      spawner.spawns.length === 0 ? 'refused' : { status: 200, body: WDA_STATUS },
    );
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: exec.fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });
    await server.ensureRunning();

    const build = exec.calls.find((c) => c.startsWith('xcodebuild build-for-testing'));
    expect(build).toBeDefined();
    expect(build).toContain('WebDriverAgent.xcodeproj');
    expect(build).toContain('-scheme WebDriverAgentRunner');
    expect(build).toContain(`-derivedDataPath ${dd}`);
    expect(build).toContain('-destination id=AAAA-1111');
    expect(spawner.spawns).toHaveLength(1);
    // The plan's Risks section: a silent multi-minute build reads as a hang.
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('first WDA build'));
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining(server.logPath));
    server.stop();
    errSpy.mockRestore();
  });

  it('a missing package is said before, and instead of, the first-build line — no xcodebuild runs (A41a review m4)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData();
    const exec = fakeExec();
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: exec.fn, fetchFn: fakeFetch(() => 'refused').fn, spawnFn: fakeSpawn().fn,
      derivedDataPath: dd, pollIntervalMs: 5,
      resolvePackage: () => { throw new Error("Cannot find module 'appium-webdriveragent/package.json'"); },
    });
    await expect(server.ensureRunning()).rejects.toThrow(/^WebDriverAgent requires the appium-webdriveragent package/);
    expect(errSpy).not.toHaveBeenCalledWith(expect.stringContaining('first WDA build'));
    expect(exec.calls.filter((c) => c.startsWith('xcodebuild'))).toEqual([]);
    errSpy.mockRestore();
  });

  it('a failed build writes stdout AND stderr to logPath — xcodebuild diagnostics live on stdout', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData();
    const exec: ExecFn = async (cmd, args) => {
      const full = [cmd, ...args].join(' ');
      if (full.startsWith('xcodebuild build-for-testing')) {
        throw new ExecError({ command: full, exitCode: 65, stderr: '** BUILD FAILED **', stdout: Buffer.from("WebDriverAgent.m:12:8: error: cannot find 'FBConfiguration' in scope") });
      }
      return { stdout: Buffer.alloc(0), stderr: '' };
    };
    const server = new WdaServer({
      udid: 'BUILD-FAIL-1', exec, fetchFn: fakeFetch(() => 'refused').fn,
      spawnFn: fakeSpawn().fn, derivedDataPath: dd,
    });
    await rm(server.logPath, { force: true }); // the log of an earlier run proves nothing
    const err = await server.ensureRunning().then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/^WDA build failed \(xcodebuild build-for-testing\) — output: /);
    expect(err?.message).toContain(server.logPath);
    expect(err?.cause).toBeInstanceOf(ExecError);
    const log = await readFile(server.logPath, 'utf8');
    expect(log).toBe("WebDriverAgent.m:12:8: error: cannot find 'FBConfiguration' in scope\n--- stderr ---\n** BUILD FAILED **");
    vi.restoreAllMocks();
  });

  it.each([
    ['timed out', new ExecError({ command: 'xcodebuild', exitCode: null, signal: 'SIGKILL', timedOut: true, stderr: '', stdout: Buffer.from('compiling') }), ', timed out after 10 min', 'compiling\n--- stderr ---\n'],
    ['threw no ExecError', new Error('spawn xcodebuild EACCES'), '', '\n--- stderr ---\nError: spawn xcodebuild EACCES'],
  ])('a build that %s: said so, and the log holds what there was', async (_what, failure, said, logged) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData();
    const exec: ExecFn = async (cmd, args) => {
      if (cmd === 'xcodebuild' && args[0] === 'build-for-testing') throw failure;
      return { stdout: Buffer.alloc(0), stderr: '' };
    };
    const server = new WdaServer({ udid: 'BUILD-FAIL-2', exec, fetchFn: fakeFetch(() => 'refused').fn, spawnFn: fakeSpawn().fn, derivedDataPath: dd });
    await rm(server.logPath, { force: true });
    const err = await server.ensureRunning().then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain(`WDA build failed (xcodebuild build-for-testing${said}) — output: ${server.logPath}. `);
    expect(err?.cause).toBe(failure);
    const log = await readFile(server.logPath, 'utf8');
    expect(log.startsWith(logged)).toBe(true);
    vi.restoreAllMocks();
  });

  it('the build is xcodebuild build-for-testing of the package\'s project, for this simulator, into our DerivedData', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData();
    const calls: { line: string; opts: unknown }[] = [];
    const exec: ExecFn = async (cmd, args, opts) => {
      calls.push({ line: [cmd, ...args].join(' '), opts });
      return { stdout: Buffer.alloc(0), stderr: '' };
    };
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fakeFetch(() => 'refused').fn, spawnFn: fakeSpawn().fn, derivedDataPath: dd,
      resolvePackage: () => '/pkg/appium-webdriveragent/package.json',
    });
    await server.ensureRunning().catch(() => undefined);
    const build = calls.find((c) => c.line.startsWith('xcodebuild build-for-testing'));
    expect(build?.line).toBe(`xcodebuild build-for-testing -project /pkg/appium-webdriveragent/WebDriverAgent.xcodeproj -scheme WebDriverAgentRunner -destination id=AAAA-1111 -derivedDataPath ${dd}`);
    expect(build?.opts).toMatchObject({ timeoutMs: 600_000 });
    vi.restoreAllMocks();
  });

  it('build "succeeded" with no xctestrun: the cited logPath actually holds the build output', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData();
    const exec: ExecFn = async (cmd, args) => {
      const full = [cmd, ...args].join(' ');
      if (full.startsWith('xcodebuild build-for-testing')) {
        return { stdout: Buffer.from('** BUILD SUCCEEDED ** (but wrote nowhere)'), stderr: 'a warning' };
      }
      return { stdout: Buffer.alloc(0), stderr: '' };
    };
    const server = new WdaServer({
      udid: 'BUILD-EMPTY-1', exec, fetchFn: fakeFetch(() => 'refused').fn,
      spawnFn: fakeSpawn().fn, derivedDataPath: dd,
    });
    await rm(server.logPath, { force: true }); // the log of an earlier run proves nothing
    const err = await server.ensureRunning().then(() => undefined, (e: Error) => e);
    expect(err?.message).toBe(
      `xcodebuild build-for-testing succeeded but no WebDriverAgentRunner_iphonesimulator*.xctestrun appeared under ${join(dd, 'Build', 'Products')} — xcodebuild log: ${server.logPath}`,
    );
    const log = await readFile(server.logPath, 'utf8');
    expect(log).toBe('** BUILD SUCCEEDED ** (but wrote nowhere)\n--- stderr ---\na warning');
    vi.restoreAllMocks();
  });

  it('isBuilt: only a WebDriverAgentRunner_iphonesimulator*.xctestrun under Build/Products counts as the build', async () => {
    const { dd, products, xctestrun } = await tempDerivedData();
    const server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fakeFetch(() => 'refused').fn, spawnFn: fakeSpawn().fn, derivedDataPath: dd });
    expect(await server.isBuilt()).toBe(false); // no Build/Products at all
    await mkdir(products, { recursive: true });
    await writeFile(join(products, 'Other_iphonesimulator26.5-arm64.xctestrun'), '');
    await writeFile(join(products, 'WebDriverAgentRunner_iphonesimulator26.5-arm64.log'), '');
    expect(await server.isBuilt()).toBe(false);
    await writeFile(xctestrun, '');
    expect(await server.isBuilt()).toBe(true);
  });

  it('picks the newest xctestrun by mtime when several SDK versions coexist', async () => {
    const { dd, products } = await tempDerivedData();
    await mkdir(products, { recursive: true });
    const older = join(products, 'WebDriverAgentRunner_iphonesimulator18.2-arm64.xctestrun');
    const newer = join(products, 'WebDriverAgentRunner_iphonesimulator26.5-arm64.xctestrun');
    await writeFile(older, '');
    await writeFile(newer, '');
    await utimes(older, new Date('2025-01-01'), new Date('2025-01-01'));
    await utimes(newer, new Date('2026-08-12'), new Date('2026-08-12'));

    const spawner = fakeSpawn();
    const fetcher = fakeFetch(() =>
      spawner.spawns.length === 0 ? 'refused' : { status: 200, body: WDA_STATUS },
    );
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });
    await server.ensureRunning();
    expect(spawner.spawns[0].args).toContain(newer);
    server.stop();
  });

  it('readiness timeout names the xcodebuild log path and the first-build cost', async () => {
    const { dd } = await tempDerivedData(true);

    const spawner = fakeSpawn();
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, spawnFn: spawner.fn,
      fetchFn: fakeFetch(() => 'refused').fn,
      derivedDataPath: dd, readyTimeoutMs: 40, pollIntervalMs: 5,
    });
    const err = await server.ensureRunning().then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain(server.logPath);
    expect(err?.message).toContain('first WDA build per Xcode version takes minutes');
    // The budget in util/duration.ts#formatSeconds's spelling:
    // Math.round(ms / 1000) + "s" would say "within 0s" for this one.
    expect(err?.message).toMatch(/\/status on port \d+ within 0\.04 s —/);
    expect(spawner.kills).toContain('SIGTERM'); // no orphaned xcodebuild
    server.stop();
  });

  it('a failed attempt clears the single-flight so a retry is possible', async () => {
    const { dd } = await tempDerivedData(true);

    const spawner = fakeSpawn();
    // First spawned server never answers (times out); the retry's does.
    const fetcher = fakeFetch(() =>
      spawner.spawns.length < 2 ? 'refused' : { status: 200, body: WDA_STATUS },
    );
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, spawnFn: spawner.fn, fetchFn: fetcher.fn,
      derivedDataPath: dd, readyTimeoutMs: 30, pollIntervalMs: 5,
    });
    await expect(server.ensureRunning()).rejects.toThrow(/xcodebuild log/);
    await expect(server.ensureRunning()).resolves.toBeUndefined();
    expect(spawner.spawns).toHaveLength(2);
    server.stop();
  });

  it('stop() during the build cancels the attempt: no spawn, loud rejection, restart works', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd, products } = await tempDerivedData();
    let releaseBuild!: () => void;
    const buildGate = new Promise<void>((r) => { releaseBuild = r; });
    let signalBuildStarted!: () => void;
    const buildStarted = new Promise<void>((r) => { signalBuildStarted = r; });
    const exec = fakeExec(async (full) => {
      if (full.startsWith('xcodebuild build-for-testing')) {
        signalBuildStarted();
        await buildGate; // a real first build takes minutes — plenty of room for stop()
        await mkdir(products, { recursive: true });
        await writeFile(join(products, 'WebDriverAgentRunner_iphonesimulator26.5-arm64.xctestrun'), '');
      }
    });
    const spawner = fakeSpawn();
    const fetcher = fakeFetch(() =>
      spawner.spawns.length === 0 ? 'refused' : { status: 200, body: WDA_STATUS },
    );
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: exec.fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });

    const attempt = server.ensureRunning();
    await buildStarted;
    server.stop(); // device deselected mid-build
    releaseBuild();
    const err = await attempt.then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain('stopped during startup');
    expect(spawner.spawns).toHaveLength(0); // the whole point: nothing leaks for a deselected device

    // A stopped server may be legitimately restarted.
    await expect(server.ensureRunning()).resolves.toBeUndefined();
    expect(spawner.spawns).toHaveLength(1);
    server.stop();
    vi.restoreAllMocks();
  });

  it("a spawn 'error' (ENOENT) rejects ensureRunning with the error named — not an uncaught crash", async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn({ spawnError: new Error('spawn xcodebuild ENOENT') });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, spawnFn: spawner.fn,
      fetchFn: fakeFetch(() => 'refused').fn,
      derivedDataPath: dd, readyTimeoutMs: 5_000, pollIntervalMs: 5,
    });
    const err = await server.ensureRunning().then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain('failed to start');
    expect(err?.message).toContain('spawn xcodebuild ENOENT');
    expect(err?.message).toContain(server.logPath);
    server.stop();
  });

  it("a killed child's LATE 'exit' does not poison the retry's fresh child", async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let statusCalls = 0;
    const fetcher = fakeFetch((url) => {
      if (!url.endsWith('/status')) return { status: 200, body: { sessionId: null } }; // the start's POST /session
      statusCalls++;
      if (statusCalls <= 2) return 'refused'; // attempt 1, pre-spawn: the port claimed before the build and before the spawn
      if (statusCalls === 3) return { status: 200, body: IMPOSTER_STATUS }; // attempt 1 dies, child 1 killed
      if (statusCalls <= 5) return 'refused'; // attempt 2, pre-spawn: the same two claims
      if (statusCalls === 6) {
        // child 1's SIGTERM finally lands mid-way through attempt 2's polling
        spawner.children[0].exit.forEach((l) => l());
        return 'refused';
      }
      return { status: 200, body: WDA_STATUS };
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, spawnFn: spawner.fn, fetchFn: fetcher.fn,
      derivedDataPath: dd, readyTimeoutMs: 5_000, pollIntervalMs: 5,
    });
    await expect(server.ensureRunning()).rejects.toThrow(/not WebDriverAgent/);
    // Without the listener identity guard this rejects with "exited before WDA answered".
    await expect(server.ensureRunning()).resolves.toBeUndefined();
    expect(spawner.spawns).toHaveLength(2);
    server.stop();
  });

  it('a foreign server appearing mid-poll kills the just-spawned child before rethrowing', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    // Nothing listening pre-spawn; after OUR spawn, an imposter answers —
    // probeStatus throws from inside awaitReady's poll loop.
    const fetcher = fakeFetch(() =>
      spawner.spawns.length === 0 ? 'refused' : { status: 200, body: IMPOSTER_STATUS },
    );
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, spawnFn: spawner.fn, fetchFn: fetcher.fn,
      derivedDataPath: dd, readyTimeoutMs: 5_000, pollIntervalMs: 5,
    });
    const err = await server.ensureRunning().then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain('not WebDriverAgent');
    expect(spawner.kills).toContain('SIGTERM'); // the child we spawned did not leak
    server.stop();
  });
});

describe('WdaServer.source', () => {
  /** A server that reached ready through OUR OWN spawn (adoption is an error). */
  async function readySetup(sourceHandler: (url: string) => 'refused' | { status: number; body?: unknown }) {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const fetcher = fakeFetch((url, req) => {
      if (url.endsWith('/status')) {
        return spawner.spawns.length === 0 ? 'refused' : { status: 200, body: WDA_STATUS };
      }
      if (opensSession(url, req)) return SESSION_OPENED;
      return sourceHandler(url);
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });
    return { server, fetcher };
  }

  it('GETs /source without the attributes nothing reads, and returns the {value, sessionId} envelope', async () => {
    const value = { type: 'XCUIElementTypeApplication', label: 'MyPort', children: [] };
    const { server, fetcher } = await readySetup(() => ({ status: 200, body: { value, sessionId: null } }));
    await expect(server.source()).resolves.toEqual({ value, sessionId: fakeSessionId(1) }); // the session the start opened
    expect(fetcher.urls.at(-1)).toBe(`http://127.0.0.1:${server.port}/source?format=json&excluded_attributes=frame,nativeFrame,focused,nativeAccessibilityElement,minValue,maxValue`);
    server.stop();
  });

  it('surfaces a non-200 /source with the port and log path', async () => {
    const { server } = await readySetup(() => ({ status: 500, body: {} }));
    const err = await server.source().then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain('HTTP 500');
    expect(err?.message).toContain(server.logPath);
    server.stop();
  });

  // A179: a read is sent only while the start it found up still is.
  it('a stop() landing after source() found WDA up sends no /source: it fails saying so, naming the port and the log', async () => {
    const { server, fetcher } = await readySetup(() => ({ status: 200, body: { value: {} } }));
    await server.ensureRunning();
    const read = server.source().then(() => undefined, (e: Error) => e);
    server.stop();
    const err = await read;
    expect(err?.message).toMatch(/^WDA \/source was not sent: the start of WebDriverAgent it was meant for is no longer up on port \d+ \(udid AAAA-1111\) — /);
    expect(err?.message).toContain(server.logPath);
    expect(fetcher.urls.filter((u) => u.includes('/source'))).toEqual([]);
  });

  // A190: the guard is the last thing before the GET. A stop queued as the guard asks (a microtask), or one a 0 ms
  // timer set before the call brings, lands after /source was sent: it was sent while its start was up, and its answer
  // taken.
  it.each([
    ['queued as a microtask at the guard\'s ask', 'ask'],
    ['set on a 0 ms timer before the call', 'timer'],
  ] as const)('a stop %s lands after /source was sent, on the start it found up', async (_what, when) => {
    let server!: WdaServer;
    const upAtSend: (number | undefined)[] = [];
    const setup = await readySetup(() => {
      upAtSend.push(server.upGeneration());
      return { status: 200, body: { value: { type: 'Application' }, sessionId: null } };
    });
    server = setup.server;
    await server.ensureRunning();
    const up = server.upGeneration();
    const ask = server.upGeneration.bind(server);
    let armed = false;
    vi.spyOn(server, 'ensureRunning').mockImplementation(() => WdaServer.prototype.ensureRunning.call(server).then(() => {
      armed = when === 'ask';
    }));
    vi.spyOn(server, 'upGeneration').mockImplementation(() => {
      if (armed) {
        armed = false;
        queueMicrotask(() => server.stop());
      }
      return ask();
    });
    if (when === 'timer') setTimeout(() => server.stop(), 0);
    await expect(server.source()).resolves.toEqual({ value: { type: 'Application' }, sessionId: fakeSessionId(1) });
    expect(upAtSend).toEqual([up]);
    await vi.waitFor(() => expect(ask()).toBeUndefined());
  });

  it('a /source failure while /status still answers (no restart) names the udid, port, and log path — never a bare "fetch failed"', async () => {
    const { server } = await readySetup(() => 'refused');
    const err = await server.source().then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain('ECONNREFUSED');
    expect(err?.message).toContain('AAAA-1111');
    expect(err?.message).toContain(String(server.port));
    expect(err?.message).toContain(server.logPath);
    server.stop();
  });
});

describe('WdaServer.upGeneration and activeAppInfo — asked of a running WDA only, never starting one (D48)', () => {
  async function upSetup(active: () => 'refused' | { status: number; body?: unknown } = () => ({ status: 200, body: { value: { bundleId: 'dev.averi.lab' }, sessionId: null } })) {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const fetcher = fakeFetch((url, req) => {
      // Alive while a spawned child is not yet signalled: a stop() quiets the port, a fresh spawn answers again.
      if (url.endsWith('/status')) return spawner.kills.length < spawner.spawns.length ? { status: 200, body: WDA_STATUS } : 'refused';
      if (url.endsWith('/wda/activeAppInfo')) return active();
      if (opensSession(url, req)) return SESSION_OPENED;
      return { status: 200, body: { value: { type: 'Application' }, sessionId: null } };
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });
    return { server, spawner, fetcher };
  }

  it('upGeneration: none before any start, a number once ensureRunning resolved on our child', async () => {
    const { server } = await upSetup();
    expect(server.upGeneration()).toBeUndefined();
    await server.ensureRunning();
    expect(server.upGeneration()).toBeDefined();
    server.stop();
  });

  it('upGeneration: none while a start is still in flight (spawned, /status not yet answered)', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let ready = false;
    const fetcher = fakeFetch(() => (ready ? { status: 200, body: WDA_STATUS } : 'refused'));
    const server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    const starting = server.ensureRunning();
    while (spawner.spawns.length === 0) await new Promise((r) => setTimeout(r, 2));
    expect(server.upGeneration()).toBeUndefined();
    ready = true;
    await starting;
    expect(server.upGeneration()).toBeDefined();
    server.stop();
  });

  it('upGeneration: none after stop(), after our child exited, and after shutdown()', async () => {
    const a = await upSetup();
    await a.server.ensureRunning();
    a.server.stop();
    expect(a.server.upGeneration()).toBeUndefined();

    const b = await upSetup();
    await b.server.ensureRunning();
    b.spawner.children[0].exit.forEach((l) => l());
    expect(b.server.upGeneration()).toBeUndefined();

    const c = await upSetup();
    await c.server.ensureRunning();
    await c.server.shutdown();
    expect(c.server.upGeneration()).toBeUndefined();
  });

  it('upGeneration after a stop() and a fresh start: up again, under a new generation — and the same one across reuse', async () => {
    const { server, spawner } = await upSetup();
    await server.ensureRunning();
    const first = server.upGeneration();
    await server.ensureRunning(); // the fast path on our live child: the same start
    expect(server.upGeneration()).toBe(first);
    server.stop();
    await server.ensureRunning();
    expect(spawner.spawns).toHaveLength(2);
    expect(server.upGeneration()).toBeDefined();
    expect(server.upGeneration()).not.toBe(first);
    server.stop();
  });

  it('activeAppInfo GETs /wda/activeAppInfo and returns its envelope — no /status, no spawn', async () => {
    const { server, spawner, fetcher } = await upSetup();
    await server.ensureRunning();
    const before = fetcher.urls.length;
    await expect(server.activeAppInfo()).resolves.toEqual({ value: { bundleId: 'dev.averi.lab' }, sessionId: fakeSessionId(1) });
    expect(fetcher.urls.slice(before)).toEqual([`http://127.0.0.1:${server.port}/wda/activeAppInfo`]);
    expect(spawner.spawns).toHaveLength(1);
    server.stop();
  });

  // ADR 0046's A191 amendment: the bundle another runner names is not the app ours reads.
  it.each([
    ['no session id', { value: { bundleId: 'com.other.app' } }, 'no session id'],
    ['another runner\'s session', { value: { bundleId: 'com.other.app' }, sessionId: 'OTHER' }, 'session "OTHER"'],
  ])('activeAppInfo answered with %s is refused and that start given up — no drain', async (_what, body, what) => {
    const { server, spawner } = await upSetup(() => ({ status: 200, body }));
    await server.ensureRunning();
    const err = await server.activeAppInfo().then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(new RegExp(`^WDA /wda/activeAppInfo was answered, but not by the WebDriverAgent this session started on port \\d+ \\(udid AAAA-1111\\): the answer carries ${what.replace(/"/g, '"')}, not the session`));
    expect(server.upGeneration()).toBeUndefined();
    expect(spawner.kills).toEqual(['SIGTERM']);
    server.stop();
  });

  // ADR 0046's A224 amendment: with no start up, no answer could be told ours, so nothing is asked.
  it('activeAppInfo on a server never started: it fails as not up, nothing sent, and starts nothing', async () => {
    const { server, spawner, fetcher } = await upSetup();
    const err = await server.activeAppInfo().then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/^WDA \/wda\/activeAppInfo was not sent: the start of WebDriverAgent it was meant for is no longer up on port \d+ \(udid AAAA-1111\)/);
    expect(err?.message).toContain(server.logPath);
    expect(fetcher.urls).toEqual([]);
    expect(spawner.spawns).toEqual([]);
  });

  it('activeAppInfo while a start is still in flight (spawned, /status not yet answered): it fails as not up at once — no wait for the bring-up, nothing sent', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let ready = false;
    const fetcher = fakeFetch((url, req) => {
      if (url.endsWith('/status')) return ready ? { status: 200, body: WDA_STATUS } : 'refused';
      if (opensSession(url, req)) return SESSION_OPENED;
      return { status: 200, body: { value: { bundleId: 'dev.averi.lab' }, sessionId: null } };
    });
    const server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    const starting = server.ensureRunning();
    while (spawner.spawns.length === 0) await new Promise((r) => setTimeout(r, 2));
    const asked = server.activeAppInfo().then(() => 'answered', (e: Error) => e);
    const got = await Promise.race([asked, new Promise((r) => setTimeout(() => r('waited'), 200))]);
    ready = true;
    expect(got).toBeInstanceOf(Error);
    expect((got as Error).message).toMatch(/^WDA \/wda\/activeAppInfo was not sent: /);
    await asked;
    expect(fetcher.urls.filter((u) => u.endsWith('/wda/activeAppInfo'))).toEqual([]);
    await starting;
    server.stop();
  });

  it('activeAppInfo after stop(): it fails as not up, nothing sent — never asked of what answers the port', async () => {
    const { server, spawner, fetcher } = await upSetup();
    await server.ensureRunning();
    server.stop();
    const before = fetcher.urls.length;
    const err = await server.activeAppInfo().then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/^WDA \/wda\/activeAppInfo was not sent: /);
    expect(fetcher.urls.slice(before)).toEqual([]);
    expect(spawner.spawns).toHaveLength(1);
  });

  it('activeAppInfo: a non-200 names the status, port and log path', async () => {
    const { server } = await upSetup(() => ({ status: 500, body: {} }));
    await server.ensureRunning();
    const err = await server.activeAppInfo().then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain('HTTP 500');
    expect(err?.message).toContain(String(server.port));
    expect(err?.message).toContain(server.logPath);
    server.stop();
  });

  // ADR 0046's A217 amendment: a start is up (upGeneration) a moment before its session is open (openSession). An
  // activeAppInfo asked then could not be told ours, so it waits for the session and is asked on it.
  /**
   * The `held`-th start's `POST /session` is held until `release()` (or `release('fail')`: it and every later one fail);
   * /wda/activeAppInfo answers `active()`, whose `sessionId: null` fakeFetch stamps with the session open by then.
   */
  async function windowSetup(held: number, active: () => { status: number; body?: unknown }) {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const fetcher = fakeFetch((url, req) => {
      if (url.endsWith('/status')) return spawner.kills.length < spawner.spawns.length ? { status: 200, body: WDA_STATUS } : 'refused';
      if (opensSession(url, req)) return SESSION_OPENED;
      if (url.endsWith('/wda/activeAppInfo')) return active();
      return { status: 200, body: { value: {}, sessionId: null } };
    });
    let reached!: () => void;
    const atSession = new Promise<void>((r) => { reached = r; });
    let release!: (how?: 'fail') => void;
    let holding = true;
    let failing = false;
    const fetchFn: FetchFn = async (url, init) => {
      if (init?.method === 'POST' && new URL(url).pathname === '/session') {
        if (failing) throw new Error('ECONNRESET');
        if (holding && spawner.spawns.length === held) {
          holding = false;
          reached();
          failing = (await new Promise<'fail' | undefined>((r) => { release = r; })) === 'fail';
          if (failing) throw new Error('ECONNRESET');
        }
      }
      return fetcher.fn(url, init);
    };
    const server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    const asked = () => fetcher.urls.filter((u) => u.endsWith('/wda/activeAppInfo'));
    /** Brings starts up to the `held`-th, whose session is then being opened; `starting` is that start's attempt. */
    const toWindow = async (): Promise<{ starting: Promise<unknown> }> => {
      for (let n = 1; n < held; n++) {
        await server.ensureRunning();
        server.stop();
      }
      const starting = server.ensureRunning().catch((e: unknown) => e);
      await atSession;
      expect(server.upGeneration()).toBe(held);
      return { starting };
    };
    return { server, spawner, asked, release: (how?: 'fail') => release(how), toWindow };
  }
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const stranger = { value: { bundleId: 'com.stranger.app' }, sessionId: 'STRANGER' };

  it.each([
    ['the first start (no session open anywhere yet)', 1],
    ['a restart (start 1\'s session open, start 2\'s not yet)', 2],
  ])('activeAppInfo while %s opens its session: nothing is asked until it is open, and a stranger\'s answer then is refused, never returned', async (_what, held) => {
    const { server, spawner, asked, release, toWindow } = await windowSetup(held, () => ({ status: 200, body: stranger }));
    const { starting } = await toWindow();
    const ask = server.activeAppInfo().then((v) => ({ v }), (e: Error) => ({ e }));
    await settle();
    expect(asked()).toEqual([]);
    release();
    await starting;
    const got = await ask;
    expect('e' in got && got.e.message).toMatch(/^WDA \/wda\/activeAppInfo was answered, but not by the WebDriverAgent this session started on port \d+ \(udid AAAA-1111\): the answer carries session "STRANGER"/);
    expect(asked()).toHaveLength(1);
    expect(server.upGeneration()).toBeUndefined();
    expect(spawner.kills).toHaveLength(held);
    server.stop();
  });

  it('activeAppInfo while the start opens its session: asked once it is open, and its answer carrying that session is taken', async () => {
    const { server, asked, release, toWindow } = await windowSetup(1, () => ({ status: 200, body: { value: { bundleId: 'dev.averi.lab' }, sessionId: null } }));
    const { starting } = await toWindow();
    const ask = server.activeAppInfo();
    await settle();
    expect(asked()).toEqual([]);
    release();
    await starting;
    await expect(ask).resolves.toEqual({ value: { bundleId: 'dev.averi.lab' }, sessionId: fakeSessionId(1) });
    expect(server.upGeneration()).toBe(1);
    server.stop();
  });

  // The restart's case: start 1's session is still `own`, so only the re-check after the wait (ownStart) refuses it.
  it.each([
    ['its session cannot be opened (the POST fails twice)', 1, (s: { release: (how?: 'fail') => void; server: WdaServer }) => s.release('fail')],
    ['it is stopped', 1, (s: { release: (how?: 'fail') => void; server: WdaServer }) => { s.server.stop(); s.release(); }],
    ['(restart) its session cannot be opened', 2, (s: { release: (how?: 'fail') => void; server: WdaServer }) => s.release('fail')],
  ])('activeAppInfo while the start opens its session, and %s: it fails as not up, nothing asked', async (_what, held, end) => {
    const s = await windowSetup(held, () => ({ status: 200, body: stranger }));
    const { starting } = await s.toWindow();
    const ask = s.server.activeAppInfo().then(() => undefined, (e: Error) => e);
    await settle();
    end(s);
    await starting;
    expect((await ask)?.message).toMatch(/^WDA \/wda\/activeAppInfo was not sent: the start of WebDriverAgent it was meant for is no longer up on port \d+ \(udid AAAA-1111\)/);
    expect(s.asked()).toEqual([]);
    expect(s.server.upGeneration()).toBeUndefined();
    s.server.stop();
  });
});

/**
 * D43 (docs/adr/0037-a-value-the-adapter-cannot-type-is-refused-before-any-device-call.md, the D43 amendment): WDA types
 * what idb cannot through `POST /session/:id/wda/keys`, which is session-bound. It types on the session its WDA start
 * opened as it came up, made with `forceSimulatorSoftwareKeyboardPresence: false` (batch-10's G4: it changes no keyboard
 * pref, simulator domain or tree). A191 (ADR 0046's A191 amendment): a lost session — HTTP 404 or "invalid session id",
 * nothing typed — means what answers the port no longer holds that session, so it is not made again: the start is given
 * up; a request that did not complete is never sent again — it may have typed.
 */
// ADR 0046's A191 amendment: a read is taken only from the runner of the start it was sent on — the answer carries
// the session that start opened (WDA stamps the active session's id on every answer, sessionless routes included).
describe('WdaServer.source and quickSourceIfUp — only an answer carrying the start\'s session is taken (A191)', () => {
  type Reply = 'refused' | { status: number; body?: unknown };
  /** Another runner's session, in the shape WDA gives one (an uppercase UUID). */
  const OTHER = 'D3A1C2B4-5E6F-4789-9ABC-DEF012345678';
  /**
   * Our starts answer /status until killed, open S1, S2… and stamp them; `/source` is `read`'s, its body given as-is,
   * so a body with `sessionId: null` is another runner's with no session (the recorded envelopes' shape).
   */
  async function ownSetup(read: (n: number) => Promise<Reply> | Reply, o: { session?: (n: number) => string; status?: unknown } = {}) {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const exec = fakeExec();
    let reads = 0;
    let sessions = 0;
    const urls: string[] = [];
    const fetchFn: FetchFn = async (url, init) => {
      urls.push(url);
      const path = new URL(url).pathname;
      const reply: Reply = path === '/status'
        ? (spawner.kills.length < spawner.spawns.length ? { status: 200, body: o.status ?? WDA_STATUS } : 'refused')
        : path === '/session' && init?.method === 'POST'
          ? { status: 200, body: { value: { capabilities: {} }, sessionId: (o.session ?? ((n) => `S${n}`))(++sessions) } }
          : await read(++reads);
      if (reply === 'refused') throw new Error('ECONNREFUSED');
      return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
    };
    const server = new WdaServer({ udid: 'AAAA-1111', exec: exec.fn, fetchFn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    const lsof = () => exec.calls.filter((c) => c.startsWith('lsof'));
    return { server, spawner, urls, lsof };
  }
  const recorded = async (): Promise<{ value: unknown; sessionId: unknown }> =>
    JSON.parse(await readFile(new URL('../fixtures/wda-source-rn-field.json', import.meta.url), 'utf8')) as { value: unknown; sessionId: unknown };
  const refusal = (port: number, what: string, log: string) =>
    `WDA /source was answered, but not by the WebDriverAgent this session started on port ${port} (udid AAAA-1111): ` +
    `the answer carries ${what}, not the session averi opened on that start — another WebDriverAgent or another server ` +
    'holds the port now, or another client replaced that session; the read was not used. That start of WebDriverAgent ' +
    `is given up; the next call starts one once the port is free, or names what holds it. xcodebuild log: ${log}`;

  it('the recorded envelope carrying the start\'s session is taken as it is', async () => {
    const tree = await recorded();
    const { server } = await ownSetup(() => ({ status: 200, body: { ...tree, sessionId: 'S1' } }));
    await expect(server.source()).resolves.toEqual({ ...tree, sessionId: 'S1' });
    expect(server.upGeneration()).toBe(1);
    server.stop();
  });

  // tests/fixtures/wda-source-rn-field.json was recorded from a WebDriverAgent with no session: `sessionId: null` is
  // what a runner started by hand, or by an averi from before A191, answers.
  it.each([
    ['another WebDriverAgent with no session (the recorded envelope, sessionId null)', async (): Promise<unknown> => recorded(), 'no session id'],
    ['another WebDriverAgent with a session of its own', async (): Promise<unknown> => ({ ...(await recorded()), sessionId: OTHER }), `session "${OTHER}"`],
    ['a session id longer than 64 characters, cut in the refusal', async (): Promise<unknown> => ({ ...(await recorded()), sessionId: 'X'.repeat(64) + 'TAIL' }), `session "${'X'.repeat(64)}"`],
    ['a server that answers JSON with no sessionId', async (): Promise<unknown> => ({ value: { type: 'Application' } }), 'no session id'],
    ['an empty body', async (): Promise<unknown> => undefined, 'no session id'],
  ] as const)('%s answering /source: refused, the start given up — our xcodebuild killed, its port not drained', async (_what, body, what) => {
    const answer = await body();
    const { server, spawner, lsof } = await ownSetup(() => ({ status: 200, body: answer }));
    const err = await server.source().then(() => undefined, (e: Error) => e);
    expect(err?.message).toBe(refusal(server.port, what, server.logPath));
    expect(server.upGeneration()).toBeUndefined();
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(lsof()).toEqual([]);
    server.stop();
  });

  // A216: the first live answers carrying a session id, recorded in the lab (iOS 27.0, WDA 16.1.7) right after a start
  // whose `POST /session` returned it: /status, /wda/activeAppInfo and /source (the lab's `open` cell), each as WDA
  // sent it. Before them every recorded envelope said `sessionId: null`.
  describe('the live envelopes recorded with the session their start opened (A216)', () => {
    const LIVE = 'A205445E-868A-4D08-8F43-443338638745';
    const live = async (name: string): Promise<{ value: unknown; sessionId: unknown }> =>
      JSON.parse(await readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as { value: unknown; sessionId: unknown };
    const files = { status: 'wda-status-session-a216.json', active: 'wda-activeappinfo-lab-session-a216.json', source: 'wda-source-lab-open-session-a216.json' };

    it('each carries the one id its start\'s POST /session returned', async () => {
      for (const f of Object.values(files)) expect((await live(f)).sessionId).toBe(LIVE);
    });

    it('/status as recorded is a ready WebDriverAgent; /source and /wda/activeAppInfo as recorded are taken on that session', async () => {
      const [status, active, source] = [await live(files.status), await live(files.active), await live(files.source)];
      const { server } = await ownSetup(
        () => ({ status: 200, body: source }),
        { session: () => LIVE, status },
      );
      await expect(server.source()).resolves.toEqual(source);
      expect(server.upGeneration()).toBe(1);
      server.stop();
      const again = await ownSetup(() => ({ status: 200, body: active }), { session: () => LIVE, status });
      await again.server.ensureRunning();
      await expect(again.server.activeAppInfo()).resolves.toEqual(active);
      again.server.stop();
    });

    it('the same answers reaching a start that opened another session are refused, naming the id they carry', async () => {
      const source = await live(files.source);
      const { server, spawner } = await ownSetup(() => ({ status: 200, body: source }), { status: await live(files.status) });
      const err = await server.source().then(() => undefined, (e: Error) => e);
      expect(err?.message).toBe(refusal(server.port, `session "${LIVE}"`, server.logPath));
      expect(server.upGeneration()).toBeUndefined();
      expect(spawner.kills).toEqual(['SIGTERM']);
      server.stop();
    });
  });

  it('quickSourceIfUp refuses an answer without the start\'s session the same way, and asks nothing after it', async () => {
    const tree = await recorded();
    const { server, spawner, urls, lsof } = await ownSetup(() => ({ status: 200, body: tree }));
    await server.ensureRunning();
    const err = await server.quickSourceIfUp().then(() => undefined, (e: Error) => e);
    expect(err?.message).toBe(refusal(server.port, 'no session id', server.logPath));
    expect(server.upGeneration()).toBeUndefined();
    expect(spawner.kills).toEqual(['SIGTERM']);
    const sent = urls.length;
    await expect(server.quickSourceIfUp()).resolves.toBeUndefined();
    expect(urls.length).toBe(sent);
    expect(lsof()).toEqual([]);
    server.stop();
  });

  it('quickSourceIfUp takes an answer carrying the start\'s session', async () => {
    const tree = await recorded();
    const { server } = await ownSetup(() => ({ status: 200, body: { ...tree, sessionId: 'S1' } }));
    await server.ensureRunning();
    await expect(server.quickSourceIfUp()).resolves.toEqual({ ...tree, sessionId: 'S1' });
    expect(server.upGeneration()).toBe(1);
    server.stop();
  });

  // The start number could not tell these apart (A179's residual): a read sent on start 1 whose answer arrives once
  // start 2 is up. Its session can: start 1's id is our runner's, whatever number is up by then.
  it.each([
    ['carrying start 1\'s session: our runner\'s answer, taken', 'S1', undefined],
    ['carrying no session: not our runner\'s, refused', null, 'no session id'],
    ['carrying start 2\'s session: not start 1\'s runner, refused', 'S2', 'session "S2"'],
  ] as const)('a /source sent on start 1 answered after start 2 came up, %s — start 2 is left up either way', async (_what, carried, refused) => {
    let answer!: (r: Reply) => void;
    const { server, spawner } = await ownSetup((n) =>
      n === 1 ? new Promise<Reply>((r) => { answer = r; }) : { status: 200, body: { value: {}, sessionId: 'S2' } },
    );
    await server.ensureRunning();
    const read = server.source().then((v) => ({ v }), (e: Error) => ({ e }));
    while (answer === undefined) await new Promise((r) => setTimeout(r, 1));
    server.stop();
    await server.ensureRunning();
    expect(server.upGeneration()).toBe(2);
    answer({ status: 200, body: { value: { type: 'Application' }, sessionId: carried } });
    const got = await read;
    if (refused === undefined) expect(got).toEqual({ v: { value: { type: 'Application' }, sessionId: 'S1' } });
    else expect('e' in got && got.e.message).toBe(refusal(server.port, refused, server.logPath));
    expect(server.upGeneration()).toBe(2);
    expect(spawner.kills).toEqual(['SIGTERM']); // start 1's, by the stop
    await expect(server.source()).resolves.toEqual({ value: {}, sessionId: 'S2' });
    server.stop();
  });
});

describe('WdaServer.keys — on the session its start opened, never sent again: not on a lost session, not after a timeout (D43, A191)', () => {
  type Reply = 'refused' | 'reset' | 'timeout' | { status: number; body?: unknown };
  /** What WDA answers a typing: `value` null, the active session's id stamped by fakeFetch. */
  const TYPED: Reply = { status: 200, body: { value: null, sessionId: null } };
  async function keysSetup(keys: (req: FakeRequest, n: number) => Reply = () => TYPED, onSession = () => {}) {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let sessions = 0;
    let keyCalls = 0;
    const fetcher = fakeFetch((url, req) => {
      if (url.endsWith('/status')) return spawner.kills.length < spawner.spawns.length ? { status: 200, body: WDA_STATUS } : 'refused';
      if (opensSession(url, req)) {
        sessions++;
        onSession();
        return { status: 200, body: { value: { sessionId: `S${sessions}`, capabilities: {} }, sessionId: `S${sessions}` } };
      }
      if (url.endsWith('/wda/keys')) return keys(req, ++keyCalls);
      return { status: 200, body: { value: { type: 'Application' }, sessionId: null } };
    });
    const exec = fakeExec();
    const server = new WdaServer({
      udid: 'AAAA-1111', exec: exec.fn, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5,
    });
    const posts = () => fetcher.requests.filter((r) => r.method === 'POST').map((r) => r.url.replace(`http://127.0.0.1:${server.port}`, ''));
    return { server, spawner, fetcher, posts, exec };
  }

  it('the first keys starts WDA, whose start opens a session with forceSimulatorSoftwareKeyboardPresence: false, then posts the text as its characters', async () => {
    const { server, fetcher, posts, spawner } = await keysSetup();
    await server.keys('Jan Šťastný');
    expect(spawner.spawns).toHaveLength(1);
    expect(posts()).toEqual(['/session', '/session/S1/wda/keys']);
    const [session, keys] = fetcher.requests.filter((r) => r.method === 'POST');
    expect(session.body).toEqual({ capabilities: { alwaysMatch: { forceSimulatorSoftwareKeyboardPresence: false }, firstMatch: [{}] } });
    // `value` is joined by WDA (FBElementCommands.m: componentsJoinedByString), so `[text]` and `[...text]` are one typing.
    expect((keys.body as { value: string[] }).value.join('')).toBe('Jan Šťastný');
    for (const r of [session, keys]) expect(r.headers).toEqual({ 'content-type': 'application/json' });
    server.stop();
  });

  it('a start opens its session before ensureRunning resolves, whether or not anything is typed', async () => {
    const { server, posts } = await keysSetup();
    await server.ensureRunning();
    expect(posts()).toEqual(['/session']);
    await server.source();
    expect(posts()).toEqual(['/session']);
    server.stop();
  });

  // A start is up (upGeneration) a moment before its session is open (openSession): in between it is the start in
  // flight, not one to send on — whatever session an earlier start opened.
  it('a start up whose session is still being opened is not used: a read asks it nothing, a typing waits for its session', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let release!: () => void;
    let reached!: () => void;
    const atSession = new Promise<void>((r) => { reached = r; });
    const fetcher = fakeFetch((url, req) => {
      if (url.endsWith('/status')) return spawner.kills.length < spawner.spawns.length ? { status: 200, body: WDA_STATUS } : 'refused';
      if (opensSession(url, req)) return SESSION_OPENED;
      return TYPED;
    });
    const fetchFn: FetchFn = async (url, init) => {
      if (spawner.spawns.length === 2 && init?.method === 'POST' && new URL(url).pathname === '/session') {
        reached();
        await new Promise<void>((r) => { release = r; });
      }
      return fetcher.fn(url, init);
    };
    const server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    await server.ensureRunning(); // start 1 opens fake-session-1
    server.stop();
    const starting = server.ensureRunning();
    await atSession;
    expect(server.upGeneration()).toBe(2);
    const sent = fetcher.urls.length;
    await expect(server.quickSourceIfUp()).resolves.toBeUndefined();
    const typing = server.keys('a');
    await new Promise((r) => setTimeout(r, 20));
    expect(fetcher.urls.length).toBe(sent);
    release();
    await starting;
    await typing;
    expect(fetcher.requests.filter((r) => r.method === 'POST').map((r) => new URL(r.url).pathname)).toEqual(['/session', '/session', `/session/${fakeSessionId(2)}/wda/keys`]);
    server.stop();
  });

  // While the FIRST start opens its session nothing of ours has one yet: no read is sent, a second caller waits.
  it('while the first start opens its session: quickSourceIfUp asks nothing, a second ensureRunning waits for the session', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let release!: () => void;
    let reached!: () => void;
    const atSession = new Promise<void>((r) => { reached = r; });
    const fetcher = fakeFetch((url, req) => {
      if (url.endsWith('/status')) return spawner.kills.length < spawner.spawns.length ? { status: 200, body: WDA_STATUS } : 'refused';
      if (opensSession(url, req)) return SESSION_OPENED;
      return TYPED;
    });
    const fetchFn: FetchFn = async (url, init) => {
      if (init?.method === 'POST' && new URL(url).pathname === '/session') {
        reached();
        await new Promise<void>((r) => { release = r; });
      }
      return fetcher.fn(url, init);
    };
    const server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    const first = server.ensureRunning();
    await atSession;
    expect(server.upGeneration()).toBe(1);
    const sent = fetcher.urls.length;
    await expect(server.quickSourceIfUp()).resolves.toBeUndefined();
    let second = false;
    const waiting = server.ensureRunning().then(() => { second = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(second).toBe(false);
    expect(fetcher.urls.length).toBe(sent);
    release();
    await first;
    await waiting;
    expect(second).toBe(true);
    expect(spawner.spawns).toHaveLength(1);
    server.stop();
  });

  // A session POST of a start no longer up fails late: it is neither asked again nor drained — the start up then is
  // another, and its runner is left alone.
  it('a session POST that fails after its start was stopped and replaced: not asked again, and the start up now is not drained', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let fail!: () => void;
    let reached!: () => void;
    const atSession = new Promise<void>((r) => { reached = r; });
    const fetcher = fakeFetch((url, req) => {
      if (url.endsWith('/status')) return spawner.kills.length < spawner.spawns.length ? { status: 200, body: WDA_STATUS } : 'refused';
      if (opensSession(url, req)) return SESSION_OPENED;
      return TYPED;
    });
    const fetchFn: FetchFn = async (url, init) => {
      if (spawner.spawns.length === 1 && init?.method === 'POST' && new URL(url).pathname === '/session') {
        reached();
        await new Promise<void>((r) => { fail = r; });
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('other side closed'), { code: 'ECONNRESET' }) });
      }
      return fetcher.fn(url, init);
    };
    const server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    const first = server.ensureRunning().then(() => undefined, (e: Error) => e);
    await atSession;
    server.stop();
    await server.ensureRunning();
    expect(server.upGeneration()).toBe(2);
    fail();
    expect((await first)?.message).toMatch(/^WebDriverAgent came up but did not open a session, and that start is no longer up: WDA POST \/session request failed/);
    expect(server.upGeneration()).toBe(2);
    expect(spawner.kills).toEqual(['SIGTERM']); // start 1's, by the stop
    expect(fetcher.requests.filter((r) => r.method === 'POST').map((r) => new URL(r.url).pathname)).toEqual(['/session']); // start 2's only
    await server.keys('a');
    server.stop();
  });

  it('a second keys on the same start reuses the session', async () => {
    const { server, posts } = await keysSetup();
    await server.keys('Šťastný');
    await server.keys('O’Brien');
    expect(posts()).toEqual(['/session', '/session/S1/wda/keys', '/session/S1/wda/keys']);
    server.stop();
  });

  it('after a restart (a new WDA start) a new session is made', async () => {
    const { server, posts } = await keysSetup();
    await server.keys('Šťastný');
    server.stop();
    await server.keys('Šťastný');
    expect(posts()).toEqual(['/session', '/session/S1/wda/keys', '/session', '/session/S2/wda/keys']);
    server.stop();
  });

  // T4: batch-10's G4 (D43 gate, iOS 27.0, WDA 16.1.7): after a runner restart the old session's `/wda/keys` got HTTP 404
  // with nothing typed. tests/fixtures/wda-keys-404-invalid-session-b10.json is that body's `value.error` and
  // `value.message` as the gate recorded them ("HTTP 404 invalid session id: Session does not exist"); any other field
  // of the body (a traceback, a sessionId) was not kept. The status alone decides too: any 404 is a lost session.
  it.each([
    ['HTTP 404 "invalid session id"', 'HTTP 404 invalid session id', async () => ({ status: 404, body: { value: { error: 'invalid session id', message: 'Session does not exist' } } })],
    ['G4\'s real 404 body', 'HTTP 404 invalid session id', async () => ({ status: 404, body: JSON.parse(await readFile(new URL('../fixtures/wda-keys-404-invalid-session-b10.json', import.meta.url), 'utf8')) as unknown })],
    ['a bare HTTP 404, its body naming no "invalid session id"', 'HTTP 404 unknown command', async () => ({ status: 404, body: { value: { error: 'unknown command', message: 'Unhandled endpoint' } } })],
    ['"invalid session id" under another status', 'HTTP 500 invalid session id', async () => ({ status: 500, body: { value: { error: 'invalid session id', message: 'Session does not exist' } } })],
  ] as const)('a lost session — %s: nothing typed, no session made again, no second typing; the start given up, its port not drained', async (_what, said, lost) => {
    const answer = await lost();
    const { server, posts, spawner, exec } = await keysSetup(() => answer);
    const up = server.upGeneration();
    const err = await server.keys('hunter2').then(() => undefined, (e: Error) => e);
    expect(err?.message).toBe(
      `WDA /wda/keys typed nothing: ${said} — what answers on port ${server.port} (udid AAAA-1111) does not hold the ` +
        'session averi opened on its start of WebDriverAgent: another WebDriverAgent or another server holds the port ' +
        'now, or another client replaced that session. That start of WebDriverAgent is given up; the next call starts ' +
        `one once the port is free, or names what holds it. xcodebuild log: ${server.logPath}`,
    );
    expect(up).toBeUndefined(); // keysSetup starts nothing: the keys did
    expect(posts()).toEqual(['/session', '/session/S1/wda/keys']);
    expect(server.upGeneration()).toBeUndefined();
    expect(spawner.kills).toEqual(['SIGTERM']); // our xcodebuild killed at once
    expect(exec.calls.filter((c) => c.startsWith('lsof'))).toEqual([]); // what holds the port is not ours to kill
    server.stop();
  });

  // Two typings in flight on one start, both lost: both refused, nothing made again, the start given up once.
  it('two concurrent typings that both meet a lost session: both type nothing, no new session, one give-up', async () => {
    const { server, posts, spawner } = await keysSetup(() => ({ status: 404, body: { value: { error: 'invalid session id' } } }));
    await server.ensureRunning();
    const errs = await Promise.all([server.keys('Šťastný'), server.keys('O’Brien')].map((p) => p.then(() => undefined, (e: Error) => e)));
    for (const err of errs) expect(err?.message).toMatch(/^WDA \/wda\/keys typed nothing: HTTP 404 invalid session id — /);
    expect(posts()).toEqual(['/session', '/session/S1/wda/keys', '/session/S1/wda/keys']);
    expect(spawner.kills).toEqual(['SIGTERM']);
    server.stop();
  });

  it.each([
    ['no session id', { value: null }, 'no session id'],
    ['another session\'s id', { value: null, sessionId: 'OTHER' }, 'session "OTHER"'],
  ])('a typing answered 200 with %s is not our runner\'s: refused, the start given up', async (_what, body, carried) => {
    const { server, spawner } = await keysSetup(() => ({ status: 200, body }));
    const err = await server.keys('hunter2').then(() => undefined, (e: Error) => e);
    expect(err?.message).toBe(
      `WDA /wda/keys was answered, but not by the WebDriverAgent this session started on port ${server.port} (udid ` +
        `AAAA-1111): the answer carries ${carried}, not the session averi opened on that start — another ` +
        'WebDriverAgent or another server holds the port now, or another client replaced that session; averi\'s ' +
        'WebDriverAgent typed nothing. That start of WebDriverAgent is given up; the next call starts one once the ' +
        `port is free, or names what holds it. xcodebuild log: ${server.logPath}`,
    );
    expect(server.upGeneration()).toBeUndefined();
    expect(spawner.kills).toEqual(['SIGTERM']);
    server.stop();
  });

  it('a timeout: no retry — it may have typed part of the text; the message says so and names the port and the log', async () => {
    const { server, posts } = await keysSetup(() => 'timeout');
    const err = await server.keys('Šťastný').then(() => undefined, (e: Error) => e);
    expect(posts()).toEqual(['/session', '/session/S1/wda/keys']);
    expect(err?.message).toContain('/wda/keys did not complete');
    expect(err?.message).toContain('may have typed part of the text');
    expect(err?.message).toContain(`port ${server.port} (udid AAAA-1111)`);
    expect(err?.message).toContain(server.logPath);
    expect(err?.message).not.toContain('Šťastný');
    server.stop();
  });

  it('a lost connection mid-typing: no retry either', async () => {
    const { server, posts } = await keysSetup(() => 'reset');
    await expect(server.keys('Šťastný')).rejects.toThrow('may have typed part of the text');
    expect(posts()).toEqual(['/session', '/session/S1/wda/keys']);
    server.stop();
  });

  // A refused connection was never made: nothing reached WDA, so nothing was typed — said as such, not as a maybe.
  it('a refused /wda/keys says nothing was sent, that WebDriverAgent is not answering and that the next read restarts it', async () => {
    const { server, posts } = await keysSetup(() => 'refused');
    const err = await server.keys('Šťastný').then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/^WDA \/wda\/keys was not sent — nothing was typed: WebDriverAgent on port \d+ \(udid AAAA-1111\) does not answer \(ECONNREFUSED\); the next read restarts it once — xcodebuild log: /);
    expect(err?.message).not.toContain('may have typed');
    expect(posts()).toEqual(['/session', '/session/S1/wda/keys']);
    server.stop();
  });

  // WDA's message is NSError's description, which may hold the value escaped (`\\U0161`) or a part of
  // it — no cut of the text can be sure of it, so /wda/keys' error quotes the status and `value.error` alone.
  it.each([
    ['the value quoted whole', 'Failed to type "Šťastný": no keyboard focus'],
    ['the value escaped (NSError\'s description)', 'Error Domain=XCTDaemonErrorDomain "Failed to type \\U0160\\U0165astn\\U00fd"'],
    ['a part of the value quoted', 'typing stopped after "Šťas"'],
  ])('a 500 "invalid element state", its message %s: fails with the status and WDA\'s error alone, the port and the log', async (_what, message) => {
    const { server, posts } = await keysSetup(() => ({ status: 500, body: { value: { error: 'invalid element state', message } } }));
    const err = await server.keys('Šťastný').then(() => undefined, (e: Error) => e);
    expect(posts()).toEqual(['/session', '/session/S1/wda/keys']); // refused, not lost: sent once
    expect(err?.message).toMatch(/^WDA \/wda\/keys failed: HTTP 500 invalid element state on port \d+ \(udid AAAA-1111\) — xcodebuild log: /);
    expect(err?.message).toContain(server.logPath);
    for (const leak of ['Šťas', 'U0160', 'astn', message]) expect(err?.message).not.toContain(leak);
    expect(server.upGeneration()).toBeDefined(); // our runner answered: the start stays
    server.stop();
  });

  /** A server whose `POST /session` answers `session(n)` for its n-th making; every typing is typed. */
  async function sessionSetup(session: (n: number) => Reply) {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let made = 0;
    const fetcher = fakeFetch((url, req) => {
      if (url.endsWith('/status')) return spawner.kills.length < spawner.spawns.length ? { status: 200, body: WDA_STATUS } : 'refused';
      if (opensSession(url, req)) return session(++made);
      return TYPED;
    });
    const server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    const posts = () => fetcher.requests.filter((r) => r.method === 'POST').map((r) => new URL(r.url).pathname);
    return { server, posts, spawner };
  }

  const NO_SESSION = /^WebDriverAgent came up but did not open a session, so it was stopped and its port drained: /;

  it('a session the start cannot open, asked twice, fails the start, stopped, and no typing is sent; the next keys starts again and opens one', async () => {
    const { server, posts, spawner } = await sessionSetup((n) => (n <= 2 ? { status: 500, body: { value: { error: 'session not created' } } } : { status: 200, body: { sessionId: 'S3' } }));
    const err = await server.keys('a').then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(NO_SESSION);
    expect(err?.message).toMatch(/WDA POST \/session failed: HTTP 500 session not created on port/);
    expect(server.upGeneration()).toBeUndefined();
    expect(spawner.kills).toEqual(['SIGTERM']);
    await server.keys('b');
    expect(posts()).toEqual(['/session', '/session', '/session', '/session/S3/wda/keys']);
    expect(spawner.spawns).toHaveLength(2);
    server.stop();
  });

  // The runner answered /status a moment before, and a POST /session types nothing: one failure is asked again.
  it.each([
    ['refused with an HTTP error', { status: 500, body: { value: { error: 'session not created' } } } as const],
    ['not completed', 'timeout' as const],
  ])('a session POST %s once is asked again: the start comes up on the second, nothing killed', async (_what, first) => {
    const { server, posts, spawner } = await sessionSetup((n) => (n === 1 ? first : { status: 200, body: { sessionId: 'S2' } }));
    await server.keys('a');
    expect(posts()).toEqual(['/session', '/session', '/session/S2/wda/keys']);
    expect(server.upGeneration()).toBe(1);
    expect(spawner.kills).toEqual([]);
    server.stop();
  });

  it('a session id is read at the top of the answer, else under its value', async () => {
    const top = await sessionSetup(() => ({ status: 200, body: { sessionId: 'TOP', value: { sessionId: 'INNER' } } }));
    await top.server.keys('a');
    expect(top.posts()).toEqual(['/session', '/session/TOP/wda/keys']);
    top.server.stop();
    const inner = await sessionSetup(() => ({ status: 200, body: { value: { sessionId: 'INNER' } } }));
    await inner.server.keys('a');
    expect(inner.posts()).toEqual(['/session', '/session/INNER/wda/keys']);
    inner.server.stop();
  });

  it.each([
    ['no session id', { value: {} }],
    ['an empty session id', { sessionId: '', value: { sessionId: '' } }],
    ['a session id that is not a string', { sessionId: 7 }],
  ])('a 200 /session answer with %s fails the start naming it, and no typing is sent', async (_what, body) => {
    const { server, posts } = await sessionSetup(() => ({ status: 200, body }));
    const err = await server.keys('a').then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(NO_SESSION);
    expect(err?.message).toMatch(/WDA POST \/session failed: HTTP 200 on port \d+ \(udid AAAA-1111\) — xcodebuild log: /);
    expect(posts()).toEqual(['/session', '/session']);
    server.stop();
  });

  it('a /session request that does not complete fails the start naming the port and the log, and no typing is sent', async () => {
    const { server, posts } = await sessionSetup(() => 'timeout');
    const err = await server.keys('a').then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(NO_SESSION);
    expect(err?.message).toMatch(/WDA POST \/session request failed on port \d+ \(udid AAAA-1111\): .*timeout.* — xcodebuild log: /);
    expect((err?.cause as Error | undefined)?.cause).toBeInstanceOf(DOMException);
    expect(posts()).toEqual(['/session', '/session']);
    server.stop();
  });

  it('a session WDA refuses to make fails the start naming it, and no typing is sent', async () => {
    const { server, posts } = await sessionSetup(() => ({ status: 500, body: { value: { error: 'session not created', message: 'no' } } }));
    const err = await server.keys('Šťastný').then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/WDA POST \/session failed: HTTP 500 session not created: no on port/);
    expect(posts()).toEqual(['/session', '/session']);
    server.stop();
  });

  it('budgets: the session 10 s; the typing 2 s + 50 ms a character (by code points), about three times batch-10\'s 300 + 16 ms', async () => {
    const { server } = await keysSetup();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await server.keys('Šťastný😀');
    const budgets = timeout.mock.calls.map(([ms]) => ms);
    timeout.mockRestore();
    expect(budgets.slice(-2)).toEqual([10_000, 2_400]);
    expect(keysTimeoutMs(40)).toBe(4_000);
    server.stop();
  });

  // A179: a typing is sent only on the WDA start it found up. No look precedes a POST, so this narrows the window a
  // stranger's look (or a stop, or an exit) opens; it cannot close it (ADR 0046's A179 amendment).
  const NOT_UP = /^WDA \/wda\/keys was not sent — nothing was typed: the start of WebDriverAgent it was meant for is no longer up on port \d+ \(udid AAAA-1111\) — /;

  it('a stop() landing after keys() found WDA up sends nothing: no typing', async () => {
    const { server, posts } = await keysSetup();
    await server.ensureRunning();
    const typing = server.keys('hunter2').then(() => undefined, (e: Error) => e);
    server.stop();
    const err = await typing;
    expect(err?.message).toMatch(NOT_UP);
    expect(err?.message).toContain(server.logPath);
    expect(err?.message).not.toContain('hunter2');
    expect(posts()).toEqual(['/session']); // the start's own
  });

  it('a stop() landing while the start opens its session: the start fails as stopped — no typing sent', async () => {
    let server!: WdaServer;
    const setup = await keysSetup(() => TYPED, () => server.stop());
    server = setup.server;
    await expect(server.keys('hunter2')).rejects.toThrow(/was stopped during startup/);
    expect(setup.posts()).toEqual(['/session']);
  });

  it('a stranger seen by a look while the start opens its session: the session is not kept — no typing sent', async () => {
    let server!: WdaServer;
    let stranger = false;
    const setup = await keysSetup(() => TYPED);
    const inner = (server = setup.server, (server as unknown as { fetchFn: FetchFn }).fetchFn);
    (server as unknown as { fetchFn: FetchFn }).fetchFn = async (url, init) => {
      if (url.endsWith('/status') && stranger) return { ok: true, status: 200, json: async () => IMPOSTER_STATUS };
      if (!stranger && url.endsWith('/session') && init?.method === 'POST') {
        stranger = true;
        await (server as unknown as { runner: { look(ms: number): Promise<unknown> } }).runner.look(1_000);
      }
      return inner(url, init);
    };
    (server as unknown as { runner: { opts: { fetchFn: FetchFn } } }).runner.opts.fetchFn = (server as unknown as { fetchFn: FetchFn }).fetchFn;
    await expect(server.keys('hunter2')).rejects.toThrow(/^WDA session was opened but not kept: the start of WebDriverAgent it was meant for is no longer up on port \d+ /);
    expect(setup.posts()).toEqual(['/session']);
    expect(server.upGeneration()).toBeUndefined();
  });

  it('a lost session while the start is stopped: typed nothing, nothing made again', async () => {
    let server!: WdaServer;
    const setup = await keysSetup((_req, n) => {
      if (n === 1) server.stop();
      return { status: 404, body: { value: { error: 'invalid session id' } } };
    });
    server = setup.server;
    await expect(server.keys('hunter2')).rejects.toThrow(/^WDA \/wda\/keys typed nothing: HTTP 404 invalid session id — /);
    expect(setup.posts()).toEqual(['/session', '/session/S1/wda/keys']);
  });

  // A190: the guard is the last thing before the POST. A stop queued as the guard asks (a microtask), or one a 0 ms
  // timer set before the call brings, lands after the typing was sent: it was sent while its start was up.
  it.each([
    ['queued as a microtask at the guard\'s ask', 'ask'],
    ['set on a 0 ms timer before the call', 'timer'],
  ] as const)('a stop %s lands after /wda/keys was sent, on the start that opened its session', async (_what, when) => {
    let server!: WdaServer;
    let armed = false;
    const upAtSend: (number | undefined)[] = [];
    const setup = await keysSetup(() => {
      upAtSend.push(server.upGeneration());
      return TYPED;
    });
    server = setup.server;
    await server.ensureRunning();
    const up = server.upGeneration();
    const ask = server.upGeneration.bind(server);
    vi.spyOn(server, 'ensureRunning').mockImplementation(() => WdaServer.prototype.ensureRunning.call(server).then(() => {
      armed = when === 'ask';
    }));
    vi.spyOn(server, 'upGeneration').mockImplementation(() => {
      if (armed) {
        armed = false;
        queueMicrotask(() => server.stop());
      }
      return ask();
    });
    if (when === 'timer') setTimeout(() => server.stop(), 0);
    await server.keys('hunter2');
    expect(setup.posts()).toEqual(['/session', '/session/S1/wda/keys']);
    expect(upAtSend).toEqual([up]);
    await vi.waitFor(() => expect(ask()).toBeUndefined());
  });

  it('after shutdown() a keys is refused before any request — the session went with the server', async () => {
    const { server, posts } = await keysSetup();
    await server.keys('Šťastný');
    await server.shutdown();
    const sent = posts().length;
    await expect(server.keys('Šťastný')).rejects.toThrow('has been shut down');
    expect(posts()).toHaveLength(sent);
  });
});

describe('WdaServer.shutdown — the process-shutdown form of stop()', () => {
  // shutdown() is stop() and then the runner's drain, awaited: it returns once our port went quiet or what stayed on it
  // was killed. How the drain waits and kills: tests/adapters/wda-runner.test.ts, its WdaRunner.drain describes.
  async function started(statusAlive: () => boolean, lsofOut: string, killed: number[]) {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const fetcher = fakeFetch((url) => {
      if (url.endsWith('/status')) {
        if (spawner.spawns.length === 0) return 'refused';
        return statusAlive() ? { status: 200, body: WDA_STATUS } : 'refused';
      }
      return { status: 200, body: APP };
    });
    const execCalls: string[] = [];
    const exec: ExecFn = async (cmd, args) => {
      execCalls.push([cmd, ...args].join(' '));
      if (cmd === 'lsof') {
        if (lsofOut === '') throw new ExecError({ command: 'lsof', exitCode: 1, stderr: 'Command failed: lsof\n' });
        return { stdout: Buffer.from(lsofOut), stderr: '' };
      }
      return { stdout: Buffer.alloc(0), stderr: '' };
    };
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn,
      derivedDataPath: dd, pollIntervalMs: 5, killProcess: (pid) => { killed.push(pid); },
    });
    await server.ensureRunning();
    return { server, spawner, execCalls };
  }

  it('when xcodebuild\'s teardown takes the runner down, shutdown() returns once /status stops answering — no lsof', async () => {
    const killed: number[] = [];
    let alive = true;
    const { server, spawner, execCalls } = await started(() => alive, '', killed);
    setTimeout(() => { alive = false; }, 30); // the runner goes away shortly after the SIGTERM
    const t0 = Date.now();
    await server.shutdown();
    expect(Date.now() - t0).toBeLessThan(900);
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(execCalls.some((c) => c.startsWith('lsof'))).toBe(false);
    expect(killed).toEqual([]);
  });

  it('when the runner keeps answering past the budget, shutdown() returns once the drain SIGKILLed what listens on our port', async () => {
    const killed: number[] = [];
    const { server } = await started(() => true, '66260\n', killed);
    const t0 = Date.now();
    await server.shutdown();
    expect(killed).toEqual([66260]);
    expect(Date.now() - t0).toBeLessThan(1_200);
  }, 5_000);

  it('after shutdown() the server is terminal — ensureRunning refuses instead of respawning', async () => {
    const killed: number[] = [];
    let alive = true;
    const { server, spawner } = await started(() => alive, '', killed);
    setTimeout(() => { alive = false; }, 10);
    await server.shutdown();
    await expect(server.ensureRunning()).rejects.toThrow(/has been shut down/);
    expect(spawner.spawns).toHaveLength(1);
  });

  it('shutdown() on a server that never started sends nothing and probes nothing', async () => {
    const fetcher = fakeFetch(() => 'refused');
    const server = new WdaServer({ udid: 'AAAA-1111', fetchFn: fetcher.fn, spawnFn: fakeSpawn().fn });
    await server.shutdown();
    expect(fetcher.urls).toEqual([]);
  });
});

/**
 * One xcodebuild of ours at a time, and every port we spawned onto drained. WDA serves every route on its main queue
 * (FBWebServer.m's `setRouteQueue:dispatch_get_main_queue()`), so a /status sent while a request averi gave up on is
 * still being served waits behind it: a 1 s probe before each read could miss on a healthy server and start a second
 * xcodebuild over the first.
 */
describe('WdaServer — one server of ours, its port drained whenever we spawned onto it', () => {
  type Reply = 'refused' | 'timeout' | { status: number; body?: unknown };
  /** A lsof that lists `listeners()` (exit 1 when none), and an event log every seam writes to in order. */
  function seams(listeners: () => number[], events: string[]) {
    const exec: ExecFn = async (cmd, args) => {
      if (cmd === 'lsof') {
        events.push('lsof');
        const pids = listeners();
        if (pids.length === 0) throw new ExecError({ command: 'lsof', exitCode: 1, stderr: 'Command failed: lsof\n' });
        return { stdout: Buffer.from(pids.map((p) => `${p}\n`).join('')), stderr: '' };
      }
      return { stdout: Buffer.alloc(0), stderr: '' };
    };
    const killProcess = (pid: number, signal: NodeJS.Signals) => { events.push(`${signal} ${pid}`); };
    return { exec, killProcess };
  }

  it('a single /status miss on OUR up server starts nothing and kills nothing: a read goes straight to /source', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let missNext = false;
    const fetcher = fakeFetch((url): Reply => {
      if (url.endsWith('/status')) {
        if (spawner.spawns.length === 0) return 'refused';
        if (missNext) { missNext = false; return 'timeout'; } // queued behind a request averi gave up on
        return { status: 200, body: WDA_STATUS };
      }
      if (url.endsWith('/session')) return SESSION_OPENED;
      return { status: 200, body: APP };
    });
    const server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    await server.ensureRunning();
    const before = fetcher.urls.length;
    missNext = true;
    await expect(server.source()).resolves.toEqual(readOn(1));
    await server.keys('Šťastný');
    expect(spawner.spawns).toHaveLength(1);
    expect(spawner.kills).toEqual([]);
    expect(fetcher.urls.slice(before).filter((u) => u.endsWith('/status'))).toEqual([]);
    server.stop();
  });

  // Drained at the failure, while the port is almost surely ours: a later shutdown, or a retry's spawn, would meet
  // whatever bound it since — another averi process's WDA among them (wdaPortFor allocates per process).
  it('a start that timed out drains the port we spawned onto at the failure — a wedged listener listed and killed — and shutdown() lists nothing more', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [66260], events);
    // Our runner bound the port but never answered: every probe after the spawn times out.
    const fetcher = fakeFetch((): Reply => (spawner.spawns.length === 0 ? 'refused' : 'timeout'));
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, killProcess,
      derivedDataPath: dd, readyTimeoutMs: 40, pollIntervalMs: 5,
    });
    await expect(server.ensureRunning()).rejects.toThrow(/did not answer \/status/);
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);
    await server.shutdown();
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);
  }, 5_000);

  // openSession: the start that cannot open its session is ours (it answered /status), so its port is drained before
  // the start fails, as a start that timed out is.
  it('a start that came up but could not open its session fails only once its port is drained — a wedged runner listed and killed', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [66260], events);
    const fetcher = fakeFetch((url, req): Reply => {
      if (spawner.spawns.length === 0) return 'refused';
      if (opensSession(url, req)) return { status: 500, body: { value: { error: 'session not created' } } };
      return spawner.kills.length === 0 ? { status: 200, body: WDA_STATUS } : 'timeout'; // wedged once xcodebuild is killed
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, killProcess,
      derivedDataPath: dd, readyTimeoutMs: 5_000, pollIntervalMs: 5,
    });
    await expect(server.ensureRunning()).rejects.toThrow(/^WebDriverAgent came up but did not open a session, so it was stopped and its port drained: WDA POST \/session failed: HTTP 500 session not created/);
    expect(spawner.kills).toEqual(['SIGTERM']);
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);
    expect(server.upGeneration()).toBeUndefined();
    await server.shutdown();
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);
  }, 5_000);

  it('xcodebuild exiting before /status answered drains at the failure too; a spawn that never started (ENOENT) drains nothing', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [66260], events);
    let exited = false;
    const fetcher = fakeFetch((): Reply => {
      if (spawner.spawns.length === 0) return 'refused';
      if (!exited) {
        exited = true; // 'exit' fires once, as node's does
        spawner.children[0].exit.forEach((l) => l()); // xcodebuild gives up; its runner still holds the port
      }
      return 'timeout';
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, killProcess,
      derivedDataPath: dd, readyTimeoutMs: 5_000, pollIntervalMs: 5,
    });
    await expect(server.ensureRunning()).rejects.toThrow(/exited before WDA answered/);
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);

    const failing = fakeSpawn({ spawnError: new Error('spawn xcodebuild ENOENT') });
    const quiet: string[] = [];
    const seams2 = seams(() => [66260], quiet);
    const never = new WdaServer({
      udid: 'BBBB-2222', exec: seams2.exec, fetchFn: fakeFetch((): Reply => (failing.spawns.length === 0 ? 'refused' : 'timeout')).fn,
      spawnFn: failing.fn, killProcess: seams2.killProcess, derivedDataPath: dd, readyTimeoutMs: 5_000, pollIntervalMs: 5,
    });
    await expect(never.ensureRunning()).rejects.toThrow(/failed to start/);
    await never.shutdown();
    expect(quiet).toEqual([]);
  }, 5_000);

  it('two drains at once share one: the second shutdown() resolves only once the one lsof and SIGKILL are done', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [66260], events);
    let wedged = false;
    const fetcher = fakeFetch((): Reply => (spawner.spawns.length === 0 ? 'refused' : wedged ? 'timeout' : { status: 200, body: WDA_STATUS }));
    const server = new WdaServer({ udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, killProcess, derivedDataPath: dd, pollIntervalMs: 5 });
    await server.ensureRunning();
    wedged = true;
    const first = server.shutdown();
    const second = server.shutdown();
    await second;
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);
    await first;
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);
  }, 5_000);

  it('a /status 200 whose body is cut short is a miss, not a foreign server: the start goes on and is drained as ours', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [66260], events);
    let statusAfterSpawn = 0;
    const fn: FetchFn = async (url, init) => {
      if (spawner.spawns.length === 0) throw new Error('ECONNREFUSED');
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ value: {}, sessionId: 'S1' }) }; // the start's session
      if (url.endsWith('/status') && ++statusAfterSpawn === 1) {
        // The probe's budget ran out mid-body: undici rejects the read with the signal's reason.
        return { ok: true, status: 200, json: async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); } };
      }
      if (url.endsWith('/status') && statusAfterSpawn > 2) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      return { ok: true, status: 200, json: async () => WDA_STATUS };
    };
    const server = new WdaServer({ udid: 'AAAA-1111', exec, fetchFn: fn, spawnFn: spawner.fn, killProcess, derivedDataPath: dd, pollIntervalMs: 5 });
    await expect(server.ensureRunning()).resolves.toBeUndefined();
    expect(spawner.spawns).toHaveLength(1);
    expect(spawner.kills).toEqual([]);
    await server.shutdown(); // the port is still ours: a wedged runner on it is listed and killed
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);
  }, 5_000);

  // `ionic serve` and other dev servers default to 8100, wdaPortFor's first port, and answer every path with their page.
  it('a 200 with a complete body that is not JSON (a dev server\'s page) is a stranger: refused, no spawn, no lsof', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [4242], events);
    const fn: FetchFn = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token \'<\', "<!DOCTYPE "... is not valid JSON'); } });
    const server = new WdaServer({ udid: 'AAAA-1111', exec, fetchFn: fn, spawnFn: spawner.fn, killProcess, derivedDataPath: dd, readyTimeoutMs: 200, pollIntervalMs: 5 });
    await expect(server.ensureRunning()).rejects.toThrow(/answers \/status but is not WebDriverAgent/);
    await server.shutdown();
    expect(spawner.spawns).toEqual([]);
    expect(events).toEqual([]);
  });

  // Another averi process's WDA on the same per-process port, busy on its main queue, answers nothing in a second: a
  // spawn onto it could not bind, and the failure's drain would kill that WDA. Only a REFUSED port is spawned onto.
  it('a port held by a listener that does not answer /status (a wedged stranger) is refused: no spawn, no lsof, no kill', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [4242], events);
    const fetcher = fakeFetch((): Reply => 'timeout');
    const server = new WdaServer({ udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, killProcess, derivedDataPath: dd, readyTimeoutMs: 200, pollIntervalMs: 5 });
    const err = await server.ensureRunning().then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/^Port \d+ is held by a listener that does not answer \/status \(udid AAAA-1111\)/);
    expect(err?.message).toContain('`pkill -f WebDriverAgentRunner`');
    await server.shutdown();
    expect(spawner.spawns).toEqual([]);
    expect(events).toEqual([]);
  });

  it('a refused /wda/keys on our up server starts nothing, kills nothing and sends no /status; the next read restarts it once', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let died = false;
    const fetcher = fakeFetch((url): Reply => {
      if (spawner.spawns.length === 0) return 'refused';
      if (spawner.spawns.length === 1 && died) return 'refused'; // the runner died inside the simulator; xcodebuild lives
      if (url.endsWith('/session')) return SESSION_OPENED;
      return url.endsWith('/status') ? { status: 200, body: WDA_STATUS } : { status: 200, body: APP };
    });
    const server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    await server.keys('Šťastný');
    died = true;
    const before = fetcher.urls.length;
    await expect(server.keys('Šťastný')).rejects.toThrow(/^WDA \/wda\/keys was not sent — nothing was typed/);
    expect(fetcher.urls.slice(before).map((u) => u.replace(/^http:\/\/127\.0\.0\.1:\d+/, ''))).toEqual([`/session/${fakeSessionId(1)}/wda/keys`]);
    expect(spawner.spawns).toHaveLength(1);
    expect(spawner.kills).toEqual([]);
    await expect(server.source()).resolves.toEqual(readOn(2)); // the restart's own session
    expect(spawner.spawns).toHaveLength(2);
    expect(spawner.kills).toEqual(['SIGTERM']);
    server.stop();
    errSpy.mockRestore();
  });

  it('shutdown() while a start waits on the restart\'s drain: that start is stopped — no second xcodebuild, no typing sent', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    let oldRunner: 'answering' | 'wedged' | 'gone' = 'answering';
    const { exec, killProcess } = seams(() => (oldRunner === 'gone' ? [] : [66260]), events);
    const fetcher = fakeFetch((url): Reply => {
      if (spawner.spawns.length === 0) return 'refused';
      if (spawner.spawns.length === 1) {
        if (oldRunner === 'answering') {
          if (url.endsWith('/status')) return { status: 200, body: WDA_STATUS };
          if (url.endsWith('/session')) return SESSION_OPENED; // the start's own
          oldRunner = 'wedged';
          return 'timeout';
        }
        return oldRunner === 'wedged' ? 'timeout' : 'refused';
      }
      if (url.endsWith('/session')) return { status: 200, body: { sessionId: 'S2' } };
      return url.endsWith('/status') ? { status: 200, body: WDA_STATUS } : { status: 200, body: { value: {} } };
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5,
      killProcess: (pid, signal) => { killProcess(pid, signal); oldRunner = 'gone'; },
    });
    await server.ensureRunning();
    const reading = server.source().then(() => 'read', (e: Error) => e.message);
    while (spawner.kills.length === 0) await new Promise((r) => setTimeout(r, 2));
    const typing = server.keys('hello').then(() => 'typed', (e: Error) => e.message); // parks on the drain
    await new Promise((r) => setTimeout(r, 10));
    await server.shutdown();
    expect(await typing).toMatch(/stopped during startup|has been shut down/);
    expect(await reading).toMatch(/has been shut down/);
    await new Promise((r) => setTimeout(r, 30));
    expect(spawner.spawns).toHaveLength(1);
    expect(fetcher.urls.filter((u) => u.includes('/wda/keys'))).toEqual([]);
    expect(fetcher.urls.filter((u) => u.endsWith('/session'))).toHaveLength(1); // the first start's own, none after
    errSpy.mockRestore();
  }, 5_000);

  it('a foreign server mid-poll, then shutdown(): nothing more is probed, listed or killed — the port is a stranger\'s', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [66260], events);
    const fetcher = fakeFetch((): Reply => (spawner.spawns.length === 0 ? 'refused' : { status: 200, body: IMPOSTER_STATUS }));
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, killProcess,
      derivedDataPath: dd, readyTimeoutMs: 5_000, pollIntervalMs: 5,
    });
    await expect(server.ensureRunning()).rejects.toThrow(/not WebDriverAgent/);
    const probed = fetcher.urls.length;
    await server.shutdown();
    expect(fetcher.urls).toHaveLength(probed);
    expect(events).toEqual([]);
  });

  it('a /source body that cannot be read fails naming the port, the udid and the log — and restarts nothing', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const fn: FetchFn = async (url, init) => {
      if (url.endsWith('/status')) {
        if (spawner.spawns.length === 0) throw new Error('ECONNREFUSED');
        return { ok: true, status: 200, json: async () => WDA_STATUS };
      }
      if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ value: {}, sessionId: 'S1' }) }; // the start's session
      return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } };
    };
    const server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    const err = await server.source().then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/^WDA \/source answered but its body could not be read \(Unexpected end of JSON input\) on port \d+ \(udid AAAA-1111\) — xcodebuild log: /);
    expect(err?.message).toContain(server.logPath);
    expect(err?.cause).toBeInstanceOf(SyntaxError);
    expect(spawner.spawns).toHaveLength(1);
    expect(spawner.kills).toEqual([]);
    server.stop();
  });

  it('the one restart drains the old runner\'s port before it respawns: a wedged runner is killed first, then one new xcodebuild, shared by a read that came during the drain', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData(true);
    const events: string[] = [];
    let oldRunner: 'answering' | 'wedged' | 'gone' = 'answering';
    const base = fakeSpawn();
    const spawnFn: typeof base.fn = (cmd, args, o) => {
      events.push('spawn');
      const child = base.fn(cmd, args, o);
      return { ...child, kill: (signal) => { events.push(signal ?? 'SIGTERM'); return child.kill(signal); } };
    };
    const { exec, killProcess } = seams(() => (oldRunner === 'gone' ? [] : [66260]), events);
    const fetcher = fakeFetch((url): Reply => {
      if (base.spawns.length === 0) return 'refused';
      if (base.spawns.length === 1) {
        if (oldRunner === 'answering') {
          if (url.endsWith('/status')) return { status: 200, body: WDA_STATUS };
          if (url.endsWith('/session')) return SESSION_OPENED; // the start's own
          oldRunner = 'wedged'; // the first /source wedges it: from here on it accepts and never answers
          return 'timeout';
        }
        return oldRunner === 'wedged' ? 'timeout' : 'refused';
      }
      return url.endsWith('/status') ? { status: 200, body: WDA_STATUS } : { status: 200, body: APP };
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn, derivedDataPath: dd, pollIntervalMs: 5,
      killProcess: (pid, signal) => { killProcess(pid, signal); oldRunner = 'gone'; },
    });
    const first = server.source();
    // A read that comes while the restart drains waits for the drain too, and shares the restart's one start.
    while (!events.includes('SIGTERM')) await new Promise((r) => setTimeout(r, 2));
    const second = server.source();
    await expect(first).resolves.toEqual(readOn(2)); // the restart's own session
    await expect(second).resolves.toEqual(readOn(2));
    expect(events).toEqual(['spawn', 'SIGTERM', 'lsof', 'SIGKILL 66260', 'spawn']);
    server.stop();
    errSpy.mockRestore();
  }, 5_000);

  /**
   * Our runner wedges on the first /source; what the SIGKILL of its listener does is the case's: frees the port
   * `lagMs` later (a SIGKILL is asynchronous: the socket closes on the process's teardown), or never reaches it
   * because lsof cannot list it.
   */
  async function restartCase(opts: { lagMs: number; lsofFails?: boolean }) {
    const { dd } = await tempDerivedData(true);
    const events: string[] = [];
    let oldRunner: 'answering' | 'wedged' | 'gone' = 'answering';
    const base = fakeSpawn();
    const spawnFn: typeof base.fn = (cmd, args, o) => {
      events.push('spawn');
      const child = base.fn(cmd, args, o);
      return { ...child, kill: (signal) => { events.push(signal ?? 'SIGTERM'); return child.kill(signal); } };
    };
    const exec: ExecFn = async (cmd) => {
      if (cmd !== 'lsof') return { stdout: Buffer.alloc(0), stderr: '' };
      events.push('lsof');
      if (opts.lsofFails) throw new ExecError({ command: 'lsof', exitCode: null, stderr: 'lsof timed out', timedOut: true });
      return { stdout: Buffer.from('66260\n'), stderr: '' };
    };
    const fetcher = fakeFetch((url): Reply => {
      if (base.spawns.length === 0) return 'refused';
      if (base.spawns.length === 1) {
        if (oldRunner === 'answering') {
          if (url.endsWith('/status')) return { status: 200, body: WDA_STATUS };
          if (url.endsWith('/session')) return SESSION_OPENED; // the start's own
          oldRunner = 'wedged';
          return 'timeout';
        }
        return oldRunner === 'wedged' ? 'timeout' : 'refused';
      }
      return url.endsWith('/status') ? { status: 200, body: WDA_STATUS } : { status: 200, body: APP };
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn, derivedDataPath: dd, pollIntervalMs: 5,
      killProcess: (pid, signal) => {
        events.push(`${signal} ${pid}`);
        setTimeout(() => { oldRunner = 'gone'; }, opts.lagMs);
      },
    });
    return { server, events, spawns: base.spawns };
  }

  it.each([50, 250])('the restart waits for the SIGKILL to free the port: a kill that lands %i ms later still gets its one respawn', async (lagMs) => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { server, events } = await restartCase({ lagMs });
    await expect(server.source()).resolves.toEqual(readOn(2)); // the restart's own session
    expect(events).toEqual(['spawn', 'SIGTERM', 'lsof', 'SIGKILL 66260', 'spawn']);
    server.stop();
    errSpy.mockRestore();
  }, 5_000);

  it('a port our own drain could not free is said as ours — never another session\'s — and nothing is respawned onto it', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { server, events, spawns } = await restartCase({ lagMs: 0, lsofFails: true });
    const err = await server.source().then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/^Port \d+ is still held by this session's WebDriverAgent \(udid AAAA-1111\): averi stopped it/);
    expect(err?.message).toContain('`pkill -f WebDriverAgentRunner`');
    expect(err?.message).not.toContain('another averi session');
    expect(spawns).toHaveLength(1);
    expect(events).toEqual(['spawn', 'SIGTERM', 'lsof']);
    server.stop();
    errSpy.mockRestore();
  }, 5_000);

  it('our own leftover runner (xcodebuild exited, the runner wedged on the port) is drained at the exit and replaced, not refused as a stranger', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    let runner: 'up' | 'wedged' | 'gone' = 'up';
    const { exec, killProcess } = seams(() => (runner === 'gone' ? [] : [66260]), events);
    const fetcher = fakeFetch((url): Reply => {
      if (spawner.spawns.length === 0) return 'refused';
      if (spawner.spawns.length === 1 && runner !== 'up') return runner === 'wedged' ? 'timeout' : 'refused';
      return url.endsWith('/status') ? { status: 200, body: WDA_STATUS } : { status: 200, body: APP };
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5,
      killProcess: (pid, signal) => { killProcess(pid, signal); runner = 'gone'; },
    });
    await server.ensureRunning();
    runner = 'wedged';
    spawner.children[0].exit.forEach((l) => l()); // xcodebuild exits; its runner stays on the port, wedged
    expect(server.upGeneration()).toBeUndefined();
    await expect(server.source()).resolves.toEqual(readOn(2)); // the new start's own session
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);
    expect(spawner.spawns).toHaveLength(2);
    server.stop();
  }, 5_000);

  it('our xcodebuild exiting drains its port at the exit — a runner still ANSWERING is killed then, with no read — and the next read spawns onto the freed port', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    let runner: 'up' | 'gone' = 'up';
    const { exec, killProcess } = seams(() => (runner === 'gone' ? [] : [66260]), events);
    const fetcher = fakeFetch((url): Reply => {
      if (spawner.spawns.length === 0) return 'refused';
      if (spawner.spawns.length === 1 && runner === 'gone') return 'refused';
      return url.endsWith('/status') ? { status: 200, body: WDA_STATUS } : { status: 200, body: APP };
    });
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5,
      killProcess: (pid, signal) => { killProcess(pid, signal); runner = 'gone'; },
    });
    await server.ensureRunning();
    spawner.children[0].exit.forEach((l) => l()); // xcodebuild exits; its runner stays and keeps answering
    expect(server.upGeneration()).toBeUndefined();
    while (!events.includes('SIGKILL 66260')) await new Promise((r) => setTimeout(r, 5)); // no read asked for it
    await expect(server.source()).resolves.toEqual(readOn(2)); // the new start's own session
    expect(events).toEqual(['lsof', 'SIGKILL 66260']);
    expect(spawner.spawns).toHaveLength(2);
    server.stop();
  }, 5_000);

  // /status names no process: our leftover and another averi process's WDA on the same per-process port look alike, so
  // a read never drains a WebDriverAgent it finds — only the exit of our own xcodebuild does, while the port is ours.
  it('another WebDriverAgent that binds the port after our xcodebuild exited and was drained is refused, never killed', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    let holder: 'none' | 'ours' | 'theirs' = 'none';
    const { exec, killProcess } = seams(() => (holder === 'none' ? [] : [7777]), events);
    const fetcher = fakeFetch((url): Reply => {
      if (holder === 'none') return 'refused';
      return url.endsWith('/status') ? { status: 200, body: WDA_STATUS } : { status: 200, body: { value: { from: holder }, sessionId: null } };
    });
    const spawnFn: typeof spawner.fn = (cmd, args, o) => { const child = spawner.fn(cmd, args, o); holder = 'ours'; return child; };
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn, derivedDataPath: dd, pollIntervalMs: 5,
      killProcess: (pid, signal) => { killProcess(pid, signal); holder = 'none'; },
    });
    await server.ensureRunning();
    holder = 'none'; // our xcodebuild exits and takes its runner along
    spawner.children[0].exit.forEach((l) => l());
    await new Promise((r) => setTimeout(r, 20)); // the exit's drain finds the port refused
    holder = 'theirs'; // another averi process's WDA binds the freed port
    await expect(server.source()).rejects.toThrow(/this session did not start it/);
    await server.shutdown();
    expect(events).toEqual([]);
    expect(holder).toBe('theirs');
    expect(spawner.spawns).toHaveLength(1);
  }, 5_000);

  it('a stranger on the port after our runner died is disowned by source()\'s probes: the restart lists and kills nothing and refuses it', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [4242], events);
    let stranger = false;
    const fetcher = fakeFetch((url): Reply => {
      if (spawner.spawns.length === 0) return 'refused';
      if (stranger) return url.endsWith('/status') ? { status: 200, body: IMPOSTER_STATUS } : 'refused';
      return url.endsWith('/status') ? { status: 200, body: WDA_STATUS } : { status: 200, body: APP };
    });
    const server = new WdaServer({ udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, killProcess, derivedDataPath: dd, pollIntervalMs: 5 });
    await server.ensureRunning();
    stranger = true; // our runner died inside the simulator; another server bound the port
    await expect(server.source()).rejects.toThrow(/answers \/status but is not WebDriverAgent/);
    await server.shutdown();
    expect(events).toEqual([]);
    expect(spawner.spawns).toHaveLength(1);
    errSpy.mockRestore();
  }, 5_000);

  it('a stranger on the port after our xcodebuild exited is refused and disowned, never drained: nothing listed or killed, even by shutdown()', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [4242], events);
    let stranger = false;
    const fetcher = fakeFetch((url): Reply => {
      if (spawner.spawns.length === 0) return 'refused';
      if (stranger) return { status: 200, body: IMPOSTER_STATUS };
      return url.endsWith('/status') ? { status: 200, body: WDA_STATUS } : { status: 200, body: APP };
    });
    const server = new WdaServer({ udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, killProcess, derivedDataPath: dd, pollIntervalMs: 5 });
    await server.ensureRunning();
    stranger = true;
    spawner.children[0].exit.forEach((l) => l()); // our xcodebuild is gone, and a dev server holds the port
    await expect(server.source()).rejects.toThrow(/answers \/status but is not WebDriverAgent/);
    await server.shutdown();
    expect(events).toEqual([]);
    expect(spawner.spawns).toHaveLength(1);
  }, 5_000);

  // ADR 0046's A173 amendment: a stranger's look kills our xcodebuild, so nothing of ours reads as up and no route is
  // sent to the stranger afterwards; a call that needs WDA starts it, and the start's claim refuses the port.
  it('a stranger seen after the one restart came up: nothing reads as up, and nothing but /status reaches it afterwards', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [4242], events);
    let dead = false; // the first runner died: its port refuses
    let stranger = false; // another server took the port after the restart's runner came up
    const fetcher = fakeFetch((url, req): Reply => {
      if (stranger) return url.endsWith('/status') ? { status: 200, body: IMPOSTER_STATUS } : { status: 200, body: { value: {} } };
      if (spawner.spawns.length === 0 || (spawner.spawns.length === 1 && dead)) return 'refused';
      if (opensSession(url, req)) return SESSION_OPENED; // each start's own
      if (url.endsWith('/status')) return { status: 200, body: WDA_STATUS };
      if (spawner.spawns.length === 1) dead = true;
      else stranger = true;
      return 'refused';
    });
    const server = new WdaServer({ udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, killProcess, derivedDataPath: dd, pollIntervalMs: 5 });
    await expect(server.source()).rejects.toThrow(/the server was restarted once and still does not answer/);
    expect(spawner.spawns).toHaveLength(2);
    expect(spawner.kills).toEqual(['SIGTERM', 'SIGTERM']); // the first by the restart, the second at the stranger's look
    expect(server.upGeneration()).toBeUndefined();
    const sent = fetcher.requests.length;
    await expect(server.quickSourceIfUp()).resolves.toBeUndefined();
    await expect(server.keys('hunter2')).rejects.toThrow(/answers \/status but is not WebDriverAgent/);
    expect(fetcher.requests.slice(sent).map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(['GET /status']);
    expect(spawner.spawns).toHaveLength(2);
    await server.shutdown();
    expect(events).toEqual([]);
    errSpy.mockRestore();
  }, 5_000);

  it('a call made while source()\'s second probe is out, after the first met a stranger, sends the stranger nothing but /status', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const events: string[] = [];
    const { exec, killProcess } = seams(() => [4242], events);
    let stranger = false;
    const fetcher = fakeFetch((url, req): Reply => {
      if (spawner.spawns.length === 0) return 'refused';
      if (stranger) return url.endsWith('/status') ? { status: 200, body: IMPOSTER_STATUS } : { status: 200, body: { value: {} } };
      if (opensSession(url, req)) return SESSION_OPENED; // the start's own
      if (url.endsWith('/status')) return { status: 200, body: WDA_STATUS };
      stranger = true; // our runner died inside the simulator; a dev server took the port
      return 'refused';
    });
    let strangerLooks = 0;
    let release!: () => void;
    let reached!: () => void;
    const atSecondProbe = new Promise<void>((r) => { reached = r; });
    const fetchFn: FetchFn = async (url, init) => {
      if (stranger && url.endsWith('/status') && ++strangerLooks === 2) {
        reached();
        await new Promise<void>((r) => { release = r; });
      }
      return fetcher.fn(url, init);
    };
    const server = new WdaServer({ udid: 'AAAA-1111', exec, fetchFn, spawnFn: spawner.fn, killProcess, derivedDataPath: dd, pollIntervalMs: 5 });
    await server.ensureRunning();
    const read = server.source().then(() => undefined, (e: Error) => e);
    await atSecondProbe;
    expect(server.upGeneration()).toBeUndefined();
    expect(spawner.kills).toEqual(['SIGTERM']);
    const sent = fetcher.requests.length;
    await expect(server.keys('hunter2')).rejects.toThrow(/answers \/status but is not WebDriverAgent/);
    expect(fetcher.requests.slice(sent).map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(['GET /status']);
    release();
    expect((await read)?.message).toMatch(/answers \/status but is not WebDriverAgent/);
    expect(fetcher.requests.filter((r) => r.method === 'POST').map((r) => new URL(r.url).pathname)).toEqual(['/session']); // the start's own
    expect(spawner.spawns).toHaveLength(1);
    await server.shutdown();
    expect(events).toEqual([]);
    errSpy.mockRestore();
  }, 5_000);

  it('a stop() landing while the ready look that WebDriverAgent answers is out fails the start: never up', async () => {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    let server: WdaServer | undefined;
    const fetcher = fakeFetch((): Reply => {
      if (spawner.spawns.length === 0) return 'refused';
      server!.stop();
      return { status: 200, body: WDA_STATUS };
    });
    server = new WdaServer({ udid: 'AAAA-1111', exec: fakeExec().fn, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    await expect(server.ensureRunning()).rejects.toThrow('WdaServer for AAAA-1111 was stopped during startup');
    expect(server.upGeneration()).toBeUndefined();
    expect(spawner.kills).toEqual(['SIGTERM']);
  }, 5_000);

  // The first build takes minutes; the port is asked again just before the spawn.
  it.each([
    ['a WebDriverAgent that began answering', { status: 200, body: WDA_STATUS } as const, /this session did not start it/],
    ['a listener that holds it without answering', 'timeout' as const, /^Port \d+ is held by a listener that does not answer \/status/],
  ])('a port taken during the first build (%s) is refused before the spawn: nothing spawned, listed or killed', async (_what, reply, refusal) => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd, products } = await tempDerivedData();
    let built = false;
    const events: string[] = [];
    const lsofSeams = seams(() => [4242], events);
    const exec: ExecFn = async (cmd, args) => {
      if (cmd === 'xcodebuild' && args[0] === 'build-for-testing') {
        await mkdir(products, { recursive: true });
        await writeFile(join(products, 'WebDriverAgentRunner_iphonesimulator26.5-arm64.xctestrun'), '');
        built = true;
      }
      return lsofSeams.exec(cmd, args);
    };
    const spawner = fakeSpawn();
    const fetcher = fakeFetch((): Reply => (built ? reply : 'refused'));
    const server = new WdaServer({
      udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, killProcess: lsofSeams.killProcess,
      derivedDataPath: dd, readyTimeoutMs: 200, pollIntervalMs: 5,
    });
    await expect(server.ensureRunning()).rejects.toThrow(refusal);
    expect(built).toBe(true);
    expect(spawner.spawns).toEqual([]);
    expect(events).toEqual([]);
    errSpy.mockRestore();
  }, 5_000);
});

describe('WdaServer.stop', () => {
  it('tolerates never having started', () => {
    expect(() => new WdaServer({ udid: 'AAAA-1111' }).stop()).not.toThrow();
  });
});
