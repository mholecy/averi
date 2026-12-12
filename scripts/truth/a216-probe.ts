import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { exec as averiExec, ExecError } from '../../src/adapters/exec.js';
import { WdaServer, type FetchFn, type SpawnFn } from '../../src/adapters/wda.js';
import { WdaRunner } from '../../src/adapters/wda-runner.js';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import { detectXcodeEnv, simctl as averiSimctl } from '../../src/adapters/xcode-env.js';
import { keyboardInTree } from '../../src/ui-tree/soft-keyboard.js';
import { monotonicNow } from '../../src/util/clock.js';
import { errorMessage } from '../../src/util/error-message.js';
import { isMain } from '../is-main.js';
import { Calls, type CallResult, type Run } from './batch/bounded.js';
import { readProtected, backup, compare, restore } from './batch/ios-domains.js';
import { domainLabels, type ProtectedRead } from './batch/ios-defaults.js';
import { dismissOpenIn, health, IosSim, killLabWda, endCompanion, WDA_EXIT_WAIT_MS } from './batch/ios-lab.js';
import { LSOF_ARGV, portOf, wdaKillPatterns } from './batch/lab-lines.js';
import { nodeProcess } from './batch/proc.js';
import { IosLab, LAB_APP, LAB_WDA_DERIVED_DATA, LAB_WDA_PORT, pause } from './lab-device.js';

/**
 * The device batch for backlog rows A216, A218 and A214 on the lab simulator (scripts/truth/lab-device.ts's guard: an
 * `averi-lab …` simulator only), run by the owner outside the agent's sandbox. Every phase writes JSON under `--out`
 * and a line to its summary.txt:
 *
 * - A214: a throwaway simulator created and never booted, `simctl appinfo` on it (stderr and exit code verbatim, and
 *   the line src/adapters/exec.ts#ExecError.causeFirst makes of it), then deleted and proven gone; appinfo of a bundle
 *   the lab simulator does not hold, for comparison. The lab simulator is never shut down.
 * - A216: starts of src/adapters/wda.ts#WdaServer (each opens its session) interleaved with starts of
 *   src/adapters/wda-runner.ts#WdaRunner alone (no `POST /session`, as before A191): their times, `/source`,
 *   `/wda/activeAppInfo` and `/status` read on each, every answer's session id, refusals and session-open failures
 *   counted; the live answers recorded; the keyboard band on a fresh start with nothing typed (form-keyboard focuses
 *   its field itself); non-ASCII typing after a read that restarted WebDriverAgent; live.ts's k1/k2 and dismissal
 *   cases on WDA.
 * - A218: drags with their touch-down at several heights near the home indicator, by idb (`idb ui swipe`, averi's
 *   stroke) and by WebDriverAgent (W3C actions), each from a fresh launch of the lab's `open` cell; after each, the
 *   app in front (`/wda/activeAppInfo`) and whether the app saw the touch begin (the lab's `touch` events).
 *
 * The simulator's three keyboard and accessibility domains are backed up before the first change and put back after
 * (scripts/truth/batch/ios-domains.ts), the lab's WebDriverAgent ended and port 8120 proven free; `--putback` does only
 * that, from the state file a killed run left. Exit 0 when every phase ran and everything was put back, else 1.
 *
 *   node --import tsx scripts/truth/a216-probe.ts --udid <lab simulator> --out <dir> [--putback]
 */

const { values } = parseArgs({ options: { udid: { type: 'string' }, out: { type: 'string' }, putback: { type: 'boolean' } } });
const LAB = LAB_APP.native.bundle;
/** Past this the phases left are skipped and the run goes to the put-back (the owner's bound is about 20 minutes). */
const DEADLINE_MS = 17 * 60_000;
const STARTS_EACH = 3;
const SOURCE_READS = 5;
const ACTIVE_READS = 3;
/** The heights a drag touches down at (402x874: the home indicator's zone starts at 840, ADR 0010's A201 amendment). */
const ZONE_YS = [820, 830, 836, 840, 845, 860] as const;
/** After a drag, before the app in front is read: SpringBoard's home animation. */
const SETTLE_MS = 1500;
const LIVE_SECS = 300;

interface Logged {
  phase: string;
  at: number;
  method: string;
  route: string;
  ms: number;
  status?: number;
  sessionId?: string | null;
  error?: string;
}

