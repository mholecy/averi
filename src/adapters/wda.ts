import { closeSync, openSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { spawn as nodeSpawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec as defaultExec, ExecError, type ExecFn } from './exec.js';
import { detectXcodeEnv } from './xcode-env.js';
import { rebootSimulatorAdvice } from './simulator-reboot.js';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import { formatSeconds } from '../util/duration.js';
import { errorHeadline, errorMessage } from '../util/error-message.js';
import { WDA_READY_TIMEOUT_MS } from './types.js';

/**
 * WebDriverAgent lifecycle for one simulator (docs/plans/ios-wda-tree-source.md). WDA ships as the
 * `appium-webdriveragent` optional dependency (pinned in package.json);
 * measured 2026-08-12 on Xcode 26.6 / iOS 26.5:
 * - build once per Xcode version (`xcodebuild build-for-testing`, cached in
 *   DerivedData — the first build takes MINUTES, then it's a no-op),
 * - start per session with `test-without-building`; xcodebuild forwards
 *   TEST_RUNNER_* env to the runner, so TEST_RUNNER_USE_PORT picks the port,
 * - readiness = `GET /status` 200 with
 *   value.build.productBundleIdentifier === com.facebook.WebDriverAgentRunner.
 *
 * The tree read lives here, and the typing of what idb cannot type (keys(): one WebDriver session per WDA start, the
 * one session averi holds — docs/adr/0037-a-value-the-adapter-cannot-type-is-refused-before-any-device-call.md, the
 * D43 amendment); taps, every other typing and install stay on idb/simctl (plan, decision 4).
 */

const WDA_BUNDLE_ID = 'com.facebook.WebDriverAgentRunner';
const STATUS_PROBE_TIMEOUT_MS = 1_000;
const BUILD_TIMEOUT_MS = 600_000;
/**
 * `/wda/activeAppInfo` (activeAppInfo) asks AX which app is active — no tree walk —
 * so a running WDA answers it in the tens of ms (unmeasured: D48's device check).
 * 2 s, not STATUS_PROBE_TIMEOUT_MS's 1 s: the launch's foreground wait (ios-foreground.ts)
 * adds one in-flight ask to its bound at worst, and a loaded host must not turn a slow
 * answer into a "could not check" note.
 */
const ACTIVE_APP_TIMEOUT_MS = 2_000;
/** /source on deep trees is the known WDA weakness. */
const SOURCE_TIMEOUT_MS = 30_000;
/**
 * quickSourceIfUp's budget (D54): the one /source a deep link's foreground wait reads at its 3 s bound to name iOS's system
 * alert. 2 s, as ACTIVE_APP_TIMEOUT_MS: a whole app tree read in 0.9–1.25 s (batch-2 D, the lab's), and the alert's
 * SpringBoard tree is small (about 24 KB of XML, batch-5 D49A) — so 2 s clears a healthy WDA on a loaded host, and
 * it caps what the aid adds to a link's reply (the bound, one ask in flight, then this) where SOURCE_TIMEOUT_MS's
 * 30 s would let a wedged runner hold it. A read past it is no alert: the reply falls back to its note.
 */
export const SYSTEM_ALERT_SOURCE_TIMEOUT_MS = 2_000;
/**
 * `POST /session`'s budget (D43): no app is launched (no bundleId), so WDA only resets its settings — 2–3 ms measured
 * (batch-10's G3 and G4); 10 s is a wedged runner, not a slow one.
 */
const SESSION_TIMEOUT_MS = 10_000;
/**
 * `/wda/keys`' budget (D43), by the text's length in characters: batch-10's G3 measured ~300 ms + ~16 ms a character
 * (XCTest's 60 characters a second), 967 ms at 40; this gives each part about three times that — 2 s + 50 ms a
 * character, 4 s at 40.
 */
export const keysTimeoutMs = (characters: number): number => 2_000 + 50 * characters;
/**
 * The session a typing is sent on (D43): no software keyboard forced into view, so averi's keyboard readings (the WDA
 * keyboard band, `keyboardDismiss`) are not changed by the first non-ASCII fill — batch-10's G4: the keyboard prefs,
 * the three simulator domains and the sessionless /source unchanged, and `/wda/keys` types with no keyboard shown.
 */
export const KEYS_SESSION = { capabilities: { alwaysMatch: { forceSimulatorSoftwareKeyboardPresence: false }, firstMatch: [{}] } };
/** types.ts#WDA_READY_TIMEOUT_MS: post-build, the first app-install on the simulator dominates this. */
const READY_TIMEOUT_MS = WDA_READY_TIMEOUT_MS;
const POLL_INTERVAL_MS = 500;
/**
 * A drain's phases (drainPort) must ADD UP to less than mcp/lifecycle.ts's
 * SHUTDOWN_BUDGET_MS (1 500), since shutdown() awaits one, or the budget cuts
 * off the one step that frees the port: wait ≤ 600, plus one straggling probe
 * that may START just before the deadline (≤ 150), + lsof ≤ 300 + the kills +
 * the wait for the killed listener's socket to close ≤ 300 (DRAIN_FREED_MS:
 * each look's budget is cut to what is left of it) ≈ 1 350 < 1 500. The first
 * three measured 694–833 ms against real sockets; a 1 000 + 2 000 sizing
 * measured 1 030–1 134 ms, over budget. Every other drain (the restart's, a
 * failed start's, an exited xcodebuild's) is bounded the same way.
 */
const DRAIN_GONE_MS = 600;
const DRAIN_POLL_MS = 100;
const DRAIN_PROBE_MS = 150;
const DRAIN_LSOF_MS = 300;
/** A SIGKILL is asynchronous: the socket closes with the process's teardown. How long a drain waits for it after the kill. */
const DRAIN_FREED_MS = 300;
/** The looks after the kill come this often, so a socket that closes late in DRAIN_FREED_MS is still seen closed. */
const DRAIN_FREED_POLL_MS = 25;

const FIRST_BUILD_NOTE =
  'Note: the first WDA build per Xcode version takes minutes (cached in DerivedData afterwards).';

/** Structural subset of global fetch — injectable for tests. A GET passes `signal` alone; keys()' POSTs add the rest. */
export type FetchFn = (
  url: string,
  init?: { signal?: AbortSignal; method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const defaultFetch: FetchFn = (url, init) => fetch(url, init);

/** A W3C error body's `value.error` and `value.message`, where they are strings — parsed once, here. */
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

/**
 * An error answer as a reply says it: the status, WDA's `error`, and its `message` (cut to 200 characters) when given.
 * `/wda/keys` never passes the message: it is NSError's description and may hold the typed value, escaped (`\U0161`) or
 * in part, where no cut of the text can find it.
 */
function describeWdaError(status: number, { error, message }: WdaError): string {
  return `HTTP ${status}${error === undefined ? '' : ` ${error}`}${message === undefined || message === '' ? '' : `: ${message.slice(0, 200)}`}`;
}

/**
 * Whether a request that threw was REFUSED: nothing listens, so no connection was made and nothing was sent. undici
 * wraps the socket error (`TypeError: fetch failed` with cause.code); the message fallback covers fetch
 * implementations and fakes that do not.
 */
function refusedConnection(err: unknown): boolean {
  const code = (err as { cause?: { code?: string } } | null | undefined)?.cause?.code ?? (err instanceof Error ? err.message : '');
  return /ECONNREFUSED/.test(code);
}

/**
 * One look at the port's /status (WdaServer.lookAt): `refused` — nothing listens; `wda` — a WebDriverAgent answered;
 * `stranger` — something else answered (`what`: its bundle id or HTTP status); `held` — a listener that did not answer
 * in time, or whose answer was cut short (the connection went, or the budget ran out mid-body).
 */
type PortLook = { kind: 'refused' } | { kind: 'wda' } | { kind: 'held' } | { kind: 'stranger'; what: string };

/**
 * What this server holds on its port, and so whether drainPort may kill what listens there: `spawned` — a start of
 * ours spawned xcodebuild onto it while it refused connections (claimFreePort), so a listener there is ours or its
 * remains; `stayed` — our last drain ended with the port still held (the runner did not go after its SIGKILL, or lsof
 * could not list it), which a refusal then names as ours; `none` — nothing of ours, or a stranger answers there now.
 */
type PortClaim = 'none' | 'spawned' | 'stayed';

/** Structural subset of node's ChildProcess — injectable for tests. */
export interface WdaChild {
  pid?: number | undefined;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: 'exit', listener: () => void): unknown;
  once(event: 'error', listener: (err: Error) => void): unknown;
  unref(): void;
}

export type SpawnFn = (
  cmd: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; detached: boolean; stdio: ['ignore', number, number] },
) => WdaChild;

const defaultSpawn: SpawnFn = (cmd, args, opts) => nodeSpawn(cmd, args, opts);

/**
 * In-process port allocator: sequential from 8100, one port per UDID for the
 * life of the process — two UDIDs in this process never share a default port
 * (an explicit `port` option bypasses the allocator). A hash of the UDID would
 * collide (8100 + hash % 100: ~1 % per pair), and a collision silently
 * delivers the WRONG device's tree. Servers
 * left behind by OTHER processes cannot be solved by allocation; they are
 * caught at probe time instead — see claimFreePort.
 */
const WDA_BASE_PORT = 8100;
const portByUdid = new Map<string, number>();

/** Same UDID → same port; distinct UDIDs → distinct ports (8100, 8101, ...). */
export function wdaPortFor(udid: string): number {
  let port = portByUdid.get(udid);
  if (port === undefined) {
    port = WDA_BASE_PORT + portByUdid.size;
    portByUdid.set(udid, port);
  }
  return port;
}

/** Test-only: forget all allocations so each test starts at 8100. */
export function resetWdaPortAllocatorForTests(): void {
  portByUdid.clear();
}

/**
 * require.resolve is unavailable in ESM — createRequire bridges it. The
 * resolve is preflighted with its own message because appium-webdriveragent
 * is an OPTIONAL dependency of averi: absent when the install skipped optional
 * dependencies (`--omit=optional`) or its install failed, and a bare resolve
 * error wrapped as a "build failure" would send the user debugging xcodebuild.
 * The advice reinstalls averi itself: the resolve walks up from averi's own
 * files, so `npm i -D appium-webdriveragent` in the user's app repo reaches
 * only an averi installed in that repo, never an npx or global one.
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
  /** Explicit port; defaults to the per-UDID allocation (wdaPortFor). */
  port?: number;
  exec?: ExecFn;
  fetchFn?: FetchFn;
  spawnFn?: SpawnFn;
  /** Test knob — default ~/Library/Developer/Xcode/DerivedData/averi-wda. */
  derivedDataPath?: string;
  /** Test knobs — readiness polling. */
  readyTimeoutMs?: number;
  pollIntervalMs?: number;
  /** Seam for shutdown()'s last resort — production is process.kill. */
  killProcess?: (pid: number, signal: NodeJS.Signals) => void;
  /** Test knob — the package resolve wdaProjectPath preflights; production is require.resolve. */
  resolvePackage?: (id: string) => string;
}

