import { closeSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { spawn as nodeSpawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec as defaultExec, ExecError, type ExecFn } from './exec.js';
import { detectXcodeEnv } from './xcode-env.js';
import { formatSeconds } from '../util/duration.js';
import { throwIfCancelled } from '../util/cancellation.js';
import { errorMessage } from '../util/error-message.js';
import { WDA_READY_TIMEOUT_MS } from './types.js';
import {
  FIRST_BUILD_NOTE,
  openLog,
  refusedConnection,
  STATUS_PROBE_TIMEOUT_MS,
  WdaRunner,
  WDA_HOST,
  type FetchFn,
  type SpawnFn,
} from './wda-runner.js';

export type { FetchFn, SpawnFn, WdaChild } from './wda-runner.js';

const BUILD_TIMEOUT_MS = 600_000;
/** Longer than a healthy answer needs, so a loaded host does not turn a slow one into a "could not check" note. */
const ACTIVE_APP_TIMEOUT_MS = 2_000;
/**
 * What /source computes and averi never reads, by WDA's exclusion names (`focused` excludes the key `isFocused`). A WDA
 * that does not know a name just sends the key.
 */
const UNREAD_ATTRIBUTES = ['frame', 'nativeFrame', 'focused', 'nativeAccessibilityElement', 'minValue', 'maxValue'] as const;
export const SOURCE_ROUTE = `/source?format=json&excluded_attributes=${UNREAD_ATTRIBUTES.join(',')}`;
/** Deep trees are slow in WDA. */
const SOURCE_TIMEOUT_MS = 30_000;
/** Caps what this read adds to a link's reply; a healthy read takes about 1 s. */
export const SYSTEM_ALERT_SOURCE_TIMEOUT_MS = 2_000;
/** No app is launched, so a healthy WDA answers in milliseconds. */
const SESSION_TIMEOUT_MS = 10_000;
/** About three times the measured time (300 ms + 16 ms a character). */
export const keysTimeoutMs = (characters: number): number => 2_000 + 50 * characters;
/** Must not force the software keyboard into view: it would change what the keyboard readings see. */
export const KEYS_SESSION = { capabilities: { alwaysMatch: { forceSimulatorSoftwareKeyboardPresence: false }, firstMatch: [{}] } };
const READY_TIMEOUT_MS = WDA_READY_TIMEOUT_MS;
export const POLL_INTERVAL_MS = 100;

const defaultFetch: FetchFn = (url, init) => fetch(url, init);

interface WdaError {
  readonly error?: string;
  readonly message?: string;
}

function wdaErrorOf(body: unknown): WdaError {
  const value = (body as { value?: { error?: unknown; message?: unknown } } | null | undefined)?.value;
  return {
    ...(typeof value?.error === 'string' && { error: value.error }),
    ...(typeof value?.message === 'string' && { message: value.message }),
  };
}

/** Never pass the `message` of a `/wda/keys` error: it may hold the typed value. */
function describeWdaError(status: number, { error, message }: WdaError): string {
  return `HTTP ${status}${error === undefined ? '' : ` ${error}`}${message === undefined || message === '' ? '' : `: ${message.slice(0, 200)}`}`;
}

/**
 * WDA stamps the active session's id on every answer, sessionless routes included, so an answer that carries this id
 * came from our runner. ADR 0046.
 */
interface OwnStart {
  readonly generation: number;
  readonly sessionId: string;
}

const defaultSpawn: SpawnFn = (cmd, args, opts) => nodeSpawn(cmd, args, opts);

/** Sequential, not a hash of the UDID: a collision would silently deliver the wrong device's tree. */
const WDA_BASE_PORT = 8100;
const portByUdid = new Map<string, number>();

export function wdaPortFor(udid: string): number {
  let port = portByUdid.get(udid);
  if (port === undefined) {
    port = WDA_BASE_PORT + portByUdid.size;
    portByUdid.set(udid, port);
  }
  return port;
}

export function resetWdaPortAllocatorForTests(): void {
  portByUdid.clear();
}

/**
 * Resolved up front with its own message: the package is optional, and the bare error would read as a build failure.
 */
export function wdaProjectPath(
  resolvePkg: (id: string) => string = createRequire(import.meta.url).resolve,
): string {
  let pkgJson: string;
  try {
    pkgJson = resolvePkg('appium-webdriveragent/package.json');
  } catch (err) {
    throw new Error(
      'WebDriverAgent requires the appium-webdriveragent package, an optional dependency of averi ' +
        'that is not installed (optional dependencies were skipped, e.g. --omit=optional, or its install failed) — ' +
        'reinstall averi without --omit=optional (and with npm_config_omit unset); under npx, clear its cache ' +
        '(`rm -rf ~/.npm/_npx`) and run it again',
      { cause: err },
    );
  }
  return join(dirname(pkgJson), 'WebDriverAgent.xcodeproj');
}

export interface WdaServerOptions {
  udid: string;
  port?: number;
  exec?: ExecFn;
  fetchFn?: FetchFn;
  spawnFn?: SpawnFn;
  derivedDataPath?: string;
  readyTimeoutMs?: number;
  pollIntervalMs?: number;
  killProcess?: (pid: number, signal: NodeJS.Signals) => void;
  resolvePackage?: (id: string) => string;
}

export class WdaServer {
  readonly udid: string;
  readonly port: number;
  readonly logPath: string;
  private readonly exec: ExecFn;
  private readonly fetchFn: FetchFn;
  private readonly derivedDataPath: string;
  private readonly resolvePackage: ((id: string) => string) | undefined;
  private readonly runner: WdaRunner;

  private inflight: Promise<void> | undefined;
  /** Terminal, unlike `stop()`. */
  private shutDown = false;
  /**
   * A start in flight aborts at its next checkpoint when this changed; otherwise a stop during the long first build
   * would be followed by a leaked spawn.
   */
  private stopEpoch = 0;
  private own: OwnStart | undefined;

  constructor(opts: WdaServerOptions) {
    this.udid = opts.udid;
    this.port = opts.port ?? wdaPortFor(opts.udid);
    this.exec = opts.exec ?? defaultExec;
    this.fetchFn = opts.fetchFn ?? defaultFetch;
    this.derivedDataPath =
      opts.derivedDataPath ??
      join(homedir(), 'Library', 'Developer', 'Xcode', 'DerivedData', 'averi-wda');
    this.resolvePackage = opts.resolvePackage;
    this.logPath = join(tmpdir(), `averi-wda-${opts.udid}.log`);
    this.runner = new WdaRunner({
      udid: this.udid,
      port: this.port,
      logPath: this.logPath,
      exec: this.exec,
      fetchFn: this.fetchFn,
      spawnFn: opts.spawnFn ?? defaultSpawn,
      killProcess: opts.killProcess ?? ((pid, signal) => process.kill(pid, signal)),
      readyTimeoutMs: opts.readyTimeoutMs ?? READY_TIMEOUT_MS,
      pollIntervalMs: opts.pollIntervalMs ?? POLL_INTERVAL_MS,
    });
  }

  /**
   * Asks an up server nothing: WDA serves every route on its main queue, so a /status behind a slow request can miss on
   * a healthy server and start a second xcodebuild.
   */
  ensureRunning(): Promise<void> {
    if (this.shutDown) {
      return Promise.reject(new Error(`WdaServer for ${this.udid} has been shut down — the process is exiting`));
    }
    if (this.ownStart() !== undefined) return Promise.resolve();
    if (!this.inflight) {
      const p = this.doEnsureRunning();
      const clear = () => {
        if (this.inflight === p) this.inflight = undefined;
      };
      p.then(clear, clear);
      this.inflight = p;
    }
    return this.inflight;
  }

  async isBuilt(): Promise<boolean> {
    return (await this.findXctestrun()) !== undefined;
  }

  async source(): Promise<unknown> {
    return this.sourceAttempt(false);
  }

  upGeneration(): number | undefined {
    return this.runner.upGeneration();
  }

  /**
   * Never starts or restarts WDA. A start whose session is still opening is waited for: before that no answer can be
   * told ours. ADR 0046.
   */
  async activeAppInfo(): Promise<unknown> {
    if (this.upGeneration() === undefined) throw this.notUp('/wda/activeAppInfo was not sent');
    if (this.ownStart() === undefined) await this.inflight?.catch(() => undefined);
    // Nothing async between this and the GET: a stop or an exit may land while the session opens.
    const start = this.ownStart();
    if (start === undefined) throw this.notUp('/wda/activeAppInfo was not sent');
    return this.ownAnswer(start, '/wda/activeAppInfo', await this.askOnce('/wda/activeAppInfo', ACTIVE_APP_TIMEOUT_MS));
  }

  /** An aid to a reply: never starts, probes or restarts WDA. */
  async quickSourceIfUp(): Promise<unknown> {
    const start = this.ownStart();
    if (start === undefined) return undefined;
    return this.ownAnswer(start, '/source', await this.askOnce(SOURCE_ROUTE, SYSTEM_ALERT_SOURCE_TIMEOUT_MS, '/source'));
  }

  /**
   * A request that did not complete is never sent again: it may have typed part of the text. A lost session is not
   * reopened: a new one would not prove the port is still our runner's. ADR 0037, ADR 0046.
   */
  async keys(text: string): Promise<void> {
    await this.ensureRunning();
    throwIfCancelled();
    // Nothing async between this and the POST: a stop or an exit may land after `ensureRunning`.
    const start = this.ownStart();
    if (start === undefined) throw this.notUp('/wda/keys was not sent — nothing was typed');
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.post(`/session/${start.sessionId}/wda/keys`, { value: [...text] }, keysTimeoutMs([...text].length));
    } catch (err) {
      if (refusedConnection(err)) {
        throw new Error(
          `WDA /wda/keys was not sent — nothing was typed: WebDriverAgent on port ${this.port} (udid ${this.udid}) does ` +
            `not answer (ECONNREFUSED); the next read restarts it once — xcodebuild log: ${this.logPath}`,
          { cause: err },
        );
      }
      throw new Error(
        `WDA /wda/keys did not complete on port ${this.port} (udid ${this.udid}): ${errorMessage(err)} — it may have typed ` +
          `part of the text, so it is not sent again (a retry could type it twice); read the field before typing more. ` +
          `xcodebuild log: ${this.logPath}`,
        { cause: err },
      );
    }
    const body = await res.json().catch(() => undefined); // read on success too: an unread body holds the connection
    if (res.ok) {
      this.ownAnswer(start, '/wda/keys', body);
      return;
    }
    const { error } = wdaErrorOf(body);
    if (res.status === 404 || error === 'invalid session id') {
      this.disown(start);
      throw new Error(
        `WDA /wda/keys typed nothing: ${describeWdaError(res.status, { error })} — what answers on port ${this.port} ` +
          `(udid ${this.udid}) does not hold the session averi opened on its start of WebDriverAgent: another ` +
          `WebDriverAgent or another server holds the port now, or another client replaced that session. ${this.givenUp()}`,
      );
    }
    throw new Error(`WDA /wda/keys failed: ${describeWdaError(res.status, { error })} ${this.where()}`);
  }

  private ownStart(): OwnStart | undefined {
    const generation = this.upGeneration();
    return generation !== undefined && this.own?.generation === generation ? this.own : undefined;
  }

  /** A start that cannot open a session is stopped: without one its answers cannot be told from another server's. */
  private async openSession(checkpoint: () => void): Promise<void> {
    const generation = this.upGeneration();
    let sessionId: string;
    try {
      sessionId = await this.newSession().catch((err: unknown) => {
        if (this.upGeneration() !== generation) throw err;
        return this.newSession();
      });
    } catch (err) {
      const ours = this.upGeneration() === generation;
      if (ours) await this.runner.drain();
      throw new Error(
        `WebDriverAgent came up but did not open a session${ours ? ', so it was stopped and its port drained' : ', and that start is no longer up'}: ${errorMessage(err)}`,
        { cause: err },
      );
    }
    checkpoint();
    if (generation === undefined || this.upGeneration() !== generation) throw this.notUp('session was opened but not kept');
    this.own = { generation, sessionId };
  }

  private async newSession(): Promise<string> {
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.post('/session', KEYS_SESSION, SESSION_TIMEOUT_MS);
    } catch (err) {
      throw new Error(`WDA POST /session request failed on port ${this.port} (udid ${this.udid}): ${errorMessage(err)} — xcodebuild log: ${this.logPath}`, { cause: err });
    }
    const body = (await res.json().catch(() => undefined)) as { sessionId?: unknown; value?: { sessionId?: unknown } } | undefined;
    const id = body?.sessionId ?? body?.value?.sessionId;
    if (!res.ok || typeof id !== 'string' || id === '') throw new Error(`WDA POST /session failed: ${describeWdaError(res.status, wdaErrorOf(body))} ${this.where()}`);
    return id;
  }

  /** An answer without this start's session id came from another server and must not be used. */
  private ownAnswer(start: OwnStart, route: string, body: unknown): unknown {
    const carried = (body as { sessionId?: unknown } | null | undefined)?.sessionId;
    if (carried === start.sessionId) return body;
    this.disown(start);
    const what = typeof carried === 'string' ? `session ${JSON.stringify(carried.slice(0, 64))}` : 'no session id';
    throw new Error(
      `WDA ${route} was answered, but not by the WebDriverAgent this session started on port ${this.port} (udid ` +
        `${this.udid}): the answer carries ${what}, not the session averi opened on that start — another ` +
        `WebDriverAgent or another server holds the port now, or another client replaced that session; ` +
        `${route === '/wda/keys' ? 'averi\'s WebDriverAgent typed nothing' : 'the read was not used'}. ${this.givenUp()}`,
    );
  }

  /** Not drained: what listens there may be another's. */
  private disown(start: OwnStart): void {
    if (this.ownStart() === start) this.runner.disown();
  }

  private givenUp(): string {
    return (
      'That start of WebDriverAgent is given up; the next call starts one once the port is free, or names what holds ' +
        'it. ' +
      `xcodebuild log: ${this.logPath}`
    );
  }

  private post(route: string, body: unknown, timeoutMs: number): ReturnType<FetchFn> {
    return this.fetchFn(`${this.baseUrl()}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  private async askOnce(route: string, timeoutMs: number, name = route): Promise<unknown> {
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.request(route, timeoutMs);
    } catch (err) {
      throw new Error(
        `WDA ${name} request failed on port ${this.port} (udid ${this.udid}): ${errorMessage(err)} — ` +
          `xcodebuild log: ${this.logPath}`,
        { cause: err },
      );
    }
    return this.body(name, res);
  }

  private request(route: string, timeoutMs: number): ReturnType<FetchFn> {
    return this.fetchFn(`${this.baseUrl()}${route}`, { signal: AbortSignal.timeout(timeoutMs) });
  }

  private async body(route: string, res: Awaited<ReturnType<FetchFn>>): Promise<unknown> {
    if (!res.ok) {
      throw new Error(
        `WDA ${route} failed: HTTP ${res.status} ${this.where()}`,
      );
    }
    try {
      return await res.json();
    } catch (err) {
      throw new Error(`WDA ${route} answered but its body could not be read (${errorMessage(err)}) ${this.where()}`, { cause: err });
    }
  }

  private async sourceAttempt(restarted: boolean): Promise<unknown> {
    await this.ensureRunning();
    // Nothing async between this and the request: a stop or an exit may land after `ensureRunning`.
    const start = this.ownStart();
    if (start === undefined) throw this.notUp('/source was not sent');
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.request(SOURCE_ROUTE, SOURCE_TIMEOUT_MS);
    } catch (err) {
      const reason = errorMessage(err);
      // A server that still answers /status is only slow: do not kill it. Two probes, because they queue behind the
      // abandoned /source on WDA's main queue and a healthy server can miss one.
      const answersAsWda = async (): Promise<boolean> => (await this.runner.look(STATUS_PROBE_TIMEOUT_MS)).kind === 'wda';
      const alive = (await answersAsWda()) || (await answersAsWda());
      // The probes then met another start or none, and stopping now would kill one that another read began. Nothing
      // async between this and the stop below.
      const replaced = this.ownStart() !== start;
      if (replaced && !restarted) return this.sourceAttempt(true);
      if (replaced && alive) {
        throw new Error(
          `WDA GET /source did not complete on port ${this.port} (udid ${this.udid}): ${reason} — the start of ` +
            'WebDriverAgent it was sent on was replaced meanwhile, for the second time in this read, so it was not ' +
            `sent again. Read again; xcodebuild log: ${this.logPath}`,
          { cause: err },
        );
      }
      if (alive) {
        throw new Error(
          `WDA on port ${this.port} (udid ${this.udid}) answered /status but GET /source did not complete ` +
            `(${reason}) — a deep tree (the known WDA weakness; budget ${formatSeconds(SOURCE_TIMEOUT_MS)}) or a wedged ` +
            'server. Read a narrower screen and retry; if it repeats, `pkill -f WebDriverAgentRunner`; ' +
            `xcodebuild log: ${this.logPath}`,
          { cause: err },
        );
      }
      if (!restarted) {
        console.error(
          `averi: WDA on port ${this.port} (udid ${this.udid}) stopped answering (${reason}) — restarting it once`,
        );
        this.stop();
        // `stop()` only signals xcodebuild; the runner in the simulator may still hold the port.
        await this.runner.drain();
        return this.sourceAttempt(true);
      }
      throw new Error(
        `WDA /source request failed on port ${this.port} (udid ${this.udid}): ${reason} — ` +
          `the server was restarted once and still does not answer; xcodebuild log: ${this.logPath}`,
        { cause: err },
      );
    }
    return this.ownAnswer(start, '/source', await this.body('/source', res));
  }

  async shutdown(): Promise<void> {
    this.shutDown = true;
    this.stop();
    await this.runner.drain();
  }

  stop(): void {
    this.stopEpoch++;
    this.inflight = undefined;
    this.runner.stop();
  }

  private notUp(lead: string): Error {
    return new Error(
      `WDA ${lead}: the start of WebDriverAgent it was meant for is no longer up on port ${this.port} (udid ` +
        `${this.udid}) — a server that is not WebDriverAgent answered there, an answer did not carry the session the ` +
        `start opened, or the start was stopped or its xcodebuild exited; the next call uses the start of ours that ` +
        `is up, starts one, or names what holds the port. xcodebuild log: ${this.logPath}`,
    );
  }

  private where(): string {
    return `on port ${this.port} (udid ${this.udid}) — xcodebuild log: ${this.logPath}`;
  }

  private baseUrl(): string {
    return `http://${WDA_HOST}:${this.port}`;
  }

  private async doEnsureRunning(): Promise<void> {
    const epoch = this.stopEpoch;
    const assertNotStopped = (): void => {
      if (this.stopEpoch !== epoch) {
        throw new Error(`WdaServer for ${this.udid} was stopped during startup`);
      }
    };
    // The epoch is taken before this wait, so a stop during it stops this start too.
    await this.runner.whenDrained();
    assertNotStopped();
    await this.runner.claimFree();
    assertNotStopped();
    let xctestrun = await this.findXctestrun();
    assertNotStopped();
    if (!xctestrun) {
      // Before the build line below: with the package missing no build could start.
      const project = wdaProjectPath(this.resolvePackage);
      // A silent build of several minutes reads as a hang.
      console.error(
        `averi: first WDA build for this Xcode version — takes minutes, cached afterwards; log: ${this.logPath}`,
      );
      await this.build(project);
      assertNotStopped();
      xctestrun = await this.findXctestrun();
      assertNotStopped();
      if (!xctestrun) {
        throw new Error(
          'xcodebuild build-for-testing succeeded but no ' +
            'WebDriverAgentRunner_iphonesimulator*.xctestrun appeared under ' +
            `${join(this.derivedDataPath, 'Build', 'Products')} — xcodebuild log: ${this.logPath}`,
        );
      }
    }
    const env = await detectXcodeEnv(this.exec);
    assertNotStopped();
    // Claims the port again: a first build takes minutes.
    const spawn = await this.runner.spawnOntoFreePort(xctestrun, env, assertNotStopped);
    await this.runner.awaitReady(spawn, assertNotStopped);
    await this.openSession(assertNotStopped);
  }

  private async findXctestrun(): Promise<string | undefined> {
    const products = join(this.derivedDataPath, 'Build', 'Products');
    let entries: string[];
    try {
      entries = await readdir(products);
    } catch {
      return undefined;
    }
    // The file name embeds the SDK version.
    const candidates = entries.filter(
      (e) => e.startsWith('WebDriverAgentRunner_iphonesimulator') && e.endsWith('.xctestrun'),
    );
    if (candidates.length === 0) return undefined;
    if (candidates.length === 1) return join(products, candidates[0]);
    const stats = await Promise.all(
      candidates.map(async (e) => {
        const path = join(products, e);
        return { path, mtimeMs: (await stat(path)).mtimeMs };
      }),
    );
    stats.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return stats[0].path;
  }

  private async build(project: string): Promise<void> {
    const env = await detectXcodeEnv(this.exec);
    try {
      const { stdout, stderr } = await this.exec(
        'xcodebuild',
        [
          'build-for-testing',
          '-project', project,
          '-scheme', 'WebDriverAgentRunner',
          '-destination', `id=${this.udid}`,
          '-derivedDataPath', this.derivedDataPath,
        ],
        { timeoutMs: BUILD_TIMEOUT_MS, ...(env ? { env } : {}) },
      );
      // On success too: a later start failure points at this log.
      this.writeBuildLog(stdout.toString('utf8'), stderr);
    } catch (err) {
      // xcodebuild prints compile diagnostics on stdout.
      if (err instanceof ExecError) {
        this.writeBuildLog(err.stdout.toString('utf8'), err.stderr || err.message);
      } else {
        this.writeBuildLog('', String(err));
      }
      const timedOut = err instanceof ExecError && err.timedOut;
      throw new Error(
        `WDA build failed (xcodebuild build-for-testing${timedOut ? ', timed out after 10 min' : ''}) ` +
          `— output: ${this.logPath}. ${FIRST_BUILD_NOTE}`,
        { cause: err },
      );
    }
  }

  private writeBuildLog(stdout: string, stderr: string): void {
    const body = stderr.trim() === '' ? stdout : `${stdout}\n--- stderr ---\n${stderr}`;
    try {
      const log = openLog(this.logPath);
      try {
        writeFileSync(log, body);
      } finally {
        closeSync(log);
      }
    } catch {
      /* the failure message still carries the path it would have been */
    }
  }
}