const t0 = monotonicNow();
const since = (): number => monotonicNow() - t0;
let phase = 'setup';
const fetchLog: Logged[] = [];
/** The raw text of the last answer per route, for the fixtures. */
const lastText = new Map<string, string>();
let spawns = 0;

/** fetch with each request logged: its route, time, status and the session id its body carries. */
const loggedFetch: FetchFn = async (url, init) => {
  const route = new URL(url).pathname + new URL(url).search;
  const entry: Logged = { phase, at: since(), method: init?.method ?? 'GET', route, ms: 0 };
  const start = performance.now();
  try {
    const res = await fetch(url, init);
    const text = await res.text();
    entry.ms = Math.round(performance.now() - start);
    entry.status = res.status;
    let body: unknown;
    try {
      body = JSON.parse(text);
      const sid = (body as { sessionId?: unknown } | null)?.sessionId;
      entry.sessionId = typeof sid === 'string' ? sid : sid === null ? null : undefined;
    } catch {
      body = undefined;
    }
    lastText.set(`${entry.method} ${new URL(url).pathname}`, text);
    return { ok: res.ok, status: res.status, json: async () => (body === undefined ? JSON.parse(text) : body) };
  } catch (e) {
    entry.ms = Math.round(performance.now() - start);
    entry.error = errorMessage(e);
    throw e;
  } finally {
    fetchLog.push(entry);
  }
};

const countedSpawn: SpawnFn = (cmd, args, opts) => {
  spawns++;
  return nodeSpawn(cmd, args, opts);
};

/** What the WdaServer calls of this run threw, classified (A216's counts). */
const thrown: { phase: string; what: string; kind: 'refusal' | 'session-open' | 'other' }[] = [];
function classify(e: unknown): void {
  const what = errorMessage(e);
  const kind = /was answered, but not by/.test(what) ? 'refusal' : /did not open a session/.test(what) ? 'session-open' : 'other';
  thrown.push({ phase, what: what.slice(0, 600), kind });
}

/** console.error lines while the run lasts (WdaServer's restart line among them). */
const stderrLines: { phase: string; at: number; line: string }[] = [];
const origError = console.error.bind(console);
console.error = (...a: unknown[]) => {
  stderrLines.push({ phase, at: since(), line: a.map(String).join(' ') });
  origError(...a);
};

const summary: string[] = [];
const say = (line: string): void => {
  summary.push(line);
  origError(`[${(since() / 1000).toFixed(1)}s] ${line}`);
};