export class WdaServer {
  readonly udid: string;
  readonly port: number;
  /** xcodebuild output lands here — every failure message points at it. */
  readonly logPath: string;
  private readonly exec: ExecFn;
  private readonly fetchFn: FetchFn;
  private readonly spawnFn: SpawnFn;
  private readonly derivedDataPath: string;
  private readonly readyTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly killProcess: (pid: number, signal: NodeJS.Signals) => void;
  private readonly resolvePackage: ((id: string) => string) | undefined;

  private inflight: Promise<void> | undefined;
  /** Set by shutdown(): terminal — unlike stop(), no restart may follow. */
  private shutDown = false;
  private child: WdaChild | undefined;
  /** The child whose WDA answered /status in awaitReady — up (upGeneration) while it is still `child` and alive. */
  private readyChild: WdaChild | undefined;
  /** Counts the starts that reached /status; `readyChild`'s is upGeneration()'s answer. */
  private readyStarts = 0;
  private childExited = false;
  private childError: Error | undefined;
  private exitHook: (() => void) | undefined;
  /**
   * PortClaim: `spawned` by startChild; `none` when a drain begins, when a stranger answers on the port (disownPort) or
   * when the spawn never started (awaitReady); `stayed` when a drain ends with the port held, until a spawn claims the
   * port again. Not `child`, which a failed start clears while its runner may still hold the port.
   */
  private portClaim: PortClaim = 'none';
  /** drainPort's drain in flight, shared: a start waits for it (doEnsureRunning), a second drain joins it. */
  private draining: Promise<void> | undefined;
  /**
   * Bumped by stop(). An in-flight doEnsureRunning captures the value at
   * start and aborts at the next checkpoint when it changed — otherwise a
   * stop() during the minutes-long first build would be followed by a spawn
   * that leaks a WDA for a deselected device. A new ensureRunning() captures
   * the NEW value, so a stopped server can be legitimately restarted.
   */
  private stopEpoch = 0;
  /**
   * keys()' WebDriver session and the WDA start (upGeneration) it was made on — or the making of it, in flight. It dies
   * with that runner, so a start under another number makes a new one; stop() and shutdown() forget it.
   */
  private session: { generation: number; id: Promise<string> } | undefined;