function writeJson(out: string, rel: string, data: unknown): void {
  const path = join(out, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

const timed = async <T>(f: () => Promise<T>): Promise<{ ms: number; value: T }> => {
  const s = performance.now();
  const value = await f();
  return { ms: Math.round(performance.now() - s), value };
};

const stats = (xs: number[]): { n: number; min: number; median: number; max: number } | undefined => {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return { n: s.length, min: s[0], median: s[Math.floor((s.length - 1) / 2)], max: s.at(-1)! };
};

const newServer = (udid: string): WdaServer =>
  new WdaServer({ udid, port: LAB_WDA_PORT, derivedDataPath: LAB_WDA_DERIVED_DATA, fetchFn: loggedFetch, spawnFn: countedSpawn });

/** The lab WebDriverAgent's newest xctestrun, as WdaServer finds it; undefined when it was never built. */
function labXctestrun(): string | undefined {
  const products = join(LAB_WDA_DERIVED_DATA, 'Build', 'Products');
  if (!existsSync(products)) return undefined;
  const runs = readdirSync(products).filter((e) => e.startsWith('WebDriverAgentRunner_iphonesimulator') && e.endsWith('.xctestrun'));
  runs.sort((a, b) => statSync(join(products, b)).mtimeMs - statSync(join(products, a)).mtimeMs);
  return runs.length === 0 ? undefined : join(products, runs[0]);
}

const portRead = async (run: Run) => portOf(await run('lsof', LSOF_ARGV, { secs: 10 }));

/** The lab's WebDriverAgent ended and port 8120 read free, or why not. */
async function endWda(run: Run, udid: string): Promise<string | undefined> {
  const k = await killLabWda({ run, udid, wait: pause });
  if (k.port.state !== 'free') return `port ${LAB_WDA_PORT} not free: ${JSON.stringify(k.port)} ${k.whys.join('; ')}`;
  return undefined;
}

// ------------------------------------------------------------------------------------------------ A214

async function a214(run: Run, udid: string, out: string): Promise<boolean> {
  phase = 'a214';
  const list = JSON.parse((await run('xcrun', ['simctl', 'list', 'devices', '-j'])).out) as { devices: Record<string, { udid: string; deviceTypeIdentifier?: string }[]> };
  let runtime: string | undefined;
  let deviceType: string | undefined;
  for (const [rt, ds] of Object.entries(list.devices)) {
    const d = ds.find((x) => x.udid === udid);
    if (d !== undefined) [runtime, deviceType] = [rt, d.deviceTypeIdentifier];
  }
  if (runtime === undefined || deviceType === undefined) {
    say(`A214: FAIL — the lab simulator's runtime or device type not read`);
    return false;
  }
  const name = `a214-throwaway-${process.pid}`;
  const made = await run('xcrun', ['simctl', 'create', name, deviceType, runtime]);
  const thr = made.out.trim();
  if (made.code !== 0 || !/^[0-9A-F-]{36}$/i.test(thr)) {
    say(`A214: FAIL — simctl create: exit ${made.code} ${made.err.trim()}`);
    return false;
  }
  const result: Record<string, unknown> = { throwaway: { name, udid: thr, runtime, deviceType } };
  try {
    const state = JSON.parse((await run('xcrun', ['simctl', 'list', 'devices', '-j'])).out) as { devices: Record<string, { udid: string; state: string }[]> };
    result.throwawayState = Object.values(state.devices).flat().find((d) => d.udid === thr)?.state;
    const raw: unknown[] = [];
    for (const bundle of [LAB, 'com.apple.mobilesafari']) {
      for (let i = 0; i < 2; i++) {
        const s = performance.now();
        const r: CallResult = await run('xcrun', ['simctl', 'appinfo', thr, bundle], { secs: 30 });
        raw.push({ bundle, code: r.code, timedOut: r.timedOut, ms: Math.round(performance.now() - s), stdout: r.out, stderr: r.err });
      }
    }
    result.raw = raw;
    // What averi's own call (src/adapters/ios.ts#IosAdapter's appinfo: xcode-env.ts#simctl, 10 s) throws and says.
    try {
      await averiSimctl(averiExec, ['appinfo', thr, LAB], 10_000);
      result.averi = { threw: false };
    } catch (e) {
      result.averi = e instanceof ExecError ? { threw: true, message: e.message, causeFirst: e.causeFirst(), timedOut: e.timedOut } : { threw: true, message: errorMessage(e) };
    }
    // A bundle the booted lab simulator does not hold: read only.
    const s = performance.now();
    const missing = await run('xcrun', ['simctl', 'appinfo', udid, 'dev.averi.not-installed'], { secs: 30 });
    result.bootedMissingBundle = { code: missing.code, ms: Math.round(performance.now() - s), stdout: missing.out, stderr: missing.err };
  } finally {
    const del = await run('xcrun', ['simctl', 'delete', thr]);
    const after = JSON.parse((await run('xcrun', ['simctl', 'list', 'devices', '-j'])).out) as { devices: Record<string, { udid: string }[]> };
    const gone = !Object.values(after.devices).flat().some((d) => d.udid === thr);
    result.deleted = { code: del.code, err: del.err, gone };
    writeJson(out, 'a214/a214.json', result);
  }
  const first = (result.raw as { code: number; stderr: string; ms: number }[])[0];
  say(`A214: appinfo on a shut-down simulator exit ${first.code} in ${first.ms} ms; stderr ${JSON.stringify(first.stderr.trim())}; averi says ${JSON.stringify((result.averi as { causeFirst?: string }).causeFirst?.split('\n')[0])}; throwaway deleted: ${(result.deleted as { gone: boolean }).gone}`);
  return (result.deleted as { gone: boolean }).gone;
}

// ------------------------------------------------------------------------------------------------ A216

interface StartRecord {
  kind: 'a191' | 'pre-a191';
  startMs: number;
  readyMs?: number;
  sessionPostMs?: number;
  sessionId?: string | null;
  sourceMs: number[];
  activeMs: number[];
  statusMs: number[];
  carried: (string | null | undefined)[];
  error?: string;
}

/** One A191 start (WdaServer: up, then `POST /session`), the lab on `open`, its reads timed. */
async function a191Start(udid: string, lab: IosLab, out: string, record: boolean): Promise<StartRecord> {
  const server = newServer(udid);
  const from = fetchLog.length;
  const rec: StartRecord = { kind: 'a191', startMs: 0, sourceMs: [], activeMs: [], statusMs: [], carried: [] };
  try {
    rec.startMs = (await timed(() => server.ensureRunning())).ms;
    const mine = fetchLog.slice(from);
    const post = mine.find((e) => e.method === 'POST' && e.route === '/session');
    rec.sessionPostMs = post?.ms;
    rec.sessionId = post?.sessionId ?? (post === undefined ? undefined : (JSON.parse(lastText.get('POST /session') ?? '{}') as { value?: { sessionId?: string } }).value?.sessionId);
    const firstUp = mine.find((e) => e.route === '/status' && e.status === 200);
    rec.readyMs = firstUp === undefined ? undefined : firstUp.at - mine[0].at + firstUp.ms;
    await lab.launch('open');
    for (let i = 0; i < ACTIVE_READS; i++) {
      const r = await timed(() => server.activeAppInfo());
      rec.activeMs.push(r.ms);
      rec.carried.push((r.value as { sessionId?: string | null }).sessionId);
    }
    if (record) writeFileSync(join(out, 'a216/live-activeappinfo.json'), lastText.get('GET /wda/activeAppInfo') ?? '');
    for (let i = 0; i < SOURCE_READS; i++) {
      const r = await timed(() => server.source());
      rec.sourceMs.push(r.ms);
      rec.carried.push((r.value as { sessionId?: string | null }).sessionId);
    }
    if (record) writeFileSync(join(out, 'a216/live-source-open.json'), lastText.get('GET /source') ?? '');
    const st = await timed(() => loggedFetch(`http://127.0.0.1:${LAB_WDA_PORT}/status`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()));
    rec.statusMs.push(st.ms);
    rec.carried.push((st.value as { sessionId?: string | null }).sessionId);
    if (record) writeFileSync(join(out, 'a216/live-status.json'), lastText.get('GET /status') ?? '');
  } catch (e) {
    classify(e);
    rec.error = errorMessage(e).slice(0, 600);
  } finally {
    await server.shutdown();
  }
  return rec;
}

/** One start as before A191: the runner alone (claim, spawn, ready), no session; the same reads, raw. */
async function preStart(udid: string, lab: IosLab): Promise<StartRecord> {
  const rec: StartRecord = { kind: 'pre-a191', startMs: 0, sourceMs: [], activeMs: [], statusMs: [], carried: [] };
  const xctestrun = labXctestrun();
  if (xctestrun === undefined) return { ...rec, error: 'no lab WebDriverAgent build' };
  const runner = new WdaRunner({
    udid,
    port: LAB_WDA_PORT,
    logPath: join(tmpdir(), `averi-wda-${udid}-pre.log`),
    exec: averiExec,
    fetchFn: loggedFetch,
    spawnFn: countedSpawn,
    killProcess: (pid, signal) => process.kill(pid, signal),
    readyTimeoutMs: 60_000,
    pollIntervalMs: 500,
  });
  const none = (): void => {};
  const base = `http://127.0.0.1:${LAB_WDA_PORT}`;
  const get = async (route: string, ms: number) => (await loggedFetch(`${base}${route}`, { signal: AbortSignal.timeout(ms) })).json();
  try {
    rec.startMs = (
      await timed(async () => {
        await runner.claimFree();
        const env = await detectXcodeEnv(averiExec);
        const spawn = await runner.spawnOntoFreePort(xctestrun, env, none);
        await runner.awaitReady(spawn, none);
      })
    ).ms;
    rec.readyMs = rec.startMs;
    await lab.launch('open');
    for (let i = 0; i < ACTIVE_READS; i++) {
      const r = await timed(() => get('/wda/activeAppInfo', 2000));
      rec.activeMs.push(r.ms);
      rec.carried.push((r.value as { sessionId?: string | null }).sessionId);
    }
    for (let i = 0; i < SOURCE_READS; i++) {
      const r = await timed(() => get('/source?format=json', 30_000));
      rec.sourceMs.push(r.ms);
      rec.carried.push((r.value as { sessionId?: string | null }).sessionId);
    }
    const st = await timed(() => get('/status', 2000));
    rec.statusMs.push(st.ms);
    rec.carried.push((st.value as { sessionId?: string | null }).sessionId);
  } catch (e) {
    rec.error = errorMessage(e).slice(0, 600);
  } finally {
    runner.stop();
    await runner.drain();
  }
  return rec;
}

/** The keyboard band on a fresh start with nothing typed: form-keyboard focuses its field on launch. */
async function keyboardFresh(udid: string, lab: IosLab): Promise<Record<string, unknown>> {
  const server = newServer(udid);
  try {
    await server.ensureRunning();
    const launched = await lab.launch('form-keyboard');
    let state = launched;
    for (let i = 0; i < 15 && !(state.keyboard?.visible ?? false); i++) {
      await pause(200);
      state = (await lab.state()) ?? state;
    }
    const src = await server.source();
    const inTree = keyboardInTree(parseWdaSourceValue(src));
    return { appKeyboard: state.keyboard ?? null, appFocus: state.focus ?? null, wdaKeyboard: inTree, sessionCarried: (src as { sessionId?: unknown }).sessionId };
  } catch (e) {
    classify(e);
    return { error: errorMessage(e).slice(0, 600) };
  } finally {
    await server.shutdown();
  }
}

/** Non-ASCII typing after a read that met a dead runner: the runner killed in the simulator, then source(), then keys(). */
async function typingAfterRestart(run: Run, udid: string, lab: IosLab): Promise<Record<string, unknown>> {
  const server = newServer(udid);
  const text = 'Šťastný ľ';
  const from = fetchLog.length;
  const spawnsBefore = spawns;
  const linesBefore = stderrLines.length;
  try {
    await server.ensureRunning();
    const genBefore = server.upGeneration();
    const st = await lab.launch('form-basic');
    const f = st.frames.name;
    if (f === undefined) return { error: 'form-basic drew no frame for name' };
    await lab.tap(f.x + f.width / 2, f.y + f.height / 2);
    await pause(800);
    const focused = (await lab.state())?.focus ?? null;
    await server.source();
    const killed = await run('pkill', ['-f', wdaKillPatterns(udid)[1]], { secs: 10 });
    await pause(1500);
    const genDead = server.upGeneration();
    const re = await timed(() => server.source());
    const genAfter = server.upGeneration();
    await server.keys(text);
    await pause(1000);
    const after = await lab.state();
    const posts = fetchLog.slice(from).filter((e) => e.method === 'POST' && e.route === '/session');
    return {
      text,
      focusedBefore: focused,
      runnerKill: { code: killed.code },
      generation: { before: genBefore, afterKill: genDead, afterRead: genAfter },
      restartReadMs: re.ms,
      restartLines: stderrLines.slice(linesBefore).map((l) => l.line),
      sessionPosts: posts.map((p) => ({ ms: p.ms, status: p.status, sessionId: p.sessionId })),
      spawns: spawns - spawnsBefore,
      fieldAfter: after?.fields?.name ?? null,
      typedWhole: after?.fields?.name?.value === text,
    };
  } catch (e) {
    classify(e);
    return { error: errorMessage(e).slice(0, 600), restartLines: stderrLines.slice(linesBefore).map((l) => l.line) };
  } finally {
    await server.shutdown();
  }
}

/** live.ts on WDA, bounded: its exit and the tail of its output. */
async function live(run: Run, udid: string, out: string, name: string, args: string[]): Promise<Record<string, unknown>> {
  const log = join(out, `a216/${name}.log`);
  const record = join(out, `a216/${name}.record.json`);
  const r = await run(process.execPath, ['--import', 'tsx', 'scripts/truth/live.ts', '--udid', udid, '--wda-port', String(LAB_WDA_PORT), '--sources', 'wda', ...args, '--record', record], { secs: LIVE_SECS, cwd: process.cwd(), log });
  return { args, code: r.code, timedOut: r.timedOut, log, record };
}

// ------------------------------------------------------------------------------------------------ A218

interface DragCase {
  name: string;
  from: [number, number];
  to: [number, number];
  ms: number;
}

const dragCases = (): DragCase[] => [
  ...ZONE_YS.map((y) => ({ name: `up-short-${y}`, from: [201, y] as [number, number], to: [201, y - 80] as [number, number], ms: 300 })),
  ...ZONE_YS.map((y) => ({ name: `up-long-${y}`, from: [201, y] as [number, number], to: [201, y - 250] as [number, number], ms: 300 })),
  ...ZONE_YS.map((y) => ({ name: `left-${y}`, from: [322, y] as [number, number], to: [80, y] as [number, number], ms: 300 })),
  { name: 'liftoff-down-790-855', from: [201, 790], to: [201, 855], ms: 300 },
  { name: 'liftoff-down-820-870', from: [201, 820], to: [201, 870], ms: 300 },
  { name: 'liftoff-diag-830-860', from: [80, 830], to: [322, 860], ms: 300 },
];

/** A W3C touch drag on the session WebDriverAgent holds (WdaServer opened it; its id is the fetch log's). */
async function wdaDrag(sessionId: string, c: DragCase): Promise<{ status: number; error?: string }> {
  const body = {
    actions: [
      {
        type: 'pointer',
        id: 'finger1',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: c.from[0], y: c.from[1] },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerMove', duration: c.ms, x: c.to[0], y: c.to[1] },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ],
  };
  const res = await loggedFetch(`http://127.0.0.1:${LAB_WDA_PORT}/session/${sessionId}/actions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => undefined)) as { value?: { error?: string } } | undefined;
  return { status: res.status, ...(json?.value?.error !== undefined && { error: json.value.error }) };
}

const frontOf = async (server: WdaServer): Promise<string> => {
  try {
    return String(((await server.activeAppInfo()) as { value?: { bundleId?: unknown } }).value?.bundleId);
  } catch (e) {
    classify(e);
    return `unread: ${errorMessage(e).slice(0, 200)}`;
  }
};

async function a218(run: Run, udid: string, lab: IosLab, out: string, left: () => number): Promise<{ results: Record<string, unknown>[]; whole: boolean }> {
  phase = 'a218';
  const server = newServer(udid);
  const results: Record<string, unknown>[] = [];
  let whole = true;
  try {
    const from = fetchLog.length;
    await server.ensureRunning();
    const sessionId = fetchLog.slice(from).find((e) => e.method === 'POST' && e.route === '/session')?.sessionId;
    mkdirSync(join(out, 'a218/shots'), { recursive: true });
    for (const driver of ['idb', 'wda'] as const) {
      for (const c of dragCases()) {
        if (left() <= 0) {
          whole = false;
          results.push({ driver, case: c.name, skipped: 'past the deadline' });
          continue;
        }
        await lab.launch('open');
        const before = await frontOf(server);
        let sent: Record<string, unknown>;
        if (driver === 'idb') {
          const r = await run('idb', ['ui', 'swipe', ...[...c.from, ...c.to].map(String), '--duration', String(c.ms / 1000), '--udid', udid]);
          sent = { code: r.code, err: r.err.trim().slice(0, 300) };
        } else if (typeof sessionId !== 'string') {
          sent = { error: 'no session id' };
        } else {
          sent = await wdaDrag(sessionId, c).catch((e: unknown) => ({ error: errorMessage(e).slice(0, 300) }));
        }
        await pause(SETTLE_MS);
        const after = await frontOf(server);
        const state = await lab.state();
        const touches = (state?.events ?? []).filter((e) => e.kind === 'touch').map((e) => e.tag);
        const left_ = after !== LAB;
        let shot: string | undefined;
        if (left_) {
          shot = join(out, `a218/shots/${driver}-${c.name}.png`);
          await run('xcrun', ['simctl', 'io', udid, 'screenshot', shot]);
        }
        results.push({ driver, case: c.name, from: c.from, to: c.to, ms: c.ms, before, sent, after, leftApp: left_, appSawTouch: touches.length > 0, touches: touches.slice(0, 3), shot });
        say(`A218 ${driver} ${c.name}: ${before} → ${after}${left_ ? ' (LEFT THE APP)' : ''}, touches seen ${touches.length}`);
        if (left_) {
          await lab.launch('open');
          const back = await frontOf(server);
          if (back !== LAB) {
            await pause(1500);
            await lab.launch('open');
            if ((await frontOf(server)) !== LAB) {
              say(`A218: the lab app could not be brought back after ${driver} ${c.name} — stopping the drags`);
              whole = false;
              return { results, whole };
            }
          }
        }
      }
    }
  } catch (e) {
    classify(e);
    whole = false;
    say(`A218: stopped — ${errorMessage(e).slice(0, 300)}`);
  } finally {
    await server.shutdown();
    writeJson(out, 'a218/a218.json', results);
  }
  return { results, whole };
}

// ------------------------------------------------------------------------------------------------ the run

/** The put-back: WebDriverAgent ended, the wait, port 8120 free, the domains restored and compared, the key read. */
async function putBack(run: Run, sim: IosSim, stateFile: string, keyBefore: ProtectedRead | undefined): Promise<boolean> {
  phase = 'putback';
  const labels = domainLabels('a216');
  await killLabWda({ run, udid: sim.udid, wait: pause });
  await pause(WDA_EXIT_WAIT_MS);
  const port = await portRead(run);
  let ok = port.state === 'free';
  say(`put-back: port ${LAB_WDA_PORT} ${JSON.stringify(port)}`);
  if (!ok) {
    say('put-back: the domains are NOT restored while the port is held (a runner exiting later would undo it); state file left dirty');
    return false;
  }
  const r = await restore(sim.sim, stateFile, labels);
  say(`put-back: ${r.line}`);
  ok &&= r.ok;
  const sick = await health(sim);
  say(`put-back: health ${sick ?? 'ok'}`);
  const c = await compare(sim.sim, stateFile, labels);
  say(`put-back: ${c.line}`);
  ok &&= !/WARN/.test(c.line);
  const key = await readProtected(sim.sim);
  const same = keyBefore === undefined || JSON.stringify(key) === JSON.stringify(keyBefore);
  say(`put-back: schemeapproval's finportal key ${same ? 'unchanged' : `CHANGED ${JSON.stringify(keyBefore)} → ${JSON.stringify(key)}`}`);
  ok &&= same;
  const app = await run('xcrun', ['simctl', 'get_app_container', sim.udid, LAB, 'app']);
  say(`put-back: lab app installed: ${app.code === 0 ? 'yes' : `NO (${app.err.trim()})`}`);
  ok &&= app.code === 0;
  const comp = await endCompanion({ run, udid: sim.udid });
  say(`put-back: idb_companion ended${comp.whys.length > 0 ? ` (${comp.whys.join('; ')})` : ''}`);
  return ok;
}

async function main(): Promise<number> {
  const udid = values.udid;
  const out = values.out;
  if (udid === undefined || out === undefined) throw new Error('usage: a216-probe.ts --udid <lab simulator> --out <dir> [--putback]');
  mkdirSync(join(out, 'a216'), { recursive: true });
  const calls = new Calls(nodeProcess);
  const run = calls.bounded;
  const opened = await IosSim.open(udid, run);
  if (!opened.ok) {
    say(`refused: ${opened.why}`);
    return 2;
  }
  const sim = opened.value;
  const stateFile = join(out, 'domains-state.json');
  const lab = new IosLab(udid);
  if (values.putback === true) {
    const ok = await putBack(run, sim, stateFile, undefined);
    writeFileSync(join(out, 'putback-summary.txt'), `${summary.join('\n')}\n`);
    return ok ? 0 : 1;
  }
  const left = (): number => DEADLINE_MS - since();
  let whole = true;
  let keyBefore: ProtectedRead | undefined;
  let backedUp = false;
  let putOk = false;
  try {
    // Preflight: nothing changed yet.
    const free = await endWda(run, udid);
    if (free !== undefined) {
      say(`preflight: FAIL — ${free}`);
      return 1;
    }
    const alert = await dismissOpenIn(sim);
    say(`preflight: open-in alert ${alert.state}`);
    const sick = await health(sim);
    if (sick !== undefined) {
      say(`preflight: FAIL — the lab simulator is not healthy (${sick}); nothing was changed`);
      return 1;
    }
    keyBefore = await readProtected(sim.sim);
    say(`preflight: ${sim.sim.description}; schemeapproval's finportal key ${JSON.stringify(keyBefore)}`);
    if (labXctestrun() === undefined) say('preflight: no lab WebDriverAgent build yet — the first start builds it (minutes)');

    whole = (await a214(run, udid, out)) && whole;

    const b = await backup(sim.sim, stateFile, domainLabels('a216'));
    if (!b.ok) {
      say(`backup: FAIL — ${b.why}; no device phase run`);
      return 1;
    }
    backedUp = true;
    say(b.line);

    phase = 'a216-starts';
    const starts: StartRecord[] = [];
    for (let i = 0; i < STARTS_EACH && left() > 0; i++) {
      starts.push(await a191Start(udid, lab, out, i === 0));
      const a = await endWda(run, udid);
      if (a !== undefined) say(`A216: ${a}`);
      starts.push(await preStart(udid, lab));
      const p = await endWda(run, udid);
      if (p !== undefined) say(`A216: ${p}`);
    }
    for (const s of starts) say(`A216 ${s.kind} start ${s.startMs} ms (ready ${s.readyMs ?? '?'}, POST /session ${s.sessionPostMs ?? '-'} ms); source ${JSON.stringify(stats(s.sourceMs))}; carried ${JSON.stringify([...new Set(s.carried)])}${s.error ? `; ERROR ${s.error}` : ''}`);
    if (starts.some((s) => s.error !== undefined) || starts.length < 2 * STARTS_EACH) whole = false;

    phase = 'a216-keyboard';
    const kb = left() > 0 ? await keyboardFresh(udid, lab) : { skipped: 'past the deadline' };
    say(`A216 keyboard on a fresh start: ${JSON.stringify(kb)}`);
    await endWda(run, udid);

    phase = 'a216-restart';
    const typing = left() > 0 ? await typingAfterRestart(run, udid, lab) : { skipped: 'past the deadline' };
    say(`A216 typing after a restart: ${JSON.stringify(typing)}`);
    if (typing.typedWhole !== true) whole = false;
    await endWda(run, udid);

    const drags = await a218(run, udid, lab, out, left);
    if (!drags.whole) whole = false;
    await endWda(run, udid);

    phase = 'a216-live';
    const lives: Record<string, unknown>[] = [];
    for (const [name, args] of [['live-k', ['--cases', 'k2,k1']], ['live-dismissal', ['--groups', 'dismissal']]] as const) {
      if (left() < LIVE_SECS * 1000) {
        lives.push({ name, skipped: 'not enough time left before the deadline' });
        whole = false;
        continue;
      }
      await endWda(run, udid);
      const r = await live(run, udid, out, name, [...args]);
      lives.push({ name, ...r });
      say(`A216 ${name}: exit ${String(r.code)}${r.timedOut === true ? ' (past its bound)' : ''} — ${String(r.log)}`);
      if (r.code !== 0) whole = false;
    }

    const counts = {
      starts: spawns,
      sessionPosts: fetchLog.filter((e) => e.method === 'POST' && e.route === '/session').length,
      sessionPostFailures: fetchLog.filter((e) => e.method === 'POST' && e.route === '/session' && (e.error !== undefined || (e.status ?? 0) >= 300)).length,
      refusals: thrown.filter((t) => t.kind === 'refusal').length,
      sessionOpenFailures: thrown.filter((t) => t.kind === 'session-open').length,
      otherErrors: thrown.filter((t) => t.kind === 'other').length,
      postMs: stats(fetchLog.filter((e) => e.method === 'POST' && e.route === '/session' && e.status === 200).map((e) => e.ms)),
    };
    say(`A216 counts (this process; live.ts's own are in its logs): ${JSON.stringify(counts)}`);
    writeJson(out, 'a216/a216.json', { starts, keyboard: kb, typing, lives, counts, thrown });
  } catch (e) {
    whole = false;
    say(`ERROR: ${errorMessage(e)}`);
  } finally {
    writeJson(out, 'fetch-log.json', fetchLog);
    writeJson(out, 'stderr-lines.json', stderrLines);
    if (backedUp) putOk = await putBack(run, sim, stateFile, keyBefore);
    else {
      await endWda(run, udid);
      putOk = true;
    }
    await calls.stopKept();
    say(`done: ${whole ? 'every phase whole' : 'NOT every phase whole'}; ${putOk ? 'put back' : 'NOT put back — see above'}`);
    writeFileSync(join(out, 'summary.txt'), `${summary.join('\n')}\n`);
  }
  return whole && putOk ? 0 : 1;
}

if (isMain(import.meta.url)) {
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(s, () => process.exit(130));
  main().then(
    (code) => process.exit(code),
    (e: unknown) => {
      origError(e);
      process.exit(1);
    },
  );
}