  constructor(opts: WdaServerOptions) {
    this.udid = opts.udid;
    this.port = opts.port ?? wdaPortFor(opts.udid);
    this.exec = opts.exec ?? defaultExec;
    this.fetchFn = opts.fetchFn ?? defaultFetch;
    this.spawnFn = opts.spawnFn ?? defaultSpawn;
    this.derivedDataPath =
      opts.derivedDataPath ??
      join(homedir(), 'Library', 'Developer', 'Xcode', 'DerivedData', 'averi-wda');
    this.readyTimeoutMs = opts.readyTimeoutMs ?? READY_TIMEOUT_MS;
    this.pollIntervalMs = opts.pollIntervalMs ?? POLL_INTERVAL_MS;
    this.killProcess = opts.killProcess ?? ((pid, signal) => process.kill(pid, signal));
    this.resolvePackage = opts.resolvePackage;
    this.logPath = join(tmpdir(), `averi-wda-${opts.udid}.log`);
  }

  /**
   * Idempotent, single-flight: concurrent callers share one attempt, cleared on settle so a failure may be retried.
   * While a start of ours is up (upGeneration) it returns at once and asks nothing: WDA serves every route on its main
   * queue (FBWebServer.m), so a /status sent behind a request averi gave up on can miss on a healthy server, and a miss
   * here would start a second xcodebuild. Whether that server died is judged by source() alone (sourceAttempt: two
   * probes, one restart).
   */
  ensureRunning(): Promise<void> {
    if (this.shutDown) {
      return Promise.reject(new Error(`WdaServer for ${this.udid} has been shut down — the process is exiting`));
    }
    if (this.upGeneration() !== undefined) return Promise.resolve();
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

  /**
   * Whether WebDriverAgent's build is in DerivedData (an xctestrun under Build/Products), so a start needs no
   * `xcodebuild build-for-testing` — a directory listing, no device call, no process.
   */
  async isBuilt(): Promise<boolean> {
    return (await this.findXctestrun()) !== undefined;
  }

  /**
   * GET /source?format=json (sessionless — no WebDriver session needed).
   * Returns the raw WDA envelope `{ value: <root element>, sessionId }`;
   * wda-source.ts#parseWdaSourceValue unwraps it, so callers pass it as-is.
   */
  async source(): Promise<unknown> {
    return this.sourceAttempt(false);
  }

  /**
   * Which start of OUR WebDriverAgent is up now, without asking it — or
   * undefined when none is: a start of ours reached /status and its
   * xcodebuild has neither exited nor been stopped since (stop() and
   * shutdown() clear `child`; a restart is up again only once its own start
   * reached /status, under a new number). No device call — what the
   * launch's foreground wait asks before activeAppInfo, so a launch never
   * starts WDA; the number lets it remember a failed ask
   * for one child's life. A runner that died inside the simulator while
   * xcodebuild lives on still reads as up, and ensureRunning returns at once on
   * it: activeAppInfo and keys() then fail naming the port and the log, and
   * source() restarts it once.
   */
  upGeneration(): number | undefined {
    return this.child !== undefined && this.child === this.readyChild && !this.childExited ? this.readyStarts : undefined;
  }

  /**
   * GET /wda/activeAppInfo (sessionless): the app WDA's sessionless reads
   * read — FBCustomCommands.m answers it with the same
   * `request.session.activeApplication ?: fb_activeApplication` as /source,
   * so it names the app the next /source walks, without walking it.
   * Returns the raw envelope `{ value: { pid, bundleId, name, … } }`.
   * NEVER starts WDA (no ensureRunning) and never restarts it: one request
   * under ACTIVE_APP_TIMEOUT_MS; a refusal, a timeout or an HTTP error
   * fails naming the port and the log, like source(). Callers ask
   * upGeneration() first.
   */
  async activeAppInfo(): Promise<unknown> {
    return this.askOnce('/wda/activeAppInfo', ACTIVE_APP_TIMEOUT_MS);
  }

  /**
   * GET /source?format=json ONCE, under the short SYSTEM_ALERT_SOURCE_TIMEOUT_MS, and only from a WDA of ours that is
   * up (upGeneration) — undefined, with no call, when none is (D54: the read of a deep link's wait at its bound).
   * Unlike source(), it NEVER starts WDA (no ensureRunning), never probes /status and never restarts it: the read is
   * an aid to a reply, and a WDA that cannot answer it in time is left as it is — a refusal, a timeout or an HTTP
   * error fails naming the port and the log, as activeAppInfo's do.
   */
  async quickSourceIfUp(): Promise<unknown> {
    if (this.upGeneration() === undefined) return undefined;
    return this.askOnce('/source?format=json', SYSTEM_ALERT_SOURCE_TIMEOUT_MS, '/source');
  }

  /**
   * Types `text` into whatever holds keyboard focus: `POST /session/:id/wda/keys` (D43, WDA 16.1.7's FBTypeText — no
   * element, no focus check, like `idb ui text`; it returns once the events are delivered, batch-10's G1: 20/20 whole on
   * the read right after). Starts WDA when it is not up (ensureRunning), then sends on this start's session, made once
   * (KEYS_SESSION).
   * - A lost session — HTTP 404 or "invalid session id", what a restarted runner answers with nothing typed (G4) — is
   *   made again once and the text sent once more; a second loss fails.
   * - A request that did not complete (its budget, keysTimeoutMs, ran out, or the connection went) is NEVER sent again:
   *   it may have typed part of the text, and a retry could type it twice. It fails saying so.
   * - A refused connection sent nothing: it fails saying nothing was typed and that WebDriverAgent does not answer.
   *   Nothing restarts it here; the next read does, once (source()).
   * - Any other error answer fails with its status and WDA's error alone — not WDA's message, which may hold the value
   *   (a credential, perhaps) — naming the port and the log, as askOnce does.
   */
  async keys(text: string): Promise<void> {
    await this.ensureRunning();
    const id = this.sessionId();
    let answer = await this.postKeys(await id, text);
    if (answer.kind === 'lost') {
      // Only the session this typing was sent on: a typing beside it may already have made the next one.
      if (this.session?.id === id) this.session = undefined;
      answer = await this.postKeys(await this.sessionId(), text);
    }
    if (answer.kind === 'typed') return;
    throw new Error(`WDA /wda/keys failed: ${describeWdaError(answer.status, { error: answer.error })} ${this.where()}`);
  }

  /** This WDA start's session for keys(): the one made on it, or a new one (KEYS_SESSION), single-flight. */
  private sessionId(): Promise<string> {
    const generation = this.upGeneration() ?? -1;
    if (this.session?.generation !== generation) {
      const id = this.newSession();
      this.session = { generation, id };
      id.catch(() => {
        if (this.session?.id === id) this.session = undefined;
      });
    }
    return this.session.id;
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

  /**
   * One `/wda/keys` on `session`, never sent again here: `typed`; `lost` — the session is gone (HTTP 404 or "invalid
   * session id"), nothing typed; `refused` — any other error answer. A request that did not complete throws.
   */
  private async postKeys(session: string, text: string): Promise<{ kind: 'typed' } | { kind: 'lost' | 'refused'; status: number; error?: string }> {
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.post(`/session/${session}/wda/keys`, { value: [...text] }, keysTimeoutMs([...text].length));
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
    if (res.ok) return { kind: 'typed' };
    const { error } = wdaErrorOf(body);
    return { kind: res.status === 404 || error === 'invalid session id' ? 'lost' : 'refused', status: res.status, ...(error !== undefined && { error }) };
  }

  /** A JSON POST of `route` under `timeoutMs`; a request that did not complete throws as fetch threw it. */
  private post(route: string, body: unknown, timeoutMs: number): ReturnType<FetchFn> {
    return this.fetchFn(`${this.baseUrl()}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  /** One GET of a running WDA under `timeoutMs`, no start and no retry; fails naming `name` (the route), the port and the log. */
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

  /** GET `route` under `timeoutMs`. A request that did not complete throws as fetch threw it: each caller words it (source() decides on a restart). */
  private request(route: string, timeoutMs: number): ReturnType<FetchFn> {
    return this.fetchFn(`${this.baseUrl()}${route}`, { signal: AbortSignal.timeout(timeoutMs) });
  }

  /**
   * A completed request's JSON body; a non-2xx, or a body that cannot be read (cut short, timed out, not JSON), fails
   * naming the route, the port, the udid and the log. Never a restart: the server answered.
   */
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
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.request('/source?format=json', SOURCE_TIMEOUT_MS);
    } catch (err) {
      // A bare "fetch failed"/"TimeoutError" names neither device nor server —
      // keep the log-path contract even for connection-level failures.
      const reason = errorMessage(err);
      // Two failures share this catch and want opposite remedies. A server
      // that still answers /status is ALIVE: /source on a deep tree is the
      // known WDA weakness (SOURCE_TIMEOUT_MS), and killing it would trade a
      // slow read for a lost session and a false "still does not answer". A
      // server that answers nothing is dead or gone — measured 2026-09-18
      // (finportal, overnight idle): `pkill -f WebDriverAgentRunner` + retry
      // was the manual cure. Apply that cure
      // once, here: the child is OURS (adoption is refused in claimFreePort),
      // so killing it costs nobody else a server.
      // Two probes: STATUS_PROBE_TIMEOUT_MS is 1 s, and the loaded host this
      // path exists for can make a healthy WDA miss one — a single miss must
      // not turn a slow server into a killed one. Their limit: WDA serves every
      // route on its main queue (FBWebServer.m), and the /source given up on is
      // still being walked there, so both probes wait behind it. A walk that
      // ends within their 2 s reads as alive; one that runs on past them reads
      // as dead and is restarted.
      const answersAsWda = async (): Promise<boolean> => {
        const look = await this.lookAt(STATUS_PROBE_TIMEOUT_MS);
        if (look.kind === 'stranger') this.disownPort(); // our runner died and something else took the port
        return look.kind === 'wda';
      };
      const alive = (await answersAsWda()) || (await answersAsWda());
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
        // stop() only signals xcodebuild; the runner in the simulator goes with its teardown, or not
        // (docs/bugs/2026-09-18-wda-orphan-after-server-restart.md). Respawning onto a port it still holds would
        // meet it at /status.
        await this.drainPort();
        return this.sourceAttempt(true);
      }
      throw new Error(
        `WDA /source request failed on port ${this.port} (udid ${this.udid}): ${reason} — ` +
          `the server was restarted once and still does not answer; xcodebuild log: ${this.logPath}`,
        { cause: err },
      );
    }
    return this.body('/source', res);
  }

  /**
   * The process-shutdown form of stop(): stop, then drain the port (drainPort) when a start of ours spawned onto it —
   * a start that failed included, whose `child` is already gone. Terminal: no ensureRunning may follow.
   */
  async shutdown(): Promise<void> {
    this.shutDown = true;
    this.stop();
    await this.drainPort();
  }

  /**
   * After stop(): WAIT until the port is genuinely free, and if xcodebuild's own teardown did not take the runner with
   * it within the budget, SIGKILL whatever still LISTENS on our port. Needed because the group kill in killChild
   * reaches only xcodebuild: the WebDriverAgentRunner is a child of launchd_sim inside the simulator, in its own
   * process group (measured 2026-09-18), so "signal sent" and "port free" are two different facts, and the next start
   * cares only about the second. shutdown(), source()'s one restart, a failed start (awaitReady) and our xcodebuild's
   * own exit (startChild) drain; one drain at a time (`draining`). After the kill it looks every DRAIN_FREED_POLL_MS,
   * up to DRAIN_FREED_MS, for the port to refuse; a port still held then leaves the claim `stayed`.
   *
   * "Free" means the connection is REFUSED. Whatever is not PROVABLY refused is a listener still there: a probe that
   * times out or resets is a listener that is wedged, not gone — the state a shutdown mid-/source most often meets —
   * so it keeps waiting and then escalates; read as quiet, the wait would return in 1 ms and leave the runner up.
   *
   * Killing by port rests on the claim: this drains solely a port claimed `spawned`, which a start spawns onto only
   * while it refuses connections (claimFreePort); a stranger answering since disowns it (disownPort), and a start that
   * failed drains at once (awaitReady), as does an xcodebuild that exits on its own (startChild), and something that
   * is not WebDriverAgent answering ends the drain unkilled. /status names no process, though, so a WebDriverAgent
   * answering is killed as ours: the listener is ours or its remains, except in two windows, accepted: another
   * process's WDA binds the port between our refused check and our runner's bind (our start then times out and its
   * drain kills it), or our runner dies while up and another process's WDA binds the port before this drain. The
   * per-UDID port is NOT the reason: wdaPortFor allocates per PROCESS, so the same port can mean another simulator in
   * another process.
   */
  private drainPort(): Promise<void> {
    this.draining ??= this.doDrainPort().finally(() => {
      this.draining = undefined;
    });
    return this.draining;
  }

  private async doDrainPort(): Promise<void> {
    if (this.portClaim !== 'spawned') return;
    this.portClaim = 'none'; // a start after this drain claims the port for its own spawn
    // Done when the port refuses — or when something that is not WebDriverAgent answers there: not our runner, so
    // never killed (disownPort). A WebDriverAgent answering, or a listener that does not, is waited out and killed.
    const done = async (budgetMs: number): Promise<boolean> => {
      const look = await this.lookAt(budgetMs);
      if (look.kind === 'stranger') this.disownPort();
      return look.kind === 'refused' || look.kind === 'stranger';
    };
    const deadline = monotonicNow() + DRAIN_GONE_MS;
    while (monotonicNow() < deadline) {
      if (await done(DRAIN_PROBE_MS)) return;
      if (monotonicNow() + DRAIN_POLL_MS >= deadline) break; // no sleep we would not use
      await sleep(DRAIN_POLL_MS);
    }
    await this.killListener();
    const freedBy = monotonicNow() + DRAIN_FREED_MS;
    for (;;) {
      // The elapsed clock leaves the time left in fractions of a millisecond; a probe's budget is whole ones
      // (AbortSignal.timeout refuses any other, and lookAt would read that refusal as a listener held).
      if (await done(Math.max(1, Math.min(DRAIN_PROBE_MS, Math.ceil(freedBy - monotonicNow()))))) return;
      const left = freedBy - monotonicNow();
      if (left <= 0) break;
      await sleep(Math.min(DRAIN_FREED_POLL_MS, left));
    }
    this.portClaim = 'stayed';
  }

  /** A server that is not WebDriverAgent answers on our port: it is a stranger's now, and drainPort must not kill it. */
  private disownPort(): void {
    this.portClaim = 'none';
  }

  /**
   * Last resort: SIGKILL every process that LISTENS on our port. `-sTCP:LISTEN`
   * is load-bearing — a bare `lsof -t -i tcp:<port>` also lists the CLIENT end,
   * which after the drain's probes is this very process: the first cut SIGKILLed
   * averi itself, before the runner (measured with the real lsof). `-n -P`
   * skip host/port name lookups, the usual reason lsof takes seconds. Our own
   * pid is filtered as a second belt.
   */
  private async killListener(): Promise<void> {
    let pids: number[];
    try {
      // `-i` must be immediately followed by its address: with other flags in
      // between, `tcp:<port>` becomes a FILE name and lsof exits 1 (measured).
      const { stdout } = await this.exec('lsof', ['-t', '-n', '-P', '-sTCP:LISTEN', '-i', `tcp:${this.port}`], {
        timeoutMs: DRAIN_LSOF_MS,
      });
      pids = stdout
        .toString('utf8')
        .split('\n')
        .map((l) => Number(l.trim()))
        .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
    } catch (e) {
      // lsof exits 1 when nothing listens — nothing to kill. Anything else
      // (no lsof, a timeout) means we could NOT clear the port: say so, since
      // the next session will meet the refusal and needs to know why.
      if (!(e instanceof ExecError && e.exitCode === 1 && !e.timedOut)) {
        console.error(`averi: could not list the listener on port ${this.port} (${errorHeadline(e)}) — a WebDriverAgent may be left behind; \`pkill -f WebDriverAgentRunner\` before the next iOS call`);
      }
      return;
    }
    for (const pid of pids) {
      try {
        this.killProcess(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }

  /**
   * Sync teardown: signal and unhook, without waiting, and a restart may
   * follow — unlike shutdown(), which is terminal and also verifies the port
   * went free. Tolerates not-running.
   */
  stop(): void {
    this.stopEpoch++;
    this.session = undefined; // it dies with the runner
    if (this.exitHook) {
      process.removeListener('exit', this.exitHook);
      this.exitHook = undefined;
    }
    this.inflight = undefined;
    this.killChild();
  }

  /** The tail of a failure that names where: `on port … (udid …) — xcodebuild log: …`. */
  private where(): string {
    return `on port ${this.port} (udid ${this.udid}) — xcodebuild log: ${this.logPath}`;
  }

  private baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  private async doEnsureRunning(): Promise<void> {
    const epoch = this.stopEpoch;
    const assertNotStopped = (): void => {
      if (this.stopEpoch !== epoch) {
        throw new Error(`WdaServer for ${this.udid} was stopped during startup`);
      }
    };
    // A drain in flight (the one restart's, or a failed start's): its runner may still hold the port. The epoch is
    // taken first, so a stop() or shutdown() during the wait stops this start too.
    await this.draining;
    assertNotStopped();
    // A port that is not free is refused (or, when our own leftover holds it, drained) before any build; it is asked
    // again just before the spawn.
    await this.claimFreePort();
    assertNotStopped();
    let xctestrun = await this.findXctestrun();
    assertNotStopped();
    if (!xctestrun) {
      // The package first: a missing one is said before, and instead of, the build line below — the build could
      // never start, and "takes minutes" followed by "not installed" sent readers of stderr waiting.
      const project = wdaProjectPath(this.resolvePackage);
      // Loud by design (plan, Risks): a silent multi-minute first build reads
      // as a hang. stderr is the sanctioned channel.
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
    await this.claimFreePort(); // a first build takes minutes: the port is asked again just before the spawn
    assertNotStopped(); // last checkpoint before the spawn — nothing async in between
    const child = this.startChild(xctestrun, env);
    await this.awaitReady(epoch, child);
  }

  /**
   * Resolves only when `port` REFUSES the connection: the one port a start spawns onto, so a `spawned` claim means a
   * port that was free. One look (lookAt):
   * - It never drains: /status names no process, so our leftover and another averi process's WDA on the same
   *   per-process port look alike here. Our own xcodebuild's exit drained its port when it exited (startChild).
   * - A WebDriverAgent answers: not ours (notOursError). Something else answers: a stranger (strangerError), and the
   *   port is disowned.
   * - A listener holds it without answering in time: refused — as ours when our last drain left it held (the claim
   *   `stayed`), else as a stranger: another averi process's WDA busy on its main queue, one left behind, or another
   *   server. A spawn onto it could not bind, and the failure's drain would then kill that listener.
   */
  private async claimFreePort(): Promise<void> {
    const look = await this.lookAt(STATUS_PROBE_TIMEOUT_MS);
    switch (look.kind) {
      case 'refused':
        return;
      case 'stranger':
        this.disownPort();
        throw this.strangerError(look.what);
      case 'wda':
      case 'held':
        if (this.portClaim === 'stayed') {
          throw new Error(
            `Port ${this.port} is still held by this session's WebDriverAgent (udid ${this.udid}): averi stopped it and ` +
              `sent SIGKILL to what listens on the port, but the port did not free (the runner did not go, or lsof could ` +
              `not list it), so nothing was started onto it. Recover: \`pkill -f WebDriverAgentRunner\` or ` +
              `${rebootSimulatorAdvice(this.udid)}; xcodebuild log: ${this.logPath}`,
          );
        }
        if (look.kind === 'wda') throw this.notOursError();
        throw new Error(
          `Port ${this.port} is held by a listener that does not answer /status (udid ${this.udid}): a WebDriverAgent ` +
            `still busy (another averi session's, or one left behind) or another server. averi starts WebDriverAgent ` +
            `only on a free port. Recover: close the other averi session, or \`pkill -f WebDriverAgentRunner\`, or ` +
            `free the port.`,
        );
    }
  }

  /**
   * A genuine WDA answering, and not OURS: a start of ours that is up never gets to ask (ensureRunning returns at once).
   * /status carries no UDID, so the bundle-id check in lookAt can never be an IDENTITY check: every real WDA passes
   * it, including one serving a different simulator. Adopting it could deliver another device's tree.
   */
  private notOursError(): Error {
    return new Error(
      `A WebDriverAgent answers /status on port ${this.port}, but this session did not start it ` +
        `(udid ${this.udid}). /status carries no UDID, so it cannot be verified as serving THIS ` +
        `simulator — adopting it could silently deliver another device's UI tree. Likely a stale ` +
        `WDA from a previous session: a server that was still busy when the host closed it took a SIGTERM; averi ` +
        `then stops its WebDriverAgent and waits for the port to go quiet, but a SIGKILL, or the same signal sent ` +
        `twice during that wait (a force-quit), or a server older than 0.8.1, still leaves it. ` +
        `Recover: \`pkill -f WebDriverAgentRunner\` or ${rebootSimulatorAdvice(this.udid)}.`,
    );
  }

  /** Something that is not WebDriverAgent answers /status on our port (`what`: lookAt's): fail loudly rather than talk to it. */
  private strangerError(what: string): Error {
    return new Error(
      `Port ${this.port} answers /status but is not WebDriverAgent (${what}). ` +
        `WDA ports are allocated per UDID starting at 8100 (${this.port} for ${this.udid}); ` +
        'free the port.',
    );
  }

  /**
   * GET /status once under `timeoutMs`, classified (PortLook). Only a REFUSED connection is `refused`: a timeout, a
   * reset or an unclassifiable error is a listener still there (`held`), and so is a 200 whose body was cut short
   * (undici's TypeError "terminated", the signal's AbortError or TimeoutError) — our runner's answer, perhaps. A
   * complete body that is not JSON (a SyntaxError: a dev server's page) is a `stranger`, as is any answer that is not
   * a 2xx naming WDA's bundle id. The readiness loop and source()'s probes read only `wda`; claimFreePort and
   * drainPort read the rest.
   */
  private async lookAt(timeoutMs: number): Promise<PortLook> {
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.fetchFn(`${this.baseUrl()}/status`, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      return { kind: refusedConnection(err) ? 'refused' : 'held' };
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch (err) {
      if (res.ok && !(err instanceof SyntaxError)) return { kind: 'held' };
      body = undefined;
    }
    const bundle = (body as { value?: { build?: { productBundleIdentifier?: unknown } } } | undefined)
      ?.value?.build?.productBundleIdentifier;
    if (res.ok && bundle === WDA_BUNDLE_ID) return { kind: 'wda' };
    return { kind: 'stranger', what: res.ok ? `productBundleIdentifier=${JSON.stringify(bundle ?? null)}` : `HTTP ${res.status}` };
  }

  /** Newest by mtime when several SDK versions coexist in DerivedData. */
  private async findXctestrun(): Promise<string | undefined> {
    const products = join(this.derivedDataPath, 'Build', 'Products');
    let entries: string[];
    try {
      entries = await readdir(products);
    } catch {
      return undefined;
    }
    // The file name embeds the SDK version (e.g. ..._iphonesimulator26.5-arm64
    // .xctestrun on this machine) — never hardcode it.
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

  /** `project`: wdaProjectPath()'s, preflighted by the caller — a missing package is no failed build. */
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
      // Success writes the log too: the "no .xctestrun appeared" branch cites
      // it, and a later start failure benefits from having the build tail.
      this.writeBuildLog(stdout.toString('utf8'), stderr);
    } catch (err) {
      // xcodebuild puts the compile diagnostics on STDOUT — stderr usually
      // carries little more than "** BUILD FAILED **". Persist both.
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
      writeFileSync(this.logPath, body);
    } catch {
      /* the failure message still carries the path it would have been */
    }
  }

  /** Kills any child of ours first: one xcodebuild per server, never one left running beside a new one. */
  private startChild(xctestrun: string, developerEnv: Record<string, string> | undefined): WdaChild {
    this.killChild();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...developerEnv,
      // xcodebuild forwards TEST_RUNNER_* to the test runner (measured 2026-08-12).
      TEST_RUNNER_USE_PORT: String(this.port),
    };
    // exec.ts is execFile-with-kill-timeout — wrong for a long-running server,
    // hence raw spawn. detached: xcodebuild leads its own process group, which
    // killChild signals as a whole — that reaches xcodebuild and any helper it
    // keeps in its group, NOT the WebDriverAgentRunner in the simulator (a
    // launchd_sim child, its own group; measured 2026-09-18): the runner ends
    // through xcodebuild's test-session teardown, and shutdown() verifies that.
    const fd = openSync(this.logPath, 'w');
    let child: WdaChild;
    try {
      child = this.spawnFn(
        'xcodebuild',
        ['test-without-building', '-xctestrun', xctestrun, '-destination', `id=${this.udid}`],
        { env, detached: true, stdio: ['ignore', fd, fd] },
      );
    } finally {
      closeSync(fd); // the child holds its own dup
    }
    this.child = child;
    this.portClaim = 'spawned';
    this.childExited = false;
    this.childError = undefined;
    // Identity guards: a killed child's LATE 'exit'/'error' must not poison
    // the flags of a fresh child spawned by a retry.
    child.once('exit', () => {
      if (this.child !== child) return; // killed by us: killChild cleared `child` first, and its caller drains
      this.childExited = true;
      // xcodebuild exited on its own; its runner may stay on the port, answering or wedged. Drain now, while the port is
      // almost surely ours: /status names no process, so a later read could not tell our leftover from another averi
      // process's WebDriverAgent (claimFreePort never drains). A start or read meanwhile waits for it (`draining`).
      // Nothing awaits this drain, so a rejection would be unhandled and end the MCP server: swallow it.
      void this.drainPort().catch(() => undefined);
    });
    // ENOENT and friends arrive as an 'error' EVENT, not a spawn throw — with
    // no listener that is an uncaught exception that takes the MCP server
    // down, and 'exit' never fires for a failed spawn.
    child.once('error', (err) => {
      if (this.child === child) {
        this.childError = err;
        this.childExited = true;
      }
    });
    // unref keeps the MCP server free to exit. Two hooks cover the child:
    // mcp/lifecycle.ts disposes the registry on stdin EOF or SIGTERM/SIGINT/SIGHUP
    // (one shutdown; Node runs no 'exit' hook for a signal) and its process.exit then fires THIS
    // 'exit' hook as the backstop for anything dispose did not reach. Only a
    // SIGKILL runs neither; doEnsureRunning's refusal is what the next session
    // meets then (docs/bugs/2026-09-18-wda-orphan-after-server-restart.md).
    child.unref();
    if (!this.exitHook) {
      this.exitHook = () => this.killChild();
      process.once('exit', this.exitHook);
    }
    return child;
  }

  private async awaitReady(epoch: number, myChild: WdaChild): Promise<void> {
    try {
      const deadline = monotonicNow() + this.readyTimeoutMs;
      while (monotonicNow() < deadline) {
        if (this.stopEpoch !== epoch) {
          throw new Error(`WdaServer for ${this.udid} was stopped during startup`);
        }
        if (this.childExited) {
          throw new Error(
            this.childError
              ? `xcodebuild test-without-building failed to start: ${this.childError.message} — ` +
                `xcodebuild log: ${this.logPath}`
              : `xcodebuild test-without-building exited before WDA answered /status — ` +
                `xcodebuild log: ${this.logPath}. ${FIRST_BUILD_NOTE}`,
          );
        }
        const look = await this.lookAt(STATUS_PROBE_TIMEOUT_MS);
        if (look.kind === 'wda') {
          this.readyChild = myChild;
          this.readyStarts++;
          return;
        }
        if (look.kind === 'stranger') {
          this.disownPort(); // it holds the port our runner wanted: never drain it
          throw this.strangerError(look.what);
        }
        await sleep(this.pollIntervalMs);
      }
      throw new Error(
        `WDA did not answer /status on port ${this.port} within ${formatSeconds(this.readyTimeoutMs)} ` +
          `— xcodebuild log: ${this.logPath}. First install on a fresh simulator is slow. ${FIRST_BUILD_NOTE}`,
      );
    } catch (err) {
      // NO exit path may leak the child we just spawned — timeout, child
      // death, cancellation, AND a stranger answering mid-poll all land here.
      // Guarded by identity: stop() may already have killed ours and a newer
      // attempt may own this.child by now (stop() drains nothing; its callers,
      // the restart and shutdown(), drain).
      if (this.child === myChild) {
        const neverStarted = this.childError !== undefined; // an 'error' event: no xcodebuild ran, nothing bound the port
        this.killChild();
        // A timeout or an exited xcodebuild may leave its runner on the port: drain it now, while the port is almost
        // surely ours, not at a shutdown much later, when another process's WDA may have bound it. A stranger's
        // answer already disowned the port, so its drain does nothing.
        if (neverStarted) this.portClaim = 'none';
        else await this.drainPort();
      }
      throw err;
    }
  }

  private killChild(): void {
    const child = this.child;
    this.child = undefined;
    if (!child) return;
    // Both kills only while the child is known alive: once it is reaped its
    // PID is free for reuse, and -pid would then signal a stranger's group.
    if (!this.childExited) {
      try {
        child.kill('SIGTERM');
      } catch {
        /* already gone */
      }
      // detached made xcodebuild a group leader — this reaches its group
      // (xcodebuild itself; helpers it keeps there), not the runner in the
      // simulator — see startChild and shutdown().
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          /* group already gone */
        }
      }
    }
  }
}

